'use strict';
// Small, local recommendations: no service, model download or extra dependency.
(() => {
  const key = value => String(value || '').normalize('NFKD').replace(/\p{M}/gu, '').toLocaleLowerCase().trim();
  const artist = track => {
    const name = key(track.artist).replace(/\s*(?:- topic|vevo| official)$/, '');
    return !name || ['unknown artist', 'youtube', 'various artists'].includes(name) ? '@' + track.id : name;
  };
  function create(tracks, {seedId = '', limit = 30, minutes = 0, mode = 'balanced', random = Math.random, now = Date.now() / 1000} = {}) {
    limit = Math.max(1, Math.min(60, Math.floor(Number(limit) || 30)));
    const unique = [...new Map(tracks.filter(track => track && typeof track.id === 'string' && track.id).map(track => [track.id, track])).values()];
    const seed = unique.find(track => track.id === seedId);
    // A timed mix contains complete recordings with known lengths only.
    const timed = [15, 30, 45, 60, 90].includes(minutes);
    let remaining = timed ? minutes * 60 : Infinity;
    const fits = track => !timed || (track.duration > 0 && track.duration <= remaining);
    if (seed && !fits(seed)) return [];
    if (timed) limit = 60;
    const result = seed ? [seed] : [];
    if (timed && seed) remaining -= seed.duration;
    const counts = new Map(seed ? [[artist(seed), 1]] : []);
    const candidates = unique.filter(track => track !== seed && fits(track)).map(track => {
      const plays = Math.max(0, Number(track.plays) || 0);
      const age = track.last_played ? Math.max(0, now - track.last_played) / 86400 : 90;
      let weight = 1 + (track.liked ? 3 : 0) + (plays ? Math.min(2, Math.log1p(plays) / 2) : 2);
      weight += Math.min(2, age / 14);
      if (age < 1) weight *= 0.25;
      if (mode === 'favourites') weight *= track.liked ? 4 : 0.3;
      if (mode === 'unheard') weight *= plays ? 0.3 : 4;
      const performer = artist(track);
      if (seed) {
        if (performer === artist(seed)) weight += 6;
        if (key(seed.genre) && key(seed.genre) === key(track.genre)) weight += 4;
        if (key(seed.album) && performer === artist(seed) && key(seed.album) === key(track.album)) weight += 2;
      }
      // Affinity is a multiplier, so recent-play and explicit mix choices still matter.
      weight *= 1 + Math.min(7, Math.max(0, Number(track.affinity) || 0));
      if (track.sound && track.sound === seed?.sound) weight *= 2;
      // Weighted sampling without replacement; the caller may seed randomness in tests.
      const draw = Math.max(Number.EPSILON, Math.min(1 - Number.EPSILON, Number(random()) || 0));
      return {track, performer, priority: -Math.log(draw) / weight};
    });
    // Reserve occasional slots for relevant songs in a very large untagged library.
    // Never force a repeat, a recent listen or an override of an explicit mix mode.
    const guided = mode === 'balanced' && candidates.some(c => c.track.affinity > 0);
    while (result.length < limit && candidates.length) {
      const previous = result.length ? artist(result[result.length - 1]) : '';
      const canVary = candidates.some(candidate => candidate.performer !== previous && fits(candidate.track));
      const anchor = guided && (result.length - (seed ? 1 : 0)) % 3 === 0;
      let best = -1, priority = Infinity, relevant = -1, ranked = Infinity;
      for (let index = 0; index < candidates.length; index++) {
        const candidate = candidates[index];
        if (!fits(candidate.track) || (canVary && candidate.performer === previous)) continue;
        const score = candidate.priority * (1 + 2 * (counts.get(candidate.performer) || 0));
        if (score < priority) { best = index; priority = score; }
        if (anchor && score < ranked && candidate.track.affinity > 0 && !counts.has(candidate.performer)
            && (!seed?.sound || seed.sound === candidate.track.sound)
            && (!candidate.track.last_played || now - candidate.track.last_played >= 86400)) {
          relevant = index; ranked = score;
        }
      }
      if (relevant !== -1) best = relevant;
      if (best === -1) break;
      const [chosen] = candidates.splice(best, 1);
      result.push(chosen.track);
      if (timed) remaining -= chosen.track.duration;
      counts.set(chosen.performer, (counts.get(chosen.performer) || 0) + 1);
    }
    return result;
  }
  // Build the whole queue before starting playback. The native service can then
  // advance even if Android suspends the WebView while the first song is playing.
  function afterSearch(library, matches, index, upcoming = [], context = library, shuffle = false) {
    const seed = matches[index];
    if (!seed) return [];
    const available = new Set(library.map(t => t.id));
    const seen = new Set([seed.id]);
    const result = [];
    function append(id) {
      if (available.has(id) && !seen.has(id) && result.length < 9999) {
        result.push(id);
        seen.add(id);
      }
    }
    // Keep the remaining matches together, wrapping once if the last row was tapped.
    for (let i = 1; i < matches.length; i++) append(matches[(index + i) % matches.length].id);
    if (shuffle) {
      for (let i = result.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [result[i], result[j]] = [result[j], result[i]];
      }
    }
    for (const id of upcoming) append(id);
    // Keep a finite tail. Continuous play remains a separate, explicit setting.
    function fill(pool) {
      if (result.length >= 15 || seen.size >= available.size) return;
      const choices = [seed, ...pool.filter(t => !seen.has(t.id) && available.has(t.id))];
      for (const t of create(choices, {seedId:seed.id, limit:16 - result.length})) append(t.id);
    }
    fill(context);
    if (context !== library) fill(library);
    return result;
  }

  const indexed = new WeakMap();
  function matches(track, words) {
    if (!words.length) return true;
    if (!indexed.has(track)) indexed.set(track, key([track.title, track.artist, track.album, track.genre].join(' ')));
    const text = indexed.get(track);
    return words.every(word => text.includes(word));
  }

  function smart(tracks, rules, now = Date.now() / 1000) {
    const words = key(rules.query).split(/\s+/).filter(Boolean);
    const fortnight = now - 14 * 86400;
    const since = rules.added === 'week' ? now - 7 * 86400 : rules.added === 'month' ? now - 30 * 86400 : 0;
    const songs = tracks.filter(track => {
      if (rules.liked && !track.liked || since && !(track.created >= since)) return false;
      if (rules.source === 'local' && track.source !== 'local' || rules.source === 'online' && track.source === 'local') return false;
      switch (rules.listening) {
        case 'played': if (!track.plays) return false; break;
        case 'unheard': if (track.plays) return false; break;
        case 'forgotten': if (!track.last_played || track.last_played >= fortnight) return false; break;
        case 'recent': if (!(track.last_played >= fortnight)) return false; break;
      }
      return matches(track, words);
    });
    const orders = {
      newest: (a,b) => b.created - a.created,
      oldest: (a,b) => a.created - b.created,
      popular: (a,b) => b.plays - a.plays,
      least: (a,b) => a.plays - b.plays,
      recent: (a,b) => b.last_played - a.last_played,
      title: (a,b) => a.title.localeCompare(b.title)
    };
    return songs.sort(orders[rules.order] || orders.newest);
  }
  const api = {create, smart, matches, afterSearch};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else globalThis.MusoMix = api;
})();
