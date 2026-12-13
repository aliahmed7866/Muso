import io
import json
import tempfile
import unittest
import urllib.error
from pathlib import Path
from unittest.mock import patch

from app import create_app
import importer
import playlist_copy as copies

PID, TID = 'P' * 22, 'T' * 22
LINK = copies.ROOT + PID
URL = 'https://www.youtube.com/watch?v=12345678901'


def page(**changes):
    track = dict(title='Night', subtitle='Nova', duration=180410, uri='spotify:track:' + TID)
    entity = dict(type='playlist', id=PID, name='Night bus', trackList=[
        track, None, track, dict(uri='spotify:episode:' + TID), dict(track, title='Day', uri='spotify:track:' + PID)])
    entity.update(changes)
    payload = dict(props=dict(pageProps=dict(state=dict(data=dict(entity=entity)))))
    return '<script id="__NEXT_DATA__" type="application/json">' + json.dumps(payload) + '</script>'


def result(**changes):
    entry = dict(title='Night', artist='Nova - Topic', duration=180, url=URL, kind='Release audio')
    entry.update(changes)
    return entry


class PublicPlaylists(unittest.TestCase):
    def test_canonical_share_and_uri(self):
        for raw in (LINK, 'My playlist • ' + LINK + '?si=abc#track', 'spotify:playlist:' + PID,
                    LINK.replace('/playlist/', '/intl-fr/playlist/'), LINK.replace('/playlist/', '/embed/playlist/')):
            self.assertEqual(copies.public_url(raw), LINK)
        for raw in ('https://open.spotify.com.example.org/playlist/' + PID, 'http://localhost/foo',
                    LINK.replace('com/', 'com:81/'), LINK.replace('com/', 'com@example.org/'),
                    LINK.replace('playlist', 'track'), LINK + 'xx', LINK + '/extra', 'spotify:playlist:x'):
            with self.assertRaises(importer.ImportFailure):
                copies.public_url(raw)

    @patch('playlist_copy.urllib.request.build_opener')
    def test_only_follow_valid_spotify_redirects(self, build):
        redirect = 'https://spotify.link/example'
        opener = build.return_value
        for url in ('https://other.example/playlist/' + PID, 'https://spoti.fi/other'):
            opener.open.reset_mock()
            opener.open.side_effect = urllib.error.HTTPError(redirect, 302, '', {'Location':url}, io.BytesIO())
            with self.assertRaises(importer.ImportFailure):
                copies.read_public(redirect)
            self.assertEqual(opener.open.call_count, 1)
        opener.open.side_effect = [urllib.error.HTTPError(redirect, 302, '', {'Location': LINK + '?si=x'}, io.BytesIO()),
                                   io.BytesIO(page().encode())]
        self.assertEqual(copies.read_public(redirect)['source'], LINK)
        self.assertEqual(opener.open.call_args.args[0].full_url, 'https://open.spotify.com/embed/playlist/' + PID)

    def test_preview_has_only_public_song_fields(self):
        data = copies.parse_page(page(trackCount=230), PID)
        self.assertEqual((data['name'], data['limited'], data['skipped'], data['duplicates']), ('Night bus', True, 2, 1))
        self.assertEqual(data['items'], [copies.song('Night','Nova',180.41,TID), copies.song('Day','Nova',180.41,PID)])
        for html in (page(id=TID), page(type='album'), page(trackList=[]), '<script>bad</script>'):
            with self.assertRaises(importer.ImportFailure):
                copies.parse_page(html,PID)

    def test_visible_fallback_and_csv(self):
        html = '<title>Out &amp; About - Spotify</title><h3>Night</h3><h4><span data-testid="tag">E</span>Nova</h4>'
        data = copies.parse_page(html, PID)
        self.assertEqual(data['name'], 'Out & About')
        self.assertTrue(data['limited'])
        self.assertEqual(data['items'], [copies.song('Night','Nova')])
        self.assertEqual(copies.pasted('\ufeffTrack Name,Artist Name(s)\n"Rain, Sun",Moon;Sky')['items'],
                         [copies.song('Rain, Sun','Moon, Sky')])
        data = copies.pasted('Nova – Day\nnova - Day\nnot a song\nNova\tNight')
        self.assertEqual((len(data['items']),data['duplicates'],data['skipped']), (2,1,1))
        with self.assertRaises(importer.ImportFailure):
            copies.pasted('Artist - Song\n' * 1001)

    def test_match_identity_and_version(self):
        row = copies.song('Night (feat. Star)', 'Nóva, Star', 180)
        self.assertTrue(copies.fits(row, result(title='Nova - Night (Official Audio)'), strict=True))
        for change in [dict(title='Night (Remix)'),dict(title='Night (Live)'),dict(artist='Other'),
                       dict(duration=201),dict(duration=0)]:
            self.assertFalse(copies.fits(row, result(**change), strict=True))


class CopyWorkflow(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.start()

    def start(self):
        self.app = create_app(self.root/'library')
        self.client = self.app.test_client()
        self.store = self.app.extensions['store']

    def post(self, suffix='', **data):
        return self.client.post('/api/playlist-copies' + suffix, json=data, headers={'X-Muso-Token':self.store.token})

    def copy(self, text='Nova - Night'):
        response = self.post('/preview', text=text)
        self.assertEqual(response.status_code, 200)
        response = self.post(name='Mix', preview=response.json['preview'])
        self.assertEqual(response.status_code, 201)
        self.pid = response.json['id']

    def rows(self):
        return self.client.get('/api/playlist-copies/' + self.pid).json['items']

    def change(self, action, **kw):
        return self.post('/'+self.pid, action=action, **kw)

    def add(self, title, artist='Nova', **extra):
        path = self.root/'seed.mp3'
        path.write_bytes((artist+title).encode())
        return self.store.add_track(path,dict(title=title,artist=artist,duration=180,**extra))

    def playlist(self):
        return self.client.get('/api/library').json['playlists'][0]

    def test_preview_confirm_once_then_reopen(self):
        self.add('Night','Another')
        saved = self.add('Day')
        with patch.object(copies, 'read_public', side_effect=lambda _: copies.parse_page(page(), PID)):
            data = self.post('/preview',url=LINK).json
            self.assertEqual([r['track_id'] for r in data['items']], [None,saved])
            self.assertFalse(self.client.get('/api/library').json['playlists'])
            self.assertEqual(self.post(name='Mix', preview='madeup').status_code,409)
            self.pid = self.post(name='Mix', preview=data['preview']).json['id']
            self.assertTrue(self.post(name='Overwrite', preview=data['preview']).json['existing'])
            self.start()
            again = self.post('/preview',url=LINK).json
            self.assertEqual(again['existing'], self.pid)
            self.assertEqual(self.post(name='New', preview=again['preview']).json['id'],self.pid)
            self.assertEqual(self.playlist()['name'],'Mix')
            self.assertEqual(self.playlist()['tracks'],[saved])
            self.assertEqual(self.playlist()['copy_info'],dict(total=2,missing=1))
            self.assertFalse(self.store.process_one())

    def test_restore_order_rescan_and_manual_choice(self):
        end = self.add('End')
        self.copy('Nova - First\nNova - Second\nNova - Third\nNova - End')
        third, first, second = self.add('Third alt'), self.add('First'), self.add('Second',source_url=URL)
        self.assertEqual(self.change('link',slot=2,track_id=third).status_code,200)
        self.assertEqual(self.change('link',slot=1,track_id=third).status_code,409)
        self.assertEqual(self.change('pick',slot=1,url=URL).json['track_id'],second)
        self.assertEqual(self.change('rescan').json,dict(added=1))
        self.assertEqual(self.playlist()['tracks'],[first, second, third, end])
        self.assertEqual(self.change('batch').json,dict(queued=0))
        self.assertFalse(self.store.process_one())

    def test_batches_can_be_stopped_and_deleted(self):
        self.copy('\n'.join('Artist - Song '+str(i) for i in range(21)))
        self.assertEqual(self.change('batch').json,dict(queued=10))
        self.assertEqual(self.change('batch').status_code,409)
        self.assertEqual(self.change('stop').json,dict(stopped=10))
        self.assertFalse(self.store.process_one())
        self.change('batch')
        self.assertEqual(self.client.delete('/api/playlists/'+self.pid,
                         headers={'X-Muso-Token':self.store.token}).status_code,200)
        self.assertFalse(self.store.process_one())
        self.assertEqual(self.client.get('/api/playlist-copies/'+self.pid).status_code,404)

    @patch('importer.download')
    @patch('importer.search')
    def test_ambiguous_waits_for_user_and_rescan(self, search, download):
        self.copy()
        self.change('batch')
        search.return_value = [result(), result(url=URL[:-1]+'2')]
        self.store.process_one()
        self.assertEqual(self.rows()[0]['status'],'needs_match')
        download.assert_not_called()
        self.assertEqual(self.change('pick',slot=0,url=LINK).status_code,400)
        self.assertEqual(self.rows()[0]['status'],'needs_match')
        tid = self.add('Night')
        self.assertEqual(self.change('rescan').json,dict(added=1))
        self.assertEqual(self.playlist()['tracks'], [tid])
        self.assertIsNone(self.rows()[0]['job_id'])

    @patch('importer.download')
    @patch('importer.search')
    def test_mismatched_download_requires_review_then_correct_choice(self, search, download):
        self.copy()
        self.change('batch')
        search.return_value = [result()]
        def save(url,folder,**kwargs):
            folder.mkdir(parents=True)
            path = folder/'audio.mp3'
            path.write_bytes(b'fake audio')
            return path, dict(title='Night (Live)' if url == URL else 'Night',artist='Nova',
                              duration=180,source='youtube',source_url=url)
        download.side_effect = save
        self.store.process_one()
        self.assertEqual(self.rows()[0]['status'],'needs_match')
        self.assertFalse(self.client.get('/api/library').json['tracks'])
        self.assertEqual(self.change('pick',slot=0,url=URL[:-1]+'2').status_code,202)
        self.assertTrue(self.store.process_one())
        self.assertTrue(self.rows()[0]['track_id'])
        self.assertEqual(self.playlist()['tracks'], [self.rows()[0]['track_id']])

    @patch('importer.download')
    @patch('importer.search')
    def test_clear_automatic_match(self, search, download):
        self.copy()
        self.change('batch')
        search.return_value = [result(artist='Another'),result()]
        def save(url,folder,**kwargs):
            folder.mkdir(parents=True)
            path = folder/'audio.mp3'
            path.write_bytes(b'example')
            return path, dict(title='Night',artist='Nova',duration=180,source='youtube',source_url=url)
        download.side_effect = save
        self.assertTrue(self.store.process_one())
        self.assertEqual(download.call_args.args[0],URL)
        self.assertEqual(self.playlist()['copy_info'],dict(total=1,missing=0))
        self.assertTrue(self.rows()[0]['track_id'])
        self.assertFalse(self.store.process_one())


class SpotifyAutomaticImport(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.app = create_app(Path(self.tmp.name) / 'library')
        self.store = self.app.extensions['store']
        self.client = self.app.test_client()
        self.headers = {'X-Muso-Token': self.store.token}
        self.track_url = 'https://open.spotify.com/track/' + TID
        self.expected = copies.song('Night', 'Nova', 180, TID)

    def post(self, path, **data):
        return self.client.post('/api/' + path, json=data, headers=self.headers)

    def jobs(self):
        return self.client.get('/api/jobs').json['jobs']

    def test_track_metadata_is_taken_from_the_public_embed(self):
        info = dict(type='track', id=TID, uri='spotify:track:' + TID, artists=[dict(name='Nova')],
                    duration=180000, title='Night')
        html = '<script id="__NEXT_DATA__" type="application/json">' + json.dumps(
            dict(props=dict(pageProps=dict(state=dict(data=dict(entity=info)))))
        ) + '</script>'
        with patch.object(copies.urllib.request, 'build_opener') as opener:
            opener.return_value.open.return_value.__enter__.return_value.read.return_value = html.encode()
            self.assertEqual(copies.read_track(self.track_url), self.expected)
            request = opener.return_value.open.call_args.args[0]
            self.assertEqual(request.full_url, 'https://open.spotify.com/embed/track/' + TID)
        self.assertEqual(importer.normalize_link('spotify:track:' + TID), ('spotify', self.track_url))

    def test_tries_the_next_matching_source_then_reuses_the_recording(self):
        other_url = URL[:-1] + '2'
        candidates = [result(kind='Release audio'), result(url=other_url, kind='Audio to verify'),
                      result(url=URL[:-1] + '3', title='Night (Live)')]
        sources = []

        def download(url, folder, *, expected):
            sources.append(url)
            if url == URL:
                expected(dict(title='Night', artist='Nova', duration=240))
            metadata = dict(title='Night (Remastered)', artist='Nova', duration=183, source='youtube', source_url=url)
            expected(metadata)
            folder.mkdir()
            path = folder / 'song.mp3'
            path.write_bytes(b'confirmed audio fixture')
            return path, metadata

        with patch.object(copies, 'read_track', return_value=self.expected), \
                patch.object(importer, 'search', return_value=candidates), \
                patch.object(importer, 'download', side_effect=download):
            self.assertEqual(self.post('import', url=self.track_url).status_code, 202)
            self.assertTrue(self.store.process_one())
        self.assertEqual(sources, [URL, other_url])
        job = self.jobs()[0]
        self.assertEqual(job['status'], 'done')
        self.assertEqual(self.post('import', url=self.track_url).json['track_id'], job['track_id'])
        self.assertEqual(self.post('import', url=other_url).json['track_id'], job['track_id'])

    def test_same_length_upload_is_reused_and_other_versions_remain(self):
        def save(title, seconds):
            path = Path(self.tmp.name) / 'sample.mp3'
            path.write_bytes(title.encode())
            return self.store.add_track(path, dict(title=title, artist='Nova', duration=seconds))

        first = save('Night | Nova', 180)
        self.assertEqual(first, save('Night', 180))
        self.assertNotEqual(first, save('Night (Live)', 180))
        self.assertNotEqual(first, save('Nova - Night', 272))
        with patch.object(copies, 'read_track', return_value=self.expected), \
                patch.object(importer, 'search') as search:
            self.post('import', url=self.track_url)
            self.store.process_one()
            search.assert_not_called()
        self.assertEqual(self.jobs()[0]['track_id'], first)
        self.assertEqual(len(self.client.get('/api/library').json['tracks']), 3)


    def test_spotify_review_preserved_and_wrong_manual_audio_rejected(self):
        with patch.object(copies,'read_track',return_value=self.expected) as read, \
                patch.object(importer,'search',return_value=[result(title='Day')]), \
                patch.object(importer,'music_search',return_value=[]):
            job = self.post('import',url=self.track_url).json['id']
            self.store.process_one()
            self.assertEqual(self.jobs()[0]['candidates'],[])
            self.assertEqual(self.jobs()[0]['target'],self.expected)
            self.assertEqual(self.post('jobs/'+job+'/retry').status_code,200)
            self.store.process_one()
            read.assert_called_once()
        self.app=create_app(Path(self.tmp.name)/'library')
        self.store=self.app.extensions['store']
        self.client=self.app.test_client()
        self.assertEqual(self.jobs()[0]['target'],self.expected)
        self.assertEqual(self.post('jobs/'+job+'/match',url=URL).status_code,200)
        with patch.object(importer,'download',return_value=(None,result(title='Different'))):
            self.store.process_one()
        self.assertEqual(self.jobs()[0]['status'],'failed')
        self.assertEqual(self.jobs()[0]['target'],self.expected)
        self.assertFalse(self.client.get('/api/library').json['tracks'])

    def test_review_search_filters_and_falls_back_without_replacing_target(self):
        video = result(title='Nova - Night (Official Music Video)',artist='NovaVEVO',
                       duration=199,importable=False,youtube_type='Video',url=URL[:-1]+'2')
        wrong = [result(title='Day'),result(artist='Other'),result(duration=190),
                 result(title='Night (Remix)'),dict(video,title='Nova - Nightfall (Music Video)')]
        with patch.object(importer,'search',return_value=wrong+[video]), \
                patch.object(importer,'music_search',return_value=[result(),result(),*wrong]):
            hits = self.post('search',query='Nova',match_track=self.expected).json['results']
            self.assertEqual(hits,[result(matched_song=True),dict(video,matched_song=True)])
        with patch.object(importer,'search',return_value=[result()]+wrong), \
                patch.object(importer,'music_search',return_value=[]):
            hits=self.post('search',query='Day',match_track=self.expected,studio_only=True,
                           selected_video=dict(title='Nova - Day',artist='Nova')).json['results']
            self.assertEqual(hits,[])
        self.assertFalse(self.jobs())

    def test_preview_opt_in_only_queues_missing_songs_once(self):
        song=Path(self.tmp.name)/'old.mp3'
        song.write_bytes(b'seed')
        tid=self.store.add_track(song,dict(title='Night',artist='Nova',duration=180))
        data=self.post('playlist-copies/preview',text='Nova - Night\nNova - Day\nNova - Day').json
        for _ in range(2):
            pid=self.post('playlist-copies',preview=data['preview'],name='Mix',find_missing=True).json['id']
        rows=self.client.get('/api/playlist-copies/'+pid).json['items']
        self.assertEqual([x['track_id'] for x in rows],[tid,None])
        self.assertEqual(len(self.jobs()),1)
        self.assertEqual(rows[1]['status'],'queued')
        self.assertEqual(self.post('playlist-copies/'+pid,action='stop').json['stopped'],1)
        self.assertEqual(self.jobs(),[])

    def test_playlist_manual_choice_revalidates_final_metadata(self):
        preview=self.post('playlist-copies/preview',text='Nova - Night').json['preview']
        pid=self.post('playlist-copies',preview=preview,name='List').json['id']
        self.post('playlist-copies/'+pid,action='pick',slot=0,url=URL)
        with patch.object(importer,'download',return_value=(None,result(artist='Wrong'))):
            self.store.process_one()
        row=self.client.get('/api/playlist-copies/'+pid).json['items'][0]
        self.assertIsNone(row['track_id'])
        self.assertEqual(row['status'],'failed')
        self.assertEqual(self.jobs()[0]['target']['title'],'Night')

    def test_csv_duration_and_track_reference_are_preserved(self):
        entry='spotify:track:'+TID+',Night,Nova; Star,180040'
        data=copies.pasted('Track URI,Track Name,Artist Name(s),Duration (ms)\n'+entry+'\n'+entry)
        self.assertEqual(data['items'],[copies.song('Night','Nova, Star',180.04,TID)])
        self.assertEqual(data['duplicates'],1)

    def test_credit_lists_and_explicit_tribute_titles(self):
        duet=copies.song('Day (with Cloud & Sun)','Nova, Cloud, Sun',180,TID)
        self.assertTrue(copies.fits(duet,result(title='Day (feat. Cloud & Sun)'),True))
        self.assertFalse(copies.fits(duet,result(title='Day (feat. Cloud & Moon)'),True))
        tribute=copies.song('Day (A Tribute to Moon)','Nova',180,TID)
        self.assertTrue(copies.fits(tribute,result(title=tribute['title']),True))
        self.assertFalse(copies.fits(tribute,result(title='Day'),True))
        self.assertFalse(copies.fits(tribute,result(title=tribute['title'],artist='Other'),True))

    def test_manual_video_shortlist_is_bounded_with_verified_artist_first(self):
        hits=[result(title='Nova - Night (Official Video)',artist='Nova',youtube_type='Video',
                     importable=False,url=URL[:-1]+str(i),channel_is_verified=i==4) for i in range(5)]
        self.assertEqual(copies.review_choices(self.expected,hits),[hits[4],hits[0],hits[1]])
        narration=copies.song('Day (with Narration)','Nova, Guest',180,TID)
        self.assertTrue(copies.fits(narration,result(title='Day - With Narration',artist='Nova, Guest'),True))
        self.assertFalse(copies.fits(narration,result(title='Day',artist='Nova, Guest'),True))

    def test_quoted_title_and_solo_guest_conflict(self):
        self.assertTrue(copies.fits(self.expected,result(title='Nova "Night" (Official Audio)'),True))
        self.assertFalse(copies.fits(self.expected,result(title='Other "Night" (Official Audio)'),True))
        duet=copies.song('Night (with Star)','Nova, Star',180,TID)
        self.assertFalse(copies.fits(duet,result(),True))
        self.assertTrue(copies.fits(duet,result(artist='Nova, Star'),True))

    def test_variant_credit_and_language_checks(self):
        target=copies.song('Night (feat. Star)','Nova, Star',180,TID)
        self.assertTrue(copies.fits(target,result(title='Nova - Night ft. Star (Official Audio)'),strict=True))
        self.assertFalse(copies.fits(target,result(title='Night (feat. Moon)',artist='Nova, Star'),strict=True))
        self.assertFalse(copies.fits(self.expected,result(artist='Nova, Guest'),strict=True))
        self.assertFalse(copies.fits(copies.song('दिल','Nova',180),result(title='दाल'),strict=True))
        self.assertTrue(copies.fits(copies.song('Café','Nova',180),result(title='Cafe'),strict=True))


class MatchingRegression(unittest.TestCase):
    def test_named_versions_and_credit_variants(self):
        for title, artist, match, credit in [
            ('Night (with Star)','Nova, Star','Night (feat. Star)','Nova'),
            ('Night','Nova, Star','Night (From "Movie")','Nova, Star'),
            ('Night - Live','Nova','Night (Live)','Nova'),
            ('Night - North Remix','Nova','Night (North Remix)','Nova'),
            ('Night','Nova, Star','Night','Other, Nova, Star'),
            ('Night','Nova, Star','Night','Other， Nova， Star'),
        ]:
            with self.subTest(title=title):
                self.assertTrue(copies.fits(copies.song(title,artist,180),
                                result(title=match,artist=credit),strict=True))
        solo = copies.song('Day','Singer',170)
        guest = copies.song('Day (feat. Guest)','Singer, Guest',170)
        other = result(title='Day (feat. Guest)',artist='Singer',duration=170)
        self.assertFalse(copies.fits(solo, other, strict=True))
        self.assertTrue(copies.fits(guest,other,strict=True))
        self.assertFalse(copies.fits(guest,dict(other,title='Day'),strict=True))
        for title in ['Daylight','The Day','Day (Cover)','Day (Remix)','Day (Live)','Day (Lyrics)']:
            self.assertFalse(copies.fits(solo,dict(other,title=title),strict=True))

    def test_catalogue_credits_can_correct_same_url_without_duplication(self):
        row = copies.song('Night','Nova, Star',180,TID)
        with patch.object(importer,'search',return_value=[result(artist='Label')]), \
                patch.object(importer,'music_search',return_value=[result(artist='Nova, Star')]):
            choices,hits = copies.auto_candidates(row)
        self.assertEqual(choices,hits)
        self.assertEqual([x['url'] for x in hits],[URL])

    def test_saved_list_extends_existing_prefix_then_queues_all(self):
        with tempfile.TemporaryDirectory() as root:
            app=create_app(root)
            store=app.extensions['store']
            client=app.test_client()
            def post(path,**data):
                return client.post('/api/playlist-copies'+path,json=data,headers={'X-Muso-Token':store.token}).json
            rows=[copies.song('Song '+str(i),'Nova',180,str(i).zfill(22)) for i in range(14)]
            store.saved_lists[LINK]=copies.snapshot('List',LINK,rows)
            with patch.object(copies,'read_public',return_value=copies.snapshot('List',LINK,rows[:10])):
                info=post('/preview',url=LINK)
                pid=post('',preview=info['preview'],name='Keep name')['id']
            data=post('/preview',saved=LINK)
            self.assertEqual(data['extra'],4)
            self.assertEqual(post('',name='New name',preview=data['preview'],extend=True)['id'],pid)
            self.assertEqual(post('/'+pid,action='save_all'),dict(queued=14))
            self.assertEqual(post('/'+pid,action='stop'),dict(stopped=14))
            self.assertEqual(client.get('/api/playlist-copies/'+pid).json['name'],'Keep name')
            self.assertEqual(post('/preview',saved=LINK)['extra'],0)
