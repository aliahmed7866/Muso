'use strict';
const $ = id => document.getElementById(id);
const native = window.MusoAndroid;
let audio = native ? native.audio : $('audio');
const audioDecks = native ? [] : [audio, $('audio-next')];
const sound = native ? native.createSound(MusoSound) : new MusoSound(audioDecks);
let fadeRequest = null, fadingOut = null, fadeTimer = null, playbackGeneration = 0, failedFade = '';
const dialog = $('dialog');
const token = document.querySelector('meta[name=muso-token]').content;
let tracks = [], playlists = [], smartLists = [], jobs = [], view = 'library', filter = '';
let daily = null, lastPlay = 0, refreshSequence = 0;
let updateDailyControls, closeTaste, deliverSharedMusic;
let queue = [], current = '', history = [], shuffle = false, repeat = 0, counted = false;
let sleepTimer, toastTimer, importing = false;
let sleepUntil = 0, sleepAfterSong = false;
let activeMix = '', selecting = false, selected = new Set(), queueUndo = null;
let sortOrder = 'default', resumeAt = null, lastSavedAt = 0;
let playedSeconds = 0, lastAudioTime = 0;
let browseBy = 'songs', browseGroup = '';
let libraryReady = false, discoveryPolling = false;
let disconnectedSince = 0;
let initializing;
const recapMonth = new Date();
recapMonth.setDate(1);
const playbackKey = 'muso.playback.v1';
const sleepKey = 'muso.sleep.v1';
const mixKey = 'muso.mix.v1';
const browsingKey = 'muso.browsing.v1';
let playlistSort = 'default', findsFilter = 'all', browsingTimer, dismissGuard = null;
let playlistPage = {key: '', limit: 60};
let libraryPage = {key: '', limit: 150};
let beforeSongSearch = null;
const queuePage = {limit: 150, query: ''};
const normaliseSearch = text => String(text).normalize('NFKD').replace(/\p{M}/gu, '').toLocaleLowerCase();
const trackOrder = new Intl.Collator(undefined, {numeric: true, sensitivity: 'base'});
let indexedTracks, trackIndex;
const trackById = id => {
  if (indexedTracks !== tracks) { indexedTracks = tracks; trackIndex = new Map(tracks.map(track => [track.id, track])); }
  return trackIndex.get(id);
};
const time = value => Number.isFinite(value) ? Math.floor(value / 60) + ':' + String(Math.floor(value % 60)).padStart(2, '0') : '0:00';
const totalTime = seconds => seconds >= 3600 ? `${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m`
  : seconds >= 60 ? `${Math.floor(seconds / 60)}m` : `${Math.floor(seconds)}s`;

const iconPaths = {
  external: 'M6 18 18 6M7 6h11v11',
  library: 'M4 4v16M9 4v16M14 5l5-1 3 15-5 1z',
  search: 'M21 21l-5-5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0',
  playlist: 'M4 5h12M4 10h12M4 15h7M17 13v7M13.5 16.5h7',
  queue: 'M3 5h18M3 11h12M3 17h8M16 14l5 3.5-5 3.5z',
  heart: 'M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8',
  recap: 'M4 19V9M10 19V4M16 19v-7M22 19V7',
  download: 'M12 3v12M7 10l5 5 5-5M4 16v5h16v-5',
  refresh: 'M20 7v5h-5M4 17v-5h5M6 6a8 8 0 0 1 13 2M18 18A8 8 0 0 1 5 16',
  install: 'M8 3H4v18h16v-4M15 3v10M11 9l4 4 4-4',
  plus: 'M12 5v14M5 12h14', close: 'M6 6l12 12M18 6 6 18',
  play: 'M8 4l13 8-13 8z', pause: 'M8 5v14M16 5v14',
  next: 'M5 5l10 7-10 7zM19 5v14', previous: 'M19 5 9 12l10 7zM5 5v14',
  shuffle: 'M3 6h3c6 0 6 12 12 12h3M18 15l3 3-3 3M3 18h3c2 0 3-2 4-4M14 8c1-2 2-2 4-2h3M18 3l3 3-3 3',
  repeat: 'M3 10V6h16M16 3l3 3-3 3M21 14v4H5M8 15l-3 3 3 3',
  tune: 'M3 7h4m4 0h10M3 17h10m4 0h4M9 4v6M15 14v6',
  compass: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M16.8 7.2l-3.1 6.5-6.5 3.1 3.1-6.5Z',
  queueEnd: 'M3 5h17M3 11h17M3 17h8M18 14v8M14 18h8',
  pencil: 'M13 6l5 5M4 15 16 3l5 5-12 12-6 1z',
  remove: 'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7',
  blocked: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M5 5l14 14',
  disc: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0M6 11a6 6 0 0 1 5-5',
  singer: 'M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21v-2a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v2',
  spark: 'M12 2l3 7 7 3-7 3-3 7-3-7-7-3 7-3z',
  clock: 'M12 8v5l3 2M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0',
  check: 'M4 12l5 5L20 6',
  arrow: 'M9 5l7 7-7 7',
  sort: 'M3 5h12M3 11h9M3 17h6M18 8v12m-3-3 3 3 3-3',
  select: 'M5 3h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 2-2M7 12l3 3 7-7',
  settings: 'M10 3h4l.6 2.2 1.8 1 2.3-.6 2 3.6-1.6 1.7v2.2l1.6 1.7-2 3.6-2.3-.6-1.8 1L14 21h-4l-.6-2.2-1.8-1-2.3.6-2-3.6 1.6-1.7v-2.2L3.3 9.2l2-3.6 2.3.6 1.8-1ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  more: 'M5 12h.01M12 12h.01M19 12h.01'
};
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', name === 'more' ? 'ui-icon more-icon' : 'ui-icon');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', iconPaths[name] || iconPaths.play);
  svg.append(path);
  return svg;
}
function iconButton(name, action, label, cls = 'icon') {
  const control = button('', action, cls, label);
  control.append(icon(name));
  return control;
}
for (const control of document.querySelectorAll('[data-icon]')) control.prepend(icon(control.dataset.icon));
for (const [id, name] of [['shuffle','shuffle'], ['prev','previous'], ['next','next']]) $(id).replaceChildren(icon(name));

function node(tag, text, className) {
  const item = document.createElement(tag);
  if (text !== undefined) item.textContent = text;
  if (className) item.className = className;
  return item;
}

function button(text, action, cls, label) {
  const item = node('button', text, cls);
  item.type = 'button';
  if (label) {
    item.title = label;
    item.setAttribute('aria-label', label);
  }
  item.onclick = () => Promise.resolve().then(action).catch(error => toast(error.message));
  return item;
}

async function api(path, method = 'GET', data) {
  if (native) return native.api(path, method, data);
  const headers = {'X-Muso-Token': token};
  if (data && !(data instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
    data = JSON.stringify(data);
  }
  // Retry reads only: replaying an import or playlist mutation could duplicate work.
  const attempts = method === 'GET' ? 3 : 1;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), data instanceof FormData ? 180000 : 15000);
    let response, result;
    try {
      response = await fetch('/api/' + path, {method, body: data, headers, signal: controller.signal});
      const text = await response.text();
      try { result = JSON.parse(text); } catch {
        throw new Error(response.status === 404 ? 'Muso needs an update or restart. Update it in Termux, restart Muso, then reload this page.'
          : 'Muso returned an unreadable response. Restart Muso in Termux and reload this page.');
      }
    } catch (error) {
      const connectionError = error.name === 'AbortError' || error.name === 'TypeError';
      if (!connectionError) throw error;
      if (attempt + 1 < attempts) {
        await new Promise(resolve => setTimeout(resolve, 750 * (attempt + 1)));
        continue;
      }
      disconnectedSince ||= Date.now();
      $('status').classList.remove('idle');
      $('status').textContent = Date.now() - disconnectedSince < 60000
        ? 'Reconnecting to Muso…' : 'Open Termux to reconnect · your queue is saved';
      throw new Error(error.name === 'AbortError'
        ? 'Muso is taking longer to respond. Reconnecting automatically…'
        : 'Reconnecting to Muso automatically. If this continues, open Termux; your queue is saved.');
    } finally { clearTimeout(timeout); }
    if (!response.ok) throw new Error(response.status === 404 && path === 'search/tasks'
      ? 'Restart Muso in Termux to load the updated search, then reload this page.'
      : result?.error || 'Muso could not complete that action.');
    return result;
  }
}

function toast(message) {
  if (!window.document || !dialog.isConnected) return; // A pending request can outlive the page.
  clearTimeout(toastTimer);
  $('toast').textContent = message;
  $('toast').hidden = false;
  // Native dialogs live above every document z-index. Show feedback inside the
  // open sheet as well, so a failed save is visible and announced there.
  if (dialog.open) {
    let notice = $('dialog-notice');
    if (!notice) {
      notice = node('p', '', 'dialog-notice');
      notice.id = 'dialog-notice';
      notice.setAttribute('role', 'status');
      $('dialog-body').before(notice);
    }
    notice.textContent = message;
    dialog.scrollTop = 0;
  }
  toastTimer = setTimeout(() => { $('toast').hidden = true; $('dialog-notice')?.remove(); }, 5500);
}

function modal(title, ...content) {
  const sameSheet = dialog.open && $('dialog-title').textContent === title;
  if (!sameSheet && dialog.open && dismissGuard && !dismissGuard()) return false;
  if (!sameSheet) dismissGuard = null;
  if (!sameSheet || title === 'Now Playing') $('player-back').hidden = true;
  const scroll = sameSheet ? dialog.scrollTop : 0;
  const focused = sameSheet && dialog.contains(document.activeElement) ? document.activeElement : null;
  const focusName = focused && (focused.getAttribute('aria-label') || focused.textContent);
  $('dialog-title').textContent = title;
  $('dialog-notice')?.remove();
  $('dialog-body').replaceChildren(...content);
  const print = dialog.querySelector('.track-credit .cover')?.style.getPropertyValue('--sleeve');
  if (print) dialog.style.setProperty('--panorama', print);
  else dialog.style.removeProperty('--panorama');
  if (!dialog.open) dialog.showModal();
  else {
    const controls = [...dialog.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled)')];
    const oppositeMove = focusName?.startsWith('Move ') ? focusName.replace(/ (up|down)$/, (_, direction) => direction === 'up' ? ' down' : ' up') : '';
    const replacement = focusName && (controls.find(control => (control.getAttribute('aria-label') || control.textContent) === focusName)
      || controls.find(control => control.getAttribute('aria-label') === oppositeMove));
    (replacement || $('dialog-body').querySelector('button:not(:disabled), input:not(:disabled)') || $('close')).focus({preventScroll: true});
  }
  // Keep long queues in place when editing; a different sheet starts at the top.
  dialog.scrollTop = scroll;
  return true;
}

function closeSheet() {
  if (!dismissGuard || dismissGuard()) dialog.close();
}

// Rebuild the player from the live session, even if the track changed
// while the queue, sound settings, timer or song menu was open.
function openPlayerTool(control, open) {
  open();
  const back = $('player-back');
  back.hidden = false;
  back.onclick = () => {
    nowPlaying();
    $(control)?.focus({preventScroll:true});
  };
}

function backFromSheet() {
  if (!$('player-back').hidden) $('player-back').click();
  else closeSheet();
}

function saveBrowsing() {
  if (!libraryReady) return;
  try {
    localStorage.setItem(browsingKey, JSON.stringify({view, filter, sortOrder, activeMix,
      browseBy, browseGroup, playlistSort, findsFilter, libraryPage, playlistPage, scroll: window.scrollY}));
  } catch { /* Browsing still works when storage is unavailable. */ }
}

function restoreBrowsing() {
  if (launch.has('imports') || launch.has('discover')) return 0;
  try {
    const saved = JSON.parse(localStorage.getItem(browsingKey));
    if (!saved || typeof saved !== 'object') return 0;
    const validView = ['library', 'liked', 'playlists', 'discover', 'finds', 'imports', 'recap'].includes(saved.view)
      || [...playlists, ...smartLists].some(playlist => playlist.id === saved.view);
    if (!validView) return 0;
    view = saved.view;
    filter = typeof saved.filter === 'string' ? saved.filter.slice(0, 300) : '';
    if (['default', 'newest', 'recent', 'plays', 'title', 'artist'].includes(saved.sortOrder)) sortOrder = saved.sortOrder;
    if (mixes.some(mix => mix[0] === saved.activeMix)) activeMix = saved.activeMix;
    if (['songs', 'artist', 'album', 'genre'].includes(saved.browseBy)) browseBy = saved.browseBy;
    browseGroup = typeof saved.browseGroup === 'string' ? saved.browseGroup.slice(0, 650) : '';
    if (['default', 'name', 'size'].includes(saved.playlistSort)) playlistSort = saved.playlistSort;
    if (['all', 'unheard', 'liked'].includes(saved.findsFilter)) findsFilter = saved.findsFilter;
    for (const [page, restored, size, maximum] of [[libraryPage, saved.libraryPage, 150, tracks.length], [playlistPage, saved.playlistPage, 60, playlists.length]]) {
      if (typeof restored?.key === 'string' && Number.isInteger(restored.limit)) {
        page.key = restored.key.slice(0, 2000);
        page.limit = Math.max(size, Math.min(restored.limit, maximum));
      }
    }
    return Number.isFinite(saved.scroll) ? Math.max(0, Math.min(saved.scroll, 10000000)) : 0;
  } catch { return 0; }
}

function form(label, placeholder, submit, action, value = '') {
  const wrapper = node('form', undefined, 'form-row');
  const input = node('input');
  input.setAttribute('aria-label', label);
  input.placeholder = placeholder;
  input.value = value;
  input.required = true;
  const send = node('button', submit, 'primary');
  wrapper.append(input, send);
  wrapper.onsubmit = async event => {
    event.preventDefault();
    send.disabled = true;
    try { await action(input.value.trim()); }
    catch (error) { toast(error.message); }
    finally { send.disabled = false; }
  };
  return wrapper;
}

$('refresh-library').addEventListener('click', async () => {
  const control = $('refresh-library');
  control.disabled = true;
  try {
    if (libraryReady) await refresh();
    else await initializeLibrary();
    await poll();
    toast('Library refreshed');
  } catch (error) {
    toast(error.message);
  } finally {
    control.disabled = false;
  }
});

async function refresh({prune = true} = {}) {
  const revision = ++refreshSequence;
  const result = await api('library');
  if (revision !== refreshSequence || !window.document) return;
  const oldUrl = trackById(current)?.source_url;
  ({tracks, playlists, smart: smartLists = [], last_play: lastPlay = 0, discovery: daily} = result);
  if (native && prune) await native.command('prune');
  if (revision !== refreshSequence) return;
  if (!native && oldUrl && trackById(current) && oldUrl !== trackById(current).source_url) {
    const playing = !audio.paused;
    cancelTransition();
    audio.src = '/api/tracks/' + current + '/audio';
    resumeAt = null;
    lastAudioTime = playedSeconds = 0;
    counted = false;
    if (playing) resumePlayback().catch(() => toast('Tap play to start the new recording.'));
  }
  if (!native && current && !trackById(current)) {
    cancelTransition();
    current = '';
    resumeAt = null;
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
  }
  const previousQueueSize = queue.length + history.length;
  queue = queue.filter(trackById);
  history = history.filter(trackById);
  if (native && prune && previousQueueSize !== queue.length + history.length) savePlayback();
  selected = new Set([...selected].filter(trackById));
  if (view === 'discover' && updateDailyControls) updateDailyControls();
  else render();
  player();
}

function initializeLibrary() {
  if (libraryReady) return Promise.resolve();
  if (!initializing) {
    $('status').classList.remove('idle');
    $('status').textContent = 'Connecting to Muso…';
    initializing = refresh().then(async () => {
      if (native) await native.command('state');
      else { restorePlayback(); restoreSleep(); resumeAfterReload(); }
      $('status').textContent = '● On this device';
      $('status').classList.add('idle');
      const top = restoreBrowsing();
      render();
      window.scrollTo({top, behavior: 'instant'});
      libraryReady = true;
      saveBrowsing();
      if (native?.shared) deliverSharedMusic?.();
      if (daily?.starter && daily.manual.status === 'idle' && view === 'library' && !dialog.open) {
        try { await openTaste(true); } catch (error) { toast(error.message); }
      }
    }).catch(error => {
      $('status').classList.remove('idle');
      $('status').textContent = 'Waiting for Muso · reconnecting automatically';
      throw error;
    }).finally(() => { initializing = null; });
  }
  return initializing;
}

function navigate(next) {
  beforeSongSearch = null;
  view = next;
  selecting = false;
  selected.clear();
  activeMix = '';
  filter = '';
  sortOrder = 'default';
  render();
  window.scrollTo({top: 0, behavior: 'instant'});
  saveBrowsing();
  if (view === 'imports') poll().catch(error => toast(error.message));
}

const mixes = [
  ['favourites', 'Your favourites', 'Liked songs, ready to play'],
  ['unheard', 'First listen', 'Saved songs you haven’t played'],
  ['rediscover', 'Rediscover', 'Songs you last played over two weeks ago'],
  ['recent', 'Fresh arrivals', 'Added in the last two weeks']
];

function chooseLibraryMix() {
  const list = node('div', undefined, 'mix-picker');
  const choices = [['', 'All songs', 'Your entire library'], ...mixes];
  for (const [key, title, description] of choices) {
    const count = mixTracks(key).length;
    const card = button('', () => {
      activeMix = key;
      browseBy = 'songs';
      browseGroup = filter = '';
      sortOrder = 'default';
      selecting = false;
      selected.clear();
      dialog.close();
      render();
      $('hero-actions').querySelector('button')?.focus({preventScroll:true});
    }, 'mix-choice', title);
    card.setAttribute('aria-pressed', activeMix === key);
    card.setAttribute('aria-description', description + ' · ' + count + (count === 1 ? ' song' : ' songs'));
    const symbol = node('span', undefined, 'mix-symbol');
    symbol.append(icon({favourites:'heart', unheard:'play', rediscover:'clock', recent:'spark'}[key] || 'library'));
    const copy = node('span');
    copy.append(node('strong', title), node('small', description));
    card.append(symbol, copy, node('span', count.toLocaleString(), 'mix-count'));
    list.append(card);
  }
  modal('Your mixes', list);
}

function mixTracks(key) {
  const fortnight = Date.now() / 1000 - 14 * 86400;
  if (key === 'favourites') return tracks.filter(t => t.liked).sort((a, b) => b.plays - a.plays);
  if (key === 'unheard') return tracks.filter(t => !t.plays);
  if (key === 'rediscover') return tracks.filter(t => t.last_played && t.last_played < fortnight)
    .sort((a, b) => a.last_played - b.last_played);
  if (key === 'recent') return tracks.filter(t => t.created >= fortnight);
  return tracks;
}

function addToQueue(ids, next = false) {
  const known = new Set(next ? [current] : [current, ...queue]);
  const additions = ids.filter(id => {
    if (!trackById(id) || known.has(id)) return false;
    known.add(id);
    return true;
  });
  const existing = new Set(queue);
  const size = history.length + (current ? 1 : 0) + queue.length + additions.filter(id => !existing.has(id)).length;
  if (native && size > 10000) return toast('Choose up to 10,000 songs for one queue.');
  if (next) queue = [...additions, ...queue.filter(id => !known.has(id))];
  else queue.push(...additions);
  savePlayback();
  player();
  toast(additions.length ? `${additions.length} ${next ? 'ready to play next' : 'added to the queue'}` : 'Already playing or queued');
}

function renderRecap() {
  const month = recapMonth.getFullYear() + '-' + String(recapMonth.getMonth() + 1).padStart(2, '0');
  const title = recapMonth.toLocaleDateString(undefined, {month: 'long', year: 'numeric'});
  $('summary').textContent = title;
  const controls = node('div', undefined, 'toolbar month-picker');
  const step = direction => {
    recapMonth.setMonth(recapMonth.getMonth() + direction);
    renderRecap();
  };
  const forward = button('Next month →', () => step(1));
  const now = new Date();
  forward.disabled = recapMonth >= new Date(now.getFullYear(), now.getMonth(), 1);
  controls.append(button('← Previous month', () => step(-1)), forward);
  const content = node('div', 'Loading recap…', 'recap-content');
  content.setAttribute('aria-live', 'polite');
  $('body').replaceChildren(controls, content);
  api('recap?month=' + month).then(data => {
    if (!data.plays) {
      content.replaceChildren(node('p', 'No plays recorded for this month yet.', 'empty'));
      return;
    }
    const stats = node('div', undefined, 'recap-stats');
    for (const [value, label] of [[data.plays, 'Plays'], [data.songs, 'Songs'], [data.artists, 'Artists']]) {
      const card = node('div', undefined, 'card');
      card.append(node('strong', value.toLocaleString()), node('span', label));
      stats.append(card);
    }
    const artistList = node('ol', undefined, 'recap-ranks');
    for (const [index, artist] of data.top_artists.entries()) {
      const entry = node('li', undefined, 'recap-row recap-artist');
      const bar = node('progress');
      bar.max = data.top_artists[0].plays;
      bar.value = artist.plays;
      bar.setAttribute('aria-label', artist.artist + ' plays');
      const caption = node('div', undefined, 'recap-caption');
      caption.append(node('strong', artist.artist), bar);
      entry.append(node('span', index + 1, 'recap-rank'), caption, recapPlays(artist.plays));
      artistList.append(entry);
    }
    const songList = node('ol', undefined, 'recap-ranks');
    for (const [index, track] of data.top_tracks.entries()) {
      const entry = node('li', undefined, 'recap-row');
      const song = track.available ? button('', () => playTrack(track.id), 'recap-song', 'Play ' + track.title)
        : node('div', undefined, 'recap-song unavailable');
      song.title = track.title + ' · ' + track.artist;
      const cover = node('span', '', 'cover');
      coverArt(cover, track);
      const caption = node('span', undefined, 'recap-caption');
      caption.append(node('strong', track.title), node('small', track.artist));
      if (!track.available) caption.append(node('small', 'No longer in your library', 'recap-unavailable'));
      song.append(cover, caption);
      entry.append(node('span', index + 1, 'recap-rank'), song, recapPlays(track.plays));
      songList.append(entry);
    }
    const available = data.top_tracks.filter(track => track.available).map(track => track.id);
    content.replaceChildren(stats, node('h2', 'Top songs'), songList, node('h2', 'Top artists'), artistList);
    if (available.length) {
      const save = button('Save top songs as a playlist', async () => {
        const result = await api('playlists', 'POST', {name: title + ' Recap', tracks: available});
        navigate(result.id);
        await refresh();
      }, 'primary');
      content.append(save);
    }
  }).catch(error => { content.textContent = error.message; });
}

function recapPlays(plays) {
  const count = node('span', undefined, 'recap-plays');
  count.append(node('strong', plays.toLocaleString()), node('small', plays === 1 ? 'play' : 'plays'));
  return count;
}

const searchDock = $('search-dock');
let searchViewportHeight = 0;

function updateSearchLayout() {
  const active = document.activeElement;
  const height = window.visualViewport?.height ?? window.innerHeight;
  const focused = active?.tagName === 'INPUT' && searchDock.contains(active);
  if (!focused) searchViewportHeight = 0;
  else if (!searchViewportHeight) searchViewportHeight = height;
  const resized = searchViewportHeight - height > 120 || window.innerHeight - height > 120;
  const keyboardSpace = native ? native.keyboardVisible || resized : height <= 500 || resized;
  const compact = focused
    && (window.innerWidth <= 720 || (height < 500 && window.innerWidth <= 1100)) && keyboardSpace;
  const wasCompact = document.body.classList.contains('keyboard-search');
  document.body.classList.toggle('keyboard-search', Boolean(compact));
  if (compact && !wasCompact) window.scrollTo({top: 0, behavior: 'instant'});
}

function finishSearch() {
  searchDock.querySelector('input')?.blur();
  updateSearchLayout();
}

searchDock.addEventListener('focusin', updateSearchLayout);
searchDock.addEventListener('focusout', () => queueMicrotask(updateSearchLayout));
searchDock.addEventListener('input', () => {
  if (document.body.classList.contains('keyboard-search')) window.scrollTo({top: 0, behavior: 'instant'});
});
searchDock.addEventListener('keydown', event => {
  if (event.key === 'Escape' && document.body.classList.contains('keyboard-search')) {
    event.preventDefault();
    finishSearch();
  }
});
// Keep the row under the finger until its click fires. Blurring the search on
// mousedown would restore the header and move the target before mouseup.
document.addEventListener('mousedown', event => {
  if (document.body.classList.contains('keyboard-search') && event.target.closest('button, a')) event.preventDefault();
});
$('body').addEventListener('click', event => {
  if (document.body.classList.contains('keyboard-search') && event.target.closest('button, a')) finishSearch();
});
window.addEventListener('resize', updateSearchLayout);
window.visualViewport?.addEventListener('resize', updateSearchLayout);
window.addEventListener('muso-keyboard', updateSearchLayout);

function render() {
  // Polling and likes can refresh the list while someone is typing. Keep their
  // focus and caret, as well as the active filter and selection.
  const active = document.activeElement;
  const label = active?.getAttribute('aria-label');
  const inBody = $('hero-actions').contains(active) || $('body').contains(active) || $('search-dock').contains(active);
  const selection = inBody && active.tagName === 'INPUT' && ['search', 'text'].includes(active.type)
    ? [active.selectionStart, active.selectionEnd] : null;
  renderView();
  if (!searchDock.hidden) searchDock.append(button('Done', finishSearch, 'search-done', 'Finish search'));
  if (inBody && label) {
    const replacement = [...document.querySelector('main').querySelectorAll('[aria-label]')].find(item => item.getAttribute('aria-label') === label);
    replacement?.focus({preventScroll: true});
    if (selection && replacement?.setSelectionRange) replacement.setSelectionRange(...selection);
  }
  updateSearchLayout();
  saveBrowsing();
}

function smartEditor(entry) {
  const editor = node('form', undefined, 'stack smart-editor');
  const rules = entry?.rules || {};
  const name = node('input');
  name.type = 'text'; name.required = true; name.maxLength = 80;
  name.placeholder = 'e.g. Unplayed favourites';
  name.value = entry?.name || '';
  const query = node('input');
  query.type = 'text'; query.maxLength = 150; query.placeholder = 'Any artist, genre, album or title';
  query.value = rules.query || '';
  function field(label, input) {
    const line = node('label', label);
    input.setAttribute('aria-label', label); line.append(input); editor.append(line);
  }
  const fields = {};
  function choice(key, label, choices) {
    const control = node('select');
    for (const [value, text] of choices) {
      const option = node('option', text); option.value = value; control.append(option);
    }
    control.value = rules[key] || choices[0][0];
    fields[key] = control;
    field(label, control);
  }
  editor.append(node('p', 'Muso updates the song list as you listen, like songs and add music. Every rule must match.', 'muted'));
  field('Smart playlist name', name);
  field('Words to match', query);
  const liked = node('input'); liked.type = 'checkbox'; liked.checked = Boolean(rules.liked);
  const favourites = node('label', undefined, 'discovery-check');
  favourites.append(liked, node('span', 'Liked songs only')); editor.append(favourites);
  choice('listening', 'Listening history', [['all','Any history'], ['unheard','Never played'], ['played','Played at least once'],
    ['recent','Played in the last 14 days'], ['forgotten','Last played over 14 days ago']]);
  choice('source', 'Music source', [['all','All saved music'], ['local','Audio files'], ['online','Online imports']]);
  choice('added', 'Date added', [['all','Any time'], ['week','Last 7 days'], ['month','Last 30 days']]);
  choice('order', 'Playlist order', [['newest','Newest added'], ['oldest','Oldest added'], ['popular','Most played'],
    ['least','Least played'], ['recent','Recently played'], ['title','Song title']]);
  const read = () => ({name: name.value, revision: entry?.revision,
    rules: {query: query.value, liked: liked.checked, ...Object.fromEntries(Object.entries(fields).map(([k,v]) => [k,v.value]))}});
  const initial = JSON.stringify(read());
  let busy = false;
  const summary = node('small');
  summary.setAttribute('role', 'status');
  const sample = node('div', '', 'smart-sample muted');
  function preview() {
    const matches = MusoMix.smart(tracks, read().rules);
    summary.textContent = `${matches.length} ${matches.length === 1 ? 'song' : 'songs'} · ${totalTime(matches.reduce((t,s) => t + s.duration, 0))}`;
    sample.textContent = matches.length ? matches.slice(0,3).map(t => t.title).join('  ·  ') : 'New matches will appear here automatically.';
  }
  editor.oninput = preview;
  editor.onchange = preview;
  const save = node('button', entry ? 'Save rules' : 'Create smart playlist', 'primary');
  save.type = 'submit';
  const bar = node('div', undefined, 'smart-save');
  bar.append(summary, save);
  const remove = button('Delete smart playlist', () => {
    if (confirm('Delete this smart playlist? All saved songs will stay in your library.')) return submit(true);
  }, 'quiet danger');
  async function submit(deleting) {
    if (busy) return;
    save.disabled = remove.disabled = busy = true;
    try {
      const result = await api(entry ? 'smart/' + entry.id : 'smart', deleting ? 'DELETE' : entry ? 'PATCH' : 'POST', read());
      dismissGuard = null;
      dialog.close();
      await refresh();
      navigate(deleting ? 'playlists' : result.id);
    } catch (error) { toast(error.message); }
    finally { save.disabled = remove.disabled = busy = false; }
  }
  editor.onsubmit = event => { event.preventDefault(); submit(false); };
  editor.append(sample);
  if (entry) editor.append(remove);
  editor.append(bar);
  preview();
  if (modal(entry ? 'Edit smart playlist' : 'New smart playlist', editor)) {
    dismissGuard = () => !busy && (initial === JSON.stringify(read()) || confirm('Discard unsaved playlist rules?'));
  }
}

function smartCollection(entry) {
  // Compute only the visible playlist. The library API never sends duplicate track lists.
  return {...entry, tracks: MusoMix.smart(tracks, entry.rules).map(track => track.id)};
}

function renderPlaylists() {
  const allLists = [...smartLists, ...playlists];
  const copy = button('Copy playlist', () => copyPlaylist(), 'hero-action', 'Copy a Spotify playlist');
  copy.prepend(icon('download'));
  $('hero-actions').hidden=false;
  $('hero-actions').append(copy);
  $('summary').textContent = `${allLists.length} ${allLists.length === 1 ? 'playlist' : 'playlists'}` + (smartLists.length ? ' · ' + smartLists.length + ' smart' : '');
  const actions = node('div', undefined, 'actions playlist-tools');
  const create = button('New playlist', newPlaylist, 'primary');
  create.prepend(icon('plus'));
  const smart = button('Smart', () => smartEditor(), 'smart-new', 'Smart playlist');
  smart.prepend(icon('spark'));
  actions.append(create, smart, iconButton('heart', () => navigate('liked'), 'Liked songs', 'liked-link'));
  const input = node('input');
  input.type = 'search'; input.value = filter; input.placeholder = 'Search your playlists';
  input.setAttribute('aria-label', 'Filter playlists'); input.setAttribute('enterkeyhint', 'search');
  const search = node('div', undefined, 'search-field');
  const clear = iconButton('close', () => { filter = input.value = ''; renderCards(); input.focus(); }, 'Clear playlist search');
  search.append(icon('search'), input, clear);
  $('search-dock').hidden = false; $('search-dock').append(search);
  const sort = node('select'); sort.setAttribute('aria-label', 'Sort playlists');
  for (const [value, label] of [['default', 'Created order'], ['name', 'Playlist name'], ['size', 'Most songs']]) {
    const option = node('option', label); option.value = value; sort.append(option);
  }
  sort.value = playlistSort;
  sort.onchange = () => { playlistSort = sort.value; renderCards(); };
  const order = node('span', undefined, 'sort-picker');
  order.append(icon('sort'), sort);
  actions.append(order);
  const grid = node('div', undefined, 'playlist-grid');
  const count = node('p', '', 'muted results-count'); count.setAttribute('role', 'status');
  const pages = node('div', undefined, 'library-pages');
  function renderCards() {
    clear.hidden = !filter;
    document.body.classList.toggle('is-filtering', !!filter.trim());
    const key = JSON.stringify([filter, playlistSort]);
    if (playlistPage.key !== key) playlistPage = {key, limit: 60};
    const matching = matchingPlaylists(filter, allLists);
    const collections = new Map();
    const resolve = item => {
      if (!item.rules) return item;
      if (!collections.has(item.id)) collections.set(item.id, smartCollection(item));
      return collections.get(item.id);
    };
    if (playlistSort === 'name') matching.sort((a, b) => trackOrder.compare(a.name, b.name));
    if (playlistSort === 'size') matching.sort((a, b) => resolve(b).tracks.length - resolve(a).tracks.length || trackOrder.compare(a.name, b.name));
    count.hidden = !filter.trim();
    count.textContent = `${matching.length} ${matching.length === 1 ? 'playlist' : 'playlists'}`;
    grid.replaceChildren(); pages.replaceChildren();
    for (const playlist of matching.slice(0, playlistPage.limit)) {
      const songs = resolve(playlist).tracks.map(trackById).filter(Boolean);
      const card = button('', () => navigate(playlist.id), 'playlist-card', playlist.name);
      const cover = node('span', '', 'cover'); coverArt(cover, {id:playlist.id});
      if (playlist.rules) {
        card.classList.add('smart-card');
        cover.append(icon('spark'));
      }
      const pending = playlist.copy_info?.missing;
      card.append(cover, node('strong', playlist.name), node('small', pending ? songs.length+' saved · '+pending+' to find'
        : (playlist.rules ? 'Smart · ' : '') + `${songs.length} ${songs.length === 1 ? 'song' : 'songs'} · ${totalTime(songs.reduce((sum, t) => sum + (t.duration || 0), 0))}`));
      grid.append(card);
    }
    if (matching.length > 60) pages.append(node('small', `Showing ${Math.min(playlistPage.limit, matching.length)} of ${matching.length} playlists`));
    if (matching.length > playlistPage.limit) pages.append(button('Show more playlists', () => {
      playlistPage.limit += 60; renderCards();
    }));
    if (!matching.length && allLists.length) grid.append(node('p', 'No matching playlists. Try another name.', 'empty'));
    saveBrowsing();
  }
  input.oninput = () => { filter = input.value; renderCards(); };
  input.onkeydown = event => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); input.blur(); } };
  $('body').append(actions, count, grid, pages);
  renderCards();
  if (!allLists.length) {
    const empty = node('div', undefined, 'empty');
    empty.append(node('strong', 'A place for every mood'), node('p', 'Create a playlist, then add songs from their options menu or select a few together.'));
    $('body').append(empty);
  }
}

function matchingPlaylists(query, lists = playlists) {
  const words = normaliseSearch(query).trim().split(/\s+/);
  return lists.filter(playlist => words.every(word => normaliseSearch(playlist.name).includes(word)));
}

const discoveryModes = {familiar:'Familiar artists', balanced:'Balanced', adventurous:'New artists'};
const discoveryTopGenres = ['Bedroom Pop', 'Art Pop', 'Desi Pop', 'Soft Rock'];

// The card only reads style summaries. Matching happens entirely on the device.
const printColours = ['#c6a3ff','#ff9287','#ffc777','#eb9cd0','#79d6c7','#83bcff'];
function soundLabel(settings, styles) {
  const selected = styles.find(style => style.id === settings.profile_focus);
  return selected?.label || styles.slice(0, 3).map(s => s.label).join('  ·  ');
}
function soundCard(card) {
  const heading = node('div', undefined, 'sound-heading');
  const title = node('strong');
  const tune = button('Tune', tuneSound, 'sound-tune', 'Tune your sound');
  tune.replaceChildren(icon('tune'),node('span','Tune'));
  heading.append(title, tune);
  const credits = node('small', '', 'sound-source');
  const summary = node('p');
  const controls = node('div', undefined, 'actions');
  const play = button('Play my mix', playPersonalMix, 'primary');
  play.prepend(icon('play'));
  const create = button('Instant mix', () => instantMix(), '', 'Create instant mix');
  create.prepend(icon('spark'));
  controls.append(play, create);
  card.replaceChildren(credits, heading, summary, controls);
  card.classList.add('sound-card');
  return () => {
    const styles = daily?.sound || [];
    const config = daily?.settings || {}, off = config.profile_mode === 'off';
    card.hidden = !styles.length && !tracks.length;
    document.body.classList.toggle('has-sound-card', !card.hidden);
    title.textContent = styles.length ? 'Your sound' : 'Offline mix';
    credits.hidden = tune.hidden = !styles.length;
    card.classList.toggle('sound-off', off);
    credits.textContent = off ? 'MUSO ONLY' : config.profile_mode === 'strong' ? 'SPOTIFY FOCUS' : 'SPOTIFY + MUSO';
    summary.textContent = off || !styles.length ? 'Based on what you play and save.' : soundLabel(config, styles);
    controls.hidden = !tracks.length;
  };
}
async function tuneSound() {
  await refresh({prune:false});
  const {sound, settings, manual} = daily;
  if (!sound?.length) return;
  const form = node('form', undefined, 'stack tune-sound');
  form.append(node('small', 'This Spotify snapshot stays on your phone. Muso also uses your likes and listening here. No live sync.'));
  const mode = node('select'); mode.setAttribute('aria-label', 'Listening profile');
  for (const [value, text] of [['blend','Blend with Muso'],['strong','Favour my Spotify taste'],['off','Muso only']]) {
    const option = node('option', text); option.value = value; mode.append(option);
  }
  mode.value = settings.profile_mode;
  const heading = node('strong','Give a style more weight');
  const list = node('div', undefined, 'sound-choices');
  let focus = sound.some(s=>s.id === settings.profile_focus) ? settings.profile_focus : 'auto';
  const counts = new Map();
  for (const t of tracks) if (t.sound) counts.set(t.sound, 1 + (counts.get(t.sound) || 0));
  const summary = node('small', '', 'sound-description');
  function highlight() {
    const off = mode.value === 'off';
    list.hidden = heading.hidden = off;
    for (const option of list.children) option.setAttribute('aria-pressed', String(option.dataset.style === focus));
    summary.textContent = off ? 'Your next mixes and discoveries will use Muso alone.' :
      'Your choice guides mixes, autoplay and suggestions. Custom search genres take priority.';
    if (['running','queued'].includes(manual?.status)) summary.textContent += ' Saving changes stops the active discovery batch.';
  }
  for (const [i, style] of [{id:'auto',label:'All styles'}, ...sound].entries()) {
    const option = button('', () => {focus = style.id; highlight();}, '', style.label);
    option.dataset.style = style.id;
    const dot = node('span'); dot.style.background = i ? printColours[i-1] : 'var(--lime)';
    const count = counts.get(style.id) || 0;
    option.append(dot, node('strong', style.label));
    if (i && count) option.append(node('small', count + ' saved'));
    option.append(node('span', '✓', 'sound-tick'));
    list.append(option);
  }
  mode.onchange = highlight; highlight();
  const save = node('button', 'Save tuning', 'primary'); save.type = 'submit';
  form.append(mode, heading, list, summary, save);
  const dirty = () => mode.value !== settings.profile_mode || focus !== settings.profile_focus;
  form.onsubmit = async event => {
    event.preventDefault();
    if (save.disabled) return;
    save.disabled = true;
    try {
      if (dirty()) {
        daily = await api('discovery','PATCH',{settings:{profile_mode:mode.value, profile_focus:focus}});
        await refresh({prune:false});
      }
      dismissGuard = null; dialog.close(); updateDailyControls?.(); toast('Your sound is saved');
    } catch (error) {toast(error.message);}
    finally {save.disabled = false;}
  };
  if (modal('Tune your sound',form)) dismissGuard = () => !save.disabled && (!dirty() || confirm('Discard changes to your sound?'));
}

async function discoverySettings() {
  const latest = await api('discovery');
  daily = latest;
  const original = {...latest.settings};
  const edit = node('form', undefined, 'stack discovery-settings');
  const fields = {};
  function select(name, title, choices, hint, parent = edit) {
    const label = node('label', title), input = node('select');
    input.setAttribute('aria-label', title);
    for (const [value, text] of choices) { const option = node('option', text); option.value = value; input.append(option); }
    input.value = original[name]; fields[name] = input;
    label.append(input); if (hint) label.append(node('small', hint, 'muted')); parent.append(label);
  }
  const focusLabel = node('label', 'Genre or style guidance');
  const focus = node('input'); focus.type = 'text'; focus.maxLength = 150;
  focus.setAttribute('aria-label', 'Genre or style guidance'); focus.placeholder = 'e.g. indie soul, Urdu pop, jazz';
  focus.value = original.focus; fields.focus = focus;
  focusLabel.append(focus, node('small', 'Tap a style below, or enter up to six separated by commas. These guide searches; exact genre matches depend on source labels.', 'muted'));
  edit.append(focusLabel);
  const genres = node('div', undefined, 'discovery-genres');
  const tags = new Map();
  for (const track of tracks) {
    const genre = (track.genre || '').trim();
    if (!genre || genre.length > 32 || genre.includes(',') || /anime|anison|アニソン|アニメ/i.test(genre)) continue;
    const id = normaliseSearch(genre);
    const tag = tags.get(id) || {genre, score:0};
    tag.score += 1 + (track.liked ? 3 : 0) + Math.log1p(track.plays || 0);
    tags.set(id, tag);
  }
  const extras = [...tags.values()].sort((a,b) => b.score - a.score)
    .map(tag => tag.genre).filter(g => !discoveryTopGenres.some(v => normaliseSearch(v) === normaliseSearch(g))).slice(0,3);
  genres.setAttribute('role', 'group'); genres.setAttribute('aria-label', 'Your top genres');
  const selectedGenres = () => focus.value.split(',').map(value => value.trim()).filter(Boolean);
  function updateGenres() {
    const selected = selectedGenres().map(normaliseSearch);
    for (const chip of genres.querySelectorAll('button')) {
      const pressed = selected.includes(normaliseSearch(chip.textContent));
      chip.setAttribute('aria-pressed', pressed); chip.classList.toggle('primary', pressed);
    }
  }
  for (const genre of [...discoveryTopGenres, ...extras]) {
    genres.append(button(genre, () => {
      const selected = selectedGenres();
      const exists = selected.some(value => normaliseSearch(value) === normaliseSearch(genre));
      if (!exists && selected.length >= 6) { toast('Choose up to six styles. Remove one first.'); return; }
      const next = exists ? selected.filter(value => normaliseSearch(value) !== normaliseSearch(genre)) : [...selected, genre];
      if (next.join(', ').length > 150) { toast('Keep style guidance within 150 characters.'); return; }
      focus.value = next.join(', '); updateGenres();
    }));
  }
  focus.addEventListener('input', updateGenres); updateGenres();
  edit.append(genres);
  if (latest.sound?.length && original.profile_mode !== 'off') {
    const guide = node('label', undefined, 'discovery-check');
    const toggle = node('input'); toggle.type = 'checkbox';
    toggle.checked = original.profile_guide;
    guide.append(toggle, node('span','Use Your sound for genre searches'));
    edit.prepend(guide);
    const manual = node('small','Muso will rotate your styles. Untick to choose custom genres.', 'muted');
    guide.after(manual);
    toggle.onchange = () => {
      focusLabel.hidden = genres.hidden = toggle.checked;
      manual.hidden = !toggle.checked;
    };
    toggle.onchange();
    fields.profile_guide = toggle;
    original.profile_guide = toggle.checked;
  }
  const animeLabel = node('label', undefined, 'discovery-check'), anime = node('input');
  anime.type = 'checkbox'; anime.checked = original.exclude_anime !== false;
  anime.setAttribute('aria-label', 'Exclude Anime from discovery'); fields.exclude_anime = anime;
  animeLabel.append(anime, node('span', 'Exclude Anime from discovery'));
  edit.append(animeLabel, node('small', 'Skips Anime and Anisong labels. Unlabelled tracks may slip through. Saved music and manual search stay available.', 'muted'));
  select('mode', 'Discovery direction', Object.entries(discoveryModes),
    'Balanced mixes familiar and new artists. Familiar uses saved artists; New artists excludes them.');
  const studioLabel = node('label', undefined, 'discovery-check');
  const studio = node('input');
  studio.type = 'checkbox';
  studio.checked = original.studio_only !== false;
  studio.setAttribute('aria-label', 'Studio recordings only');
  fields.studio_only = studio;
  studioLabel.append(studio, node('span', 'Studio recordings only'));
  edit.append(studioLabel, node('small', 'Search, imports and discovery favour release audio and skip music videos. Turn this off to allow specific versions below. Labels can be inaccurate.', 'muted'));
  const advanced = node('details', undefined, 'discovery-advanced');
  const advancedBody = node('div', undefined, 'stack');
  advanced.append(node('summary', 'More discovery controls'), advancedBody);
  edit.append(advanced);
  select('seeds', 'Starting point', [['library','My library'], ['liked','Liked songs'], ['recent','Played in the last 30 days']],
    'Likes and listening help choose starting songs. Discover from this song uses your selected song instead.', advancedBody);
  const limits = Array.from({length:10}, (_, i) => [String(i + 1), String(i + 1) + (i ? ' songs' : ' song')]);
  select('batch_size', 'Songs per manual batch', limits, 'Discover Now saves up to this many songs. You can stop a batch at any time.', advancedBody);
  select('daily_limit', 'Automatic daily ceiling', limits, 'Automatic additions stop when today’s total reaches this number. Manual batches can add more.', advancedBody);
  const versions = node('fieldset', undefined, 'stack discovery-versions');
  versions.append(node('legend', 'Recording choices'));
  for (const [name, title] of [['allow_live','Include live and session recordings'], ['allow_remixes','Include remixes and edits'],
    ['allow_covers','Include covers and tributes'], ['long_tracks','Allow tracks up to 30 minutes']]) {
    const label = node('label', undefined, 'discovery-check'), input = node('input');
    input.type = 'checkbox'; input.checked = original[name]; input.setAttribute('aria-label', title);
    fields[name] = input; label.append(input, node('span', title)); versions.append(label);
  }
  const updateVersions = () => {
    for (const field of [fields.allow_live, fields.allow_remixes, fields.allow_covers]) {
      field.disabled = studio.checked;
      field.closest('label').hidden = studio.checked;
    }
  };
  studio.onchange = updateVersions;
  updateVersions();
  versions.append(node('small', 'Discovery normally looks for songs from 30 seconds to 9 minutes. Music videos are always excluded.', 'muted'));
  advancedBody.append(versions);
  const note = node('p', 'Saving changes stops any current manual batch. Already saved music stays in your library.', 'muted');
  const save = node('button', 'Save discovery settings', 'primary'); save.type = 'submit';
  const actions = node('div', undefined, 'discovery-save'); actions.append(save);
  edit.append(note, actions);
  const values = () => Object.fromEntries(Object.entries(fields).map(([key, input]) => [key,
    input.type === 'checkbox' ? input.checked : ['batch_size','daily_limit'].includes(key) ? Number(input.value) : input.value]));
  const dirty = () => JSON.stringify(values()) !== JSON.stringify(Object.fromEntries(Object.keys(fields).map(key => [key, original[key]])));
  let saving = false;
  edit.onsubmit = async event => {
    event.preventDefault(); if (saving) return; saving = true; save.disabled = true;
    try {
      const settings = values();
      if (settings.profile_guide) settings.focus = original.focus;
      daily = await api('discovery', 'PATCH', {settings});
      dismissGuard = null; dialog.close(); updateDailyControls?.(); toast('Discovery settings saved');
    } catch (error) { toast(error.message); }
    finally { saving = false; save.disabled = false; }
  };
  if (modal('Discovery settings', edit)) dismissGuard = () => !saving && (!dirty() || confirm('Discard unsaved discovery settings?'));
}

async function discoveryExclusions() {
  const {items} = await api('discovery/feedback');
  const content = node('div', undefined, 'stack discovery-exclusions');
  content.append(node('p', 'Exclusions affect future discovery. They never delete your saved music.', 'muted'));
  if (!items.length) content.append(node('p', 'No exclusions. You can exclude a song or artist from any song’s options.'));
  const count = node('small', `${items.length} exclusions`); content.append(count);
  for (const item of items) {
    const row = node('div', undefined, 'discovery-exclusion');
    const label = node('div'); label.append(node('strong', item.label), node('small', item.kind === 'artist' ? 'Artist' : 'Song'));
    const restore = button('Restore', async () => {
      restore.disabled = true;
      try {
        await api('discovery/feedback', 'DELETE', {kind:item.kind, value:item.value});
        row.remove(); count.textContent = `${content.querySelectorAll('.discovery-exclusion').length} exclusions`;
        toast('Allowed in future discovery');
      } finally { restore.disabled = false; }
    }, undefined, 'Restore ' + item.label);
    row.append(label, restore); content.append(row);
  }
  modal('Discovery exclusions', content);
}

function discoveryHelp() {
  const content = node('div', undefined, 'stack discovery-help');
  content.append(node('p', 'Review suggestions searches online and shows why each result appeared. Choose Import audio to save one. These are regular imports. Discover Now downloads a batch into Daily Finds.'),
    node('p', 'Muso builds YouTube searches from artist names, song titles, genre tags and your style guidance. Likes and play counts help choose seeds; artist variety helps rank the results. It checks saved sources, matching recordings and your exclusions before saving audio.'),
    node('p', 'This is a lightweight metadata search, with no audio mood analysis or paid recommendation service. Results depend on source availability and labels. “New artists” means new to this library, not necessarily new to you.'),
    node('p', 'Your top-genre shortcuts are Bedroom Pop, Art Pop, Desi Pop and Soft Rock. Other suggestions come from genre tags in your library. Each style guides a search in a full Balanced or New artists batch. The Anime filter checks titles, genres and albums; it does not exclude Japanese music as a whole. It cannot recognise an anime connection when the source has no label.'),
    node('p', 'Discover from this song anchors searches to that song, its artist and available genre tags, instead of your general style profile. Your discovery direction and recording filters still apply. Excluded songs and artists cannot seed recommendations. Changing exclusions stops the current batch; already saved music stays.'),
    node('p', 'Automatic discovery requires internet and runs while Muso’s process is alive. It can use mobile data and storage. Android may stop it in the background; this is not an exact-time daily alarm. Use Discover Now when you want a batch immediately. Stopping a batch prevents further saves; a source request already in progress may finish.'),
    node('p', 'A song’s options show why it was found and let you exclude its song or artist. Restore exclusions from Discover. Settings and exclusions stay on this device; portable backups continue to carry music, playlists, likes and listening history.'),
    node('strong', 'Research behind the controls'));
  for (const [title, url] of [
    ['Balancing familiarity and discovery · CIKM 2021', 'https://research.atspotify.com/publications/algorithmic-balancing-of-familiarity-similarity-discovery-in-music-recommendations'],
    ['Listener goals and discovery satisfaction · SIGIR 2018', 'https://research.atspotify.com/publications/understanding-and-evaluating-user-satisfaction-with-music-discovery'],
    ['User insights on recommendation diversity · ISMIR 2020', 'https://program.ismir2020.net/static/final_papers/311.pdf']
  ]) { const link = node('a', title); link.href = url; link.target = '_blank'; link.rel = 'noopener noreferrer'; content.append(link); }
  modal('How discovery works', content);
}

// Both Android editions use the same first-run flow. Starting a mix is a
// deliberate action, independent of the recurring discovery switch.
function starterMixCard(state) {
  const {manual, starter, token} = state;
  const busy = ['queued', 'running'].includes(manual.status);
  const left = Math.max(0, starter.target - manual.added);
  const card = node('section', undefined, 'starter-card');
  if (manual.status === 'idle') {
    $('heading').textContent = 'Your first mix.';
    $('summary').textContent = 'Choose a few favourites to start.';
    card.classList.add('start-taste');
    card.append(button('Find your sound', () => openTaste(true), 'primary'));
    $('body').append(card);
    return;
  }
  card.setAttribute('aria-label', 'Your first mix');
  const message = node('p', '', 'starter-message');
  message.setAttribute('role','status');
  const actions = node('div',undefined,'starter-actions');
  const failed = manual.status === 'failed' || (manual.status === 'done' && left > 0);
  let submitting = false;
  async function choose(action) {
    if (submitting) return;
    submitting = true;
    const buttons = [...card.querySelectorAll('button')];
    buttons.forEach(item => item.disabled = true);
    try {
      await api('starter','POST',{action, token, styles:starter.styles, picks:starter.picks});
      await refresh({prune:false});
    } catch(error) {
      // An interrupted response can still mean the worker accepted the request.
      try { await refresh({prune:false}); } catch {}
      toast(error.message);
    } finally {
      submitting = false;
      if (card.isConnected) buttons.forEach(item => item.disabled = false);
    }
  }
  if (!tracks.length) {
    $('heading').textContent = 'Your first mix.';
    $('eyebrow').textContent = 'WELCOME TO MUSO';
    $('summary').textContent = busy ? 'Finding music for you' : 'No backup needed';
  }
  const download = button('Try again', () => choose('download'), 'primary');
  download.prepend(icon('download'));
  const title = node('strong', !left ? 'Your mix is ready' : tracks.length ? 'Your first mix' : 'Downloads');
  const count = node('span', manual.added + ' of ' + starter.target + ' saved');
  const top = node('div', undefined, 'starter-progress');
  top.append(title,count);
  const bar = node('progress');
  bar.setAttribute('aria-label','Songs saved to your first mix');
  bar.max = starter.target;
  bar.value = manual.added;
  card.append(top,bar);
  if (busy) {
    message.textContent = tracks.length ? 'You can play saved songs now.' : 'Looking for studio recordings. Keep Muso open while it downloads.';
  } else if (failed) {
    message.textContent = manual.status === 'failed'
      ? 'Some songs couldn’t be saved. Check your connection or try again later.'
      : 'No more studio matches. Try another style.';
  }
  if (left && !busy) actions.append(download, button('Edit picks', () => openTaste(true), 'quiet'));
  const exit = button(busy ? 'Stop' : 'Done', () => choose('dismiss'), 'quiet');
  actions.append(exit);
  card.append(message,actions);
  $('body').append(card);
}

function renderView() {
  updateDailyControls = null;
  const smartList = smartLists.find(item => item.id === view);
  const playlist = smartList ? smartCollection(smartList) : playlists.find(item => item.id === view);
  for (const tab of document.querySelectorAll('nav button[data-view]')) {
    const selected = tab.dataset.view === view || (tab.dataset.view === 'playlists' && playlist)
      || (tab.dataset.view === 'discover' && view === 'finds');
    tab.classList.toggle('selected', selected);
    tab.setAttribute('aria-pressed', Boolean(selected));
  }
  $('playlists').replaceChildren(...[...smartLists, ...playlists].map(playlist =>
    button(playlist.name, () => navigate(playlist.id), view === playlist.id ? 'selected' : '')));
  $('heading').textContent = playlist?.name || ({library:'Your rotation.', liked:'Liked songs', playlists:'Your playlists.', discover:'Find your next.', finds:'Daily Finds', imports:'Imports', recap:'Your month in music.'}[view] || 'Library');
  $('eyebrow').textContent = smartList ? 'SMART PLAYLIST' : playlist ? 'CURATED BY YOU' : ({library:'OFFLINE LIBRARY', liked:'THE ONES YOU LOVE', playlists:'A PLACE FOR EVERY MOOD', discover:'DISCOVER', finds:'FRESHLY FOUND FOR YOU', imports:'MAKING ROOM FOR MORE', recap:'YOUR LISTENING STORY'}[view] || 'YOUR MUSIC LIBRARY');
  $('body').replaceChildren();
  $('search-dock').replaceChildren();
  $('search-dock').hidden = true;
  document.body.dataset.view = playlist ? 'playlist' : view;
  document.body.classList.toggle('selecting', selecting);
  const hero = document.querySelector('.hero');
  const heroActions = $('hero-actions');
  heroActions.replaceChildren();
  heroActions.hidden = true;
  if (playlist) {
    const artwork = artKey(playlist.id) & 7;
    hero.style.setProperty('--panorama', 'var(--horizon-' + artwork + ')');
  } else hero.style.removeProperty('--panorama');
  document.body.classList.remove('has-sound-card', 'is-filtering', 'show-results');
  if (view === 'library' && daily?.starter && !selecting && !filter && !activeMix && browseBy === 'songs') {
    starterMixCard(daily);
    if (!tracks.length) return;
  }
  if (view === 'playlists') {
    renderPlaylists();
    return;
  }
  if (view === 'recap') {
    renderRecap();
    return;
  }
  if (view === 'imports') {
    $('summary').textContent = 'Downloads and shared links';
    renderJobs();
    return;
  }
  if (view === 'discover') {
    $('summary').textContent = 'Search YouTube or paste a music link.';
    const results = node('div', undefined, 'discovery-results');
    const localMix = node('div', undefined, 'card local-mix-card');
    const updateSound = soundCard(localMix);
    updateSound();
    $('body').append(localMix);
    const search = form('Song and artist', 'Search or paste a link', 'Search', query => {
      if (playlistLink(query)) return copyPlaylist(query,true);
      if (directMusicLink(query)) return importLink(query);
      priorResults.length=0;
      return searchInto(query.slice(0,160), results);
    });
    const onlineInput = search.querySelector('input');
    onlineInput.setAttribute('aria-description', 'Search YouTube or paste a Spotify, YouTube or SoundCloud link.');
    const submitSearch = search.querySelector('button');
    submitSearch.setAttribute('aria-label','Search');
    submitSearch.replaceChildren(icon('search'),node('span','Search'));
    const onlineClear = iconButton('close', () => {
      onlineInput.value = ''; clearResults(results); onlineInput.focus(); syncSearch();
    }, 'Clear online search');
    function syncSearch() { onlineClear.hidden = !onlineInput.value; }
    search.insertBefore(onlineClear,submitSearch);
    onlineInput.addEventListener('input', syncSearch);
    const controls = node('div', undefined, 'card discovery-panel');
    const review = button('Review suggestions', () => searchInto(null, results));
    const status = node('p');
    const runStatus = node('p', '', 'muted');
    runStatus.setAttribute('role', 'status');
    const run = button('Discover Now', async () => {
      run.disabled = true;
      let failure = '';
      try {
        daily = await api('discovery/run', 'POST', {});
      } catch (error) {
        failure = error.message;
      } finally {
        updateDaily();
      }
      if (failure) runStatus.textContent = failure;
    }, 'primary');
    const stop = button('Stop batch', async () => {
      daily = await api('discovery/cancel', 'POST', {}); updateDaily();
    });
    const direction = node('p', '', 'muted discovery-direction');
    const taste = button('', () => openTaste(!!daily.starter && daily.manual.status === 'idle'), 'edit-taste', 'Music taste');
    const tasteText = node('span');
    taste.append(icon('disc'),tasteText,icon('arrow'));
    const seedSummary = node('p', '', 'discovery-seed muted');
    const unheard = button('Play unheard finds', async () => {
      await refresh();
      const songs = tracks.filter(track => track.discovered_on && !track.plays);
      if (!songs.length) return toast('You have played all your finds. Discover a fresh batch when you are ready.');
      playMix(songs);
    });
    const toggle = button('', async () => {
      daily = await api('discovery', 'PATCH', {enabled: !daily.enabled});
      updateDaily();
    });
    function updateDaily() {
      if (lastSearch?.review && lastSearch.revision !== daily?.revision) clearResults(results);
      updateResultActions();
      updateSound();
      const config = daily.settings || {};
      const styles = daily.sound?.length && config.profile_mode !== 'off' &&
        config.profile_guide ? 'Your sound' : config.focus;
      const request = daily.manual;
      const fromSong = daily.seed && ['queued', 'running'].includes(request?.status);
      const names = config.picks || [];
      tasteText.replaceChildren(node('strong','Music taste'), node('small',
        names.length ? names.join(' · ') : config.profile_guide || !styles ? 'Choose genres and artists' : styles));
      direction.textContent = (fromSong ? 'From this song' : discoveryModes[config.mode] || 'Balanced')
        + (config.exclude_anime ? ' · Anime excluded' : '')
        + (config.studio_only !== false ? ' · Studio only' : '');
      const size = daily.batch_size || 5;
      explanation.textContent = `Discover Now saves up to ${size} ${size === 1 ? 'song' : 'songs'}. Review suggestions to choose each one.`;
      const unheardCount = tracks.filter(track => track.discovered_on && !track.plays).length;
      unheard.hidden = !unheardCount;
      unheard.textContent = 'Play ' + unheardCount + ' new';
      unheard.prepend(icon('play'));
      unheard.setAttribute('aria-label', 'Play unheard finds');
      seedSummary.hidden = !daily.seed;
      seedSummary.textContent = daily.seed ? `${fromSong ? 'Starting with' : 'Last song-based batch'}: ${daily.seed.title} · ${daily.seed.artist}` : '';
      status.textContent = daily.enabled
        ? `${daily.added} of ${daily.limit} saved today` : 'Automatic downloads off';
      toggle.setAttribute('aria-label', daily.enabled ? 'Pause daily discovery' : 'Enable daily discovery');
      toggle.setAttribute('aria-pressed', daily.enabled);
      toggle.title = toggle.getAttribute('aria-label');
      run.disabled = ['queued', 'running'].includes(request?.status);
      stop.hidden = !run.disabled;
      if (run.disabled) {
        runStatus.textContent = (request.status === 'running' ? 'Looking for music…' : 'Queued…') +
          ` ${request.added} of ${daily.batch_size || 5} saved in this batch.`;
      } else {
        const saved = ['done','cancelled','failed'].includes(request?.status) ? `${request.added} ${request.added === 1 ? 'song' : 'songs'} saved. ` : '';
        runStatus.textContent = saved + (request?.message || '');
      }
    }
    const explanation = node('small');
    if (daily) {
      const actions = node('div', undefined, 'actions');
      actions.classList.add('discovery-actions');
      run.setAttribute('aria-description', 'Downloads a batch with the current settings');
      actions.append(run, stop, review);
      const finds = node('div', undefined, 'actions finds-actions');
      const openFinds = button('Daily Finds', () => navigate('finds'), 'finds-link', 'View Daily Finds');
      openFinds.append(icon('arrow'));
      finds.append(openFinds, unheard);
      const configure = node('div', undefined, 'actions discovery-links');
      configure.append(button('Exclusions', discoveryExclusions, 'quiet'), button('How it works', discoveryHelp, 'quiet'));
      const automatic = node('div', undefined, 'auto-row');
      const autoCaption = node('div');
      autoCaption.append(node('strong','Daily discovery'),status);
      automatic.append(autoCaption, toggle);
      const online = node('div', undefined, 'discovery-title');
      const settings = button('Discovery settings', discoverySettings, 'icon-only settings-link', 'Discovery settings');
      settings.prepend(icon('settings'));
      online.append(node('strong', 'Online discovery'), settings);
      controls.append(online, taste, direction, seedSummary, actions, explanation, runStatus, finds, automatic, configure);
      updateDaily();
      updateDailyControls = updateDaily;
      $('body').append(controls);
    }
    $('search-dock').hidden = false;
    $('search-dock').append(search);
    search.classList.add('discovery-search');
    search.querySelector('input').setAttribute('enterkeyhint', 'search');
    $('body').prepend(results);
    search.querySelector('input').maxLength = 2000;
    if (lastSearch && (!lastSearch.review || lastSearch.revision === daily?.revision)) {
      search.querySelector('input').value = lastSearch.query || '';
      displayResults(results, lastSearch);
    }
    else lastSearch = null;
    syncSearch();
    return;
  }
  const collection = playlist ? playlist.tracks.map(trackById).filter(Boolean) : (view === 'library' ? mixTracks(activeMix) : tracks).filter(track => {
    if (view === 'liked') return track.liked;
    if (view === 'finds') return track.discovered_on && (findsFilter === 'all'
      || (findsFilter === 'unheard' ? !track.plays : track.liked));
    return true;
  });
  const artistCount = new Set(collection.map(t => t.artist)).size;
  $('summary').textContent = collection.length + (collection.length === 1 ? ' song' : ' songs')
    + ' · ' + artistCount + (artistCount === 1 ? ' artist' : ' artists');
  const toolbar = node('div', undefined, 'toolbar');
  if (view === 'finds') {
    const findChoice = node('select'); findChoice.setAttribute('aria-label', 'Filter Daily Finds');
    for (const [value, text] of [['all','All finds'], ['unheard','Not played yet'], ['liked','Liked finds']]) {
      const option = node('option', text); option.value = value; findChoice.append(option);
    }
    findChoice.value = findsFilter;
    findChoice.onchange = () => { findsFilter = findChoice.value; selected.clear(); render(); };
    toolbar.append(findChoice);
  }
  let groupFilter = null;
  if (view === 'library' && tracks.length) {
    const currentMix = mixes.find(mix => mix[0] === activeMix);
    if (currentMix) $('heading').textContent = currentMix[1];
    heroActions.hidden = false;
    const picker = button(currentMix ? 'Switch mix' : 'Your mixes', chooseLibraryMix, 'hero-action');
    picker.setAttribute('aria-haspopup', 'dialog');
    picker.prepend(icon('spark'));
    picker.append(icon('arrow'));
    heroActions.append(picker);
    if (currentMix) heroActions.append(iconButton('close', () => {
      activeMix = browseGroup = '';
      sortOrder = 'default';
      render();
    }, 'Clear mix', 'hero-clear'));
    const browse = node('div', undefined, 'actions browse-modes');
    for (const [key, label] of [['songs', 'Songs'], ['artist', 'Artists'], ['album', 'Albums'], ['genre', 'Genres']]) {
      const choice = button(label, () => {
        browseBy = key;
        browseGroup = '';
        render();
      }, browseBy === key ? 'primary' : undefined);
      choice.setAttribute('aria-pressed', browseBy === key);
      browse.append(choice);
    }
    $('body').append(browse);
    if (browseBy !== 'songs') {
      const groups = new Map();
      for (const track of collection) {
        const label = track[browseBy].trim() || (browseBy === 'genre' ? 'Untagged' : 'Unknown ' + browseBy);
        const owner = browseBy === 'album' && track.album ? ' · ' + track.artist : '';
        const id = (label + owner).toLocaleLowerCase();
        if (!groups.has(id)) groups.set(id, {name: label + owner, tracks: new Set()});
        groups.get(id).tracks.add(track.id);
      }
      const picker = node('select');
      picker.setAttribute('aria-label', 'Choose ' + browseBy);
      picker.append(node('option', 'All ' + (browseBy === 'genre' ? 'genres' : browseBy + 's')));
      picker.options[0].value = '';
      for (const [id, group] of [...groups].sort((a, b) => trackOrder.compare(a[1].name, b[1].name))) {
        const option = node('option', group.name + ' (' + group.tracks.size + ')');
        option.value = id;
        picker.append(option);
      }
      if (!groups.has(browseGroup)) browseGroup = '';
      picker.value = browseGroup;
      groupFilter = groups.get(browseGroup)?.tracks || null;
      picker.onchange = () => { browseGroup = picker.value; render(); };
      toolbar.append(picker);
    }
  }
  const input = node('input');
  input.type = 'search';
  input.placeholder = playlist ? 'Search this playlist' : view === 'liked' ? 'Search liked songs' : 'Search your music';
  input.autocomplete = 'off';
  input.setAttribute('enterkeyhint', 'search');
  input.setAttribute('aria-label', 'Filter songs');
  input.value = filter;
  const searchField = node('div', undefined, 'search-field');
  // A sticky search can start hundreds of songs into the library. Always
  // show the best hits first and restore the loaded page when clearing it.
  let focusTop;
  input.onfocus = () => { if (!filter) focusTop = window.scrollY; };
  function filterSongs(value) {
    if (!filter && value) {
      const top = document.body.classList.contains('keyboard-search') ? focusTop ?? window.scrollY : window.scrollY;
      beforeSongSearch = {page: libraryPage, top};
    }
    const restore = !value && beforeSongSearch;
    if (restore) {
      libraryPage = restore.page;
      beforeSongSearch = null;
    }
    filter = value;
    if (input.value !== value) input.value = value;
    renderList();
    const top = restore && libraryPage === restore.page ? restore.top : 0;
    window.scrollTo({top, behavior:'instant'});
    if (!value) focusTop = top;
  }
  const clearSearch = iconButton('close', () => {
    const returnToList = beforeSongSearch?.top > 0;
    if (returnToList) finishSearch();
    filterSongs('');
    if (!returnToList) input.focus({preventScroll:true});
  }, 'Clear search');
  const online = button('Discover', () => discoverQuery(input.value), 'look-online', 'Discover this search online');
  online.prepend(icon('compass'));
  searchField.append(icon('search'), input, clearSearch, online);
  $('search-dock').append(searchField);
  $('search-dock').hidden = false;
  const sort = node('select');
  sort.setAttribute('aria-label', 'Sort songs');
  for (const [value, label] of [
    ['default', playlist ? 'Original' : activeMix === 'favourites' ? 'Top liked'
      : activeMix === 'rediscover' ? 'Oldest' : 'Newest'],
    ['newest', 'Newest'], ['recent', 'Recent'], ['plays', 'Most plays'],
    ['title', 'Title'], ['artist', 'Artist']
  ]) {
    const option = node('option', label);
    option.value = value;
    sort.append(option);
  }
  const baseOrder = sort.options[0].textContent;
  sort.value = sortOrder;
  const comparators = {
    newest: (a, b) => b.created - a.created,
    recent: (a, b) => (b.last_played || 0) - (a.last_played || 0),
    plays: (a, b) => b.plays - a.plays,
    title: (a, b) => trackOrder.compare(a.title, b.title),
    artist: (a, b) => trackOrder.compare(a.artist, b.artist) || trackOrder.compare(a.title, b.title)
  };
  const playAll = button('Play all', () => {
    if (!shown.length) return;
    if (filter.trim() && shown.length === 1) {
      const continuation = collection.filter(track => !versionsByTrack.has(track.id) || track === shown[0]);
      return playSearch(shown, 0, continuation);
    }
    playMix(shown);
  }, 'primary');
  playAll.replaceChildren(icon('play'),node('span','Play all'));
  playAll.setAttribute('aria-label','Play all');
  const shuffleAll = button('Shuffle play', () => {
    if (!shown.length) return;
    const shuffled = [...shown];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    if (filter.trim() && shown.length === 1) {
      const continuation = collection.filter(track => !versionsByTrack.has(track.id) || track === shown[0]);
      return playSearch(shown, 0, continuation);
    }
    playMix(shuffled);
  });
  const selectSongs = button('Select songs', () => {
    selecting = true;
    selected.clear();
    render();
  });
  for (const [control, symbol, label] of [[shuffleAll, 'shuffle', 'Shuffle play'], [selectSongs, 'select', 'Select songs']]) {
    control.setAttribute('aria-label', label);
    control.title = label;
    control.classList.add('compact-action');
    control.replaceChildren(icon(symbol), node('span', label, 'action-label'));
  }
  const selectionBar = node('div', undefined, 'selection-bar');
  const resultsCount = node('div', undefined, 'results-count');
  resultsCount.setAttribute('role', 'status');
  resultsCount.setAttribute('aria-atomic', 'true');
  const list = node('div',undefined,'song-list');
  let shown = [];
  let versionsByTrack = new Map();
  const pages = node('div', undefined, 'library-pages');
  const pageCount = node('span', '', 'muted'); pageCount.setAttribute('role', 'status');
  const more = button('Show more songs', () => {
    const from = Math.min(libraryPage.limit, shown.length);
    libraryPage.limit += 150;
    appendRows(from, Math.min(libraryPage.limit, shown.length));
    updatePages();
    saveBrowsing();
    if (more.hidden && document.activeElement === more) list.children[from]?.querySelector('button')?.focus({preventScroll: true});
  });
  pages.append(pageCount, more);
  function updatePages() {
    const visible = Math.min(libraryPage.limit, shown.length);
    pages.hidden = shown.length <= 150;
    pageCount.textContent = `Showing ${visible} of ${shown.length} songs`;
    more.hidden = visible >= shown.length;
    more.textContent = `Show ${Math.min(150, shown.length - visible)} more songs`;
  }
  function appendRows(from, to) {
    // Button callbacks run in a microtask. Capture this render's ordering even
    // if Clear or a library refresh immediately replaces the search results.
    const displayed = shown, fromSearch = filter.trim() || groupFilter;
    const visibleIds = new Set(displayed.map(track => track.id));
    const continuation = versionsByTrack.size ? collection.filter(track => !versionsByTrack.has(track.id)
      || visibleIds.has(track.id)) : collection;
    const fragment = document.createDocumentFragment();
    for (let index = from; index < to; index++) {
      const track = shown[index], item = row(track, () => {
        if (selecting) item.querySelector('input').click();
        else if (track.id === current) toggle();
        else if (fromSearch) playSearch(displayed, index, continuation);
        else start(displayed, index);
      });
      const versions = versionsByTrack.get(track.id);
      if (versions) {
        const open = button(versions.length + ' versions', () => showSongVersions(track, versions, displayed, continuation),
          'song-versions', 'Show versions of ' + playerTitle(track));
        item.querySelector('.actions').prepend(open);
      }
      if (selecting) {
        item.classList.add('selectable');
        item.querySelector('.song').setAttribute('aria-label', 'Toggle selection for ' + track.title);
        const check = node('input'); check.type = 'checkbox'; check.checked = selected.has(track.id);
        check.setAttribute('aria-label', 'Select ' + track.title);
        check.onchange = () => { if (check.checked) selected.add(track.id); else selected.delete(track.id); updateSelection(); };
        item.prepend(check);
      }
      if (track.id === current && !selecting) updateSongButton(item, track);
      fragment.append(item);
    }
    list.append(fragment);
  }
  function updateSelection() {
    selectionBar.replaceChildren();
    selectionBar.hidden = !selecting;
    if (!selecting) return;
    const ids = [...selected];
    const options = node('div', undefined, 'selection-options');
    const counter = node('strong', ids.length + ' selected');
    counter.setAttribute('role','status');
    const done = button('Done', () => { selecting = false; selected.clear(); render(); }, 'primary', 'Done selecting');
    options.append(counter, button('All', () => {
      shown.forEach(t => selected.add(t.id));
      renderList();
    }, 'quiet', 'Select matching'), button('Clear', () => { selected.clear(); renderList(); }, 'quiet', 'Clear selection'), done);
    const actions = [
      button('Play next', () => addToQueue(ids, true)),
      button('Queue', () => addToQueue(ids), '', 'Queue selected'),
      button('Playlist', () => choosePlaylist(ids), '', 'Add to playlist')
    ];
    if (playlist && !smartList) actions.push(button('Remove', async () => {
      await api('playlists/' + playlist.id, 'PATCH', {
        tracks: playlist.tracks.filter(id => !selected.has(id)), expected_tracks: playlist.tracks
      });
      selected.clear();
      await refresh();
      toast('Songs removed from this playlist');
    }, 'danger', 'Remove from playlist'));
    for (const action of actions) action.disabled = !ids.length;
    selectionBar.append(options, ...actions);
  }
  function renderList() {
    clearSearch.hidden = !filter;
    document.body.classList.toggle('is-filtering', !!filter.trim());
    const ranking = filter.trim() && view === 'library' && !activeMix;
    if (!ranking && baseOrder === 'Newest' && sortOrder === 'newest') {
      sort.value = sortOrder = 'default';
    }
    const pageKey = JSON.stringify([view, filter, sortOrder, activeMix, browseBy, browseGroup, findsFilter]);
    if (libraryPage.key !== pageKey) libraryPage = {key: pageKey, limit: 150};
    const phrase = searchWords(filter);
    const words = phrase ? phrase.split(' ') : [];
    const literal = !phrase && filter.trim() ? normaliseSearch(filter.trim()) : '';
    shown = collection.filter(track => {
      if (groupFilter && !groupFilter.has(track.id)) return false;
      if (!filter.trim()) return true;
      if (literal) return [track.title, track.artist, track.album, track.genre]
        .some(value => value && normaliseSearch(value).includes(literal));
      const {credit} = searchIndex(track);
      return words.every(word => credit.includes(word));
    });
    online.hidden = !filter.trim() || !shown.length || selecting;
    searchField.classList.toggle('offers-online',!online.hidden);
    if (copyPanel) copyPanel.hidden = !!filter.trim() || selecting;
    sort.options[0].textContent = ranking ? 'Best match' : baseOrder;
    sort.options[1].hidden = !ranking && baseOrder === 'Newest';
    if (comparators[sortOrder]) shown.sort(comparators[sortOrder]);
    else if (ranking && phrase) {
      // Score once per result. Stable buckets keep the library order on ties.
      const buckets = [[],[],[],[],[],[],[]];
      for (const track of shown) {
        const {title, artist, names} = searchIndex(track);
        const score = title === phrase ? 0 : artist === phrase ? 1
          : title.startsWith(phrase) ? 2 : artist.startsWith(phrase) ? 3
          : words.every(word => names.some(name => name.startsWith(word))) ? 4
          : words.every(word => title.includes(word) || artist.includes(word)) ? 5 : 6;
        buckets[score].push(track);
      }
      shown = buckets.flat();
    }
    versionsByTrack = new Map();
    if (ranking && !selecting) shown = groupSearchVersions(shown, versionsByTrack);
    playAll.disabled = !shown.length;
    shuffleAll.disabled = !shown.length;
    const count = shown.length + (shown.length === 1 ? ' song' : ' songs');
    const duration = totalTime(shown.reduce((sum,t) => sum + (t.duration || 0),0));
    const order = sort.options[sort.selectedIndex].textContent;
    resultsCount.replaceChildren(node('strong',count), node('small',duration + ' · ' + order));
    sort.title = 'Sort songs · ' + order;
    tools.classList.toggle('no-matches', !shown.length);
    updateSelection();
    list.replaceChildren();
    appendRows(0, Math.min(libraryPage.limit, shown.length));
    updatePages();
    saveBrowsing();
    if (!shown.length && !(playlist?.copy_info && !filter.trim())) {
      const empty = node('div', undefined, 'empty');
      empty.append(node('strong', filter || activeMix || groupFilter ? 'No matching songs' : 'No songs yet'));
      if (filter || activeMix || groupFilter) empty.append(node('p', filter.trim() ? 'Try another song or artist.' : 'Try another mix or change your filters.'));
      else if (view === 'liked') empty.append(node('p', 'Tap the heart beside any song to keep your favourites here.'), button('Browse your library', () => navigate('library')));
      else if (smartList) {
        empty.firstChild.textContent = 'No matches yet';
        empty.append(node('p', 'Songs will appear here as they match your rules.'), button('Change rules', () => smartEditor(smartList)));
      }
      else if (playlist) empty.append(node('p', 'Add saved songs from their options menu or select several in your library.'), button('Browse your library', () => navigate('library')));
      else if (view === 'finds') {
        empty.firstChild.textContent = findsFilter === 'unheard' ? 'All caught up' : findsFilter === 'liked' ? 'No liked finds yet' : 'No finds yet';
        empty.append(node('p', findsFilter === 'unheard' ? 'New discoveries will appear here until you play them.'
          : findsFilter === 'liked' ? 'Like a discovery to keep it in this view.' : 'Songs saved by discovery will appear here.'));
        if (findsFilter !== 'all') empty.append(button('Show all finds', () => { findsFilter = 'all'; render(); }));
        empty.append(button('Back to Discover', () => navigate('discover')));
      }
      else empty.append(node('p', 'Start with music on your phone, a shared link or a Muso backup.'), button('Add music', addMusic, 'primary'), button('Explore Discover', () => navigate('discover')));
      if (filter || activeMix || groupFilter) empty.append(button('Reset filters', () => {
        beforeSongSearch = null;
        filter = activeMix = browseGroup = '';
        if (view === 'finds') findsFilter = 'all';
        render();
      }));
      if (filter.trim()) empty.append(button('Search online', () => discoverQuery(filter),'primary'));
      list.append(empty);
    }
  }
  input.oninput = () => filterSongs(input.value);
  input.onkeydown = event => {
    if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); input.blur(); }
  };
  sort.onchange = () => { sortOrder = sort.value; renderList(); };
  const sorting = node('div',undefined,'sort-picker');
  sorting.append(icon('sort'),sort);
  const collectionActions = node('div', undefined, 'actions collection-actions');
  if (!selecting) collectionActions.append(sorting, selectSongs, shuffleAll, playAll);
  if (playlist) {
    heroActions.hidden = false;
    const edit = smartList ? button('Rules', () => smartEditor(smartList), 'hero-action', 'Edit rules')
      : button('Edit', () => managePlaylist(playlist), 'hero-action', 'Edit ' + playlist.name);
    edit.prepend(icon('pencil'));
    const enqueue = button('Queue', () => addToQueue(playlist.tracks), 'hero-action', 'Queue playlist');
    enqueue.prepend(icon('queueEnd'));
    enqueue.disabled = !playlist.tracks.length;
    heroActions.append(edit, enqueue);
  }
  const tools = node('div', undefined, 'collection-tools');
  if (toolbar.childElementCount) tools.append(toolbar);
  tools.append(resultsCount,collectionActions);
  const copyPanel = playlist?.copy_info ? copyBanner(playlist) : null;
  if (copyPanel) {
    $('body').append(copyPanel);
    if (!playlist.tracks.length) {
      tools.hidden=true;
      $('search-dock').hidden=true;
      $('summary').textContent=playlist.copy_info.total+' songs in your list';
      if (playlist.copy_info.missing) {
        const overview=node('div',undefined,'copy-overview');
        $('body').append(overview);
        showUnmatchedPlaylist(overview,playlist.id);
      }
    }
  }
  $('body').append(tools, selectionBar, list, pages);
  if (view === 'library' && !tracks.length) {
    tools.hidden = true;
    $('heading').textContent = 'Your library';
    $('summary').textContent = 'Saved music plays offline.';
  }
  renderList();
}

// Keep the in-app surfaces in sync with the Android session. The seed is a
// 32-bit hash of the local id. Neither the title nor a file path leaves the app.
const playerPalettes = [
  ['#653456','#ffcca4'], ['#184d53','#8df3dc'], ['#50396e','#ecc6ff'], ['#343e68','#ffceb8'],
  ['#164941','#c3f8ac'], ['#652740','#ffbf98'], ['#21396b','#b3e7ff'], ['#59364a','#ffdbac']
];
function artKey(id) {
  let key = 0;
  for (let i = 0; i < id.length; i++) key = (Math.imul(key,31) + id.charCodeAt(i)) | 0;
  return key >>> 0;
}
function searchWords(text) {
  return normaliseSearch(text).replace(/[’']/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function artistCredit(artist) {
  return artist.trim().replace(/\s+(?:[-–—]\s*topic|official)$|vevo$/i, '').trim();
}

// Library refreshes replace track objects. Reuse the same folded text for
// matching, ranking and grouping while someone types, then let it go with the track.
const indexedSearch = new WeakMap();
function searchIndex(track) {
  let entry = indexedSearch.get(track);
  if (!entry) {
    const title = searchWords(playerTitle(track));
    const artist = searchWords(track.artist);
    const credit = [title, artist, searchWords(track.album || ''), searchWords(track.genre || ''), searchWords(track.title)].join(' ');
    const primaryArtist = searchWords(artistCredit(track.artist));
    const versionKey = primaryArtist && title && !['unknown artist', 'various artists', 'youtube'].includes(primaryArtist)
      ? JSON.stringify([primaryArtist, title]) : track.id;
    entry = {title, artist, credit, names: (title + ' ' + artist).split(' '), versionKey};
    indexedSearch.set(track, entry);
  }
  return entry;
}

function groupSearchVersions(matches, byTrack) {
  const groups = new Map();
  for (const track of matches) {
    const key = searchIndex(track).versionKey;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(track);
  }
  return [...groups.values()].map(group => {
    const primary = group.find(track => track.id === current) || group.find(track => track.liked) || group[0];
    if (group.length > 1) for (const track of group) byTrack.set(track.id, group);
    return primary;
  });
}

function showSongVersions(track, versions, displayed, continuation) {
  const rows = node('div', undefined, 'stack');
  for (const version of versions) {
    rows.append(row(version, () => {
      const matches = displayed.map(song => song.id === track.id ? version : song);
      dialog.close();
      playSearch(matches, matches.indexOf(version), continuation.filter(song => song.id !== track.id || song === version));
    }));
  }
  modal(playerTitle(track) + ' · Versions', rows);
}

function playerTitle(track) {
  const title = track?.title?.trim() || '';
  const artist = artistCredit(track?.artist || '');
  // Remove a repeated artist credit from display. Keep edition labels.
  const parts = title.split(/\s+[-–—|·]\s+/);
  const credit = searchWords(artist);
  if (credit && parts.length > 1 && searchWords(parts[0]) === credit) parts.shift();
  if (credit && parts.length > 1 && searchWords(parts.at(-1)) === credit) parts.pop();
  const clean = parts.join(' - ');
  return clean.replace(/(?:\s*[\[(](?:(?:official\s+)?(?:music\s+video|video|audio|lyric[s]? video)|(?:4k|hd)(?:\s+(?:upgrade|remaster(?:ed)?))?)[\])])+\s*$/i,'').trim() || clean;
}

function playerArt(element, track) {
  const id = track?.id || '';
  if (element.dataset.coverId === id) return;
  if (!native) coverArt(element, track);
  else {
    element.dataset.coverId = id;
    element.replaceChildren();
    element.style.setProperty('--sleeve','var(--horizon-' + (artKey(id) & 7) + ')');
    element.classList.remove('embedded');
    element.setAttribute('aria-hidden','true');
  }
  const root = document.documentElement;
  if (!id) {
    root.classList.remove('illustrated-player');
    for (const name of ['--scene','--scene-tone','--scene-accent']) root.style.removeProperty(name);
    return;
  }
  const key = artKey(id);
  const url = '/art/' + key.toString(16);
  const [tone,accent] = playerPalettes[key & 7];
  root.style.setProperty('--scene-tone', tone);
  root.style.setProperty('--scene-accent', accent);
  root.style.setProperty('--scene', native ? 'url("' + url + '")' : 'var(--horizon-' + (key & 7) + ')');
  root.classList.add('illustrated-player');
  if (!native) return;
  const image = node('img');
  image.alt = '';
  image.decoding = 'async';
  image.onload = () => { if (image.parentNode === element) element.classList.add('embedded'); };
  image.onerror = () => image.remove();
  image.src = url;
  element.append(image);
}

const missingCovers = new Set();
function coverArt(element, track) {
  const id = track?.id || '';
  if (element.dataset.coverId === id) return;
  element.dataset.coverId = id;
  element.classList.remove('embedded');
  element.style.setProperty('--sleeve', 'var(--horizon-' + (artKey(id) & 7) + ')');
  element.textContent = '';
  element.setAttribute('aria-hidden', 'true');
  if (!id || track.source !== 'local' || missingCovers.has(id) || !/^[a-zA-Z0-9_-]+$/.test(id)
      || (track.codec && !['mp3','m4a','flac','wav'].includes(track.codec))) return;
  const image = node('img');
  image.alt = ''; image.decoding = 'async';
  image.loading = element.id ? 'eager' : 'lazy';
  image.onload = () => { if (image.parentElement === element) element.classList.add('embedded'); };
  image.onerror = () => {
    if (missingCovers.size >= 2500) missingCovers.delete(missingCovers.values().next().value);
    missingCovers.add(id); image.remove();
  };
  image.src = '/static/cover-' + id + '.img';
  element.append(image);
}

function matchText(tag, value, terms) {
  if (!terms.length) return node(tag, value);
  // Highlight words in their original spelling. Offsets in folded text
  // don't map to the source when a name contains accents or ligatures.
  const el = node(tag);
  let end = 0;
  for (const match of value.matchAll(/[\p{L}\p{M}\p{N}’']+/gu)) {
    const word = searchWords(match[0]);
    if (!terms.some(term => word.includes(term))) continue;
    el.append(value.slice(end, match.index), node('mark', match[0]));
    end = match.index + match[0].length;
  }
  el.append(value.slice(end));
  return el;
}

function row(track, play) {
  const item = node('div', undefined, 'track');
  item.dataset.trackId = track.id;
  item.classList.toggle('playing', current === track.id);
  const song = button('', play, 'song', 'Play ' + track.title);
  song.setAttribute('aria-description', track.artist + (track.duration ? ' · ' + time(track.duration) : ''));
  const caption = node('span');
  const title = playerTitle(track) || track.title;
  const terms = selecting ? [] : searchWords(filter).split(' ').filter(Boolean);
  const detail = [track.artist];
  const missing = terms.length ? terms.filter(term => !searchIndex(track).title.includes(term) && !searchIndex(track).artist.includes(term)) : [];
  for (const field of ['album','genre']) {
    if (track[field] && (view === 'library' && browseBy === field || missing.some(term => searchWords(track[field]).includes(term)))) {
      detail.push(track[field]);
    }
  }
  const subtitle = matchText('small',detail.join(' · '),terms);
  if (track.duration) subtitle.append(' · ' + time(track.duration));
  if (view === 'finds') subtitle.append(' · ' + track.discovered_on);
  caption.append(matchText('strong', title, terms), subtitle);
  const cover = node('span', '', 'cover');
  coverArt(cover, track);
  song.append(cover, caption);
  const actions = node('div', undefined, 'actions');
  const like = iconButton('heart', async () => {
    await api('tracks/' + track.id, 'PATCH', {liked: !track.liked});
    await refresh({prune:false});
  }, track.liked ? 'Unlike ' + track.title : 'Like ' + track.title, 'icon' + (track.liked ? ' on' : ''));
  like.setAttribute('aria-pressed', Boolean(track.liked));
  like.classList.add('like-button');
  actions.append(like, iconButton('more', () => trackMenu(track), 'Options for ' + track.title));
  item.append(song, actions);
  return item;
}

function findStudio(track) {
  if (!track) return toast('This song is no longer saved');
  const artist = track.artist.replace(/\s*(?:- Topic|VEVO)$/i, '').trim();
  const title = track.title.replace(/\s*[\[(](?=[^)\]]*(?:official|video|lyrics?|visuali[sz]er|remix|live|cover|slowed|sped up))[^)\]]*[\])]/gi, '')
    .replace(/\s*(?:official (?:music )?(?:video|audio)|music video|lyrics?)\s*$/i, '').trim();
  const query = (title.toLowerCase().includes(artist.toLowerCase()) ? title : title + ' ' + artist).slice(0,160);
  const results = node('div', undefined, 'studio-results');
  const request = {replacement:track};
  const field = form('Find studio audio', 'Song and artist', 'Search', value => searchInto(value, results, request), query);
  field.querySelector('input').maxLength = 160;
  const summary = node('div', undefined, 'current-recording');
  summary.append(node('small', 'Current recording'), node('strong', track.title),
    node('span', track.artist + (track.duration ? ' · ' + time(track.duration) : '')));
  if (modal('Find studio version', summary, node('p', 'Check the artist and duration. Your likes, plays, edits and playlists stay with this song. You can undo the swap.', 'muted'),
      field, results) && query.trim()) searchInto(query, results, request);
}

async function replaceRecording(track, result) {
  if (!confirm('Replace the audio for “' + track.title + '” with “' + result.title + '” by ' + result.artist + '? You can undo this in Song options.')) return;
  await api('import', 'POST', {url:result.url, title:track.title, replace_id:track.id, current_url:track.source_url});
  dialog.close();
  toast('Checking the new recording · See Imports for progress');
  await poll();
}

async function resolveRecording(track, choice) {
  const undo = choice === 'undo';
  if (!confirm(undo ? 'Restore the previous audio and remove the replacement?' : 'Keep this recording and remove the previous audio from your phone?')) return;
  await api('tracks/' + track.id + '/recording', 'POST', {choice, current_url:track.source_url});
  dialog.close();
  await refresh();
  await poll();
  toast(undo ? 'Previous recording restored' : 'Replacement kept');
}

function trackMenu(track) {
  const options = node('div', undefined, 'stack track-options');
  const credit = node('div', undefined, 'track-credit');
  const art = node('span', '', 'cover'); coverArt(art, track);
  credit.append(art, node('div', [track.artist, track.album, track.genre].filter(Boolean).join(' · ')));
  options.append(credit);
  if (track.codec) {
    const quality = track.codec.toUpperCase() + (track.bitrate ? ` · ~${track.bitrate} kbps` : '');
    options.append(node('small', quality + ' · Saved audio', 'muted'));
  }
  options.append(button('Play next', () => {
    addToQueue([track.id], true);
    dialog.close();
  }), button('Add to end of queue', () => {
    addToQueue([track.id]);
    dialog.close();
  }));
  options.append(button('Loop this song', () => {
    setRepeat(2);
    if (current !== track.id) playTrack(track.id);
    else if (audio.paused) toggle();
    dialog.close();
  }), button('Add to playlist…', () => choosePlaylist(track)));
  const openPlaylist = playlists.find(item => item.id === view && item.tracks.includes(track.id));
  if (openPlaylist) options.append(button('Remove from this playlist', async () => {
    await api('playlists/' + openPlaylist.id, 'PATCH', {
      tracks: openPlaylist.tracks.filter(id => id !== track.id), expected_tracks: openPlaylist.tracks
    });
    dialog.close();
    await refresh();
  }));
  const browse = node('div', undefined, 'actions music-shortcuts');
  for (const key of ['artist', 'album']) {
    if (!track[key]?.trim()) continue;
    browse.append(button('Go to ' + key, () => {
      browseBy = key;
      browseGroup = (track[key].trim() + (key === 'album' ? ' · ' + track.artist : '')).toLocaleLowerCase();
      dialog.close(); navigate('library');
    }));
  }
  if (browse.children.length) options.append(browse);
  options.append(button('Instant mix from this song', () => instantMix(track.id)));
  if (track.can_undo_audio) {
    options.append(node('small', 'Both recordings are on this device. Keep one to free up space.', 'muted'),
      button('Undo replacement', () => resolveRecording(track, 'undo')),
      button('Keep replacement', () => resolveRecording(track, 'keep')));
  } else if (['youtube','soundcloud'].includes(track.source)) {
    options.append(button('Find studio version', () => findStudio(track)));
  }
  options.append(button(`Discover from this song · up to ${daily?.batch_size || 5}`, async () => {
    daily = await api('discovery/run', 'POST', {seed_id: track.id});
    lastSearch = null;
    dialog.close(); navigate('discover');
  }));
  options.append(button('Edit details', () => {
    const edit = node('form', undefined, 'stack');
    const fields = {};
    for (const key of ['title','artist','album','genre']) {
      const label = node('label', key[0].toUpperCase() + key.slice(1));
      const input = node('input');
      input.required = key === 'title' || key === 'artist';
      input.maxLength = input.required ? 300 : 150;
      input.value = track[key] || '';
      label.append(input);
      fields[key] = input;
      edit.append(label);
    }
    const commit = node('button','Save','primary');
    edit.append(commit);
    const dirty = () => Object.entries(fields).some(([key, field]) => field.value !== (track[key] || ''));
    edit.onsubmit = async event => {
      event.preventDefault();
      if (commit.disabled) return;
      commit.disabled = true;
      try {
        await api('tracks/' + track.id, 'PATCH', Object.fromEntries(
          Object.entries(fields).map(([key, input]) => [key, input.value])
        ));
        dismissGuard = null;
        dialog.close();
        await refresh();
      } catch (error) { toast(error.message); }
      finally { commit.disabled = false; }
    };
    if (modal('Edit song', edit)) dismissGuard = () => !commit.disabled && (!dirty() || confirm('Discard unsaved song details?'));
  }));
  const management = node('details', undefined, 'song-management');
  const more = node('summary','Manage song');
  more.prepend(icon('settings'));
  more.append(icon('arrow'));
  const edit = options.lastElementChild;
  management.append(more, edit);
  options.append(management);
  if (track.discovered_on) {
    management.append(node('p', track.discovery_reason || 'Found by an earlier discovery batch using your library.', 'discovery-reason'));
  }
  {
    const reject = async kind => {
      await api('tracks/' + track.id + '/discovery-feedback', 'POST', {kind});
      dialog.close();
      toast(kind === 'artist' ? 'Artist excluded from future discovery' : 'Song excluded from future discovery');
    };
    management.append(button('Skip this song in discovery', () => reject('song')));
    management.append(button('Skip this artist in discovery', () => reject('artist')));
  }
  management.append(button('Delete from library', async () => {
    if (!confirm('Delete this saved audio from Muso?')) return;
    await api('tracks/' + track.id, 'DELETE');
    dialog.close();
    await refresh();
  }));
  management.lastChild.className = 'quiet danger';
  const marks = new Map([
    ['Play next','next'], ['Add to end of queue','queueEnd'], ['Loop this song','repeat'],
    ['Add to playlist…','playlist'], ['Go to artist','singer'], ['Go to album','disc'],
    ['Edit details','pencil'], ['Instant mix from this song','spark'], ['Find studio version','search'],
    ['Delete from library','remove'], ['Remove from this playlist','remove'],
    ['Keep replacement','check'], ['Undo replacement','refresh']
  ]);
  for (const control of options.querySelectorAll('button')) {
    const label = control.textContent;
    const symbol = marks.get(label) || (label.startsWith('Discover from') ? 'compass' : 'blocked');
    control.prepend(icon(symbol));
  }
  if (modal(playerTitle(track) || track.title, options)) {
    management.ontoggle = () => {
      if (management.open) management.scrollIntoView?.({block:'nearest'});
    };
  }
}

function choosePlaylist(trackOrIds) {
  const ids = [...new Set(Array.isArray(trackOrIds) ? trackOrIds : [trackOrIds.id])].filter(trackById);
  if (!ids.length) return toast('Select at least one saved song');
  const options = node('div', undefined, 'stack');
  const search = node('input'); search.type = 'search'; search.placeholder = 'Find a playlist';
  search.setAttribute('aria-label', 'Find a playlist');
  const choices = node('div', undefined, 'stack playlist-choices');
  const count = node('small', '', 'muted'); count.setAttribute('role', 'status');
  let limit = 60;
  const includedPlaylists = new Set(playlists.filter(playlist => {
    const existing = new Set(playlist.tracks); return ids.every(id => existing.has(id));
  }).map(playlist => playlist.id));
  function renderChoices() {
    const matching = matchingPlaylists(search.value).sort((a, b) => trackOrder.compare(a.name, b.name));
    choices.replaceChildren();
    count.textContent = `${matching.length} ${matching.length === 1 ? 'playlist' : 'playlists'} · ${ids.length} ${ids.length === 1 ? 'song' : 'songs'} selected`;
    for (const playlist of matching.slice(0, limit)) {
      const included = includedPlaylists.has(playlist.id);
      const label = playlist.name + (included ? ' ✓' : '');
      const choice = button('', async () => {
        choice.disabled = true;
        try {
          await api('playlists/' + playlist.id, 'PATCH', {
            tracks: [...new Set([...playlist.tracks, ...ids])], expected_tracks: playlist.tracks
          });
          dialog.close(); await refresh(); toast('Added to ' + playlist.name);
        } finally { choice.disabled = included; }
      }, 'playlist-choice', label);
      choice.append(node('strong', playlist.name), node('small', included ? 'Already added' : `${playlist.tracks.length} songs`));
      choice.disabled = included; choices.append(choice);
    }
    if (matching.length > limit) choices.append(button('Show more playlists', () => {
      limit += 60; const top = dialog.scrollTop; renderChoices(); dialog.scrollTop = top;
    }));
    if (!matching.length) choices.append(node('p', playlists.length ? 'No matching playlists. Create one below or try another name.' : 'Create your first playlist below.', 'muted'));
  }
  search.oninput = () => { limit = 60; renderChoices(); };
  search.onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); search.blur(); } };
  options.append(search, count, choices, form('New playlist name', 'New playlist name', 'Create & add', async name => {
    await api('playlists', 'POST', {name, tracks: ids});
    dialog.close();
    await refresh();
    toast('Added to ' + name);
  }));
  renderChoices();
  modal('Add to playlist', options);
}

function mixPreferences() {
  let saved;
  try { saved = JSON.parse(localStorage.getItem(mixKey)); } catch {}
  return {
    minutes: [15, 30, 45, 60, 90].includes(saved?.minutes) ? saved.minutes : 0,
    mode: ['balanced', 'favourites', 'unheard'].includes(saved?.mode) ? saved.mode : 'balanced',
    limit: [15, 30, 60].includes(saved?.limit) ? saved.limit : 30
  };
}

function playMix(mix) {
  const available = mix.map(track => trackById(track.id)).filter(Boolean);
  if (!available.length) return toast('Import some music to create a mix');
  if (native && available.length > 10000) return toast('Choose up to 10,000 songs for one queue. Use a playlist or filter to narrow it down.');
  dialog.close();
  shuffle = false;
  if (repeat === 2) repeat = 0;
  updatePlaybackModes();
  start(available, 0);
}

async function playPersonalMix() {
  await refresh({prune:false});
  playMix(MusoMix.create(tracks, mixPreferences()));
}

async function instantMix(seedId = '') {
  // Read recent native listens before making the mix. This is a local API in the APK.
  await refresh({prune:false});
  if (!tracks.length) return toast('Import some music to create an instant mix');
  const seed = trackById(seedId);
  if (seedId && !seed) return toast('That song is no longer in your library');
  let mix = [];
  const saved = mixPreferences();
  const content = node('div', undefined, 'stack instant-mix');
  const seedTitle = seed?.title.length > 60 ? seed.title.slice(0, 57) + '…' : seed?.title;
  const intro = node('p', seed ? `Starting with ${seedTitle}. Uses artist and genre matches, with room for favourites and forgotten songs.`
    : 'A fresh order for your saved music, with space between artists and fewer recent repeats.', 'muted');
  const settings = node('div', undefined, 'mix-settings');
  const mode = node('select'); mode.setAttribute('aria-label', 'Mix style');
  for (const [value, text] of [['balanced', 'Balanced'], ['favourites', 'More favourites'], ['unheard', 'More first listens']]) {
    const option = node('option', text); option.value = value; mode.append(option);
  }
  mode.value = saved.mode;
  const length = node('select'); length.setAttribute('aria-label', 'Mix length');
  for (const count of [15, 30, 60]) { const option = node('option', count + ' songs'); option.value = count; length.append(option); }
  for (const minutes of [15,30,45,60,90]) {
    const option = node('option', 'Up to ' + minutes + ' min'); option.value = 'm' + minutes; length.append(option);
  }
  length.value = saved.minutes ? 'm' + saved.minutes : String(saved.limit); settings.append(mode, length);
  const styleFilter = node('select');
  styleFilter.setAttribute('aria-label','Mix sound');
  const allSounds = node('option', 'All styles'); allSounds.value = ''; styleFilter.append(allSounds);
  if (!seed && daily?.settings?.profile_mode !== 'off') {
    for (const style of daily?.sound || []) {
      const count = tracks.filter(t => t.sound === style.id).length;
      if (!count) continue;
      const option = node('option', style.label + ' · ' + count + ' saved');
      option.value = style.id; styleFilter.append(option);
    }
    if (styleFilter.options.length > 1) {
      settings.append(styleFilter);
      if ([...styleFilter.options].some(opt => opt.value === daily.settings.profile_focus)) {
        styleFilter.value = daily.settings.profile_focus;
      }
    }
  }
  const summary = node('p', '', 'muted'); summary.setAttribute('role', 'status');
  const preview = node('ol', undefined, 'mix-preview');
  const actions = node('div', undefined, 'actions');
  actions.append(button('Play mix', () => playMix(mix), 'primary'), button('Queue mix', () => { addToQueue(mix.map(track => track.id)); dialog.close(); }),
  button('Save to playlist', () => choosePlaylist(mix.map(track => track.id))), button('Reshuffle mix', generate));
  function generate() {
    const timed = length.value.startsWith('m');
    const preferences = {mode: mode.value, limit: timed ? 60 : Number(length.value), minutes: timed ? Number(length.value.slice(1)) : 0};
    try { localStorage.setItem(mixKey, JSON.stringify(preferences)); } catch {}
    const pool = styleFilter.value ? tracks.filter(t => t.sound === styleFilter.value) : tracks;
    mix = MusoMix.create(pool, {seedId, ...preferences});
    summary.textContent = `${mix.length} ${mix.length === 1 ? 'song' : 'songs'} · ${totalTime(mix.reduce((sum, track) => sum + (track.duration || 0), 0))} · On this device`;
    if (timed) {
      summary.textContent += ' · Whole songs only';
      if (!mix.length) summary.textContent = seed ? 'The starting song needs a known length within this time. Try a song count.' : 'No songs with known lengths fit. Try a longer mix or a song count.';
    }
    for (const control of actions.children) control.disabled = !mix.length;
    preview.replaceChildren(...mix.map(track => {
      const item = node('li');
      item.title = track.title + ' · ' + track.artist;
      item.append(node('strong', track.title), node('small', track.artist + (track.duration ? ' · ' + time(track.duration) : '')));
      return item;
    }));
  }
  styleFilter.onchange = mode.onchange = length.onchange = generate;
  generate(); content.append(intro, settings, summary, actions, preview);
  modal('Instant mix', content);
}

function orderedTracks(container, ids, onChange, play, beforeChange = () => {}, page = (container.musoPage ||= {limit: 150})) {
  const rows = document.createDocumentFragment();
  let dragged = null;
  const query = normaliseSearch(page.query || '').trim();
  const words = query.split(/\s+/).filter(Boolean);
  const positions = ids.map((_, i) => i);
  const matched = query ? positions.filter(i => {
    const song = trackById(ids[i]);
    return song && MusoMix.matches(song, words);
  }) : positions;
  if (query) rows.append(node('small', matched.length ? `${matched.length} matching · Positions in the full queue` : 'No matches in the queue.'));
  matched.slice(0, page.limit).forEach(index => {
    const id = ids[index];
    const track = trackById(id);
    if (!track) return;
    const entry = node('div', undefined, 'ordered-track');
    const label = play ? button(track.title, () => play(id, index), 'ordered-title') : node('span', track.title, 'ordered-title');
    label.append(node('small', (play ? (index + 1) + ' · ' : '') + track.artist));
    const controls = node('div', undefined, 'actions');
    const move = destination => {
      if (destination === index) return;
      beforeChange();
      ids.splice(destination, 0, ids.splice(index, 1)[0]);
      page.limit = Math.max(page.limit, destination + 1);
      onChange();
    };
    const up = button('↑', () => move(index - 1), 'icon', 'Move ' + track.title + ' up');
    const down = button('↓', () => move(index + 1), 'icon', 'Move ' + track.title + ' down');
    up.disabled = index === 0;
    down.disabled = index === ids.length - 1;
    if (play && (query || index > 1)) {
      const next = iconButton('next', () => move(0), 'Play ' + track.title + ' next');
      next.disabled = !index;
      controls.append(next);
    }
    if (!query) controls.append(up, down);
    controls.append(button('✕', () => {
      beforeChange();
      ids.splice(index, 1);
      onChange();
    }, 'icon', 'Remove ' + track.title));
    entry.draggable = !query;
    entry.ondragstart = event => {
      dragged = index;
      event.dataTransfer.setData('text/plain', String(index));
      event.dataTransfer.effectAllowed = 'move';
    };
    entry.ondragend = () => { dragged = null; };
    entry.ondragover = event => { if (dragged !== null) event.preventDefault(); };
    entry.ondrop = event => {
      event.preventDefault();
      if (dragged === null || dragged === index) return;
      beforeChange();
      ids.splice(index, 0, ids.splice(dragged, 1)[0]);
      onChange();
    };
    entry.append(label, controls);
    rows.append(entry);
  });
  container.replaceChildren(rows);
  if (matched.length > 150) {
    const paging = node('div', undefined, 'library-pages');
    paging.append(node('small', `Showing ${Math.min(page.limit, matched.length)} of ${matched.length} songs`));
    if (page.limit < matched.length) paging.append(button(`Show ${Math.min(150, matched.length - page.limit)} more in this list`, () => {
      page.limit += 150;
      const top = dialog.scrollTop;
      orderedTracks(container, ids, onChange, play, beforeChange, page);
      dialog.scrollTop = top;
    }));
    container.append(paging);
  }
}

function managePlaylist(playlist) {
  const draft = [...playlist.tracks];
  const rows = node('div');
  const status = node('p', '', 'muted edit-status'); status.setAttribute('role', 'status');
  let busy = false;
  const save = form('Playlist name', 'Playlist name', 'Save playlist', async name => {
    busy = true; updateStatus();
    try {
      await api('playlists/' + playlist.id, 'PATCH', {name, tracks: draft, expected_tracks: playlist.tracks});
      dismissGuard = null; dialog.close(); sortOrder = 'default'; await refresh();
    } finally { busy = false; updateStatus(); }
  }, playlist.name);
  const name = save.querySelector('input'); name.maxLength = 80;
  const dirty = () => name.value.trim() !== playlist.name || JSON.stringify(draft) !== JSON.stringify(playlist.tracks);
  const reset = button('Undo edits', () => {
    name.value = playlist.name; draft.splice(0, draft.length, ...playlist.tracks); renderDraft();
  });
  function updateStatus() {
    const changed = dirty();
    status.textContent = `${draft.length} ${draft.length === 1 ? 'song' : 'songs'} · ${busy ? 'Saving…' : changed ? 'Unsaved changes' : 'All changes saved'}`;
    reset.disabled = busy || !changed;
    name.disabled = busy;
    rows.inert = busy;
    actions.inert = busy;
  }
  const renderDraft = () => { orderedTracks(rows, draft, renderDraft); updateStatus(); };
  name.oninput = updateStatus;
  const actions = node('div', undefined, 'actions');
  actions.append(button('Duplicate playlist', async () => {
    const suffix = ' (copy)';
    const result = await api('playlists', 'POST', {
      name: (name.value.trim() || playlist.name).slice(0, 80 - suffix.length) + suffix, tracks: draft
    });
    dialog.close();
    view = result.id;
    filter = '';
    sortOrder = 'default';
    await refresh();
  }), button('Delete playlist', async () => {
    if (!confirm('Delete this playlist? Its songs will remain in your library.')) return;
    await api('playlists/' + playlist.id, 'DELETE');
    dialog.close();
    view = 'library';
    await refresh();
  }));
  renderDraft();
  const controls = node('div', undefined, 'playlist-editor-controls'); controls.append(save, status, reset);
  if (modal('Edit playlist', controls, node('p', native ? 'Use the arrows to reorder, then save your playlist.' : 'Drag songs or use the arrows to reorder, then save your playlist.', 'muted'), rows, actions)) {
    dismissGuard = () => {
      if (busy) { toast('Saving your playlist…'); return false; }
      return !dirty() || confirm('Discard your unsaved playlist changes?');
    };
  }
}

async function importLink(url, job, title = '', video = false) {
  if (!job && playlistLink(url)) return copyPlaylist(url,true);
  const result = await api(job ? 'jobs/' + job + '/match' : 'import', 'POST', {url, title:Array.from(title).slice(0,300).join(''), ...(video ? {video_audio:true} : {})});
  dialog.close();
  navigate('imports');
  toast(result.message || 'Import queued');
}

let audioImportTimer, audioImportPolling, lastAudioImportRefresh = '';
function renderAudioImport(state) {
  const status = $('audio-import-status'), choose = $('choose-audio');
  if (!status || !choose) return;
  choose.disabled = ['choosing', 'importing'].includes(state.phase);
  const signature = JSON.stringify(state);
  if (status.dataset.state === signature) return;
  status.dataset.state = signature;
  status.replaceChildren(node('p', state.message || 'MP3, M4A, FLAC, WAV, OGG, Opus or AAC.', 'muted'));
  if (state.phase === 'importing') {
    const progress = node('progress');
    progress.max = Math.max(1, state.total || 0); progress.value = state.completed || 0;
    progress.setAttribute('aria-label', 'Audio import progress');
    status.append(progress, node('small', `${state.completed || 0} of ${state.total || 0} files · keep Muso open. You can keep listening.`));
    const stop = button(state.stopping ? 'Stopping…' : 'Stop import', async () => renderAudioImport(await native.importAudio('cancel')));
    stop.disabled = Boolean(state.stopping); status.append(stop);
  }
  if (['done', 'cancelled', 'interrupted', 'error'].includes(state.phase)) {
    status.append(node('p', `${state.saved || 0} imported · ${state.duplicates || 0} already saved.`));
    if (state.errors?.length) {
      const details = node('details'), list = node('ul');
      details.append(node('summary', `${state.errors.length} files need attention`));
      state.errors.forEach(error => list.append(node('li', error))); details.append(list); status.append(details);
    }
    status.append(button('Dismiss import result', async () => renderAudioImport(await native.importAudio('dismiss'))));
  }
}
function refreshAudioImport() {
  if (!native) return Promise.resolve(null);
  if (audioImportPolling) return audioImportPolling;
  audioImportPolling = native.importAudio('status').then(async state => {
    renderAudioImport(state);
    const signature = `${state.job}:${state.saved}`;
    if (state.saved > 0 && signature !== lastAudioImportRefresh) {
      await refresh();
      lastAudioImportRefresh = signature;
    }
    return state;
  }).finally(() => { audioImportPolling = null; });
  return audioImportPolling;
}

function addMusic() {
  clearInterval(audioImportTimer);
  const label = node('label', 'Import audio files');
  const upload = node('input');
  upload.type = 'file';
  upload.multiple = true;
  upload.accept = '.mp3,.m4a,.flac,.wav,.ogg,.opus,.aac';
  const status = node(native ? 'div' : 'p', 'MP3, M4A, FLAC, WAV, OGG, Opus or AAC.', 'muted');
  upload.onchange = async () => {
    const files = [...upload.files];
    upload.disabled = true;
    let saved = 0;
    let skipped = 0;
    const failures = [];
    for (const file of files) {
      status.textContent = 'Importing ' + file.name + '…';
      const data = new FormData();
      data.append('file', file);
      try {
        const result = await api('upload', 'POST', data);
        if (result.duplicate) skipped++;
        else saved++;
      }
      catch (error) { failures.push(file.name + ': ' + error.message); }
    }
    upload.disabled = false;
    upload.value = '';
    status.textContent = saved + ' imported. ' + (skipped ? skipped + ' already in your library. ' : '') + failures.join(' ');
    try { await refresh(); } catch (error) { toast(error.message); }
  };
  if (native) {
    const choose = button('Choose audio files', async () => {
      choose.disabled = true;
      try { renderAudioImport(await native.importAudio()); }
      finally { await refreshAudioImport(); }
    }, 'primary');
    choose.id = 'choose-audio';
    label.replaceChildren(choose);
    status.id = 'audio-import-status';
    status.setAttribute('role', 'status');
  } else label.append(upload);
  const content = node('div', undefined, 'stack add-music');
  const copy = button('Copy a Spotify playlist',()=>copyPlaylist(),'copy-shortcut');
  copy.prepend(icon('playlist')); copy.append(icon('arrow'));
  content.append(form('Music link', 'Song or playlist link', 'Import link', url => importLink(url)),
    node('small', 'YouTube, Spotify and SoundCloud. Spotify links help find matching recordings.'),
    copy,
    label, status);
  if (native) {
    const transfer = button('Transfer & backup', transferMusic);
    transfer.prepend(icon('refresh'));
    label.querySelector('button').prepend(icon('download'));
    content.append(transfer, node('small', 'Move your Termux library here or back up Muso.'));
  }
  const storage = node('small', '', 'storage-note');
  content.append(storage);
  modal('Add music', content);
  api('stats').then(info => {
    const size = bytes => bytes < 1024 ** 3 ? Math.ceil(bytes / 1024 ** 2) + ' MB' : (bytes / 1024 ** 3).toFixed(1) + ' GB';
    storage.textContent = `${size(info.bytes)} of music · ${size(info.free_bytes)} available`;
  }).catch(() => { storage.remove(); });
  if (native) {
    refreshAudioImport().catch(error => toast(error.message));
    audioImportTimer = setInterval(() => {
      if (!dialog.open || $('dialog-title').textContent !== 'Add music') { clearInterval(audioImportTimer); return; }
      refreshAudioImport().catch(error => toast(error.message));
    }, 700);
  }
}

let transferTimer;
async function transferMusic() {
  clearInterval(transferTimer);
  const sheet = node('div', undefined, 'stack transfer-sheet');
  const intro = node('div', undefined, 'transfer-intro');
  intro.append(node('small', 'MUSO • TRANSFER & BACKUP'), node('h3', 'Bring your music with you'),
    node('p', 'Move your Termux songs, playlists, likes and listening history into this app. Your originals stay in Termux.', 'muted'));
  const live = node('section', undefined, 'transfer-live');
  live.hidden = true;
  live.setAttribute('aria-live', 'polite'); live.setAttribute('aria-atomic', 'true');
  const guide = node('div', undefined, 'stack transfer-guide');
  let acting = false, last = '', refreshed = false;
  const formatSize = value => value >= 1024 ** 3 ? (value / 1024 ** 3).toFixed(1) + ' GB' : Math.max(1, Math.ceil(value / 1024 ** 2)) + ' MB';
  const act = async op => {
    if (acting) return;
    acting = true;
    if (op === 'start') refreshed = false;
    try { render(await native.transfer(op)); } finally { acting = false; }
  };
  const controls = [];
  const control = (text, op, primary) => {
    const item = button(text, () => act(op), primary ? 'primary' : undefined);
    controls.push(item); return item;
  };
  const step = (number, title, description, ...items) => {
    const card = node('section', undefined, 'transfer-step');
    card.append(node('span', number, 'transfer-number'), node('h3', title), node('p', description, 'muted'), ...items);
    return card;
  };
  const command = 'python ~/storage/downloads/Muso-transfer.py';
  const code = node('code', command);
  const pre = node('pre'); pre.append(code);
  const copy = button('Copy command', async () => { await native.transfer('copy', {text: command}); toast('Command copied'); });
  guide.append(
    step('1', 'Save the export tool', 'Choose Downloads and keep the name Muso-transfer.py. No update to your Termux app is needed.', control('Save Termux export tool', 'tool')),
    step('2', 'Run it in Termux', 'If shared storage is not enabled, run termux-setup-storage and allow access first. Then paste this command:', pre, copy,
      node('small', 'Wait for “Done”. The tool finds your Muso library and creates a Muso-backup ZIP in Downloads.')),
    step('3', 'Bring the backup here', 'Choose that ZIP from Downloads. You can review what is inside before importing.', control('Choose backup ZIP', 'choose', true))
  );
  const exportCard = node('section', undefined, 'transfer-export');
  exportCard.append(node('h3', 'Back up this Android library'), node('p', 'Save all your songs and library history as a portable ZIP to restore in Muso later.', 'muted'), control('Save Android backup', 'export'));
  sheet.append(intro, live, guide, exportCard);
  modal('Transfer & backup', sheet);
  function render(state) {
    const signature = JSON.stringify(state);
    if (signature === last) return;
    last = signature;
    const busy = ['choosing', 'reading', 'importing', 'exporting', 'saving'].includes(state.phase);
    controls.forEach(item => { item.disabled = busy; });
    guide.hidden = ['ready', 'importing'].includes(state.phase) || state.phase === 'done' && state.kind === 'import';
    exportCard.hidden = guide.hidden;
    intro.hidden = guide.hidden;
    live.replaceChildren();
    if (state.phase === 'idle' && !state.message) { live.hidden = true; return; }
    live.hidden = false;
    live.dataset.phase = state.phase;
    live.append(node('strong', state.message || 'Ready to transfer'));
    if (busy && state.phase !== 'choosing') {
      const progress = node('progress'); progress.setAttribute('aria-label', 'Transfer progress');
      const total = state.phase === 'reading' ? state.totalBytes : state.total;
      const completed = state.phase === 'reading' ? state.copiedBytes : state.completed;
      if (total > 0) { progress.max = total; progress.value = completed || 0; }
      live.append(progress, node('small', state.phase === 'reading' ? `${formatSize(state.copiedBytes || 0)} read` : state.total ? `${state.completed || 0} of ${state.total} songs` : 'Preparing…'),
        node('p', 'Keep Muso open until this finishes. You can keep listening while it works.', 'muted'));
    }
    if (state.phase === 'ready') {
      const p = state.preview;
      live.append(node('p', state.filename || 'Muso backup', 'muted'));
      const stats = node('dl', undefined, 'transfer-stats');
      for (const [label, value] of [['Songs', p.tracks], ['Playlists', p.playlists], ['Liked songs', p.liked], ['Listens', p.events]]) {
        const pair = node('div'); pair.append(node('dt', label), node('dd', String(value))); stats.append(pair);
      }
      live.append(stats, node('p', `${formatSize(p.bytes)} of music · ${p.matches} matching audio files already saved. Duplicates are skipped.`, 'muted'));
      if (!p.canImport) live.append(node('p', `Free ${formatSize(p.requiredBytes - p.freeBytes)} more storage, then choose the backup again.`, 'transfer-error'));
      const start = button('Import into Muso', () => act('start'), 'primary'); start.disabled = !p.canImport;
      const actions = node('div', undefined, 'actions'); actions.append(start, button('Choose another backup', () => act('choose')), button('Cancel', () => act('discard'))); live.append(actions);
    }
    if (state.phase === 'done' && state.kind === 'import') {
      const result = state.result;
      live.append(node('p', `${result.saved} songs added · ${result.duplicates} already saved.`));
      if (result.errors.length) {
        const detail = node('details'); detail.append(node('summary', `${result.errors.length} files need attention`));
        const list = node('ul'); result.errors.forEach(error => list.append(node('li', error))); detail.append(list); live.append(detail);
        if (state.canRetry) live.append(button('Retry remaining files', () => act('start')));
      } else live.append(node('p', 'Your playlists, likes and listening history are ready.', 'muted'));
      live.append(button('Go to my library', () => { dialog.close(); navigate('library'); }, 'primary'), button('Transfer another backup', () => act('discard')));
      if (!refreshed) { refreshed = true; refresh().catch(error => toast(error.message)); }
    }
    if (['error', 'interrupted'].includes(state.phase)) {
      if (state.canRetry) live.append(button('Retry import safely', () => act('start'), 'primary'));
      live.append(button('Choose backup ZIP', () => act('choose')), button('Dismiss', () => act('discard')));
    }
  }
  const poll = async () => {
    if (!dialog.open || $('dialog-title').textContent !== 'Transfer & backup') { clearInterval(transferTimer); return; }
    if (acting) return;
    try { render(await native.transfer('status')); } catch (error) { live.hidden = false; live.textContent = error.message; }
  };
  await poll();
  transferTimer = setInterval(poll, 700);
}

// Keep the last results in memory so browsing Imports does not start a new search.
let lastSearch = null;
const priorResults = [];
let returnToSongs = null;

function directMusicLink(text) {
  return /https?:\/\/(?:(?:(?:www|music|m)\.)?youtube\.com|youtu\.be|(?:www\.)?soundcloud\.com)\//i.test(text) || spotifyTrackLink(text);
}

function spotifyTrackLink(text) {
  return /(?:^|\s)spotify:track:[a-z0-9]{22}(?:\s|$)|https?:\/\/(?:www\.)?open\.spotify\.com\/(?:intl-[\w-]+\/)?(?:embed\/)?track\/[a-z0-9]{22}(?:[/?#\s]|$)/i.test(text);
}

function discoverQuery(text, refine = false, studio = false, selectedVideo = null) {
  const query = text.trim().slice(0,160);
  if (!query) return;
  if (!refine && playlistLink(text)) return copyPlaylist(text,true);
  if (!refine && directMusicLink(text)) return importLink(text);
  if (view !== 'discover') {
    returnToSongs = {view,filter,sortOrder,activeMix,browseBy,browseGroup,findsFilter,
      libraryPage,beforeSongSearch,top:window.scrollY};
    priorResults.length=0;
    lastSearch=null;
    navigate('discover');
  } else if (refine && lastSearch && (lastSearch.query !== query || lastSearch.studio !== studio)) {
    priorResults.push({...lastSearch,scroll:window.scrollY});
    if (priorResults.length>5) priorResults.shift();
  }
  const field = $('search-dock').querySelector('input');
  field.value = query;
  field.dispatchEvent(new Event('input',{bubbles:true}));
  return searchInto(query,document.querySelector('.discovery-results'),null,studio,selectedVideo);
}

function backToResults(results) {
  if (priorResults.length) {
    results.searchRequest=null;
    results.setAttribute('aria-busy','false');
    lastSearch=priorResults.pop();
    const field = $('search-dock').querySelector('input');
    field.value=lastSearch.query || '';
    field.dispatchEvent(new Event('input',{bubbles:true}));
    displayResults(results,lastSearch);
    window.scrollTo({top:lastSearch.scroll||0,behavior:"instant"});
  } else if (returnToSongs) {
    const restore = returnToSongs;
    clearResults(results);
    ({view,filter,sortOrder,activeMix,browseBy,browseGroup,findsFilter,libraryPage,beforeSongSearch}=restore);
    render();window.scrollTo(0,restore.top);saveBrowsing();
  }
}

function returnButton(results) {
  if (!priorResults.length && !returnToSongs) return null;
  const back = button(priorResults.length?'Back to results':'Back to songs',()=>backToResults(results),'result-back quiet');
  back.prepend(icon('arrow'));
  return back;
}

function searchAlternatives(query,studio) {
  const group=node('div',undefined,'search-alternatives');
  group.append(node('strong',studio?'No studio match yet':'No YouTube results yet'),
    node('p','Try a shorter search or add a direct link.','muted'));
  const simpler = query.replace(/\s*[\[(].*?[\])]/g,' ').replace(/\b(?:official|video|audio|lyrics?|hd|4k|remastered|visuali[sz]er)\b/ig,' ').replace(/\s+/g,' ').trim();
  const pieces = simpler.split(/\s+[-–—·|]\s+|\s+(?:by|feat\.?|ft\.?)\s+/i);
  const words=simpler.split(/\s+/);
  if (pieces.length===1 && words.length>1) pieces.push(words.slice(0,-1).join(' '),words.slice(1).join(' '));
  const options = new Set([simpler,...pieces].map(s=>s.trim()).filter(q=>q.length>=2 && q!==query));
  for (const q of [...options].slice(0,3)) {
    const option=button(q,()=>discoverQuery(q,true),'retry-term');
    option.prepend(icon('search')); group.append(option);
  }
  group.append(button('Edit search',()=>{
    const field=$('search-dock').querySelector('input');
    field.focus();field.select();
  },'quiet'),button('Add a link',addMusic,'quiet'));
  return group;
}

function exploreResult(result) {
  const artist=result.artist.replace(/\s*- Topic$/i,'');
  const title=playerTitle({title:result.title,artist});
  const sheet=node('div',undefined,'stack');
  sheet.append(copyLabel(title,artist,result.url));
  for (const [label,query] of [['More by '+artist,artist],['Similar songs',title+' '+artist+' similar songs'],['Other recordings',title+' '+artist]]) {
    const pick=button(label,()=>{dialog.close();return discoverQuery(query,true);},'explore-choice');
    pick.append(icon('arrow'));sheet.append(pick);
  }
  modal('Discover from this song',sheet);
}

function clearResults(results) {
  priorResults.length=0;
  returnToSongs=null;
  results.searchRequest = null;
  results.replaceChildren();
  results.setAttribute('aria-busy', 'false');
  lastSearch = null;
  document.body.classList.remove('show-results');
}

function displayResults(results, batch) {
  const bar = node('div', undefined, 'result-heading');
  if (batch.review || batch.studio) {
    bar.append(node('strong',batch.review?'Suggested for you':batch.selectedVideo?'Audio options':'Studio audio'),
      button('Clear results', () => clearResults(results),'quiet'));
  } else {
    const source=searchLink(batch.query,'YouTube');
    source.append(node('small',String(batch.items.length)));
    const studio=button('Studio audio',()=>discoverQuery(batch.query,true,true),'studio-only');
    studio.prepend(icon('disc'));
    bar.append(source,studio);
  }
  results.replaceChildren(bar);
  const back=returnButton(results);
  if (back) results.prepend(back);
  if (batch.selectedVideo) {
    results.append(videoChoice(batch.selectedVideo));
    if (batch.items.length) results.append(node('strong','Studio audio','studio-heading'));
  }
  if (batch.review) results.append(node('p', 'Choose what to import. These go to your library through Imports.', 'muted'));
  if (batch.selectedVideo && !batch.items.length) results.append(studioMiss(batch.selectedVideo));
  else results.append(!batch.review && !batch.items.length ? searchAlternatives(batch.query,batch.studio) : candidates(batch.items,null,batch.review));
  document.body.classList.add('show-results');
}

function resultStatus(action, url) {
  if (action.dataset.sending) return;
  const saved = tracks.find(t => t.source_url === url || t.id === action.dataset.saved);
  const match = jobs.find(j => j.url === url || j.selected_url === url);
  const ready = saved || (match?.status === 'done' && trackById(match.track_id));
  const pending = ['queued','working','needs_match'].includes(match?.status);
  const failed = match?.status === 'failed' && !(action.dataset.video && !match.video_url);
  action.textContent = ready ? 'Play saved song' : failed ? 'Review failure' : pending ? 'View import' : action.dataset.video ? 'Save video audio' : action.dataset.check ? 'Check & save' : 'Import audio';
  action.classList.toggle('primary', !ready && !pending && !failed);
  action.prepend(icon(ready ? 'play' : pending ? 'clock' : failed ? 'refresh' : 'download'));
  action.disabled = false;
  action.onclick = async () => {
    if (ready) return playSearch([ready]);
    if (pending || failed) return navigate('imports');
    action.disabled = true;
    action.dataset.sending = 'true';
    action.textContent = 'Queuing…';
    try {
      const result = await api('import', 'POST', {url, title:action.dataset.title, ...(action.dataset.video ? {video_audio:true} : {})});
      if (result.track_id) action.dataset.saved = result.track_id;
      await poll();
    } catch (error) { toast(error.message); }
    finally {
      delete action.dataset.sending;
      resultStatus(action, url);
    }
  };
}

function updateResultActions() {
  for (const action of document.querySelectorAll('.discovery-results [data-recording]')) resultStatus(action, action.dataset.recording);
}

function youtubeLink(url,label) {
  const link=node('a',label,'youtube-link');
  link.href=url;
  link.rel='noopener noreferrer';
  if (!native) link.target='_blank';
  link.append(icon('external'));
  return link;
}

function searchLink(query,label) {
  const params=new URLSearchParams({search_query:query});
  const link=youtubeLink('https://www.youtube.com/results?'+params,label);
  link.setAttribute('aria-label','Open results on YouTube');
  return link;
}

function studioMiss(video) {
  if (video.duration>3600) return node('p','No separate studio release matched. Go back to choose another result.','muted');
  return node('p','No separate studio release matched. Use Save video audio for the exact soundtrack, or go back to choose another result.','muted');
}

function videoChoice(result, job) {
  const card=node('section',undefined,'video-choice');
  const details=[result.artist,result.duration ? time(result.duration) : ''].filter(Boolean);
  card.append(node('small','Selected video','recording-kind'),node('strong',result.title),
    node('small',details.join(' · '),'muted'));
  if (result.duration>3600) {
    card.append(node('p','Videos over one hour can’t be saved. Try a shorter recording.','muted'));
    return card;
  }
  const actions=node('div',undefined,'actions');
  const save=button('Save video audio',async()=>{
    if (save.disabled) return;
    save.disabled=true;
    try {
      if (job?.choose) await job.choose(result,true);
      else await importLink(result.url,job,result.title,true);
    } finally {save.disabled=false;}
  },'primary');
  if (job) save.prepend(icon('download'));
  else {
    save.dataset.recording=result.url;
    save.dataset.video='true';
    save.dataset.title=Array.from(result.title).slice(0,300).join('');
    resultStatus(save,result.url);
  }
  actions.append(save,youtubeLink(result.url,'YouTube'));
  card.append(actions,node('small','This keeps the video’s soundtrack, including any dialogue or intros.','muted'));
  return card;
}

// Only an explicit request for studio audio derives a second query from a hit.
// Keep the user's original text, response order and scroll offset for Back.
function audioSelection(result) {
  // A playlist slot, a previous search and the selected video can all differ.
  // Strip presentation labels only. Keep subtitles and named editions intact.
  const title=result.title.normalize('NFKC')
    .replace(/\s*[\[(]\s*(?:(?:official\s+)?(?:music video|video|audio|lyric(?:s|al)?(?: video)?|visuali[sz]er|mv)|4k|hd)\s*[\])]/gi,' ')
    .replace(/(?:^|\s+)(?:official (?:music )?(?:video|audio)|full video|video song|music video|lyric(?:s|al)?(?: video)?)(?=\s*(?:[|]|$))/gi,' ')
    .replace(/\s+/g,' ').replace(/^[ |]+|[ |]+$/g,'') || result.title;
  return {title,artist:artistCredit(result.artist || '')};
}

function findResultAudio(result,job,list) {
  const {title,artist}=audioSelection(result);
  const caption=title.split('|').map(s=>s.trim()).filter(Boolean).slice(0,2).join(' ');
  const addArtist=artist && !/\s[-–—·]\s|\|/.test(title) && !(' '+searchWords(title)+' ').includes(' '+searchWords(artist)+' ');
  const query=Array.from((caption || title)+(addArtist?' '+artist:'')).slice(0,160).join('');
  if (!job) return discoverQuery(query,true,true,result);
  const panel=node('div',undefined,'studio-results');
  const output=node('div');
  const top=dialog.scrollTop;
  const back=button('Back to results',()=>{
    output.searchRequest=null;
    panel.remove(); list.hidden=false; dialog.scrollTop=top;
  },'result-back quiet');
  back.prepend(icon('arrow'));
  panel.append(back,videoChoice(result,job),node('strong','Studio audio'),output);
  list.hidden=true; list.after(panel); dialog.scrollTop=0;
  return searchInto(query,output,job,true,result);
}

function candidates(results, job, review = false) {
  const list = node('div', undefined, 'stack');
  if (!results.length && job?.target) {
    list.append(node('p','No close match for this song. Try a different spelling or another artist credit.','muted'));
  } else if (!results.length) list.append(node('p', review ? 'No new matches. Try another style or a broader discovery direction.' : job?.replacement ? 'No matching studio release. Try a shorter title and the main artist.' : 'No matches for this search. Try a shorter title or another artist.'));
  const replacement = job?.replacement;
  for (const result of results) {
    const card = node('div', undefined, 'card recording');
    const source=result.youtube_type;
    const collection=['Channel','Playlist','Mix'].includes(source);
    const link=youtubeLink(result.url,source?'Open on YouTube':'Check on YouTube');
    const actions = node('div', undefined, 'actions');
    if (source) card.classList.add('youtube-row');
    if (result.importable === false) {
      if (!collection && source!=='Live' && source!=='Upcoming') {
        const find=button('Find audio',()=>findResultAudio(result,job,list),'find-audio');
        find.prepend(icon('search')); actions.append(find);
      }
    } else if (replacement) {
      const saved = tracks.find(t => t.source_url === result.url);
      if (saved) actions.append(node('small', saved.id === replacement.id ? 'Current recording' : 'Already saved', 'muted'));
      else actions.append(button('Replace recording', () => replaceRecording(replacement, result), 'primary'));
    } else if (job) actions.append(button('Use this recording', () => job.choose ? job.choose(result) : importLink(result.url, job, result.title), 'primary'));
    else {
      const action = button('', () => {});
      action.dataset.recording = result.url;
      if (result.needs_check) action.dataset.check = 'true';
      action.dataset.title = Array.from([result.title, result.artist].filter(Boolean).join(' · ')).slice(0,300).join('');
      resultStatus(action, result.url);
      actions.append(action);
    }
    actions.append(link);
    const details = node('div',undefined,'recording-info');
    if (!job) {
      card.classList.add('online-result');
      const art = node('span',undefined,'cover');
      coverArt(art,{id:result.url});
      card.append(art);
    }
    const artist = source ? result.artist : result.artist.replace(/\s*- Topic$/i,'');
    if (result.kind) details.append(node('small', result.kind, 'recording-kind'));
    details.append(node('strong', source ? result.title : playerTitle({title:result.title,artist})));
    const meta=[artist,result.duration ? time(result.duration) : ''].filter(Boolean);
    if (meta.length) details.append(node('p',meta.join(' · '),'muted'));
    card.append(details);
    if (!job && !collection && artist) card.append(iconButton('compass',()=>exploreResult(result),'Discover from '+result.title,'explore-song'));
    else if (!job) card.classList.add('wide-title');
    if (actions.children.length===1) actions.classList.add('link-only');
    if (job?.target && result.matched_song) {
      const difference=Math.round(Math.abs(job.target.duration-result.duration));
      const length=job.target.duration && result.duration ? (difference?' · '+difference+'s apart':' · Same length'):'';
      card.append(node('small', (result.importable===false?'Video option':'Title and artist match')+length,'match-reason'));
    } else if (result.reason) card.append(node('small', result.reason, 'match-reason'));
    card.append(actions);
    list.append(card);
  }
  return list;
}

async function searchInto(query, results, job, studio = false, selectedVideo = null) {
  if (query !== null) query=Array.from(query.trim()).slice(0,160).join('');
  studio=studio || !!job?.replacement;
  const review = query === null;
  const request = {review};
  if (!job) {
    if (review) {priorResults.length=0;returnToSongs=null;}
    lastSearch = null;
    const busy = node('div', undefined, 'result-heading');
    busy.append(node('strong', review ? 'Finding suggestions…' : studio ? 'Finding studio audio…' : 'Searching YouTube…'),
      button('Hide', () => clearResults(results), 'quiet'));
    results.replaceChildren(busy);
    if (selectedVideo) results.append(videoChoice(selectedVideo));
    const back=returnButton(results);
    if (back) results.prepend(back);
    document.body.classList.add('show-results');
    finishSearch();
    window.scrollTo({top: 0, behavior: 'instant'});
  } else results.replaceChildren(node('p',studio?'Finding studio audio…':'Searching YouTube…'));
  results.searchRequest = request;
  results.setAttribute('aria-live', 'polite');
  results.setAttribute('aria-busy', 'true');
  try {
    const payload = review ? {review:true} : studio ? {query,studio_only:true} : {query};
    if (selectedVideo) payload.selected_video=audioSelection(selectedVideo);
    if (job?.target) {
      const {title,artist,duration}=job.target;
      payload.match_track={title,artist,duration,...(job.target.ref?{ref:job.target.ref}:{})};
    }
    const task = await api('search/tasks', 'POST', payload);
    const started = Date.now();
    const deadline = started + 180000;
    while (results.isConnected && results.searchRequest === request) {
      const data = await api('search/tasks/' + task.id);
      if (!results.isConnected || results.searchRequest !== request) return;
      if (data.status === 'failed') throw new Error(data.error || 'YouTube search failed. Please retry.');
      if (data.status === 'done') {
        if (job) results.replaceChildren(selectedVideo && !data.results.length ? studioMiss(selectedVideo) : candidates(data.results, job));
        else {
          lastSearch = {query, review, studio, selectedVideo, items: data.results, revision: daily?.revision};
          displayResults(results, lastSearch);
        }
        return;
      }
      if (Date.now() >= deadline) throw new Error('The search is taking too long. Check your connection, then retry.');
      await new Promise(resolve => setTimeout(resolve, Date.now()-started < 5000 ? 400 : 1000));
    }
  } catch (error) {
    if (results.isConnected && results.searchRequest === request) {
      results.replaceChildren(node('p', error.message), button('Retry search', () => searchInto(query, results, job,studio,selectedVideo)));
      if (!job && selectedVideo) results.prepend(videoChoice(selectedVideo));
      if (query) results.append(searchLink(query,'Open results on YouTube'));
      const back=!job && returnButton(results);
      if (back) results.prepend(back);
      if (!job) results.append(button('Clear results', () => clearResults(results), 'quiet'));
    }
  } finally {
    if (results.searchRequest === request) results.setAttribute('aria-busy', 'false');
  }
}

function matchDialog(job) {
  const results = node('div');
  if (job.status === 'failed') results.append(node('p', 'Search by artist and song, or paste a different YouTube link. Choosing a version replaces this failed import.', 'muted'));
  const target=job.target;
  const query=target ? (target.title+' '+target.artist.split(', ')[0]).slice(0,160) : job.title.replace(/\s+·\s+/g,' ').slice(0,160);
  const review=target ? {target,choose:(hit,video=false)=>importLink(hit.url,job.id,hit.title,video)} : job.id;
  if (job.status !== 'failed' && job.candidates.length) results.append(candidates(job.candidates, review));
  if (job.status==='failed' && job.provider==='youtube' && !job.video_url && job.message.startsWith('Skipped this source.')) {
    results.append(videoChoice({url:job.selected_url || job.url,title:job.title},job.id));
  }
  const panel=node('div',undefined,'copy-sheet');
  const paste=node('details',undefined,'paste-match');
  const linkForm=form('YouTube recording link','Paste a YouTube match','Use link',url=>importLink(url,job.id,'',exact.checked));
  const exact=node('input');
  exact.type='checkbox';
  const choice=node('label',undefined,'exact-video');
  choice.append(exact,node('span','Keep the video soundtrack, including dialogue or intros'));
  paste.append(node('summary','Use a YouTube link'),linkForm,choice);
  if (target) panel.append(copyLabel(target.title,target.artist+(target.duration?' · '+time(target.duration):''),target.ref||query));
  panel.append(form('Refine search', 'Song and artist', 'Search', q => searchInto(q, results, review), query),paste,results);
  if (modal(target?'Choose a recording':job.title || 'Choose a recording',panel) && job.status==='needs_match' && !job.candidates.length && query) {
    searchInto(query,results,review);
  }
}

function renderJobs() {
  const body = $('body');
  if (!jobs.length) {
    const empty = node('div', undefined, 'empty import-welcome');
    empty.append(icon('download'), node('strong','No imports yet'),
      node('p','Add audio from your phone or paste a song link. You can follow each import here.'),
      button('Add music', addMusic, 'primary', 'Start an import'));
    body.replaceChildren(empty);
    return;
  }
  const order = {needs_match:0, failed:1, working:2, queued:3, done:4};
  body.replaceChildren(...[...jobs].sort((a,b) => order[a.status]-order[b.status]).map(job => {
    const card = node('article', undefined, 'card');
    card.classList.add('import-card', 'job-' + job.status);
    const state = {queued:'Queued',working:'Importing',needs_match:'Choose a version',failed:'Failed',done:'Ready offline'}[job.status];
    card.append(node('small', job.provider.toUpperCase() + ' · ' + state), node('p', job.title || job.url), node('small', job.message));
    const actions = node('div', undefined, 'actions');
    if (job.status === 'needs_match') {
      actions.append(button('Choose recording', () => matchDialog(job), 'primary'));
      if (['spotify','playlist'].includes(job.provider) && !job.selected_url) {
        actions.append(button('Find automatically', async () => {
          await api('jobs/' + job.id + '/retry','POST');
          await poll();
        }));
      }
    }
    if (job.status === 'failed' && job.replace_id) {
      const target = trackById(job.replace_id);
      if (target) actions.append(button('Find another version', () => target.can_undo_audio ? trackMenu(target) : findStudio(target), 'primary'));
    } else if (job.status === 'failed') actions.append(button('Choose another recording', () => matchDialog(job), 'primary'),
      button('Retry', async () => { await api('jobs/' + job.id + '/retry','POST'); await poll(); }));
    if (job.status === 'done' && trackById(job.track_id)) actions.append(button('Play', () => playSearch([trackById(job.track_id)])));
    if (job.replace_id && job.status === 'done' && trackById(job.track_id)?.can_undo_audio) {
      actions.append(button('Keep or undo', () => trackMenu(trackById(job.track_id))));
    }
    if (job.status !== 'working') actions.append(button(job.status === 'queued' ? 'Cancel import' : 'Dismiss', async () => { await api('jobs/' + job.id,'DELETE'); await poll(); }));
    card.append(actions);
    return card;
  }));
}

async function poll() {
  if (importing) return;
  importing = true;
  try {
    const phoneImport = await refreshAudioImport();
    const {jobs: nextJobs, last_play: latest = 0} = await api('jobs');
    if (!window.document) return;
    const changed = JSON.stringify(nextJobs) !== JSON.stringify(jobs);
    const repaired = changed && nextJobs.some(job => job.replace_id && job.status === 'done'
      && (job.selected_url || job.url) !== trackById(job.replace_id)?.source_url
      && !jobs.some(old => old.id === job.id && old.status === 'done'));
    const jobsBefore = new Set(jobs.filter(j=>j.status==='done').map(j=>j.id));
    jobs = nextJobs;
    if (view === 'discover' && changed) updateResultActions();
    const overview=changed && document.querySelector('.copy-overview');
    if (overview) showUnmatchedPlaylist(overview,view);
    const newTrack = jobs.some(job => job.status === 'done' && job.track_id && !trackById(job.track_id));
    if (repaired) {
      await refresh();
      toast('Recording replaced · Keep or undo in Song options');
    } else if (changed && (newTrack || nextJobs.some(j => j.status==='done' && !jobsBefore.has(j.id)))) await refresh({prune:false});
    else if (latest > lastPlay && !selecting && !dialog.open && !searchDock.contains(document.activeElement)) {
      // Native playback also counts songs with the screen off. Only fetch
      // fresh library metadata when a listening event has actually arrived.
      await refresh({prune:false});
    }
    if (view === 'imports' && changed) renderJobs();
    disconnectedSince = 0;
    const pending = jobs.filter(job => ['queued','working','needs_match'].includes(job.status)).length;
    const attention = jobs.filter(job => ['needs_match','failed'].includes(job.status)).length;
    $('imports-badge').hidden = !(pending || attention);
    $('imports-badge').textContent = pending || attention ? String(jobs.filter(job => ['queued','working','needs_match','failed'].includes(job.status)).length) : '';
    $('imports-badge').setAttribute('aria-label', attention ? `${attention} imports need attention` : `${pending} pending imports`);
    $('status').classList.toggle('idle', phoneImport?.phase !== 'importing' && !pending);
    $('status').textContent = phoneImport?.phase === 'importing'
      ? `Adding music · ${phoneImport.completed || 0}/${phoneImport.total || 0}`
      : pending ? pending + ' pending · Imports' : '● On this device';
  } finally { importing = false; }
}

function playSearch(matches, index = 0, context = tracks) {
  const song = matches[index];
  if (!song || !trackById(song.id)) return toast('That song is no longer in your library');
  queue = MusoMix.afterSearch(tracks, matches, index, queue, context, shuffle);
  history = [];
  if (repeat === 2) {
    repeat = 0;
    updatePlaybackModes();
  }
  playTrack(song.id, false);
  if (sleepAfterSong) toast('Sleep timer · Stops after this song');
}

function start(collection, index) {
  if (native && collection.length - index > 10000) return toast('Choose up to 10,000 songs for one queue. Use a playlist or filter to narrow it down.');
  queue = collection.slice(index + 1).map(track => track.id);
  if (shuffle) shuffleQueue();
  history = [];
  playTrack(collection[index].id, false);
}

function shuffleQueue() {
  for (let index = queue.length - 1; index > 0; index--) {
    const other = Math.floor(Math.random() * (index + 1));
    [queue[index], queue[other]] = [queue[other], queue[index]];
  }
}

function savePlayback() {
  if (native) { native.sync(current, queue, history, repeat, shuffle); return; }
  const position = resumeAt ?? (audio.ended ? 0 : audio.currentTime);
  try {
    localStorage.setItem(playbackKey, JSON.stringify({
      current, queue, history: history.slice(-100), position, shuffle, repeat, counted
    }));
    lastSavedAt = Date.now();
  } catch { /* Playback still works with browser storage disabled. */ }
}

function restorePlayback() {
  let saved;
  try { saved = JSON.parse(localStorage.getItem(playbackKey)); }
  catch { return; }
  if (!saved) return;
  queue = Array.isArray(saved.queue) ? saved.queue.filter(trackById) : [];
  history = Array.isArray(saved.history) ? saved.history.filter(trackById) : [];
  shuffle = saved.shuffle === true;
  repeat = [0, 1, 2].includes(saved.repeat) ? saved.repeat : 0;
  updatePlaybackModes();
  if (trackById(saved.current)) {
    current = saved.current;
    counted = saved.counted ?? true;
    resumeAt = Number.isFinite(saved.position) ? Math.max(0, saved.position) : 0;
    audio.src = '/api/tracks/' + current + '/audio';
  }
  player();
}

function cancelTransition() {
  playbackGeneration++;
  if (fadeRequest) {
    const request = fadeRequest;
    fadeRequest = null;
    clearTimeout(request.timeout);
    request.cancel?.();
    request.incoming.pause();
    sound.gain(request.incoming, 0);
  }
  finishFade();
}

function finishFade() {
  clearTimeout(fadeTimer);
  fadeTimer = null;
  const outgoing = fadingOut;
  fadingOut = null;
  if (outgoing && outgoing !== audio) {
    outgoing.pause();
    sound.gain(outgoing, 0);
    outgoing.removeAttribute('src');
    outgoing.preload = 'none';
    outgoing.load();
  }
  sound.gain(audio, 1);
}

function resumePlayback() {
  if (native) return native.command('play');
  const element = audio, generation = playbackGeneration;
  if (!sound.context && !sound.settings.enabled) return element.play();
  return sound.activate().then(() => {
    if (generation === playbackGeneration && element === audio) return element.play();
  });
}

function pausePlayback() {
  if (native) { native.command('pause').catch(error => toast(error.message)); return; }
  cancelTransition();
  audio.pause();
}

function seekPlayback(seconds) {
  if (native) { native.command('seek', {seconds}).catch(error => toast(error.message)); return; }
  if (!Number.isFinite(audio.duration) || audio.duration <= 0) return;
  cancelTransition();
  failedFade = '';
  audio.currentTime = Math.max(0, Math.min(audio.duration, seconds));
  position();
}

function commitTrack(id, recordHistory, options = {}) {
  const previousId = current;
  if (options.previous) {
    if (previousId) queue.unshift(previousId);
    if (history.at(-1) === id) history.pop();
  }
  if (options.consume && queue[0] === id) queue.shift();
  if (options.cycle && repeat === 1 && previousId) queue.push(previousId);
  if (recordHistory && previousId && previousId !== id) history.push(previousId);
  queueUndo = null;
  current = id;
  counted = false;
  playedSeconds = 0;
  lastAudioTime = 0;
  resumeAt = null;
  failedFade = '';
  if (!native) savePlayback();
  player();
  if (dialog.open && $('dialog-title').textContent === 'Play queue') queueDialog();
}

function playTrack(id, recordHistory = true, options = {}) {
  const track = trackById(id);
  if (!track) return;
  if (native) {
    commitTrack(id, recordHistory, options);
    native.command('load', {current, ids: [...history, current, ...queue], index: history.length, repeat, shuffle}).catch(error => toast(error.message));
    return;
  }
  cancelTransition();
  if (!options.noFade && sound.canFade && current && current !== id && !audio.paused && audio.readyState >= 2) {
    crossfadeTo(id, recordHistory, options);
    return;
  }
  audio.src = '/api/tracks/' + id + '/audio';
  commitTrack(id, recordHistory, options);
  resumePlayback().catch(() => toast('Tap play to start audio.'));
}

async function crossfadeTo(id, recordHistory, options) {
  const outgoing = audio, incoming = audioDecks.find(element => element !== audio);
  const generation = playbackGeneration;
  const previousId = current;
  const request = {incoming, timeout: null, cancel: null};
  fadeRequest = request;
  sound.gain(incoming, 0);
  const source = '/api/tracks/' + id + '/audio';
  incoming.preload = 'auto';
  if (incoming.getAttribute('src') !== source || incoming.error) incoming.src = source;
  else incoming.currentTime = 0;
  const cancelled = new Promise((_, reject) => {
    request.cancel = () => reject(new Error('Cancelled'));
    request.timeout = setTimeout(() => reject(new Error('The next song did not become ready.')), 8000);
  });
  try {
    await Promise.race([incoming.play(), cancelled]);
    if (generation !== playbackGeneration || outgoing !== audio || current !== previousId || !trackById(id)
      || (options.previous && history.at(-1) !== id)
      || (options.consume && queue[0] !== id) || (options.automatic && (sleepAfterSong || repeat === 2))
      || (outgoing.paused && !outgoing.ended) || (sleepUntil && Date.now() >= sleepUntil)) {
      if (fadeRequest === request) cancelTransition();
      if (options.automatic && outgoing === audio && outgoing.ended && !checkSleep(true)) advance(true);
      return;
    }
    fadeRequest = null;
    clearTimeout(request.timeout);
    // A slow incoming source must not fade out the old one before it can play.
    const remaining = Math.max(0, (outgoing.duration - outgoing.currentTime) / outgoing.playbackRate);
    const duration = Math.max(0, Math.min(sound.settings.crossfade, options.automatic ? remaining : 1,
      Number.isFinite(incoming.duration) ? incoming.duration / incoming.playbackRate / 2 : 10));
    outgoing.id = 'audio-next';
    incoming.id = 'audio';
    audio = incoming;
    fadingOut = outgoing;
    if (duration > .05 && !outgoing.ended) {
      sound.fade(outgoing, incoming, duration);
      fadeTimer = setTimeout(finishFade, duration * 1000 + 50);
    } else finishFade();
    commitTrack(id, recordHistory, options);
  } catch (error) {
    if (generation !== playbackGeneration) return;
    fadeRequest = null;
    incoming.pause();
    sound.gain(outgoing, 1);
    failedFade = `${previousId}:${id}`;
    if (!options.automatic) toast('Could not start the next song. Your current song is still selected; try again.');
    if (outgoing.ended && options.automatic) playTrack(id, recordHistory, {...options, noFade: true});
  } finally { clearTimeout(request.timeout); }
}

function prepareTransition() {
  if (!sound.canFade || audio.paused || audio.seeking || !queue.length || repeat === 2 || sleepAfterSong || fadeRequest || fadingOut) return;
  const remaining = (audio.duration - audio.currentTime) / audio.playbackRate;
  if (!Number.isFinite(remaining) || remaining <= 0 || (sleepUntil && sleepUntil <= Date.now() + remaining * 1000)) return;
  const id = queue[0];
  if (failedFade === `${current}:${id}` || id === current) return;
  if (remaining <= sound.settings.crossfade + 8) {
    const incoming = audioDecks.find(element => element !== audio);
    const source = '/api/tracks/' + id + '/audio';
    sound.gain(incoming, 0);
    if (incoming.getAttribute('src') !== source) { incoming.preload = 'auto'; incoming.src = source; }
  }
  if (remaining <= sound.settings.crossfade) playTrack(id, true, {automatic: true, consume: true, cycle: repeat === 1});
}

function advance(ended = false) {
  if (native) { native.command('next').catch(error => toast(error.message)); return; }
  if (ended && repeat === 2 && current) {
    counted = false;
    playedSeconds = 0;
    lastAudioTime = 0;
    audio.currentTime = 0;
    resumePlayback().catch(() => {});
    return;
  }
  if (ended && fadeRequest) return;
  if (ended && repeat === 1 && current && !queue.length) {
    playTrack(current, false, {noFade: true});
    return;
  }
  if (!queue.length) {
    if (!ended) toast('No more songs in the queue');
    player();
    savePlayback();
    return;
  }
  playTrack(queue[0], true, {consume: true, cycle: ended && repeat === 1});
}

function previous() {
  if (native) { native.command('previous').catch(error => toast(error.message)); return; }
  if (audio.currentTime > 3 || !history.length) {
    if (current) seekPlayback(0);
    return;
  }
  playTrack(history.at(-1), false, {previous: true});
}

function toggle() {
  if (!current) {
    if (queue.length) advance();
    else if (tracks.length) start(tracks, 0);
    else addMusic();
  } else if (audio.paused) resumePlayback().catch(() => toast('Could not play this audio. Tap Play again.'));
  else pausePlayback();
}

function updateSongButton(row, track) {
  if (!track) return;
  const song = row.querySelector('.song');
  const active = track.id === current;
  const action = active ? (audio.paused ? 'Resume ' : 'Pause ') : 'Play ';
  song.setAttribute('aria-label', action + track.title);
  song.title = action + track.title;
  if (active) song.setAttribute('aria-current', 'true');
  else song.removeAttribute('aria-current');
}

function player() {
  const track = trackById(current);
  $('sound').classList.toggle('on', sound.settings.enabled);
  playerArt($('now-cover'), track);
  document.body.classList.toggle('has-current', Boolean(track));
  document.body.classList.toggle('has-playback', Boolean(track || queue.length));
  $('now-title').textContent = playerTitle(track) || 'Your next favourite awaits';
  $('now-artist').textContent = track?.artist || (queue.length ? queue.length + ' songs queued' : 'Choose a song to get started');
  $('play').replaceChildren(icon(audio.paused ? 'play' : 'pause'));
  $('play').setAttribute('aria-label', audio.paused ? 'Play' : 'Pause');
  $('queue').replaceChildren(icon('queue'), node('span', queue.length ? 'Queue · ' + queue.length : 'Queue', 'queue-label'));
  $('queue').setAttribute('aria-label', queue.length ? `Play queue, ${queue.length} ${queue.length === 1 ? 'song' : 'songs'} up next` : 'Play queue');
  $('next').disabled = native ? !native.state.canNext : !queue.length;
  $('prev').disabled = !current;
  updateNowPlaying();
  position();
  document.body.classList.toggle('playback-paused', audio.paused);
  for (const row of document.querySelectorAll('.track[data-track-id]')) {
    const active = row.dataset.trackId === current;
    if (!active && !row.classList.contains('playing')) continue;
    row.classList.toggle('playing', active);
    if (row.closest('.song-list') && !selecting) updateSongButton(row, trackById(row.dataset.trackId));
  }
  if (!native && 'mediaSession' in navigator && track) {
    navigator.mediaSession.metadata = new MediaMetadata({title: track.title, artist: track.artist, album: track.album});
    navigator.mediaSession.playbackState = audio.paused ? 'paused' : 'playing';
  }
}

let scrubbing = null;
function bindSeek(slider) {
  slider.step = '0.1';
  if (!native) {
    slider.oninput = () => seekPlayback(Number(slider.value) * audio.duration / 100);
    return;
  }
  // Show the drag locally. Native seeks are serial commands, so send only
  // the committed target and never apply a drag to the next recording.
  slider.onpointerdown = () => { scrubbing = {slider, id: current}; };
  slider.oninput = () => {
    if (scrubbing && scrubbing.id !== current) return;
    const seconds = Number(slider.value) * audio.duration / 100;
    if (!Number.isFinite(seconds)) return;
    const label = slider === $('seek') ? $('elapsed') : $('np-elapsed');
    label.textContent = time(seconds);
    slider.style.setProperty('--played', slider.value + '%');
    slider.setAttribute('aria-valuetext', `${time(seconds)} of ${time(audio.duration)}`);
  };
  slider.onchange = () => {
    const valid = !scrubbing || scrubbing.id === current;
    scrubbing = null;
    if (valid && audio.duration > 0) seekPlayback(Number(slider.value) * audio.duration / 100);
    else position();
  };
  slider.onpointercancel = slider.onblur = () => { scrubbing = null; position(); };
  slider.onpointerup = () => {
    const pending = scrubbing;
    setTimeout(() => { if (pending && pending === scrubbing) { scrubbing = null; position(); } }, 0);
  };
}

function position() {
  if (scrubbing && scrubbing.slider.isConnected && scrubbing.id === current) return;
  $('elapsed').textContent = time(audio.currentTime);
  $('duration').textContent = time(audio.duration);
  $('seek').value = audio.duration ? audio.currentTime / audio.duration * 100 : 0;
  $('seek').style.setProperty('--played', $('seek').value + '%');
  $('seek').disabled = !current || !Number.isFinite(audio.duration) || audio.duration <= 0;
  $('seek').setAttribute('aria-valuetext', `${time(audio.currentTime)} of ${time(audio.duration)}`);
  if ($('np-seek')) {
    $('np-seek').value = $('seek').value;
    $('np-seek').style.setProperty('--played', $('seek').value + '%');
    $('np-seek').disabled = $('seek').disabled;
    $('np-seek').setAttribute('aria-valuetext', $('seek').getAttribute('aria-valuetext'));
    $('np-elapsed').textContent = $('elapsed').textContent;
    $('np-duration').textContent = $('duration').textContent;
  }
}

function nowPlaying() {
  if (!current && !queue.length) {
    const empty = node('div', undefined, 'empty');
    empty.append(node('strong', 'Let’s put something on.'), node('p', 'Pick a song from your library, or add something new.'),
      button(tracks.length ? 'Play your library' : 'Add music', () => {
        if (tracks.length) { start(tracks, 0); nowPlaying(); }
        else addMusic();
      }, 'primary'));
    modal('Now Playing', empty);
    return;
  }
  const content = node('div', undefined, 'now-playing');
  const identified = (element, id) => { element.id = id; return element; };
  const cover = identified(node('div', '', 'cover now-art'), 'np-cover');
  const details = node('div', undefined, 'now-details');
  const caption = node('div');
  caption.append(identified(node('h3'), 'np-title'), identified(node('p'), 'np-artist'));
  const like = identified(iconButton('heart', async () => {
    const track = trackById(current);
    if (!track) return;
    await api('tracks/' + track.id, 'PATCH', {liked: !track.liked});
    await refresh({prune:false});
  }, 'Like current song'), 'np-like');
  details.append(caption, like);
  const progress = node('div', undefined, 'progress');
  const seek = identified(node('input'), 'np-seek');
  seek.type = 'range'; seek.min = 0; seek.max = 100; seek.step = 0.1;
  seek.setAttribute('aria-label', 'Seek current song');
  bindSeek(seek);
  progress.append(identified(node('small'), 'np-elapsed'), seek, identified(node('small'), 'np-duration'));
  const controls = node('div', undefined, 'controls');
  controls.append(
    identified(iconButton('shuffle', toggleShuffle, 'Shuffle'), 'np-shuffle'),
    identified(iconButton('previous', previous, 'Previous'), 'np-prev'),
    identified(iconButton('play', toggle, 'Play', 'primary play'), 'np-play'),
    identified(iconButton('next', () => advance(), 'Next'), 'np-next'),
    identified(iconButton('repeat', () => setRepeat((repeat + 1) % 3), 'Repeat off'), 'np-repeat')
  );
  const actions = node('div', undefined, 'actions');
  const tool = (id, symbol, label, open, name) => {
    const control = identified(button('', () => openPlayerTool(id, open), '', name), id);
    control.append(icon(symbol), node('span',label));
    return control;
  };
  actions.append(tool('np-sleep', 'clock', 'Sleep', () => $('sleep').click()),
    tool('np-sound', 'tune', 'Sound', soundDialog),
    tool('np-options', 'more', 'Options', () => trackMenu(trackById(current)), 'Song options'));
  const next = identified(button('', () => openPlayerTool('np-up-next', queueDialog), 'up-next', 'Queue'), 'np-up-next');
  const notice = identified(node('div', undefined, 'playback-notice'), 'np-status');
  notice.hidden = true; notice.setAttribute('role', 'status');
  content.append(cover, details, notice, progress, controls, actions, next);
  modal('Now Playing', content);
  updateNowPlaying();
  position();
}

function updateNowPlaying() {
  if (!$('np-title')) return;
  const track = trackById(current);
  playerArt($('np-cover'), track);
  $('np-title').textContent = playerTitle(track) || 'Ready when you are';
  $('np-artist').textContent = [track?.artist, track?.album].filter(Boolean).join(' · ') || 'Press play to start your queue';
  const notice = $('np-status');
  notice.hidden = !native || !native.state.error && !native.state.buffering;
  notice.replaceChildren();
  if (native?.state.error) notice.append(node('p', native.state.error), button('Retry playback', resumePlayback));
  else if (native?.state.buffering) notice.append(node('p', 'Preparing audio…'));
  $('np-play').replaceChildren(icon(audio.paused ? 'play' : 'pause'));
  $('np-play').setAttribute('aria-label', audio.paused ? 'Play' : 'Pause');
  $('np-prev').disabled = !current;
  $('np-next').disabled = native ? !native.state.canNext : !queue.length;
  $('np-like').disabled = !track;
  $('np-like').classList.toggle('on', Boolean(track?.liked));
  $('np-like').setAttribute('aria-label', track?.liked ? 'Unlike current song' : 'Like current song');
  $('np-like').setAttribute('aria-pressed', Boolean(track?.liked));
  $('np-shuffle').classList.toggle('on', shuffle);
  $('np-shuffle').setAttribute('aria-pressed', shuffle);
  const repeatLabel = ['Repeat off','Repeat queue','Repeat song'][repeat];
  $('np-repeat').replaceChildren(icon('repeat'));
  if (repeat === 2) $('np-repeat').append(node('sup', '1'));
  $('np-repeat').classList.toggle('on', repeat > 0);
  $('np-repeat').setAttribute('aria-label', repeatLabel);
  $('np-repeat').setAttribute('aria-pressed', repeat > 0);
  updateSleepLabel();
  $('np-sound').classList.toggle('on', sound.settings.enabled);
  $('np-options').disabled = !track;
  const next = trackById(queue[0]);
  const caption = node('span');
  const title = next ? `${playerTitle(next)} · ${next.artist}` : 'No songs up next';
  caption.append(node('small', next ? `Queue · ${queue.length} up next` : 'Queue'), document.createTextNode(title));
  $('np-up-next').replaceChildren(icon('queue'), caption, icon('arrow'));
  $('np-up-next').setAttribute('aria-description', title);
}

function continuousPlayControls() {
  const card = node('div', undefined, 'card continuous-play');
  const enabled = Boolean(native.state.autoContinue);
  const toggle = button(enabled ? 'Turn off continuous play' : 'Keep music going', async () => {
    await native.command('autoContinue', {enabled: !enabled});
    queueDialog();
  }, enabled ? 'on' : '', 'Keep music going');
  toggle.setAttribute('aria-pressed', enabled);
  const detail = !enabled ? 'Automatically queue more saved music as you listen. Works with the screen off.'
    : repeat ? 'Ready when repeat is off. Uses only saved songs.'
    : sleepAfterSong ? 'Waiting until your sleep timer is finished.'
    : 'On · Adds saved songs as the queue runs low. Your sleep timer still applies.';
  card.append(toggle, node('p', detail, 'muted'));
  return card;
}

function queueDialog() {
  if (!dialog.open || $('dialog-title').textContent !== 'Play queue') {
    queuePage.query = '';
    queuePage.limit = 150;
  }
  const content = node('div', undefined, 'stack queue-sheet');
  const tools = node('div', undefined, 'actions queue-actions');
  const snapshot = () => { queueUndo = {before: [...queue], current}; };
  const changed = () => {
    queueUndo.after = JSON.stringify(queue);
    savePlayback();
    player();
    queueDialog();
  };
  const canUndo = queueUndo && queueUndo.current === current && queueUndo.after === JSON.stringify(queue);
  if (canUndo) content.append(button('Undo queue change', () => {
    queue = queueUndo.before.filter(trackById);
    queueUndo = null;
    savePlayback();
    player();
    queueDialog();
  }));
  const track = trackById(current);
  if (track) {
    content.append(button('Now playing · ' + track.title, nowPlaying, 'current-in-queue'));
    tools.append(button(
      repeat === 2 ? 'Stop looping song' : 'Loop current song', () => {
        setRepeat(repeat === 2 ? 0 : 2);
        queueDialog();
      }
    ));
  }
  if (!queue.length) content.append(node('p','The queue is empty.'), button('Play my mix', playPersonalMix, 'primary'));
  const ids = [...new Set([current, ...queue])].filter(trackById);
  if (ids.length) tools.append(button('Save as playlist', () => choosePlaylist(ids)));
  content.append(tools);
  if (queue.length) {
    const rows = node('div');
    const duration = queue.reduce((sum, id) => sum + (trackById(id)?.duration || 0), 0);
    content.append(node('small', `${queue.length} up next · ${totalTime(duration)} total`));
    const drawQueue = () => orderedTracks(rows, queue, changed, (id, index) => {
      queue.splice(index, 1);
      playTrack(id);
    }, snapshot, queuePage);
    if (queue.length > 3 || queuePage.query) {
      const input = node('input');
      input.type = 'search'; input.placeholder = 'Find a song in the queue';
      input.setAttribute('aria-label', 'Search queue');
      input.value = queuePage.query;
      input.oninput = () => {
        queuePage.query = input.value; queuePage.limit = 150;
        drawQueue();
      };
      input.onkeydown = event => { if (event.key === 'Enter' && !event.isComposing) input.blur(); };
      content.append(input);
    }
    drawQueue();
    content.append(rows, button('Clear queue', async () => {
      if (native?.state.autoContinue) await native.command('autoContinue', {enabled: false});
      snapshot();
      queue = [];
      changed();
    }));
  }
  if (native) content.insertBefore(continuousPlayControls(), tools.nextSibling);
  modal('Play queue', content);
}

$('close').onclick = closeSheet;
dialog.addEventListener('cancel', event => { event.preventDefault(); backFromSheet(); });
dialog.addEventListener('close', () => { dismissGuard = null; });
$('add').onclick = addMusic;
function newPlaylist() { modal('New playlist', form('Playlist name', 'Playlist name', 'Create', async name => {
  const result = await api('playlists','POST',{name});
  dialog.close();
  navigate(result.id);
  await refresh();
})); }
$('new-playlist').onclick = newPlaylist;
for (const tab of document.querySelectorAll('nav button[data-view]')) tab.onclick = () => navigate(tab.dataset.view);
$('play').onclick = toggle;
$('next').onclick = () => advance();
$('prev').onclick = previous;
$('queue').onclick = queueDialog;
$('now').onclick = nowPlaying;
function updatePlaybackModes() {
  $('shuffle').classList.toggle('on', shuffle);
  $('shuffle').setAttribute('aria-pressed', shuffle);
  const label = ['Repeat off','Repeat queue','Repeat song'][repeat];
  $('repeat').replaceChildren(icon('repeat'));
  if (repeat === 2) $('repeat').append(node('sup', '1'));
  $('repeat').classList.toggle('on', repeat > 0);
  $('repeat').title = label;
  $('repeat').setAttribute('aria-label', label);
  updateNowPlaying();
}
function toggleShuffle() {
  shuffle = !shuffle;
  if (shuffle) shuffleQueue();
  updatePlaybackModes();
  savePlayback();
}
$('shuffle').onclick = toggleShuffle;
function setRepeat(mode) {
  if (fadeRequest) cancelTransition();
  repeat = mode;
  updatePlaybackModes();
  if (native) native.command('repeat', {mode}).catch(error => toast(error.message));
  else savePlayback();
}
$('repeat').onclick = () => {
  const options = node('div', undefined, 'stack');
  for (const [mode, label] of ['Off', 'Repeat queue', 'Loop current song'].entries()) {
    const choice = button(label + (repeat === mode ? ' ✓' : ''), () => {
      setRepeat(mode);
      dialog.close();
    }, repeat === mode ? 'primary' : undefined);
    choice.setAttribute('aria-pressed', repeat === mode);
    options.append(choice);
  }
  modal('Repeat', options);
};
function updateSleepLabel() {
  const control = $('np-sleep');
  if (!control) return;
  const label = control.querySelector('span');
  if (label.textContent !== $('sleep').textContent) label.textContent = $('sleep').textContent;
  control.classList.toggle('on', Boolean(sleepUntil || sleepAfterSong));
}
function updateSleep() {
  const remaining = Math.max(0, Math.ceil((sleepUntil - Date.now()) / 60000));
  $('sleep').textContent = sleepAfterSong ? 'Sleep · end' : sleepUntil ? `Sleep · ${remaining}m` : 'Sleep';
  $('sleep').classList.toggle('on', Boolean(sleepUntil || sleepAfterSong));
  $('sleep').setAttribute('aria-label', sleepAfterSong ? 'Sleep after current song' : sleepUntil ? `Sleep timer: ${remaining} minutes remaining` : 'Sleep timer');
  updateSleepLabel();
}

function soundDialog() {
  const content = node('div', undefined, 'sound-panel');
  const intro = node('p', native ? 'Sound settings apply to native playback, including while the screen is off. Equalizer support depends on your device.' : 'Shape your sound and let songs flow into each other. These settings affect playback on this browser only.', 'muted sound-intro');
  const toggle = button(sound.settings.enabled ? (native ? 'Equalizer on' : 'EQ & crossfade on') : (native ? 'Enable equalizer' : 'Enable EQ & crossfade'), async () => {
    toggle.disabled = true;
    const enabled = !sound.settings.enabled;
    cancelTransition();
    sound.update({enabled});
    try {
      await sound.activate();
      soundDialog();
    } catch (error) {
      sound.update({enabled: false});
      soundDialog();
      toast(error.message);
    }
  }, sound.settings.enabled ? 'primary' : undefined);
  toggle.setAttribute('aria-pressed', sound.settings.enabled);
  toggle.disabled = !sound.supported;
  const presets = node('div', undefined, 'sound-presets');
  const presetButtons = [];
  for (const [name, values] of Object.entries(MusoSound.presets)) {
    const choice = button(name, () => {
      sound.update({bass: values[0], mid: values[1], treble: values[2]});
      soundDialog();
    });
    choice.disabled = !sound.settings.enabled;
    choice.values = values;
    presetButtons.push(choice);
    presets.append(choice);
  }
  function syncPresets() {
    for (const choice of presetButtons) {
      const selected = ['bass', 'mid', 'treble'].every((key, i) => sound.settings[key] === choice.values[i]);
      choice.classList.toggle('primary', selected);
      choice.setAttribute('aria-pressed', selected);
    }
    $('sound').classList.toggle('on', sound.settings.enabled);
  }
  const slider = (key, title, min, max, step, format, disabled = false) => {
    const label = node('label', undefined, 'sound-slider');
    const heading = node('span', undefined, 'sound-slider-heading');
    const value = node('output', format(sound.settings[key]));
    const input = node('input');
    input.type = 'range'; input.min = min; input.max = max; input.step = step; input.value = sound.settings[key];
    input.id = 'sound-' + key;
    input.setAttribute('aria-label', title);
    input.setAttribute('aria-valuetext', value.textContent);
    input.disabled = disabled;
    value.htmlFor = input.id;
    input.oninput = () => {
      if (key === 'crossfade' || key === 'speed') cancelTransition();
      sound.update({[key]: Number(input.value)});
      value.textContent = format(sound.settings[key]);
      input.setAttribute('aria-valuetext', value.textContent);
      syncPresets();
    };
    heading.append(node('span', title), value);
    label.append(heading, input);
    return label;
  };
  const db = value => (value > 0 ? '+' : '') + value + ' dB';
  const eq = node('div', undefined, 'sound-eq');
  eq.append(slider('bass', 'Bass', -6, 6, 1, db, !sound.settings.enabled),
    slider('mid', 'Mids', -6, 6, 1, db, !sound.settings.enabled),
    slider('treble', 'Treble', -6, 6, 1, db, !sound.settings.enabled));
  const transition = node('div', undefined, 'sound-section');
  transition.append(node('h3', 'Smooth transitions'), slider('crossfade', 'Crossfade', 0, 10, 1, value => value ? value + ' seconds' : 'Off', !sound.settings.enabled),
    node('p', 'Overlap the end of a song with the start of the next. Manual skips use a shorter fade. Loop-song and “After this song” keep the full ending.', 'muted'));
  if (native) transition.replaceChildren(node('p', 'Native playback uses gapless transitions where the audio files support them. Crossfade is not included in this Android build.', 'muted'));
  const levels = node('div', undefined, 'sound-section');
  levels.append(slider('volume', 'Volume', 0, 100, 1, value => value + '%'),
    slider('speed', 'Playback speed', .75, 1.5, .05, value => value.toFixed(2) + '×'),
    node('small', 'Speed changes preserve pitch where supported. EQ boosts may lower the overall volume to keep sound clear.'));
  const actions = node('div', undefined, 'actions');
  actions.append(button('Reset sound', () => {
    cancelTransition(); sound.update(MusoSound.defaults); soundDialog();
  }), button('Back to Now Playing', nowPlaying));
  content.append(intro, toggle);
  if (!sound.supported) content.append(node('p', 'This browser does not support EQ or crossfade. Volume and speed controls are still available.', 'muted'));
  content.append(node('h3', 'Equalizer'), presets, eq, transition, levels, actions);
  modal('Sound & transitions', content);
  syncPresets();
}
$('sound').onclick = soundDialog;

function setSleep(until = 0, afterSong = false) {
  if (native) return native.command('sleep', {until, afterSong});
  cancelTransition();
  sleepUntil = until;
  sleepAfterSong = afterSong;
  try { localStorage.setItem(sleepKey, JSON.stringify({until, afterSong})); } catch {}
  scheduleSleepCheck();
  updateSleep();
}

function scheduleSleepCheck() {
  clearTimeout(sleepTimer);
  sleepTimer = sleepUntil ? setTimeout(() => {
    sleepTimer = null;
    checkSleep();
  }, Math.max(1, sleepUntil - Date.now())) : null;
}

function checkSleep(ended = false) {
  if (native) return false;
  if ((sleepUntil && Date.now() >= sleepUntil) || (ended && sleepAfterSong)) {
    setSleep();
    pausePlayback();
    savePlayback();
    toast('Sleep timer finished');
    return true;
  }
  // Timers can fire just before a wall-clock deadline. Re-arm instead of
  // depending on another timeupdate or visibility event to finish the timer.
  if (sleepUntil && sleepTimer === null) scheduleSleepCheck();
  updateSleep();
  return false;
}

function restoreSleep() {
  try {
    const saved = JSON.parse(localStorage.getItem(sleepKey));
    if (saved?.afterSong === true) setSleep(0, true);
    else if (Number.isFinite(saved?.until) && saved.until > Date.now() && saved.until <= Date.now() + 120 * 60000) setSleep(saved.until);
    else setSleep();
  } catch { setSleep(); }
}

$('sleep').onclick = () => {
  const options = node('div', undefined, 'actions');
  const status = sleepAfterSong ? 'Playback will stop at the end of the song, even with repeat enabled.'
    : sleepUntil ? 'Playback pauses at ' + new Date(sleepUntil).toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'}) : 'Choose when playback should pause.';
  const startTimer = async minutes => {
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 120) throw new Error('Choose a whole number from 1 to 120 minutes.');
    await setSleep(Date.now() + minutes * 60000);
    dialog.close();
    toast('Playback will pause in ' + minutes + (minutes === 1 ? ' minute' : ' minutes'));
  };
  for (const minutes of [15, 30, 60, 90]) options.append(button(minutes + ' min', () => startTimer(minutes)));
  if (sleepUntil > Date.now()) options.append(button('Add 15 minutes', async () => {
    const until = Math.min(sleepUntil + 15 * 60000, Date.now() + 120 * 60000);
    await setSleep(until);
    dialog.close();
    toast('Sleep timer extended');
  }));
  const custom = form('Sleep minutes', 'Minutes · 1–120', 'Start timer', value => startTimer(Number(value)));
  custom.classList.add('sleep-custom');
  const minutes = custom.querySelector('input');
  minutes.type = 'number'; minutes.min = '1'; minutes.max = '120'; minutes.step = '1'; minutes.inputMode = 'numeric';
  const endSong = button('After this song', async () => {
    await setSleep(0, true);
    dialog.close();
    toast('Playback will stop after this song');
  });
  endSong.disabled = !current;
  options.append(endSong, button('Turn off', async () => {
    await setSleep();
    dialog.close();
  }));
  modal('Sleep timer', node('p', status), options, custom);
};
bindSeek($('seek'));
for (const element of audioDecks) {
element.onended = () => {
  if (element !== audio) { if (element === fadingOut) finishFade(); return; }
  if (!checkSleep(true)) advance(true);
};
element.onpause = () => {
  if (element !== audio) return;
  if (!element.ended) cancelTransition();
  player(); savePlayback();
};
element.onplay = () => { if (element === audio) { checkSleep(); player(); } };
element.onloadedmetadata = () => {
  if (element !== audio) return;
  if (resumeAt !== null) {
    if (Number.isFinite(audio.duration) && resumeAt < audio.duration) audio.currentTime = resumeAt;
    resumeAt = null;
  }
  position();
};
element.onseeking = () => { if (element === audio) cancelTransition(); };
element.onseeked = () => { if (element === audio) { lastAudioTime = audio.currentTime; savePlayback(); } };
element.ontimeupdate = () => {
  if (element !== audio) return;
  if (checkSleep()) return;
  position();
  if (!audio.paused && Date.now() - lastSavedAt > 3000) savePlayback();
  const elapsed = audio.currentTime - lastAudioTime;
  lastAudioTime = audio.currentTime;
  if (!audio.paused && !audio.seeking && elapsed > 0 && elapsed <= 2) playedSeconds += elapsed;
  if (!counted && current && playedSeconds >= Math.min(5, audio.duration / 2)) {
    counted = true;
    const played = trackById(current);
    api('tracks/' + current + '/played', 'POST').then(() => {
      if (played) {
        played.plays++;
        played.last_played = Date.now() / 1000;
      }
    }).catch(() => {});
  }
  prepareTransition();
};
element.onerror = () => {
  if (element === audio && current) { cancelTransition(); toast('This browser could not read the saved audio.'); }
  else if (element === fadingOut) finishFade();
};
}
if (!native && 'mediaSession' in navigator) {
  for (const [action, callback] of Object.entries({play: () => resumePlayback().catch(() => {}), pause: pausePlayback, nexttrack: () => advance(), previoustrack: previous, seekto: event => seekPlayback(event.seekTime)})) {
    try { navigator.mediaSession.setActionHandler(action, callback); } catch { /* Browser support varies. */ }
  }
}

function resumeAfterReload() {
  let intent;
  try {
    intent = JSON.parse(sessionStorage.getItem('muso.reloadPlayback'));
    sessionStorage.removeItem('muso.reloadPlayback');
  } catch { return; }
  if (!intent || !current || intent.track !== current || intent.sleepUntil && intent.sleepUntil <= Date.now()) return;
  if (performance.getEntriesByType('navigation')[0]?.type !== 'reload') return;
  resumePlayback().catch(error => {
    if (error.name === 'NotAllowedError') toast('Tap Play to resume where you left off.');
  });
}

if (native) {
  $('install').hidden = true;
  let lastPresentation = '', lastNativeIds, lastNativeIndex, lastNativeTracks;
  native.handleBack = () => {
    if (closeTaste) { closeTaste(); return true; }
    if (dialog.open) { backFromSheet(); return true; }
    if (view==='discover' && (priorResults.length || returnToSongs)) {
      backToResults(document.querySelector('.discovery-results'));return true;
    }
    if (selecting) { selecting = false; selected.clear(); }
    else if (filter) {
      const field = searchDock.querySelector('input[aria-label="Filter songs"]');
      if (field) {
        field.value = '';
        field.dispatchEvent(new Event('input', {bubbles:true}));
        return true;
      }
      filter = '';
    }
    else if (view === 'library' && browseGroup) browseGroup = '';
    else if (view === 'library' && browseBy !== 'songs') browseBy = 'songs';
    else if (view === 'library' && activeMix) activeMix = '';
    else {
      if (view === 'library') return false; // Android may background the task at the library root.
      const parent = [...playlists, ...smartLists].some(playlist => playlist.id === view) ? 'playlists'
        : view === 'finds' ? 'discover' : 'library';
      navigate(parent);
      return true;
    }
    render();
    return true;
  };
  window.addEventListener('muso-native-error', event => toast(event.detail));
  native.onState = (state, fromCommand) => {
    const ids = state.ids || [];
    const changed = fromCommand || ids !== lastNativeIds || state.index !== lastNativeIndex || tracks !== lastNativeTracks || state.current !== current;
    const previousPresentation = lastPresentation;
    const previousCurrent = current, previousQueue = changed && dialog.open && $('dialog-title').textContent === 'Play queue' ? JSON.stringify(queue) : '';
    current = state.current || '';
    if (changed) {
      history = ids.slice(0, state.index).filter(trackById);
      const updated = ids.slice(state.index + 1).filter(trackById);
      // An acknowledged edit may have identical values. Preserve the open
      // editor's array so subsequent moves still reach the native queue.
      if (updated.length !== queue.length || updated.some((id,i) => id !== queue[i])) queue = updated;
      lastNativeIds = ids; lastNativeIndex = state.index; lastNativeTracks = tracks;
    }
    repeat = state.repeat || 0;
    shuffle = Boolean(state.shuffle);
    sleepUntil = state.sleepUntil || 0;
    sleepAfterSong = Boolean(state.sleepAfterSong);
    sound.settings = {...MusoSound.defaults, ...state.sound, crossfade: 0};
    const presentation = JSON.stringify([current, state.playing, state.canNext, repeat, shuffle, queue.length, queue[0], sound.settings.enabled, state.error, state.buffering, state.autoContinue, sleepAfterSong]);
    updateSleep();
    if (presentation !== lastPresentation) {
      lastPresentation = presentation;
      updatePlaybackModes(); player();
    } else position();
    if (changed && dialog.open && $('dialog-title').textContent === 'Play queue' && (current !== previousCurrent || JSON.stringify(queue) !== previousQueue || previousPresentation !== presentation)) queueDialog();
  };
  const shared = () => {
    if (!native.shared || !libraryReady) return;
    const value = native.shared;
    native.shared = '';
    closeTaste?.('share');
    if (playlistLink(value)) {
      copyPlaylist(value,true);
      return;
    }
    addMusic();
    const input = dialog.querySelector('input[aria-label="Music link"]');
    if (input) input.value = value;
  };
  deliverSharedMusic=shared;
  window.addEventListener('muso-share', shared);
  if (native.shared) shared();
}
const launch = new URLSearchParams(location.search);
if (launch.has('imports')) view = 'imports';
else if (launch.has('discover')) view = 'discover';
// On failure the reconnect controls also need to be reachable.
initializeLibrary().finally(() => { native?.present?.(); }).then(poll).catch(error => toast(error.message));
document.addEventListener('visibilitychange', () => {
  saveBrowsing();
  if (document.visibilityState !== 'visible') return;
  checkSleep();
  initializeLibrary().then(poll).catch(() => {});
});
window.addEventListener('pagehide', () => {
  saveBrowsing();
  if (!native && (current || queue.length)) savePlayback();
  try {
    if (current && !audio.paused && !audio.ended) {
      sessionStorage.setItem('muso.reloadPlayback', JSON.stringify({track: current, sleepUntil}));
    } else {
      sessionStorage.removeItem('muso.reloadPlayback');
    }
  } catch { /* The saved queue remains available when session storage is disabled. */ }
});
window.addEventListener('scroll', () => {
  clearTimeout(browsingTimer); browsingTimer = setTimeout(saveBrowsing, 200);
}, {passive: true});
setInterval(() => {
  if (document.visibilityState === 'visible') {
    checkSleep();
    initializeLibrary().then(poll).catch(() => {});
  }
}, 3500);
setInterval(async () => {
  if (!libraryReady || discoveryPolling || document.visibilityState !== 'visible') return;
  discoveryPolling = true;
  try {
    const status = await api('discovery');
    if (JSON.stringify(status) !== JSON.stringify(daily)) {
      await refresh({prune:false});
    }
  } catch { /* A stopped server will be checked again on the next tick. */ }
  finally { discoveryPolling = false; }
}, 5000);

let installPrompt;
const installButton = $('install');
installButton.hidden = Boolean(native) || window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  installPrompt = event;
});
window.addEventListener('appinstalled', () => {
  installPrompt = null;
  installButton.hidden = true;
});
installButton.onclick = async () => {
  if (installPrompt) {
    const prompt = installPrompt;
    installPrompt = null;
    await prompt.prompt();
    if ((await prompt.userChoice).outcome === 'accepted') installButton.hidden = true;
  } else {
    modal('Install Muso', node('p', 'Open your browser menu and choose Install app or Add to Home screen.'));
  }
};
if (!native && 'serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

