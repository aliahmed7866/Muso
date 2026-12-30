const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {chromium} = require('playwright');
const fs = require('node:fs');
const path = require('node:path');

(async () => {
  const server = spawn(process.env.MUSO_TEST_PYTHON || 'python3', [path.join(__dirname, 'serve_listening_fixture.py')], {env:{...process.env,MUSO_TEST_EXTRA_TRACKS:'48',MUSO_TEST_FINDS:'1'}});
  let browser, logs='';
  server.stderr.on('data', data => logs += data);
  try {
    const url = await new Promise((resolve,reject) => {
      let output='';
      const timer=setTimeout(()=>reject(Error('Fixture timed out: '+logs)),15000);
      server.on('error',reject);
      server.stdout.on('data', data => { output+=data; const m=output.match(/http:\/\/127\.0\.0\.1:\d+/); if(m){clearTimeout(timer);resolve(m[0]);} });
    });
    browser=await chromium.launch({headless:true,executablePath:process.env.MUSO_TEST_CHROMIUM||undefined,args:['--no-sandbox']});
    const page=await browser.newPage({viewport:{width:390,height:844}});
    const errors=[]; page.on('pageerror', e=>errors.push(e.message));
    const button=name=>page.getByRole('button',{name,exact:true});
    const capture=async name=>{
      if(!process.env.MUSO_TEST_SCREENSHOT_DIR)return;
      fs.mkdirSync(process.env.MUSO_TEST_SCREENSHOT_DIR,{recursive:true});
      await page.screenshot({path:path.join(process.env.MUSO_TEST_SCREENSHOT_DIR,name+'.png')});
    };
    await page.goto(url); await page.waitForSelector('.track');
    // Every palette should decode without any remote artwork. Library,
    // song sheet and playlist should use the same print for the same id.
    const art = await page.evaluate(async () => {
      const root = getComputedStyle(document.documentElement);
      const urls = Array.from({length:8},(_,i)=>root.getPropertyValue('--horizon-'+i).trim());
      await Promise.all(urls.map(async value => {
        const image = new Image();
        image.src = JSON.parse(value.slice(4,-1));
        if (!image.src.startsWith('data:image/svg+xml,')) throw Error('Artwork must be local');
        await image.decode();
        if (image.naturalWidth !== 720 || image.naturalHeight !== 240) throw Error('Panorama dimensions');
      }));
      return new Set(urls).size;
    });
    assert.equal(art,8);
    const printOf = locator => locator.evaluate(node=>getComputedStyle(node).backgroundImage.match(/url\(.+\)/)?.[0]);
    const logo = page.locator('.phone-brand .logo');
    assert.ok(await logo.evaluate(async el=>{
      const src=getComputedStyle(el).backgroundImage.match(/url\("([^"]+)"\)/)?.[1];
      if(!src || !src.endsWith('/static/muso.svg'))return false;
      const mark=new Image(); mark.src=src; await mark.decode();
      return mark.naturalWidth===mark.naturalHeight && mark.naturalHeight>0;
    }), 'Local launcher mark is available in the header');
    await button('Your mixes').click();
    assert.equal(await page.locator('.mix-choice').count(),5);
    await button('Your favourites').click();
    assert.equal(await page.locator('.track').count(),2);
    await button('Switch mix').click(); await button('All songs').click();
    assert.equal(await page.locator('.track').count(),52);
    const coverPrint = await printOf(page.locator('.track .cover').first());
    assert.ok(coverPrint);
    await page.locator('.track button[aria-label^="Options for"]').first().click();
    assert.ok(await printOf(page.locator('.dialog-head'))===coverPrint,'Options keep the song print');
    assert.equal(await button('Delete from library').count(),0);
    await page.locator('.song-management summary').click();
    assert.ok(await button('Delete from library').isVisible());
    await button('Close').click();
    await button('Playlists').click();
    const tile=page.locator('.playlist-card').first();
    const listPrint=await printOf(tile.locator('.cover'));
    await tile.click();
    assert.ok(listPrint && await printOf(page.locator('.hero'))===listPrint,'Playlist keeps its print');
    await button('Library').click();
    for(const [width,height] of [[320,568],[390,640],[390,844],[720,844],[1280,900]]) {
      await page.setViewportSize({width,height}); await page.evaluate(()=>scrollTo(0,0));
      const search=await page.getByRole('searchbox').boundingBox();
      const hero=await page.locator('.hero').boundingBox();
      const first=await page.locator('.track .song').first().boundingBox();
      await capture('search-first-'+width+'-'+height);
      assert.equal(await page.locator('.mix-shelf').count(),0);
      assert.equal(await page.locator('.collection-actions').evaluate(el=>new Set(
        Array.from(el.children,c=>Math.round(c.getBoundingClientRect().y))).size),1,'Playback controls stay on one line');
      assert.ok(search.y<170 && search.y+search.height<=hero.y, 'Search must precede the banner at '+width);
      assert.ok(first.y+first.height<=height-64, 'A song must be fully reachable on the initial screen at '+width+'x'+height+': '+JSON.stringify({search,hero,first}));
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      await page.evaluate(()=>scrollTo(0,700));
      const sticky=await page.getByRole('searchbox').boundingBox();
      assert.ok(sticky.y>=0 && sticky.y<20, 'Search stays pinned while scrolling');
      assert.equal(await page.getByRole('searchbox').evaluate(el=>{
        const r=el.getBoundingClientRect(); return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===el;
      }),true,'Sticky search is not covered');
    }
    await page.setViewportSize({width:390,height:844}); await page.evaluate(()=>scrollTo(0,0));
    const controlPositions=()=>page.locator('.collection-actions [aria-label]').evaluateAll(controls=>
      controls.map(el=>[el.getAttribute('aria-label'), Math.round(el.getBoundingClientRect().x)]));
    const initialControls=await controlPositions();
    await page.evaluate(()=>scrollTo(0,1270));
    await page.getByRole('searchbox').fill('beyonce scale');
    assert.equal(await page.evaluate(()=>scrollY),0,'A search from deep in the list shows the first match');
    assert.deepEqual(await page.locator('.song mark').allTextContents(),['Beyoncé','Scale']);
    assert.deepEqual(await controlPositions(),initialControls,'Search keeps all playback controls in place');
    await button('Clear search').click();
    assert.ok(Math.abs(await page.evaluate(()=>scrollY)-1270)<=1,'Clear returns to the original scroll position');
    await page.evaluate(()=>scrollTo(0,0));
    await page.getByRole('searchbox').fill('???');
    assert.equal(await page.locator('.track').count(),0,'Punctuation alone must not match every song');
    await page.getByRole('searchbox').fill('No matching recording');
    let lookups=0;
    await page.route('**/api/search/tasks',route=>{
      lookups++;
      assert.equal(route.request().postDataJSON().query,'No matching recording');
      return route.fulfill({json:{id:'missing'}});
    });
    await page.route('**/api/search/tasks/missing',route=>route.fulfill({json:{status:'done',results:[]}}));
    await button('Search online').click();
    await page.locator('.search-alternatives').waitFor();
    assert.equal(lookups,1);
    assert.equal(await page.getByRole('textbox',{name:'Song and artist',exact:true}).inputValue(),'No matching recording');
    assert.ok((await page.locator('#search-dock').boundingBox()).y < (await page.locator('.search-alternatives').boundingBox()).y);
    await capture('discover-search-first');
    await button('Back to songs').click();
    assert.equal(await page.getByRole('searchbox').inputValue(),'No matching recording');
    await page.getByRole('searchbox').fill('Amber');
    assert.equal(await page.locator('.hero').isVisible(),false,'Filtering gives results the screen space');
    assert.ok((await page.locator('.track').first().boundingBox()).y<350,'Filtered songs are close to search');
    await capture('focused-search-results');
    await page.getByRole('searchbox').press('Enter');
    assert.equal(await page.getByRole('searchbox').evaluate(el=>el===document.activeElement),false,'Submitting local search releases the keyboard');
    await page.getByRole('searchbox').evaluate(el=>{el.focus();el.setSelectionRange(1,3);});
    await page.evaluate(()=>refresh());
    assert.deepEqual(await page.getByRole('searchbox').evaluate(el=>[el===document.activeElement,el.value,el.selectionStart,el.selectionEnd]),[true,'Amber',1,3]);
    await button('Clear search').click(); await button('Play all').click();
    await page.waitForFunction(()=>!audio.paused);
    const currentRow=page.locator('.song[aria-current="true"]');
    const session=()=>page.evaluate(()=>[current,...queue]);
    const initialQueue=await session();
    await currentRow.click(); await page.waitForFunction(()=>audio.paused);
    assert.match(await currentRow.getAttribute('aria-label'),/^Resume /);
    await currentRow.click(); await page.waitForFunction(()=>!audio.paused);
    assert.deepEqual(await session(),initialQueue,'Pause and resume preserve the whole queue');
    await page.locator('#now').click();
    await page.locator('#np-sound').click();
    await page.locator('.sound-panel').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('#np-sound:focus').waitFor();
    await page.locator('#np-up-next').click();
    await button('Back to Now Playing').click();
    assert.ok(await page.locator('#np-up-next:focus').isVisible());
    await button('Close').click();
    for(const [width,height] of [[320,568],[390,640],[390,844]]) {
      await page.setViewportSize({width,height}); await page.locator('#now').click();
      const play=await page.locator('#np-play').boundingBox();
      await capture('compact-player-'+width+'-'+height);
      assert.ok(play.y>=0 && play.y+play.height<height, 'Transport visible without scrolling at '+width+'x'+height);
      assert.equal(await page.locator('#dialog').evaluate(d=>d.scrollWidth<=d.clientWidth),true);
      await button('Close').click();
    }
    await page.evaluate(async()=>{await api('tracks/'+current,'PATCH',{title:'Long title '.repeat(30).slice(0,300),artist:'Long artist '.repeat(25).slice(0,300)});await refresh();});
    await page.setViewportSize({width:320,height:568});await page.locator('#now').click();
    const play=await page.locator('#np-play').boundingBox();
    await capture('compact-player-long-title');
    assert.ok(play.y+play.height<568,'Long metadata must not hide transport');
    await button('Close').click();
    await page.evaluate(async()=>{
      pausePlayback();
      await api('playlists','POST',{name:'Café evening',tracks:['0','1','2']});
      await refresh();
    });
    await button('Playlists').click();
    for(const [width,height] of [[320,568],[390,844],[1280,900]]) {
      await page.setViewportSize({width,height});
      await page.getByRole('searchbox',{name:'Filter playlists'}).fill('cafe evening');
      assert.equal(await page.locator('.playlist-card').count(),1);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      const card=await page.locator('.playlist-card').boundingBox();
      const player=await page.locator('footer').boundingBox();
      assert.ok(card.y+card.height<=player.y,'Playlist name and song count remain above the player at '+width);
      await capture('playlist-search-'+width);
    }
    await page.reload(); await page.waitForFunction(()=>libraryReady);
    assert.equal(await page.getByRole('searchbox',{name:'Filter playlists'}).inputValue(),'cafe evening');
    await page.locator('.playlist-grid').getByRole('button',{name:'Café evening',exact:true}).click(); await button('Edit Café evening').click();
    await page.getByRole('textbox',{name:'Playlist name',exact:true}).fill('Evening collection');
    await button('Move Blue up').click();
    assert.ok((await page.locator('.edit-status').textContent()).includes('Unsaved changes'));
    page.once('dialog', d=>d.dismiss()); await button('Close').click();
    assert.equal(await page.locator('#dialog').isVisible(),true);
    for(const [width,height] of [[320,568],[390,844]]) {
      await page.setViewportSize({width,height});
      assert.equal(await page.locator('#dialog').evaluate(d=>d.scrollWidth<=d.clientWidth),true);
      await capture('playlist-edit-'+width);
    }
    await button('Undo edits').click(); await button('Close').click();
    await button('Library').click();
    await page.setViewportSize({width:390,height:844});
    await page.evaluate(()=>scrollTo(0,900));
    const scrollBefore=await page.evaluate(()=>scrollY);
    await page.reload(); await page.waitForFunction(()=>libraryReady);
    assert.ok(Math.abs((await page.evaluate(()=>scrollY))-scrollBefore)<5,'Reload restores library scroll');
    assert.equal(await page.evaluate(()=>audio.paused),true,'Browsing recovery stays paused');
    await button('Discover').click(); await button('Create instant mix').click();
    await page.waitForSelector('.mix-preview li');
    for(const [width,height] of [[320,568],[390,844],[1280,900]]) {
      await page.setViewportSize({width,height});
      assert.equal(await page.locator('#dialog').evaluate(d=>d.scrollWidth<=d.clientWidth),true);
      const mixPlay=await button('Play mix').boundingBox();
      assert.ok(mixPlay.y+mixPlay.height<height,'Mix actions fit on '+width+'x'+height);
      await capture('instant-mix-'+width);
    }
    await page.getByRole('combobox',{name:'Mix length',exact:true}).selectOption('15');
    assert.equal(await page.locator('.mix-preview li').count(),15);
    await page.getByRole('combobox',{name:'Mix style',exact:true}).selectOption('unheard');
    assert.equal(await page.evaluate(()=>audio.paused),true);
    await button('Close').click();
    await page.setViewportSize({width:320,height:568});
    await page.evaluate(()=>instantMix(current));
    assert.ok((await page.locator('.mix-preview strong').first().textContent()).length>250,'Long seed metadata stays intact in the preview');
    const seededPlay=await button('Play mix').boundingBox();
    assert.ok(seededPlay.y+seededPlay.height<568,'Long seed titles must not hide Play mix');
    const style=await page.getByLabel('Mix style').boundingBox();
    const length=await page.getByLabel('Mix length').boundingBox();
    assert.ok(style.width>=250 && length.y>=style.y+style.height,'Long mix choices get full rows on narrow screens');
    await capture('instant-mix-long-seed-320');
    await button('Close').click();
    await page.setViewportSize({width:390,height:844});
    await button('Library').click();
    const search=page.getByRole('searchbox',{name:'Filter songs'});
    const currentBefore=await page.evaluate(()=>current);
    assert.ok(currentBefore,'The mini-player has a track');
    for(const [width,height] of [[320,220],[390,280],[412,410]]) {
      await page.setViewportSize({width,height});
      await search.fill('Focus song');
      await page.waitForSelector('body.keyboard-search');
      const fieldBox=await search.boundingBox();
      assert.ok(fieldBox.y>=15 && fieldBox.x>=16,'Search gets top and side breathing room');
      const targets=await page.locator('.track').evaluateAll(rows=>rows.slice(0,2).map(row=>{
        const rect=row.getBoundingClientRect(), song=row.querySelector('.song');
        const tap=song.getBoundingClientRect();
        return rect.top>=document.querySelector('#search-dock').getBoundingClientRect().bottom
          && rect.bottom<=visualViewport.height && song.contains(document.elementFromPoint(tap.x+tap.width/2,tap.y+tap.height/2));
      }));
      assert.deepEqual(targets,[true,true], 'Two whole songs must be tappable at '+width+'x'+height);
      await capture('keyboard-results-'+width);
    }
    await page.setViewportSize({width:320,height:220});
    await search.fill('Fgg');
    assert.equal(await page.getByText('No matching songs',{exact:true}).isVisible(),true);
    const online=button('Search online');
    await capture('keyboard-empty');
    const emptyAction=await online.evaluate(el=>{
      const r=el.getBoundingClientRect();
      const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
      return {top:r.top,bottom:r.bottom,height:visualViewport.height,hit:hit?.outerHTML.slice(0,120),reachable:el.contains(hit)};
    });
    assert.ok(emptyAction.top>=0 && emptyAction.bottom<=emptyAction.height && emptyAction.reachable,
      'The empty-state action is reachable above the keyboard '+JSON.stringify(emptyAction));
    await button('Finish search').click();
    assert.equal(await search.inputValue(),'Fgg');
    assert.equal(await page.locator('footer').isVisible(),true);
    assert.equal(await page.evaluate(()=>current),currentBefore);
    await search.fill('Focus song');
    const second=page.locator('.track').nth(1);
    const targetId=await second.getAttribute('data-track-id');
    await second.locator('.song').click();
    await page.waitForFunction(id=>current===id,targetId);
    assert.equal(await page.locator('body.keyboard-search').count(),0);
    await page.setViewportSize({width:390,height:844});
    await button('Discover').click(); await button('Discovery settings').click();
    assert.equal(await page.locator('.discovery-advanced').evaluate(el=>el.open),false);
    for(const [width,height] of [[320,568],[390,844]]) {
      await page.setViewportSize({width,height});
      assert.equal(await page.locator('#dialog').evaluate(d=>d.scrollWidth<=d.clientWidth),true);
      await capture('discovery-settings-'+width);
      const save=button('Save discovery settings');
      await save.scrollIntoViewIfNeeded();
      assert.equal(await save.evaluate(el=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));}),true);
    }
    await page.locator('.discovery-advanced summary').click();
    await page.getByRole('combobox',{name:'Songs per manual batch',exact:true}).selectOption('2');
    await capture('discovery-advanced');
    await page.getByRole('combobox',{name:'Discovery direction',exact:true}).selectOption('adventurous');
    await page.getByRole('textbox',{name:'Genre or style guidance',exact:true}).fill('jazz, indie soul');
    await button('Save discovery settings').click();
    await page.waitForSelector('#dialog', {state:'hidden'});
    await button('Discovery settings').click();
    assert.equal(await page.getByRole('combobox',{name:'Discovery direction',exact:true}).inputValue(),'adventurous');
    assert.equal(await page.getByRole('textbox',{name:'Genre or style guidance',exact:true}).inputValue(),'jazz, indie soul');
    assert.equal(await page.locator('[aria-label="Songs per manual batch"]').inputValue(),'2');
    assert.equal(await page.locator('.discovery-advanced').evaluate(el=>el.open),false);
    await button('Close').click();
    await capture('discovery-configured');
    await button('View Daily Finds').click();
    await page.getByRole('combobox',{name:'Filter Daily Finds',exact:true}).selectOption('unheard');
    for(const width of [320,390,768]) {
      await page.setViewportSize({width,height:844});
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      await capture('unheard-finds-'+width);
    }
    assert.deepEqual(errors,[]);
    console.log('PASS: high and sticky search; immediate song access; online-search handoff; focus preservation; compact transport and long titles');
  } finally {if(browser)await browser.close();server.kill();}
})().catch(error=>{console.error(error);process.exitCode=1;});
