"""Android importer keeps useful errors and playable audio without live source calls."""
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'android-app/app/src/main/python'))
import android_downloader
from importer import ImportFailure

URL = 'https://www.youtube.com/watch?v=MFXs2M35yLo'


class DownloaderTests(unittest.TestCase):
    def test_reasons_are_distinct_and_do_not_echo_source_details(self):
        cases = [
            ('ERROR: [youtube] No video formats found! url=https://private.example/secret', 'separate audio stream'),
            ('ERROR: HTTP Error 403: Forbidden', 'refused this audio request'),
            ('ERROR: n challenge solving failed', 'player challenge'),
            ('ERROR: Sign in to confirm you are not a bot', 'sign-in or verification'),
            ('ERROR: This video is not available in your country', 'unavailable in your region'),
            ('Connection timed out', 'connection failed'),
            ('ERROR: unknown https://private.example/secret', 'could not be imported'),
        ]
        for raw, expected in cases:
            with self.subTest(raw=raw):
                message = android_downloader._failure_message(Exception(raw))
                self.assertIn(expected, message)
                self.assertNotIn('private.example', message)

    def test_download_saves_audio_metadata_and_never_uses_video_on_success(self):
        with tempfile.TemporaryDirectory() as root:
            folder = Path(root, 'import')
            class DL:
                def __init__(self, options):
                    self.options = options
                def __enter__(self): return self
                def __exit__(self, *_): pass
                def extract_info(self, url, download):
                    self_test.assertEqual(url, URL)
                    self_test.assertTrue(download)
                    self_test.assertEqual(self.options['format'], 'bestaudio[vcodec=none]')
                    (folder / 'source.webm').write_bytes(b'webm audio')
                    return dict(vcodec='none', acodec='opus', ext='webm', title='Peggy',
                                artist='Ceechynaa', uploader='Ceechynaa - Topic', duration=170, abr=121)
            self_test = self
            with patch('yt_dlp.YoutubeDL', DL):
                path, metadata = android_downloader.download(URL, folder)
            self.assertEqual(path.read_bytes(), b'webm audio')
            self.assertEqual(metadata['source_url'], URL)
            self.assertEqual(metadata['artist'], 'Ceechynaa')
            self.assertEqual(metadata['codec'], 'opus')

    def test_source_failure_keeps_a_specific_action_without_leaking_url(self):
        class FailedDL:
            def __init__(self, _): pass
            def __enter__(self): return self
            def __exit__(self, *_): pass
            def extract_info(self, *_args, **_kwargs):
                raise RuntimeError('ERROR: n challenge solving failed url=https://secret.example/a')
        with tempfile.TemporaryDirectory() as root, patch('yt_dlp.YoutubeDL', FailedDL):
            with self.assertRaises(ImportFailure) as caught:
                android_downloader.download(URL, root)
        self.assertIn('player challenge', str(caught.exception))
        self.assertNotIn('secret.example', str(caught.exception))

    def test_validation_failure_survives_error_handler(self):
        class VideoDL:
            def __init__(self, _): pass
            def __enter__(self): return self
            def __exit__(self, *_): pass
            def extract_info(self, *_args, **_kwargs):
                return dict(vcodec='avc1', acodec='mp4a.40.2', ext='mp4')
        with tempfile.TemporaryDirectory() as root, patch('yt_dlp.YoutubeDL', VideoDL):
            with self.assertRaisesRegex(ImportFailure, 'separate audio stream'):
                android_downloader.download(URL, root)


if __name__ == '__main__':
    unittest.main()
