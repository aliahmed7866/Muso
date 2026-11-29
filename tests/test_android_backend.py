import importlib
import json
from pathlib import Path
import sys
import tempfile
import unittest
import wave
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'android-app/app/src/main/python'))
import android_backend
import importer


class AndroidBackendTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.patch = patch.multiple(importer, search=importer.search, download=importer.download)
        self.patch.start()
        self.addCleanup(self.patch.stop)
        android_backend._web = None
        android_backend.start(self.temp.name, str(ROOT), worker=False)

    def api(self, path, method='GET', body=None):
        return json.loads(android_backend.api('/api/' + path, method, json.dumps(body) if body is not None else ''))

    def audio(self, name='test.wav'):
        path = Path(self.temp.name, 'imports', name)
        with wave.open(str(path), 'wb') as output:
            output.setnchannels(1); output.setsampwidth(2); output.setframerate(8000)
            output.writeframes(b'\0\0' * 8000)
        return json.loads(android_backend.import_file(str(path), name))

    def test_library_playlist_duplicate_and_recap_in_process(self):
        saved = self.audio()
        duplicate = self.audio('copy.wav')
        self.assertEqual(saved['id'], duplicate['id'])
        self.assertTrue(duplicate['duplicate'])
        library = self.api('library')['data']
        self.assertEqual(1, len(library['tracks']))
        self.assertFalse(library['discovery']['enabled'])
        self.assertEqual(201, self.api('playlists', 'POST', dict(name='Phone playlist', tracks=[saved['id']]))['status'])
        self.assertEqual(200, self.api('tracks/' + saved['id'], 'PATCH', dict(liked=True))['status'])
        android_backend.played(saved['id'])
        self.assertEqual(200, self.api('recap?month=2026-11')['status'])
        items = json.loads(android_backend.items(json.dumps([saved['id'], 'missing'])))
        self.assertEqual(1, len(items))
        self.assertTrue(Path(items[0]['path']).is_file())
        mime, html = android_backend.asset('/')
        self.assertEqual('text/html', mime)
        self.assertIn(b'/static/android.js', html)
        self.assertIn(b'Recap', html)

    def test_bridge_and_import_boundaries(self):
        for path in ['/api/../token', '/etc/passwd', '/api/tracks/a/audio', '/api/upload']:
            with self.assertRaises(ValueError):
                android_backend.api(path, 'GET', '')
        for path in ['/api/library', '/static/../../token', '/static/../app.py', 'https://example.com']:
            with self.assertRaises(ValueError):
                android_backend.asset(path)
        outside = Path(self.temp.name, 'outside.wav')
        outside.write_bytes(b'not audio')
        with self.assertRaises(ValueError):
            android_backend.import_file(str(outside), outside.name)
        self.assertTrue(outside.exists())

    def test_missing_audio_is_not_sent_to_native_player(self):
        saved = self.audio()
        items = json.loads(android_backend.items(json.dumps([saved['id']])))
        Path(items[0]['path']).unlink()
        self.assertEqual('[]', android_backend.items(json.dumps([saved['id']])))

    def test_backup_export_preview_import_and_location_boundary(self):
        self.audio()
        folder = Path(self.temp.name, 'transfers'); folder.mkdir()
        archive = folder / 'test.zip'
        class Observer:
            def __init__(self): self.progress = []
            def report(self, state): self.progress.append(json.loads(state))
        observer = Observer()
        self.assertEqual(1, json.loads(android_backend.export_backup(str(archive), observer))['tracks'])
        preview = json.loads(android_backend.preview_backup(str(archive)))
        self.assertEqual((1, 1), (preview['tracks'], preview['matches']))
        result = json.loads(android_backend.import_backup(str(archive), observer))
        self.assertEqual((0, 1, []), (result['saved'], result['duplicates'], result['errors']))
        self.assertTrue(observer.progress)
        self.assertTrue(archive.exists(), 'Native transfer manager owns staged archive lifetime')
        with self.assertRaises(ValueError): android_backend.preview_backup(str(Path(self.temp.name, 'outside.zip')))

    def test_legacy_backup_through_android_transfer_api(self):
        import zipfile
        folder = Path(self.temp.name, 'transfers'); folder.mkdir()
        archive = folder / 'legacy.zip'
        metadata = json.loads((ROOT / 'tests/fixtures/muso-portable-1-legacy.json').read_text())
        with zipfile.ZipFile(archive, 'w') as output:
            output.writestr('muso-backup.json', json.dumps(metadata))
            for track in metadata['tracks']:
                output.writestr('media/' + track['filename'], ('legacy ' + track['id']).encode())
        self.assertEqual(2, json.loads(android_backend.preview_backup(str(archive)))['tracks'])
        self.assertEqual(2, json.loads(android_backend.import_backup(str(archive)))['saved'])
        self.assertEqual(2, json.loads(android_backend.import_backup(str(archive)))['duplicates'])
        library = self.api('library')['data']
        self.assertEqual(2, len(library['tracks']))
        self.assertEqual(2, len(library['playlists'][0]['tracks']))

    def test_continuation_uses_saved_audio_and_preserves_explicit_queue(self):
        saved = self.audio()
        store = android_backend._store
        with store.db() as db:
            filename = db.execute('SELECT filename FROM tracks WHERE id=?', (saved['id'],)).fetchone()[0]
            db.executemany("INSERT INTO tracks(id,title,artist,filename,source,created) VALUES (?,?,?,?,?,?)",
                           [(name, name, 'Artist', filename, 'local', 0)
                            for name in ['next', 'history', 'fresh-a', 'fresh-b']])
            db.execute("INSERT INTO tracks(id,title,artist,filename,source,created) VALUES (?,?,?,?,?,?)",
                       ('gone', 'Missing', 'Artist', 'missing.wav', 'local', 0))
        chosen = json.loads(android_backend.continuation_items(
            json.dumps([saved['id'], 'next']), '["history"]', saved['id']))
        self.assertEqual({'fresh-a', 'fresh-b', 'history'}, {item['id'] for item in chosen})
        self.assertEqual('history', chosen[-1]['id'])
        self.assertTrue(all(Path(item['path']).is_file() for item in chosen))
        self.assertEqual('[]', android_backend.continuation_items(
            json.dumps([saved['id'], 'next', 'history', 'fresh-a', 'fresh-b']), '[]', saved['id']))
        for invalid in ['{}', '[{}]', 'null']:
            with self.assertRaises(ValueError):
                android_backend.continuation_items(invalid, '[]', saved['id'])

    def test_requested_queue_lookup_is_bounded_and_preserves_occurrences(self):
        from contextlib import contextmanager
        store = android_backend._store
        saved = self.audio()
        with store.db() as db:
            filename = db.execute('SELECT filename FROM tracks WHERE id=?', (saved['id'],)).fetchone()[0]
            db.executemany("INSERT INTO tracks(id,title,artist,filename,source,created) VALUES (?,?,?,?,?,?)",
                           [(f'bulk-{i}', f'Track {i}', 'Artist', filename, 'local', i) for i in range(1005)])
        queries = []
        original_db = store.db
        @contextmanager
        def traced():
            with original_db() as db:
                db.set_trace_callback(queries.append)
                yield db
        with patch.object(store, 'db', traced):
            requested = [f'bulk-{i}' for i in range(1005)] + ['missing', 'bulk-8']
            output = json.loads(android_backend.items(json.dumps(requested)))
        self.assertEqual(requested[:-2] + ['bulk-8'], [item['id'] for item in output])
        selects = [q for q in queries if q.startswith('SELECT')]
        self.assertEqual(2, len(selects))
        self.assertTrue(all('WHERE id IN' in q for q in selects))
        with self.assertRaises(ValueError): android_backend.items('[{}]')

    def test_library_batches_playlist_members_without_changing_order(self):
        from contextlib import contextmanager
        store = android_backend._store
        song = self.audio()['id']
        with store.db() as db:
            db.executemany('INSERT INTO playlists VALUES (?,?,?)', [(f'p{i}', f'List {i}', i) for i in range(200)])
            db.executemany('INSERT INTO playlist_tracks VALUES (?,?,?)', [(f'p{i}', song, 0) for i in range(0,200,2)])
        queries = []
        original_db = store.db
        @contextmanager
        def traced():
            with original_db() as db:
                db.set_trace_callback(queries.append)
                yield db
        with patch.object(store, 'db', traced):
            playlists = self.api('library')['data']['playlists']
        self.assertEqual(200, len(playlists))
        for i, playlist in enumerate(playlists): self.assertEqual([song] if i % 2 == 0 else [], playlist['tracks'])
        self.assertEqual(1, sum(q.startswith('SELECT') and 'FROM playlist_tracks' in q for q in queries))


if __name__ == '__main__':
    unittest.main()
