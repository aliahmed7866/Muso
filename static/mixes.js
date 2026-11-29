'use strict';
// Small, local recommendations: no service, model download or extra dependency.
(() => {
  const key = value => String(value || '').normalize('NFKD').replace(/\p{M}/gu, '').toLocaleLowerCase().trim();
  const artist = track => {
    const name = key(track.artist).replace(/\s*(?:- topic|vevo| official)$/, '');
    return !name || ['unknown artist', 'youtube', 'various artists'].includes(name) ? '@' + track.id : name;
  };
  function create(tracks, {seedId = '', limit = 30, mode = 'balanced', random = Math.random, now = Date.now() / 1000} = {}) {
    limit = Math.max(1, Math.min(60, Math.floor(Number(limit) || 30)));
    const unique = [...new Map(tracks.filter(track => track && typeof track.id === 'string' && track.id).map(track => [track.id, track])).values()];
    const seed = unique.find(track => track.id === seedId);
    const result = seed ? [seed] : [];
    const counts = new Map(seed ? [[artist(seed), 1]] : []);
    const candidates = unique.filter(track => track !== seed).map(track => {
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
      // Weighted sampling without replacement; the caller may seed randomness in tests.
      const draw = Math.max(Number.EPSILON, Math.min(1 - Number.EPSILON, Number(random()) || 0));
      return {track, performer, priority: -Math.log(draw) / weight};
    });
    while (result.length < limit && candidates.length) {
      const previous = result.length ? artist(result[result.length - 1]) : '';
      const canVary = candidates.some(candidate => candidate.performer !== previous);
      let best = -1, priority = Infinity;
      for (let index = 0; index < candidates.length; index++) {
        const candidate = candidates[index];
        if (canVary && candidate.performer === previous) continue;
        const score = candidate.priority * (1 + 2 * (counts.get(candidate.performer) || 0));
        if (score < priority) { best = index; priority = score; }
      }
      const [chosen] = candidates.splice(best, 1);
      result.push(chosen.track);
      counts.set(chosen.performer, (counts.get(chosen.performer) || 0) + 1);
    }
    return result;
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = {create};
  else globalThis.MusoMix = {create};
})();
