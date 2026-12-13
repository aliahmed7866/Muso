"""Muso: a phone-owned music library served only on loopback."""
from errno import EADDRINUSE
import fcntl
import hashlib
from functools import lru_cache
import json
import logging
import os
import secrets
import shutil
import sqlite3
import threading
import time
import uuid
from contextlib import contextmanager
from datetime import date, datetime
from pathlib import Path
from urllib.parse import urlsplit

from flask import Flask, abort, jsonify, render_template, request, send_file
from werkzeug.exceptions import HTTPException
import mutagen
import importer
import discovery
import recordings
import presets
import playlist_copy
from backup import smart_rules

SCHEMA = '''
CREATE TABLE IF NOT EXISTS tracks (
 id TEXT PRIMARY KEY, title TEXT NOT NULL, artist TEXT NOT NULL, album TEXT NOT NULL DEFAULT '',
 duration REAL NOT NULL DEFAULT 0, filename TEXT NOT NULL, source TEXT NOT NULL,
 source_url TEXT UNIQUE, fingerprint TEXT UNIQUE, liked INTEGER NOT NULL DEFAULT 0,
 plays INTEGER NOT NULL DEFAULT 0, last_played REAL, created REAL NOT NULL);
CREATE TABLE IF NOT EXISTS smart_playlists (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, rules TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS playlists (id TEXT PRIMARY KEY, name TEXT NOT NULL, created REAL NOT NULL);
CREATE TABLE IF NOT EXISTS playlist_tracks (
 playlist_id TEXT REFERENCES playlists(id) ON DELETE CASCADE,
 track_id TEXT REFERENCES tracks(id) ON DELETE CASCADE, position INTEGER NOT NULL,
 PRIMARY KEY (playlist_id, track_id));
CREATE INDEX IF NOT EXISTS playlist_tracks_order ON playlist_tracks(playlist_id,position);
CREATE INDEX IF NOT EXISTS tracks_created ON tracks(created DESC);
CREATE TABLE IF NOT EXISTS jobs (
 id TEXT PRIMARY KEY, url TEXT NOT NULL, provider TEXT NOT NULL, status TEXT NOT NULL,
 title TEXT NOT NULL DEFAULT '', message TEXT NOT NULL DEFAULT '', candidates TEXT NOT NULL DEFAULT '[]',
 selected_url TEXT, track_id TEXT, created REAL NOT NULL, updated REAL NOT NULL);
CREATE TABLE IF NOT EXISTS replacements (
 job_id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
 track_id TEXT NOT NULL, expected_filename TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS replacements_track ON replacements(track_id);
CREATE TABLE IF NOT EXISTS prior_audio (
 track_id TEXT PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
 filename TEXT NOT NULL, source TEXT NOT NULL, source_url TEXT, fingerprint TEXT UNIQUE,
 duration REAL NOT NULL, codec TEXT NOT NULL, bitrate INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS jobs_status ON jobs(status, created);
CREATE INDEX IF NOT EXISTS jobs_source ON jobs(url,status);
CREATE INDEX IF NOT EXISTS jobs_selected_source ON jobs(selected_url,status);
CREATE INDEX IF NOT EXISTS tracks_duration ON tracks(duration);
CREATE TABLE IF NOT EXISTS track_sources (
 url TEXT PRIMARY KEY, track_id TEXT NOT NULL REFERENCES tracks(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS daily_discovery (
 day TEXT NOT NULL, track_id TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS preferences (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS discovery_feedback (
 kind TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(kind,value));
CREATE TABLE IF NOT EXISTS discovery_labels (
 kind TEXT NOT NULL, value TEXT NOT NULL, label TEXT NOT NULL, PRIMARY KEY(kind,value));
CREATE TABLE IF NOT EXISTS discovery_explanations (
 track_id TEXT PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE, reason TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS listening_events (
 id INTEGER PRIMARY KEY, track_id TEXT NOT NULL, title TEXT NOT NULL,
 artist TEXT NOT NULL, played_at REAL NOT NULL);
CREATE INDEX IF NOT EXISTS listening_events_month ON listening_events(played_at);
CREATE INDEX IF NOT EXISTS listening_track_time ON listening_events(track_id,played_at);
CREATE TABLE IF NOT EXISTS discovery_requests (
 id INTEGER PRIMARY KEY CHECK (id=1), status TEXT NOT NULL,
 added INTEGER NOT NULL DEFAULT 0, message TEXT NOT NULL DEFAULT '');
'''


@lru_cache(maxsize=12)
def embedded_cover(path, modified_ns):
    """Bound cache memory. A file without readable tags keeps its generated sleeve."""
    try:
        media = mutagen.File(path)
        tags = getattr(media, 'tags', None) or {}
        pictures = getattr(media, 'pictures', [])
        if not pictures and hasattr(tags, 'getall'):
            pictures = tags.getall('APIC')
        if pictures:
            cover = next((p for p in pictures if p.type == 3), pictures[0]).data
        else:
            cover = (tags.get('covr') or [b''])[0]
        if not isinstance(cover, bytes) or not 0 < len(cover) <= 1024 * 1024:
            return None
        if cover.startswith(b'\xff\xd8\xff'):
            return bytes(cover), 'image/jpeg'
        if cover.startswith(b'\x89PNG\r\n\x1a\n'):
            return bytes(cover), 'image/png'
    except (mutagen.MutagenError, AttributeError, OSError, TypeError, ValueError, KeyError, IndexError):
        return None


STARTER_STYLES = tuple(presets.GENRES)
STARTER_SIZE = 5


class Store:
    def __init__(self, root):
        self.root = Path(root).expanduser().resolve()
        self.root.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.media = self.root / 'media'
        self.media.mkdir(exist_ok=True)
        self.temp = self.root / 'imports'
        self.temp.mkdir(exist_ok=True)
        self.discovery_changed = threading.Event()
        self.discovery_cache = {}
        self.sound = None
        self.starter_enabled = False
        self.saved_lists = {}
        self.starter_attempts = (None, set())
        with self.db() as db:
            db.executescript(SCHEMA)
            db.executescript(playlist_copy.SCHEMA)
            db.execute('BEGIN IMMEDIATE')
            columns = {row['name'] for row in db.execute('PRAGMA table_info(tracks)')}
            for name, definition in [('genre', "TEXT NOT NULL DEFAULT ''"),
                                     ('codec', "TEXT NOT NULL DEFAULT ''"),
                                     ('bitrate', 'INTEGER NOT NULL DEFAULT 0')]:
                if name not in columns:
                    db.execute(f'ALTER TABLE tracks ADD COLUMN {name} {definition}')
            if 'video_url' not in {r['name'] for r in db.execute('PRAGMA table_info(jobs)')}:
                db.execute('ALTER TABLE jobs ADD COLUMN video_url TEXT')
            for column in ('url', 'selected_url'):
                db.execute(f"""
                    INSERT OR IGNORE INTO track_sources(url,track_id)
                    SELECT j.{column},t.id FROM jobs j JOIN tracks t ON t.id=j.track_id
                    WHERE j.status='done' AND j.{column} IS NOT NULL
                    ORDER BY j.updated DESC
                """)
        token_path = self.root / 'token'
        if not token_path.exists():
            try:
                with open(token_path, 'x', opener=lambda p, flags: os.open(p, flags, 0o600)) as f:
                    f.write(secrets.token_urlsafe(32))
            except FileExistsError:
                pass
        self.token = token_path.read_text().strip()

    @contextmanager
    def db(self):
        connection = sqlite3.connect(self.root / 'muso.sqlite3', timeout=20)
        connection.row_factory = sqlite3.Row
        connection.execute('PRAGMA foreign_keys=ON')
        connection.execute('PRAGMA journal_mode=WAL')
        try:
            with connection:
                yield connection
        finally:
            connection.close()

    def update_job(self, job_id, **fields):
        fields['updated'] = time.time()
        with self.db() as db:
            db.execute('UPDATE jobs SET ' + ','.join(k + '=?' for k in fields) + ' WHERE id=?', [*fields.values(), job_id])

    @staticmethod
    def saved_source(db, url):
        return db.execute("""
            SELECT id,title FROM tracks WHERE source_url=?
            UNION ALL
            SELECT t.id,t.title FROM track_sources s JOIN tracks t ON t.id=s.track_id WHERE s.url=?
            UNION ALL
            SELECT t.id,t.title FROM tracks t JOIN jobs j ON t.id=j.track_id
            WHERE j.status='done' AND (j.url=? OR j.selected_url=?)
            LIMIT 1
        """, (url, url, url, url)).fetchone()

    @staticmethod
    def remember_sources(db, track_id, *urls):
        db.executemany('INSERT OR IGNORE INTO track_sources VALUES (?,?)',
                       [(url, track_id) for url in set(urls) if url])

    def finish_import(self, job, track_id, already_saved=False, reference=None):
        with self.db() as db:
            db.execute('BEGIN IMMEDIATE')
            track = db.execute('SELECT title FROM tracks WHERE id=?', (track_id,)).fetchone()
            if track is None:
                raise importer.ImportFailure('The saved track was removed. Retry the import.')
            source = job['url'] if job['provider'] != 'playlist' else None
            self.remember_sources(db, track_id, source, job['selected_url'], reference)
            playlist_copy.finish(db, job['id'], track_id)
            db.execute("UPDATE jobs SET status='done', track_id=?, title=?, message=?, selected_url=?, updated=? WHERE id=?",
                       (track_id, track['title'], 'Already in your library' if already_saved else
                        'Ready to play offline', job['selected_url'], time.time(), job['id']))

    @staticmethod
    def replacement_target(db, job_id):
        target = db.execute("SELECT * FROM replacements WHERE job_id=?", (job_id,)).fetchone()
        if not target:
            return None
        row = db.execute("SELECT * FROM tracks WHERE id=? AND filename=?",
                         (target['track_id'], target['expected_filename'])).fetchone()
        if not row or row['source'] not in ('youtube', 'soundcloud'):
            raise importer.ImportFailure('This song changed or was removed. Start again from Song options.')
        if db.execute('SELECT 1 FROM prior_audio WHERE track_id=?', (row['id'],)).fetchone():
            raise importer.ImportFailure('Keep or undo the last replacement first.')
        return row

    def replace_audio(self, job, path, metadata):
        # The new file gets its own name. A failed download, move or transaction
        # can never overwrite the playing file or invalidate a playlist entry.
        url = job['selected_url'] or job['url']
        if (metadata.get('source_url') != url or metadata.get('source') != 'youtube'
                or not path.is_file() or not path.stat().st_size or not 0 < metadata.get('duration', 0) <= 3600):
            raise importer.ImportFailure('Could not verify the new recording. Your current audio is unchanged.')
        try:
            audio = mutagen.File(path)
            if audio is None or not audio.info or audio.info.length <= 0:
                raise ValueError
        except (mutagen.MutagenError, ValueError, AttributeError, OSError) as exc:
            # Mutagen cannot read WebM/Opus. Check its container header separately.
            with path.open('rb') as stream:
                header = stream.read(4096)
            if not (path.suffix.lower() == '.webm' and header.startswith(b'\x1aE\xdf\xa3')
                    and b'webm' in header and (b'A_OPUS' in header or b'A_VORBIS' in header)
                    and path.stat().st_size > 4096):
                raise importer.ImportFailure('Could not read the new audio. Your current recording is unchanged.') from exc
        with path.open('rb') as stream:
            fingerprint = hashlib.file_digest(stream, 'sha256').hexdigest()
        target = self.media / (uuid.uuid4().hex + path.suffix.lower())
        try:
            with self.db() as db:
                db.execute('BEGIN IMMEDIATE')
                track = self.replacement_target(db, job['id'])
                if not track or self.saved_source(db, url) or db.execute(
                        'SELECT 1 FROM tracks WHERE fingerprint=? UNION ALL SELECT 1 FROM prior_audio WHERE fingerprint=?',
                        (fingerprint, fingerprint)).fetchone():
                    raise importer.ImportFailure('That recording is already saved. Choose a different release.')
                if not (self.media / track['filename']).is_file():
                    raise importer.ImportFailure('The previous recording is missing. Import the new song separately.')
                shutil.move(str(path), target)
                db.execute("""INSERT INTO prior_audio SELECT id,filename,source,source_url,fingerprint,duration,codec,bitrate
                              FROM tracks WHERE id=?""", (track['id'],))
                db.execute("""UPDATE tracks SET filename=?,source='youtube',source_url=?,fingerprint=?,duration=?,
                              codec=?,bitrate=? WHERE id=?""",
                           (target.name, url, fingerprint, metadata['duration'], str(metadata.get('codec') or '')[:50],
                            int(metadata.get('bitrate') or 0), track['id']))
                self.remember_sources(db, track['id'], track['source_url'], url)
                db.execute("""UPDATE jobs SET status='done',track_id=?,title=?,message=?,updated=? WHERE id=?""",
                           (track['id'], track['title'], 'Recording replaced. Listen, then keep or undo in Song options.',
                            time.time(), job['id']))
        except Exception:
            target.unlink(missing_ok=True)
            raise

    def add_track(self, path, metadata, discovery_day=None, manual=False, *, result=None,
                  discovery_context=None, discovery_reason=''):
        path = Path(path)
        digest = hashlib.sha256()
        with path.open('rb') as f:
            for chunk in iter(lambda: f.read(1024 * 1024), b''):
                digest.update(chunk)
        fingerprint = digest.hexdigest()
        source_url = metadata.get('source_url') or None
        with self.db() as db:
            db.execute('BEGIN IMMEDIATE')
            if discovery_day:
                status = self.discovery_status(db)
                if (discovery_day != date.today().isoformat()
                        or not self.can_discover(status, manual, discovery_context)):
                    return None
            existing = self.saved_source(db, source_url) if source_url else None
            if not existing:
                existing = db.execute('SELECT id FROM tracks WHERE fingerprint=?', (fingerprint,)).fetchone()
            if not existing:
                existing = db.execute('SELECT track_id AS id FROM prior_audio WHERE fingerprint=?', (fingerprint,)).fetchone()
            if not existing:
                existing = discovery.same_recording(db, metadata)
            if existing:
                self.remember_sources(db, existing['id'], source_url)
                if result is not None:
                    result['duplicate'] = True
                path.unlink(missing_ok=True)
                return None if discovery_day else existing['id']
            if discovery_day:
                title, artist = metadata['title'], metadata['artist']
                if discovery.is_blocked(db, title, artist) or not discovery.allowed_style(metadata, status['settings']):
                    return None
            track_id = uuid.uuid4().hex
            filename = track_id + path.suffix.lower()
            target = self.media / filename
            shutil.move(str(path), target)
            try:
                db.execute('INSERT INTO tracks (id,title,artist,album,duration,filename,source,source_url,fingerprint,created) VALUES (?,?,?,?,?,?,?,?,?,?)', (track_id, str(metadata.get('title') or 'Untitled')[:300], str(metadata.get('artist') or 'Unknown artist')[:300], str(metadata.get('album') or '')[:300], float(metadata.get('duration') or 0), filename, metadata.get('source', 'local'), source_url, fingerprint, time.time()))
                db.execute('UPDATE tracks SET genre=?,codec=?,bitrate=? WHERE id=?',
                           (str(metadata.get('genre') or '')[:150], str(metadata.get('codec') or '')[:50],
                            int(metadata.get('bitrate') or 0), track_id))
                if discovery_day:
                    db.execute('INSERT INTO daily_discovery VALUES (?,?)', (discovery_day, track_id))
                    db.execute('INSERT INTO discovery_explanations VALUES (?,?)',
                               (track_id, discovery_reason[:700]))
                    if manual:
                        db.execute('UPDATE discovery_requests SET added=added+1 WHERE id=1')
            except Exception:
                target.unlink(missing_ok=True)
                raise
        return track_id

    @staticmethod
    def verify_match(row, candidate):
        if not playlist_copy.fits(row, candidate, strict=True):
            raise importer.ImportFailure('This recording differs from the requested song. Choose another version.')

    def import_matching_recording(self, job, row, folder):
        reference = playlist_copy.spotify_source(row)
        with self.db() as db:
            saved = playlist_copy.library_match(db, row, playlist_copy.library_index(db))
        if saved:
            self.finish_import(job, saved, already_saved=True, reference=reference)
            return

        self.update_job(job['id'], title=(row['title'] + ' · ' + row['artist'])[:300],
                        message='Finding a matching studio recording…')
        choices, candidates = playlist_copy.auto_candidates(row)

        def verify(candidate):
            self.verify_match(row, candidate)

        last_error = None
        rejected = set()
        for candidate in candidates:
            url = candidate['url']
            with self.db() as db:
                existing = self.saved_source(db, url)
                track = db.execute('SELECT * FROM tracks WHERE id=?', (existing['id'],)).fetchone() if existing else None
            if track:
                if playlist_copy.fits(row, track, strict=True):
                    job['selected_url'] = url
                    self.finish_import(job, track['id'], already_saved=True, reference=reference)
                    return
                rejected.add(url)
                continue

            self.update_job(job['id'], message='Checking the recording and saving audio…')
            shutil.rmtree(folder, ignore_errors=True)
            try:
                versions = playlist_copy.requested_versions(row)
                options = {'versions':versions} if versions else {}
                if candidate.get('verified_upload'):
                    options['verified_upload'] = True
                path, metadata = importer.download(url, folder, expected=verify, **options)
                verify(metadata)
            except importer.ImportFailure as exc:
                last_error = exc
                rejected.add(url)
                continue
            result = {}
            track_id = self.add_track(path, metadata, result=result)
            job['selected_url'] = url
            self.finish_import(job, track_id, already_saved=result.get('duplicate', False), reference=reference)
            return

        message = ('Could not verify or save a matching recording. Choose a source or search again.'
                   if candidates else 'No studio recording matched closely enough. Choose a source or search again.')
        if last_error:
            message = str(last_error)[:500]
        self.update_job(job['id'], status='needs_match', candidates=json.dumps([h for h in choices if h['url'] not in rejected]),
                        selected_url=None, message=message)

    def process_one(self):
        with self.db() as db:
            db.execute('BEGIN IMMEDIATE')
            row = db.execute("SELECT * FROM jobs WHERE status='queued' ORDER BY created LIMIT 1").fetchone()
            if not row:
                return False
            job = dict(row)
            db.execute("UPDATE jobs SET status='working',message='Connecting to source…',updated=? WHERE id=?", (time.time(), job['id']))
        folder = self.temp / job['id']
        try:
            with self.db() as db:
                replacement = self.replacement_target(db, job['id'])
                options = {} if replacement else recordings.options(discovery.settings(db))
                existing = self.saved_source(db, job['selected_url'] or job['url'])
                target = playlist_copy.reference(db, job['id'])
                if existing and target and not job['video_url'] and job['provider'] != 'playlist':
                    self.verify_match(target, db.execute('SELECT * FROM tracks WHERE id=?', (existing['id'],)).fetchone())
            if existing and replacement:
                raise importer.ImportFailure('That version is already saved. Select another release.')
            if existing and job['provider'] != 'playlist':
                self.finish_import(job, existing['id'], already_saved=True,
                                   reference=playlist_copy.spotify_source(target) if target else None)
                return True
            if job['provider'] == 'playlist':
                if not target:
                    raise importer.ImportFailure('This playlist is no longer available.')
                self.import_matching_recording(job, target, folder)
                return True
            if job['provider'] == 'spotify' and not job['selected_url']:
                if not target:
                    target = playlist_copy.read_track(job['url'])
                    with self.db() as db:
                        db.execute('INSERT INTO spotify_targets VALUES (?,?,?,?,?)',
                                   (job['id'],target['title'],target['artist'],target['duration'],target['ref']))
                self.import_matching_recording(job, target, folder)
                return True

            self.update_job(job['id'], message='Checking the recording and saving audio…')
            shutil.rmtree(folder, ignore_errors=True)
            source = job['selected_url'] or job['url']
            if not replacement and job['video_url'] and job['video_url'] == source:
                options = dict(video_url=source)
            elif target:
                options = dict(versions=playlist_copy.requested_versions(target),
                               expected=lambda hit: self.verify_match(target, hit))
            path, metadata = importer.download(source, folder, **options)
            if target and not job['video_url']:
                self.verify_match(target, metadata)
            if replacement:
                self.replace_audio(job, path, metadata)
            else:
                result = {}
                track_id = self.add_track(path, metadata, result=result)
                self.finish_import(job, track_id, already_saved=result.get('duplicate', False),
                                   reference=playlist_copy.spotify_source(target) if target else None)
        except importer.RecordingRejected as exc:
            self.update_job(job['id'], status='failed', title=exc.query, message=str(exc))
        except Exception as exc:
            self.update_job(job['id'], status='failed', message=str(exc)[:700])
        finally:
            shutil.rmtree(folder, ignore_errors=True)
        return True

    def discovery_status(self, db):
        setting = db.execute("SELECT value FROM preferences WHERE key='discovery'").fetchone()
        config = discovery.settings(db)
        revisions = dict(db.execute("SELECT key,value FROM preferences WHERE key IN ('discovery_revision','discovery_token')"))
        added = db.execute('SELECT count(*) FROM daily_discovery WHERE day=?', (date.today().isoformat(),)).fetchone()[0]
        manual = db.execute('SELECT status,added,message FROM discovery_requests WHERE id=1').fetchone()
        seed = db.execute("""SELECT t.id,t.title,t.artist FROM tracks t
                             JOIN preferences p ON p.value=t.id WHERE p.key='discovery_seed'""").fetchone()
        status = dict(enabled=not setting or setting[0] == '1', added=added, limit=config['daily_limit'],
                    sound=self.sound.summary() if self.sound else [],
                    settings=config, batch_size=config['batch_size'],
                    seed=dict(seed) if seed else None,
                    revision=revisions.get('discovery_revision', ''), token=revisions.get('discovery_token', ''),
                    manual=dict(manual) if manual else dict(status='idle', added=0, message=''))

        if self.starter_enabled:
            starter = self.starter_status(db, status)
            if starter:
                status['starter'] = starter
                if status['manual']['status'] in ('queued', 'running'):
                    status['batch_size'] = STARTER_SIZE
        return status

    @staticmethod
    def starter_status(db, status):
        # Match the active manual request by token. An unrelated batch, cancellation
        # or later settings change must never resurrect the first-run offer.
        row = db.execute("SELECT value FROM preferences WHERE key='starter_mix'").fetchone()
        if not row:
            if (status['manual']['status'] != 'idle' or status['enabled'] or status['revision']
                    or db.execute('SELECT 1 FROM tracks LIMIT 1').fetchone()
                    or db.execute('SELECT 1 FROM jobs LIMIT 1').fetchone()
                    or db.execute('SELECT 1 FROM playlists LIMIT 1').fetchone()):
                return None
            selected = []
        elif row[0]:
            try:
                saved = json.loads(row[0])
            except ValueError:
                return None
            if not isinstance(saved, dict) or not status['token'] or saved.get('token') != status['token']:
                return None
            selected = saved.get('styles')
            if not isinstance(selected, list) or not selected or any(style not in STARTER_STYLES for style in selected):
                return None
        else:
            return None
        return dict(styles=selected, choices=STARTER_STYLES, target=STARTER_SIZE,
                    picks=status['settings']['picks'])

    @staticmethod
    def can_discover(status, manual, context=None):
        if context and context['revision'] != status['revision']:
            return False
        if manual:
            request = status['manual']
            return (request['status'] == 'running' and request['added'] < status['batch_size']
                    and (context is None or context['token'] == status['token']))
        return (status['enabled'] and status['added'] < status['limit']
                and status['manual']['status'] not in ('queued', 'running'))

    @staticmethod
    def stop_discovery(db, message):
        db.execute("UPDATE discovery_requests SET status='cancelled',message=? WHERE status IN ('queued','running')", (message,))
        db.execute("INSERT OR REPLACE INTO preferences VALUES ('discovery_token',?)", (uuid.uuid4().hex,))

    def process_discovery_request(self, day):
        with self.db() as db:
            db.execute('BEGIN IMMEDIATE')
            row = db.execute("SELECT added FROM discovery_requests WHERE status='queued'").fetchone()
            if row is None:
                return False
            db.execute("UPDATE discovery_requests SET status='running' WHERE id=1")
            context = self.discovery_status(db)
        try:
            outcome = discovery.run(self, day, manual=True, context=context)
            with self.db() as db:
                db.execute('BEGIN IMMEDIATE')
                status = self.discovery_status(db)
                if status['token'] != context['token'] or status['manual']['status'] != 'running':
                    return True
                added = status['manual']['added']
                more = added < status['batch_size'] and outcome in ('saved', 'yield')
                message = '' if more else ('Batch complete.' if added >= status['batch_size'] else
                                           'No more suitable matches. Try broader settings or another starting point.')
                db.execute('UPDATE discovery_requests SET status=?,message=? WHERE id=1',
                           ('queued' if more else 'done', message))
        except Exception as exc:
            logging.getLogger(__name__).exception('Requested discovery failed')
            with self.db() as db:
                db.execute('BEGIN IMMEDIATE')
                status = self.discovery_status(db)
                if status['token'] != context['token'] or status['manual']['status'] != 'running':
                    return True
                db.execute("UPDATE discovery_requests SET status='failed',message=? WHERE id=1",
                           ((str(exc)[:700] if isinstance(exc, importer.ImportFailure) else
                             'Discovery stopped unexpectedly. Check your connection and try again.'),))
        return True

    def worker(self):
        with self.db() as db:
            db.execute("UPDATE jobs SET status='queued',message='Resuming after restart…' WHERE status='working'")
            db.execute("UPDATE discovery_requests SET status='queued' WHERE status='running'")
        last_day, next_attempt = '', 0
        while True:
            if self.process_one():
                continue
            day = date.today().isoformat()
            if self.process_discovery_request(day):
                continue
            if self.discovery_changed.is_set() or day != last_day or time.monotonic() >= next_attempt:
                self.discovery_changed.clear()
                last_day, next_attempt = day, time.monotonic() + 1800
                try:
                    if discovery.run(self, day) == 'saved':
                        next_attempt = time.monotonic() + 15
                except Exception:
                    logging.getLogger(__name__).exception('Daily discovery failed')
            time.sleep(1)


def create_app(data_dir=None):
    app = Flask(__name__)
    app.config.update(MAX_CONTENT_LENGTH=512 * 1024 * 1024)
    store = Store(data_dir or os.environ.get('MUSO_DATA_DIR', '~/.local/share/muso'))
    app.extensions['store'] = store

    @app.before_request
    def guard():
        host = urlsplit('http://' + request.host).hostname
        if host not in ('127.0.0.1', 'localhost', '[::1]', '::1'):
            abort(403, 'Muso only accepts localhost requests.')
        if request.method not in ('GET', 'HEAD', 'OPTIONS'):
            if not secrets.compare_digest(request.headers.get('X-Muso-Token', ''), store.token):
                abort(403, 'Reload Muso and try again.')
            origin = request.headers.get('Origin')
            if origin and origin != request.host_url.rstrip('/'):
                abort(403, 'Cross-site requests are blocked.')

    @app.after_request
    def headers(response):
        response.headers['X-Content-Type-Options'] = 'nosniff'
        response.headers['Referrer-Policy'] = 'no-referrer'
        response.headers['X-Frame-Options'] = 'DENY'
        response.headers['Content-Security-Policy'] = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
        if request.path.startswith('/api/') or request.path == '/':
            response.headers['Cache-Control'] = 'no-store'
        return response

    @app.errorhandler(HTTPException)
    def http_error(error):
        return jsonify(error=error.description), error.code

    @app.errorhandler(importer.ImportFailure)
    def import_error(error):
        return jsonify(error=str(error)), 400

    def body():
        data = request.get_json(silent=True)
        if not isinstance(data, dict):
            abort(400, 'Expected a JSON object.')
        return data

    def text_field(data, key, max_len=300):
        value = data.get(key)
        if not isinstance(value, str) or not value.strip() or len(value) > max_len:
            abort(400, 'Enter a valid ' + key + '.')
        return value.strip()

    def track_exists(db, track_id):
        row = db.execute('SELECT * FROM tracks WHERE id=?', (track_id,)).fetchone()
        if not row:
            abort(404, 'Track not found.')
        return row

    playlist_copy.register(app, store, body, text_field)

    def set_playlist_tracks(db, playlist_id, ids):
        if (not isinstance(ids, list) or len(ids) > 10000
                or any(not isinstance(item, str) for item in ids) or len(set(ids)) != len(ids)):
            abort(400, 'Expected a list of unique track IDs.')
        for offset in range(0, len(ids), 900):
            batch = ids[offset:offset+900]
            placeholders = ','.join('?' for _ in batch)
            if db.execute(f'SELECT count(*) FROM tracks WHERE id IN ({placeholders})', batch).fetchone()[0] != len(batch):
                abort(404, 'Track not found.')
        db.execute('DELETE FROM playlist_tracks WHERE playlist_id=?', (playlist_id,))
        db.executemany('INSERT INTO playlist_tracks VALUES (?,?,?)',
                       [(playlist_id, track_id, position) for position, track_id in enumerate(ids)])

    @app.get('/')
    def index():
        return render_template('index.html', token=store.token)

    @app.get('/sw.js')
    def service_worker():
        return send_file(Path(app.static_folder) / 'sw.js', mimetype='text/javascript', max_age=0)

    @app.get('/api/health')
    def health():
        return jsonify(ok=True, app='Muso', version='1.0.0')

    @app.get('/api/library')
    def library():
        with store.db() as db:
            db.execute('BEGIN')
            tracks = [dict(r) for r in db.execute("""
                SELECT t.id,t.title,t.artist,t.album,t.duration,t.source,t.source_url,
                       t.liked,t.plays,t.last_played,t.created,t.genre,t.codec,t.bitrate,
                       d.day AS discovered_on, e.reason AS discovery_reason
                FROM tracks AS t LEFT JOIN daily_discovery AS d ON d.track_id=t.id
                LEFT JOIN discovery_explanations AS e ON e.track_id=t.id
                ORDER BY t.created DESC,t.rowid ASC
            """)]
            pending_audio = {row[0] for row in db.execute('SELECT track_id FROM prior_audio')}
            if pending_audio:
                for track in tracks:
                    if track['id'] in pending_audio:
                        track['can_undo_audio'] = True
            last_play = db.execute('SELECT MAX(id) FROM listening_events').fetchone()[0] or 0
            playlists = [dict(r) for r in db.execute('SELECT * FROM playlists ORDER BY created')]
            members = {playlist['id']: [] for playlist in playlists}
            for row in db.execute('SELECT playlist_id,track_id FROM playlist_tracks ORDER BY playlist_id,position'):
                members[row['playlist_id']].append(row['track_id'])
            for playlist in playlists:
                playlist['tracks'] = members[playlist['id']]
            playlist_copy.summaries(db, playlists)
            discovery_status = store.discovery_status(db)
            if store.sound:
                store.sound.annotate(tracks, discovery_status['settings'])
            discovery.apply_picks(tracks, discovery_status['settings'])
            smart = [dict(row) for row in db.execute('SELECT * FROM smart_playlists ORDER BY rowid')]
            for entry in smart:
                entry['rules'] = json.loads(entry['rules'])
        return jsonify(tracks=tracks, playlists=playlists, smart=smart, last_play=last_play, discovery=discovery_status)

    @app.post('/api/smart')
    @app.route('/api/smart/<smart_id>', methods=['PATCH', 'DELETE'])
    def smart_playlist(smart_id=None):
        data = body()
        if request.method != 'DELETE':
            name = text_field(data, 'name', 80)
            try:
                rules = json.dumps(smart_rules(data.get('rules')))
            except ValueError as exc:
                abort(400, str(exc))
        with store.db() as db:
            db.execute('BEGIN IMMEDIATE')
            if smart_id is None:
                if db.execute('SELECT COUNT(*) FROM smart_playlists').fetchone()[0] >= 1000:
                    abort(400, 'Smart playlist limit reached.')
                smart_id = 'smart-' + uuid.uuid4().hex
                db.execute('INSERT INTO smart_playlists(id,name,rules) VALUES (?,?,?)', (smart_id, name, rules))
                return jsonify(id=smart_id), 201
            row = db.execute('SELECT revision FROM smart_playlists WHERE id=?', (smart_id,)).fetchone()
            if not row or type(data.get('revision')) is not int or row[0] != data['revision']:
                abort(409, 'This playlist changed. Refresh your library and try again.')
            if request.method == 'DELETE':
                db.execute('DELETE FROM smart_playlists WHERE id=?', (smart_id,))
            else:
                db.execute('UPDATE smart_playlists SET name=?,rules=?,revision=revision+1 WHERE id=?',
                           (name, rules, smart_id))
            return jsonify(id=smart_id)

    @app.get('/api/discovery')
    def get_discovery():
        with store.db() as db:
            return jsonify(store.discovery_status(db))

    @app.post('/api/tracks/<track_id>/discovery-feedback')
    def discovery_feedback(track_id):
        kind = body().get('kind')
        if kind not in ('song', 'artist'):
            abort(400, 'Choose song or artist.')
        with store.db() as db:
            db.execute('BEGIN IMMEDIATE')
            track = track_exists(db, track_id)
            value = discovery.feedback_key(kind, track['title'], track['artist'])
            changed = db.execute('INSERT OR IGNORE INTO discovery_feedback VALUES (?,?)', (kind, value)).rowcount
            label = discovery.artist_name(track['artist']) if kind == 'artist' else track['title'] + ' · ' + track['artist']
            db.execute('INSERT OR REPLACE INTO discovery_labels VALUES (?,?,?)', (kind, value, label))
            if changed:
                store.stop_discovery(db, 'Exclusions changed. Start a new batch to use them.')
                db.execute("INSERT OR REPLACE INTO preferences VALUES ('discovery_revision',?)", (uuid.uuid4().hex,))
        store.discovery_changed.set()
        return jsonify(ok=True)

    @app.get('/api/discovery/feedback')
    def get_discovery_feedback():
        with store.db() as db:
            rows = [dict(row) for row in db.execute('''
                SELECT f.kind,f.value,coalesce(l.label,f.value) AS label FROM discovery_feedback f
                LEFT JOIN discovery_labels l ON l.kind=f.kind AND l.value=f.value ORDER BY f.kind,label
            ''')]
            # Older versions only retained normalized keys. Recover readable names when possible.
            for row in rows:
                if row['label'] == row['value']:
                    for track in db.execute('SELECT title,artist FROM tracks'):
                        if discovery.feedback_key(row['kind'], track['title'], track['artist']) == row['value']:
                            row['label'] = (discovery.artist_name(track['artist']) if row['kind'] == 'artist'
                                            else track['title'] + ' · ' + track['artist'])
                            break
            return jsonify(items=rows)

    @app.delete('/api/discovery/feedback')
    def restore_discovery_feedback():
        data = body()
        if data.get('kind') not in ('song', 'artist') or not isinstance(data.get('value'), str):
            abort(400, 'Choose an excluded song or artist.')
        with store.db() as db:
            values = (data['kind'], data['value'])
            db.execute('BEGIN IMMEDIATE')
            changed = db.execute('DELETE FROM discovery_feedback WHERE kind=? AND value=?', values).rowcount
            if changed:
                store.stop_discovery(db, 'Exclusions changed. Start a new batch to use them.')
                db.execute("INSERT OR REPLACE INTO preferences VALUES ('discovery_revision',?)", (uuid.uuid4().hex,))
            db.execute('DELETE FROM discovery_labels WHERE kind=? AND value=?', values)
        return jsonify(ok=True)

    @app.post('/api/discovery/cancel')
    def cancel_discovery():
        with store.db() as db:
            db.execute('BEGIN IMMEDIATE')
            store.stop_discovery(db, 'Batch stopped. Songs already saved are kept.')
            return jsonify(store.discovery_status(db))

    @app.get('/api/presets')
    def music_presets():
        return jsonify(presets.snapshot())

    @app.post('/api/starter')
    def starter_mix():
        if not store.starter_enabled:
            abort(404, 'Starter setup is unavailable.')
        data = body()
        with store.db() as db:
            db.execute('BEGIN IMMEDIATE')
            status = store.discovery_status(db)
            if not status.get('starter') or data.get('token') != status['token']:
                abort(409, 'This mix has already changed. Return to your library.')
            request_state = status['manual']
            running = request_state['status'] in ('queued', 'running')
            action = data.get('action')
            if action == 'dismiss':
                if running:
                    store.stop_discovery(db, 'Download stopped. Your saved songs are still available.')
                db.execute("INSERT OR REPLACE INTO preferences VALUES ('starter_mix','')")
                return jsonify(store.discovery_status(db))
            if action not in ('download', 'save'):
                abort(400, 'Choose whether to download your first mix.')
            if running:
                return jsonify(status), 202
            styles = data.get('styles')
            if (not isinstance(styles, list) or not 1 <= len(styles) <= 6
                    or any(style not in STARTER_STYLES for style in styles) or len(set(styles)) != len(styles)):
                abort(400, 'Choose one or more of the listed styles.')
            # Commit guidance and any first batch together. Never enable daily
            # downloads, or lose unrelated preferences, when choosing a taste.
            try:
                config = discovery.validate_settings(dict(
                    focus=', '.join(styles), profile_guide=False,
                    picks=data.get('picks', status['settings']['picks'])), status['settings'])
            except ValueError as exc:
                abort(400, str(exc))
            if config != status['settings']:
                db.executemany("INSERT OR REPLACE INTO preferences VALUES (?,?)", [
                    ('discovery_settings', json.dumps(config)), ('discovery_revision', uuid.uuid4().hex)])
            if action == 'save':
                db.execute("INSERT OR REPLACE INTO preferences VALUES ('starter_mix','')")
                return jsonify(store.discovery_status(db))
            # Retry only the unsaved part, including after re-opening the app.
            if request_state['added'] >= STARTER_SIZE:
                abort(409, 'Your first mix is complete.')
            token = uuid.uuid4().hex
            db.executemany("INSERT OR REPLACE INTO preferences VALUES (?,?)", [
                ('discovery_seed', ''), ('discovery_token', token),
                ('starter_mix', json.dumps(dict(token=token, styles=styles)))])
            db.execute("INSERT OR REPLACE INTO discovery_requests VALUES (1,'queued',?,'')",
                       (request_state['added'],))
            return jsonify(store.discovery_status(db)), 202

    @app.post('/api/discovery/run')
    def request_discovery():
        data = body() if request.is_json else {}
        seed_id = data.get('seed_id')
        if seed_id is not None and (not isinstance(seed_id, str) or not seed_id):
            abort(400, 'Choose a valid song.')
        with store.db() as db:
            db.execute('BEGIN IMMEDIATE')
            status = store.discovery_status(db)
            if status['manual']['status'] in ('queued', 'running'):
                requested_seed = seed_id or ''
                active_seed = (status['seed'] or {}).get('id', '')
                if requested_seed != active_seed:
                    abort(409, 'Another discovery batch is running. Stop it in Discover before choosing a different starting point.')
                return jsonify(status), 202
            if seed_id is not None:
                seed = track_exists(db, seed_id)
                if not discovery.artist_name(seed['artist']) or seed['artist'] in ('Unknown artist', 'YouTube'):
                    abort(409, 'Add the artist to this song before using it for discovery.')
                if discovery.is_blocked(db, seed['title'], seed['artist']):
                    abort(409, 'This song or artist is excluded from discovery. Restore it in Exclusions to use it.')
                if not discovery.allowed_style(seed, status['settings']):
                    abort(409, 'This song has an Anime label. Change the Anime filter in Discovery settings to use it.')
            elif not discovery.seeds_for(db, status['settings']):
                guided = store.sound and status['settings']['profile_mode'] != 'off' and status['settings']['profile_guide']
                if (not guided and not status['settings']['picks'] and not discovery.style_focuses(status['settings'])) or status['settings']['mode'] == 'familiar':
                    abort(409, 'No eligible starting songs. Change the starting point or add genre guidance in Discovery settings.')
            db.execute("INSERT OR REPLACE INTO preferences VALUES ('discovery_seed',?)", (seed_id or '',))
            db.execute("INSERT OR REPLACE INTO discovery_requests VALUES (1,'queued',0,'')")
            db.execute("INSERT OR REPLACE INTO preferences VALUES ('discovery_token',?)", (uuid.uuid4().hex,))
            return jsonify(store.discovery_status(db)), 202

    @app.patch('/api/discovery')
    def update_discovery():
        data = body()
        if not data or set(data) - {'enabled', 'settings'}:
            abort(400, 'Choose discovery settings to update.')
        if 'enabled' in data and not isinstance(data['enabled'], bool):
            abort(400, 'enabled must be true or false.')
        with store.db() as db:
            db.execute('BEGIN IMMEDIATE')
            if 'settings' in data:
                try:
                    config = discovery.validate_settings(data['settings'], discovery.settings(db))
                    if ('profile_focus' in data['settings'] and config['profile_focus'] != 'auto'
                            and (not store.sound or config['profile_focus'] not in store.sound.styles)):
                        raise ValueError('Choose an available style.')
                except ValueError as exc:
                    abort(400, str(exc))
                if config != discovery.settings(db):
                    store.stop_discovery(db, 'Settings changed. Start a new batch to use them.')
                    db.execute("INSERT OR REPLACE INTO preferences VALUES ('discovery_settings',?)", (json.dumps(config),))
                    db.execute("INSERT OR REPLACE INTO preferences VALUES ('discovery_revision',?)", (uuid.uuid4().hex,))
            if 'enabled' in data:
                db.execute("INSERT OR REPLACE INTO preferences VALUES ('discovery',?)", ('1' if data['enabled'] else '0',))
            status = store.discovery_status(db)
        store.discovery_changed.set()
        return jsonify(status)

    @app.get('/api/stats')
    def stats():
        size = sum(p.stat().st_size for p in store.media.iterdir() if p.is_file())
        return jsonify(bytes=size, free_bytes=shutil.disk_usage(store.root).free, data_dir=str(store.root))

    @app.get('/static/cover-<track_id>.img')
    def cover(track_id):
        # The WebView only allows static resource names. Resolve the opaque
        # track ID through SQLite and never use it as a filesystem path.
        with store.db() as db:
            row = track_exists(db, track_id)
        path = (store.media / row['filename']).resolve()
        if path.parent != store.media or path.suffix.lower() not in ('.mp3', '.m4a', '.flac', '.wav'):
            abort(404)
        try:
            image = embedded_cover(path, path.stat().st_mtime_ns)
        except OSError:
            image = None
        if not image:
            abort(404)
        return app.response_class(image[0], mimetype=image[1], headers={'Cache-Control': 'private, max-age=3600'})

    @app.get('/api/tracks/<track_id>/audio')
    def audio(track_id):
        with store.db() as db:
            row = track_exists(db, track_id)
        path = store.media / row['filename']
        if not path.is_file():
            abort(404, 'The audio file is missing. Import it again.')
        mime = {'.opus': 'audio/ogg', '.m4a': 'audio/mp4', '.flac': 'audio/flac',
                '.aac': 'audio/aac', '.webm': 'audio/webm'}.get(path.suffix)
        return send_file(path, mimetype=mime, conditional=True)

    @app.patch('/api/tracks/<track_id>')
    def update_track(track_id):
        data = body()
        fields = {}
        for key in ('title', 'artist'):
            if key in data:
                fields[key] = text_field(data, key)
        for key in ('album', 'genre'):
            if key in data:
                value = data[key]
                if not isinstance(value, str) or len(value) > 150:
                    abort(400, f'Enter a valid {key}.')
                fields[key] = value.strip()
        if 'liked' in data:
            if not isinstance(data['liked'], bool):
                abort(400, 'liked must be true or false.')
            fields['liked'] = int(data['liked'])
        with store.db() as db:
            track_exists(db, track_id)
            if fields:
                db.execute('UPDATE tracks SET ' + ','.join(k + '=?' for k in fields) + ' WHERE id=?', [*fields.values(), track_id])
        return jsonify(ok=True)

    @app.post('/api/tracks/<track_id>/played')
    def played(track_id):
        with store.db() as db:
            db.execute('BEGIN IMMEDIATE')
            track = track_exists(db, track_id)
            now = time.time()
            db.execute('UPDATE tracks SET plays=plays+1,last_played=? WHERE id=?', (now, track_id))
            db.execute('INSERT INTO listening_events (track_id,title,artist,played_at) VALUES (?,?,?,?)',
                       (track_id, track['title'], track['artist'], now))
        return jsonify(ok=True)

    @app.get('/api/recap')
    def recap():
        month = request.args.get('month', date.today().strftime('%Y-%m'))
        try:
            start = datetime.strptime(month, '%Y-%m')
            if start.strftime('%Y-%m') != month:
                raise ValueError
            end = start.replace(year=start.year + (start.month == 12), month=start.month % 12 + 1)
            bounds = (start.timestamp(), end.timestamp())
        except (ValueError, OverflowError, OSError):
            abort(400, 'Use a month in YYYY-MM format.')
        with store.db() as db:
            db.execute('BEGIN')
            totals = dict(db.execute("""
                SELECT count(*) AS plays, count(DISTINCT track_id) AS songs,
                       count(DISTINCT artist COLLATE NOCASE) AS artists
                FROM listening_events WHERE played_at>=? AND played_at<?
            """, bounds).fetchone())
            top_tracks = [dict(row) for row in db.execute("""
                SELECT e.track_id AS id, coalesce(t.title,max(e.title)) AS title,
                       coalesce(t.artist,max(e.artist)) AS artist, count(*) AS plays,
                       t.id IS NOT NULL AS available
                FROM listening_events AS e LEFT JOIN tracks AS t ON e.track_id=t.id
                WHERE e.played_at>=? AND e.played_at<?
                GROUP BY e.track_id ORDER BY plays DESC, title COLLATE NOCASE, e.track_id LIMIT 10
            """, bounds)]
            top_artists = [dict(row) for row in db.execute("""
                SELECT min(artist) AS artist,count(*) AS plays FROM listening_events
                WHERE played_at>=? AND played_at<? GROUP BY artist COLLATE NOCASE
                ORDER BY plays DESC, artist COLLATE NOCASE LIMIT 5
            """, bounds)]
        return jsonify(**totals, month=month, top_tracks=top_tracks, top_artists=top_artists)

    @app.post('/api/tracks/<track_id>/recording')
    def resolve_recording(track_id):
        data = body()
        choice = data.get('choice')
        if choice not in ('keep', 'undo'):
            abort(400, 'Choose whether to keep or undo the replacement.')
        with store.db() as db:
            db.execute('BEGIN IMMEDIATE')
            track = track_exists(db, track_id)
            prior = db.execute('SELECT * FROM prior_audio WHERE track_id=?', (track_id,)).fetchone()
            if not prior or track['source_url'] != data.get('current_url'):
                abort(409, 'This replacement is no longer pending. Refresh your library.')
            discarded = prior if choice == 'keep' else track
            retained = track if choice == 'keep' else prior
            if not (store.media / retained['filename']).is_file():
                abort(409, 'The selected file is missing. Neither version was removed.')
            if choice == 'undo':
                db.execute("""UPDATE tracks SET filename=?,source=?,source_url=?,fingerprint=?,duration=?,codec=?,bitrate=?
                              WHERE id=?""", (*[prior[key] for key in ('filename','source','source_url','fingerprint',
                                                                     'duration','codec','bitrate')], track_id))
                db.execute('DELETE FROM track_sources WHERE track_id=? AND url=?', (track_id, track['source_url']))
                db.execute("""DELETE FROM jobs WHERE track_id=? AND status='done' AND (url=? OR selected_url=?)""",
                           (track_id, track['source_url'], track['source_url']))
            else:
                db.execute("""UPDATE jobs SET message='Replacement kept' WHERE track_id=? AND url=? AND status='done'""",
                           (track_id, track['source_url']))
            db.execute('DELETE FROM prior_audio WHERE track_id=?', (track_id,))
        (store.media / discarded['filename']).unlink(missing_ok=True)
        return jsonify(ok=True)

    @app.delete('/api/tracks/<track_id>')
    def delete_track(track_id):
        with store.db() as db:
            db.execute('BEGIN IMMEDIATE')
            row = track_exists(db, track_id)
            prior = db.execute('SELECT filename FROM prior_audio WHERE track_id=?', (track_id,)).fetchone()
            db.execute('DELETE FROM tracks WHERE id=?', (track_id,))
            if db.execute("SELECT 1 FROM preferences WHERE key='discovery_seed' AND value=?", (track_id,)).fetchone():
                store.stop_discovery(db, 'The starting song was removed. Start another discovery batch.')
        (store.media / row['filename']).unlink(missing_ok=True)
        if prior:
            (store.media / prior['filename']).unlink(missing_ok=True)
        return jsonify(ok=True)

    @app.post('/api/upload')
    def upload():
        upload = request.files.get('file')
        if not upload or not upload.filename:
            abort(400, 'Choose an audio file.')
        ext = Path(upload.filename).suffix.lower()
        if ext not in {'.mp3', '.m4a', '.flac', '.wav', '.ogg', '.opus', '.aac'}:
            abort(400, 'Supported audio: MP3, M4A, FLAC, WAV, OGG, Opus, AAC.')
        path = store.temp / (uuid.uuid4().hex + ext)
        try:
            upload.save(path)
            try:
                audio_file = mutagen.File(path, easy=True)
            except Exception:
                audio_file = None
            if audio_file is None or not getattr(audio_file, 'info', None):
                abort(400, 'This file is not readable audio.')
            tags = audio_file.tags or {}
            metadata = dict(title=(tags.get('title') or [Path(upload.filename).stem])[0], artist=(tags.get('artist') or ['Unknown artist'])[0], album=(tags.get('album') or [''])[0], duration=audio_file.info.length, source='local')
            metadata.update(genre=(tags.get('genre') or [''])[0], codec=ext.lstrip('.'),
                            bitrate=round((getattr(audio_file.info, 'bitrate', 0) or 0) / 1000))
            result = {}
            track_id = store.add_track(path, metadata, result=result)
        finally:
            path.unlink(missing_ok=True)
        duplicate = result.get('duplicate', False)
        return jsonify(id=track_id, duplicate=duplicate), 200 if duplicate else 201

    @app.post('/api/playlists')
    def create_playlist():
        data = body()
        name = text_field(data, 'name', 80)
        playlist_id = uuid.uuid4().hex
        with store.db() as db:
            db.execute('INSERT INTO playlists VALUES (?,?,?)', (playlist_id, name, time.time()))
            if 'tracks' in data:
                set_playlist_tracks(db, playlist_id, data['tracks'])
        return jsonify(id=playlist_id), 201

    @app.route('/api/playlists/<playlist_id>', methods=['PATCH', 'DELETE'])
    def playlist(playlist_id):
        with store.db() as db:
            db.execute('BEGIN IMMEDIATE')
            if not db.execute('SELECT id FROM playlists WHERE id=?', (playlist_id,)).fetchone():
                abort(404, 'Playlist not found.')
            if request.method == 'DELETE':
                playlist_copy.drop_pending(db, playlist_id, deleting=True)
                db.execute('DELETE FROM playlists WHERE id=?', (playlist_id,))
            else:
                data = body()
                if 'expected_tracks' in data:
                    current = [r[0] for r in db.execute('SELECT track_id FROM playlist_tracks WHERE playlist_id=? ORDER BY position', (playlist_id,))]
                    if current != data['expected_tracks']:
                        abort(409, 'This playlist changed. Reopen the editor and try again.')
                if 'name' in data:
                    db.execute('UPDATE playlists SET name=? WHERE id=?', (text_field(data, 'name', 80), playlist_id))
                if 'tracks' in data:
                    set_playlist_tracks(db, playlist_id, data['tracks'])
                    db.execute("""DELETE FROM list_slots WHERE playlist_id=? AND track_id IS NOT NULL
                               AND track_id NOT IN (SELECT track_id FROM playlist_tracks WHERE playlist_id=?)""",
                               (playlist_id,playlist_id))
        return jsonify(ok=True)

    @app.get('/api/jobs')
    def jobs():
        with store.db() as db:
            rows = [dict(r) for r in db.execute("""SELECT j.*,r.track_id AS replace_id FROM jobs j
                      LEFT JOIN replacements r ON r.job_id=j.id WHERE status != 'done' OR created > ?
                      ORDER BY status='done', created DESC LIMIT 100""", (time.time() - 7 * 86400,))]
            last_play = db.execute('SELECT MAX(id) FROM listening_events').fetchone()[0] or 0
            for row in rows:
                row['candidates'] = json.loads(row['candidates'])
                if row['status'] not in ('needs_match', 'failed'):
                    continue
                target = playlist_copy.reference(db, row['id'])
                if not target and row['provider']=='spotify' and ' · ' in row['title']:
                    # Previously queued jobs only retained a display title.
                    target = playlist_copy.song(*row['title'].split(' · ',1))
                if target:
                    row['target'] = target
                    row['candidates'] = playlist_copy.review_choices(target, row['candidates'])
                    for hit in row['candidates']:
                        hit['matched_song'] = True
        return jsonify(jobs=rows, last_play=last_play)

    @app.post('/api/import')
    def import_link():
        data = body()
        provider, url = importer.normalize_link(text_field(data, 'url', 2000))
        title = text_field(data, 'title') if data.get('title') else ''
        replace_id = text_field(data, 'replace_id') if 'replace_id' in data else None
        video = data.get('video_audio') is True
        if video and (provider != 'youtube' or replace_id):
            abort(400, 'Video audio requires a selected YouTube video.')
        with store.db() as db:
            db.execute('BEGIN IMMEDIATE')
            track = store.saved_source(db, url)
            if replace_id:
                original = track_exists(db, replace_id)
                if (provider != 'youtube' or original['source'] not in ('youtube', 'soundcloud')
                        or original['source_url'] != data.get('current_url')):
                    abort(409, 'Only a current online download can be replaced. Refresh your library.')
                if track:
                    abort(409, 'That recording is already saved. Choose a different release.')
                if db.execute('SELECT 1 FROM prior_audio WHERE track_id=?', (replace_id,)).fetchone():
                    abort(409, 'Keep or undo the previous replacement first.')
                if db.execute("""SELECT 1 FROM replacements r JOIN jobs j ON j.id=r.job_id
                                 WHERE r.track_id=? AND j.status IN ('queued','working')""", (replace_id,)).fetchone():
                    abort(409, 'A replacement is already in progress. Check Imports.')
            if track:
                return jsonify(track_id=track['id'], message='Already in your library'), 200
            existing = db.execute("""
                SELECT id FROM jobs WHERE (url=? OR selected_url=?)
                AND status IN ('queued','working','needs_match') ORDER BY created LIMIT 1
            """, (url, url)).fetchone()
            if existing:
                if replace_id:
                    abort(409, 'This recording is already being imported.')
                return jsonify(id=existing['id'], message='This import is already queued or in progress'), 200
            job_id = uuid.uuid4().hex
            db.execute('INSERT INTO jobs (id,url,provider,status,title,created,updated,video_url) VALUES (?,?,?,?,?,?,?,?)',
                       (job_id, url, provider, 'queued', title, time.time(), time.time(), url if video else None))
            if replace_id:
                db.execute('INSERT INTO replacements VALUES (?,?,?)', (job_id, replace_id, original['filename']))
        return jsonify(id=job_id), 202

    def assert_no_pending(db, job_id, url):
        if db.execute("""SELECT 1 FROM jobs WHERE id!=? AND (url=? OR selected_url=?)
                         AND status IN ('queued','working','needs_match')""", (job_id, url, url)).fetchone():
            abort(409, 'This recording is already in progress. Check Imports.')

    @app.post('/api/jobs/<job_id>/retry')
    def retry(job_id):
        with store.db() as db:
            db.execute('BEGIN IMMEDIATE')
            job = db.execute("""SELECT * FROM jobs WHERE id=? AND
                (status='failed' OR (status='needs_match' AND provider IN ('spotify','playlist') AND selected_url IS NULL))""", (job_id,)).fetchone()
            if job and store.replacement_target(db, job_id):
                abort(409, 'Please start a new replacement from Song options.')
            if job:
                assert_no_pending(db, job_id, job['selected_url'] or job['url'])
            if not job:
                abort(409, 'This import is no longer waiting for a retry.')
            db.execute("UPDATE jobs SET status='queued',message='',updated=? WHERE id=?", (time.time(), job_id))
        return jsonify(ok=True)

    @app.post('/api/jobs/<job_id>/match')
    def match(job_id):
        data = body()
        provider, url = importer.normalize_link(text_field(data, 'url', 2000))
        if provider != 'youtube':
            abort(400, 'Choose a YouTube recording.')
        with store.db() as db:
            db.execute('BEGIN IMMEDIATE')
            job = db.execute("SELECT * FROM jobs WHERE id=? AND status IN ('needs_match','failed')", (job_id,)).fetchone()
            if not job:
                abort(409, 'This import is not waiting for a match.')
            if store.replacement_target(db, job_id):
                abort(409, 'Please choose a new replacement from Song options.')
            assert_no_pending(db, job_id, url)
            # Only Spotify is a reference to a different recording. Replacing
            # a failed direct URL must not make that URL an alias of the new one.
            if job['provider']=='spotify' and not playlist_copy.reference(db,job_id) and ' · ' in job['title']:
                title, artist = job['title'].split(' · ',1)
                db.execute('INSERT INTO spotify_targets VALUES (?,?,?,?,?)',
                           (job_id,title,artist,0,job['url'].split('/')[-1]))
            if job['provider'] != 'spotify':
                db.execute("UPDATE jobs SET url=?,provider='youtube',title=? WHERE id=?",
                           (url, text_field(data, 'title') if data.get('title') else '', job_id))
                job = dict(url=url)
            existing = store.saved_source(db, url)
            if existing:
                target = playlist_copy.reference(db, job_id)
                if target and data.get('video_audio') is not True:
                    saved = db.execute('SELECT * FROM tracks WHERE id=?',(existing['id'],)).fetchone()
                    if not playlist_copy.fits(target, saved):
                        abort(409,'That saved recording does not match this song.')
                store.remember_sources(db, existing['id'], job['url'], url)
                try:
                    playlist_copy.finish(db, job_id, existing['id'])
                except importer.ImportFailure as exc:
                    abort(409,str(exc))
                db.execute("""
                    UPDATE jobs SET selected_url=?,status='done',track_id=?,title=?,message=?,updated=? WHERE id=?
                """, (url, existing['id'], existing['title'], 'Already in your library', time.time(), job_id))
                return jsonify(ok=True, track_id=existing['id'], message='Already in your library')
            db.execute("UPDATE jobs SET selected_url=?,video_url=?,status='queued',message='',updated=? WHERE id=?",
                       (url, url if data.get('video_audio') is True else None, time.time(), job_id))
        return jsonify(ok=True)

    @app.delete('/api/jobs/<job_id>')
    def dismiss(job_id):
        with store.db() as db:
            result = db.execute("DELETE FROM jobs WHERE id=? AND status!='working'", (job_id,))
            if not result.rowcount:
                abort(409, 'Wait for the running import to finish.')
        return jsonify(ok=True)

    search_lock = threading.Lock()
    search_tasks = {}
    search_tasks_lock = threading.Lock()

    def selected_video(data, query, strict):
        if 'selected_video' not in data:
            return None
        video = data['selected_video']
        if not strict or not query or not isinstance(video, dict):
            abort(400, 'Select a video to find studio audio.')
        artist = video.get('artist', '')
        if not isinstance(artist, str) or len(artist) > 250:
            abort(400, 'Invalid video artist.')
        return text_field(video, 'title', 500), artist.strip()

    def review_target(data, query):
        if 'match_track' not in data:
            return None
        row = data['match_track']
        if not query or not isinstance(row, dict):
            abort(400,'Choose a song to match.')
        return playlist_copy.song(text_field(row,'title'),text_field(row,'artist'),row.get('duration'),row.get('ref'))

    def search_entries(query, strict, video, target):
        if target:
            versions = playlist_copy.requested_versions(target)
            if strict:
                selected = recordings.video_matcher(*video) if video else None
                def matches(hit):
                    return playlist_copy.fits(target,hit,strict=True) and (not selected or selected(hit))
                hits = importer.studio_search(query, matches, versions=versions)
                hits = [hit for hit in hits if matches(hit)]
            else:
                hits = playlist_copy.review_choices(target, importer.search(query,mode='youtube',versions=versions))
                if not any(hit.get('importable') is not False for hit in hits):
                    try:
                        extra = importer.music_search(query,versions=versions)
                    except Exception:
                        # A secondary provider failure should not hide a matching video.
                        if not hits:
                            raise importer.ImportFailure('Could not check YouTube Music. Retry the search.') from None
                    else:
                        hits.extend(extra)
            return [dict(hit,matched_song=True) for hit in playlist_copy.review_choices(target,hits)]
        if strict:
            if not video:
                return importer.studio_search(query)
            matches = recordings.video_matcher(*video)
            return [hit for hit in importer.studio_search(query, matches) if matches(hit)]
        with store.db() as db:
            options = recordings.options(discovery.settings(db))
        return importer.search(query, mode='youtube', **options)

    def search_task(task_id, query, strict, video, target):
        try:
            if query is None:
                entries = discovery.run(store, date.today().isoformat(), review=True)
            else:
                entries = search_entries(query, strict, video, target)
            result = dict(status='done', results=entries)
        except importer.ImportFailure as exc:
            result = dict(status='failed', error=str(exc)[:700])
        except Exception:
            app.logger.exception('YouTube search failed')
            result = dict(status='failed', error='Search stopped unexpectedly. Check your connection and try again.')
        try:
            with search_tasks_lock:
                search_tasks[task_id].update(result, updated=time.monotonic())
        finally:
            search_lock.release()

    @app.post('/api/search/tasks')
    def start_search_task():
        data = body()
        query = None if data.get('review') is True else text_field(data, 'query', 160)
        strict = data.get('studio_only') is True
        video = selected_video(data, query, strict)
        target = review_target(data, query)
        with search_tasks_lock:
            now = time.monotonic()
            for task_id, task in list(search_tasks.items()):
                if task['status'] != 'running' and now - task['updated'] > 900:
                    del search_tasks[task_id]
            for task_id, task in search_tasks.items():
                if (task['query'] == query and task['strict'] == strict and task['video'] == video
                        and task['target'] == target and task['status'] == 'running'):
                    return jsonify(id=task_id, status='running'), 202
            if not search_lock.acquire(blocking=False):
                abort(429, 'Another search is running. Wait for it to finish, then retry.')
            task_id = uuid.uuid4().hex
            search_tasks[task_id] = dict(query=query, strict=strict, video=video, target=target, status='running', updated=now)
            # Retain only a small number of results on phones with limited memory.
            while len(search_tasks) > 16:
                oldest = next(key for key, value in search_tasks.items() if value['status'] != 'running')
                del search_tasks[oldest]
            try:
                threading.Thread(target=search_task, args=(task_id, query, strict, video, target), daemon=True).start()
            except Exception:
                del search_tasks[task_id]
                search_lock.release()
                raise
        return jsonify(id=task_id, status='running'), 202

    @app.get('/api/search/tasks/<task_id>')
    def get_search_task(task_id):
        with search_tasks_lock:
            task = search_tasks.get(task_id)
            if task is None:
                abort(404, 'This search expired or Muso restarted. Search again.')
            return jsonify({key: value for key, value in task.items() if key not in ('query', 'updated', 'strict', 'video', 'target')})

    @app.post('/api/search')
    def search():
        data = body()
        query = text_field(data, 'query', 160)
        strict = data.get('studio_only') is True
        video = selected_video(data, query, strict)
        target = review_target(data, query)
        if not search_lock.acquire(blocking=False):
            abort(429, 'A search is already running. Please wait.')
        try:
            return jsonify(results=search_entries(query, strict, video, target))
        finally:
            search_lock.release()

    return app


def main():
    from waitress.server import create_server

    app = create_app()
    store = app.extensions['store']
    lock = (store.root / 'server.lock').open('w')
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        raise SystemExit('Muso is already running for this library.')
    port = int(os.environ.get('MUSO_PORT', '8765'))
    try:
        server = create_server(app, host='127.0.0.1', port=port, threads=8,
                               max_request_body_size=512 * 1024 * 1024)
    except OSError as exc:
        if exc.errno != EADDRINUSE:
            raise
        raise SystemExit(f'Port {port} is in use. Check the other local app or set MUSO_PORT to a free port.') from None
    threading.Thread(target=store.worker, daemon=True).start()
    print(f'Muso is ready at http://127.0.0.1:{port}', flush=True)
    server.run()


if __name__ == '__main__':
    main()
