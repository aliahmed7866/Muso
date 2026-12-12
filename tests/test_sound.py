"""Synthetic profiles only. No account, real listening data or network calls."""
import json
from pathlib import Path
import random
import tempfile
import unittest
from unittest.mock import patch

from app import create_app
import discovery
import taste


def example():
    return dict(version=1, artists={taste.artist_key('Écho One'): ['a', .9]},
                styles=[dict(id='a', label='First', tags=['Example-A'], query='first sound', weight=8),
                        dict(id='b', label='Second', tags=['Example-B'], query='second sound', weight=4)])


class ProfileTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        self.app = create_app(tmp.name)
        self.store = self.app.extensions['store']
        self.store.sound = taste.Sound(example())
        self.client = self.app.test_client()
        self.headers = {'X-Muso-Token': self.store.token}

    def settings(self, **changes):
        return self.client.patch('/api/discovery', json=dict(settings=changes), headers=self.headers)

    def library(self):
        return self.client.get('/api/library').json

    def test_bounded_optional_asset_and_upgrade(self):
        assets = self.folder / 'web'
        assets.mkdir()
        src = assets / 'sound.json'
        self.assertIsNone(taste.load(assets, self.folder))
        for data in [None, {}, dict(version=1), dict(example(), styles=[]),
                     dict(example(), artists={'name':['b',1]}), dict(example(), version=2)]:
            src.write_text(json.dumps(data))
            self.assertIsNone(taste.load(assets, self.folder))
        src.write_text(json.dumps(example()))
        self.assertEqual(taste.load(assets, self.folder).match('ECHO ONE - Topic',''), ['a', .9])
        src.unlink()
        self.assertEqual(taste.load(assets, self.folder).match('New artist', 'Other / Example B'), ('b',0))
        src.write_bytes(b'x'*131073)
        self.assertEqual(taste.load(assets, self.folder).summary()[0]['id'], 'a')

    def test_controls_validate_and_leave_music_alone(self):
        with self.store.db() as db:
            db.execute("""INSERT INTO tracks(id,title,artist,filename,source,created,liked)
                          VALUES ('id','Song','Echo One feat. Duo','unused','local',0,1)""")
        data = self.library()
        self.assertNotIn(taste.artist_key('Écho One'), json.dumps(data))
        self.assertEqual(data['tracks'][0]['sound'], 'a')
        self.assertEqual(self.settings(profile_focus='b', profile_mode='strong').status_code,200)
        lower = self.library()['tracks'][0]['affinity']
        self.assertEqual(self.settings(profile_focus='a').status_code,200)
        self.assertGreater(self.library()['tracks'][0]['affinity'], lower)
        for change in [dict(profile_mode=True), dict(profile_mode='invalid'), dict(profile_focus='x'),
                       dict(profile_focus='a/x'), dict(profile_guide='yes')]:
            self.assertEqual(self.settings(**change).status_code,400)
        self.assertEqual(self.settings(profile_mode='off').status_code,200)
        track = self.library()['tracks'][0]
        self.assertNotIn('affinity',track)
        self.assertNotIn('sound',track)
        self.assertEqual(track['liked'], 1)
        self.assertEqual(track['title'], 'Song')

    def test_personal_search_limited_and_specific_requests_win(self):
        old = discovery.validate_settings({'focus':'my style'})
        self.assertFalse(old['profile_guide'])
        def queries(config, explicit=False):
            return discovery.discovery_queries([dict(title='Here',genre='',artist='Echo One',liked=True,plays=1)],
                 set(), random.Random(1), config, from_song=explicit, sound=self.store.sound)
        self.assertIn('my style',queries(old)[0][0])
        guided = discovery.validate_settings({'profile_guide': True, 'profile_focus':'b'}, old)
        self.assertTrue(queries(guided)[0][0].startswith('second sound'))
        self.assertLessEqual(len(queries(guided)), 9)
        self.assertTrue(all(len(q)<=160 and '-anime' in q for q,*_ in queries(guided)))
        for config, explicit in [(guided, True), (dict(guided,profile_mode='off'), False)]:
            self.assertFalse(any('first sound' in q or 'second sound' in q for q,*_ in queries(config,explicit)))

    def test_review_matches_exclusions_and_original_audio(self):
        def result(i,name,title):
            return dict(url='https://www.youtube.com/watch?v='+str(i).zfill(11),
                        title=title, artist=name+' - Topic',duration=180)
        entries = [result(0,'Other','Ordinary'),result(1,'Echo One','Track'),
                   result(2,'Echo One','Track (live)'), result(3,'Echo One','Anime theme')]
        with patch('importer.search',return_value=entries) as search, patch('importer.download') as download:
            picks = discovery.run(self.store,'',review=True)
            self.assertLessEqual(search.call_count,4)
            self.assertEqual([item['title'] for item in picks], ['Track','Ordinary'])
            self.assertIn('Fits First', picks[0]['reason'])
            with self.store.db() as db:
                db.execute("INSERT INTO discovery_feedback VALUES('artist',?)", (discovery.key('Echo One'),))
            self.assertEqual([item['title'] for item in discovery.run(self.store,'',review=True)], ['Ordinary'])
            download.assert_not_called()
