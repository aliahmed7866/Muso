// Exercise real bridge concurrency with deliberately delayed native responses.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM} = require('jsdom');
const flush = () => new Promise(resolve => setImmediate(resolve));
(async () => {
  const dom = new JSDOM('', {runScripts:'outside-only', pretendToBeVisual:true});
  try {
    const w = dom.window, requests = [], presented = [];
    w.MusoBridge = {postMessage(raw) {requests.push(JSON.parse(raw));}};
    w.eval(fs.readFileSync(path.join(__dirname, '../static/android.js'), 'utf8'));
    const native = w.MusoAndroid;
    native.onState = state => presented.push(state.current);
    const reply = (request, current, error) => native.resolve(request.id, {current, ids:[current], position:0, playing:true}, error);
    // An old poll can finish after a new command, even when busy has returned to zero.
    const poll = native.poll();
    const oldPoll = requests.shift();
    const load = native.command('load', {current:'new',ids:['new']}); await flush();
    reply(requests.shift(), 'new'); await load;
    reply(oldPoll, 'old'); await poll;
    assert.deepEqual(presented, ['new']);
    // Commands execute in user order, and intermediate snapshots cannot undo a later intent.
    const first = native.command('next');
    const second = native.command('pause'); await flush();
    assert.equal(requests.length, 1); assert.equal(requests[0].args.op, 'next');
    reply(requests.shift(), 'second'); await first; await flush();
    assert.equal(requests[0].args.op, 'pause');
    reply(requests.shift(), 'paused'); await second;
    assert.deepEqual(presented, ['new', 'paused']);
    // Failed mutations reconcile against the service; they are never replayed.
    const failure = native.command('load', {current:'missing',ids:['missing']});
    const rejected = assert.rejects(failure, /Song unavailable/); await flush();
    reply(requests.shift(), '', 'Song unavailable'); await flush();
    assert.equal(requests[0].args.op, 'state');
    reply(requests.shift(), 'still-playing'); await rejected;
    assert.equal(native.state.current, 'still-playing');
    const afterFailure = native.command('play'); await flush();
    reply(requests.shift(), 'recovered'); await afterFailure;
    assert.equal(native.state.current, 'recovered');
    console.log('PASS: stale polls, ordered rapid controls, failed-command reconciliation and recovery');
  } finally { dom.window.close(); }
})().catch(error => {console.error(error);process.exitCode=1;});
