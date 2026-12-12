"""Discovery contracts with deterministic source results; no live downloads."""
import json
import random
import sqlite3
import tempfile
import time
import unittest
from datetime import date
from pathlib import Path
from unittest.mock import patch

import discovery
import importer
from app import create_app, Store


class DiscoveryTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.app = create_app(self.tmp.name)
        self.store = self.app.extensions['store']
        self.client = self.app.test_client()
        self.headers = {'X-Muso-Token': self.store.token}
        self.day = date.today().isoformat()
        self.seed = self.add('Seed song', 'Seed Artist')
        self.other = self.add('Other song', 'Other Artist')
        with self.store.db() as db:
            db.execute('UPDATE tracks SET liked=1,plays=3,last_played=? WHERE id=?', (time.time(), self.seed))
            db.execute("INSERT OR REPLACE INTO preferences VALUES ('discovery','0')")

    def add(self, title, artist):
        path = self.store.temp / (title + '.m4a')
        path.write_bytes((title + artist).encode())
        return self.store.add_track(path, {'title': title, 'artist': artist, 'duration': 180})

    def change(self, **settings):
        return self.client.patch('/api/discovery', json={'settings': settings}, headers=self.headers)

    def start(self, **data):
        response = self.client.post('/api/discovery/run', json=data, headers=self.headers)
        self.assertEqual(response.status_code, 202, response.json)
        return response.json

    def status(self):
        return self.client.get('/api/discovery').json

    def entry(self, artist='New Artist', title='New Song', duration=180):
        return dict(title=title, artist=artist + ' - Topic', duration=duration,
                    url='https://www.youtube.com/watch?v=' + discovery.key(artist + title)[:11].ljust(11, '0'))

    def download(self, entry, action=None):
        def download(url, folder):
            if action:
                action()
            folder.mkdir(parents=True, exist_ok=True)
            path = folder / 'audio.m4a'
            path.write_bytes(url.encode())
            return path, dict(title=entry['title'], artist=entry['artist'], duration=entry['duration'],
                              source='youtube', source_url=url)
        return download

    def process(self, entries, action=None):
        with patch('importer.search', return_value=entries), patch('importer.download', side_effect=self.download(entries[0], action)) as download:
            self.store.process_discovery_request(self.day)
            return download.call_count

    def test_persisted_partial_settings_and_atomic_validation(self):
        self.assertEqual(self.change(mode='adventurous', batch_size=2, focus=' jazz,  soul ').status_code, 200)
        self.assertEqual(self.change(allow_live=False).status_code, 200)
        restarted = create_app(self.tmp.name).test_client().get('/api/discovery').json
        self.assertEqual(restarted['settings']['mode'], 'adventurous')
        self.assertEqual(restarted['settings']['focus'], 'jazz, soul')
        self.assertEqual(restarted['batch_size'], 2)
        for invalid in [None, [], {'daily_limit': 0}, {'batch_size': True}, {'allow_live': 1},
                        {'mode': 'anything'}, {'seeds': 'anything'}, {'focus': 'a,b,c,d,e,f,g'}, {'focus': 4},
                        {'focus': 'a' * 145 + ',b,c'}, {'exclude_anime': 1}, {'paid': True}]:
            response = self.client.patch('/api/discovery', json={'enabled': True, 'settings': invalid}, headers=self.headers)
            self.assertEqual(response.status_code, 400, invalid)
            self.assertFalse(self.status()['enabled'])
        self.assertEqual(self.status()['settings'], restarted['settings'])
        self.assertEqual(self.client.patch('/api/discovery', json={'settings': {}}).status_code, 403)

    def test_seed_controls_and_genre_cold_start(self):
        with self.store.db() as db:
            self.assertEqual([row['artist'] for row in discovery.seeds_for(db, {**discovery.DEFAULT_SETTINGS, 'seeds': 'liked'})], ['Seed Artist'])
            self.assertEqual([row['artist'] for row in discovery.seeds_for(db, {**discovery.DEFAULT_SETTINGS, 'seeds': 'recent'})], ['Seed Artist'])
            db.execute('UPDATE tracks SET liked=0,last_played=NULL')
        self.change(seeds='liked', focus='')
        self.assertEqual(self.client.post('/api/discovery/run', json={}, headers=self.headers).status_code, 409)
        self.change(focus='Indian classical', long_tracks=True)
        self.start()
        entry = self.entry(duration=1200)
        self.assertEqual(self.process([entry]), 1)
        self.assertEqual(self.status()['manual']['added'], 1)

    def test_modes_enforce_artist_membership(self):
        for mode, artist, expected in [('familiar', 'New Artist', 0), ('adventurous', 'Seed Artist', 0),
                                       ('balanced', 'New Artist', 1), ('familiar', 'Seed Artist', 1)]:
            with self.subTest(mode=mode, artist=artist):
                self.change(mode=mode, batch_size=1)
                self.start(seed_id=self.seed)
                self.store.discovery_cache.clear()
                self.assertEqual(self.process([self.entry(artist, mode)]), expected)
                self.assertEqual(self.status()['manual']['status'], 'done')

    def test_recording_filters_and_short_long_music(self):
        for title, option in [('Song (Live)', 'allow_live'), ('Song (Remix)', 'allow_remixes'), ('Song (Cover)', 'allow_covers')]:
            with self.subTest(title=title):
                self.assertIsNone(discovery.candidate(self.entry(title=title), {**discovery.DEFAULT_SETTINGS, option: False}))
                self.assertIsNotNone(discovery.candidate(self.entry(title=title), {**discovery.DEFAULT_SETTINGS, 'studio_only': False, option: True}))
        self.assertIsNotNone(discovery.candidate(self.entry(duration=45)))
        self.assertIsNone(discovery.candidate(self.entry(duration=1200)))
        self.assertIsNotNone(discovery.candidate(self.entry(duration=1200), {**discovery.DEFAULT_SETTINGS, 'long_tracks': True}))
        self.assertIsNone(discovery.candidate(self.entry(title='Full album', duration=1200), {**discovery.DEFAULT_SETTINGS, 'long_tracks': True}))

    def test_feedback_restore_and_inflight_exclusion(self):
        response = self.client.post('/api/tracks/' + self.seed + '/discovery-feedback', json={'kind': 'artist'}, headers=self.headers)
        self.assertEqual(response.status_code, 200)
        item = self.client.get('/api/discovery/feedback').json['items'][0]
        self.assertEqual(item['label'], 'Seed Artist')
        self.assertEqual(self.client.post('/api/discovery/run', json={'seed_id': self.seed}, headers=self.headers).status_code, 409)
        self.client.delete('/api/discovery/feedback', json=item, headers=self.headers)
        self.assertEqual(self.client.get('/api/discovery/feedback').json['items'], [])
        self.start(seed_id=self.seed)
        def exclude():
            self.client.post('/api/tracks/' + self.seed + '/discovery-feedback', json={'kind': 'artist'}, headers=self.headers)
        self.process([self.entry('Seed Artist')], exclude)
        self.assertEqual(self.status()['manual']['added'], 0)

    def test_stop_during_download_discards_audio_and_preserves_new_request(self):
        self.start()
        next_token = []
        def replace():
            self.client.post('/api/discovery/cancel', headers=self.headers)
            next_token.append(self.start()['token'])
        self.process([self.entry()], replace)
        status = self.status()
        self.assertEqual(status['token'], next_token[0])
        self.assertEqual(status['manual']['status'], 'queued')
        self.assertEqual(status['manual']['added'], 0)
        self.assertEqual(len(self.client.get('/api/library').json['tracks']), 2)
        self.assertEqual(list(self.store.temp.iterdir()), [])

    def test_settings_change_during_download_stops_old_batch(self):
        self.start()
        self.process([self.entry()], lambda: self.change(allow_live=True))
        self.assertEqual(self.status()['manual']['status'], 'cancelled')
        self.assertEqual(self.status()['manual']['added'], 0)
        self.assertEqual(len(self.client.get('/api/library').json['tracks']), 2)

    def test_stop_during_search_avoids_download_and_late_failure_cannot_clobber_new_batch(self):
        self.start()
        def search(query):
            self.client.post('/api/discovery/cancel', headers=self.headers)
            self.start()
            raise importer.ImportFailure('Old source failed')
        with patch('importer.search', side_effect=search), patch('importer.download') as download:
            self.store.process_discovery_request(self.day)
        self.assertFalse(download.called)
        self.assertEqual(self.status()['manual']['status'], 'queued')

    def test_manual_and_automatic_limits_and_reason(self):
        self.change(batch_size=1, daily_limit=2)
        self.start()
        entry = self.entry()
        self.assertEqual(self.process([entry]), 1)
        status = self.status()
        self.assertEqual(status['manual']['status'], 'done')
        self.assertEqual(status['manual']['added'], 1)
        track = next(t for t in self.client.get('/api/library').json['tracks'] if t['source'] == 'youtube')
        self.assertIn('New artist', track['discovery_reason'])
        self.assertEqual(track['discovered_on'], self.day)
        # Already saved recordings do not consume a batch slot or redownload.
        self.start()
        self.assertEqual(self.process([entry]), 0)
        self.assertEqual(self.status()['manual']['added'], 0)
        self.client.patch('/api/discovery', json={'enabled': True}, headers=self.headers)
        self.change(daily_limit=1)
        with patch('importer.search') as search:
            self.assertIsNone(discovery.run(self.store, self.day))
        self.assertFalse(search.called)
        # Explicit manual batches may exceed the automatic ceiling.
        self.start()
        self.store.discovery_cache.clear()
        self.assertEqual(self.process([self.entry('Another Artist')]), 1)
        self.assertEqual(self.status()['added'], 2)

    def test_auto_download_respects_settings_change_and_manual_priority(self):
        self.client.patch('/api/discovery', json={'enabled': True}, headers=self.headers)
        entry = self.entry()
        with patch('importer.search', return_value=[entry]), patch('importer.download', side_effect=self.download(entry, lambda: self.change(mode='familiar'))):
            discovery.run(self.store, self.day)
        self.assertEqual(self.status()['added'], 0)
        self.start()
        with patch('importer.search') as search:
            discovery.run(self.store, self.day)
        self.assertFalse(search.called)

    def test_auto_settings_snapshot_cannot_mix_old_config_with_new_revision(self):
        self.client.patch('/api/discovery', json={'enabled': True}, headers=self.headers)
        real_settings = discovery.settings
        changed = False
        def racing_settings(db):
            nonlocal changed
            config = real_settings(db)
            if not changed:
                changed = True
                self.change(mode='familiar')
            return config
        with patch('discovery.settings', side_effect=racing_settings), patch('importer.search') as search:
            discovery.run(self.store, self.day)
        self.assertFalse(search.called)
        self.assertEqual(self.status()['added'], 0)

    def test_cache_reuses_searches_but_expired_entries_refresh(self):
        with patch('importer.search', return_value=[self.entry()]) as search:
            discovery.cached_search(self.store, 'query')
            discovery.cached_search(self.store, 'query')
            self.assertEqual(search.call_count, 1)
            self.store.discovery_cache['query'] = (time.monotonic() - 301, [])
            discovery.cached_search(self.store, 'query')
            self.assertEqual(search.call_count, 2)

    def test_old_schema_feedback_migrates_without_backup_format_changes(self):
        with self.store.db() as db:
            db.execute('DROP TABLE discovery_explanations')
            db.execute('DROP TABLE discovery_labels')
            db.execute('INSERT INTO discovery_feedback VALUES (?,?)', ('artist', discovery.key('Seed Artist')))
            db.execute("INSERT INTO discovery_requests VALUES (1,'done',2,'')")
        rebuilt = create_app(self.tmp.name).test_client()
        self.assertEqual(rebuilt.get('/api/discovery').json['manual']['added'], 2)
        self.assertEqual(rebuilt.get('/api/discovery/feedback').json['items'][0]['label'], 'Seed Artist')
        self.assertEqual(len(rebuilt.get('/api/library').json['tracks']), 2)

    def test_top_genres_survive_query_budget_and_support_empty_library(self):
        config = self.status()['settings']
        self.assertEqual(discovery.style_focuses(config), list(discovery.TOP_GENRES))
        with self.store.db() as db:
            seeds = discovery.seeds_for(db)
        seeds.append({'title': 'Third song', 'artist': 'Third Artist', 'genre': '', 'liked': 0, 'plays': 1})
        queries = discovery.discovery_queries(seeds, set(), random.Random(1), config)
        self.assertLessEqual(len(queries), 9)
        for genre in discovery.TOP_GENRES:
            self.assertTrue(any(query.startswith(genre + ' music official audio') for query, *_ in queries))
        self.assertTrue(all('-anime' in query for query, *_ in queries))
        with self.store.db() as db:
            db.execute('DELETE FROM tracks')
        self.start()
        self.assertEqual(self.process([self.entry()]), 1)

    def test_old_empty_guidance_upgrades_but_custom_and_cleared_guidance_survive(self):
        for old_focus in ('', 'Urdu pop, jazz'):
            with self.store.db() as db:
                db.execute("INSERT OR REPLACE INTO preferences VALUES ('discovery_settings',?)",
                           (json.dumps({'focus': old_focus, 'mode': 'adventurous'}),))
            config = self.status()['settings']
            self.assertEqual(config['focus'], old_focus or ', '.join(discovery.TOP_GENRES))
            self.assertTrue(config['exclude_anime'])
            self.assertEqual(config['mode'], 'adventurous')
        self.change(focus='', exclude_anime=False)
        config = create_app(self.tmp.name).test_client().get('/api/discovery').json['settings']
        self.assertEqual(config['focus'], '')
        self.assertFalse(config['exclude_anime'])

    def test_anime_labels_filter_seeds_candidates_and_can_be_disabled(self):
        for field, value in [('title', 'Song (Anime Opening)'), ('genre', 'Anisong'),
                             ('album', 'Anison collection'), ('genre', 'アニメ'), ('title', 'Song (Ani-song)')]:
            with self.subTest(field=field):
                entry = {**self.entry(), field: value}
                self.assertIsNone(discovery.candidate(entry))
                self.assertIsNotNone(discovery.candidate(entry, {**discovery.DEFAULT_SETTINGS, 'exclude_anime': False}))
        # No blanket language, performer, soundtrack, or substring blocking.
        for title in ['Japanese pop', 'Animated dreams', 'Film soundtrack', 'Desi Pop song']:
            self.assertIsNotNone(discovery.candidate(self.entry(title=title)))
        with self.store.db() as db:
            db.execute("UPDATE tracks SET genre='Anime' WHERE id=?", (self.seed,))
            self.assertEqual([row['artist'] for row in discovery.seeds_for(db)], ['Other Artist'])
        response = self.client.post('/api/discovery/run', json={'seed_id': self.seed}, headers=self.headers)
        self.assertEqual(response.status_code, 409)
        self.change(exclude_anime=False)
        self.start(seed_id=self.seed)

    def test_anime_metadata_discovered_after_search_is_not_saved(self):
        self.start()
        entry = self.entry()
        original_download = self.download(entry)
        def tagged_download(url, folder):
            path, metadata = original_download(url, folder)
            return path, {**metadata, 'genre': 'Anime'}
        with patch('importer.search', return_value=[entry]), patch('importer.download', side_effect=tagged_download):
            self.store.process_discovery_request(self.day)
        self.assertEqual(self.status()['manual']['added'], 0)
        self.assertEqual(list(self.store.temp.iterdir()), [])
        # The final commit gate enforces the filter as well.
        path = self.store.temp / 'anime.m4a'
        path.write_bytes(b'anime')
        self.start()
        with self.store.db() as db:
            db.execute("UPDATE discovery_requests SET status='running'")
        self.assertIsNone(self.store.add_track(path, {'title': 'Anime song', 'artist': 'New', 'duration': 180},
                                              discovery_day=self.day, manual=True))
        # Explicit manual imports remain available.
        self.assertIsNotNone(self.store.add_track(path, {'title': 'Anime song', 'artist': 'New', 'duration': 180}))

    def test_exclusion_changes_during_download_and_style_deduplication(self):
        self.change(exclude_anime=False, focus='bedroom pop, Bedroom Pop, Desi Pop, Art Pop, Soft Rock')
        self.assertEqual(self.status()['settings']['focus'], 'bedroom pop, Desi Pop, Art Pop, Soft Rock')
        self.start()
        self.process([self.entry(title='Anime song')], lambda: self.change(exclude_anime=True))
        self.assertEqual(self.status()['manual']['status'], 'cancelled')
        self.assertEqual(self.status()['manual']['added'], 0)
        with self.store.db() as db:
            db.execute('DELETE FROM tracks')
        self.change(focus='Anime, Anisong')
        self.assertEqual(self.client.post('/api/discovery/run', json={}, headers=self.headers).status_code, 409)

    def test_song_discovery_uses_selected_song_instead_of_general_genres(self):
        self.change(batch_size=1, focus='Bedroom Pop, Desi Pop')
        with self.store.db() as db:
            db.execute("UPDATE tracks SET genre='Jazz' WHERE id=?", (self.seed,))
        status = self.start(seed_id=self.seed)
        self.assertEqual(status['seed']['id'], self.seed)
        entry = self.entry()
        with patch('importer.search', return_value=[entry]) as search, patch('importer.download', side_effect=self.download(entry)):
            self.store.process_discovery_request(self.day)
        queries = [call.args[0] for call in search.call_args_list]
        self.assertTrue(queries)
        self.assertTrue(all('Seed Artist' in query for query in queries))
        self.assertTrue(any('Seed song' in query for query in queries))
        self.assertFalse(any('Bedroom Pop' in query or 'Desi Pop' in query for query in queries))
        track = next(t for t in self.client.get('/api/library').json['tracks'] if t['source'] == 'youtube')
        self.assertIn('Based on Seed song by Seed Artist.', track['discovery_reason'])
        self.assertEqual(self.status()['settings']['focus'], 'Bedroom Pop, Desi Pop')

    def test_song_exclusion_removes_its_influence_and_stops_inflight_batch(self):
        self.start(seed_id=self.seed)
        def exclude():
            self.client.post('/api/tracks/' + self.seed + '/discovery-feedback', json={'kind': 'song'}, headers=self.headers)
        self.process([self.entry()], exclude)
        self.assertEqual(self.status()['manual']['status'], 'cancelled')
        self.assertEqual(self.status()['manual']['added'], 0)
        with self.store.db() as db:
            self.assertEqual([row['title'] for row in discovery.seeds_for(db)], ['Other song'])
        self.assertEqual(self.client.post('/api/discovery/run', json={'seed_id': self.seed}, headers=self.headers).status_code, 409)
        excluded = self.client.get('/api/discovery/feedback').json['items'][0]
        self.client.delete('/api/discovery/feedback', json=excluded, headers=self.headers)
        self.start(seed_id=self.seed)

    def test_active_batch_cannot_silently_ignore_different_requested_seed(self):
        first = self.start(seed_id=self.seed)
        repeated = self.start(seed_id=self.seed)
        self.assertEqual(first['token'], repeated['token'])
        for data in ({}, {'seed_id': self.other}):
            response = self.client.post('/api/discovery/run', json=data, headers=self.headers)
            self.assertEqual(response.status_code, 409)
            self.assertIn('Another discovery batch', response.json['error'])
        self.assertEqual(self.status()['seed']['id'], self.seed)
        self.client.post('/api/discovery/cancel', headers=self.headers)
        self.assertIsNone(self.start()['seed'])

    def test_deleting_starting_song_cancels_inflight_save_without_losing_other_music(self):
        self.start(seed_id=self.seed)
        self.process([self.entry()], lambda: self.client.delete('/api/tracks/' + self.seed, headers=self.headers))
        self.assertEqual(self.status()['manual']['status'], 'cancelled')
        self.assertIn('starting song was removed', self.status()['manual']['message'])
        self.assertEqual(self.status()['manual']['added'], 0)
        self.assertEqual([t['id'] for t in self.client.get('/api/library').json['tracks']], [self.other])
        self.assertEqual(list(self.store.temp.iterdir()), [])

    def test_missing_starting_song_never_falls_back_to_generic_queries(self):
        self.start(seed_id=self.seed)
        with self.store.db() as db:
            db.execute('DELETE FROM tracks WHERE id=?', (self.seed,))
        with patch('importer.search') as search:
            self.store.process_discovery_request(self.day)
        search.assert_not_called()
        self.assertEqual(self.status()['manual']['status'], 'failed')
        self.assertIn('starting song was removed', self.status()['manual']['message'])


if __name__ == '__main__':
    unittest.main()
