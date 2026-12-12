// Exercise new controls against a disposable library. Intercept only provider lookups.
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {chromium} = require('playwright');
const path = require('node:path');
const fs = require('node:fs');

(async () => {
  const server = spawn(process.env.MUSO_TEST_PYTHON || 'python3', [path.join(__dirname, 'serve_listening_fixture.py')],
    {env: {...process.env, MUSO_TEST_EXTRA_TRACKS:'210'}});
  let browser, logs = '';
  server.stderr.on('data', data => logs += data);
  try {
    const url = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error(logs)), 10000);
      server.stdout.on('data', data => {
        const match = data.toString().match(/http:\/\/127\.0\.0\.1:\d+/);
        if (match) { clearTimeout(timer); resolve(match[0]); }
      });
    });
    browser = await chromium.launch({executablePath:process.env.MUSO_TEST_CHROMIUM || undefined, args:['--no-sandbox']});
    const page = await browser.newPage({viewport:{width:390,height:844}});
    page.setDefaultTimeout(7000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const button = name => page.getByRole('button', {name,exact:true});
    const field = name => page.getByLabel(name,{exact:true});
    const capture = async name => {
      if (!process.env.MUSO_TEST_SCREENSHOT_DIR) return;
      fs.mkdirSync(process.env.MUSO_TEST_SCREENSHOT_DIR, {recursive:true});
      await page.screenshot({path:path.join(process.env.MUSO_TEST_SCREENSHOT_DIR, name + '.png')});
    };
    await page.goto(url);
    await page.waitForFunction(() => libraryReady);
    await button('Playlists').click();
    await button('Smart playlist').click();
    await field('Smart playlist name').fill('First listens');
    await field('Words to match').fill('artist');
    await field('Listening history').selectOption('unheard');
    await field('Music source').selectOption('local');
    for (const width of [320,390,768]) {
      await page.setViewportSize({width,height:width === 320 ? 568 : 844});
      assert.ok(await page.locator('dialog').evaluate(d => d.scrollWidth <= d.clientWidth));
      await capture('smart-'+width);
    }
    await button('Create smart playlist').click();
    await page.waitForFunction(() => view.startsWith('smart-'));
    assert.match(await page.locator('.results-count').textContent(), /212 songs/);
    await button('Edit rules').click();
    await field('Words to match').fill('cafe');
    await button('Save rules').click();
    await page.waitForFunction(() => document.querySelectorAll('.track').length === 1);
    assert.equal(await page.locator('.track strong').textContent(),'Beyoncé Café');
    await page.reload();
    await page.waitForFunction(() => libraryReady);
    assert.equal(await page.locator('#heading').textContent(),'First listens');
    await page.evaluate(async () => { await api('tracks/large-209/played','POST'); await refresh(); });
    assert.equal(await page.locator('.track').count(),0);
    await button('Library').click();
    await page.setViewportSize({width:390,height:844});
    await button('Select songs').click();
    await page.locator('.track .song').first().click();
    assert.equal(await page.locator('.track input:checked').count(),1);
    assert.equal(await page.evaluate(() => current),'');
    await button('Done selecting').click();
    await button('Play all').click();
    await page.waitForFunction(() => Boolean(current));
    const initial = await page.evaluate(() => ({current,queue:queue.slice()}));
    await page.locator('#queue').click();
    await field('Search queue').fill('amber');
    assert.equal(await page.locator('.ordered-track').count(),1);
    await capture('queue-search');
    await button('Play Amber next').click();
    assert.equal(await page.evaluate(() => queue[0]),'0');
    await button('Undo queue change').click();
    assert.deepEqual(await page.evaluate(() => ({current,queue})),initial);
    await field('Search queue').fill('coral');
    await button('Remove Coral').click();
    assert.equal(await page.evaluate(() => queue.includes('2')), false);
    assert.equal(await page.evaluate(() => current),initial.current);
    await button('Close').click();
    await button('Discover').click();
    await button('Create instant mix').click();
    await field('Mix length').selectOption('m15');
    assert.equal(await page.locator('.mix-preview li').count(),7);
    await button('Close').click();
    let requests = 0;
    await page.route('**/api/search/tasks', route => {
      requests++;
      return route.fulfill({json:{id:'example'}});
    });
    await page.route('**/api/search/tasks/example', route => route.fulfill({json:{status:'done',results:
      [1,2].map(i=>({title:'Song '+i,artist:'New artist',kind:'Release audio',duration:180,url:'https://www.youtube.com/watch?v=abcdefghij'+i,reason:'Style match.'}))}}));
    await button('Review suggestions').click();
    await page.waitForSelector('.recording');
    assert.equal(await page.evaluate(() => jobs.length), 0);
    await button('Import audio').first().click();
    await button('View import').waitFor();
    assert.equal(await page.locator('.recording').count(),2);
    await capture('suggestions');
    await button('Import audio').click();
    await page.waitForFunction(() => jobs.length === 2);
    await button('Imports').click();
    await button('Discover').click();
    assert.equal(await page.locator('.recording').count(),2);
    assert.equal(requests,1);
    await button('Clear results').click();
    assert.equal(await page.locator('.recording').count(),0);
    await button('Library').click();
    await field('Filter songs').fill('amber');
    await page.evaluate(() => { queue = []; repeat = 2; });
    await button('Play Amber').click();
    await page.waitForFunction(() => current === '0' && audio.readyState >= 2 && !audio.paused);
    const next = await page.evaluate(() => {
      if (repeat !== 0 || !queue.length || queue.includes(current)) throw Error('Broken continuation');
      const upcoming = queue[0];
      audio.currentTime = audio.duration - 0.5;
      return upcoming;
    });
    await page.waitForFunction(id => current === id && !audio.paused, next, {timeout:6500});
    await page.evaluate(() => audio.pause());
    await field('Filter songs').fill('amber artist 0');
    await button('Play all').click();
    await page.waitForFunction(() => current === '0' && queue.length > 0);
    await page.evaluate(() => {
      audio.pause();
      trackMenu({...trackById('0'),source:'youtube',source_url:'https://www.youtube.com/watch?v=abcdefghij0'});
    });
    await button('Find studio version').click();
    await page.locator('.studio-results .recording').first().waitFor();
    assert.equal(await field('Find studio audio').inputValue(),'Amber Artist 0');
    for (const width of [320,390]) {
      await page.setViewportSize({width,height:width === 320 ? 568 : 844});
      assert.ok(await page.locator('dialog').evaluate(d => d.scrollWidth <= d.clientWidth));
      await capture('studio-'+width);
    }
    page.once('dialog', dialog => dialog.dismiss());
    await button('Replace recording').first().click();
    await button('Close').click();
    assert.equal(await page.evaluate(() => jobs.length),2);
    console.log('PASS: a filtered song reached its natural end and played the next track, single-result Play all, studio lookup and safe cancellation');
    assert.deepEqual(errors,[]);
    console.log('PASS: smart playlist editing and recovery, live membership, selection, deep queue moves and undo, timed mixes, review and multi-import');
  } finally {
    await browser?.close();
    server.kill();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
