/* World markets heatmap on the Overview page (#ov-world), repainted every second.
   Official levels: the `world` branch (scripts/world.py, Yahoo Finance, a new w/<slot>.json every minute).
   Per-second moves: Hyperliquid perpetuals over wss://api.hyperliquid.xyz/ws (best bid/offer, mid), straight in the browser
   (no key, CORS open). A market with a perp moves on from Yahoo's official change: (1 + chg) × (perp now / perp at Yahoo's
   quote time) − 1. India uses the site's own Angel One feed (mp:fast, every ~0.5 s in NSE hours) when it is live.
   Closed markets show their last session's change, with the perp's move since the close underneath. */
(() => {
  const RAW = 'https://raw.githubusercontent.com/marketpulse-in/marketpulse-in.github.io/world/';
  const HL_WS = 'wss://api.hyperliquid.xyz/ws';
  const SCALE = { eq: 2.5, cm: 3, fx: 1, cx: 5 };     // % change that gets the full colour
  const INDIA = { 'Nifty 50': 'nifty', 'Nifty Bank': 'bank', Sensex: 'sensex' };
  const mk = (tag, cls, txt) => { const n = document.createElement(tag); if (cls) n.className = cls; if (txt != null) n.textContent = txt; return n; };
  const MP = () => window.MP || {};

  let W = null;                 // latest world.json
  const mids = {}, seen = {};   // perp coin -> mid, last update (ms)
  const india = {};             // id -> {last, chg, at}
  const tiles = {};             // id -> {box, chg, lvl, sub, badge, was}
  let root = null, note = null, built = '';

  // ---- data: the newest minute slot, then world.json as the fallback
  let skew = 0;
  async function load() {
    const now = Date.now() / 1000 + skew;
    let s = Math.floor(now / 60) * 60; if (now - s < 20) s -= 60;   // a slot is published a few seconds into its minute
    for (let k = 0; k < 4; k++, s -= 60) {
      if (W && s <= W.t - (W.t % 60)) return;
      try { const r = await fetch(`${RAW}w/${s}.json`, { cache: 'no-store' }); if (r.ok) { take(await r.json()); return; } } catch (e) { return; }
    }
    try { const r = await fetch(`${RAW}world.json?t=${Math.floor(Date.now() / 300000)}`, { cache: 'no-store' }); if (r.ok) take(await r.json()); } catch (e) { /* offline */ }
  }
  function take(d) {
    if (!d || !d.m || (W && d.t <= W.t)) return;
    W = d;
    d.m.forEach((m) => { if (m.hl && m.mid > 0 && !mids[m.hl]) mids[m.hl] = m.mid; });
    build(); connect(); paint();
  }

  // ---- what a tile shows
  function view(m) {
    // a perp quote counts as live while the socket is up and it changed in the last minute (quiet perps tick less often)
    const live = m.hl && mids[m.hl] > 0 && ws && ws.readyState === 1 && Date.now() - (seen[m.hl] || 0) < 60000;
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

  // ---- layout: one block per region
  function build() {
    if (!root) return;
    const sig = W.m.map((m) => m.id).join(',');
    if (sig === built) return;
    built = sig; root.replaceChildren();
    Object.keys(tiles).forEach((k) => delete tiles[k]);
    (W.regions || []).forEach(([rid, rname]) => {
      const ms = W.m.filter((m) => m.r === rid); if (!ms.length) return;
      const sec = mk('div', 'wm-reg'); const h = mk('h3', 'wm-rh', rname); sec.append(h);
      const grid = mk('div', 'wm-grid');
      ms.forEach((m) => {
        const box = mk('div', 'wm-t'); box.tabIndex = 0;
        const top = mk('div', 'wm-top'); const badge = mk('span', 'wm-b');
        top.append(mk('span', 'wm-n', m.n), badge);
        const chg = mk('span', 'wm-c'), lvl = mk('span', 'wm-l'), sub = mk('span', 'wm-s');
        box.append(top, chg, lvl, sub);
        const tip = (ev) => {
          const v = view(m), T = MP().tipShow; if (!T) return;
          const rows = [['Now', num(v.lvl)], [v.h24 ? '24 h change' : 'Day change', pct(v.chg)]];
          if (m.prev) rows.push([v.h24 ? '24 h ago' : 'Previous close', num(m.prev)]);
          if (!v.h24 && m.last) rows.push(['Official last', `${num(m.last)} · ${clock(m.qt, m.tz)} local`]);
          if (v.since != null) rows.push(['Perp since close', pct(v.since)]);
          rows.push(['Status', v.state === 'live' ? 'Live, every second' : v.state === 'delayed' ? 'Open, about a minute delayed' : 'Closed'], ['Source', v.src]);
          T(ev, m.n, rows);
        };
        box.addEventListener('pointermove', tip); box.addEventListener('pointerleave', () => MP().tipHide && MP().tipHide());
        box.addEventListener('focus', () => { const r = box.getBoundingClientRect(); tip({ clientX: r.left, clientY: r.bottom }); });
        box.addEventListener('blur', () => MP().tipHide && MP().tipHide());
        grid.append(box);
        tiles[m.id] = { m, box, chg, lvl, sub, badge, was: null };
      });
      sec.append(grid); root.append(sec);
    });
  }

  function paint() {
    if (!W || !root || root.offsetParent === null) return;   // Overview not on screen
    let live = 0;
    Object.values(tiles).forEach((t) => {
      const v = view(t.m), c = v.chg;
      if (v.state === 'live') live++;
      const k = c == null ? 0 : Math.min(1, Math.abs(c) / (SCALE[t.m.k] || 2.5));
      t.box.style.background = c == null ? '' : `color-mix(in srgb, ${c >= 0 ? 'var(--up)' : 'var(--down)'} ${Math.round(6 + 58 * k)}%, var(--surface))`;
      t.box.classList.toggle('wm-strong', k > 0.55);
      t.box.classList.toggle('wm-shut', v.state === 'closed');
      const txt = pct(c);
      if (t.chg.textContent !== txt) t.chg.textContent = txt;
      const lt = num(v.lvl); if (t.lvl.textContent !== lt) t.lvl.textContent = lt;
      const st = v.since != null ? `since close ${pct(v.since)}` : v.h24 ? '24 h' : '';
      if (t.sub.textContent !== st) t.sub.textContent = st;
      const bt = v.state === 'live' ? 'LIVE' : v.state === 'delayed' ? '1 MIN' : 'CLOSED';
      if (t.badge.textContent !== bt) { t.badge.textContent = bt; t.badge.className = 'wm-b wm-' + v.state; }
      if (t.was != null && v.lvl !== t.was && v.state === 'live') {
        t.box.classList.remove('wm-fu', 'wm-fd'); void t.box.offsetWidth; t.box.classList.add(v.lvl > t.was ? 'wm-fu' : 'wm-fd');
      }
      t.was = v.lvl;
    });
    if (note) {
      const open = W.m.filter((m) => m.open && !m.h24).length;
      note.textContent = `${live} streaming live · ${open} markets open · levels ${String(W.updated).slice(11, 16)} IST`;
    }
  }

  // ---- Hyperliquid: best bid/offer for every perp on the map
  let ws = null, retry = 0, subs = new Set();
  function coins() { return new Set((W ? W.m : []).filter((m) => m.hl).map((m) => m.hl)); }
  function connect() {
    if (!W || document.hidden) return;
    const want = coins();
    if (ws && ws.readyState === 1) { want.forEach((c) => { if (!subs.has(c)) { ws.send(JSON.stringify({ method: 'subscribe', subscription: { type: 'bbo', coin: c } })); subs.add(c); } }); return; }
    if (ws) return;
    try { ws = new WebSocket(HL_WS); } catch (e) { return; }
    const me = ws; let ping;
    me.onopen = () => {
      retry = 0; subs = new Set();
      coins().forEach((c) => { me.send(JSON.stringify({ method: 'subscribe', subscription: { type: 'bbo', coin: c } })); subs.add(c); });
      ping = setInterval(() => { try { me.send(JSON.stringify({ method: 'ping' })); } catch (e) { /* closed */ } }, 50000);
    };
    me.onmessage = (ev) => {
      let d; try { d = JSON.parse(ev.data); } catch (e) { return; }
      if (d.channel !== 'bbo' || !d.data) return;
      const [b, a] = d.data.bbo || [];
      const mid = b && a ? (+b.px + +a.px) / 2 : +(b || a || {}).px;
      if (mid > 0) { mids[d.data.coin] = mid; seen[d.data.coin] = Date.now(); }
    };
    me.onclose = () => { clearInterval(ping); if (ws !== me) return; ws = null; setTimeout(connect, Math.min(60000, 2000 * 2 ** retry++)); };
    me.onerror = () => { try { me.close(); } catch (e) { /* closed */ } };
  }

  // ---- India from the site's own real-time feed (assets/app.js)
  document.addEventListener('mp:fast', (e) => {
    Object.entries((e.detail || {}).idx || {}).forEach(([n, v]) => { const id = INDIA[n]; if (id && v.last > 0) india[id] = { last: +v.last, chg: v.chg_pct != null ? +v.chg_pct : null, at: Date.now() }; });
  });

  let hideT = null;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { hideT = setTimeout(() => { const w = ws; ws = null; try { w && w.close(); } catch (e) { /* closed */ } }, 60000); }
    else { clearTimeout(hideT); load(); connect(); }
  });

  function start() {
    root = document.getElementById('ov-world'); note = document.getElementById('ov-world-note');
    if (!root) return;
    load();
    setInterval(paint, 1000);
    // new official levels: 25 s after each minute
    const tick = () => { if (!document.hidden) load(); setTimeout(tick, 60000 - ((Date.now() - 25000) % 60000)); };
    setTimeout(tick, 60000 - ((Date.now() - 25000) % 60000));
    window.addEventListener('hashchange', () => setTimeout(paint, 50));
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
