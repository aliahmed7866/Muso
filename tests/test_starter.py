"""An isolated, opt-in starter library. All source responses are synthetic."""
from datetime import date
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from app import create_app
import importer
import discovery
import random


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
        self.assertEqual(self.status()['settings'],dict(status['settings'],focus='Soft Rock',profile_guide=False))
        self.assertEqual(self.send().status_code,409)
        self.assertEqual(self.send('dismiss').status_code,200)
        self.assertNotIn('starter',self.status())

    def test_picker_save_only_and_reopen(self):
        snapshot = self.client.get('/api/presets').json
        self.assertEqual(snapshot['genres'], self.status()['starter']['choices'])
        self.assertEqual(len(snapshot['genres']), 18)
        self.assertEqual(self.status()['starter']['styles'], [])
        for key in ('popular','trending'):
            self.assertEqual(len(snapshot[key]),len(set(snapshot[key])))
            self.assertTrue(all(artist in snapshot['songs'] for artist in snapshot[key]))
        self.assertTrue(all(len(snapshot['artists'][name]) >= 3 for name in snapshot['genres']))
        for bad in ('Radiohead', [{}], ['Not in list'], ['Djo','Djo'], snapshot['popular'][:4]):
            response = self.client.post('/api/starter',headers=self.headers,json=dict(
                action='save',token='',styles=['Rock'],picks=bad))
            self.assertEqual(response.status_code,400)
        self.assertEqual(self.send(styles=snapshot['genres'][:7]).status_code,400)
        self.assertEqual(self.client.post('/api/starter',headers=self.headers,json=dict(
            action='save',token='',styles=['Alternative','Indie'],picks=['Radiohead'])).status_code,200)
        self.reopen()
        state = self.status()
        self.assertNotIn('starter',state)
        self.assertFalse(state['enabled'])
        self.assertEqual(state['manual']['status'],'idle')
        self.assertEqual(state['settings']['focus'],'Alternative, Indie')
        self.assertEqual(state['settings']['picks'],['Radiohead'])
        self.assertFalse(self.work().called)
        self.assertEqual(self.client.post('/api/discovery/run',headers=self.headers,json={}).status_code,202)
        lookups = [call.args[0] for call in self.work().call_args_list]
        self.assertTrue(any(q.startswith('Radiohead No Surprises') for q in lookups))
        self.assertTrue(any(q.startswith('Indie music') for q in lookups))

    def test_picks_guide_first_batch_then_local_mixes(self):
        chosen = dict(styles=['Alternative','Pop'],picks=['Radiohead','Djo'])
        self.assertEqual(self.client.post('/api/starter',headers=self.headers,json=dict(
            action='download',token='',**chosen)).status_code,202)
        self.reopen()
        lookups = [call.args[0] for call in self.work().call_args_list]
        self.assertEqual(len(lookups),4)
        self.assertTrue(any(q.startswith('Djo End of Beginning') for q in lookups))
        self.assertEqual(self.status()['starter']['picks'],chosen['picks'])
        self.send('dismiss')
        self.reopen()
        settings = self.status()['settings']
        tracks = [dict(artist='Radiohead',genre='Alternative',affinity=1),dict(artist='Other',genre='Folk')]
        discovery.apply_picks(tracks,settings)
        self.assertGreater(tracks[0]['affinity'],3)
        self.assertNotIn('affinity',tracks[1])
        guided = discovery.discovery_queries([],{'radiohead'},random.Random(4),settings)
        self.assertFalse(any('Radiohead' in q[0] for q in guided))
        self.assertTrue(any('Djo' in q[0] for q in guided))

    def test_advanced_preferences_survive_reopening_and_song_discovery_stays_specific(self):
        self.send('dismiss')
        self.client.patch('/api/discovery',headers=self.headers,json={'settings':dict(
            focus='ambient',picks=['Djo'],daily_limit=2,profile_mode='strong',batch_size=7)})
        self.reopen()
        response = self.client.patch('/api/discovery',headers=self.headers,json={'settings':dict(
            focus='Pop, Alternative',profile_guide=False,picks=['Radiohead'])})
        config = response.json['settings']
        self.assertEqual((config['daily_limit'],config['batch_size'],config['profile_mode']),(2,7,'strong'))
        example = dict(artist='Artist 1', title='First song', genre='Pop', plays=6, liked=True,album='')
        queries = discovery.discovery_queries([example],set(),random.Random(3),config,from_song=True)
        self.assertTrue(queries)
        self.assertTrue(all('Artist 1' in q[0] and 'Radiohead' not in q[0] for q in queries))
        self.assertFalse(response.json['enabled'])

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
