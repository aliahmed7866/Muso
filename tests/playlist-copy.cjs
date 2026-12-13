// The normal test uses a paste and a synthetic search. MUSO_TEST_PUBLIC is an
// optional public link for a live, read-only preview in a disposable library.
const assert=require('node:assert/strict'),{spawn}=require('node:child_process'),{chromium}=require('playwright');
const path=require('node:path');
(async()=>{
 const server=spawn(process.env.MUSO_TEST_PYTHON||'python3',[path.join(__dirname,'serve_listening_fixture.py')]);
 let browser;
 try{
 const url=await new Promise(resolve=>server.stdout.once('data',b=>resolve(b.toString().trim())));
 browser=await chromium.launch({executablePath:process.env.MUSO_TEST_CHROMIUM||undefined,args:['--no-sandbox']});
 const page=await browser.newPage({viewport:{width:390,height:844}});
 const fail=[];page.on('pageerror',e=>{fail.push(e.message);console.error(e.message);});
 const button=name=>page.getByRole('button',{name,exact:true});
 const shot=async name=>{
  if (process.env.MUSO_TEST_SCREENSHOT_DIR) await page.screenshot({path:path.join(process.env.MUSO_TEST_SCREENSHOT_DIR,'copy-'+name+'.png')});
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
 };
 const requests=[];
 let queries=[];
 await page.route('**/api/search/tasks',route=>{
  const q=route.request().postDataJSON().query;
  requests.push(route.request().postDataJSON());
  queries.push(q);return route.fulfill({json:{id:'search'}});
 });
 await page.route('**/api/search/tasks/search',route=>{
   const target=requests.at(-1).match_track;
   const hit={url:'https://www.youtube.com/watch?v=abc12345679',kind:'Release audio',artist:'Artist 0 - Topic',title:'Amber',duration:120};
   if (target) Object.assign(hit,{title:target.title,artist:target.artist,matched_song:true});
   return route.fulfill({json:{status:'done',results:[hit]}});
 });
 page.setDefaultTimeout(6000);
 await page.goto(url);await page.waitForFunction(()=>libraryReady);
 await page.getByRole('searchbox').fill('Amber');
 await page.getByRole('searchbox').press('Enter');await shot('hits');
 assert.equal(queries.length,0);
 await button('Discover this search online').click();
 await button('Discover from Amber').waitFor();
 assert.deepEqual(queries,['Amber']);await shot('results');
 await button('Discover from Amber').click();await button('Similar songs').click();
 await button('Discover from Amber').waitFor();
 assert.equal(queries[1],'Amber Artist 0 similar songs');
 await button('Back to results').click();await button('Back to songs').click();
 assert.equal(await page.getByRole('searchbox').inputValue(),'Amber');
 await button('Clear search').click();
 await button('Playlists').click();await shot('playlists');
 await button('Copy a Spotify playlist').click();await shot('paste');
 if(process.env.MUSO_TEST_PUBLIC){
   await page.getByRole('textbox',{name:'Spotify playlist link'}).fill(process.env.MUSO_TEST_PUBLIC);
   await button('Preview playlist').click();
   await button('Copy playlist').waitFor({timeout:23000});
   assert(await page.locator('.copy-row').count()>0);
   await shot('live');
   await button('Copy playlist').click();
   await button('Find playlist songs').waitFor();
   await page.locator('.copy-overview .copy-pick').first().waitFor();
   await shot('live-copy');
   await page.locator('.copy-overview .copy-pick').first().click();
   await button('Use this recording').waitFor();
   await button('Back to playlist').click();
   await button('Find playlist songs').waitFor();
   assert.equal(await page.locator('dialog[open]').count(),0);
   console.log('Public link rows',await page.evaluate(()=>playlists.find(p=>p.id===view).copy_info));
   await button('Add music').click();
   await page.getByRole('textbox',{name:'Music link'}).fill(process.env.MUSO_TEST_PUBLIC);
   await button('Import link').click();
   await button('Open playlist').waitFor({timeout:23000});
   await button('Open playlist').click();await button('Find playlist songs').waitFor();
   assert.equal(await page.evaluate(()=>playlists.length),2);
   await button('Add music').click();await button('Copy a Spotify playlist').click();
 }
 await button('Song list').click();
 await page.getByRole('textbox',{name:'Paste song list'}).fill('Artist 0 - Amber\nArtist X - Ocean\nArtist 2 - Coral\nArtist 9 - Song 9');
 await button('Preview playlist').click();await button('Copy playlist').waitFor();
 assert.equal(await page.locator('.copy-saved').count(),2);
 await page.getByRole('textbox',{name:'Playlist name'}).fill('On the road');
 await shot('review');await button('Copy playlist').click();await button('Find playlist songs').click();
 await button('Find Ocean').waitFor();await shot('details');
 await page.setViewportSize({width:320,height:568});await shot('small');
 await button('Find Ocean').click();await button('Use this recording').waitFor();await shot('choose');
 assert.deepEqual(requests.at(-1).match_track,{title:'Ocean',artist:'Artist X',duration:0});
 await button('Choose from library').click();
 await page.getByRole('searchbox',{name:'Find a saved song'}).fill('Blue');
 await page.locator('.copy-local').first().click();
 await button('Find Song 9').waitFor();
 await button('Find Song 9').click();await button('Use this recording').click();
 await page.getByText('Queued',{exact:true}).waitFor();
 assert.deepEqual(await page.evaluate(()=>playlists.find(p=>p.name==='On the road').tracks),['0','1','2']);
 await button('Stop queued').click();await button('Find Song 9').waitFor();
 await button('Close').click();await page.reload();await page.waitForFunction(()=>libraryReady);
 assert.equal(await page.evaluate(()=>playlists.find(p=>p.name==='On the road').copy_info.missing),1);
 await button('Playlists').click();
 await button('Copy a Spotify playlist').click();
 await button('Song list').click();
 await page.getByRole('textbox',{name:'Paste song list'}).fill('Artist 0 - Amber\nOther - New Song');
 await button('Preview playlist').click();
 const auto=page.getByRole('checkbox',{name:'Find and save missing songs'});
 await auto.waitFor();
 assert.equal(await auto.isChecked(),false);
 await auto.check();
 await shot('automatic');
 await button('Copy playlist').click();
 await button('Stop queued').waitFor();
 assert.equal(await page.getByRole('progressbar',{name:'Songs ready'}).evaluate(n=>n.value/n.max),.5);
 await button('Stop queued').click();
 await button('Find New Song').waitFor();
 assert.deepEqual(fail,[]);
 console.log('PASS playlist review, ordered recovery, one-tap discovery, search history and stop');
 } finally {await browser?.close();server.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
