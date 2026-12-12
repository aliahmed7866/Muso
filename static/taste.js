'use strict';

// One full-screen, two-step picker for both first launch and later adjustments.
// Changes stay in a draft until Save or Download commits both steps together.
let tastePresets;
async function openTaste(first = false) {
  if (closeTaste) return;
  const source = first ? daily.starter : null;
  const config = daily.settings;
  const requestToken = daily.token;
  const data = tastePresets ||= await api('presets');
  if (closeTaste || (first && (dialog.open || !source || requestToken !== daily.token))) return;
  const previous = config.focus.split(',').map(x => x.trim()).filter(Boolean);
  const picked = new Set(config.picks || []);
  const styles = new Set(source ? source.styles : config.profile_guide ? [] : previous);
  const options = [...new Set([...styles, ...data.genres].map(s =>
    data.genres.find(g => normaliseSearch(s) === normaliseSearch(g)) || s))];
  // Preserve custom styles even when the picker uses a different capitalisation.
  for (const name of [...styles]) {
    const canonical = options.find(s => normaliseSearch(s) === normaliseSearch(name));
    if (canonical !== name) { styles.delete(name); styles.add(canonical); }
  }
  const surface = node('dialog');
  surface.id = 'taste-picker';
  surface.setAttribute('aria-labelledby', 'taste-heading');
  const page = node('div', undefined, 'taste-page');
  const bar = node('div', undefined, 'taste-top');
  const scroll = node('div', undefined, 'taste-content');
  const heading = node('h1');
  heading.id = 'taste-heading';
  heading.tabIndex = -1;
  const lead = node('p', '', 'taste-lead');
  const panel = node('div', undefined, 'taste-panel');
  const dock = node('div', undefined, 'taste-dock');
  const status = node('div','','taste-status');
  status.setAttribute('role','status');
  const actions = node('div', undefined, 'taste-actions');
  dock.append(status, actions);
  scroll.append(heading, lead, panel);
  page.append(bar, scroll, dock);
  surface.append(page);
  let step = 1, saving = false, offset = 0;
  let tab = 'For you', query = '';
  const locked = ['running','queued'].includes(daily.manual.status);
  function close() {
    closeTaste = null;
    surface.close();
    surface.remove();
    document.body.classList.remove('choosing-taste');
  }
  function back() {
    if (saving) return;
    if (step === 2) { show(1); return; }
    if (first) submit('dismiss');
    else close();
  }
  async function submit(action) {
    if (saving) return;
    saving = true;
    page.inert = true;
    try {
      if (first) {
        daily = await api('starter','POST',{action, token:requestToken, styles:[...styles], picks:[...picked]});
      } else {
        const settings = {focus:[...styles].join(', '), picks:[...picked], profile_guide:false};
        daily = await api('discovery','PATCH',{settings});
      }
      close();
      if (first) { browseBy = 'songs'; browseGroup = ''; navigate('library'); }
      await refresh({prune:false});
    } catch (error) {
      if (!surface.isConnected) return toast(error.message);
      status.textContent = error.message;
      page.inert = false;
      saving = false;
      if (first) {
        try {
          await refresh({prune:false});
          if (!daily.starter || daily.token !== requestToken) close();
        } catch { /* Allow the user to retry. */ }
      }
    }
  }
  function disc(index) {
    const record = node('span', undefined, 'taste-disc');
    record.setAttribute('aria-hidden','true');
    record.style.setProperty('--print', 'var(--horizon-' + (index & 7) + ')');
    return record;
  }
  function showGenres() {
    const grid = node('div',undefined,'genre-grid');
    grid.setAttribute('role','group');
    grid.setAttribute('aria-label','Music genres');
    const forward = button('Continue', () => {
      offset = scroll.scrollTop;
      query = ''; tab = 'For you'; show(2);
    }, 'primary taste-next');
    const count = node('span', '', 'taste-count');
    forward.append(icon('arrow'));
    actions.append(count, forward);
    function update() {
      forward.disabled = !styles.size;
      count.textContent = styles.size + ' of 6 picked';
      status.textContent = '';
    }
    for (const name of options) {
      const i = data.genres.indexOf(name);
      const mark = node('span',undefined,'taste-mark');
      const tile = button('', () => {
        if (styles.has(name)) styles.delete(name);
        else {
          if (styles.size >= 6) { status.textContent = 'Remove a genre to choose another.'; return; }
          if ([...styles,name].join(', ').length > 150) {
            status.textContent = 'Remove a longer style before adding another.'; return;
          }
          styles.add(name);
        }
        reflect(); update();
      }, 'genre-tile', name);
      tile.dataset.ink = i < 0 ? 2 : i % 10;
      function reflect() {
        tile.setAttribute('aria-pressed', styles.has(name));
        mark.replaceChildren(icon(styles.has(name) ? 'check' : 'plus'));
      }
      reflect();
      tile.append(disc(i), node('strong',name), mark);
      grid.append(tile);
    }
    panel.append(grid); update();
  }
  function showArtists() {
    const field = node('div',undefined,'taste-search search-field');
    const input = node('input');
    input.type = 'search'; input.autocomplete = 'off';
    input.placeholder = 'Search artists or songs';
    input.setAttribute('aria-label','Search artist and song picks');
    input.value = query;
    const clear = iconButton('close', () => { query = input.value = ''; list(); input.focus(); }, 'Clear artist search');
    field.append(icon('search'),input,clear);
    const tabs = node('div', undefined, 'taste-tabs');
    const choices = node('div', undefined, 'artist-grid');
    const selectedList = node('div', undefined, 'taste-picked');
    const related = [...styles].map(s => data.artists[s]).filter(Boolean);
    // Deal one example from each chosen genre before showing second picks.
    const matches = [...new Set([0,1,2,3].flatMap(i => related.map(names => names[i])).filter(Boolean))];
    const everyone = Object.keys(data.songs);
    const searchable = new Map(everyone.map(a => [a, normaliseSearch(a + ' ' + data.songs[a])]));
    const sets = {'For you':matches.length ? matches : data.popular, Popular:data.popular, Trending:data.trending, All:everyone};
    const help = node('small', 'Song examples from Spotify · ' + data.month,'taste-source');
    function update() {
      selectedList.replaceChildren();
      for (const name of picked) {
        const tag = button(name, () => { picked.delete(name); update(); }, 'picked-name', 'Remove ' + name);
        tag.append(icon('close'));
        selectedList.append(tag);
      }
      if (!picked.size) selectedList.append(node('small','Song examples from Spotify · ' + data.month,'taste-credit'));
      help.hidden = !picked.size;
      for (const option of choices.querySelectorAll('button')) {
        const active = picked.has(option.dataset.artist);
        option.setAttribute('aria-pressed',active);
        option.lastChild.replaceChildren(icon(active ? 'check' : 'plus'));
      }
      status.textContent = first ? 'Wi-Fi recommended. Daily downloads stay off.'
        : locked ? 'Saving changes stops the current batch. Saved songs stay on this device.'
        : 'These choices guide Discover and your offline mixes.';
    }
    function list() {
      clear.hidden = !query;
      const term = normaliseSearch(query.trim());
      for (const option of tabs.children) option.setAttribute('aria-pressed', !term && option.textContent === tab);
      const words = term.split(/\s+/);
      const artists = term ? everyone.filter(a => words.every(word => searchable.get(a).includes(word))) : sets[tab];
      choices.replaceChildren();
      for (const name of artists) {
        const option = button('', () => {
          if (picked.has(name)) picked.delete(name);
          else if (picked.size >= 3) { status.textContent = 'Remove a pick to choose another artist.'; return; }
          else {
            picked.add(name);
            update();
            selectedList.scrollLeft = selectedList.scrollWidth;
            return;
          }
          update();
        }, 'artist-choice', name + ' · ' + data.songs[name]);
        option.dataset.artist = name;
        const credit = node('span',undefined,'artist-text');
        credit.append(node('strong',name),node('small',data.songs[name]));
        option.append(disc(artKey(name)),credit,node('span',undefined,'taste-mark'));
        choices.append(option);
      }
      if (!artists.length) choices.append(node('p','No preset matches. Try a different name or song.','muted'));
      update();
    }
    input.oninput = () => { query = input.value; list(); };
    input.onkeydown = e => { if (e.key === 'Enter') input.blur(); };
    for (const key of Object.keys(sets)) {
      tabs.append(button(key, () => { tab = key; query = input.value = ''; list(); }));
    }
    panel.append(field,tabs,selectedList,choices,help);
    if (first) {
      const remaining = source.target - daily.manual.added;
      const download = button('Download ' + remaining + (remaining === 1 ? ' song' : ' songs'), () => submit('download'),'primary');
      download.prepend(icon('download'));
      actions.append(button('Save only', () => submit('save'),'quiet'), download);
    } else {
      const save = button('Save preferences', () => submit('save'),'primary');
      save.prepend(icon('check'));
      actions.append(save);
    }
    list();
  }
  function show(next) {
    step = next;
    page.dataset.step = step;
    const brand = node('span',undefined,'taste-brand');
    if (step === 1) brand.append(node('span','','logo'),document.createTextNode('Muso'));
    else {
      const prev = button('Back',back,'quiet taste-back');
      prev.prepend(icon('arrow')); brand.append(prev);
    }
    const meter = node('span',undefined,'taste-meter');
    meter.setAttribute('aria-label','Step ' + step + ' of 2');
    meter.append(node('i'),node('i'));
    const leave = button(first ? 'Skip' : 'Cancel', () => first ? submit('dismiss') : close(),'quiet taste-exit');
    bar.replaceChildren(brand,meter,leave);
    panel.replaceChildren(); actions.replaceChildren(); status.textContent = '';
    heading.replaceChildren(document.createTextNode(step === 1 ? 'Find your sound' : 'Who’s on repeat'),node('span',step === 1 ? '.' : '?'));
    lead.textContent = step === 1 ? 'Pick up to 6 genres to shape your discoveries.' : 'Pick up to 3 artists, or carry on with genres alone.';
    if (step === 1) showGenres();
    else showArtists();
    scroll.scrollTop = step === 1 ? offset : 0;
    heading.focus({preventScroll:true});
  }
  closeTaste = cause => cause === 'share' && !saving ? close() : back();
  surface.oncancel = event => { event.preventDefault(); back(); };
  document.body.append(surface);
  document.body.classList.add('choosing-taste');
  show(1);
  surface.showModal();
  heading.focus({preventScroll:true});
}
