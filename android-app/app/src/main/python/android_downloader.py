"""Use yt-dlp as a library; Android cannot launch a Python/Node/FFmpeg shell."""
import time
import logging
from pathlib import Path
import recordings
from importer import ImportFailure, check_recording, normalize_link


def options(timeout=120):
    deadline = time.monotonic() + timeout
    def progress(_):
        if time.monotonic() > deadline:
            raise ImportFailure('The source timed out. Retry with a stable connection.')
    return dict(quiet=True, no_warnings=True, socket_timeout=20, retries=2,
                noplaylist=True, cachedir=False, progress_hooks=[progress])


def search(query, *, versions=(), mode="automatic"):
    from yt_dlp import YoutubeDL
    query = str(query).strip()[:160]
    if not query:
        raise ImportFailure('Enter a song and artist to search.')
    try:
        limit, source = recordings.search_source(query, mode)
        with YoutubeDL(dict(options(), extract_flat=True, playlistend=limit)) as ydl:
            data = ydl.extract_info(source, download=False)
        entries = (data or {}).get('entries') or []
        return recordings.search_results(entries, query, versions, mode)
    except Exception as exc:
        raise ImportFailure(_failure_message(exc, search=True)) from exc


def _failure_message(exc, search=False):
    """User-facing diagnosis without echoing source URLs or extractor internals."""
    detail = str(exc).casefold()
    if any(phrase in detail for phrase in ('private video', 'video unavailable', 'not available in your country',
                                            'not available in your region', 'age-restricted', 'age restricted')):
        return 'This video is private or unavailable in your region. Try a different official recording.'
    if 'sign in to confirm' in detail or 'not a bot' in detail or 'login required' in detail:
        return 'YouTube requested a sign-in or verification. Muso cannot complete that request. Try another recording.'
    if '403' in detail or 'forbidden' in detail:
        return 'YouTube refused this audio request (403). Retry later, or choose another recording.'
    if any(phrase in detail for phrase in ('n challenge', 'js challenge', 'signature extraction', 'player response')):
        return 'YouTube changed its player challenge. An updated Muso downloader may be needed.'
    if any(phrase in detail for phrase in ('requested format is not available', 'no video formats',
                                            'no formats found', 'no audio-only stream')):
        return 'This source did not offer a separate audio stream to Muso. Search for another official audio version.'
    if 'does not pass filter' in detail or 'is_live' in detail:
        return 'Live streams and recordings over one hour cannot be imported.'
    if any(phrase in detail for phrase in ('timed out', 'timeout', 'connection', 'network is unreachable')):
        return 'The source connection failed. Check your connection and retry.'
    if search:
        return 'Online search failed. Check your connection and try again.'
    return 'The source could not be imported on Android. Retry, or try another recording.'


def download(url, folder, *, versions=(), expected=None, video_url=None, verified_upload=False):
    from yt_dlp import YoutubeDL
    from yt_dlp.utils import match_filter_func
    provider, canonical = normalize_link(url)
    if provider == 'spotify':
        raise ImportFailure('Choose a YouTube recording first.')
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    limits = match_filter_func('!is_live & duration <= 3600')
    rejection = None

    def accept(info, *, incomplete=False):
        nonlocal rejection
        reason = limits(info, incomplete=incomplete)
        if reason or incomplete:
            return reason
        try:
            check_recording(info, provider, versions, video_url=video_url, verified_upload=verified_upload and expected is not None)
            recordings.check_expected(info, expected)
        except ImportFailure as exc:
            rejection = exc
            return str(exc)
        return None

    opts = dict(options(900), format='bestaudio[vcodec=none]',
                max_filesize=500 * 1024 * 1024,
                match_filter=accept,
                outtmpl=str(folder / 'source.%(ext)s'), fixup='never')
    try:
        with YoutubeDL(opts) as ydl:
            info = ydl.extract_info(canonical, download=True)
        if rejection:
            raise rejection
        if not info or info.get('vcodec') != 'none':
            raise ImportFailure('This source did not offer a separate audio stream to Muso. '
                                'Search for another official audio version.')
        # Check the final metadata too, before reducing a video title to its track tag.
        check_recording(info, provider, versions, video_url=video_url, verified_upload=verified_upload and expected is not None)
        ext = str(info.get('ext', ''))
        if ext not in {'mp3','m4a','opus','ogg','flac','wav','webm','aac'}:
            raise ImportFailure('This source returned an audio container that Android cannot play. '
                                'Try another recording.')
        path = folder / ('source.' + ext)
        if not path.is_file() or not path.stat().st_size:
            raise ImportFailure('The download finished without a usable audio file. Retry later.')
        title, artist = recordings.song_fields(info)
        return path, dict(title=title, artist=artist,
                          album=info.get('album') or '', genre=info.get('genre') or '',
                          duration=info.get('duration') or 0, source=provider,
                          source_url=canonical, codec=info.get('acodec') or ext,
                          bitrate=round(info.get('abr') or 0))
    except ImportFailure:
        raise
    except Exception as exc:
        if rejection:
            raise rejection from exc
        # Keep the raw extractor error out of saved job messages. It can contain
        # a signed CDN URL, account details, or device-specific paths.
        logging.getLogger(__name__).warning('Android source import failed: %s', type(exc).__name__)
        raise ImportFailure(_failure_message(exc)) from exc
