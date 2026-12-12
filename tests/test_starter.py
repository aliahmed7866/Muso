"""An isolated, opt-in starter library. All source responses are synthetic."""
from datetime import date
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from app import create_app
import importer


class StarterTests(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.root = root.name
        self.reopen()
        with self.store.db() as db:
            db.execute("INSERT OR REPLACE INTO preferences VALUES ('discovery','0')")

    def reopen(self):
        app = create_app(self.root)
        self.client = app.test_client()
        self.store = app.extensions['store']
        self.store.starter_enabled = True
        self.headers = {'X-Muso-Token':self.store.token}

    def status(self):
        return self.client.get('/api/discovery').json

    def send(self, action='download', token=None, styles=None):
        return self.client.post('/api/starter', headers=self.headers, json=dict(
            action=action, token=self.status()['token'] if token is None else token,
            styles=['Pop','Indie'] if styles is None else styles))

    def work(self, available=8, cancel=False, fail=False, rejected=0, attempts=None):
        def search(query):
            if fail:
                raise importer.ImportFailure('No network')
            return [dict(artist='Performer ' + str(i) + ' - Topic',title='Song ' + str(i),
                         duration=180, url='https://www.youtube.com/watch?v=demo%07d' % i)
                    for i in range(available)]
        def save(url, folder):
            if cancel:
                self.send('dismiss')
            n = int(url[-7:])
            if attempts is not None:
                attempts.append(n)
            if n < rejected:
                raise importer.ImportFailure('Not studio audio')
            folder.mkdir(exist_ok=True, parents=True)
            file = folder / 'audio.m4a'
            file.write_bytes(url.encode())
            return file, dict(title='Song ' + str(n), artist='Performer ' + str(n),
                              duration=180, source_url=url, source='youtube')
        with patch('importer.search', side_effect=search) as lookup, patch('importer.download', side_effect=save):
            self.store.process_discovery_request(date.today().isoformat())
        return lookup

    def test_private_build_and_existing_library_are_unchanged(self):
        self.store.starter_enabled = False
        self.assertNotIn('starter',self.status())
        self.assertEqual(self.send().status_code,404)
        self.store.starter_enabled = True
        audio = Path(self.root) / 'import.m4a'
        audio.write_bytes(b'Example audio')
        self.store.add_track(audio,dict(title='Song',artist='Singer',duration=140))
        self.assertNotIn('starter',self.status())
        self.assertEqual(self.send().status_code,409)

    def test_idle_skip_and_validation(self):
        self.assertFalse(self.status()['enabled'])
        self.assertEqual(self.status()['manual']['status'],'idle')
        self.assertIn('starter',self.status())
        self.assertEqual(self.client.post('/api/starter',json={}).status_code,403)
        for styles in ([],['Unknown'],['Pop','Pop'],['Pop',{}]):
            self.assertEqual(self.send(styles=styles).status_code,400)
        self.assertEqual(self.send('dismiss').status_code,200)
        self.reopen()
        self.assertNotIn('starter',self.status())
        self.assertEqual(self.status()['manual']['status'],'idle')
        self.assertEqual(self.send().status_code,409)
        self.assertFalse(self.work().called)

    def test_empty_library_to_five_unique_tracks_once(self):
        status = self.status()
        self.assertEqual(self.send(styles=['Soft Rock']).status_code,202)
        self.assertEqual(self.send(token=status['token']).status_code,409)
        lookup = self.work()
        self.assertEqual(lookup.call_count,1)
        self.assertIn('Soft Rock',lookup.call_args.args[0])
        self.assertIn('official audio',lookup.call_args.args[0])
        self.assertEqual(self.status()['manual']['added'],1)
        self.reopen()
        for _ in range(7):
            self.work()
        data = self.client.get('/api/library').json
        self.assertEqual(len(set(t['id'] for t in data['tracks'])),5)
        self.assertEqual(len(data['tracks']),5)
        self.assertEqual(self.status()['manual']['status'],'done')
        self.assertFalse(self.status()['enabled'])
        self.assertEqual(self.status()['settings'],status['settings'])
        self.assertEqual(self.send().status_code,409)
        self.assertEqual(self.send('dismiss').status_code,200)
        self.assertNotIn('starter',self.status())

    def test_retry_after_empty_results_fetches_fresh_matches(self):
        self.send()
        self.work(available=0)
        self.assertEqual(self.status()['manual']['added'],0)
        self.assertEqual(self.send().status_code,202)
        self.assertTrue(self.work().called)
        self.assertEqual(self.status()['manual']['added'],1)

    def test_no_repeat_downloads_and_bounded_attempts(self):
        self.send()
        attempts = []
        for _ in range(6):
            self.work(rejected=1,attempts=attempts)
        self.assertEqual(self.status()['manual']['added'],5)
        self.assertEqual(len(attempts),6)
        self.assertEqual(len(set(attempts)),6)

    def test_unavailable_sources_are_capped_and_explicit_retry_resets_budget(self):
        self.send()
        attempts = []
        self.work(available=15,rejected=15,attempts=attempts)
        self.assertEqual(len(attempts),10)
        self.assertEqual(self.status()['manual']['status'],'failed')
        self.send()
        self.work(attempts=attempts)
        self.assertEqual(self.status()['manual']['added'],1)
        self.assertEqual(len(attempts),11)

    def test_failed_and_partial_retry_and_cancel(self):
        self.send()
        self.work(fail=True)
        self.assertEqual(self.status()['manual']['status'],'failed')
        self.send()
        self.work()
        self.reopen()
        self.work(fail=True)
        self.assertEqual(self.status()['manual']['added'],1)
        self.assertEqual(self.send().status_code,202)
        self.assertEqual(self.status()['manual']['added'],1)
        self.work(cancel=True)
        self.assertEqual(self.status()['manual']['status'],'cancelled')
        self.assertEqual(len(self.client.get('/api/library').json['tracks']),1)
        self.assertNotIn('starter',self.status())
        self.assertFalse(self.status()['enabled'])
