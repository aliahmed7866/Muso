"""Integration checks for saved rules, review-only discovery and import recovery."""
import base64
import json
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch
import wave
import zipfile

from mutagen.id3 import APIC
from mutagen.wave import WAVE

from app import create_app, Store
from backup import export_library, import_library, preview_library


def link(number):
    return 'https://www.youtube.com/watch?v=' + str(number).zfill(11)


class MusicWorkflows(unittest.TestCase):
    def setUp(self):
        home = tempfile.TemporaryDirectory()
        self.addCleanup(home.cleanup)
        self.root = Path(home.name)
        self.app = create_app(self.root / 'library')
        self.store = self.app.extensions['store']
        self.client = self.app.test_client()
        self.headers = {'X-Muso-Token': self.store.token}
        self.api('discovery', {'enabled': False}, 'PATCH')

    def api(self, path, data=None, method='POST'):
        return self.client.open('/api/' + path, method=method, json=data, headers=self.headers)

    def library(self):
        return self.client.get('/api/library').json

    def test_smart_edit_restore_and_stale_requests(self):
        entry = {'name': 'Evening', 'rules': {'query': '  café  pop ', 'liked': True, 'listening': 'unheard'}}
        saved = self.api('smart', entry)
        self.assertEqual(saved.status_code, 201)
        path = 'smart/' + saved.json['id']
        initial = self.library()['smart'][0]
        self.assertEqual(initial['rules']['query'], 'café pop')
        self.assertEqual(self.api(path, dict(initial, name='New name'), 'PATCH').status_code, 200)
        self.assertEqual(self.api(path, initial, 'PATCH').status_code, 409)
        self.assertEqual(self.api(path, initial, 'DELETE').status_code, 409)
        edits = self.library()['smart'][0]
        self.assertEqual(edits['name'], 'New name')
        self.assertEqual(self.api(path, edits, 'DELETE').status_code, 200)
        self.assertFalse(self.library()['smart'])

    def test_smart_validate_and_upgrade(self):
        with self.store.db() as db:
            db.execute('DROP TABLE smart_playlists')
        self.app = create_app(self.root / 'library')
        self.client = self.app.test_client()
        for invalid in [{'liked':1}, {'listening':'undefined'}, {'query':'x'*151}, {'source':['local']}, {'extra':1}]:
            self.assertEqual(self.api('smart', {'name':'Oops', 'rules':invalid}).status_code, 400)
        self.assertEqual(self.library()['smart'], [])

    def test_backup_keeps_added_time_and_preserves_local_edits(self):
        path = self.store.temp / 'song.mp3'
        path.write_bytes(b'audio')
        self.store.add_track(path, {'title':'Test song'})
        with self.store.db() as db:
            db.execute('UPDATE tracks SET created=1234')
        self.api('smart', {'name':'Fresh', 'rules':{'added':'week'}})
        archive = self.root / 'backup.zip'
        export_library(self.store.root, archive)
        other = Store(self.root / 'restored')
        self.assertEqual(preview_library(other, archive)['playlists'], 1)
        self.assertEqual(import_library(other, archive)['saved'], 1)
        with other.db() as db:
            db.execute("UPDATE smart_playlists SET name='Changed'")
        self.assertEqual(import_library(other, archive)['duplicates'], 1)
        with other.db() as db:
            self.assertEqual([r[0] for r in db.execute('SELECT name FROM smart_playlists')], ['Changed'])
            self.assertEqual(db.execute('SELECT created FROM tracks').fetchone()[0], 1234)

    def test_bad_rule_is_rejected_before_any_restore(self):
        archive = self.root / 'invalid.zip'
        with zipfile.ZipFile(archive, 'w') as out:
            out.writestr('muso-backup.json', json.dumps({'format':'muso-portable-1',
                'smart_playlists':[{'id':'smart-'+'0'*32, 'name':'X', 'rules':{'liked':3}}]}))
        with self.assertRaises(ValueError):
            import_library(self.store, archive)
        self.assertFalse(self.library()['smart'])

    def test_review_is_bounded_and_never_downloads(self):
        entries = [dict(title='Song '+str(i), artist='Artist '+str(i)+' - Topic',
                        duration=181, url=link(i)) for i in range(5)]
        entries[1]['title'] = 'Anime soundtrack'
        entries[2]['duration'] = None
        self.api('import', {'url':link(3)})
        before = self.library()
        with patch('importer.search', return_value=entries) as search, patch('importer.download') as download:
            job = self.api('search/tasks', {'review':True}).json['id']
            for _ in range(200):
                result = self.client.get('/api/search/tasks/' + job).json
                if result['status'] != 'running':
                    break
                time.sleep(.01)
            self.assertEqual(result['status'], 'done')
            self.assertEqual({r['url'] for r in result['results']}, {link(0), link(4)})
            self.assertTrue(all(r['reason'] for r in result['results']))
            self.assertLessEqual(search.call_count, 4)
            download.assert_not_called()
        self.assertEqual(self.library(), before)
        self.assertEqual(len(self.client.get('/api/jobs').json['jobs']), 1)

    def test_alternative_does_not_alias_failed_song(self):
        first = self.api('import', {'url':link(1), 'title':'Song one'}).json['id']
        self.store.update_job(first, status='failed')
        path = self.store.temp / 'new.m4a'
        path.write_bytes(b'new audio')
        saved = self.store.add_track(path, {'source_url':link(2), 'title':'Song two'})
        result = self.api('jobs/' + first + '/match', {'url':link(2)})
        self.assertEqual(result.json['track_id'], saved)
        with self.store.db() as db:
            self.assertIsNone(self.store.saved_source(db, link(1)))
        self.assertEqual(self.api('jobs/' + first + '/retry').status_code, 409)

    def test_retry_does_not_duplicate_pending_work(self):
        job = self.api('import', {'url':link(1)}).json['id']
        self.store.update_job(job, status='failed')
        self.api('import', {'url':link(1)})
        self.api('import', {'url':link(2)})
        self.assertEqual(self.api('jobs/' + job + '/retry').status_code, 409)
        self.assertEqual(self.api('jobs/' + job + '/match', {'url':link(2)}).status_code, 409)

    def test_embedded_png_and_missing_artwork(self):
        audio = self.store.temp / 'small.wav'
        with wave.open(str(audio), 'wb') as f:
            f.setnchannels(1)
            f.setsampwidth(2)
            f.setframerate(8000)
            f.writeframes(bytes(16000))
        png = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==')
        song = WAVE(audio)
        song.add_tags()
        song.tags.add(APIC(encoding=3, mime='image/png', type=3, desc='Cover', data=png))
        song.save()
        ident = self.store.add_track(audio, {'title':'Song'})
        response = self.client.get('/static/cover-' + ident + '.img')
        self.assertEqual((response.status_code, response.mimetype, response.data), (200, 'image/png', png))
        self.assertEqual(self.client.get('/static/cover-missing.img').status_code, 404)
