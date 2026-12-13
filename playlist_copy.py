"""Local, ordered copies of public playlist metadata. No Spotify audio, cookies or user tokens."""
import csv
import io
import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from html.parser import HTMLParser

from flask import abort, jsonify

import importer
import recordings

MAX_ROWS = 1000
MAX_BYTES = 3_000_000
ID = r'[a-zA-Z0-9]{22}'
ROOT = 'https://open.spotify.com/playlist/'
SHORT = {'spotify.link', 'spotify.app.link', 'spoti.fi'}
SCHEMA = """
CREATE TABLE IF NOT EXISTS spotify_targets (
 job_id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
 title TEXT NOT NULL, artist TEXT NOT NULL, duration REAL NOT NULL, ref TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS list_copies (
 playlist_id TEXT PRIMARY KEY REFERENCES playlists(id) ON DELETE CASCADE,
 source TEXT UNIQUE, limited INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS list_slots (
 playlist_id TEXT NOT NULL REFERENCES list_copies(playlist_id) ON DELETE CASCADE,
 slot INTEGER NOT NULL, title TEXT NOT NULL, artist TEXT NOT NULL, duration REAL NOT NULL,
 ref TEXT NOT NULL, track_id TEXT REFERENCES tracks(id) ON DELETE SET NULL,
 job_id TEXT UNIQUE REFERENCES jobs(id) ON DELETE SET NULL,
 PRIMARY KEY (playlist_id,slot));
CREATE INDEX IF NOT EXISTS list_slots_track ON list_slots(track_id);
"""
INVALID = 'Use a public Spotify playlist link or paste a list of songs.'
UNREADABLE = 'Spotify did not show a public track list. Check the link or paste the song list instead.'


def clean(value, limit=300):
    if not isinstance(value, str):
        return ''
    return ' '.join(re.sub(r'[\x00-\x1f\u202a-\u202e\u2066-\u2069]', ' ', value).split())[:limit]


def public_url(value, short=True):
    """Never follow a supplied host, port, path or arbitrary redirect."""
    value = clean(value, 4000)
    uri = re.fullmatch('spotify:playlist:(' + ID + ')', value)
    if uri:
        return ROOT + uri[1]
    link = re.search(r'https?://[^\s<>"\\]+', value, re.I)
    if not link:
        raise importer.ImportFailure(INVALID)
    try:
        url = urllib.parse.urlsplit(link[0].rstrip('.,);!\'\u2026]'))
    except ValueError:
        raise importer.ImportFailure(INVALID) from None
    if short and url.netloc.lower() in SHORT and re.fullmatch(r'/[a-zA-Z0-9_-]{2,100}/?', url.path):
        return 'https://' + url.netloc.lower() + url.path
    path = re.fullmatch(r'/(?:intl-[\w-]+/)?(?:embed/|user/[\w.-]+/)?playlist/(' + ID + ')/?', url.path, re.ASCII)
    if url.netloc.lower() not in {'open.spotify.com', 'www.open.spotify.com'} or not path:
        raise importer.ImportFailure(INVALID)
    return ROOT + path[1]


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def read_public(value):
    url = public_url(value)
    opener = urllib.request.build_opener(NoRedirect)
    try:
        if not url.startswith(ROOT):
            try:
                with opener.open(urllib.request.Request(url, method='HEAD'), timeout=4):
                    raise importer.ImportFailure(INVALID)
            except urllib.error.HTTPError as redirect:
                with redirect:
                    if redirect.code not in (301, 302, 303, 307, 308):
                        raise importer.ImportFailure(INVALID)
                    destination = redirect.headers.get('Location') or ''
                    if re.fullmatch(
                            r'https://(?:www\.)?open\.spotify\.com/(?:intl-[\w-]+/)?track/' + ID + r'/?(?:[?#]\S*)?',
                            destination, re.ASCII):
                        return dict(track=importer.normalize_link(destination)[1])
                    url = public_url(destination, short=False)
        key = url.rsplit('/', 1)[1]
        req = urllib.request.Request('https://open.spotify.com/embed/playlist/' + key,
                                     headers={'User-Agent':'Muso/13.0', 'Accept':'text/html'})
        with opener.open(req, timeout=10) as response:
            page = response.read(MAX_BYTES + 1)
        if len(page) > MAX_BYTES:
            raise importer.ImportFailure('The preview is too large. Paste a song list instead.')
        return parse_page(page.decode('utf-8'), key)
    except importer.ImportFailure:
        raise
    except urllib.error.HTTPError as exc:
        exc.close()
        if exc.code == 429:
            raise importer.ImportFailure('Spotify is busy. Wait a little or paste the song list.') from None
        raise importer.ImportFailure(UNREADABLE) from None
    except (OSError, UnicodeError, ValueError):
        raise importer.ImportFailure('Could not load Spotify. Check your connection or paste a song list.') from None


class PublicPage(HTMLParser):
    """The public embed normally includes structured rows and visible headings."""
    def __init__(self):
        super().__init__()
        self.payload = self.name = self.field = self.s = self.title = ''
        self.ignore = False
        self.rows = []

    def handle_starttag(self, tag, attrs):
        data = dict(attrs)
        if tag == 'script' and data.get('id') == '__NEXT_DATA__':
            self.field, self.s = tag, ''
        elif tag in ('h3', 'h4', 'title'):
            self.field, self.s = tag, ''
        elif self.field == 'h4' and tag == 'span' and data.get('data-testid') == 'tag':
            self.ignore = True

    def handle_data(self, s):
        if self.field and not self.ignore:
            self.s += s

    def handle_endtag(self, tag):
        if tag == 'span':
            self.ignore = False
        if tag != self.field:
            return
        if tag == 'script':
            self.payload = self.s
        elif tag == 'title':
            self.name = re.sub(r'\s*[-|]\s*Spotify.*$', '', self.s, flags=re.I)
        elif tag == 'h3':
            self.title = self.s
        elif tag == 'h4' and self.title:
            self.rows.append(dict(title=self.title, artist=self.s))
            self.title = ''
        self.field = ''


def song(title, artist, duration=0, ref=''):
    if type(duration) not in (int, float) or not 0 < duration <= 86400:
        duration = 0
    return dict(title=clean(title), artist=clean(artist), duration=round(duration, 2),
                ref=ref if isinstance(ref, str) and re.fullmatch(ID, ref) else '')


def snapshot(name, source, rows, limited=False):
    if len(rows) > MAX_ROWS:
        raise importer.ImportFailure('Use up to 1,000 songs at a time.')
    items, seen = [], set()
    skipped = duplicates = 0
    for row in rows:
        if not row or not row['title'] or not row['artist']:
            skipped += 1
            continue
        key = row['ref'] or (row['artist'].casefold(), row['title'].casefold())
        if key in seen:
            duplicates += 1
            continue
        items.append(row)
        seen.add(key)
    if not items:
        raise importer.ImportFailure(UNREADABLE if source else 'Use one Artist - Title per line or paste a track CSV.')
    return dict(name=clean(name, 80) or 'My playlist', source=source, items=items,
                skipped=skipped, duplicates=duplicates, limited=limited)


def parse_page(html, key):
    page = PublicPage()
    page.feed(html)
    try:
        entity = json.loads(page.payload)['props']['pageProps']['state']['data']['entity']
        entries = entity['trackList']
    except (ValueError, TypeError, KeyError, RecursionError):
        if page.rows and page.name:
            return snapshot(page.name, ROOT + key, [song(**s) for s in page.rows], True)
        raise importer.ImportFailure(UNREADABLE) from None
    if (entity.get('type') != 'playlist' or entity.get('id', key) != key
            or entity.get('uri', 'spotify:playlist:' + key) != 'spotify:playlist:' + key
            or not isinstance(entries, list)):
        raise importer.ImportFailure(UNREADABLE)
    rows = []
    for item in entries:
        uri = item.get('uri') if isinstance(item, dict) else ''
        match = re.fullmatch('spotify:track:(' + ID + ')', uri if isinstance(uri, str) else '')
        if not match:
            rows.append(None)
            continue
        ms = item.get('duration')
        rows.append(song(item.get('title'), item.get('subtitle'),
                         ms / 1000 if type(ms) in (int, float) and 0 < ms <= 86_400_000 else 0, match[1]))
    total = entity.get('trackCount', entity.get('total'))
    return snapshot(entity.get('name') or entity.get('title'), ROOT + key, rows,
                    len(rows) >= 100 or (type(total) is int and total > len(rows)))



def read_track(url):
    """Read the canonical public Spotify track card, including its duration."""
    provider, canonical = importer.normalize_link(url)
    if provider != 'spotify':
        raise importer.ImportFailure('Use a Spotify song link.')
    ident = canonical.rsplit('/', 1)[-1]
    request = urllib.request.Request('https://open.spotify.com/embed/track/' + ident,
                                     headers={'User-Agent': 'Muso/13.3', 'Accept': 'text/html'})
    try:
        opener = urllib.request.build_opener(NoRedirect)
        with opener.open(request, timeout=10) as response:
            raw = response.read(MAX_BYTES + 1)
        if len(raw) > MAX_BYTES:
            raise ValueError('Preview exceeded size limit')
        page = PublicPage()
        page.feed(raw.decode('utf-8'))
        data = json.loads(page.payload)['props']['pageProps']['state']['data']['entity']
        if (data['type'] != 'track' or data['id'] != ident
                or data.get('uri') != 'spotify:track:' + ident):
            raise ValueError('Unexpected track')
        artists = ', '.join(clean(a.get('name')) for a in data['artists'] if isinstance(a, dict))
        ms = data.get('duration')
        duration = ms / 1000 if type(ms) in (int, float) and 0 < ms <= 86_400_000 else 0
        track = song(data.get('title') or data.get('name'), artists, duration, ident)
        if not track['title'] or not track['artist']:
            raise ValueError('Missing track details')
        return track
    except (OSError, ValueError, TypeError, KeyError, AttributeError, RecursionError) as exc:
        if isinstance(exc, urllib.error.HTTPError):
            exc.close()
        raise importer.ImportFailure('Spotify could not confirm the track details. Search by song and artist instead.') from None

def pasted(text):
    text = text.lstrip('\ufeff \r\n\t')
    header = text.split('\n', 1)[0]
    delimiter = max((',', '\t', ';'), key=header.count)
    try:
        reader = csv.reader(io.StringIO(text), delimiter=delimiter)
        names = [v.strip().casefold() for v in next(reader, [])]
        artist = next((i for i, col in enumerate(names) if col in ('artist','artist name(s)','artist name','artists','artistname')), None)
        title = next((i for i, col in enumerate(names) if col in ('title','track','track name','song','trackname')), None)
        if artist is not None and title is not None:
            def column(row, *labels):
                return next((row[i].strip() for i,key in enumerate(names) if key in labels and i<len(row)), '')
            rows = []
            for r in reader:
                if not r:
                    continue
                ms = column(r, 'duration (ms)', 'duration_ms', 'duration ms', 'durationms')
                uri = column(r, 'track uri', 'spotify uri', 'spotify track uri', 'track id', 'track url')
                match = re.fullmatch(r'(?:spotify:track:|https://open\.spotify\.com/track/)?(' + ID + r')(?:\?[^ ]*)?', uri)
                seconds = int(ms)/1000 if re.fullmatch(r'[0-9]{1,8}', ms) else 0
                rows.append(song(r[title], re.sub(r';\s*', ', ', r[artist]), seconds,
                                 match[1] if match else '') if len(r)>max(artist,title) else None)
        else:
            rows = []
            for line in text.splitlines():
                if not line.strip():
                    continue
                parts = re.split(r'\s+[-–—]\s+|\t+', line.strip(), maxsplit=1)
                rows.append(song(parts[1], parts[0]) if len(parts) == 2 else None)
    except csv.Error:
        raise importer.ImportFailure('Check your CSV or paste one Artist - Title per line.') from None
    return snapshot('My playlist', '', rows)


identity = recordings.recording_identity

def requested_versions(row):
    """Permit named editions only when the source supplied a duration."""
    if not row['duration']:
        return ()
    allowed = [name for name in ('allow_live','allow_remixes')
               if recordings.VERSIONS[name].search(row['title'])]
    # A tribute can be part of the official title. Still require that title,
    # the credited artist and the runtime in fits before accepting the release.
    if re.search(r'[\[(]\s*(?:a )?tribute to [^\])]+[\])]',row['title'],re.I) and dict(row).get('ref'):
        allowed.append('allow_covers')
    return tuple(allowed)


def credit_keys(text):
    return [identity('', part)[1] for part in recordings.clean(text).split(', ') if part.strip()]


def name_for_match(item):
    title = recordings.clean(item['title'])
    title = re.sub(r'\s*[\[(](?:official (?:studio )?audio|audio oficial)[\])]\s*$', '', title, flags=re.I)
    # Some artists quote the title directly after their name.
    quoted = re.fullmatch(r'(.+?)\s+["“](.+)["”]',title)
    if quoted and identity('',quoted[1],primary_only=False)[1] == identity('',item['artist'])[1]:
        title = quoted[2]
    # Strip a repeated primary artist even when the upload credits multiple artists.
    parts = re.split(r'\s+[-–—|·]\s+', title, maxsplit=1)
    if len(parts)==2 and identity('',parts[0],primary_only=False)[1] == identity('',item['artist'])[1]:
        title = parts[1]
    # Do not strip arbitrary subtitles. Only collapse known catalogue fields.
    title = re.sub(r'''(?ix)(?:\s*[\[(]|\s+[-–—]\s+)from\s+["“][^"”]+["”](?:\s+soundtrack)?[)\]]?\s*$''', '', title)
    label = re.search(r'\s*[\[(](?:with\s+)?([^()\[\]]+)[)\]]\s*$',title,re.I)
    if label:
        names = credit_keys(item['artist'])
        parts = [identity('',s)[1] for s in re.split(r'\s+(?:x|&|and)\s+|,\s+', label[1], flags=re.I)]
        if len(names)>1 and all(s in names for s in parts) and any(s in names[1:] for s in parts):
            title = title[:label.start()]
    return title


def credited(item):
    """Compare unbracketed guest credits as credits, never as part of the title."""
    title = name_for_match(item)
    note = re.search(r'\s+(?:feat\.?|ft\.?|featuring)\s+([^()\[\]|]+)$',title,re.I)
    if note and not recordings.excluded(note[1]):
        title = title[:note.start()] + ' (feat. ' + note[1] + ')'
    return title


def named_guests(title, original):
    # A catalogue can use one title credit for several performers. Keep
    # "with" credits even when they were removed as redundant title text.
    for text in (title, original):
        key = recordings.guest_credit(text)
        if key:
            names = re.search(r'[\[(](?:feat\.?|ft\.?|featuring|with)\s+([^\])]+)[\])]\s*$',text,re.I)
            parts = re.split(r'\s*[,&]\s*|\s+(?:and|x)\s+',names[1],flags=re.I)
            return key, {identity('',part)[1] for part in parts if part}
    return '', set()


def fits(row, candidate, strict=False):
    duration = candidate['duration'] or 0
    timed = bool(row['duration'] and duration)
    if strict and (not duration or recordings.excluded(candidate['title'], requested_versions(row))):
        return False
    gap = abs(row['duration'] - duration) if timed else 0
    if gap > 5:
        return False
    target, lead = identity(row['title'], row['artist'])
    actual, credit = identity(candidate['title'], candidate['artist'])
    if not all((target, lead, actual, credit)):
        return False
    if not timed and lead != credit:
        return False

    artists = credit_keys(row['artist'])
    credits = credit_keys(candidate['artist'])
    shared = set(artists[1:]) & set(credits)
    if lead != credit:
        # Reordered credits, or a shortened name supported by a second
        # independently matching artist and a nearly identical duration.
        partial = any(len(short) >= 4 and (long.startswith(short) or long.endswith(short))
                      for short,long in ((lead,credit),(credit,lead)))
        reordered = lead in credits and any(
            min(len(a),len(b)) >= 8 and abs(len(a)-len(b)) == 1
            and any(long[:i]+long[i+1:] == short for i in range(len(long)))
            for a in artists[1:] for b in credits if b != lead
            for short,long in [sorted((a,b),key=len)])
        if not (gap <= 2 and (reordered or (shared and (lead in credits or partial)))):
            return False

    # A solo track and its guest edition can have identical runtimes.
    # Require named guests to appear in the title or the actual credits.
    wanted_title, found_title = credited(row), credited(candidate)
    guest, guests = named_guests(found_title, candidate['title'])
    note, requested = named_guests(wanted_title, row['title'])
    if guest and guest != note:
        if note:
            if guests != requested:
                return False
        elif guest not in artists[1:] and not guests.issubset(artists[1:]):
            return False
    if lead == credit and len(credits)>1:
        if len(artists)==1 and not note:
            return False
        if len(artists)>1 and not shared:
            return False
    if note and not guest and note not in credits and not requested.issubset(credits):
        # Flat official-audio results sometimes omit the secondary credit.
        if len(artists)==1 or not timed or gap > 1 or not recordings.AUDIO.search(candidate['title']):
            return False

    target = identity(wanted_title,row['artist'])[0]
    actual = identity(found_title,candidate['artist'])[0]
    if not target or not actual:
        return False
    if target == actual:
        return True
    if not timed:
        return False
    # A two-part title may be published under just the first name.
    # Require two credits and guard the second half against edition markers.
    parts = re.split(r'\s*[-–—|]\s*',row['title'],maxsplit=1)
    if (len(parts)==2 and len(actual)>=10 and gap<=2 and shared
            and len(parts[1].split()) >= 3 and not recordings.excluded(row['title'])
            and not re.search(r'\b(?:edit|mix|version|remaster\w*|lofi|acoustic|narration|instrumental)\b',parts[1],re.I)
            and identity(parts[0],row['artist'])[0]==actual):
        return True
    plain = identity(row['title'], row['artist'], ignore_remaster=True)[0]
    other = identity(candidate['title'], candidate['artist'], ignore_remaster=True)[0]
    return bool(plain and plain == other and (plain == target or (gap <= 2 and actual == other)))


def spotify_source(row):
    return 'https://open.spotify.com/track/' + row['ref'] if row['ref'] else None


def library_index(db):
    index = {}
    for candidate in db.execute(
        "SELECT id,title,artist,duration,liked,plays,created FROM tracks ORDER BY liked DESC,plays DESC,created,id"
    ):
        name = identity(candidate['title'], candidate['artist'], ignore_remaster=True)
        index.setdefault(name, []).append(candidate)
        if candidate['duration']:
            index.setdefault(int(candidate['duration']), []).append(candidate)
    return index


def library_match(db, row, index):
    source = spotify_source(row)
    if source:
        existing = db.execute("SELECT track_id FROM track_sources WHERE url=?", (source,)).fetchone()
        if existing:
            return existing[0]
    name = identity(row['title'], row['artist'], ignore_remaster=True)
    pool = index.get(name, [])
    if row['duration']:
        second = int(row['duration'])
        pool = [item for t in range(second-5,second+6) for item in index.get(t, [])]
    candidates = [item for item in pool if fits(row, item)]
    if len(candidates) == 1:
        return candidates[0]['id']
    if candidates and row['duration']:
        # A known Spotify duration can disambiguate different saved takes.
        candidates = [item for item in candidates if item['duration']]
        if candidates:
            return min(candidates, key=lambda item: (
                identity(item['title'], item['artist']) != identity(row['title'], row['artist']),
                abs(item['duration'] - row['duration']),
            ))['id']
    return None


def match_library(db, rows):
    index = library_index(db)
    matched = set()
    for row in rows:
        found = library_match(db, row, index)
        row['track_id'] = found if found not in matched else None
        if found:
            matched.add(found)


def summaries(db, playlists):
    summaries = {r['playlist_id']: dict(total=r['total'], missing=r['missing'])
                 for r in db.execute("""SELECT playlist_id,count(*) AS total,
                 count(*)-count(track_id) AS missing FROM list_slots GROUP BY playlist_id""")}
    for playlist in playlists:
        if playlist['id'] in summaries:
            playlist['copy_info'] = summaries[playlist['id']]


def finish(db, job_id, track_id):
    row = db.execute('SELECT * FROM list_slots WHERE job_id=?', (job_id,)).fetchone()
    if row and not attach(db, row, track_id):
        raise importer.ImportFailure("Already used for another song in this playlist. Choose another recording.")


def attach(db, row, track_id):
    """Insert at the missing position. Never rebuild or reorder an edited playlist."""
    pid, slot = row['playlist_id'], row['slot']
    if db.execute('SELECT 1 FROM playlist_tracks WHERE playlist_id=? AND track_id=?', (pid,track_id)).fetchone():
        if db.execute('SELECT 1 FROM list_slots WHERE playlist_id=? AND track_id=?', (pid,track_id)).fetchone():
            # A single saved recording cannot stand in for two different entries.
            return False
    else:
        pos = db.execute("""SELECT p.position FROM list_slots s JOIN playlist_tracks p
            ON p.playlist_id=s.playlist_id AND p.track_id=s.track_id
            WHERE s.playlist_id=? AND s.slot>? ORDER BY s.slot LIMIT 1""", (pid,slot)).fetchone()
        if pos:
            index = pos[0]
            db.execute('UPDATE playlist_tracks SET position=position+1 WHERE playlist_id=? AND position>=?', (pid,index))
        else:
            index = db.execute('SELECT coalesce(max(position),-1)+1 FROM playlist_tracks WHERE playlist_id=?',(pid,)).fetchone()[0]
        db.execute('INSERT INTO playlist_tracks VALUES (?,?,?)', (pid,track_id,index))
    db.execute('UPDATE list_slots SET track_id=?,job_id=NULL WHERE playlist_id=? AND slot=?', (track_id,pid,slot))
    return True


def drop_pending(db, pid, deleting=False):
    states = "('queued','needs_match','failed')" if deleting else "('queued')"
    return db.execute(f"""DELETE FROM jobs WHERE status IN {states} AND id IN
        (SELECT job_id FROM list_slots WHERE playlist_id=?)""", (pid,)).rowcount


def reference(db, job_id):
    row = db.execute("""SELECT title,artist,duration,ref FROM list_slots WHERE job_id=?
                        UNION ALL SELECT title,artist,duration,ref FROM spotify_targets WHERE job_id=? LIMIT 1""",
                     (job_id,job_id)).fetchone()
    return dict(row) if row else None


def video_option(row, hit):
    """A video can have an intro. Keep it manual and require both song and artist evidence."""
    if (hit.get('youtube_type') != 'Video' or hit.get('importable') is not False
            or not hit.get('duration') or hit['duration'] > 3600 or not hit.get('artist')):
        return False
    if row['duration'] and abs(hit['duration'] - row['duration']) > 30:
        return False
    caption = re.sub(r'\s*[\[(]?(?:official (?:music )?video|music video|lyrics?|lyrical|visuali[sz]er|hd|4k)[\])]?\s*$',
                     '', hit['title'], flags=re.I).strip()
    if not caption or recordings.excluded(caption,requested_versions(row)):
        return False
    return recordings.video_matcher(caption,hit['artist'])(dict(row))


def review_choices(row, hits):
    """Never fill a review with unrelated provider results, including on retry."""
    ranked = []
    for hit in hits:
        video = hit.get('importable') is False
        if video:
            if not video_option(row,hit):
                continue
        elif not fits(row,hit,strict=True):
            continue
        gap = abs(hit['duration'] - row['duration']) if row['duration'] else 0
        variant = identity(hit['title'],hit['artist']) != identity(row['title'],row['artist'])
        trusted = hit.get('channel_is_verified') if video else hit.get('kind') == 'Release audio'
        ranked.append(((video, variant, not trusted if video else False, gap, not trusted),hit))
    unique = {}
    video_count = 0
    for rank,hit in sorted(ranked,key=lambda pair: pair[0]):
        if hit['url'] in unique:
            continue
        if rank[0]:
            if video_count >= 3:
                continue
            video_count += 1
        unique[hit['url']] = hit
    return list(unique.values())


def auto_candidates(row):
    artist = row['artist'].split(', ')[0][:70]
    query = (artist + ' ' + row['title'])[:160]
    choices = importer.studio_search(query, lambda hit: fits(row, hit, strict=True),
                                     versions=requested_versions(row))
    choices = review_choices(row,choices)
    candidates = [hit for hit in choices if hit.get('importable') is not False]
    if not candidates and row['duration'] and row['ref']:
        # Use all credits on the second pass. Keep named versions intact.
        brief = name_for_match(row) + ' ' + row['artist'].replace(', ', ' ')
        try:
            browse = importer.search(brief[:160],mode='youtube',versions=requested_versions(row))
        except importer.ImportFailure:
            browse = []
        for item in browse:
            if item.get('youtube_type') != 'Video':
                continue
            if (item.get('importable') and fits(row,item,strict=True)):
                candidates.append(item)
            elif (item.get('channel_is_verified') and abs(row['duration']-item['duration']) <= 2
                    and identity('',item['artist'])[1] == identity('',row['artist'])[1]
                    and fits(row,item,strict=True)):
                candidates.append(dict(item, verified_upload=True))
        choices = review_choices(row, browse)
        eligible = {item['url']:item for item in candidates}
        candidates = [eligible[item['url']] for item in choices if item['url'] in eligible]
    if not row['duration'] and len(candidates) != 1:
        # Without a duration, multiple editions need a manual choice.
        candidates = []
    return choices[:8], candidates[:3]


def load_lists(path):
    result = {}
    try:
        if path.stat().st_size > MAX_BYTES:
            return result
        for card in json.loads(path.read_text(encoding='utf-8')):
            source = public_url(card['source'], short=False)
            rows = [song(r['title'], r['artist'], r['duration'], r['ref']) for r in card['items']]
            if rows and all(r['ref'] and r['duration'] for r in rows):
                result[source] = snapshot(card['name'], source, rows)
    except (ValueError, TypeError, KeyError, OSError):
        return {}
    return result


def extension(db, pid, info):
    # Add an unseen tail only if every old slot still matches the same position.
    # Never rebuild, overwrite or reinstate songs removed by the listener.
    if not pid or not info['source']:
        return []
    current = db.execute('SELECT slot,ref FROM list_slots WHERE playlist_id=? ORDER BY slot', (pid,)).fetchall()
    rows = info['items']
    if not current or len(rows) <= len(current) or any(
            slot != i or not ref or rows[i]['ref'] != ref for i, (slot,ref) in enumerate(current)):
        return []
    return rows[len(current):]


def register(app, store, body, text_field):
    import threading
    previews, lock = {}, threading.Lock()

    @app.get('/api/playlist-copies/saved')
    def saved_lists():
        return jsonify(lists=[dict(name=item['name'], source=source, count=len(item['items']))
                              for source,item in store.saved_lists.items()])

    @app.post('/api/playlist-copies/preview')
    def preview():
        data = body()
        if 'text' in data:
            info = pasted(text_field(data,'text',200000))
        elif 'saved' in data:
            source = public_url(text_field(data,'saved',4000), short=False)
            if source not in store.saved_lists:
                abort(404,'This saved list is unavailable. Paste the Spotify link.')
            info = dict(store.saved_lists[source], saved=True)
        else:
            info = read_public(text_field(data,'url',4000))
            saved = store.saved_lists.get(info.get('source'))
            if saved and info['limited'] and len(saved['items']) > len(info['items']) and all(
                    x['ref'] == y['ref'] for x,y in zip(info['items'],saved['items'])):
                info = dict(saved, saved=True)
        if info.get('saved'):
            info['items'] = [dict(row) for row in info['items']]
        if 'track' in info:
            return jsonify(info)
        with store.db() as db:
            match_library(db, info['items'])
            existing = db.execute('SELECT playlist_id FROM list_copies WHERE source=?',(info['source'],)).fetchone()
        nonce = uuid.uuid4().hex
        with lock:
            while len(previews) >= 6:
                previews.pop(next(iter(previews)))
            previews[nonce] = (time.monotonic(),info)
        with store.db() as db:
            extra = len(extension(db, existing[0], info)) if existing else 0
        return jsonify(**info, preview=nonce, existing=existing[0] if existing else None, extra=extra)

    @app.post('/api/playlist-copies')
    def create():
        data = body()
        nonce = text_field(data,'preview',32)
        name = text_field(data,'name',80)
        with lock:
            when, info = previews.get(nonce, (0,None))
        if info is None or time.monotonic() - when > 900:
            abort(409,'This preview expired. Preview your playlist again.')
        with store.db() as db:
            db.execute('BEGIN IMMEDIATE')
            existing = db.execute('SELECT playlist_id FROM list_copies WHERE source=? OR playlist_id=?',
                                  (info['source'],nonce)).fetchone()
            if existing:
                pid = existing[0]
                if data.get('extend') is True:
                    tail = extension(db,pid,info)
                    if not tail:
                        abort(409, 'This list changed. Preview it again.')
                    start = len(info['items']) - len(tail)
                    for slot, row in enumerate(tail,start):
                        db.execute('INSERT INTO list_slots VALUES (?,?,?,?,?,?,NULL,NULL)',
                                   (pid,slot,row['title'],row['artist'],row['duration'],row['ref']))
                        if row.get('track_id') and db.execute('SELECT 1 FROM tracks WHERE id=?',(row['track_id'],)).fetchone():
                            attach(db,dict(playlist_id=pid,slot=slot),row['track_id'])
                    db.execute('UPDATE list_copies SET limited=? WHERE playlist_id=?',(int(info['limited']),pid))
                return jsonify(id=pid,existing=True)
            rows = [dict(r) for r in info['items']]
            match_library(db, rows)
            db.execute('INSERT INTO playlists VALUES (?,?,?)',(nonce,name,time.time()))
            db.execute('INSERT INTO list_copies VALUES (?,?,?)',(nonce,info['source'] or None,int(info['limited'])))
            db.executemany('INSERT INTO list_slots VALUES (?,?,?,?,?,?,?,NULL)',
                           [(nonce,i,r['title'],r['artist'],r['duration'],r['ref'],r['track_id']) for i,r in enumerate(rows)])
            db.executemany('INSERT INTO playlist_tracks VALUES (?,?,?)',
                           [(nonce,r['track_id'],i) for i,r in enumerate(rows) if r['track_id']])
            if data.get('find_missing') is True:
                for row in db.execute('SELECT * FROM list_slots WHERE playlist_id=? AND track_id IS NULL ORDER BY slot',
                                      (nonce,)).fetchall():
                    enqueue(db,row)
        return jsonify(id=nonce), 201

    @app.get('/api/playlist-copies/<pid>')
    def detail(pid):
        with store.db() as db:
            db.execute('BEGIN')
            entry = db.execute('SELECT c.*,p.name FROM list_copies c JOIN playlists p ON p.id=c.playlist_id WHERE c.playlist_id=?',
                               (pid,)).fetchone()
            if not entry:
                abort(404,'This playlist no longer exists.')
            rows = db.execute("""SELECT s.*,j.status,j.provider FROM list_slots s LEFT JOIN jobs j ON j.id=s.job_id
                                 WHERE s.playlist_id=? ORDER BY slot""",(pid,))
            return jsonify(**dict(entry),items=[dict(row) for row in rows])

    @app.post('/api/playlist-copies/<pid>')
    def change(pid):
        data = body()
        action = text_field(data,'action',20)
        with store.db() as db:
            db.execute('BEGIN IMMEDIATE')
            if not db.execute('SELECT 1 FROM list_copies WHERE playlist_id=?',(pid,)).fetchone():
                abort(404,'This playlist no longer exists.')
            if action == 'stop':
                return jsonify(stopped=drop_pending(db,pid))
            if action in ('batch','rescan','retry_matches','save_all'):
                if action == 'rescan':
                    rows = [dict(r) for r in db.execute("""SELECT s.* FROM list_slots s LEFT JOIN jobs j ON s.job_id=j.id
                        WHERE s.playlist_id=? AND s.track_id IS NULL AND (j.id IS NULL OR j.status IN ('failed','needs_match'))
                        ORDER BY slot""", (pid,))]
                    match_library(db, rows)
                    added = 0
                    for row in rows:
                        if row['track_id'] and attach(db, row, row['track_id']):
                            if row['job_id']:
                                db.execute('DELETE FROM jobs WHERE id=?', (row['job_id'],))
                            added += 1
                    return jsonify(added=added)
                if db.execute("""SELECT 1 FROM list_slots s JOIN jobs j ON s.job_id=j.id
                    WHERE s.playlist_id=? AND j.status IN ('working','queued')""",(pid,)).fetchone():
                    abort(409,'A batch is already running.')
                if action == 'retry_matches':
                    queued = db.execute("""UPDATE jobs SET status='queued',message='',selected_url=NULL,updated=?
                        WHERE id IN (SELECT s.job_id FROM list_slots s JOIN jobs j ON j.id=s.job_id
                            WHERE s.playlist_id=? AND s.track_id IS NULL AND j.provider='playlist'
                            AND j.status IN ('failed','needs_match') ORDER BY s.slot LIMIT 10)""",
                                        (time.time(), pid)).rowcount
                    return jsonify(queued=queued), 202
                if action == 'save_all':
                    db.execute("""UPDATE jobs SET status='queued',message='',updated=? WHERE provider='playlist'
                        AND status IN ('failed','needs_match') AND id IN
                        (SELECT job_id FROM list_slots WHERE playlist_id=? AND track_id IS NULL)""", (time.time(), pid))
                rows = db.execute("""SELECT * FROM list_slots WHERE playlist_id=?
                            AND track_id IS NULL AND job_id IS NULL ORDER BY slot LIMIT ?""",
                                  (pid,MAX_ROWS if action=='save_all' else 10)).fetchall()
                queued = db.execute("""SELECT COUNT(*) FROM list_slots s JOIN jobs j ON s.job_id=j.id
                    WHERE s.playlist_id=? AND j.status='queued'""", (pid,)).fetchone()[0]
                for row in rows:
                    enqueue(db,row)
                    queued += 1
                return jsonify(queued=queued), 202
            slot = data.get('slot')
            if type(slot) is not int or not 0 <= slot < MAX_ROWS:
                abort(400,'Choose a song.')
            row = db.execute("""SELECT s.*,j.status FROM list_slots s LEFT JOIN jobs j ON s.job_id=j.id
                WHERE s.playlist_id=? AND slot=?""",(pid,slot)).fetchone()
            if not row or row['track_id'] or row['status'] in ('working','queued'):
                abort(409,'This selection changed. Reopen your playlist.')
            if row['job_id']:
                db.execute('DELETE FROM jobs WHERE id=?',(row['job_id'],))
            if action == 'link':
                track = text_field(data,'track_id',200)
                if not db.execute('SELECT 1 FROM tracks WHERE id=?',(track,)).fetchone():
                    abort(404,'Song no longer saved.')
                if not attach(db,row,track):
                    abort(409,'That recording is already used for another song.')
                return jsonify(track_id=track)
            if action != 'pick':
                abort(400,'Unknown playlist action.')
            provider, url = importer.normalize_link(text_field(data,'url',2000))
            if provider != 'youtube':
                abort(400,'Select a recording from the search results.')
            existing = store.saved_source(db,url)
            if existing:
                saved = db.execute('SELECT * FROM tracks WHERE id=?',(existing['id'],)).fetchone()
                if data.get('video_audio') is not True and not fits(row,saved):
                    abort(409,'That saved recording does not match this song.')
                if not attach(db,row,existing['id']):
                    abort(409,'That recording is already used for another song.')
                return jsonify(track_id=existing['id'])
            return jsonify(id=enqueue(db,row,url,video=data.get('video_audio') is True)), 202


def enqueue(db, row, url=None, *, video=False):
    job = uuid.uuid4().hex
    # The job is linked to one pending slot. It never contains a Spotify stream.
    stamp = time.time()
    db.execute("""INSERT INTO jobs(id,url,provider,status,title,created,updated,video_url)
                  VALUES (?,?,?,'queued',?,?,?,?)""",
               (job,url or 'muso-copy-' + job,'youtube' if url else 'playlist',
                (row['title'] + ' · ' + row['artist'])[:300],stamp,stamp,url if video else None))
    db.execute('UPDATE list_slots SET job_id=? WHERE playlist_id=? AND slot=?',
               (job,row['playlist_id'],row['slot']))
