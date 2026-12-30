// Large-library UI against the real backend: bounded DOM, complete search/selection/queue.
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM} = require('jsdom');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(predicate) { for (let i=0;i<250;i++) { if(await predicate())return; await wait(20); } throw Error('Large-library condition timed out'); }
(async()=>{
  const server=spawn(process.env.MUSO_TEST_PYTHON||'python3',[path.join(__dirname,'serve_listening_fixture.py')],{env:{...process.env,MUSO_TEST_EXTRA_TRACKS:'12000'}});
  let dom,logs='';server.stderr.on('data',chunk=>logs+=chunk);
  try {
    const url=await new Promise((resolve,reject)=>{let output='';server.on('error',reject);server.stdout.on('data',c=>{output+=c;const match=output.match(/http:\/\/127\.0\.0\.1:\d+/);if(match)resolve(match[0]);});});
    const html=await(await fetch(url)).text();
    dom=new JSDOM(html,{url:'https://muso.android.localhost/',runScripts:'outside-only',pretendToBeVisual:true});
    const w=dom.window,d=w.document;
    w.matchMedia=()=>({matches:false});w.scrollTo=()=>{};
    d.getElementById('dialog').showModal=function(){this.open=true;};d.getElementById('dialog').close=function(){this.open=false;};
    const token=d.querySelector('meta[name=muso-token]').content;
    const state={ids:[],index:0,current:'',playing:false,repeat:0,shuffle:false};
    w.MusoBridge={postMessage(raw){const {id,action,args}=JSON.parse(raw);setTimeout(async()=>{try{
      let result;
      if(action==='api'){
        const response=await fetch(url+'/api/'+args.path,{method:args.method,headers:{'X-Muso-Token':token,'Content-Type':'application/json'},body:args.body?JSON.stringify(args.body):undefined});
        result={status:response.status,data:await response.json()};
      }else if(action==='playback'){
        if(args.op==='prune')assert.equal(args.ids,undefined,'Do not pass 12,004 library entries into the native queue resolver');
        if(args.op==='load'||args.op==='queue'){state.ids=args.ids;state.index=args.index||0;state.current=state.ids[state.index];if(args.op==='load')state.playing=true;}
        if(args.op==='pause')state.playing=false;
        result=state;
      }else result={phase:'idle'};
      w.MusoAndroid.resolve(id,JSON.parse(JSON.stringify(result)),null);
    }catch(error){w.MusoAndroid.resolve(id,null,error.message);}},0);}};
    for(const file of ['android.js','sound.js','mixes.js','app.js'])w.eval(fs.readFileSync(path.join(__dirname,'../static',file),'utf8'));
    const click=async text=>{const button=[...d.querySelectorAll('button')].find(b=>(b.getAttribute('aria-label')||b.textContent)===text);assert.ok(button,text);button.click();await wait(35);};
    const search=text=>{const field=d.querySelector('[aria-label="Filter songs"]');field.value=text;field.dispatchEvent(new w.Event('input'));};
    await until(()=>d.querySelectorAll('.track').length===150);
    assert.ok(d.querySelector('.results-count').textContent.includes('12004 songs'));
    await click('Show 150 more songs');assert.equal(d.querySelectorAll('.track').length,300);
    search('beyonce cafe');
    assert.deepEqual([...d.querySelectorAll('.song mark')].map(m=>m.textContent),['Beyoncé','Café']);
    search('');
    assert.equal(d.querySelectorAll('.track').length,300,'Clearing a search preserves the loaded pages');
    await click('Select songs');await click('Select matching');
    assert.equal(d.querySelector('.selection-bar strong').textContent,'12004 selected');
    await click('Queue selected');assert.equal(state.ids.length,0);
    assert.ok(d.getElementById('toast').textContent.includes('10,000'));
    await click('Done selecting');
    search('beyonce cafe');assert.equal(d.querySelectorAll('.track').length,1);assert.ok(d.querySelector('.track').textContent.includes('Beyoncé Café'));
    d.querySelector('.track .song').click();
    search('');
    await until(()=>state.current==='large-11999');
    assert.equal(state.ids.length,16,'A single match gets a bounded offline continuation');
    assert.equal(new Set(state.ids).size,16,'No duplicate IDs in the search queue');
    search('Focus');assert.equal(d.querySelectorAll('.track').length,150);
    assert.ok(d.querySelector('.results-count').textContent.includes('520 songs'));
    await click('Play all');await until(()=>state.ids.length===520);
    const playing=state.current;
    await click('Show 150 more songs');await click('Show 150 more songs');await click('Show 70 more songs');
    assert.equal(d.querySelectorAll('.track').length,520);
    assert.ok(d.querySelector('.library-pages').textContent.includes('Showing 520 of 520'));
    assert.equal(state.current,playing);assert.equal(state.playing,true);
    await click('Like '+d.querySelector('.track .song strong').textContent);
    await until(()=>d.querySelectorAll('.track').length===520);
    assert.equal(state.current,playing);assert.equal(state.ids.length,520);
    d.getElementById('queue').click();await wait(35);
    assert.equal(d.querySelectorAll('.ordered-track').length,150);
    await click('Show 150 more in this list');assert.equal(d.querySelectorAll('.ordered-track').length,300);
    await click('Clear queue');await until(()=>state.ids.length===1);
    await click('Undo queue change');await until(()=>state.ids.length===520);
    assert.equal(d.querySelectorAll('.ordered-track').length,300,'Keep the visible queue section after edits');
    assert.equal(state.current,playing);
    console.log('PASS: paged queue clear/undo retains hidden songs;  12,004-song library, bounded initial rendering, full-library search, accents, complete selection, queue limit, full filtered playback, pagination and refresh preservation');
  }catch(error){console.error(logs.slice(-2000));throw error;}finally{dom?.window.close();server.kill('SIGTERM');}
})().catch(error=>{console.error(error);process.exitCode=1;});
