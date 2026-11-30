const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM} = require('jsdom');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(predicate) {
  for (let i = 0; i < 200; i++) { if (await predicate()) return; await wait(20); }
  throw new Error('Timed out waiting for native UI');
}
(async () => {
  const server = spawn(process.env.MUSO_TEST_PYTHON || 'python3', [path.join(__dirname, 'serve_listening_fixture.py')]);
  let dom, logs = '';
  server.stderr.on('data', chunk => logs += chunk);
  try {
    const url = await new Promise((resolve, reject) => {
      let output = '';
      server.on('error', reject);
      server.stdout.on('data', chunk => { output += chunk; const match = output.match(/http:\/\/127\.0\.0\.1:\d+/); if (match) resolve(match[0]); });
    });
    const html = await (await fetch(url)).text();
    dom = new JSDOM(html, {url: 'https://muso.android.localhost/', runScripts:'outside-only', pretendToBeVisual:true});
    const w = dom.window, d = w.document;
    w.matchMedia = () => ({matches:false}); w.scrollTo = () => {}; w.confirm = () => true;
    d.getElementById('dialog').showModal = function(){this.open=true;};
    d.getElementById('dialog').close = function(){this.open=false;};
    const token = d.querySelector('meta[name=muso-token]').content;
    const calls = [];
    let transfer = {phase:'idle'}, phoneImport = {phase:'idle'};
    const state = {ids:[], index:0, current:'', position:0, duration:120, playing:false, repeat:0, shuffle:false, sound:{}, sleepUntil:0, sleepAfterSong:false};
    w.HTMLMediaElement.prototype.play = () => { throw new Error('Android must not play browser audio'); };
    w.MusoBridge = {postMessage(raw) {
      const request = JSON.parse(raw), {id,action,args} = request;
      setTimeout(async () => {
        try {
          let result;
          if (action === 'api') {
            const response = await fetch(url + '/api/' + args.path, {method:args.method, headers:{'X-Muso-Token':token,'Content-Type':'application/json'}, body:args.body ? JSON.stringify(args.body):undefined});
            result = {status:response.status, data:await response.json()};
          } else if (action === 'import') {
            if (args.op === 'choose') phoneImport = {phase:'choosing',message:'Choose audio files from your phone…'};
            if (args.op === 'cancel') phoneImport = {...phoneImport,phase:'cancelled',message:'Import stopped. Your saved songs are safe.'};
            if (args.op === 'dismiss') phoneImport = {phase:'idle'};
            result = phoneImport;
          } else if (action === 'transfer') {
            calls.push({action, ...args});
            if (args.op === 'choose') transfer = {phase:'ready', filename:'Termux.zip', preview:{tracks:100, playlists:4, liked:20, events:500, matches:2, bytes:10000, canImport:true}};
            if (args.op === 'start') transfer = {phase:'importing', message:'Importing song', completed:1, total:100};
            if (args.op === 'discard') transfer = {phase:'idle'};
            result = transfer;
          } else {
            calls.push(args);
            if (args.op === 'load' || args.op === 'queue' && state.current === args.current) {
              state.ids = args.ids; state.index = args.index || 0; state.current = state.ids[state.index] || '';
              state.repeat = args.repeat; state.shuffle = args.shuffle;
              if (args.op === 'load') {state.playing=true; state.position=0;}
            }
            if (args.op === 'next' && state.index + 1 < state.ids.length) {state.index++;state.current=state.ids[state.index];state.position=0;}
            if (args.op === 'prune') {
              const current=state.current;
              assert.equal(args.ids, undefined, 'Refresh must not send the entire library as a playback queue');
              const available=(await (await fetch(url+'/api/library')).json()).tracks.map(t=>t.id);
              state.ids=state.ids.filter(id=>available.includes(id));
              state.index=Math.max(0,state.ids.indexOf(current));state.current=state.ids[state.index]||'';
            }
            state.canNext=state.index+1<state.ids.length;
            if (args.op === 'repeat') state.repeat=args.mode;
            if (args.op === 'pause') state.playing=false;
            if (args.op === 'play') state.playing=true;
            if (args.op === 'seek') state.position=args.seconds;
            if (args.op === 'sleep') {state.sleepUntil=args.until;state.sleepAfterSong=args.afterSong;}
            if (args.op === 'sound') state.sound=args.settings;
            if (args.op === 'autoContinue') state.autoContinue=args.enabled;
            result=state;
          }
          w.MusoAndroid.resolve(id, JSON.parse(JSON.stringify(result)), null);
        } catch (e) {w.MusoAndroid.resolve(id,null,e.message);}
      },1);
    }};
    for (const file of ['android.js','sound.js','mixes.js','app.js']) w.eval(fs.readFileSync(path.join(__dirname,'../static',file),'utf8') + (file === 'app.js' ? '\nwindow.testQueue = addToQueue; window.testRepeat = setRepeat;' : ''));
    await until(() => d.querySelectorAll('.track').length === 4);
    assert.equal(d.getElementById('install').hidden,true);
    const click = async text => { const el=[...d.querySelectorAll('button')].find(b=>(b.getAttribute('aria-label')||b.textContent)===text);assert.ok(el,text);el.click();await wait(30);};
    const back = (handled = true) => assert.equal(w.MusoAndroid.handleBack(), handled);
    const heading = () => d.getElementById('heading').textContent;
    const opsBeforeBack = calls.filter(c => c.op && c.op !== 'state').length;
    await click('Playlists');
    d.querySelector('.playlist-card').click(); await until(() => heading() === 'Sample playlist');
    const search = d.querySelector('[aria-label="Filter songs"]');
    search.value = 'Amber'; search.dispatchEvent(new w.Event('input'));
    await click('Select songs');
    d.querySelector('[aria-label="Select Amber"]').click();
    await click('Add music');
    back(); assert.equal(d.getElementById('dialog').open, false);
    assert.equal(d.querySelector('[aria-label="Select Amber"]').checked, true);
    back(); assert.equal(d.querySelector('[aria-label="Select Amber"]'), null);
    assert.equal(d.querySelector('[aria-label="Filter songs"]').value, 'Amber');
    back(); assert.equal(d.querySelector('[aria-label="Filter songs"]').value, '');
    assert.equal(heading(), 'Sample playlist');
    await click('Edit Sample playlist');
    const playlistName = d.querySelector('[aria-label="Playlist name"]');
    playlistName.value = 'Unfinished name'; playlistName.dispatchEvent(new w.Event('input'));
    w.confirm = () => false;
    back(); assert.equal(d.getElementById('dialog').open, true);
    assert.equal(playlistName.value, 'Unfinished name');
    w.confirm = () => true;
    back(); assert.equal(d.getElementById('dialog').open, false);
    assert.equal(heading(), 'Sample playlist');
    back(); assert.equal(heading(), 'Your playlists.');
    back(); assert.equal(heading(), 'Your rotation.');
    await click('Your favourites'); await click('Artists');
    const artists = d.querySelector('[aria-label="Choose artist"]');
    artists.selectedIndex = 1; artists.dispatchEvent(new w.Event('change'));
    back(); assert.equal(d.querySelector('[aria-label="Choose artist"]').value, '');
    back(); assert.equal(d.querySelector('[aria-label="Choose artist"]'), null);
    back(); assert.equal(heading(), 'Your rotation.');
    await click('Discover'); await click('View Daily Finds');
    back(); assert.equal(heading(), 'Find your next.');
    back(); assert.equal(heading(), 'Your rotation.');
    back(false); // Only the root falls through to Android's background action.
    assert.equal(calls.filter(c => c.op && c.op !== 'state').length, opsBeforeBack);
    w.testQueue(['0','1']);
    await until(() => state.ids.length === 2);
    assert.equal(state.playing,false,'Queuing does not autoplay');
    await click('Play all');
    await until(() => state.playing);
    assert.equal(state.ids.length-state.index,4);
    const initialIndex=state.index;
    const playing=state.current;
    const playingQueue = [...state.ids];
    await click('Liked songs'); await click('Open Now Playing');
    back(); assert.equal(heading(), 'Liked songs');
    back(); assert.equal(heading(), 'Your rotation.');
    assert.equal(state.playing, true); assert.equal(state.current, playing);
    assert.deepEqual(state.ids, playingQueue);
    d.getElementById('play').click();await until(()=>!state.playing);
    d.getElementById('play').click();await until(()=>state.playing);
    await click('Refresh');assert.equal(state.current,playing);assert.equal(state.playing,true);
    await click('Open Now Playing');
    assert.equal(d.getElementById('np-title').textContent,d.getElementById('now-title').textContent);
    d.getElementById('np-next').click();await until(()=>state.current!==playing);
    assert.equal(calls.at(-1).op,'next');
    assert.equal(state.index,initialIndex+1);
    // A transition made by the Android service is reflected without reloading the library.
    state.index=initialIndex+2;state.current=state.ids[state.index];state.position=19;
    await w.MusoAndroid.poll();
    assert.equal(d.getElementById('now-title').textContent,['Amber','Blue','Coral','Dawn'][Number(state.current)]);
    assert.equal(d.getElementById('elapsed').textContent,'0:19');
    d.getElementById('dialog').close();
    await click('Add music');
    await click('Choose audio files');
    assert.equal(d.getElementById('choose-audio').disabled,true);
    phoneImport = {phase:'importing',job:'phone-job',total:3,completed:1,saved:1,duplicates:0,errors:[],message:'Importing a song…'};
    await until(()=>d.querySelector('#audio-import-status progress')?.value===1);
    d.getElementById('dialog').close(); await click('Add music');
    await until(()=>d.querySelector('#audio-import-status progress')?.value===1);
    await click('Stop import');
    assert.ok(d.getElementById('audio-import-status').textContent.includes('1 imported'));
    assert.equal(d.getElementById('choose-audio').disabled,false);
    phoneImport = {phase:'done',job:'phone-job',total:3,completed:3,saved:2,duplicates:1,errors:['Broken file'],message:'Audio import finished.'};
    await until(()=>d.getElementById('audio-import-status').textContent.includes('2 imported · 1 already saved'));
    assert.equal(d.getElementById('choose-audio').disabled,false);
    assert.ok(d.getElementById('audio-import-status').textContent.includes('Broken file'));
    await click('Dismiss import result');
    await click('Transfer & backup');
    assert.ok(d.querySelector('.transfer-guide').textContent.includes('Save Termux export tool'));
    await click('Copy command');
    assert.equal(calls.at(-1).text,'python ~/storage/downloads/Muso-transfer.py');
    await click('Choose backup ZIP');
    assert.equal(d.querySelector('.transfer-stats dd').textContent,'100');
    assert.equal(calls.filter(c=>c.action==='transfer'&&c.op==='start').length,0,'Preview must not start importing');
    await click('Import into Muso');
    assert.equal(d.querySelector('.transfer-live progress').value,1);
    assert.equal(d.querySelector('.transfer-guide').hidden,true);
    // Closing and reopening the transfer sheet reconnects to the active native job.
    d.getElementById('dialog').close(); await click('Add music'); await click('Transfer & backup');
    assert.equal(d.querySelector('.transfer-live progress').value,1);
    transfer = {phase:'done',kind:'import',message:'Library transfer finished.',result:{saved:98,duplicates:2,errors:[]}};
    await until(()=>d.querySelector('.transfer-live').textContent.includes('98 songs added'));
    await click('Transfer another backup');
    transfer = {phase:'interrupted',canRetry:true,message:'Transfer interrupted.'};
    await until(()=>d.querySelector('.transfer-live').textContent.includes('Retry import safely'));
    await click('Retry import safely');
    assert.equal(d.querySelector('.transfer-live progress').value,1);
    await w.MusoAndroid.command('load',{current:'0',ids:['0','1','2'],index:0,repeat:0,shuffle:false});
    const skipping=w.MusoAndroid.command('next');
    w.testRepeat(2);
    await skipping;
    await until(()=>state.current==='1'&&state.repeat===2);
    assert.deepEqual(state.ids,['0','1','2'],'Rapid repeat changes must not rewrite a pre-skip queue');
    d.getElementById('dialog').close();
    await click('Library'); await click('Options for Coral'); await click('Instant mix from this song');
    await until(()=>d.getElementById('dialog-title').textContent==='Instant mix');
    const previewTitles=[...d.querySelectorAll('.mix-preview strong')].map(el=>el.textContent);
    assert.equal(previewTitles[0],'Coral'); assert.equal(previewTitles.length,4);
    assert.equal(state.current,'1','Preview must not interrupt the existing song');
    assert.deepEqual(state.ids,['0','1','2'],'Preview must retain the existing queue');
    const expectedMix=previewTitles.map(title=>String(['Amber','Blue','Coral','Dawn'].indexOf(title)));
    await click('Play mix'); await until(()=>state.current==='2');
    assert.deepEqual(state.ids,expectedMix,'Native playback follows the preview exactly');
    assert.equal(state.repeat,0,'Play mix exits single-song repeat'); assert.equal(state.shuffle,false);
    await click('Discover'); await click('Create instant mix');
    await until(()=>d.querySelector('.mix-preview'));
    await click('Save to playlist');
    d.querySelector('[aria-label="New playlist name"]').value='Offline mix';
    d.querySelector('#dialog form').dispatchEvent(new w.Event('submit',{cancelable:true}));
    await until(()=>!d.getElementById('dialog').open);
    const mixedLibrary=await (await fetch(url+'/api/library')).json();
    assert.equal(mixedLibrary.playlists.find(p=>p.name==='Offline mix').tracks.length,4);
    await click('Create instant mix');
    const style=d.querySelector('[aria-label="Mix style"]'), length=d.querySelector('[aria-label="Mix length"]');
    style.value='favourites'; style.dispatchEvent(new w.Event('change'));
    length.value='15'; length.dispatchEvent(new w.Event('change'));
    await click('Close'); await click('Create instant mix');
    assert.equal(d.querySelector('[aria-label="Mix style"]').value,'favourites');
    assert.equal(d.querySelector('[aria-label="Mix length"]').value,'15');
    await click('Close'); await click('Play my mix');
    await until(()=>state.playing && state.ids.length===4);
    d.getElementById('queue').click(); await until(()=>d.querySelector('.continuous-play'));
    await click('Keep music going');
    assert.equal(state.autoContinue,true);
    assert.equal(d.querySelector('.continuous-play button').getAttribute('aria-pressed'),'true');
    await click('Clear queue'); await until(()=>state.ids.length===1);
    assert.equal(state.autoContinue,false,'Explicit clearing stops automatic additions');
    await click('Close');
    d.getElementById('sleep').click();
    const minutes=d.querySelector('[aria-label="Sleep minutes"]');
    minutes.value='7'; minutes.closest('form').dispatchEvent(new w.Event('submit',{cancelable:true}));
    await until(()=>!d.getElementById('dialog').open);
    assert.ok(Math.abs(state.sleepUntil-Date.now()-7*60000)<2000);
    const timerBefore=state.sleepUntil;
    d.getElementById('sleep').click(); await click('Add 15 minutes');
    assert.equal(state.sleepUntil,timerBefore+15*60000);
    d.getElementById('sleep').click(); await click('Turn off');
    assert.equal(state.sleepUntil,0);
    await click('Discover'); await click('Discovery settings');
    await until(()=>d.querySelector('[aria-label="Discovery direction"]'));
    const choose=(name,value)=>{d.querySelector(`[aria-label="${name}"]`).value=value;};
    choose('Discovery direction','adventurous'); choose('Starting point','liked');
    choose('Genre or style guidance','Urdu pop, indie soul'); choose('Songs per manual batch','3');
    d.querySelector('[aria-label="Include live and session recordings"]').checked=false;
    w.confirm=()=>false; back(); assert.equal(d.getElementById('dialog').open,true,'Back protects unsaved settings');
    w.confirm=()=>true;
    d.querySelector('.discovery-settings').dispatchEvent(new w.Event('submit',{cancelable:true}));
    await until(()=>!d.getElementById('dialog').open);
    await click('Discovery settings');
    await until(()=>d.querySelector('[aria-label="Discovery direction"]'));
    assert.equal(d.querySelector('[aria-label="Discovery direction"]').value,'adventurous');
    assert.equal(d.querySelector('[aria-label="Songs per manual batch"]').value,'3');
    assert.equal(d.querySelector('[aria-label="Genre or style guidance"]').value,'Urdu pop, indie soul');
    assert.equal(d.querySelector('[aria-label="Include live and session recordings"]').checked,false);
    await click('Close'); await click('Discover Now');
    await until(()=>[...d.querySelectorAll('button')].find(b=>b.textContent==='Stop batch')?.hidden===false);
    await click('Stop batch');
    assert.equal((await (await fetch(url+'/api/discovery')).json()).manual.status,'cancelled');
    await click('Library'); await click('Options for Amber'); await click('Skip this artist in discovery');
    await click('Discover'); await click('Exclusions');
    await until(()=>d.querySelector('.discovery-exclusion'));
    assert.equal(d.querySelector('.discovery-exclusion strong').textContent,'Artist 0');
    await click('Restore Artist 0');
    assert.equal(d.querySelectorAll('.discovery-exclusion').length,0);
    await click('Close'); await click('How it works');
    assert.equal(d.querySelectorAll('.discovery-help a').length,3);
    await click('Close');
    console.log('PASS: discovery settings persist through native bridge; Back protects edits; cancel, exclusions and sources');
    console.log('PASS: remembered personal mixes, continuous-play opt-in and clear, custom and extended sleep timers');
    console.log('PASS: offline mix preview, native play order, repeat reset and playlist saving');
    console.log('PASS: Next + repeat race;  Android Back, library hierarchy and playback preservation; transfer preview, explicit start, progress, reconnect, results and retry; native bridge, full library, controls, queue, background state reconciliation, no web audio, refresh preservation');
  } catch (error) {console.error(logs);throw error;}
  finally {dom?.window.close();server.kill('SIGTERM');}
})().catch(error=>{console.error(error);process.exitCode=1;});
