'use strict';

// Share and paste use the same read-only preview. The only action that writes a
// playlist is the confirmation at the bottom of the sheet.
function playlistLink(value) {
  return /https?:\/\/(?:spotify\.link|spotify\.app\.link|spoti\.fi)\//i.test(value) || /(?:^|\s)spotify:playlist:|https?:\/\/(?:www\.)?open\.spotify\.com\/(?:intl-[\w-]+\/)?(?:embed\/|user\/[\w.-]+\/)?playlist\//i.test(value);
}

function copyLabel(text, detail, id) {
  const header = node('div', undefined,'copy-title');
  const art = node('span', undefined, 'cover');
  coverArt(art, {id});
  const block = node('div');
  block.append(node('strong',text), node('small',detail));
  header.append(art,block);
  return header;
}

function sourceCredit(data) {
  const footer = node('div',undefined,'copy-source');
  const skipped = [];
  if (data.skipped) skipped.push(data.skipped + ' unavailable');
  if (data.duplicates) skipped.push(data.duplicates + ' repeats skipped');
  if (data.source) {
    const link = node('a','Open in Spotify');
    link.href = data.source;
    link.rel = 'noopener noreferrer';
    footer.append(link);
  }
  if (skipped.length) footer.append(node('small',skipped.join(' · ')));
  if (data.source) footer.append(node('small',data.saved ? 'Saved track list · Spotify may have changed since this copy.' : data.limited
    ? 'Spotify may only show part of this playlist. Check the count or paste the full list.'
    : 'Only songs in the public preview are included.'));
  return footer;
}

function copyRow(row, index, action) {
  const line = node('div',undefined,'copy-row');
  const meta = node('div');
  meta.append(node('strong',row.title),node('small',row.artist + (row.duration ? ' · ' + time(row.duration) : '')));
  line.append(node('small',String(index + 1)),meta);
  if (row.track_id) {
    const saved = node('span',undefined,'copy-saved');
    saved.append(icon('check'));
    saved.setAttribute('aria-label','In your library');
    line.append(saved);
  } else if (['queued','working'].includes(row.status)) {
    line.append(node('small',row.status === 'working' ? 'Finding…' : 'Queued'));
  } else if (action) {
    const label = row.job_id ? 'Review' : 'Find';
    line.append(button(label,action,'copy-pick',label + ' ' + row.title));
  } else line.append(node('small','To find'));
  return line;
}

function copyPlaylist(value = '', start = false) {
  const shell = node('div',undefined,'copy-sheet');
  if (!modal('Copy playlist',shell)) return;
  const present = () => dialog.open && shell.isConnected;
  let sequence = 0;
  function editor(asText = false, error = '') {
    sequence++;
    const mode = node('div',undefined,'copy-tabs');
    for (const [isText,label] of [[false,'Spotify link'],[true,'Song list']]) {
      const option = button(label, () => { if (isText !== asText) editor(isText); });
      option.setAttribute('aria-pressed', isText === asText);
      mode.append(option);
    }
    const description = node('p',asText ? 'Paste one artist and song per line, or a CSV with artist and track names.'
      : 'Paste a public Spotify playlist. Muso checks your saved songs first.','muted');
    const entry = node(asText ? 'textarea':'input');
    entry.setAttribute('aria-label',asText ? 'Paste song list' : 'Spotify playlist link');
    entry.placeholder = asText ? 'Artist – Song title\nArtist – Song title' : 'https://open.spotify.com/playlist/…';
    entry.value = asText ? shell.textDraft || '' : value;
    entry.maxLength = asText ? 200000 : 4000; entry.autocomplete = 'off';
    entry.spellcheck = false;
    if (!asText) entry.inputMode = 'url';
    const preview = button('Preview playlist', () => load(entry.value.trim(),asText),'primary');
    preview.prepend(icon('playlist'));
    entry.oninput = () => {
      preview.disabled = !entry.value.trim();
      if (asText) shell.textDraft = entry.value;
      else value = entry.value;
    };
    entry.oninput();
    entry.onkeydown = e => { if (!asText && e.key === 'Enter' && !e.isComposing) preview.click(); };
    shell.replaceChildren(mode,description,entry);
    if (!asText) {
      const picks=node('div',undefined,'local-lists');
      shell.append(picks);
      api('playlist-copies/saved').then(({lists})=>{
        if (!picks.isConnected || !lists?.length) return;
        picks.append(node('small','Saved Spotify lists'));
        for (const list of lists) {
          const open=button('',()=>load(list.source,false,true),'copy-local');
          open.append(node('strong',list.name),node('small',list.count+' songs'));
          picks.append(open);
        }
      }).catch(()=>{});
    }
    if (error) {
      const hint = node('p',error,'copy-error');
      hint.setAttribute('role','alert'); shell.append(hint);
      if (!asText) shell.append(button('Paste song list instead', () => editor(true),'quiet'));
    }
    shell.append(preview,node('small','Copies the song list only. You choose which recordings to save.','muted'));
    dialog.scrollTop = 0;
  }
  async function load(raw, asText, saved=false) {
    if (!raw) return;
    const revision = ++sequence;
    shell.replaceChildren(node('p',asText ? 'Checking your list…' : 'Reading public playlist…'),
      node('progress'),button('Cancel',() => editor(asText),'quiet'));
    try {
      const data = await api('playlist-copies/preview','POST',asText ? {text:raw}:saved ? {saved:raw}:{url:raw});
      if (!present() || revision !== sequence) return;
      if (data.track) {
        const saveTrack=button('Find & save song',()=>importLink(data.track),'primary');
        shell.replaceChildren(node('strong','This Spotify link opens a song.'),saveTrack,
          button('Back',()=>editor(false),'quiet'));
        return;
      }
      const items = data.items;
      const count = items.filter(r=>r.track_id).length;
      const summary = copyLabel(data.name, items.length + (items.length===1 ? ' song' : ' songs') +
        ' · ' + count + ' saved · ' + (items.length-count) + ' to find',data.source || data.name);
      const name = node('input'); name.value = data.name; name.maxLength = 80;
      name.setAttribute('aria-label','Playlist name'); name.placeholder = 'Playlist name';
      const list = node('div',undefined,'copy-list');
      const more = button('Show more', () => renderMore(),'quiet');
      let shown = 0;
      function renderMore() {
        const limit = Math.min(items.length,shown+40);
        while (shown<limit) list.append(copyRow(items[shown],shown++));
        more.hidden = shown===items.length;
      }
      renderMore();
      const find=node('input');
      find.type='checkbox';
      const option=node('label',undefined,'copy-find');
      option.append(find,node('span','Find and save missing songs'));
      const showFind=!data.existing && count<items.length;
      const save = button(data.extra ? 'Add '+data.extra+' songs' : data.existing ? 'Open playlist':'Copy playlist',async () => {
        if (save.disabled) return;
        save.disabled = true;
        try {
          const result = data.existing && !data.extra ? {id:data.existing} :
            await api('playlist-copies','POST',{name:name.value.trim(),preview:data.preview,extend:!!data.extra,find_missing:find.checked});
          if (!present()) return;
          dialog.close();
          await refresh({prune:false});
          navigate(result.id);
          if (find.checked) await copyDetails(result.id);
        } finally {save.disabled=false;}
      },'primary');
      name.oninput=()=>{save.disabled=!name.value.trim();};
      const actions = node('div',undefined,'copy-footer');
      actions.append(button('Back',()=>editor(asText),'quiet'),save);
      const footer=node('div',undefined,'copy-commit');
      if (showFind) footer.append(option);
      footer.append(actions);
      shell.replaceChildren(summary, data.existing ? node('small',data.extra ? 'Append the missing songs without changing your edits.' : 'You already copied this playlist. Your edits are safe.') : name,
        sourceCredit(data),list,more,footer);
      dialog.scrollTop = 0;
    } catch (error) {
      if (present() && revision===sequence) editor(asText,error.message);
    }
  }
  if (start && value) load(value,false);
  else editor();
}

function copyBanner(playlist) {
  const info = playlist.copy_info;
  const banner = button('',()=>copyDetails(playlist.id),'copy-banner','Find playlist songs');
  const block = node('span');
  block.append(node('strong',info.missing ? 'Find missing songs' : 'Playlist details'),
    node('small',(info.total-info.missing)+' of '+info.total+' ready'));
  banner.append(icon('disc'),block,icon('arrow'));
  return banner;
}

// A new playlist with no saved audio should still look like a playlist.
// Populate only the open view. The list stays local until the listener taps Find.
async function showUnmatchedPlaylist(panel,pid) {
  const revision=panel.revision=(panel.revision||0)+1;
  if (!panel.children.length) panel.append(node('small','Checking your songs…','muted'));
  try {
    const data=await api('playlist-copies/'+pid);
    if (!panel.isConnected || panel.revision!==revision) return;
    const list=node('div',undefined,'copy-list');
    const head=node('div',undefined,'copy-actions');
    head.append(node('strong','In this playlist'),node('small','Choose a song to find','muted'));
    panel.replaceChildren(head,list);
    let shown=0;
    const more=button('Show more songs',()=>show(shown+20),'quiet');
    function show(limit) {
      panel.shown=limit;
      while (shown<Math.min(limit,data.items.length)) {
        const row=data.items[shown++];
        const line=copyRow(row,row.slot,()=>chooseCopySong(pid,row,null));
        const art=node('span',undefined,'cover');
        coverArt(art,{id:row.ref || row.artist+' '+row.title});
        line.firstChild.replaceWith(art);
        list.append(line);
      }
      more.hidden=shown===data.items.length;
    }
    show(panel.shown||12);
    panel.append(more);
  } catch(error) {
    if (panel.isConnected && panel.revision===revision)
      panel.replaceChildren(button('Show playlist songs',()=>copyDetails(pid),'quiet'));
  }
}

async function copyDetails(pid,position = 0) {
  const shell = node('div',undefined,'copy-sheet');
  const path = 'playlist-copies/' + pid;
  if (!modal('Playlist songs',shell)) return;
  let acting = false, updating = false, timer, showingAll = false, first = true, limit = 50;
  const alive = () => dialog.open && shell.isConnected;
  const command = body => api(path,'POST',body);
  async function update(action) {
    if (!alive() || updating || acting) return;
    clearTimeout(timer);
    updating = true;
    try {
      let message = '';
      if (action) {
        acting = true;
        const result = await command({action});
        if (action==='rescan') message = result.added + ' more matched in your library.';
        if (action==='stop') message = 'Queued searches stopped. The current song can finish.';
        await refresh({prune:false});
        await poll();
      }
      const data = await api(path);
      if (!alive()) return;
      const items=data.items, missing=items.filter(r=>!r.track_id);
      const waiting=missing.filter(r=>!r.job_id);
      const review=missing.filter(row=>row.provider==='playlist' && ['failed','needs_match'].includes(row.status));
      const active=missing.filter(r=>['queued','working'].includes(r.status));
      const signature = JSON.stringify(items.map(r=>[r.slot,r.track_id,r.status]));
      if (active.length) timer=setTimeout(()=>update(),2200);
      if (!action && signature===shell.snapshot) return;
      if (shell.snapshot && signature!==shell.snapshot) await refresh({prune:false});
      if (!alive()) return;
      shell.snapshot=signature;
      const top = first ? position : dialog.scrollTop;
      first = false;
      const count = items.length-missing.length;
      shell.replaceChildren(copyLabel(data.name,count+' of '+items.length+' ready'+
        (active.length?' · '+active.length+' queued or searching':'')+
        (review.length?' · '+review.length+' to review':''),pid));
      if (missing.length) {
        const progress=node('progress');
        progress.max=items.length;
        progress.value=count;
        progress.setAttribute('aria-label','Songs ready');
        shell.append(progress);
      }
      const commands=node('div',undefined,'copy-actions');
      if (active.length) {
        commands.append(button('Stop queued',()=>update('stop'),'quiet'));
      } else if (waiting.length + review.length > 10) {
        const all=button('Find & save all '+(waiting.length+review.length),()=>update('save_all'),'primary');
        all.prepend(icon('download'));
        commands.append(all);
        if (waiting.length) commands.append(button('Next '+Math.min(10,waiting.length),()=>update('batch'),'quiet'));
      } else if (waiting.length) {
        const total=Math.min(10,waiting.length);
        const batch=button('Find & save '+(total===1?'1 song':'next '+total),()=>update('batch'),'primary');
        batch.prepend(icon('download'));
        commands.append(batch);
      }
      if (!active.length && review.length && waiting.length + review.length <= 10) {
        commands.append(button('Retry automatic matches',()=>update('retry_matches'),'quiet'));
      }
      if (!active.length && missing.length) commands.append(button('Check library',()=>update('rescan'),'quiet'));
      if (commands.childElementCount) shell.append(commands);
      if (missing.length) shell.append(node('small', active.length ? 'Keep Muso open. Saved songs are ready to play.'
        : waiting.length ? 'Saves matching YouTube releases, including versions named on the list. Use Wi-Fi for large imports.'
        : 'These songs need your choice. Tap Review to find a recording.','muted'));
      if (message) shell.append(node('small',message,'copy-confirm'));
      if (missing.length && count) {
        const tabs=node('div',undefined,'copy-tabs');
        for(const [all,label] of [[false,'To find · '+missing.length],[true,'All · '+items.length]]) {
          const tab=button(label,()=>{showingAll=all;limit=50;shell.snapshot=null;return update();});
          tab.setAttribute('aria-pressed',all===showingAll);
          tabs.append(tab);
        }
        shell.append(tabs);
      }
      const visible=showingAll||!missing.length ? items : missing;
      const list=node('div',undefined,'copy-list');
      for(const row of visible.slice(0,limit)) {
        list.append(copyRow(row,row.slot,()=>chooseCopySong(pid,row,dialog.scrollTop)));
      }
      shell.append(list);
      if (visible.length>limit) shell.append(button('Show more',()=>{limit+=50;shell.snapshot=null;return update();},'quiet'));
      shell.append(sourceCredit(data));
      dialog.scrollTop=top;
    } catch(error) {
      if (alive()) {
        if (shell.snapshot) toast(error.message);
        else shell.replaceChildren(node('p',error.message),button('Try again',()=>update()));
      }
    } finally { acting=updating=false; }
  }
  shell.append(node('p','Checking your playlist…'));
  await update();
}

function chooseCopySong(pid,row,position) {
  const query = (row.artist.split(', ')[0].slice(0,70)+' '+row.title).slice(0,160);
  const panel=node('div',undefined,'copy-sheet');
  const results=node('div',undefined,'copy-recordings');
  let busy=false;
  const back=()=>position===null ? dialog.close() : copyDetails(pid,position);
  async function save(payload) {
    if (busy) return;
    busy=true; panel.inert=true;
    try {
      await api('playlist-copies/'+pid,'POST',{...payload,slot:row.slot});
      await refresh({prune:false});
      if (panel.isConnected && dialog.open) {busy=false;await back();}
    } finally {busy=false;panel.inert=false;}
  }
  const job={target:row,choose:(result,video=false)=>save({action:'pick',url:result.url,...(video?{video_audio:true}:{})})};
  const search=form('Find recording','Song or artist','Search', q=>searchInto(q,results,job),query);
  const local=button('Choose from library',()=>{
    const input=node('input');input.type='search';input.placeholder='Find a saved song';input.setAttribute('aria-label',input.placeholder);
    const choices=node('div',undefined,'copy-list');
    input.oninput=()=>{
      const terms=normaliseSearch(input.value.trim()).split(/\s+/);
      const list=tracks.filter(t=>terms.every(w=>normaliseSearch(t.artist+' '+t.title).includes(w))).slice(0,30);
      choices.replaceChildren();
      for (const track of list) {
        const pick=button('',()=>save({action:'link',track_id:track.id}),'copy-local');
        pick.append(node('strong',playerTitle(track)),node('small',track.artist+' · '+time(track.duration)));
        choices.append(pick);
      }
      if(!list.length) choices.append(node('p','No saved songs match.','muted'));
    };
    results.searchRequest=null;
    results.replaceChildren(input,choices);
    input.value=row.title;input.oninput();input.focus();
  },'quiet');
  const actions=node('div',undefined,'copy-actions');
  actions.append(button('Back to playlist',back,'quiet'));
  if (tracks.length) actions.append(local);
  panel.append(actions,copyLabel(row.title,row.artist+(row.duration?' · '+time(row.duration):''),row.ref||query),
    search,results);
  if (!modal('Find recording',panel)) return;
  dismissGuard=()=>!busy;
  const previous=jobs.find(j=>j.id===row.job_id);
  if (previous?.candidates?.length) results.append(candidates(previous.candidates,job));
  else searchInto(query,results,job);
}
