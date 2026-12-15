/* World markets heatmap on the Overview page (#ov-world), repainted up to four times a second.
   Official levels (scripts/world.py, Yahoo Finance): pushed every 10 s through the live relay (Cloudflare Worker
   cloud/live-feed, message {"w": {...}}); the `world` branch on GitHub (w/<slot>.json every minute) is the fallback.
   Per-second moves: Hyperliquid perpetuals over wss://api.hyperliquid.xyz/ws (best bid/offer mid), straight in the browser.
   A market with a perp moves on from Yahoo's official change: (1 + chg) × (perp now / perp at Yahoo's quote time) − 1.
   India uses the site's own Angel One feed (mp:fast) in NSE hours. Closed markets show the last session's change. */
(() => {
  const RAW = 'https://raw.githubusercontent.com/marketpulse-in/marketpulse-in.github.io/world/';
  const RELAY = 'wss://mp-live.rohitmer138.workers.dev/ws';
  const HL_WS = 'wss://api.hyperliquid.xyz/ws';
  const SCALE = { eq: 2.5, cm: 3, fx: 1, cx: 5 };     // % change that gets the full colour
  const INDIA = { 'Nifty 50': 'nifty', 'Nifty Bank': 'bank', Sensex: 'sensex' };
  const SHORT = {
    'Canada TSX': 'TSX', 'Brazil Bovespa': 'Bovespa', 'Mexico IPC': 'Mexico', 'Germany DAX': 'DAX', 'UK FTSE 100': 'FTSE 100',
    'France CAC 40': 'CAC 40', 'Italy FTSE MIB': 'FTSE MIB', 'Spain IBEX 35': 'IBEX 35', 'Netherlands AEX': 'AEX',
    'Switzerland SMI': 'SMI', 'Turkey BIST 100': 'BIST 100', 'Israel TA-125': 'TA-125', 'South Africa JSE': 'JSE',
    'Japan Nikkei 225': 'Nikkei', 'Hong Kong Hang Seng': 'Hang Seng', 'China Shanghai': 'Shanghai', 'China CSI 300': 'CSI 300',
    'Korea KOSPI': 'KOSPI', 'Taiwan TAIEX': 'TAIEX', 'Australia ASX 200': 'ASX 200', 'Singapore STI': 'STI',
    'Indonesia JCI': 'Jakarta', 'Malaysia KLCI': 'KLCI', 'Thailand SET': 'SET', 'New Zealand NZX 50': 'NZX 50',
    'Nifty Midcap 150': 'Midcap 150', 'US dollar index': 'DXY', 'Natural gas': 'Nat gas',
  };
  const mk = (tag, cls, txt) => { const n = document.createElement(tag); if (cls) n.className = cls; if (txt != null) n.textContent = txt; return n; };
  const MP = () => window.MP || {};

  let W = null;                 // latest snapshot
  const mids = {}, seen = {};   // perp coin -> mid, last update (ms)
  const india = {};             // id -> {last, chg, at}
  const tiles = {};             // id -> {m, box, chg, lvl, was}
  let root = null, note = null, built = '';

  function take(d) {
    if (!d || !d.m || (W && d.t <= W.t)) return;
    W = d;
    d.m.forEach((m) => { if (m.hl && m.mid > 0 && !mids[m.hl]) mids[m.hl] = m.mid; });
    build(); hlConnect(); dirty();
  }

  // ---- fallback: the newest minute slot on GitHub, then world.json
  async function loadGit() {
    if (relayLive()) return;
    const now = Date.now() / 1000;
    let s = Math.floor(now / 60) * 60; if (now - s < 20) s -= 60;
    for (let k = 0; k < 4; k++, s -= 60) {
      if (W && s <= W.t - (W.t % 60)) return;
      try { const r = await fetch(`${RAW}w/${s}.json`, { cache: 'no-store' }); if (r.ok) { take(await r.json()); return; } } catch (e) { return; }
    }
    try { const r = await fetch(`${RAW}world.json?t=${Math.floor(Date.now() / 300000)}`, { cache: 'no-store' }); if (r.ok) take(await r.json()); } catch (e) { /* offline */ }
  }

  // ---- what a tile shows
  function view(m) {
    const live = m.hl && mids[m.hl] > 0 && hl && hl.readyState === 1 && Date.now() - (seen[m.hl] || 0) < 60000;
    const ind = india[m.id] && Date.now() - india[m.id].at < 15000 && m.open ? india[m.id] : null;
    if (ind) return { chg: ind.chg, lvl: ind.last, state: 'live', src: 'Angel One live feed' };
    if (m.h24) {
      const px = live ? mids[m.hl] : m.last;
      return { chg: m.prev > 0 ? (px / m.prev - 1) * 100 : m.chg, lvl: px, state: live ? 'live' : 'delayed', src: 'Hyperliquid perpetual, change vs 24 hours ago', h24: true };
    }
    if (m.open && m.ref > 0 && mids[m.hl] > 0) {
      const f = mids[m.hl] / m.ref;
      return { chg: ((1 + (m.chg || 0) / 100) * f - 1) * 100, lvl: m.last * f, state: live ? 'live' : 'delayed', src: `Yahoo Finance, moved on every second by the ${m.hl.replace('xyz:', '')} perpetual` };
    }
    const v = { chg: m.chg, lvl: m.last, state: m.open ? 'delayed' : 'closed', src: 'Yahoo Finance' };
    if (!m.open && m.ref > 0 && mids[m.hl] > 0) v.since = (mids[m.hl] / m.ref - 1) * 100;
    return v;
  }
  const dec = (v) => (v >= 10000 ? 0 : v >= 100 ? 2 : v >= 10 ? 3 : 4);
  const num = (v) => (v > 0 ? v.toLocaleString('en-US', { minimumFractionDigits: Math.min(2, dec(v)), maximumFractionDigits: dec(v) }) : '—');
  const pct = (v, d = 2) => (v == null || !isFinite(v) ? '—' : `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(d)}%`);
  const clock = (t, tz) => { try { return new Date(t * 1000).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: tz || 'Asia/Kolkata' }); } catch (e) { return ''; } };
  const STATE = { live: 'Live, every second', delayed: 'Open, official level up to a minute behind', closed: 'Closed: last session' };

  // ---- layout: one compact row of tiles per region
  function build() {
    if (!root) return;
    const sig = W.m.map((m) => m.id).join(',');
    if (sig === built) return;
    built = sig; root.replaceChildren();
    Object.keys(tiles).forEach((k) => delete tiles[k]);
    (W.regions || []).forEach(([rid, rname]) => {
      const ms = W.m.filter((m) => m.r === rid); if (!ms.length) return;
      const sec = mk('div', 'wm-reg'); sec.append(mk('h3', 'wm-rh', rname.replace('Europe, Middle East & Africa', 'Europe & MEA')));
      const grid = mk('div', 'wm-grid');
      ms.forEach((m) => {
        const box = mk('div', 'wm-t'); box.tabIndex = 0;
        const chg = mk('span', 'wm-c'), lvl = mk('span', 'wm-l');
        box.append(mk('span', 'wm-n', SHORT[m.n] || m.n), chg, lvl);
        const tip = (ev) => {
          const v = view(m), T = MP().tipShow; if (!T) return;
          const rows = [['Now', num(v.lvl)], [v.h24 ? '24 h change' : 'Day change', pct(v.chg)]];
          if (m.prev) rows.push([v.h24 ? '24 h ago' : 'Previous close', num(m.prev)]);
          if (!v.h24 && m.last) rows.push(['Official last', `${num(m.last)} · ${clock(m.qt, m.tz)} local`]);
          if (v.since != null) rows.push(['Perp since close', pct(v.since)]);
          rows.push(['Status', STATE[v.state]], ['Source', v.src]);
          T(ev, m.n, rows);
        };
        box.addEventListener('pointermove', tip); box.addEventListener('pointerleave', () => MP().tipHide && MP().tipHide());
        box.addEventListener('focus', () => { const r = box.getBoundingClientRect(); tip({ clientX: r.left, clientY: r.bottom }); });
        box.addEventListener('blur', () => MP().tipHide && MP().tipHide());
        grid.append(box);
        tiles[m.id] = { m, box, chg, lvl, was: null, st: '' };
      });
      sec.append(grid); root.append(sec);
    });
  }

  // repaint on the next frame after any change, at most four times a second
  let queued = false, lastPaint = 0;
  function dirty() {
    if (queued) return; queued = true;
    const wait = Math.max(0, 250 - (Date.now() - lastPaint));
    setTimeout(() => requestAnimationFrame(() => { queued = false; lastPaint = Date.now(); paint(); }), wait);
  }
  function paint() {
    if (!W || !root || root.offsetParent === null || document.hidden) return;   // Overview not on screen
    let live = 0;
    Object.values(tiles).forEach((t) => {
      const v = view(t.m), c = v.chg;
      if (v.state === 'live') live++;
      const k = c == null ? 0 : Math.min(1, Math.abs(c) / (SCALE[t.m.k] || 2.5));
      const bg = c == null ? '' : `color-mix(in srgb, ${c >= 0 ? 'var(--up)' : 'var(--down)'} ${Math.round(6 + 58 * k)}%, var(--surface))`;
      if (t.bg !== bg) { t.box.style.background = bg; t.bg = bg; }
      const txt = pct(c); if (t.chg.textContent !== txt) t.chg.textContent = txt;
      const lt = num(v.lvl); if (t.lvl.textContent !== lt) t.lvl.textContent = lt;
      if (t.st !== v.state) { t.box.classList.remove('wm-live', 'wm-delayed', 'wm-closed'); t.box.classList.add('wm-' + v.state); t.st = v.state; }
      if (t.was != null && v.lvl !== t.was && v.state === 'live') {
        t.box.classList.remove('wm-fu', 'wm-fd'); void t.box.offsetWidth; t.box.classList.add(v.lvl > t.was ? 'wm-fu' : 'wm-fd');
      }
      t.was = v.lvl;
    });
    if (note) {
      const open = W.m.filter((m) => m.open && !m.h24).length;
      const txt = `${live} live · ${open} open · levels ${String(W.updated).slice(11, 19)} IST`;
      if (note.textContent !== txt) note.textContent = txt;
    }
  }

  // ---- Hyperliquid: best bid/offer for every perp on the map
  let hl = null, hlRetry = 0, subs = new Set();
  const coins = () => new Set((W ? W.m : []).filter((m) => m.hl).map((m) => m.hl));
  const sub = (ws, c) => { ws.send(JSON.stringify({ method: 'subscribe', subscription: { type: 'bbo', coin: c } })); subs.add(c); };
  function hlConnect() {
    if (!W || document.hidden) return;
    if (hl && hl.readyState === 1) { coins().forEach((c) => { if (!subs.has(c)) sub(hl, c); }); return; }
    if (hl) return;
    try { hl = new WebSocket(HL_WS); } catch (e) { return; }
    const me = hl; let ping;
    me.onopen = () => { hlRetry = 0; subs = new Set(); coins().forEach((c) => sub(me, c)); ping = setInterval(() => { try { me.send(JSON.stringify({ method: 'ping' })); } catch (e) { /* closed */ } }, 50000); };
    me.onmessage = (ev) => {
      let d; try { d = JSON.parse(ev.data); } catch (e) { return; }
      if (d.channel !== 'bbo' || !d.data) return;
      const [b, a] = d.data.bbo || [];
      const mid = b && a ? (+b.px + +a.px) / 2 : +(b || a || {}).px;
      if (mid > 0 && mid !== mids[d.data.coin]) { mids[d.data.coin] = mid; seen[d.data.coin] = Date.now(); dirty(); }
      else if (mid > 0) seen[d.data.coin] = Date.now();
    };
    me.onclose = () => { clearInterval(ping); if (hl !== me) return; hl = null; setTimeout(hlConnect, Math.min(60000, 2000 * 2 ** hlRetry++)); };
    me.onerror = () => { try { me.close(); } catch (e) { /* closed */ } };
  }

  // ---- live relay: official levels every 10 s
  let rl = null, rlRetry = 0, rlAt = 0;
  const relayLive = () => Date.now() - rlAt < 45000;
  function relayConnect() {
    if (rl || document.hidden || !('WebSocket' in window)) return;
    try { rl = new WebSocket(RELAY); } catch (e) { return; }
    const me = rl; let ping;
    me.onopen = () => { rlRetry = 0; ping = setInterval(() => { try { me.send('ping'); } catch (e) { /* closed */ } }, 30000); };
    me.onmessage = (ev) => {
      if (typeof ev.data !== 'string' || !ev.data.startsWith('{"w"')) return;   // prices and order flow are for other cards
      let d; try { d = JSON.parse(ev.data); } catch (e) { return; }
      rlAt = Date.now(); take(d.w);
    };
    me.onclose = () => { clearInterval(ping); if (rl !== me) return; rl = null; setTimeout(relayConnect, Math.min(60000, 3000 * 2 ** rlRetry++)); };
    me.onerror = () => { try { me.close(); } catch (e) { /* closed */ } };
  }

  // ---- India from the site's own real-time feed (assets/app.js)
  document.addEventListener('mp:fast', (e) => {
    let any = false;
    Object.entries((e.detail || {}).idx || {}).forEach(([n, v]) => { const id = INDIA[n]; if (id && v.last > 0) { india[id] = { last: +v.last, chg: v.chg_pct != null ? +v.chg_pct : null, at: Date.now() }; any = true; } });
    if (any) dirty();
  });

  let hideT = null;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      hideT = setTimeout(() => { [hl, rl].forEach((w) => { try { w && w.close(); } catch (e) { /* closed */ } }); hl = rl = null; }, 60000);
    } else { clearTimeout(hideT); relayConnect(); loadGit(); hlConnect(); dirty(); }
  });

  function start() {
    root = document.getElementById('ov-world'); note = document.getElementById('ov-world-note');
    if (!root) return;
    relayConnect(); loadGit();
    setInterval(() => { if (!document.hidden) loadGit(); }, 30000);   // only fetches when the relay has gone quiet
    setInterval(dirty, 1000);                                          // ages the live / delayed states
    window.addEventListener('hashchange', () => setTimeout(dirty, 50));
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
