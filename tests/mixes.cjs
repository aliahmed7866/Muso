const assert = require('node:assert/strict');
const {create} = require('../static/mixes.js');
const now = 1700000000;
const song = (id, values={}) => ({id, title:id, artist:'Artist '+id, genre:'', album:'', liked:false, plays:0, ...values});
const fixed = {random:()=>0.5, now};
const pool=[song('seed',{artist:'A',genre:'Jazz'}),song('related',{artist:'B',genre:'Jazz'}),song('other',{artist:'C',genre:'Rock'}),song('same',{artist:'A',genre:'Jazz'})];
const original=JSON.stringify(pool);
const seeded=create(pool,{...fixed,seedId:'seed'});
assert.equal(seeded[0].id,'seed');
assert.equal(seeded[1].id,'related','Genre match wins when avoiding the seed artist');
for(let i=1;i<seeded.length;i++)assert.notEqual(seeded[i].artist,seeded[i-1].artist);
assert.equal(JSON.stringify(pool),original,'Mixing never mutates the library');
assert.equal(create([pool[0],pool[0]],fixed).length,1);
assert.equal(create([],fixed).length,0);
assert.equal(create([pool[0]],{...fixed,seedId:'missing'})[0].id,'seed');
const preferences=[song('liked',{liked:true,plays:10,last_played:now-60*86400}),song('new'),song('just-played',{plays:1,last_played:now})];
assert.equal(create(preferences,{...fixed,mode:'favourites'})[0].id,'liked');
assert.equal(create(preferences,{...fixed,mode:'unheard'})[0].id,'new');
assert.notEqual(create(preferences,fixed)[0].id,'just-played');
assert.equal(new Set(create(Array.from({length:40},(_,i)=>song('single-'+i,{artist:'One artist'})),fixed).map(t=>t.id)).size,30);
const large=Array.from({length:12004},(_,i)=>song(String(i),{artist:'Artist '+i%100}));
const mix=create(large,{...fixed,limit:999});
assert.equal(mix.length,60);assert.equal(new Set(mix.map(t=>t.id)).size,60);
assert.equal(new Set(mix.map(t=>t.artist)).size,60,'Large libraries spread artists through the mix');
assert.equal(create(pool,{...fixed,random:()=>0}).length,4,'Zero random draws remain finite');
console.log('PASS: offline affinity, variety, preference weighting, seed order, empty/single/duplicate inputs and bounded 12,004-song mixing');

const {smart}=require('../static/mixes.js');
const timed=Array.from({length:40},(_,i)=>song(String(i),{duration:120}));
timed.push(song('unknown'), song('long',{duration:1500}));
const commute=create(timed,{...fixed,minutes:15});
assert.equal(commute.length,7);
assert.equal(commute.reduce((acc,row)=>acc+row.duration,0),840);
assert.deepEqual(create(timed,{...fixed,minutes:15,seedId:'long'}),[]);
assert.equal(create(timed,{...fixed,minutes:15,seedId:'6'})[0].id,'6');
const library=[
  song('A',{artist:'Beyoncé',genre:'Pop',liked:true,source:'local',created:now}),
  song('B',{artist:'Beyoncé',genre:'Pop',liked:true,plays:1,last_played:now-15*86400,source:'local',created:now-60*86400}),
  song('C',{liked:false,plays:2,last_played:now,source:'youtube',created:now})];
const choose=rules=>smart(library,rules,now).map(t=>t.id);
assert.deepEqual(choose({liked:true,query:'pop beyonce',listening:'unheard',added:'week'}),['A']);
assert.deepEqual(choose({liked:true,listening:'forgotten',source:'local'}),['B']);
assert.deepEqual(choose({listening:'recent',source:'online'}),['C']);
assert.deepEqual(choose({order:'popular'}),['C','B','A']);
assert.deepEqual(library.map(t=>t.id),['A','B','C']);
console.log('PASS: timed mixes, seeded limits and smart playlist intersections');

const {afterSearch} = require('../static/mixes.js');
assert.deepEqual(afterSearch(pool, pool.slice(0,3), 2, ['related','same','deleted','other']), ['seed','related','same']);
assert.deepEqual(afterSearch(pool, [pool[0]], 0, ['same','same'], pool.slice(0,2)), ['same','related','other']);
assert.deepEqual(afterSearch([pool[0]], [pool[0]], 0), []);
const huge = Array.from({length:12004}, (_,i) => song(String(i)));
assert.equal(afterSearch(huge, huge, huge.length-1).length, 9999);
assert.equal(afterSearch(huge, [huge[0]], 0).length, 15);
assert.equal(JSON.stringify(pool),original);
console.log('PASS: last search hit, queued priority, offline fallback, no self-repeat, large-library cap');
