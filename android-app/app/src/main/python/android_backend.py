"""In-process Muso backend: no socket, server, shell or Termux dependency."""
import json
import math
import random
import unicodedata
import re
import threading
import time
from pathlib import Path

_web = None
_store = None


def start(root, assets, worker=True):
    global _web, _store
    if _web is not None:
        return
    from app import create_app
    import importer
    import android_downloader
    try:
        import java
    except ImportError:
        pass  # Desktop backend tests do not have Android Java classes.
    else:
        import android_challenge
    importer.search = android_downloader.search
    importer.download = android_downloader.download
    _web = create_app(root)
    _web.template_folder = str(Path(assets) / 'templates')
    _web.static_folder = str(Path(assets) / 'static')
    _store = _web.extensions['store']
    import taste
    # Optional, personal-build playlist snapshots contain metadata only.
    cards = Path(assets) / 'playlist-lists.json'
    if cards.is_file() and not (Path(assets) / 'starter.flag').exists():
        import playlist_copy
        _store.saved_lists = playlist_copy.load_lists(cards)
    _store.starter_enabled = True  # Both editions support onboarding on an empty installation.
    _store.sound = None if (Path(assets) / 'starter.flag').is_file() else taste.load(assets, root)
    # Discovery remains opt-in on a fresh Android install, avoiding unexpected downloads.
    with _store.db() as db:
        db.execute("INSERT OR IGNORE INTO preferences VALUES ('discovery','0')")
    if worker:
        threading.Thread(target=_store.worker, daemon=True, name='muso-imports').start()


def asset(path):
    if path != '/' and not re.fullmatch(r'/static/[a-zA-Z0-9_.-]+', path):
        raise ValueError('Unknown app resource')
    with _web.test_client() as client:
        response = client.get(path, base_url='http://localhost')
        if response.status_code != 200:
            raise ValueError('App resource unavailable')
        data = response.get_data()
        if path == '/':
            data = data.replace(b'<script defer src="/static/sound.js">',
                                b'<script defer src="/static/android.js"></script><script defer src="/static/sound.js">')
        return response.mimetype, data


def api(path, method, body):
    if not path.startswith('/api/') or '#' in path or '..' in path:
        raise ValueError('Invalid API path')
    if method not in ('GET', 'POST', 'PATCH', 'DELETE') or path.endswith('/audio') or path == '/api/upload':
        raise ValueError('Invalid API operation')
    with _web.test_client() as client:
        response = client.open(path, method=method, base_url='http://localhost',
                               headers={'X-Muso-Token': _store.token},
                               json=json.loads(body) if body else None)
        return json.dumps({'status': response.status_code, 'data': response.get_json()})


def items(ids):
    ids = json.loads(ids)
    if not isinstance(ids, list) or len(ids) > 10000 or not all(isinstance(value, str) and len(value) <= 200 for value in ids):
        raise ValueError('Queue is too large')
    tracks = {}
    requested = list(dict.fromkeys(ids))
    with _store.db() as db:
        for offset in range(0, len(requested), 900):
            batch = requested[offset:offset + 900]
            rows = db.execute('SELECT id,title,artist,album,filename FROM tracks WHERE id IN (' + ','.join('?' for _ in batch) + ')', batch)
            tracks.update((row['id'], dict(row)) for row in rows)
    result = []
    for track_id in ids:
        track = tracks.get(track_id)
        if track is None:
            continue
        path = (_store.media / track['filename']).resolve()
        if path.parent != _store.media or not path.is_file():
            continue
        result.append(dict(id=track_id, title=track['title'], artist=track['artist'],
                           album=track['album'], path=str(path)))
    return json.dumps(result)


def continuation_items(queued, recent, seed_id):
    """Choose five playable saved songs, keeping current and upcoming songs unique."""
    queued, recent = json.loads(queued), json.loads(recent)
    for values in (queued, recent):
        if not isinstance(values, list) or len(values) > 10000 or not all(
                isinstance(value, str) and len(value) <= 200 for value in values):
            raise ValueError('Invalid continuation queue')
    blocked, heard = set(queued), set(recent)
    with _store.db() as db:
        rows = [dict(row) for row in db.execute(
            'SELECT id,artist,genre,liked,plays,last_played,filename FROM tracks')]
        if _store.sound:
            import discovery
            _store.sound.annotate(rows, discovery.settings(db))
    seed = next((row for row in rows if row['id'] == seed_id), {})
    def normalise(value):
        return ''.join(char for char in unicodedata.normalize('NFKD', value or '')
                       if not unicodedata.combining(char)).casefold().strip()
    now = time.time()
    ranked = []
    for row in rows:
        if row['id'] in blocked:
            continue
        age = max(0, now - (row['last_played'] or 0)) / 86400
        weight = 1 + 3 * bool(row['liked']) + min(3, age / 14)
        if not row['plays']:
            weight += 2
        if seed.get('genre') and normalise(row['genre']) == normalise(seed['genre']):
            weight += 3
        performer = normalise(row['artist'])
        if performer and performer != 'unknown artist' and performer == normalise(seed.get('artist')):
            weight += 2
        weight *= 1 + row.get('affinity', 0)
        if row.get('sound') and row['sound'] == seed.get('sound'):
            weight *= 2
        if age < 1:
            weight *= 0.25
        ranked.append((row['id'] in heard, -math.log(max(random.random(), 1e-12)) / weight, row))
    ranked.sort(key=lambda value: value[:2])
    # Respect recent-history priority, then space out artists. Only verify
    # filesystem presence as candidates are considered for the five slots.
    chosen, unavailable = [], set()
    previous = normalise(seed.get('artist'))
    for recent_group in (False, True):
        group = [row for heard_before, _, row in ranked if heard_before == recent_group]
        while len(chosen) < 5:
            fallback = pick = None
            for row in group:
                if row['id'] in unavailable:
                    continue
                same = previous and normalise(row['artist']) == previous
                if same and fallback is not None:
                    continue
                path = (_store.media / row['filename']).resolve()
                if path.parent != _store.media or not path.is_file():
                    unavailable.add(row['id'])
                    continue
                if not same:
                    pick = row
                    break
                fallback = row
            pick = pick or fallback
            if pick is None:
                break
            chosen.append(pick['id'])
            unavailable.add(pick['id'])
            previous = normalise(pick['artist'])
    return items(json.dumps(chosen))


def played(track_id):
    return api('/api/tracks/' + track_id + '/played', 'POST', '{}')


def import_file(path, filename):
    import mutagen
    path = Path(path)
    if path.parent.resolve() != _store.temp.resolve():
        raise ValueError('Invalid import file')
    try:
        ext = Path(filename).suffix.lower()
        if ext not in {'.mp3', '.m4a', '.flac', '.wav', '.ogg', '.opus', '.aac'}:
            raise ValueError('Choose MP3, M4A, FLAC, WAV, OGG, Opus or AAC audio.')
        audio = mutagen.File(path, easy=True)
        if audio is None or not getattr(audio, 'info', None):
            raise ValueError('This file is not readable audio.')
        tags = audio.tags or {}
        metadata = dict(title=(tags.get('title') or [Path(filename).stem])[0],
                        artist=(tags.get('artist') or ['Unknown artist'])[0],
                        album=(tags.get('album') or [''])[0], duration=audio.info.length,
                        genre=(tags.get('genre') or [''])[0], source='local', codec=ext.lstrip('.'),
                        bitrate=round((getattr(audio.info, 'bitrate', 0) or 0) / 1000))
        result = {}
        track_id = _store.add_track(path, metadata, result=result)
        return json.dumps(dict(id=track_id, duplicate=result.get('duplicate', False)))
    finally:
        path.unlink(missing_ok=True)


def _transfer_path(path):
    path = Path(path)
    if path.parent.resolve() != (_store.root / 'transfers').resolve():
        raise ValueError('Invalid transfer location')
    return path


def preview_backup(path):
    from backup import preview_library
    return json.dumps(preview_library(_store, _transfer_path(path)))


def import_backup(path, observer=None):
    from backup import import_library
    progress = (lambda state: observer.report(json.dumps(state))) if observer is not None else None
    return json.dumps(import_library(_store, _transfer_path(path), progress))


def export_backup(path, observer=None):
    from backup import export_library
    progress = (lambda state: observer.report(json.dumps(state))) if observer is not None else None
    return json.dumps(dict(tracks=export_library(_store.root, _transfer_path(path), progress)))
