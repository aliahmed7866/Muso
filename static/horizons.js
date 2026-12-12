'use strict';
// Small reusable panoramic prints. There is one vector source per palette,
// shared between every banner, thumbnail and playlist in that colour.
(() => {
  const inks = [
    '231742 83497d ff9367 fff1bb c05d76 602b60 201632',
    '081d41 0c5e78 4dd5b2 fff1b8 3e969a 165169 06192e',
    '21173f 674bad e88ccb ffe5cb ae64a8 4d387d 1d1736',
    '191c43 435ea3 ff9a78 fff0bf c56782 454a85 111e45',
    '0f2434 11535a 99db95 fff6bf 3d967f 155558 0d2637',
    '33163c a63062 ff8853 ffe597 e65d59 7d284d 321333',
    '0a1435 243e89 5ec8e0 e0fcff 3b7dc0 203c80 10193c',
    '2d1844 8a547d f2b173 fff4d4 bf7763 674466 221734'
  ];
  function print(index) {
    const [night, sky, horizon, light, far, mid, dark] = inks[index].split(' ').map(c => '#' + c);
    let seed = 189147 + index * 101;
    const roll = n => {seed = (Math.imul(seed,1664525) + 1013904223) >>> 0; return Math.floor(n * seed / 4294967296);};
    const x = 524 + roll(35), y = 88 + roll(15), r = 37 + roll(14);
    const lake = [0,1,4,6].includes(index), forest = [0,1,4,5].includes(index);
    const gradient = (name, ...colours) => '<linearGradient id="' + name + '" x2="0" y2="1">' +
      colours.map((c,i) => '<stop offset="'+i/(colours.length-1)+'" stop-color="'+c+'"/>').join('')+'</linearGradient>';
    let svg = '<svg xmlns="http://www.w3.org/2000/svg" width="720" height="240" viewBox="0 0 720 240"><defs>' +
      gradient('air', night, sky, horizon, light) + gradient('water', horizon, mid, dark) +
      gradient('sun', light,light,horizon) + gradient('ridge', far,mid) + gradient('near',mid,dark) +
      '<radialGradient id="glow"><stop stop-color="'+light+'"/><stop offset="1" stop-color="'+horizon+'" stop-opacity="0"/></radialGradient>' +
      '<path id="fir" d="M0 0L-9 27L-4 25L-15 48L-8 44L-20 69L-11 65L-23 90L-3 87L-3 106H3V87L23 90L11 65L20 69L8 44L15 48L4 25L9 27Z"/></defs>' +
      '<path d="M0 0H720V202H0Z" fill="url(#air)"/><circle cx="'+x+'" cy="'+y+'" r="196" fill="url(#glow)" opacity=".74"/>';
    const path = (d,c,op=1) => { svg+='<path d="'+d+'" fill="'+c+'" opacity="'+op+'"/>'; };
    const line = (d,c,op,w=1) => { svg+='<path d="'+d+'" stroke="'+c+'" stroke-width="'+w+'" opacity="'+op+'" fill="none"/>'; };
    let dots = '', glints = '';
    for (let i=0; i<110; i++) {
      const u=roll(720), v=roll(94);
      dots+='M'+u+' '+v+'h'+(1+roll(2));
      if (i<9) glints+='M'+u+' '+(v-4)+'l1 3 3 1-3 1-1 4-1-4-3-1 3-1Z';
    }
    line(dots,light,.65,1.3); path(glints,light,.85);
    svg+='<g transform="translate('+x+' '+y+')"><circle r="'+r+'" fill="url(#sun)"/>';
    for (const gap of [7,13]) svg+='<circle r="'+(r+gap)+'" stroke="'+light+'" opacity=".35" fill="none"/>';
    if ([2,3,7].includes(index)) {
      svg+='<g transform="rotate(-22)"><ellipse rx="96" ry="17" stroke="'+light+'" opacity=".72" fill="none"/><circle cx="91" cy="6" r="3.6" fill="'+light+'"/></g>';
    }
    svg+='</g>';
    for (let i=0; i<20; i++) {
      const u=roll(705), v=77+roll(72), w=20+roll(80);
      path('M'+u+' '+v+'q'+Math.floor(w/2)+' -4 '+w+' 1Z', light,.12);
    }
    if (lake || index===5) {
      for (let i=0;i<5;i++) {
        const u=x-146+i*16, v=56+roll(22);
        line('M'+u+' '+v+'q5 -1 9 4q2 -6 9 -7',dark,.85,1.75);
      }
    }
    function hill(base,height,fill,contours=0) {
      let d='', phase=roll(628)/100;
      for (let u=0;u<=720;u+=6) {
        const t=u/47+phase;
        const v=Math.round(base-height*(.55*Math.sin(t)+.22*Math.sin(t*2.43)+.13*Math.cos(t*3.4)) +
          (forest ? roll(6) : 0) - Math.max(0, Math.abs(u-x)-84)*.13);
        d+=(u?'L':'M')+u+' '+v;
      }
      path(d+'V270H0Z',fill);
      line(d,light,.38,1.35);
      if (contours) {
        svg+='<g id="r'+base+'"><path d="'+d+'" fill="none" stroke="'+light+'" stroke-width=".85" opacity=".34"/></g>';
        for(let i=1;i<=contours;i++) svg+='<use href="#r'+base+'" y="'+(3*i+i*i/5)+'"/>';
      }
    }
    hill(125,30,far);
    hill(145,40,'url(#ridge)');
    if (lake) {
      path('M0 157H720V256H0Z','url(#water)');
      let water='', shine='';
      for(let i=0;i<110;i++) {
        const d=roll(84);
        water+='M'+roll(720)+' '+(157+d)+'h'+(6+roll(41));
        shine+='M'+(x-12+roll(32+d)-Math.floor(d/2))+' '+(157+d)+'h'+(2+roll(17));
      }
      line(water,dark,.25,1.25);line(shine,light,.65,1.75);
      path('M0 105Q180 176 310 136T462 174L400 176L457 188L295 202H0Z',mid);
      path('M720 99Q655 111 628 147L592 164L623 168L602 173L720 185Z',mid);
    } else {
      hill(177,36,'url(#ridge)',8);
      hill(208,47,'url(#near)',10);
      hill(248,43,dark,6);
    }
    if (forest || lake) {
      path('M0 85L252 106L392 188L470 210L521 241H0Z M720 128L651 186L622 220L587 241H720Z',dark);
      svg+='<g fill="'+dark+'">';
      for (const side of [-1,1]) {
        for(let i=0; i<21; i++) {
          const size=(9+(20-i)*(.8+roll(3)))/100;
          const tx=(side===1?718:296)-side*i*(side===1?6:10), ty=(side===1?154:152)+Math.round(i*4.8);
          svg+='<use href="#fir" transform="translate('+tx+' '+(ty-Math.floor(90*size))+') scale('+size.toFixed(2)+')"/>';
        }
      }
      svg+='</g>';
    }
    return 'url("data:image/svg+xml,' + encodeURIComponent(svg+'</svg>') + '")';
  }
  inks.forEach((_,i) => document.documentElement.style.setProperty('--horizon-'+i, print(i)));
})();
