"""Find a few more recordings around the listener's favourites."""
import hashlib
import json
import math
import random
import re
import shutil
import time
import unicodedata
from datetime import date

import importer
import presets
import recordings


def key(value):
    value = unicodedata.normalize('NFKD', value.casefold())
    return ''.join(c for c in value if c.isalnum())


def song_key(title, artist):
    artist = artist_name(artist)
    prefix = artist + ' - '
    if title.casefold().startswith(prefix.casefold()):
        title = title[len(prefix):]
    title = re.sub(r'\s*[\[(](?:official[^)\]]*|audio|lyrics?|(?:\d{4} )?remaster[^)\]]*)[\])]', '', title, flags=re.I)
    title = re.sub(r'\s+-\s+(?:official audio|(?:\d{4} )?remaster(?:ed)?)$', '', title, flags=re.I)
    return key(title), key(artist)


def artist_name(artist):
    return re.sub(r'\s*(?:- Topic|VEVO| Official)$', '', artist.split(',')[0], flags=re.I).strip()


def feedback_key(kind, title, artist):
    song, performer = song_key(title, artist)
    return performer if kind == 'artist' else f'{performer}:{song}'


def is_blocked(db, title, artist):
    return db.execute("""
        SELECT 1 FROM discovery_feedback
        WHERE (kind='artist' AND value=?) OR (kind='song' AND value=?)
    """, (feedback_key('artist', title, artist), feedback_key('song', title, artist))).fetchone()


def same_recording(db, metadata):
    """Only merge near-identical durations with matching, version-aware credits."""
    title = metadata.get('title') or ''
    artist = metadata.get('artist') or ''
    duration = float(metadata.get('duration') or 0)
    if not title.strip() or not artist.strip() or duration < 30 or not math.isfinite(duration):
        return None
    if key(artist_name(artist)) in ('unknownartist', 'youtube', 'variousartists'):
        return None

    def identity(title, artist):
        performer = re.sub(r'\s*(?:- Topic|VEVO)$', '', artist, flags=re.I).strip()
        prefix = performer + ' - '
        if title.casefold().startswith(prefix.casefold()):
            title = title[len(prefix):]
        title = re.sub(r'\s*[\[(](?:official audio|official music video|audio)[\])]\s*$', '', title, flags=re.I)
        return key(title), key(performer)

    wanted = identity(title, artist)
    album = key(metadata.get('album') or '')
    for row in db.execute("""
        SELECT id,title,artist,album FROM tracks WHERE duration BETWEEN ? AND ?
        ORDER BY created,id
    """, (duration - 2, duration + 2)):
        existing_album = key(row['album'])
        if album and existing_album and album != existing_album:
            continue
        if identity(row['title'], row['artist']) == wanted:
            return row


TOP_GENRES = ('Bedroom Pop', 'Art Pop', 'Desi Pop', 'Soft Rock')
DEFAULT_SETTINGS = {
    'mode': 'balanced', 'seeds': 'library', 'focus': ', '.join(TOP_GENRES), 'batch_size': 5, 'daily_limit': 5,
    'studio_only': True, 'allow_live': False, 'allow_remixes': False, 'allow_covers': False, 'long_tracks': False,
    'picks': [], 'exclude_anime': True, 'profile_mode': 'blend', 'profile_focus': 'auto', 'profile_guide': True,
}


def anime_labelled(metadata):
    """Use explicit labels, never language or an artist's nationality."""
    # sqlite3.Row and dictionaries are both used for seeds.
    values = dict(metadata)
    labels = ' '.join(str(values.get(name) or '') for name in ('title', 'genre', 'album'))
    labels = unicodedata.normalize('NFKC', labels)
    return bool(re.search(r'\b(?:anime|ani[\s-]?songs?|anison)\b|アニメ|アニソン', labels, re.I))


def allowed_style(metadata, config):
    return not config.get('exclude_anime', True) or not anime_labelled(metadata)


def style_focuses(config):
    return [part.strip() for part in config['focus'].split(',')
            if part.strip() and allowed_style({'genre': part}, config)]


def validate_settings(update, current=None):
    if not isinstance(update, dict) or set(update) - DEFAULT_SETTINGS.keys():
        raise ValueError('Choose valid discovery settings.')
    result = dict(current or DEFAULT_SETTINGS)
    for name, value in update.items():
        if name in ('batch_size', 'daily_limit'):
            if type(value) is not int or not 1 <= value <= 10:
                raise ValueError('Song limits must be whole numbers from 1 to 10.')
        elif name in ('studio_only', 'allow_live', 'allow_remixes', 'allow_covers', 'long_tracks', 'exclude_anime', 'profile_guide'):
            if type(value) is not bool:
                raise ValueError('Version choices must be true or false.')
        elif name == 'picks':
            if (not isinstance(value, list) or len(value) > 3
                    or any(not isinstance(a, str) or a not in presets.SONGS for a in value)
                    or len(value) != len(set(value))):
                raise ValueError('Choose up to three different artists from the list.')
            value = list(value)
        elif name == 'profile_mode':
            if value not in ('off', 'blend', 'strong'):
                raise ValueError('Choose a valid profile setting.')
        elif name == 'profile_focus':
            if not isinstance(value, str) or not re.fullmatch('[a-z]{1,16}', value):
                raise ValueError('Choose a valid style.')
        elif name == 'mode':
            if value not in ('familiar', 'balanced', 'adventurous'):
                raise ValueError('Choose familiar, balanced or adventurous discovery.')
        elif name == 'seeds':
            if value not in ('library', 'liked', 'recent'):
                raise ValueError('Choose library, liked songs or recent listening.')
        elif name == 'focus':
            if not isinstance(value, str) or len(value) > 150 or len(value.split(',')) > 6:
                raise ValueError('Add up to six styles separated by commas, within 150 characters.')
            parts = {}
            for part in value.split(','):
                cleaned = ' '.join(part.split())
                if cleaned:
                    parts.setdefault(key(cleaned), cleaned)
            value = ', '.join(parts.values())
            if len(value) > 150:
                raise ValueError('Keep style guidance within 150 characters, including separators.')
        result[name] = value
    if 'focus' in update and 'profile_guide' not in update and (
            current is None or result['focus'] != current['focus']):
        # Preserve custom guidance on upgrade, including an intentional clear.
        result['profile_guide'] = result['focus'] == DEFAULT_SETTINGS['focus']
    return result


def settings(db):
    row = db.execute("SELECT value FROM preferences WHERE key='discovery_settings'").fetchone()
    try:
        saved = json.loads(row[0]) if row else {}
        # Upgrade the previous empty default once. Preserve custom styles and
        # an intentional clear saved with this version's exclude_anime field.
        if isinstance(saved, dict) and 'exclude_anime' not in saved and not saved.get('focus'):
            saved['focus'] = DEFAULT_SETTINGS['focus']
        return validate_settings(saved)
    except (ValueError, TypeError):
        return dict(DEFAULT_SETTINGS)


def apply_picks(tracks, config):
    """Use the same explicit preferences in local mixes, without editing saved tags."""
    artists = {key(a) for a in config.get('picks', [])}
    styles = set() if config.get('profile_guide') else {key(s) for s in style_focuses(config)}
    if not (artists or styles):
        return
    for track in tracks:
        bonus = 2.5 if artists and key(artist_name(track['artist'])) in artists else 0
        if styles and key(track.get('genre') or '') in styles:
            bonus += 1.25
        if bonus:
            track['affinity'] = min(7, track.get('affinity', 0) + bonus)


def allowed_version(title, duration, config):
    if not 30 <= duration <= (1800 if config['long_tracks'] else 540):
        return False
    return not recordings.excluded(title, recordings.options(config).get('versions', ()))


def candidate(entry, config=None):
    config = config or DEFAULT_SETTINGS
    title, artist = entry.get('title'), entry.get('artist')
    if not isinstance(title, str) or not isinstance(artist, str) or not entry.get('url'):
        return None
    if (not isinstance(entry.get('duration'), (float, int)) or not allowed_style(entry, config)
            or not allowed_version(title, entry['duration'], config)):
        return None
    raw = dict(entry, channel=artist, artist='')
    if not recordings.classify(raw, **recordings.options(config)):
        return None
    title, artist = recordings.song_fields(dict(raw, artist=artist))
    return (title, artist) if title.strip() and artist.strip() else None


def seeds_for(db, config=None):
    config = config or DEFAULT_SETTINGS
    condition = {'library': '1', 'liked': 't.liked=1',
                 'recent': "t.last_played IS NOT NULL AND t.last_played>=?"}[config['seeds']]
    args = (time.time() - 30 * 86400,) if config['seeds'] == 'recent' else ()
    rows = db.execute(f"""
        SELECT t.title,t.artist,t.genre,t.album,t.liked,t.plays,t.last_played FROM tracks AS t
        LEFT JOIN daily_discovery AS d ON t.id=d.track_id
        WHERE trim(t.artist) NOT IN ('', 'Unknown artist', 'YouTube')
          AND (d.track_id IS NULL OR t.liked=1 OR t.plays>0) AND ({condition})
        ORDER BY t.liked DESC, t.last_played DESC, t.plays DESC, t.created DESC LIMIT 200
    """, args)
    blocked = {(r['kind'], r['value']) for r in db.execute('SELECT kind,value FROM discovery_feedback')}
    return [row for row in rows if ('artist', key(artist_name(row['artist']))) not in blocked
            and ('song', feedback_key('song', row['title'], row['artist'])) not in blocked
            and allowed_style(row, config)]


def discovery_queries(seeds, blocked_artists, rng, config=None, *, from_song=False, sound=None):
    config = config or DEFAULT_SETTINGS
    if from_song or config.get('profile_mode') == 'off':
        sound = None
    def affinity(seed):
        return sound.affinity(seed['artist'], seed['genre'], config) if sound else ('', 0)
    by_artist = {}
    for seed in seeds:
        name = artist_name(seed['artist'])
        if key(name) and key(name) not in blocked_artists and allowed_style(seed, config):
            by_artist.setdefault(key(name), (name, seed))
    choices = sorted(by_artist.values(), key=lambda pair: rng.random() ** (
        1 / ((1 + 3 * pair[1]['liked'] + math.log1p(max(0, pair[1]['plays']))) * (1 + affinity(pair[1])[1]))
    ), reverse=True)[:3]
    focuses = [] if from_song else style_focuses(config)
    # Leave a custom style list (including a deliberate clear) alone.
    use_styles = sound and config.get('profile_guide', False)
    if use_styles:
        focuses = sound.searches(rng, config)
    # Reserve a query for every selected style before the nine-query budget.
    # Previously the fourth style could disappear behind six artist queries.
    label = 'Your sound' if use_styles else 'Your style guidance'
    queries = [(f"{focus} music official audio", '', True, f"{label}: {focus}.")
               for focus in focuses] if config['mode'] != 'familiar' else []
    # Six genres and three explicit references fit inside the existing nine
    # searches. A song-specific request always stays about that song.
    if not from_song and config['mode'] != 'familiar':
        for name in config.get('picks', []):
            song = presets.SONGS[name]
            if key(name) not in blocked_artists:
                queries.append((f"{name} {song} similar songs official audio", name, True,
                                f"Based on your pick {song} by {name}."))
    for index, (artist, seed) in enumerate(choices):
        focus = focuses[index % len(focuses)] if focuses else seed['genre']
        if use_styles:
            code = affinity(seed)[0]
            focus = sound.styles[code]['query'] if code else seed['genre']
        if from_song and config['mode'] != 'familiar':
            queries.append((f"{seed['title'][:45]} {artist[:45]} similar songs official audio", artist, True,
                            f"Based on {seed['title']} by {artist}."))
        if config['mode'] != 'familiar':
            anchor = focus or seed['title']
            queries.append((f"{anchor} {artist} similar artists official audio", artist, True,
                            f"Search guided by {artist}" + (f" and {focus}." if focus else '.')))
        if config['mode'] != 'adventurous':
            queries.append((f"{artist} {focus} official audio", artist, False,
                            f"More from {artist}" + (f" with {focus} guidance." if focus else '.')))
    if config['exclude_anime']:
        # Both importers cap search text at 160 characters; retain exclusions.
        queries = [(query[:135] + ' -anime -anisong -anison', artist, explore, reason)
                   for query, artist, explore, reason in queries]
    return queries[:9]


def cached_search(store, query, config=None, *, batch=None):
    # One worker owns this small cache. Every reuse still applies current exclusions,
    # library membership and duplicate checks. Separate caches for different version choices.
    now = time.monotonic()
    store.discovery_cache = {q: v for q, v in store.discovery_cache.items() if now - v[0] < 300}
    options = recordings.options(config or DEFAULT_SETTINGS)
    cache_key = (query, options['versions']) if options else query
    if batch:  # A starter retry should search again, even after an empty result.
        cache_key = (batch, cache_key)
    if cache_key not in store.discovery_cache:
        results = importer.search(query, **options)
        if len(store.discovery_cache) >= 24:
            del store.discovery_cache[next(iter(store.discovery_cache))]
        store.discovery_cache[cache_key] = (now, results)
    return store.discovery_cache[cache_key][1]


def run(store, day, manual=False, context=None, *, review=False):
    # Review is a read-only, user-initiated search. No job, quota or audio writes.
    with store.db() as db:
        # Settings and their revision must come from the same SQLite snapshot.
        db.execute('BEGIN')
        context = context or store.discovery_status(db)
        if not review and not store.can_discover(store.discovery_status(db), manual, context):
            return
        config = context['settings']
        starter = context.get('starter') if manual else None
        if starter:
            # Always use studio-only defaults for a first download.
            config = dict(DEFAULT_SETTINGS, focus=', '.join(starter['styles']),
                          picks=starter['picks'], profile_mode='off', profile_guide=False)
            seeds = []
        else:
            seeds = seeds_for(db, config)
        seed_id = ''
        if manual:
            requested = db.execute("SELECT value FROM preferences WHERE key='discovery_seed'").fetchone()
            seed_id = requested[0] if requested else ''
            selected = db.execute("""
                SELECT t.title,t.artist,t.genre,t.album,t.liked,t.plays FROM tracks t
                JOIN preferences p ON p.value=t.id WHERE p.key='discovery_seed'
            """).fetchone()
            if selected is not None:
                seeds = [selected]
            elif seed_id:
                raise importer.ImportFailure('The starting song was removed. Choose another song or start a general discovery batch.')
        feedback = {(row['kind'], row['value']) for row in db.execute('SELECT kind,value FROM discovery_feedback')}
        known_artists = {key(artist_name(row[0])) for row in db.execute('SELECT DISTINCT artist FROM tracks')}
        recent_artists = {key(artist_name(row['artist'])) for row in db.execute("""
            SELECT t.artist FROM daily_discovery d JOIN tracks t ON d.track_id=t.id
            ORDER BY t.created DESC LIMIT 12
        """)}
    blocked_artists = {value for kind, value in feedback if kind == 'artist'}

    def gate(db):
        if review:
            if store.discovery_status(db)['revision'] != context['revision']:
                raise importer.ImportFailure('Discovery preferences changed. Refresh these suggestions.')
            return None
        if not store.can_discover(store.discovery_status(db), manual, context):
            return 'stopped'
        if seed_id and not db.execute('SELECT 1 FROM tracks WHERE id=?', (seed_id,)).fetchone():
            raise importer.ImportFailure('The starting song was removed. Choose another song or start a general discovery batch.')
        if (day != date.today().isoformat()
                or db.execute("SELECT 1 FROM jobs WHERE status='queued' LIMIT 1").fetchone()):
            return 'yield'

    def mode_accepts(performer):
        known = key(artist_name(performer)) in known_artists
        return (config['mode'] != 'familiar' or known) and (config['mode'] != 'adventurous' or not known)

    rng = random.SystemRandom()
    matches, seen, failures = [], set(), []
    sound = store.sound if not seed_id and config.get('profile_mode') != 'off' else None
    if starter:
        # The worker processes one saved track per pass. Keep rejected sources
        # out of later passes and cap network attempts until an explicit retry.
        if store.starter_attempts[0] != context['token']:
            store.starter_attempts = (context['token'], set())
        attempted = store.starter_attempts[1]
        seen.update(attempted)
    queries = discovery_queries(seeds, blocked_artists, rng, config, from_song=bool(seed_id), sound=sound)
    selected_names = {key(a) for a in config.get('picks', [])} if not seed_id else set()
    if review:
        if not queries:
            raise importer.ImportFailure('Add style guidance or choose different starting songs in Discovery settings.')
        # Sample both personal and style queries with a smaller mobile-data budget.
        picks = [item for item in queries if item[2] and key(item[1]) in selected_names]
        personal = [item for item in queries if item[1] and item not in picks]
        styles = [item for item in queries if not item[1]]
        rng.shuffle(picks)
        rng.shuffle(personal)
        if not sound or not config.get('profile_guide'):
            rng.shuffle(styles)
        reserve = max(0, 2 - len(picks))
        queries = (picks[:2] + personal[:reserve] + styles + picks[2:] + personal[reserve:])[:4]

    for query, artist, explore, reason in queries:
        with store.db() as db:
            result = gate(db)
            if result:
                return result
        try:
            if review:
                entries = importer.search(query, **recordings.options(config))
            elif starter:
                entries = cached_search(store, query, config, batch=context['token'])
            else:
                entries = cached_search(store, query, config)
        except importer.ImportFailure as exc:
            failures.append(exc)
            continue
        for rank, entry in enumerate(entries):
            info = candidate(entry, config)
            if info is None or entry['url'] in seen:
                continue
            title, performer = info
            artist_key = key(artist_name(performer))
            if not mode_accepts(performer) or artist_key in blocked_artists:
                continue
            if ('song', feedback_key('song', title, performer)) in feedback:
                continue
            if not explore and artist_key != key(artist):
                continue
            seen.add(entry['url'])
            # Artist variety is stronger than the small new-artist bonus in Balanced.
            score = 4 * (artist_key not in recent_artists) + 2 * (artist_key not in known_artists)
            if artist_key in selected_names:
                score += 2.4
            elif key(artist) in selected_names:
                score += 0.35
            score += entry['artist'].casefold().endswith(' - topic')
            score += 0.6 / (rank + 1)  # A modest preference for higher source ranks.
            reason_for_song = reason
            if sound:
                code, bonus = sound.affinity(performer, entry.get('genre'), config)
                if code:
                    # A profile match cannot cancel a recent-artist penalty.
                    score += min(2.6, bonus * 1.35)
                    reason_for_song = reason + ' Fits ' + sound.styles[code]['label'] + '.'

            explanation = reason_for_song + (' New artist to your library.' if artist_key not in known_artists
                                     else ' Artist already in your library.')
            matches.append((score, rng.random(), entry, title, performer, explanation))
    if queries and len(failures) == len(queries):
        raise failures[-1]
    if review:
        picks, extra, performers, identities = [], [], set(), set()
        with store.db() as db:
            db.execute('BEGIN')
            gate(db)
            pending = {row[0] for row in db.execute(
                "SELECT coalesce(selected_url,url) FROM jobs WHERE status IN ('queued','working','needs_match')")}
            for _, _, entry, title, performer, reason in sorted(matches, key=lambda match: match[:2], reverse=True):
                identity = song_key(title, performer)
                song = dict(title=title, artist=performer, duration=entry['duration'], url=entry['url'], reason=reason,
                            kind=entry.get('kind', ''))
                if (identity in identities or entry['url'] in pending or store.saved_source(db, entry['url'])
                        or same_recording(db, song) or is_blocked(db, title, performer)):
                    continue
                identities.add(identity)
                (extra if identity[1] in performers else picks).append(song)
                performers.add(identity[1])
        if not picks and failures:
            raise failures[-1]
        return (picks + extra)[:10]
    for _, _, entry, title, performer, reason in sorted(matches, key=lambda match: match[:2], reverse=True):
        with store.db() as db:
            result = gate(db)
            if result:
                return result
            if store.saved_source(db, entry['url']) or same_recording(db, {
                'title': title, 'artist': performer, 'duration': entry['duration']
            }) or is_blocked(db, title, performer):
                continue
        if starter:
            if len(attempted) >= 2 * starter['target']:
                raise importer.ImportFailure('Some songs were unavailable. Try again later.')
            attempted.add(entry['url'])
        folder = store.temp / ('discovery-' + hashlib.sha256(entry['url'].encode()).hexdigest()[:20])
        shutil.rmtree(folder, ignore_errors=True)
        try:
            path, metadata = importer.download(entry['url'], folder, **recordings.options(config))
            if key(metadata['title']) == key(entry['title']):
                metadata['title'] = title
            if key(metadata['artist']) == key(entry['artist']):
                metadata['artist'] = performer
            if (not mode_accepts(metadata['artist']) or not allowed_style(metadata, config)
                    or not allowed_version(metadata['title'], metadata['duration'], config)):
                continue
            if store.add_track(path, metadata, discovery_day=day, manual=manual,
                               discovery_context=context, discovery_reason=reason):
                return 'saved'
        except importer.ImportFailure as exc:
            failures.append(exc)
        finally:
            shutil.rmtree(folder, ignore_errors=True)
    if failures:
        raise failures[-1]
