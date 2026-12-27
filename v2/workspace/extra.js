/* Design E add-ons: move the section links into a grouped left sidebar (a drawer on screens under 1000px, opened from a
   menu button in the top bar), with an icon per section. app.js still finds the links as `.nav a`. */
(function () {
  'use strict';
  const I = {
    overview: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
    live: 'M3 12h4l3-8 4 16 3-8h4',
    markets: 'M3 17l6-6 4 4 8-8M15 7h6v6',
    rotation: 'M20 12a8 8 0 1 1-3-6.3M20 4v5h-5',
    highs: 'M12 3l2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z',
    dma: 'M3 17c4-8 8 4 12-4s4-4 6-4M3 21h18',
    results: 'M4 5h16v15H4zM4 10h16M9 3v4M15 3v4',
    concalls: 'M4 5h16v11H9l-5 4z',
    congrats: 'M7 10v11M3 10h4v11H3zM7 11l4-8a2 2 0 0 1 3 2l-1 5h6a2 2 0 0 1 2 2.3l-1.5 7A2 2 0 0 1 17.5 21H7',
    guidance: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
    ipo: 'M20 12v9H4v-9M2 7h20v5H2zM12 21V7',
    corpact: 'M4 4l8 7 8-7M12 11v10M8 17l4 4 4-4',
    cash: 'M4 20h16M6 16V9M10 16V5M14 16v-6M18 16V7',
    deals: 'M7 7h10l-3-3M17 17H7l3 3',
    fno: 'M12 3v18M5 8l7-5 7 5M5 16l7 5 7-5',
    orderflow: 'M4 6h10M4 12h16M4 18h7',
    skew: 'M3 20C8 20 9 4 12 4s4 16 9 16',
    economy: 'M3 21h18M5 21V10l7-6 7 6v11M9 21v-6h6v6',
    mcx: 'M12 3l8 5v8l-8 5-8-5V8z',
    backtest: 'M3 12a9 9 0 1 0 3-6.7M3 4v5h5M12 7v5l3 2',
    about: 'M12 8h.01M11 12h1v5h1M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18',
  };
  const GROUPS = [
    ['Markets', ['overview', 'live', 'markets', 'rotation', 'highs', 'dma', 'economy']],
    ['Companies', ['results', 'concalls', 'congrats', 'guidance', 'ipo', 'corpact']],
    ['Flows & derivatives', ['cash', 'deals', 'fno', 'orderflow', 'skew']],
    ['Commodities & tools', ['mcx', 'backtest']],
    ['', ['about']],
  ];
  const old = document.querySelector('.bar .nav'); if (!old) return;
  const links = new Map([...old.querySelectorAll('a')].map((a) => [a.getAttribute('href').slice(1), a]));
  const icon = (k) => {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true');
    s.innerHTML = `<path d="${I[k] || I.about}" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>`;
    return s;
  };
  const side = document.createElement('aside'); side.className = 'ws-side'; side.id = 'ws-side';
  const brand = document.querySelector('.bar .brand').cloneNode(true);
  const nav = document.createElement('nav'); nav.className = 'nav'; nav.setAttribute('aria-label', 'Sections');
  const add = (k) => { const a = links.get(k); if (!a) return; links.delete(k); const t = document.createElement('span'); t.textContent = a.textContent; a.replaceChildren(icon(k), t); nav.append(a); };
  GROUPS.forEach(([label, keys]) => {
    if (label) { const h = document.createElement('p'); h.className = 'ws-grp'; h.textContent = label; nav.append(h); }
    else { const sp = document.createElement('p'); sp.className = 'ws-grp'; sp.setAttribute('aria-hidden', 'true'); sp.textContent = ' '; nav.append(sp); }
    keys.forEach(add);
  });
  [...links.keys()].forEach(add);   // any section added later without a group still shows, at the end
  side.append(brand, nav);
  old.remove();
  document.body.prepend(side);

  // drawer for narrower screens
  const scrim = document.createElement('div'); scrim.className = 'ws-scrim';
  document.body.append(scrim);
  const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'ws-menu';
  btn.setAttribute('aria-label', 'Menu'); btn.setAttribute('aria-controls', 'ws-side'); btn.setAttribute('aria-expanded', 'false');
  btn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
  document.querySelector('.bar-in').prepend(btn);
  const narrow = matchMedia('(max-width: 999px)');
  const set = (open) => {
    document.body.classList.toggle('ws-open', open); btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) { const a = nav.querySelector('a[aria-current="page"]') || nav.querySelector('a'); if (a) a.focus(); }
  };
  btn.addEventListener('click', () => set(!document.body.classList.contains('ws-open')));
  scrim.addEventListener('click', () => set(false));
  nav.addEventListener('click', (e) => { if (e.target.closest('a') && narrow.matches) set(false); });
  side.addEventListener('keydown', (e) => { if (e.key === 'Escape' && document.body.classList.contains('ws-open')) { set(false); btn.focus(); } });
  narrow.addEventListener('change', () => set(false));
})();
