// Playlist edits and browsing recovery against the real Flask API.
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM} = require('jsdom');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check) {
  for (let i = 0; i < 200; i++) { if (await check()) return; await wait(15); }
  throw Error('Timed out waiting for playlists');
}
(async () => {
  const server = spawn(process.env.MUSO_TEST_PYTHON || 'python3', [path.join(__dirname, 'serve_listening_fixture.py')]);
  const windows = []; let logs = '';
  server.stderr.on('data', data => logs += data);
  try {
    const url = await new Promise((resolve, reject) => {
      let output = ''; const timer = setTimeout(() => reject(Error(logs || 'No fixture')), 15000);
      server.on('error', reject);
      server.stdout.on('data', data => { output += data; const match = output.match(/http:\/\/127\.0\.0\.1:\d+/); if (match) { clearTimeout(timer); resolve(match[0]); } });
    });
    const html = await (await fetch(url)).text();
    const app = fs.readFileSync(path.join(__dirname, '../static/app.js'), 'utf8');
    const mixes = fs.readFileSync(path.join(__dirname, '../static/mixes.js'), 'utf8');
    const sound = fs.readFileSync(path.join(__dirname, '../static/sound.js'), 'utf8');
    async function open(storage = {}, query = '') {
      const w = new JSDOM(html, {url: url + query, runScripts: 'outside-only', pretendToBeVisual: true}).window;
      windows.push(w);
      w.fetch = (endpoint, options) => fetch(new URL(endpoint, url), options);
      w.AbortController = AbortController; w.matchMedia = () => ({matches: false}); w.confirm = () => true;
      w.scrollTo = ({top}) => { Object.defineProperty(w, 'scrollY', {value: top, configurable: true}); };
      const dialog = w.document.getElementById('dialog');
      dialog.showModal = () => { dialog.open = true; };
      dialog.close = () => { dialog.open = false; dialog.dispatchEvent(new w.Event('close')); };
      w.HTMLMediaElement.prototype.load = () => {};
      w.HTMLMediaElement.prototype.pause = () => {};
      w.HTMLMediaElement.prototype.play = () => { throw Error('Restoring browsing must not start music'); };
      for (const [key, value] of Object.entries(storage)) w.localStorage.setItem(key, value);
      w.eval(sound); w.eval(mixes); w.eval(app + '\nwindow.ui = {api, refresh, navigate};');
      await until(() => w.document.getElementById('status').textContent.includes('On this device'));
      return w;
    }
    let w = await open(), d = w.document;
    const click = async (label, root = d) => {
      const control = [...root.querySelectorAll('button')].find(el => (el.getAttribute('aria-label') || el.textContent) === label);
      assert.ok(control, 'Missing ' + label); assert.equal(control.disabled, false, 'Disabled ' + label);
      control.click(); await wait(20);
    };
    const input = (label, value) => {
      const el = d.querySelector(`[aria-label="${label}"]`); assert.ok(el, label);
      el.value = value; el.dispatchEvent(new w.Event('input')); return el;
    };
    const library = () => w.ui.api('library');
    for (let i = 0; i < 65; i++) await w.ui.api('playlists', 'POST', {name: 'Café evening ' + String(i).padStart(2, '0'), tracks: i === 64 ? ['0', '1', '2'] : ['1']});
    await w.ui.refresh(); await click('Playlists');
    assert.equal(d.querySelectorAll('.playlist-card').length, 60);
    await click('Show more playlists'); assert.equal(d.querySelectorAll('.playlist-card').length, 66);
    input('Filter playlists', 'evening cafe 64');
    assert.equal(d.querySelectorAll('.playlist-card').length, 1);
    assert.equal(d.querySelector('.playlist-card strong').textContent, 'Café evening 64');
    await click('Clear playlist search');
    const sort = d.querySelector('[aria-label="Sort playlists"]'); sort.value = 'size'; sort.dispatchEvent(new w.Event('change'));
    assert.equal(d.querySelector('.playlist-card strong').textContent, 'Café evening 64');
    await click('Café evening 64', d.querySelector('.playlist-grid'));
    input('Filter songs', 'Artist');
    w.scrollTo({top: 284}); w.dispatchEvent(new w.Event('pagehide'));
    const stored = w.localStorage.getItem('muso.browsing.v1');
    w.close(); w = await open({'muso.browsing.v1': stored}); d = w.document;
    assert.equal(d.getElementById('heading').textContent, 'Café evening 64');
    assert.equal(d.querySelector('[aria-label="Filter songs"]').value, 'Artist'); assert.equal(w.scrollY, 284);
    await click('Edit Café evening 64');
    const dialog = d.getElementById('dialog');
    let confirmations = 0;
    w.confirm = () => { confirmations++; return false; };
    input('Playlist name', 'Evening revised'); await click('Move Blue up', dialog);
    assert.match(dialog.querySelector('.edit-status').textContent, /Unsaved changes/);
    await click('Close'); assert.equal(dialog.open, true);
    const escape = new w.Event('cancel', {cancelable: true}); dialog.dispatchEvent(escape);
    assert.equal(escape.defaultPrevented, true); assert.equal(dialog.open, true); assert.equal(confirmations, 2);
    await click('Undo edits', dialog);
    assert.equal(dialog.querySelector('[aria-label="Playlist name"]').value, 'Café evening 64');
    assert.match(dialog.querySelector('.ordered-title').textContent, /^Amber/);
    await click('Close'); assert.equal(dialog.open, false); assert.equal(confirmations, 2);
    await click('Edit Café evening 64');
    input('Playlist name', 'Evening revised'); await click('Remove Amber', dialog);
    // Simulate another session changing the playlist; a failed save must retain this draft.
    const playlist = (await library()).playlists.find(p => p.name === 'Café evening 64');
    await w.ui.api('playlists/' + playlist.id, 'PATCH', {tracks: ['0', '2']});
    dialog.querySelector('form').dispatchEvent(new w.Event('submit', {cancelable: true}));
    await until(() => d.getElementById('dialog-notice'));
    assert.equal(dialog.open, true); assert.equal(dialog.querySelector('[aria-label="Playlist name"]').value, 'Evening revised');
    assert.match(dialog.querySelector('.edit-status').textContent, /Unsaved changes/);
    assert.deepEqual(Array.from((await library()).playlists.find(p => p.id === playlist.id).tracks), ['0', '2']);
    w.confirm = () => true; await click('Close'); await w.ui.refresh();
    await click('Edit Café evening 64'); input('Playlist name', 'Evening revised');
    const originalFetch = w.fetch; let finishSave;
    w.fetch = async (endpoint, options) => {
      if (endpoint === '/api/playlists/' + playlist.id && options?.method === 'PATCH') await new Promise(resolve => finishSave = resolve);
      return originalFetch(endpoint, options);
    };
    dialog.querySelector('form').dispatchEvent(new w.Event('submit', {cancelable: true}));
    await until(() => finishSave);
    await click('Close'); assert.equal(dialog.open, true, 'Do not dismiss a save in flight');
    finishSave(); await until(() => !dialog.open); await until(() => d.getElementById('heading').textContent === 'Evening revised');
    w.fetch = originalFetch;
    await click('Library'); await click('Options for Dawn'); await click('Add to playlist…', dialog);
    assert.equal(dialog.querySelectorAll('.playlist-choice').length, 60);
    input('Find a playlist', 'evening revised');
    assert.equal(dialog.querySelectorAll('.playlist-choice').length, 1);
    await click('Evening revised', dialog); await until(() => !dialog.open);
    assert.deepEqual(Array.from((await library()).playlists.find(p => p.id === playlist.id).tracks), ['0', '2', '3']);
    await click('Options for Dawn'); await click('Add to playlist…', dialog); input('Find a playlist', 'evening revised');
    assert.equal(dialog.querySelector('.playlist-choice').disabled, true);
    await click('Close');
    // Corrupt or deleted context is ignored; deep links still take precedence.
    for (const state of ['{', JSON.stringify({view:'missing-playlist', filter:'hidden'}), JSON.stringify({view:'library', filter:12, activeMix:'missing', libraryPage:{key:[], limit:Infinity}})]) {
      const other = await open({'muso.browsing.v1': state});
      assert.equal(other.document.getElementById('heading').textContent, 'Your rotation.');
      assert.equal(other.document.querySelectorAll('.track').length, 4); other.close();
    }
    const deepLink = await open({'muso.browsing.v1': stored}, '?discover=1');
    assert.equal(deepLink.document.getElementById('heading').textContent, 'Find your next.');
    console.log('PASS: playlist search/sort/pagination; chooser matching; saved browse/scroll; unsaved edit/undo/escape; conflict retention; in-flight save guard; safe stale-context fallback');
  } finally { for (const w of windows) w.close(); server.kill(); }
})().catch(error => {console.error(error); process.exitCode = 1;});
