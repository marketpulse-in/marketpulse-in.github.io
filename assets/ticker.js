/* Floating market ticker, fixed to the bottom of every page.
   India: Nifty 50, Sensex, Nifty Bank, India VIX from the site's own live data (app.js fires mp:live every 30 s and
   mp:fast every ~2 s in market hours). Crypto and commodities: Hyperliquid's public API (no key, browser CORS allowed).
   Prices stream over wss://api.hyperliquid.xyz/ws as each coin's best bid/offer (bbo: every change, several a second for
   BTC; allMids only arrives about every 12 s), shown as the mid, for the main exchange and the trade.xyz market, which
   lists gold, silver, oil, gas, copper, platinum; change is against Hyperliquid's prevDayPx (price 24 hours ago),
   refreshed from /info every 5 minutes. Collapsible; the choice is remembered in this browser only. */
(() => {
  const HL_INFO = 'https://api.hyperliquid.xyz/info', HL_WS = 'wss://api.hyperliquid.xyz/ws';
  const GROUPS = [
    { id: 'in', label: 'India', items: [['Nifty 50', 'Nifty 50'], ['Sensex', 'Sensex'], ['Nifty Bank', 'Bank Nifty'], ['India VIX', 'India VIX']] },
    { id: 'cx', label: 'Crypto', items: [['BTC', 'Bitcoin'], ['ETH', 'Ether'], ['SOL', 'Solana'], ['HYPE', 'HYPE'], ['XRP', 'XRP'], ['BNB', 'BNB'], ['DOGE', 'Dogecoin']] },
    { id: 'cm', label: 'Commodities', items: [['xyz:GOLD', 'Gold'], ['xyz:SILVER', 'Silver'], ['xyz:CL', 'WTI crude'], ['xyz:BRENTOIL', 'Brent crude'],
      ['xyz:NATGAS', 'Natural gas'], ['xyz:COPPER', 'Copper'], ['xyz:PLATINUM', 'Platinum']] },
  ];
  const store = { get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } } };
  const mk = (tag, cls, txt) => { const n = document.createElement(tag); if (cls) n.className = cls; if (txt != null) n.textContent = txt; return n; };

  const Q = {};          // key -> {px, prev}
  const nodes = {};      // key -> [{item, px, ch}] (original + the copy that makes the loop seamless)
  const bar = mk('div', 'mt-bar'); bar.setAttribute('role', 'region'); bar.setAttribute('aria-label', 'Market ticker');
  const view = mk('div', 'mt-view'), track = mk('div', 'mt-track');
  const btn = mk('button', 'mt-toggle'); btn.type = 'button';
  view.append(track); bar.append(view, btn);
  const pill = mk('button', 'mt-pill', 'Ticker'); pill.type = 'button'; pill.title = 'Show the market ticker';
  btn.title = 'Hide the ticker'; btn.setAttribute('aria-label', 'Hide the ticker'); btn.textContent = '×';

  function build() {
    const one = mk('div', 'mt-set');
    GROUPS.forEach((g) => {
      one.append(mk('span', 'mt-group', g.label));
      g.items.forEach(([key, name]) => {
        const a = mk(g.id === 'in' ? 'a' : 'span', 'mt-item'); if (g.id === 'in') a.href = '#live';
        a.dataset.k = key; a.title = g.id === 'in' ? `${name} · NSE / BSE live` : `${name} · Hyperliquid${key.startsWith('xyz:') ? ' (trade.xyz)' : ''} perpetual, US$, change vs 24 hours ago`;
        a.append(mk('b', null, name), mk('span', 'mt-px', '—'), mk('span', 'mt-ch', ''));
        one.append(a);
      });
    });
    const two = one.cloneNode(true); two.setAttribute('aria-hidden', 'true'); two.querySelectorAll('a').forEach((a) => { a.tabIndex = -1; });
    track.replaceChildren(one, two);
    track.querySelectorAll('.mt-item').forEach((it) => { (nodes[it.dataset.k] = nodes[it.dataset.k] || []).push({ item: it, px: it.querySelector('.mt-px'), ch: it.querySelector('.mt-ch') }); });
  }
  const dec = (v, inr) => (inr ? 2 : v >= 10000 ? 0 : v >= 100 ? 2 : v >= 1 ? 3 : 5);
  const fmt = (v, inr) => v.toLocaleString(inr ? 'en-IN' : 'en-US', { minimumFractionDigits: Math.min(2, dec(v, inr)), maximumFractionDigits: dec(v, inr) });
  function paint(key) {
    const q = Q[key], ns = nodes[key]; if (!q || !ns || !(q.px > 0)) return;
    const inr = !GROUPS[1].items.concat(GROUPS[2].items).some(([k]) => k === key);
    const txt = (inr ? '' : '$') + fmt(q.px, inr);
    const ch = q.chg != null ? q.chg : q.prev > 0 ? (q.px / q.prev - 1) * 100 : null;
    ns.forEach((n) => {
      if (n.px.textContent !== txt) {
        const was = parseFloat(n.px.textContent.replace(/[$,]/g, ''));
        n.px.textContent = txt;
        if (isFinite(was) && was !== q.px) { n.item.classList.remove('mt-up', 'mt-down'); void n.item.offsetWidth; n.item.classList.add(q.px > was ? 'mt-up' : 'mt-down'); }
      }
      n.ch.textContent = ch == null || !isFinite(ch) ? '' : `${ch >= 0 ? '▲' : '▼'} ${Math.abs(ch).toFixed(2)}%`;
      n.ch.className = 'mt-ch ' + (ch == null ? '' : ch >= 0 ? 'up' : 'down');
    });
  }
  // the loop speed follows the content width (about 45 px a second)
  function speed() { const w = track.firstChild ? track.firstChild.getBoundingClientRect().width : 0; if (w) track.style.setProperty('--mt-s', Math.round(w / 45) + 's'); }

  // ---- India: the site's own live data
  function fromLive(L) {
    if (!L) return;
    (L.indices || []).forEach((i) => { if (nodes[i.name] && i.last > 0) { Q[i.name] = { px: +i.last, chg: i.chg_pct != null ? +i.chg_pct : null }; paint(i.name); } });
  }
  document.addEventListener('mp:live', (e) => fromLive(e.detail));
  document.addEventListener('mp:fast', (e) => {
    Object.entries((e.detail || {}).idx || {}).forEach(([n, v]) => { if (nodes[n] && v.last > 0) { Q[n] = { px: +v.last, chg: v.chg_pct != null ? +v.chg_pct : (Q[n] || {}).chg }; paint(n); } });
  });

  // ---- crypto + commodities: Hyperliquid
  const HL_KEYS = new Set(GROUPS[1].items.concat(GROUPS[2].items).map(([k]) => k));
  async function snapshot() {
    for (const dex of ['', 'xyz']) {
      try {
        const r = await fetch(HL_INFO, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(dex ? { type: 'metaAndAssetCtxs', dex } : { type: 'metaAndAssetCtxs' }) });
        if (!r.ok) continue;
        const [meta, ctx] = await r.json();
        meta.universe.forEach((u, i) => {
          if (!HL_KEYS.has(u.name)) return;
          const c = ctx[i] || {}; const px = +(c.midPx || c.markPx), prev = +c.prevDayPx;
          Q[u.name] = { px: (Q[u.name] && Q[u.name].live) ? Q[u.name].px : px, prev, live: Q[u.name] && Q[u.name].live };
          paint(u.name);
        });
      } catch (e) { /* offline: keep what is shown */ }
    }
    speed();
  }
  let ws = null, retry = 0, pend = {}, flushT = null;
  function flush() { flushT = null; const p = pend; pend = {}; Object.entries(p).forEach(([k, v]) => { const q = Q[k] || (Q[k] = {}); q.px = v; q.live = true; paint(k); }); }
  function connect() {
    if (ws || document.hidden) return;
    try { ws = new WebSocket(HL_WS); } catch (e) { return; }
    const me = ws; let ping;
    me.onopen = () => {
      retry = 0;
      HL_KEYS.forEach((coin) => me.send(JSON.stringify({ method: 'subscribe', subscription: { type: 'bbo', coin } })));
      ping = setInterval(() => { try { me.send(JSON.stringify({ method: 'ping' })); } catch (e) { /* closed */ } }, 50000);
    };
    me.onmessage = (ev) => {
      let d; try { d = JSON.parse(ev.data); } catch (e) { return; }
      if (d.channel !== 'bbo' || !d.data || !HL_KEYS.has(d.data.coin)) return;
      const [b, a] = d.data.bbo || [];
      const mid = b && a ? (+b.px + +a.px) / 2 : +(b || a || {}).px;
      if (mid > 0) pend[d.data.coin] = mid;
      if (!flushT) flushT = setTimeout(flush, 250);   // repaint up to four times a second
    };
    me.onclose = () => { clearInterval(ping); if (ws !== me) return; ws = null; setTimeout(connect, Math.min(60000, 2000 * 2 ** retry++)); };
    me.onerror = () => { try { me.close(); } catch (e) { /* closed */ } };
  }
  // hidden tab for a minute: hang up; back: reconnect and refresh the 24 h reference
  let hideT = null;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { hideT = setTimeout(() => { const w = ws; ws = null; try { w && w.close(); } catch (e) { /* closed */ } }, 60000); }
    else { clearTimeout(hideT); connect(); snapshot(); }
  });

  // ---- show / hide
  function setOpen(open) {
    bar.hidden = !open; pill.hidden = open;
    document.body.classList.toggle('mt-on', open);
    store.set('mp-ticker', open ? '1' : '0');
    if (open) speed();
  }
  btn.addEventListener('click', () => setOpen(false));
  pill.addEventListener('click', () => setOpen(true));

  function start() {
    build();
    document.body.append(bar, pill);
    setOpen(store.get('mp-ticker') !== '0');
    snapshot(); connect();
    setInterval(() => { if (!document.hidden) snapshot(); }, 5 * 60 * 1000);
    window.addEventListener('resize', speed);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
