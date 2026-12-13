// Provider replies are fixtures. A local JSON capture can replace the public tab for a visual check.
const assert=require('node:assert/strict'), {spawn}=require('node:child_process'), {chromium}=require('playwright');
const path=require('node:path'),fs=require('node:fs');
const video=(i,title)=>({title,artist:'Echo',url:'https://www.youtube.com/watch?v='+String(i).padStart(11,'0'),
  duration:210,kind:'Video',youtube_type:'Video',importable:false});
const track={...video(80,'A studio song'),kind:'Release audio',artist:'Echo - Topic',importable:true};
const rows=process.env.MUSO_YOUTUBE_FIXTURE ? JSON.parse(fs.readFileSync(process.env.MUSO_YOUTUBE_FIXTURE,'utf8')) :
 [video(1,'Echo - A Studio Song (Official Music Video)'),
 {...video(2,'Mix - Some other recording'),artist:'',duration:0,kind:'Mix',youtube_type:'Mix',url:'https://www.youtube.com/watch?v=00000000001&list=RD00000000001'},
 {...video(3,'Unexpected (Remastered)'),importable:true,needs_check:true,kind:'Audio to verify'},
 video(4,'A live performance (Lyrics)'),track,...Array.from({length:15},(_,i)=>video(i+5,'Different song '+i))];
(async()=>{
 const server=spawn(process.env.MUSO_TEST_PYTHON||'python3',[path.join(__dirname,'serve_listening_fixture.py')]);
 let browser;
 try{
  const url=await new Promise(resolve=>server.stdout.once('data',chunk=>resolve(chunk.toString().trim())));
  browser=await chromium.launch({executablePath:process.env.MUSO_TEST_CHROMIUM||undefined,args:['--no-sandbox']});
  const page=await browser.newPage({viewport:{width:390,height:844}});
  const requests=[],errors=[];
  const query=process.env.MUSO_YOUTUBE_FIXTURE?'radiohed no suprises':'eko stduio & +';
  page.on('pageerror',e=>errors.push(e.message));
  const button=name=>page.getByRole('button',{name,exact:true});
  const shot=async label=>{
   if(process.env.MUSO_TEST_SCREENSHOT_DIR) await page.screenshot({path:path.join(process.env.MUSO_TEST_SCREENSHOT_DIR,'yt-'+label+'.png')});
   assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  };
  page.setDefaultTimeout(5500);
  await page.route('**/api/search/tasks',route=>{
    requests.push(route.request().postDataJSON());
    return route.fulfill({json:{id:requests.length.toString()}});
  });
  await page.route('**/api/search/tasks/*',route=>{
    const request=requests[Number(route.request().url().split('/').at(-1))-1];
    const json=request.query==='network fail'?{status:'failed',error:'Offline'}:
      {status:'done',results:request.selected_video?.title==='Different song 7'?[]:request.studio_only?[track]:rows};
    return route.fulfill({json});
  });
  await page.goto(url); await page.waitForFunction(()=>libraryReady);
  await button('Discover').click();
  const search=page.getByRole('textbox',{name:'Song and artist',exact:true});
  await search.fill(query);
  assert.equal(requests.length,0);
  await search.press('Enter');
  const cards=page.locator('.discovery-results .youtube-row');
  await cards.first().waitFor();
  assert.deepEqual(requests,[{query}]);
  assert.deepEqual(await cards.locator('.recording-info strong').allTextContents(),rows.map(r=>r.title));
  assert.deepEqual(await cards.locator('.actions a').evaluateAll(nodes=>nodes.map(n=>n.href)),rows.map(r=>r.url));
  const link=page.getByRole('link',{name:'Open results on YouTube',exact:true});
  assert.equal(new URL(await link.getAttribute('href')).searchParams.get('search_query'),query);
  assert.equal(await page.evaluate(()=>jobs.length),0);
  for(const width of [390,320,720]){
    await page.setViewportSize({width,height:width===320?600:844});
    await shot(width);
    assert(await cards.evaluateAll(nodes=>nodes.every(n=>n.scrollWidth<=n.clientWidth+1)));
  }
  await page.setViewportSize({width:390,height:844});
  if(!process.env.MUSO_YOUTUBE_FIXTURE){
    assert.equal(await cards.nth(1).locator('.actions button').count(),0);
    assert.equal(await cards.nth(2).locator('.actions button').innerText(),'Check & save');
    await cards.nth(12).scrollIntoViewIfNeeded();
    const top=await page.evaluate(()=>scrollY);
    assert(top>200);
    await cards.nth(12).getByRole('button',{name:'Find audio'}).click();
    await page.getByText('No separate studio release matched.',{exact:false}).waitFor();
    assert.equal(await button('Import audio').count(),0);
    assert.equal(await page.locator('.video-choice strong').innerText(),'Different song 7');
    assert.deepEqual(requests[1],{query:'Different song 7 Echo',studio_only:true,selected_video:{title:'Different song 7',artist:'Echo'}});
    await button('Back to results').click();
    await page.waitForFunction(y=>Math.abs(window.scrollY-y)<5,top);
    assert.equal(await search.inputValue(),query);
    assert.equal(requests.length,2);
    await cards.first().getByRole('button',{name:'Find audio'}).click();
    await button('Import audio').waitFor();
    assert.deepEqual(requests[2],{query:'Echo - A Studio Song',studio_only:true,selected_video:{title:'Echo - A Studio Song',artist:'Echo'}});
    await button('Back to results').click();
  }
  await button('Studio audio').click();
  await button('Import audio').waitFor();
  assert.deepEqual(requests.at(-1),{query,studio_only:true});
  await shot('audio');
  await button('Back to results').click();
  assert.equal(await cards.count(),rows.length);
  assert.equal(await page.evaluate(()=>jobs.length),0);
  await search.fill('network fail');await search.press('Enter');
  await button('Retry search').waitFor();
  assert.equal(new URL(await link.getAttribute('href')).searchParams.get('search_query'),'network fail');
  await button('Clear online search').click();
  assert.equal(await cards.count(),0);
  // A review may start with a stale job title and an entirely different result.
  await page.evaluate(hit=>matchDialog({id:'test',status:'needs_match',title:'Older search',candidates:[hit]}),
    video(99,'A Studio Song (Official Video) | Echo | Album'));
  await button('Find audio').click();
  await button('Use this recording').waitFor();
  assert.deepEqual(requests.at(-1),{query:'A Studio Song Echo',studio_only:true,
    selected_video:{title:'A Studio Song | Echo | Album',artist:'Echo'}});
  await button('Back to results').click();
  await button('Find audio').waitFor();
  assert.deepEqual(errors,[]);
  console.log('PASS YouTube order, visible video titles, first result actions, direct links, no downloads, studio and Back');
 } finally {await browser?.close();server.kill();}
})().catch(error=>{console.error(error);process.exitCode=1;});
