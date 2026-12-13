"""Search stays responsive and exposes useful failures without live YouTube calls."""
import json
import sys
import urllib.parse
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import create_app
import importer
import recordings


class SearchTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.app = create_app(self.temp.name)
        self.client = self.app.test_client()
        self.headers = {'X-Muso-Token': self.app.extensions['store'].token}

    def start(self, query='Song Artist'):
        return self.client.post('/api/search/tasks', json={'query': query}, headers=self.headers)

    def done(self, task_id):
        for _ in range(200):
            data = self.client.get('/api/search/tasks/' + task_id).get_json()
            if data['status'] != 'running':
                return data
            time.sleep(.01)
        self.fail('Search worker never finished')

    def test_find_audio_filters_primary_and_catalogue_by_selected_song(self):
        selected = dict(title='North – Café Lights', artist='NorthVEVO')
        payload = dict(query='North', studio_only=True, selected_video=selected)
        wrong = [dict(title=t, artist=a, url=str(i), duration=190) for i,(t,a) in enumerate([
            ('Other Song','North - Topic'), ('Cafe Lights','South'), ('Cafe Lights Out','North'),
            ('Lights Cafe','North'), ('North','Cafe Lights'), ('Cafe Lights (Part II)','North')])]
        right = dict(title='Cafe Lights (feat. Moon)', artist='North - Topic', url='ok', duration=180)
        with patch('importer.search',return_value=wrong.copy()), patch('importer.music_search',return_value=wrong+[right]) as extra:
            task = self.client.post('/api/search/tasks',headers=self.headers,json=payload)
            self.assertEqual(self.done(task.json['id']),dict(status='done',results=[right]))
            extra.assert_called_once()
        with patch('importer.search',return_value=wrong+[right]), patch('importer.music_search') as extra:
            self.assertEqual(self.client.post('/api/search',headers=self.headers,json=payload).json['results'],[right])
            extra.assert_not_called()
        with patch('importer.search',return_value=wrong.copy()), patch('importer.music_search',side_effect=OSError):
            self.assertEqual(self.client.post('/api/search',headers=self.headers,json=payload).json['results'],[])
        self.assertFalse(self.client.get('/api/jobs').json['jobs'])

    def test_selected_caption_formats(self):
        for title, channel, song, artist in [
                ('One','North','One','North - Topic'),
                ('One - North','North','One','North'),
                ('North - One','Label','North - One (Official Audio)','NorthVEVO'),
                ('One | Film | North, South | Label','Label','One (From "Film")','North, South'),
                ('One | North','Label','One','North'),
                ('North - One ft. South','North','One','North, South'),
                ('One','North','One (2019 Remaster)','North'),
                ('星空','北','星空','北 - Topic')]:
            with self.subTest(title=title):
                matches = recordings.video_matcher(title,channel)
                self.assertTrue(matches(dict(title=song, artist=artist)))
                self.assertFalse(matches(dict(title='New song',artist=artist)))
                self.assertFalse(matches(dict(title='One',artist='Unrelated')))
        self.assertFalse(recordings.video_matcher('North - One (Remix)','North')(dict(title='One',artist='North')))

    def test_find_audio_does_not_share_a_task_with_a_different_selection(self):
        event = threading.Event()
        def slow(query, matches):
            event.wait(4)
            return []
        with patch('importer.studio_search',side_effect=slow):
            def start(artist):
                return self.client.post('/api/search/tasks',headers=self.headers,json=dict(
                    query='One',studio_only=True,selected_video=dict(title='One',artist=artist)))
            first = start('North')
            try:
                self.assertEqual(start('North').json['id'], first.json['id'])
                self.assertEqual(start('South').status_code,429)
                self.assertEqual(start(3).status_code,400)
            finally:
                event.set()
                self.done(first.json['id'])

    def test_typed_search_keeps_order_and_preserves_non_literal_hits(self):
        rows = [
            dict(id='00000000001', title='Corrected song (Official Video)', channel='North', duration=210),
            dict(id='RD00000000001', title='A mix', ie_key='YoutubeTab'),
            dict(id='00000000002', title='No other words in common', channel='North - Topic', duration=120),
            dict(id='00000000003', title='North Song', channel='North - Topic', duration=140),
            dict(id='00000000004', title='Live this evening', live_status='is_upcoming'),
            dict(id='PLabcdef3456', title='A list', ie_key='YoutubeTab'),
            dict(id='UC' + 'a'*22, title='A channel', ie_key='YoutubeTab'),
            dict(id='00000000005', title='Short', url='https://youtube.com/shorts/00000000005')]
        query = 'nrth sogn + 演奏 & sp=123'
        with patch('importer.ytdlp',return_value=json.dumps(dict(entries=rows))) as provider:
            response = self.done(self.start(query).json['id'])
            sync = self.client.post('/api/search',headers=self.headers,json=dict(query=query)).json
        self.assertEqual(response['results'],sync['results'])
        calls = [call.args[0][-1] for call in provider.call_args_list]
        self.assertEqual(len(calls),2)
        for source in calls:
            url = urllib.parse.urlsplit(source)
            self.assertEqual(url.netloc+url.path,'www.youtube.com/results')
            self.assertEqual(urllib.parse.parse_qs(url.query),{'search_query':[query]})
        hits = response['results']
        self.assertEqual([r['title'] for r in hits],[r['title'] for r in rows])
        self.assertEqual([r['youtube_type'] for r in hits],
                         ['Video','Mix','Video','Video','Upcoming','Playlist','Channel','Short'])
        self.assertEqual([r['importable'] for r in hits],[False,False,True,True,False,False,False,False])
        self.assertFalse(self.client.get('/api/jobs').json['jobs'])

    def test_android_keeps_the_same_first_page(self):
        import android_downloader
        rows = [dict(id=str(i).zfill(11),title='Nonliteral '+str(i),duration=130,
                     channel='Unknown') for i in range(30)]
        rows.insert(0,dict(id='unsafe/URL!',title='Never link this',url='https://example.com'))
        rows.insert(0,None)
        data = dict(entries=rows)
        with patch('yt_dlp.YoutubeDL') as ctor:
            provider = ctor.return_value.__enter__.return_value.extract_info
            provider.return_value = data
            actual = android_downloader.search('song a + b?',mode='youtube')
            self.assertEqual(ctor.call_args.args[0]['playlistend'],20)
            provider.assert_called_once_with('https://www.youtube.com/results?search_query=song+a+%2B+b%3F',download=False)
        with patch('importer.ytdlp',return_value=json.dumps(data)):
            self.assertEqual(actual,importer.search('song a + b?',mode='youtube'))
        self.assertEqual([r['title'] for r in actual],['Nonliteral '+str(i) for i in range(20)])
        self.assertTrue(all(r['url'].startswith('https://www.youtube.com/watch?v=') for r in actual))

    def test_studio_toggle_has_its_own_query_and_never_changes_auto_downloads(self):
        partial = dict(id='00000000001',title='Song',channel='Band',duration=120,
                       channel_is_verified=True,description='Provided to YouTube by Music label ...')
        other = dict(partial,id='00000000002',channel_is_verified=False)
        video = dict(partial,id='00000000003',title='Song (Music Video)')
        topic = dict(partial,id='00000000004',title='Another title',channel='Band - Topic')
        raw = json.dumps(dict(entries=[partial,other,video,topic]))
        with patch('importer.ytdlp',return_value=raw) as provider:
            resp = self.client.post('/api/search/tasks',json=dict(query='Song',studio_only=True),headers=self.headers)
            results = self.done(resp.json['id'])['results']
            self.assertTrue(provider.call_args.args[0][-1].endswith('Song official audio'))
            self.assertEqual([r['title'] for r in results],['Song','Another title'])
            self.assertTrue(results[0]['needs_check'])
            self.assertFalse(results[1]['needs_check'])
            self.assertEqual([r['title'] for r in importer.search('Song')],['Another title'])
        with self.assertRaises(importer.RecordingRejected):
            importer.check_recording(partial,'youtube')
        self.assertIsNone(recordings.classify(video,preview=True))

    def test_slow_search_does_not_hold_http_request_and_reuses_running_query(self):
        release = threading.Event()
        entered = threading.Event()
        result = [{'title': 'Song', 'artist': 'Artist', 'duration': 180,
                   'url': 'https://www.youtube.com/watch?v=abcdefghijk'}]
        def slow_search(query, *, mode):
            self.assertEqual(mode, 'youtube')
            entered.set()
            self.assertTrue(release.wait(5))
            return result
        with patch('importer.search', side_effect=slow_search) as search:
            task_id = None
            try:
                response = self.start()
                self.assertEqual(response.status_code, 202)
                task_id = response.json['id']
                self.assertTrue(entered.wait(1))
                self.assertEqual(self.client.get('/api/search/tasks/' + task_id).json['status'], 'running')
                self.assertEqual(self.start().json['id'], task_id)
                self.assertEqual(self.start('Another song').status_code, 429)
                self.assertEqual(self.client.post('/api/search', json={'query': 'Legacy'}, headers=self.headers).status_code, 429)
                self.assertEqual(self.client.get('/api/library').status_code, 200)
                self.assertEqual(self.client.get('/api/health').status_code, 200)
                self.assertEqual(search.call_count, 1)
            finally:
                release.set()
                if task_id:
                    self.assertEqual(self.done(task_id), {'status': 'done', 'results': result})

    def test_provider_failure_is_retained_and_retry_can_succeed(self):
        with patch('importer.search', side_effect=importer.ImportFailure('YouTube timed out. Retry.')):
            task_id = self.start().json['id']
            self.assertEqual(self.done(task_id), {'status': 'failed', 'error': 'YouTube timed out. Retry.'})
        with patch('importer.search', return_value=[]):
            retry = self.start()
            self.assertEqual(retry.status_code, 202)
            self.assertNotEqual(retry.json['id'], task_id)
            self.assertEqual(self.done(retry.json['id']), {'status': 'done', 'results': []})

    def test_search_validation_auth_and_expired_task(self):
        self.assertEqual(self.client.post('/api/search/tasks', json={'query': 'Song'}).status_code, 403)
        for query in ['', ' ' * 5, 42, 'x' * 161]:
            self.assertEqual(self.start(query).status_code, 400)
        response = self.client.get('/api/search/tasks/missing')
        self.assertEqual(response.status_code, 404)
        self.assertIn('restarted', response.json['error'])

    def test_completed_results_are_bounded_and_legacy_endpoint_still_works(self):
        with patch('importer.search', return_value=[]):
            oldest = self.start().json['id']
            self.done(oldest)
            for index in range(17):
                self.done(self.start(str(index)).json['id'])
            self.assertEqual(self.client.get('/api/search/tasks/' + oldest).status_code, 404)
            response = self.client.post('/api/search', json={'query': 'Legacy'}, headers=self.headers)
            self.assertEqual(response.json, {'results': []})

    def test_manual_discovery_preserves_provider_error(self):
        store = self.app.extensions['store']
        with store.db() as db:
            db.execute("INSERT INTO discovery_requests VALUES (1,'queued',0,'')")
        with patch('discovery.run', side_effect=importer.ImportFailure('Source unavailable: update downloader')):
            with self.assertLogs(level='ERROR'):
                store.process_discovery_request('2026-11-14')
        with store.db() as db:
            status = store.discovery_status(db)['manual']
        self.assertEqual(status['status'], 'failed')
        self.assertEqual(status['message'], 'Source unavailable: update downloader')

    def test_malformed_provider_json_is_actionable(self):
        for raw in ['not json', 'null', '{"entries": null}']:
            with patch('importer.ytdlp', return_value=raw):
                with self.assertRaisesRegex(importer.ImportFailure, 'unreadable search result'):
                    importer.search('Song Artist')


if __name__ == '__main__':
    unittest.main()
