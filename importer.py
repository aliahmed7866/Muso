"""Provider adapters. No credentials, DRM bypass, or paid API keys."""
import json
import re
import subprocess
import sys
import urllib.parse
import urllib.request
from pathlib import Path

import recordings


class ImportFailure(ValueError):
    pass


class RecordingRejected(ImportFailure):
    def __init__(self, info):
        title, artist = recordings.song_fields(info)
        self.query = (title + ' ' + artist)[:160]
        super().__init__('Skipped this source. It may be a video, an alternate version or an unconfirmed upload. '
                         'Choose a release or official audio recording instead.')


def check_recording(info, provider, versions=(), *, video_url=None, verified_upload=False):
    if video_url:
        # Explicit one-video selection only. Never relax automatic imports.
        if (provider != 'youtube' or video_url != 'https://www.youtube.com/watch?v=' + str(info.get('id'))
                or info.get('is_live') or info.get('was_live')
                or info.get('live_status') in ('is_live', 'is_upcoming', 'post_live', 'was_live')
                or type(info.get('duration')) not in (int, float) or not 0 < info['duration'] <= 3600):
            raise ImportFailure('Choose a single available YouTube video up to one hour long. Live streams are excluded.')
        return 'Selected video'
    kind = recordings.classify(info, versions, provider=provider, verified_upload=verified_upload)
    if not kind:
        raise RecordingRejected(info)
    return kind


def normalize_link(text):
    uri = re.search(r'(?:^|\s)spotify:track:([a-zA-Z0-9]{22})(?=\s|$)', str(text))
    if uri:
        return 'spotify', 'https://open.spotify.com/track/' + uri[1]
    match = re.search(r"https?://[^\s<>]+", str(text))
    if not match:
        raise ImportFailure("Paste a YouTube, Spotify track, or SoundCloud link.")
    raw = match.group().rstrip('.,);!\"')
    try:
        url = urllib.parse.urlsplit(raw)
        port = url.port
    except ValueError as exc:
        raise ImportFailure('This link is not supported.') from exc
    host = (url.hostname or '').lower()
    if url.username or url.password or port not in (None, 80, 443):
        raise ImportFailure("This link is not supported.")
    path = url.path.strip('/')
    if host in ('youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be'):
        parts = path.split('/')
        video = parts[0] if host == 'youtu.be' else (parts[1] if parts[0] in ('shorts', 'embed', 'live') and len(parts) > 1 else urllib.parse.parse_qs(url.query).get('v', [''])[0])
        if not re.fullmatch(r'[\w-]{11}', video, re.ASCII):
            raise ImportFailure("Use a link to an individual YouTube video, not a playlist.")
        return 'youtube', 'https://www.youtube.com/watch?v=' + video
    if host in ('open.spotify.com', 'www.open.spotify.com'):
        parts = path.split('/')
        if parts[0].startswith('intl-'):
            parts = parts[1:]
        if parts[:1] == ['embed']:
            parts = parts[1:]
        if len(parts) != 2 or parts[0] != 'track' or not re.fullmatch(r'[A-Za-z0-9]{22}', parts[1]):
            raise ImportFailure("Use a Spotify track here. For a public playlist, choose Copy playlist in Add music.")
        return 'spotify', 'https://open.spotify.com/track/' + parts[1]
    if host in ('soundcloud.com', 'www.soundcloud.com') and len(path.split('/')) == 2 and not path.startswith(('discover/', 'search/')):
        return 'soundcloud', 'https://soundcloud.com/' + path
    raise ImportFailure("Use a full youtube.com, youtu.be, open.spotify.com/track, or soundcloud.com/artist/song link. Open shortened Spotify/SoundCloud links first.")


def ytdlp(args, timeout=120):
    command = [sys.executable, '-m', 'yt_dlp', '--ignore-config', '--no-plugin-dirs', '--no-warnings', '--no-colors', '--socket-timeout', '20', '--retries', '2', '--js-runtimes', 'node', *args]
    try:
        result = subprocess.run(command, capture_output=True, text=True, timeout=timeout, check=False)
    except subprocess.TimeoutExpired as exc:
        raise ImportFailure("The source timed out. Retry when your connection is stable.") from exc
    if result.returncode:
        detail = result.stderr.strip().splitlines()[-1] if result.stderr.strip() else 'Source unavailable.'
        raise ImportFailure((detail[:500] + ' Try updating the downloader using the README.'))
    return result.stdout


def search(query, *, versions=(), mode="automatic"):
    query = str(query).strip()[:160]
    if not query:
        raise ImportFailure("Enter a song and artist to search.")
    limit, source = recordings.search_source(query, mode)
    raw = ytdlp(['--flat-playlist', '--dump-single-json', '--playlist-end', str(limit), '--', source])
    try:
        data = json.loads(raw)
        if not isinstance(data, dict) or not isinstance(data.get('entries', []), list):
            raise ValueError('Unexpected search result')
    except ValueError as exc:
        raise ImportFailure('YouTube returned an unreadable search result. Retry or update the downloader using the README.') from exc
    entries = data.get('entries', [])
    return recordings.search_results(entries, query, versions, mode)


def _song_details(renderer):
    """Keep artist and duration from a YouTube Music Songs row before flattening."""
    columns = [col['musicResponsiveListItemFlexColumnRenderer']['text']['runs']
               for col in renderer['flexColumns']]
    watch = columns[0][0]['navigationEndpoint']['watchEndpoint']
    config = watch['watchEndpointMusicSupportedConfigs']['watchEndpointMusicConfig']
    if config.get('musicVideoType') != 'MUSIC_VIDEO_TYPE_ATV':
        return None
    fields = ''.join(run['text'] for run in columns[1]).split(' • ')
    if len(fields) < 2 or not fields[0].strip() or not re.fullmatch(r'\d{1,2}:[0-5]\d', fields[-1]):
        return None
    minutes, seconds = map(int, fields[-1].split(':'))
    # Keep a duo's own name intact while aligning separate artist credits
    # with the comma-separated artist tag used by full YouTube metadata.
    artists = []
    for run in columns[1]:
        if '•' in run['text']:
            break
        if run['text'].strip() not in ('', ',', '&'):
            artists.append(run['text'].strip())
    return watch['videoId'], ', '.join(artists)[:250], minutes * 60 + seconds


def music_search(query, *, versions=()):
    """Only list art tracks for checking. Full metadata must still pass download preflight."""
    from yt_dlp import YoutubeDL
    from yt_dlp.extractor.youtube import YoutubeMusicSearchURLIE

    class Songs(YoutubeMusicSearchURLIE):
        # The pinned extractor normally discards these columns. Keep this
        # override local to this single request, never patch the global class.
        def _music_reponsive_list_entry(self, renderer):
            item = super()._music_reponsive_list_entry(renderer)
            try:
                details = _song_details(renderer)
                if details and details[0] == item['id']:
                    item.update(artist=details[1], duration=details[2])
            except (IndexError, KeyError, TypeError, AttributeError, ValueError):
                pass
            return item

    url = 'https://music.youtube.com/search?' + urllib.parse.urlencode({
        'q': query[:160], 'sp': Songs._SECTIONS['songs']})
    opts = dict(extract_flat=True, playlistend=12, quiet=True, no_warnings=True, cachedir=False,
                socket_timeout=10, retries=1, extractor_retries=1)
    with YoutubeDL(opts, auto_init=False) as client:
        client.add_info_extractor(Songs(client))
        data = client.extract_info(url, download=False)
    rows = []
    for hit in recordings.youtube_results(data.get('entries') or []):
        if (hit['youtube_type'] == 'Video' and hit['artist'] and 0 < hit['duration'] <= 3600
                and not recordings.excluded(hit['title'],versions)):
            hit.update(kind='YouTube Music · Check audio', importable=True, needs_check=True)
            rows.append(hit)
    return rows


def studio_search(query, matches=None, *, versions=()):
    """When normal studio results miss the song, try the Songs catalogue once."""
    def words(text):
        return set(re.findall(r'\w+', text.casefold())) - {'official', 'audio', 'lyrics', 'lyrical', 'video', 'topic'}

    wanted = words(query)

    def score(item):
        return len(wanted & words(item['title'] + ' ' + item['artist']))

    failure = None
    options = {'versions':versions} if versions else {}
    try:
        rows = search(query, mode='studio', **options)
    except ImportFailure as exc:
        failure, rows = exc, []
    if any(matches(item) if matches else score(item) == len(wanted) for item in rows):
        return sorted(rows, key=score, reverse=True)
    try:
        extra = music_search(query, **options)
    except Exception as exc:
        # A secondary catalogue outage must never hide usable YouTube results.
        if rows:
            return rows
        raise failure or ImportFailure('YouTube Music search failed. Try again or choose a video.') from exc
    if not extra and failure:
        raise failure
    seen = {item['url']:idx for idx,item in enumerate(rows)}
    for item in extra:
        if item['url'] in seen:
            # Prefer the catalogue artist credit over the channel's display name.
            if matches and matches(item):
                rows[seen[item['url']]] = item
            continue
        hits = score(item)
        if hits >= max(1,(len(wanted)+1)//2) or (matches and matches(item)):
            seen[item['url']] = len(rows)
            rows.append(item)
    return sorted(rows, key=score, reverse=True)


def spotify_title(url):
    endpoint = 'https://open.spotify.com/oembed?' + urllib.parse.urlencode({'url': url})
    request = urllib.request.Request(endpoint, headers={'User-Agent': 'Muso/1.0'})
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            data = json.loads(response.read(1_000_000))
        return data['title'][:200]
    except Exception as exc:
        raise ImportFailure("Spotify could not identify this song. Search by song and artist in Discover instead.") from exc


def download(url, folder, *, versions=(), expected=None, video_url=None, verified_upload=False):
    provider, canonical = normalize_link(url)
    if provider == 'spotify':
        raise ImportFailure("Choose a YouTube match first.")
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    if provider == 'youtube':
        raw = ytdlp(['--no-playlist', '--skip-download', '--dump-single-json', '--', canonical])
        try:
            info = json.loads(raw)
            if not isinstance(info, dict):
                raise ValueError
        except ValueError as exc:
            raise ImportFailure('Could not check this recording. Try a different release.') from exc
        check_recording(info, provider, versions, video_url=video_url, verified_upload=verified_upload and expected is not None)
        recordings.check_expected(info, expected)
    raw = ytdlp([
        '--no-playlist', '--max-filesize', '500M', '--match-filter', '!is_live & duration <= 3600',
        '-f', 'bestaudio/best', '--no-progress', '--no-simulate',
        '--print', 'after_move:%()j', '-o', str(folder / 'source.%(ext)s'), '--', canonical
    ], timeout=900)
    records = [json.loads(line) for line in raw.splitlines() if line.startswith('{')]
    if not records:
        raise ImportFailure("No downloadable audio. Live streams and items over one hour are excluded.")
    info = records[-1]
    check_recording(info, provider, versions, video_url=video_url, verified_upload=verified_upload and expected is not None)
    files = [p for p in folder.glob('source.*') if p.suffix.lower() == '.' + str(info.get('ext', '')).lower()]
    if len(files) != 1 or not files[0].stat().st_size:
        raise ImportFailure("The source did not produce a playable audio file.")
    path = preserve_audio(files[0], info)
    title, artist = recordings.song_fields(info)
    return path, dict(title=title, artist=artist,
                      album=info.get('album') or '', genre=info.get('genre') or '',
                      duration=info.get('duration') or 0, source=provider, source_url=canonical,
                      codec=str(info.get('acodec') or '').split('.')[0],
                      bitrate=round(info.get('abr') or 0))


def preserve_audio(path, info):
    """Keep audio-only streams as delivered. Strip any video without encoding."""
    supported = {'.mp3', '.m4a', '.opus', '.ogg', '.flac', '.wav', '.webm', '.aac'}
    if info.get('vcodec') == 'none' and path.suffix.lower() in supported:
        return path
    codec = str(info.get('acodec') or '').split('.')[0]
    container = {'mp4a': 'm4a', 'aac': 'm4a', 'opus': 'opus', 'vorbis': 'ogg',
                 'mp3': 'mp3', 'flac': 'flac'}.get(codec)
    if not container:
        raise ImportFailure('This audio format could not be saved in a playable container without re-encoding.')
    output = path.with_name('audio.' + container)
    try:
        subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-i', str(path),
                        '-map', '0:a:0', '-c:a', 'copy', str(output)],
                       capture_output=True, check=True, timeout=120)
    except (subprocess.SubprocessError, OSError) as exc:
        raise ImportFailure('Could not copy the original audio stream. Check that FFmpeg is working.') from exc
    if not output.is_file() or not output.stat().st_size:
        raise ImportFailure('The audio stream was empty.')
    return output
