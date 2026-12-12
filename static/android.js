'use strict';
// Only injected by the APK. The website keeps its existing browser audio engine.
(() => {
  if (!window.MusoBridge) return;
  let sequence = 0, busy = 0, polling = false, lastError = '', generation = 0;
  let commandTail = Promise.resolve();
  const pending = new Map();
  const call = (action, args = {}) => new Promise((resolve, reject) => {
    const id = String(++sequence);
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('Muso is taking longer than expected. Please retry.')); }, ['import', 'backup'].includes(action) ? 3600000 : 30000);
    pending.set(id, {resolve, reject, timer});
    try { window.MusoBridge.postMessage(JSON.stringify({id, action, args})); }
    catch (error) { clearTimeout(timer); pending.delete(id); reject(error); }
  });
  const native = window.MusoAndroid = {
    state: {}, onState: null, shared: '',
    present() {
      // This handshake is independent of the playback command queue.
      return call('present').catch(() => {});
    },
    resolve(id, result, error) {
      const task = pending.get(String(id));
      if (!task) return;
      clearTimeout(task.timer); pending.delete(String(id));
      if (error) task.reject(new Error(error)); else task.resolve(result);
    },
    async api(path, method, body) {
      const result = await call('api', {path, method, body});
      if (result.status >= 400) throw new Error(result.data?.error || 'Muso could not complete that action.');
      return result.data;
    },
    command(op, args = {}) {
      if (args.ids && (!Array.isArray(args.ids) || args.ids.length > 10000)) return Promise.reject(new Error('Choose up to 10,000 songs for one queue.'));
      const revision = ++generation;
      const request = JSON.parse(JSON.stringify({op, ...args}));
      busy++;
      const operation = commandTail.then(async () => {
        try {
          const state = await call('playback', {...request, knownTimeline: native.state.timeline});
          if (revision === generation) native.accept(state, true);
          return state;
        } catch (error) {
          // Reconcile a failed optimistic edit without replaying the mutation.
          if (revision === generation) {
            try { const state = await call('playback', {op: 'state'}); if (revision === generation) native.accept(state, true); } catch {}
          }
          throw error;
        } finally { busy--; }
      });
      commandTail = operation.catch(() => {});
      return operation;
    },
    accept(state, fromCommand = false) {
      if (!Array.isArray(state.ids)) {
        if (!state.timeline || state.timeline !== native.state.timeline || !Array.isArray(native.state.ids)) return;
        state = {...state, ids: native.state.ids};
      }
      native.state = state;
      native.audio.currentTime = state.position || 0;
      native.audio.duration = state.duration || 0;
      native.audio.paused = !state.playing;
      native.onState?.(state, fromCommand);
      if (state.error && state.error !== lastError) window.dispatchEvent(new CustomEvent('muso-native-error', {detail: state.error}));
      lastError = state.error || '';
    },
    async poll() {
      if (busy || polling || document.visibilityState === 'hidden') return;
      polling = true;
      const revision = generation;
      try { const state = await call('playback', {op: 'state', knownTimeline: native.state.timeline}); if (!busy && revision === generation) native.accept(state); }
      catch (error) { window.dispatchEvent(new CustomEvent('muso-native-error', {detail: error.message})); }
      finally { polling = false; }
    },
    sync(current, queue, history, repeat, shuffle) {
      if (!current && !queue.length) return;
      native.command('queue', {current, expectedIndex: native.state.current === current ? native.state.index : undefined, ids: [...history, ...(current ? [current] : []), ...queue], index: history.length, repeat, shuffle}).catch(error => {
        window.dispatchEvent(new CustomEvent('muso-native-error', {detail: error.message}));
      });
    },
    audio: {
      currentTime: 0, duration: 0, paused: true, ended: false, seeking: false,
      pause() { native.command('pause').catch(() => {}); },
      play() { return native.command('play'); },
      removeAttribute() { native.command('clear').catch(() => {}); }, load() {}
    },
    createSound(Base) {
      return new class {
        settings = {...Base.defaults, crossfade: 0};
        supported = true; canFade = false; context = null;
        update(values) {
          const sanitize = Base.prototype.sanitize;
          this.settings = sanitize.call(this, {...this.settings, ...values, crossfade: 0});
          native.command('sound', {settings: this.settings}).catch(error => window.dispatchEvent(new CustomEvent('muso-native-error', {detail: error.message})));
        }
        activate() { return Promise.resolve(); }
        gain() {}
      }();
    },
    importAudio: (op = 'choose') => call('import', {op}),
    transfer: (op, args = {}) => call('transfer', {op, ...args})
  };
  setInterval(() => native.onState && native.poll(), 500);
  document.addEventListener('visibilitychange', () => native.onState && native.poll());
})();
