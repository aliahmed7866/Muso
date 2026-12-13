"""The same selected YouTube ID must reach each of the three import routes."""
import io
import sys
import tempfile
import unittest
import urllib.error
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'android-app/app/src/main/python'))
import android_downloader
import importer
import playlist_copy
from app import create_app

URL = 'https://www.youtube.com/watch?v=abcdefghijk'
TRACK = 'https://open.spotify.com/track/' + 'A' * 22
VIDEO = dict(id='abcdefghijk', title='One (Lyrics Video)', uploader='Label', duration=257,
             ext='webm', vcodec='none', acodec='opus')


class AudioRouting(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.app = create_app(tmp.name)
        self.store = self.app.extensions['store']
        self.client = self.app.test_client()

    def post(self, path, **data):
        return self.client.post('/api/' + path, json=data, headers={'X-Muso-Token':self.store.token})

    def job(self):
        return self.client.get('/api/jobs').json['jobs'][0]

    def complete_video(self):
        def extract(url, download):
            self.assertEqual(url, URL)
            self.assertTrue(download)
            opts = dl.call_args.args[0]
            self.assertIsNone(opts['match_filter'](VIDEO))
            Path(opts['outtmpl'].replace('%(ext)s','webm')).write_bytes(b'test audio')
            return VIDEO
        with patch('importer.download', android_downloader.download), patch('yt_dlp.YoutubeDL') as dl:
            dl.return_value.__enter__.return_value.extract_info.side_effect = extract
            self.assertTrue(self.store.process_one())
        self.assertEqual(self.job()['status'],'done')
        tracks = self.client.get('/api/library').json['tracks']
        self.assertEqual([t['source_url'] for t in tracks],[URL])
        return tracks[0]['id']

    def test_discover_and_repeated_import(self):
        self.assertEqual(self.post('import',url=TRACK,video_audio=True).status_code,400)
        self.assertEqual(self.post('import',url=URL,video_audio=True).status_code,202)
        self.assertEqual(self.post('import',url=URL,video_audio=True).status_code,200)
        self.assertEqual(self.job()['video_url'],URL)
        saved = self.complete_video()
        self.assertEqual(self.post('import',url=URL).json['track_id'],saved)

    def test_spotify_review_preserves_track_and_selected_source(self):
        job = self.post('import',url=TRACK).json['id']
        self.store.update_job(job,status='needs_match')
        self.assertEqual(self.post('jobs/'+job+'/match',url=URL,video_audio=True).status_code,200)
        saved = self.complete_video()
        self.assertEqual(self.post('import',url=TRACK).json['track_id'],saved)

    def test_playlist_saves_in_original_slot(self):
        data = self.post('playlist-copies/preview',text='Singer - One').json
        pid = self.post('playlist-copies',preview=data['preview'],name='List').json['id']
        self.post('playlist-copies/'+pid,action='pick',slot=0,url=URL,video_audio=True)
        saved = self.complete_video()
        self.assertEqual(self.client.get('/api/playlist-copies/'+pid).json['items'][0]['track_id'],saved)

    def test_explicit_choice_never_carries_to_other_recordings(self):
        job = self.post('import',url=URL,video_audio=True).json['id']
        self.store.update_job(job,status='failed')
        self.post('jobs/'+job+'/match',url=URL[:-1]+'X')
        self.assertIsNone(self.job()['video_url'])
        with self.assertRaises(importer.RecordingRejected):
            importer.check_recording(VIDEO,'youtube')
        for changes in [dict(is_live=True),dict(duration=3601),dict(duration=0),dict(id='abcdefghijX')]:
            with self.assertRaises(importer.ImportFailure):
                importer.check_recording(dict(VIDEO,**changes),'youtube',video_url=URL)

    def test_catalogue_metadata_and_strict_check(self):
        watch = dict(videoId='abcdefghijk',watchEndpointMusicSupportedConfigs=dict(
            watchEndpointMusicConfig=dict(musicVideoType='MUSIC_VIDEO_TYPE_ATV')))
        def col(*runs):
            return dict(musicResponsiveListItemFlexColumnRenderer=dict(text=dict(runs=runs)))
        item = dict(flexColumns=[col(dict(navigationEndpoint=dict(watchEndpoint=watch))),
            col(*(dict(text=t) for t in ['North',' & ','South',' • ','Album',' • ','4:17']))])
        self.assertEqual(importer._song_details(item), ('abcdefghijk','North, South',257))
        watch['watchEndpointMusicSupportedConfigs']['watchEndpointMusicConfig']['musicVideoType']='MUSIC_VIDEO_TYPE_OMV'
        self.assertIsNone(importer._song_details(item))
        row = playlist_copy.song('One','North, South',257)
        hit = dict(title='One',artist='North, South',duration=257,url=URL)
        with patch('importer.search',return_value=[]), patch('importer.music_search',return_value=[hit,hit]):
            self.assertEqual(playlist_copy.auto_candidates(row),([hit],[hit]))
            self.assertEqual(self.post('search',query='One North',studio_only=True).json['results'],[hit])
        with patch('importer.search',return_value=[hit]), patch('importer.music_search') as extra:
            self.assertEqual(playlist_copy.auto_candidates(row),([hit],[hit]))
            extra.assert_not_called()

    def test_short_song_link_is_a_preview_only(self):
        url = 'https://spotify.link/example'
        with patch('playlist_copy.urllib.request.build_opener') as build:
            build.return_value.open.side_effect = urllib.error.HTTPError(url,302,'',{'Location':TRACK+'?si=123'},io.BytesIO())
            self.assertEqual(self.post('playlist-copies/preview',url=url).json,dict(track=TRACK))
            self.assertFalse(self.client.get('/api/jobs').json['jobs'])
