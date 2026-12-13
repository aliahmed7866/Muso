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
            rows = [song(r[title], r[artist].replace(';', ', ')) if len(r) > max(artist, title) else None for r in reader if r]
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

def fits(row, candidate, strict=False):
    duration = candidate['duration'] or 0
    if strict and (not duration or recordings.excluded(candidate['title'])):
        return False
    if row['duration'] and duration and abs(row['duration'] - duration) > 5:
        return False
    target = identity(row['title'], row['artist'])
    if not all(target):
        return False
    actual = identity(candidate['title'], candidate['artist'])
    if actual == target:
        return True
    # Spotify sometimes omits the remaster label. Require both lengths and
    # preserve an edition that the listener explicitly requested.
    plain = identity(row['title'], row['artist'], ignore_remaster=True)
    return bool(row['duration'] and duration and plain == target and
                plain == identity(candidate['title'], candidate['artist'], ignore_remaster=True))


def spotify_source(row):
    return 'https://open.spotify.com/track/' + row['ref'] if row['ref'] else None


def library_index(db):
    index = {}
    for candidate in db.execute(
        "SELECT id,title,artist,duration,liked,plays,created FROM tracks ORDER BY liked DESC,plays DESC,created,id"
    ):
        name = identity(candidate['title'], candidate['artist'], ignore_remaster=True)
        index.setdefault(name, []).append(candidate)
    return index


def library_match(db, row, index):
    source = spotify_source(row)
    if source:
        existing = db.execute("SELECT track_id FROM track_sources WHERE url=?", (source,)).fetchone()
        if existing:
            return existing[0]
    name = identity(row['title'], row['artist'], ignore_remaster=True)
    candidates = [item for item in index.get(name, []) if fits(row, item)
                  and (not row['duration'] or item['duration'])]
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
    if row:
        attach(db, row, track_id)


def attach(db, row, track_id):
    """Insert at the missing position. Never rebuild or reorder an edited playlist."""
    pid, slot = row['playlist_id'], row['slot']
    if db.execute('SELECT 1 FROM playlist_tracks WHERE playlist_id=? AND track_id=?', (pid,track_id)).fetchone():
        if db.execute('SELECT 1 FROM list_slots WHERE playlist_id=? AND track_id=?', (pid,track_id)).fetchone():
            # A single saved recording cannot stand in for two different entries.
            db.execute('UPDATE list_slots SET job_id=NULL WHERE playlist_id=? AND slot=?', (pid,slot))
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


def auto_candidates(row):
    artist = row['artist'].split(', ')[0][:70]
    query = (artist + ' ' + row['title'])[:160]
    choices = importer.studio_search(query, lambda hit: fits(row, hit, strict=True))
    candidates = [item for item in choices if fits(row, item, strict=True)]
    if row['duration']:
        candidates.sort(key=lambda item: (
            identity(item['title'], item['artist']) != identity(row['title'], row['artist']),
            item.get('kind') not in ('Release audio', 'Audio to verify'),
            abs(item['duration'] - row['duration']),
        ))
    elif len(candidates) != 1:
        # Pasted lists may supply no length. Keep the choice when versions
        # cannot be distinguished from title and artist alone.
        candidates = []
    return choices, candidates[:3]


def register(app, store, body, text_field):
    import threading
    previews, lock = {}, threading.Lock()

    @app.post('/api/playlist-copies/preview')
    def preview():
        data = body()
        info = pasted(text_field(data,'text',200000)) if 'text' in data else read_public(text_field(data,'url',4000))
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
        return jsonify(**info, preview=nonce, existing=existing[0] if existing else None)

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
                return jsonify(id=existing[0],existing=True)
            rows = [dict(r) for r in info['items']]
            match_library(db, rows)
            db.execute('INSERT INTO playlists VALUES (?,?,?)',(nonce,name,time.time()))
            db.execute('INSERT INTO list_copies VALUES (?,?,?)',(nonce,info['source'] or None,int(info['limited'])))
            db.executemany('INSERT INTO list_slots VALUES (?,?,?,?,?,?,?,NULL)',
                           [(nonce,i,r['title'],r['artist'],r['duration'],r['ref'],r['track_id']) for i,r in enumerate(rows)])
            db.executemany('INSERT INTO playlist_tracks VALUES (?,?,?)',
                           [(nonce,r['track_id'],i) for i,r in enumerate(rows) if r['track_id']])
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
            if action in ('batch','rescan','retry_matches'):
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
                rows = db.execute("""SELECT * FROM list_slots WHERE playlist_id=?
                            AND track_id IS NULL AND job_id IS NULL ORDER BY slot LIMIT 10""", (pid,)).fetchall()
                queued = 0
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
