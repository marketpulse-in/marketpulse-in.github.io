/* MarketPulse — stock chart popup.
   Any stock symbol on the site (tags, tables, lists, heatmap, calendar, guidance, concalls) opens a 5-year daily
   price chart: candles or line, 1M–5Y, volume, 50/200-day averages. Plus the site search in the top bar (stocks, indices, pages).
   Data: the `px` branch (scripts/px_data.py, nightly from Yahoo Finance), read from raw.githubusercontent.
   Tabs: Price chart · Financials (same `hold` branch, f/<SYM>.json: Screener-style results, P&L, balance sheet, cash
   flow, ratios) · Holding pattern (`hold` branch, scripts/hold_data.py: quarterly shareholding + holders named
   in the exchange filings, which only name holders above 1%) · Mutual funds (`mf` branch, scripts/mf_holdings.py:
   every scheme's holding from the AMCs' monthly portfolio disclosures, however small). */
(() => {
  const { el, F } = window.MP;
  const PX = window.MP_PX || 'https://raw.githubusercontent.com/marketpulse-in/marketpulse-in.github.io/px/';
  let IDX = null; let idxP = null;
  const cache = new Map();
  const RAW = 'https://raw.githubusercontent.com/marketpulse-in/marketpulse-in.github.io/';
  const HOLD = window.MP_HOLD || RAW + 'hold/'; const MF = window.MP_MF || RAW + 'mf/';
  const jcache = new Map();
  const getJ = (u) => { if (!jcache.has(u)) jcache.set(u, fetch(u).then((r) => (r.ok ? r.json() : null)).catch(() => null).then((j) => { if (!j) jcache.delete(u); return j; })); return jcache.get(u); };
  const loadHold = (s) => getJ(HOLD + 'h/' + encodeURIComponent(s) + '.json');
  const loadMf = (s) => getJ(MF + 'm/' + encodeURIComponent(s) + '.json');
  const loadMfIdx = () => getJ(MF + 'index.json');
  const loadFin = (s) => getJ(HOLD + 'f/' + encodeURIComponent(s) + '.json');
  const loadIndex = () => idxP || (idxP = fetch(PX + 'index.json').then((r) => (r.ok ? r.json() : { rows: [] })).then((j) => {
    IDX = new Map(j.rows.map((r) => [r[0], { n: r[1], last: r[2] }])); IDX.asof = j.asof; return IDX;
  }).catch(() => { IDX = new Map(); return IDX; }));
  const loadSym = (s) => {
    if (!cache.has(s)) cache.set(s, fetch(PX + 's/' + encodeURIComponent(s) + '.json').then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then((j) => j.d.map((d, i) => ({ t: new Date(Date.UTC(Math.floor(d / 1e4), Math.floor(d / 100) % 100 - 1, d % 100)), o: j.o[i], h: j.h[i], l: j.l[i], c: j.c[i], v: j.v[i] })))
      .catch((e) => { cache.delete(s); throw e; }));
    return cache.get(s);
  };

  // ------------------------------------------------------------ make symbols clickable
  const SYM_RE = /^[A-Z0-9][A-Z0-9&\-]{0,19}$/;
  function mark(node, sym) {
    if (!sym || node.dataset.chart || !SYM_RE.test(sym) || !IDX || !IDX.has(sym)) return;
    node.dataset.chart = sym; node.classList.add('sym-link');
    if (!/^(BUTTON|A)$/.test(node.tagName)) { node.tabIndex = 0; node.setAttribute('role', 'button'); }
    node.setAttribute('aria-label', `Price chart: ${sym}`);
  }
  function decorate(root) {
    if (!IDX) return;
    root.querySelectorAll('.tag:not([data-chart])').forEach((n) => mark(n, n.textContent.trim()));
    root.querySelectorAll('.who > strong:not([data-chart])').forEach((n) => mark(n, n.textContent.trim()));
    root.querySelectorAll('#lv-heat > div:not([data-chart])').forEach((n) => { const h = n.querySelector('.hn'); if (h) mark(n, h.textContent.trim()); });
    root.querySelectorAll('li > .nm > small').forEach((n) => { const li = n.closest('li'); if (li && !li.dataset.chart) mark(li, n.textContent.trim()); });
    root.querySelectorAll('.co-head > h3:not([data-chart])').forEach((n) => { const m = n.textContent.match(/\(([^()]+)\)\s*$/); if (m) mark(n, m[1].trim()); });
    // sortable tables: makeTable tags each row with its symbol; the symbol (or company) cell becomes the link
    root.querySelectorAll('tr[data-sym]:not([data-charted])').forEach((tr) => {
      tr.dataset.charted = '1'; const s = tr.dataset.sym; if (!IDX.has(s)) return;
      const tds = [...tr.cells];
      const own = tds.find((td) => td.textContent.trim() === s);
      if (own && own.querySelector('button')) {           // cell already has its own action (deals: filter) → add a small chart button
        const b = el('button', 'sym-ico'); b.type = 'button'; b.title = `Price chart: ${s}`; b.setAttribute('aria-label', `Price chart: ${s}`); b.dataset.chart = s;
        b.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 12l4-4 3 2 5-6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
        own.append(b); return;
      }
      const nm = tr.dataset.nm;
      const td = own || (nm && tds.find((x) => x.textContent.trim() === nm && !x.querySelector('a,button')));
      if (td) mark(td, s);
    });
  }
  let pend = false;
  const mo = new MutationObserver(() => { if (pend) return; pend = true; requestAnimationFrame(() => { pend = false; decorate(document.body); }); });
  document.addEventListener('click', (ev) => {
    const n = ev.target.closest('[data-chart]'); if (!n) return;
    ev.preventDefault(); ev.stopPropagation(); open(n.dataset.chart);
  }, true);
  document.addEventListener('keydown', (ev) => {
    if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.dataset && ev.target.dataset.chart && ev.target.getAttribute('role') === 'button') { ev.preventDefault(); open(ev.target.dataset.chart); }
  });

  // ------------------------------------------------------------ search box in the top bar
  // One box for stocks (all ~3,000 NSE main-board + SME), the site's pages and the live indices. Ranked matching on
  // symbol, company name, word starts and initials, plus common short names (SBI, L&T, HUL...). Keyboard: "/" or
  // Ctrl/Cmd+K to focus, arrows, Enter, Esc. Empty box: recent searches and popular stocks. Each stock row also opens
  // straight to its Holding pattern or Mutual funds tab.
  const ALIAS = { SBI: 'SBIN', 'L&T': 'LT', LNT: 'LT', HUL: 'HINDUNILVR', AIRTEL: 'BHARTIARTL', BAJAJ: 'BAJFINANCE', MARUTI: 'MARUTI', 'M&M': 'M&M', MAHINDRA: 'M&M',
    KOTAK: 'KOTAKBANK', HDFC: 'HDFCBANK', ICICI: 'ICICIBANK', AXIS: 'AXISBANK', INFOSYS: 'INFY', WIPRO: 'WIPRO', ITC: 'ITC', ONGC: 'ONGC', TATAMOTORS: 'TMPV',
    ADANI: 'ADANIENT', PAYTM: 'PAYTM', ZOMATO: 'ETERNAL', ETERNAL: 'ETERNAL', NYKAA: 'NYKAA', LIC: 'LICI', IRCTC: 'IRCTC', HAL: 'HAL', BEL: 'BEL', DMART: 'DMART', JIO: 'JIOFIN' };
  const POPULAR = ['RELIANCE', 'HDFCBANK', 'TCS', 'INFY', 'ICICIBANK', 'SBIN', 'BHARTIARTL', 'ITC'];
  const clean = (n) => (n || '').replace(/\s+(Limited|Ltd\.?)$/i, '').replace(/\s+/g, ' ').trim();
  let LIVE_IDX = [];
  document.addEventListener('mp:live', (e) => { LIVE_IDX = ((e.detail || {}).indices || []).filter((x) => x && x.name && x.last > 0); });
  function addSearch() {
    const tools = document.querySelector('.bar .tools'); if (!tools || document.getElementById('sym-q')) return;
    const f = el('form', 'sym-find'); f.setAttribute('role', 'search');
    const i = el('input'); i.id = 'sym-q'; i.type = 'search'; i.placeholder = 'Search stocks, indices, pages'; i.autocomplete = 'off'; i.spellcheck = false;
    i.setAttribute('aria-label', 'Search stocks, indices and pages'); i.setAttribute('role', 'combobox'); i.setAttribute('aria-expanded', 'false'); i.setAttribute('aria-controls', 'sym-res'); i.setAttribute('aria-autocomplete', 'list');
    const kbd = el('kbd', 'sf-kbd', '/');
    const x = el('button', 'sf-x', '×'); x.type = 'button'; x.setAttribute('aria-label', 'Close search');
    const panel = el('div', 'sf-panel'); panel.id = 'sym-res'; panel.setAttribute('role', 'listbox'); panel.hidden = true;
    f.append(i, kbd, x, panel); tools.prepend(f);
    let rows = [], sel = 0, words = null;
    const recentGet = () => { try { return JSON.parse(localStorage.getItem('mp-recent') || '[]'); } catch (e) { return []; } };
    const recentAdd = (s) => { try { localStorage.setItem('mp-recent', JSON.stringify([s, ...recentGet().filter((r) => r !== s)].slice(0, 6))); } catch (e) { /* private mode */ } };
    const pages = () => [...document.querySelectorAll('.nav a[href^="#"]')].map((a) => ({ label: a.textContent.trim(), href: a.getAttribute('href') }));
    function prep() {   // lower-cased name, its words and initials, once
      if (words || !IDX) return;
      words = new Map();
      for (const [s, v] of IDX) { const n = clean(v.n).toLowerCase(); const w = n.split(/[\s\-.&()]+/).filter(Boolean); words.set(s, { n, w, ini: w.map((t) => t[0]).join('') }); }
    }
    function scoreStock(s, q, Q, toks) {
      const m = words.get(s); if (!m) return 0;
      if (s === Q) return 1000;
      if (ALIAS[Q.replace(/\s/g, '')] === s) return 950;
      if (s.startsWith(Q)) return 800 - s.length;
      if (m.n.startsWith(q)) return 700 - m.n.length / 100;
      if (toks.length > 1 && toks.every((t) => m.w.some((w) => w.startsWith(t)))) return 600;
      if (m.w.some((w) => w.startsWith(q))) return 560;
      if (q.length >= 2 && m.ini.startsWith(q.replace(/\s/g, ''))) return 500;
      if (q.length >= 3 && s.includes(Q)) return 400;
      if (q.length >= 3 && m.n.includes(q)) return 300;
      return 0;
    }
    const hl = (text, q) => {   // highlight the matched part
      const span = el('span'); if (!q) { span.textContent = text; return span; }
      const k = text.toLowerCase().indexOf(q.toLowerCase());
      if (k < 0) { span.textContent = text; return span; }
      span.append(text.slice(0, k), el('mark', '', text.slice(k, k + q.length)), text.slice(k + q.length)); return span;
    };
    function render() {
      const q = i.value.trim().toLowerCase(), Q = q.toUpperCase(), toks = q.split(/\s+/).filter(Boolean);
      const groups = [];
      if (!q) {
        const rec = recentGet().filter((s) => IDX && IDX.has(s));
        if (rec.length) groups.push(['Recent', rec.map((s) => ({ kind: 'stock', s }))]);
        groups.push(['Popular', POPULAR.filter((s) => IDX && IDX.has(s) && !rec.includes(s)).map((s) => ({ kind: 'stock', s }))]);
      } else {
        prep();
        const st = []; if (words) for (const s of words.keys()) { const sc = scoreStock(s, q, Q, toks); if (sc) st.push([sc, s]); }
        st.sort((a, b) => b[0] - a[0] || a[1].localeCompare(b[1]));
        // indices and pages: a word that starts with the query is a strong match, text inside a word a weak one
        const textScore = (label, strong) => { const l = label.toLowerCase(); return l === q ? strong + 100 : toks.every((t) => l.split(/[\s&\/()-]+/).some((w) => w.startsWith(t))) ? strong : l.includes(q) ? 350 : 0; };
        const ix = LIVE_IDX.map((x) => [textScore(x.name, 620), x]).filter(([sc]) => sc).sort((a, b) => b[0] - a[0]).slice(0, 4);
        const pg = pages().map((p) => [textScore(p.label, 650), p]).filter(([sc]) => sc).sort((a, b) => b[0] - a[0]).slice(0, 3);
        const G = [];
        if (st.length) G.push([st[0][0], `Stocks${st.length > 8 ? ` · top 8 of ${st.length}` : ''}`, st.slice(0, 8).map(([, s]) => ({ kind: 'stock', s }))]);
        if (ix.length) G.push([ix[0][0], 'Indices', ix.map(([, x]) => ({ kind: 'index', x }))]);
        if (pg.length) G.push([pg[0][0], 'Pages', pg.map(([, p]) => ({ kind: 'page', p }))]);
        G.sort((a, b) => b[0] - a[0]).forEach(([, t, items]) => groups.push([t, items]));
      }
      rows = []; panel.replaceChildren();
      groups.forEach(([title, items]) => {
        if (!items.length) return;
        panel.append(el('div', 'sf-h', title));
        items.forEach((it) => {
          const r = el('div', 'sf-row'); r.setAttribute('role', 'option'); r.id = 'sf-' + rows.length; const k = rows.length;
          if (it.kind === 'stock') {
            const v = IDX.get(it.s) || {};
            const main = el('div', 'sf-main'); main.append(el('b', 'sf-sym'), el('span', 'sf-nm'));
            main.firstChild.append(hl(it.s, Q)); main.lastChild.append(hl(clean(v.n), q));
            const acts = el('div', 'sf-acts');
            [['fin', 'Financials'], ['hold', 'Holdings'], ['mf', 'Mutual funds']].forEach(([tab, lbl]) => { const b = el('button', 'sf-act', lbl); b.type = 'button'; b.tabIndex = -1; b.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); pick(it, tab); }); acts.append(b); });
            r.append(main, acts); r.title = `Open the price chart of ${clean(v.n)}`;
          } else if (it.kind === 'index') {
            const main = el('div', 'sf-main'); main.append(el('b', 'sf-sym'), el('span', 'sf-nm', 'Index · live page'));
            main.firstChild.append(hl(it.x.name, q));
            const val = el('div', 'sf-val'); const c = it.x.chg_pct;
            val.append(el('span', '', F.inr(it.x.last)), el('span', c >= 0 ? 'up' : 'down', c == null ? '' : `${c >= 0 ? '+' : '−'}${Math.abs(c).toFixed(2)}%`));
            r.append(main, val);
          } else {
            const main = el('div', 'sf-main'); main.append(el('b', 'sf-sym'), el('span', 'sf-nm', 'Page'));
            main.firstChild.append(hl(it.p.label, q)); r.append(main, el('span', 'sf-go', '→'));
          }
          r.addEventListener('mousedown', (e) => { e.preventDefault(); pick(it); });
          r.addEventListener('mousemove', () => { if (sel !== k) { sel = k; markSel(); } });
          rows.push({ r, it }); panel.append(r);
        });
      });
      if (!rows.length) panel.append(el('div', 'sf-empty', IDX ? `No stock, index or page matches “${i.value.trim()}”.` : 'Loading the stock list…'));
      panel.append(el('div', 'sf-foot', '↑↓ to move · Enter to open · Esc to close'));
      sel = 0; markSel(); show(true);
    }
    function markSel() { rows.forEach(({ r }, k) => r.classList.toggle('on', k === sel)); i.setAttribute('aria-activedescendant', rows[sel] ? rows[sel].r.id : ''); if (rows[sel]) rows[sel].r.scrollIntoView({ block: 'nearest' }); }
    function show(on) { panel.hidden = !on; f.classList.toggle('open', on); i.setAttribute('aria-expanded', on ? 'true' : 'false'); document.body.classList.toggle('sf-lock', on && innerWidth <= 640); }
    function close() { show(false); i.value = ''; i.blur(); }
    function pick(it, tab) {
      if (!it) return;
      if (it.kind === 'stock') { recentAdd(it.s); close(); open(it.s, tab); }
      else if (it.kind === 'index') { close(); location.hash = '#live'; }
      else { close(); location.hash = it.p.href; }
    }
    i.addEventListener('focus', () => { loadIndex().then(() => { if (document.activeElement === i) render(); }); render(); });
    i.addEventListener('input', render);
    i.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== i) show(false); }, 120));
    i.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (rows.length) { sel = (sel + (e.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length; markSel(); } }
      else if (e.key === 'Escape') { e.preventDefault(); close(); }
    });
    f.addEventListener('submit', (e) => { e.preventDefault(); if (rows[sel]) pick(rows[sel].it); });
    x.addEventListener('mousedown', (e) => { e.preventDefault(); close(); });
    document.addEventListener('keydown', (e) => {
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test((e.target || {}).tagName) || (e.target || {}).isContentEditable;
      const ctrlK = (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && !document.documentElement.classList.contains('v-terminal');   // the terminal design has its own Ctrl+K palette
      if ((e.key === '/' && !typing) || ctrlK) { e.preventDefault(); i.focus(); }
    });
  }

  // ------------------------------------------------------------ dialog
  const RANGES = [['1M', 31], ['3M', 92], ['6M', 183], ['1Y', 366], ['3Y', 1096], ['5Y', 1830]];
  const st = { sym: null, range: localGet('mp-ch-range', '1Y'), kind: localGet('mp-ch-kind', 'candle'), bars: null, tab: 'px', hold: null, mf: null, fin: null, finTab: 'quarters', mfIdx: null, mfQ: '', mfAmc: '' };
  function localGet(k, d) { try { return localStorage.getItem(k) || d; } catch (e) { return d; } }
  function localSet(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } }
  let dlg;
  function build() {
    dlg = el('dialog', 'sym-dlg'); dlg.setAttribute('aria-labelledby', 'sym-title');
    dlg.innerHTML = `
      <div class="sd-head">
        <div class="sd-who"><h2 id="sym-title"></h2><span class="sd-sub note"></span></div>
        <div class="sd-px"><span class="sd-last num"></span><span class="sd-chg num"></span></div>
        <button class="sd-x" type="button" aria-label="Close chart">×</button>
      </div>
      <div class="sd-tabs" role="tablist" aria-label="Stock views">
        <button type="button" role="tab" data-tab="px" id="sd-t-px" aria-controls="sd-p-px">Price chart</button>
        <button type="button" role="tab" data-tab="fin" id="sd-t-fin" aria-controls="sd-p-fin">Financials</button>
        <button type="button" role="tab" data-tab="hold" id="sd-t-hold" aria-controls="sd-p-hold">Holding pattern</button>
        <button type="button" role="tab" data-tab="mf" id="sd-t-mf" aria-controls="sd-p-mf">Mutual funds</button>
      </div>
      <div class="sd-pane" data-pane="px" id="sd-p-px" role="tabpanel" aria-labelledby="sd-t-px">
      <div class="sd-ctl">
        <div class="seg sd-range" role="group" aria-label="Period">${RANGES.map(([k]) => `<button type="button" data-v="${k}">${k}</button>`).join('')}</div>
        <div class="seg sd-kind" role="group" aria-label="Chart type"><button type="button" data-v="candle">Candles</button><button type="button" data-v="line">Line</button></div>
        <span class="sd-ret note num"></span>
      </div>
      <div class="sd-read num" aria-live="off"></div>
      <div class="sd-plot"></div>
      <p class="note sd-foot"></p>
      </div>
      <div class="sd-pane" data-pane="fin" id="sd-p-fin" role="tabpanel" aria-labelledby="sd-t-fin" hidden></div>
      <div class="sd-pane" data-pane="hold" id="sd-p-hold" role="tabpanel" aria-labelledby="sd-t-hold" hidden></div>
      <div class="sd-pane" data-pane="mf" id="sd-p-mf" role="tabpanel" aria-labelledby="sd-t-mf" hidden></div>`;
    document.body.append(dlg);
    dlg.querySelector('.sd-x').addEventListener('click', () => dlg.close());
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
    dlg.addEventListener('close', () => { st.sym = null; if (location.hash.includes('chart=')) history.replaceState(null, '', location.hash.replace(/[?&]chart=[^&]*/, '')); });
    dlg.querySelectorAll('.sd-range button').forEach((b) => b.addEventListener('click', () => { st.range = b.dataset.v; localSet('mp-ch-range', st.range); paint(); }));
    dlg.querySelectorAll('.sd-kind button').forEach((b) => b.addEventListener('click', () => { st.kind = b.dataset.v; localSet('mp-ch-kind', st.kind); paint(); }));
    dlg.querySelectorAll('.sd-tabs button').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));
    dlg.querySelector('.sd-tabs').addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      const tabs = ['px', 'fin', 'hold', 'mf']; const i = (tabs.indexOf(st.tab) + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length;
      setTab(tabs[i]); dlg.querySelector(`.sd-tabs [data-tab="${tabs[i]}"]`).focus();
    });
    addEventListener('resize', () => { if (!dlg.open) return; if (st.tab === 'px') paint(); else if (st.tab === 'hold') paintHold(); else if (st.tab === 'fin') paintFin(); });
  }
  function setTab(t) {
    st.tab = t;
    dlg.querySelectorAll('.sd-tabs button').forEach((b) => { const on = b.dataset.tab === t; b.setAttribute('aria-selected', on ? 'true' : 'false'); b.tabIndex = on ? 0 : -1; });
    dlg.querySelectorAll('.sd-pane').forEach((p) => { p.hidden = p.dataset.pane !== t; });
    if (st.sym) { const h = location.hash.replace(/[?&]tab=[^&]*/, ''); if (h.includes('chart=')) history.replaceState(null, '', h + (t === 'px' ? '' : '&tab=' + t)); }
    if (t === 'px') paint(); else if (t === 'fin') showFin(); else if (t === 'hold') showHold(); else showMf();
  }
  async function open(sym, tab) {
    if (!dlg) build();
    await loadIndex();
    st.sym = sym; st.bars = null; st.hold = null; st.mf = null; st.fin = null; st.mfQ = ''; st.mfAmc = '';
    dlg.querySelector('[data-pane="fin"]').replaceChildren(); dlg.querySelector('[data-pane="hold"]').replaceChildren(); dlg.querySelector('[data-pane="mf"]').replaceChildren();
    const info = IDX.get(sym) || { n: sym };
    dlg.querySelector('#sym-title').textContent = info.n;
    dlg.querySelector('.sd-sub').replaceChildren(el('span', 'sd-sym', sym), document.createTextNode(' · NSE · daily'));
    dlg.querySelector('.sd-last').textContent = ''; dlg.querySelector('.sd-chg').textContent = ''; dlg.querySelector('.sd-ret').textContent = ''; dlg.querySelector('.sd-read').textContent = '';
    dlg.querySelector('.sd-plot').replaceChildren(el('p', 'note sd-wait', 'Loading prices…'));
    const nse = `https://www.nseindia.com/get-quotes/equity?symbol=${encodeURIComponent(sym)}`;
    const foot = dlg.querySelector('.sd-foot'); foot.replaceChildren(document.createTextNode('Daily prices from Yahoo Finance, adjusted for splits and bonuses (not dividends), refreshed every trading evening. '));
    const a = el('a', null, 'Open on NSE ↗'); a.href = nse; a.target = '_blank'; a.rel = 'noopener'; foot.append(a);
    if (!dlg.open) dlg.showModal();
    setTab(tab && ['fin', 'hold', 'mf'].includes(tab) ? tab : 'px');
    try { st.bars = await loadSym(sym); } catch (e) { if (st.sym === sym) dlg.querySelector('.sd-plot').replaceChildren(el('p', 'err', 'No price history for this stock yet. New listings and renamed symbols appear after the next nightly update.')); return; }
    if (st.sym !== sym) return;
    const B = st.bars; const L = B[B.length - 1], P = B[B.length - 2];
    dlg.querySelector('.sd-last').textContent = '₹' + F.inr(L.c);
    if (P) { const ch = L.c / P.c - 1; const c = dlg.querySelector('.sd-chg'); c.textContent = (ch >= 0 ? '+' : '') + (ch * 100).toFixed(2) + '%'; c.className = 'sd-chg num ' + (ch >= 0 ? 'up' : 'down'); }
    dlg.querySelector('.sd-sub').append(document.createTextNode(` · close ${d3.utcFormat('%-d %b %Y')(L.t)}`));
    paint();
  }

  function sma(B, n) { const out = new Array(B.length).fill(null); let s = 0; for (let i = 0; i < B.length; i++) { s += B[i].c; if (i >= n) s -= B[i - n].c; if (i >= n - 1) out[i] = s / n; } return out; }
  function weekly(B, m50, m200) {
    const out = []; let cur = null;
    B.forEach((b, i) => {
      const wk = d3.utcMonday.floor(b.t).getTime();
      if (!cur || cur.k !== wk) { cur = { k: wk, t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v, m50: m50[i], m200: m200[i] }; out.push(cur); }
      else { cur.h = Math.max(cur.h, b.h); cur.l = Math.min(cur.l, b.l); cur.c = b.c; cur.v += b.v; cur.m50 = m50[i]; cur.m200 = m200[i]; cur.te = b.t; }
    });
    return out;
  }

  function paint() {
    if (!st.bars || !dlg.open || st.tab !== 'px') return;
    dlg.querySelectorAll('.sd-range button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.v === st.range ? 'true' : 'false'));
    dlg.querySelectorAll('.sd-kind button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.v === st.kind ? 'true' : 'false'));
    const all = st.bars; const m50 = sma(all, 50), m200 = sma(all, 200);
    const days = RANGES.find((r) => r[0] === st.range)[1];
    const from = new Date(all[all.length - 1].t.getTime() - days * 864e5);
    let i0 = all.findIndex((b) => b.t >= from); if (i0 < 0) i0 = 0;
    const isW = days > 400;
    let bars = all.slice(i0).map((b, k) => ({ ...b, m50: m50[i0 + k], m200: m200[i0 + k] }));
    if (isW) bars = weekly(all.slice(i0), m50.slice(i0), m200.slice(i0));
    const first = all[i0], last = all[all.length - 1];
    const ret = last.c / (i0 > 0 ? all[i0 - 1].c : first.o) - 1;
    const hi = d3.max(bars, (b) => b.h), lo = d3.min(bars, (b) => b.l);
    const rt = dlg.querySelector('.sd-ret'); rt.replaceChildren(el('span', ret >= 0 ? 'up' : 'down', `${st.range} ${(ret >= 0 ? '+' : '') + (ret * 100).toFixed(1)}%`), document.createTextNode(`  ·  high ₹${F.inr(hi)}  ·  low ₹${F.inr(lo)}${isW ? '  ·  weekly bars' : ''}`));

    const box = dlg.querySelector('.sd-plot'); box.replaceChildren();
    const W = Math.min(box.getBoundingClientRect().width || 800, innerWidth - 24); const H = Math.max(260, Math.min(460, Math.round(W * 0.52)));
    const mL = 8, mR = 64, mT = 8, gap = 18, volH = Math.round(H * 0.2), pH = H - volH - gap - 22 - mT;
    const svg = d3.select(box).append('svg').attr('viewBox', `0 0 ${W} ${H}`).attr('width', '100%').attr('height', H).attr('preserveAspectRatio', 'none').attr('role', 'img')
      .attr('aria-label', `${st.sym} price, ${st.range}: from ₹${F.inr(first.o)} to ₹${F.inr(last.c)}`);
    const x = d3.scaleBand().domain(d3.range(bars.length)).range([mL, W - mR]).paddingInner(bars.length > 160 ? 0.15 : 0.3);
    const xc = (i) => x(i) + x.bandwidth() / 2;
    const yMin = d3.min(bars, (b) => Math.min(b.l, b.m50 ?? Infinity, b.m200 ?? Infinity)), yMax = d3.max(bars, (b) => Math.max(b.h, b.m50 ?? -Infinity, b.m200 ?? -Infinity));
    const y = d3.scaleLinear().domain([yMin, yMax]).nice(6).range([mT + pH, mT]);
    const yv = d3.scaleLinear().domain([0, d3.max(bars, (b) => b.v) || 1]).range([H - 22, H - 22 - volH]);
    // grid + right axis
    const ticks = y.ticks(6);
    svg.append('g').selectAll('line').data(ticks).join('line').attr('x1', mL).attr('x2', W - mR).attr('y1', y).attr('y2', y).attr('stroke', 'var(--grid)');
    svg.append('g').selectAll('text').data(ticks).join('text').attr('x', W - mR + 8).attr('y', (d) => y(d) + 4).attr('class', 'sd-ax').text((d) => F.inr(d));
    // time axis labels
    const span = bars[bars.length - 1].t - bars[0].t; const fmt = span > 500 * 864e5 ? d3.utcFormat('%Y') : span > 120 * 864e5 ? d3.utcFormat('%b %y') : d3.utcFormat('%-d %b');
    const nT = Math.max(2, Math.floor((W - mR) / 90)); const step = Math.max(1, Math.ceil(bars.length / nT));
    const tix = []; let prev = '';
    bars.forEach((b, i) => { const s = fmt(b.t); if (i % step === 0 && s !== prev) { tix.push([i, s]); prev = s; } });
    svg.append('g').selectAll('text').data(tix).join('text').attr('x', (d) => Math.max(mL + 24, Math.min(W - mR - 24, xc(d[0])))).attr('y', H - 6).attr('text-anchor', 'middle').attr('class', 'sd-ax').text((d) => d[1]);
    // volume
    svg.append('g').selectAll('rect').data(bars).join('rect').attr('x', (b, i) => x(i)).attr('width', x.bandwidth()).attr('y', (b) => yv(b.v)).attr('height', (b) => H - 22 - yv(b.v))
      .attr('fill', (b) => (b.c >= b.o ? 'var(--up)' : 'var(--down)')).attr('opacity', 0.35);
    svg.append('text').attr('x', mL).attr('y', H - 22 - volH - 4).attr('class', 'sd-ax').text('Volume');
    // price
    if (st.kind === 'candle') {
      const g = svg.append('g');
      g.selectAll('line').data(bars).join('line').attr('x1', (b, i) => xc(i)).attr('x2', (b, i) => xc(i)).attr('y1', (b) => y(b.h)).attr('y2', (b) => y(b.l))
        .attr('stroke', (b) => (b.c >= b.o ? 'var(--up)' : 'var(--down)')).attr('stroke-width', 1);
      g.selectAll('rect').data(bars).join('rect').attr('x', (b, i) => x(i)).attr('width', Math.max(1, x.bandwidth()))
        .attr('y', (b) => y(Math.max(b.o, b.c))).attr('height', (b) => Math.max(1, Math.abs(y(b.o) - y(b.c))))
        .attr('fill', (b) => (b.c >= b.o ? 'var(--up)' : 'var(--down)'));
    } else {
      const area = d3.area().x((b, i) => xc(i)).y0(mT + pH).y1((b) => y(b.c));
      svg.append('path').datum(bars).attr('d', area).attr('fill', ret >= 0 ? 'var(--up)' : 'var(--down)').attr('opacity', 0.08);
      svg.append('path').datum(bars).attr('d', d3.line().x((b, i) => xc(i)).y((b) => y(b.c))).attr('fill', 'none').attr('stroke', 'var(--s1)').attr('stroke-width', 1.8);
    }
    const ma = (k, color, dash) => svg.append('path').datum(bars).attr('d', d3.line().defined((b) => b[k] != null).x((b, i) => xc(i)).y((b) => y(b[k])))
      .attr('fill', 'none').attr('stroke', color).attr('stroke-width', 1.4).attr('stroke-dasharray', dash || null);
    ma('m50', 'var(--s2)'); ma('m200', 'var(--s4)', '5 3');
    // last price marker
    svg.append('line').attr('x1', mL).attr('x2', W - mR).attr('y1', y(last.c)).attr('y2', y(last.c)).attr('stroke', 'var(--faint)').attr('stroke-dasharray', '2 3');
    const lp = svg.append('g').attr('transform', `translate(${W - mR + 2},${y(last.c)})`);
    lp.append('rect').attr('x', 0).attr('y', -9).attr('width', mR - 4).attr('height', 18).attr('rx', 3).attr('fill', 'var(--ink)');
    lp.append('text').attr('x', 6).attr('y', 4).attr('class', 'sd-ax').style('fill', 'var(--surface)').text(F.inr(last.c));
    // crosshair + readout
    const read = dlg.querySelector('.sd-read');
    const legend = `<span class="k k50">50-day avg</span><span class="k k200">200-day avg</span>`;
    const show = (b) => {
      const ch = b.c / b.o - 1; const d = d3.utcFormat('%-d %b %Y')(b.t) + (b.te ? ' – ' + d3.utcFormat('%-d %b')(b.te) : '');
      read.innerHTML = `<b>${d}</b> O ${F.inr(b.o)} H ${F.inr(b.h)} L ${F.inr(b.l)} C <span class="${b.c >= b.o ? 'up' : 'down'}">${F.inr(b.c)} (${(ch >= 0 ? '+' : '') + (ch * 100).toFixed(2)}%)</span> · Vol ${F.int(b.v)}`
        + (b.m50 != null ? ` · <span class="k50">50d ${F.inr(b.m50)}</span>` : '') + (b.m200 != null ? ` · <span class="k200">200d ${F.inr(b.m200)}</span>` : '');
    };
    read.innerHTML = legend;
    const vx = svg.append('line').attr('y1', mT).attr('y2', H - 22).attr('stroke', 'var(--muted)').attr('stroke-dasharray', '3 3').attr('opacity', 0);
    const hy = svg.append('line').attr('x1', mL).attr('x2', W - mR).attr('stroke', 'var(--muted)').attr('stroke-dasharray', '3 3').attr('opacity', 0);
    svg.append('rect').attr('x', mL).attr('y', mT).attr('width', W - mR - mL).attr('height', H - 22 - mT).attr('fill', 'transparent').style('touch-action', 'pan-y')
      .on('pointermove', (ev) => {
        const [px, py] = d3.pointer(ev); const i = Math.max(0, Math.min(bars.length - 1, Math.round((px - mL - x.bandwidth() / 2) / x.step())));
        vx.attr('x1', xc(i)).attr('x2', xc(i)).attr('opacity', 1);
        if (py <= mT + pH) hy.attr('y1', py).attr('y2', py).attr('opacity', 1); else hy.attr('opacity', 0);
        show(bars[i]);
      })
      .on('pointerleave', () => { vx.attr('opacity', 0); hy.attr('opacity', 0); read.innerHTML = legend; });
  }

  // ------------------------------------------------------------ holding pattern tab
  const CATS = [['Promoters', 'var(--s1)'], ['FIIs', 'var(--s2)'], ['DIIs', 'var(--s3)'], ['Government', 'var(--s6)'], ['Public', 'var(--s4)'], ['Others', 'var(--faint)']];
  const LISTS = [['promoters', 'Promoters'], ['fii', 'FIIs'], ['dii', 'DIIs'], ['public', 'Public']];
  const pp = (v) => (v == null ? '—' : (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(2) + ' pp');
  const lastIdx = (a) => { for (let i = a.length - 1; i >= 0; i--) if (a[i] != null) return i; return -1; };
  const cr = (v) => (v == null ? '—' : v >= 1e7 * 1000 ? '₹' + (v / 1e7).toLocaleString('en-IN', { maximumFractionDigits: 0 }) + ' Cr' : '₹' + (v / 1e7).toLocaleString('en-IN', { maximumFractionDigits: 1 }) + ' Cr');
  const sh = (v) => { if (v == null) return '—'; const a = Math.abs(v); return a >= 1e7 ? (v / 1e7).toFixed(2) + ' Cr' : a >= 1e5 ? (v / 1e5).toFixed(2) + ' L' : Math.round(v).toLocaleString('en-IN'); };

  // ------------------------------------------------------------ Financials tab (hold branch f/<SYM>.json, scripts/hold_data.py)
  const FIN_TABS = [['quarters', 'Quarterly results'], ['pl', 'Profit & loss'], ['bs', 'Balance sheet'], ['cf', 'Cash flow'], ['ratios', 'Ratios']];
  const TOP_ORDER = [['Market Cap', '₹', ' Cr'], ['Current Price', '₹', ''], ['High / Low', '₹', ''], ['Stock P/E', '', ''], ['Book Value', '₹', ''],
    ['Dividend Yield', '', '%'], ['ROCE', '', '%'], ['ROE', '', '%'], ['Face Value', '₹', '']];
  const fnum = (v, pct) => {
    if (v == null) return '';
    if (pct) return `${v}%`;
    return Math.abs(v) >= 100 || Number.isInteger(v) ? Math.round(v).toLocaleString('en-IN') : v.toLocaleString('en-IN', { maximumFractionDigits: 2 });
  };
  async function showFin() {
    const pane = dlg.querySelector('[data-pane="fin"]'); const sym = st.sym;
    if (st.fin && st.fin.s === sym) { paintFin(); return; }
    pane.replaceChildren(el('p', 'note sd-wait', 'Loading financials…'));
    const f = await loadFin(sym);
    if (st.sym !== sym) return;
    if (!f || !f.t || !f.t.pl) {
      pane.replaceChildren(el('p', 'err', 'No financials for this stock yet. They are filled in company by company (largest first) over about a week, then refreshed every two weeks, or every few days while quarterly results are being filed.'));
      return;
    }
    st.fin = f; paintFin();
  }
  function paintFin() {
    const f = st.fin; if (!f || st.tab !== 'fin') return;
    const pane = dlg.querySelector('[data-pane="fin"]'); pane.replaceChildren();
    // key numbers
    const top = el('div', 'fn-top');
    TOP_ORDER.forEach(([k, pre, suf]) => {
      const v = (f.top || {})[k]; if (v == null) return;
      const txt = Array.isArray(v) ? v.map((x) => pre + fnum(x)).join(' / ') : pre + fnum(v) + suf;
      const d = el('div', 'fn-k'); d.append(el('span', '', k), el('b', 'num', txt)); top.append(d);
    });
    if (top.childNodes.length) pane.append(top);
    if (f.about) pane.append(el('p', 'fn-about', f.about));
    if ((f.pros || []).length || (f.cons || []).length) {
      const pc = el('div', 'fn-pc');
      [['pros', 'Pros', 'up'], ['cons', 'Cons', 'down']].forEach(([k, t, c]) => {
        const box = el('div'); box.append(el('h4', c, t));
        const ul = el('ul'); (f[k] || []).forEach((x) => ul.append(el('li', '', x)));
        if (!(f[k] || []).length) ul.append(el('li', 'note', 'None flagged'));
        box.append(ul); pc.append(box);
      });
      pane.append(pc);
    }
    // statement picker
    const avail = FIN_TABS.filter(([k]) => f.t[k]);
    if (!avail.some(([k]) => k === st.finTab)) st.finTab = avail[0][0];
    const seg = el('div', 'seg fn-seg'); seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', 'Statement');
    avail.forEach(([k, t]) => { const b = el('button', '', t); b.type = 'button'; b.setAttribute('aria-pressed', k === st.finTab ? 'true' : 'false'); b.addEventListener('click', () => { st.finTab = k; paintFin(); }); seg.append(b); });
    const basis = el('span', 'note fn-basis', `${f.basis === 'consolidated' ? 'Consolidated' : 'Standalone'} figures in ₹ crore`);
    const bar = el('div', 'fn-bar'); bar.append(seg, basis); pane.append(bar);
    const T = f.t[st.finTab];
    if (st.finTab === 'quarters' || st.finTab === 'pl') finChart(pane, T);
    // table
    const wrap = el('div', 'fn-wrap'); const tb = el('table', 'fn-tbl');
    const thead = el('thead'); const hr = el('tr'); hr.append(el('th', '', ''));
    T.h.forEach((h, i) => hr.append(el('th', i === T.h.length - 1 ? 'last' : '', h))); thead.append(hr);
    const tbody = el('tbody');
    T.r.forEach(([name, vals, pct]) => {
      const tr = el('tr'); if (/^(Net Profit|Operating Profit|Total (Assets|Liabilities)|Net Cash Flow|ROCE %|Sales)$/i.test(name)) tr.className = 'key';
      tr.append(el('th', '', name));
      T.h.forEach((h, i) => { const v = vals[i]; tr.append(el('td', (i === T.h.length - 1 ? 'last ' : '') + (v != null && v < 0 ? 'neg' : ''), fnum(v, pct))); });
      tbody.append(tr);
    });
    tb.append(thead, tbody); wrap.append(tb); pane.append(wrap);
    requestAnimationFrame(() => { wrap.scrollLeft = wrap.scrollWidth; });   // newest columns first in view
    // growth
    if ((f.growth || []).length) {
      const g = el('div', 'fn-growth');
      f.growth.forEach(([t, rows]) => {
        const c = el('div', 'fn-g'); c.append(el('h4', '', t));
        rows.forEach(([p, v]) => { const r = el('div', 'fn-gr'); const n = parseFloat(v); r.append(el('span', '', p), el('b', 'num ' + (n < 0 ? 'down' : ''), v)); c.append(r); });
        g.append(c);
      });
      pane.append(g);
    }
    const foot = el('p', 'note');
    const a = el('a', null, 'Screener.in ↗'); a.href = `https://www.screener.in/company/${encodeURIComponent(f.s)}/${f.basis === 'consolidated' ? 'consolidated/' : ''}`; a.target = '_blank'; a.rel = 'noopener';
    foot.append(`From the company's filings as compiled by `, a, `, collected ${F.day ? F.day(f.u) : f.u}. TTM = trailing twelve months; (S) = standalone figures for that year. Not investment advice.`);
    pane.append(foot);
  }
  function finChart(pane, T) {
    const get = (re) => (T.r.find((r) => re.test(r[0])) || [null, []])[1];
    const sales = get(/^(Sales|Revenue)$/i), np = get(/^Net Profit$/i);
    if (!sales.some((v) => v != null)) return;
    const box = el('div', 'fn-chart'); pane.append(box);
    const w = Math.max(280, pane.clientWidth || 600), H = 170, m = { l: 56, r: 8, t: 10, b: 22 };
    const n = T.h.length, vals = sales.concat(np).filter((v) => v != null);
    const y = d3.scaleLinear().domain([Math.min(0, d3.min(vals)), d3.max(vals) || 1]).nice().range([H - m.b, m.t]);
    const x = d3.scaleBand().domain(d3.range(n)).range([m.l, w - m.r]).padding(0.25);
    const svg = d3.select(box).append('svg').attr('width', w).attr('height', H).attr('role', 'img').attr('aria-label', 'Sales and net profit');
    y.ticks(4).forEach((t) => { svg.append('line').attr('x1', m.l).attr('x2', w - m.r).attr('y1', y(t)).attr('y2', y(t)).style('stroke', t === 0 ? 'var(--faint)' : 'var(--grid)');
      svg.append('text').attr('x', m.l - 6).attr('y', y(t)).attr('dy', '0.32em').attr('text-anchor', 'end').attr('class', 'fn-ax').text(t.toLocaleString('en-IN')); });
    const bw = x.bandwidth() / 2;
    d3.range(n).forEach((i) => {
      [[sales[i], 0, 'var(--s1)', 'Sales'], [np[i], 1, 'var(--s2)', 'Net profit']].forEach(([v, k, c, lbl]) => {
        if (v == null) return;
        svg.append('rect').attr('x', x(i) + k * bw).attr('width', Math.max(1, bw - 1)).attr('y', Math.min(y(v), y(0))).attr('height', Math.abs(y(v) - y(0))).style('fill', c)
          .on('pointermove', (ev) => window.MP.tipShow(ev, T.h[i], [['Sales', '₹' + fnum(sales[i]) + ' cr'], ['Net profit', np[i] == null ? '—' : '₹' + fnum(np[i]) + ' cr']])).on('pointerleave', () => window.MP.tipHide());
      });
      if (n <= 14 || i % 2 === n % 2) svg.append('text').attr('x', x(i) + x.bandwidth() / 2).attr('y', H - 6).attr('text-anchor', 'middle').attr('class', 'fn-ax').text(T.h[i].replace(/^(\w{3}) 20(\d\d).*/, "$1 '$2").replace(/ \(S\)/, ''));
    });
    const lg = el('div', 'fn-lg'); [['var(--s1)', 'Sales'], ['var(--s2)', 'Net profit']].forEach(([c, t]) => { const s = el('span', 'note'); const i = el('i'); i.style.background = c; s.append(i, t); lg.append(s); });
    box.prepend(lg);
  }

  async function showHold() {
    const pane = dlg.querySelector('[data-pane="hold"]'); const sym = st.sym;
    if (st.hold && st.hold.s === sym) { paintHold(); return; }
    pane.replaceChildren(el('p', 'note sd-wait', 'Loading shareholding…'));
    const h = await loadHold(sym);
    if (st.sym !== sym) return;
    if (!h || !h.k || !h.k.length) {
      pane.replaceChildren(el('p', 'err', 'No shareholding data for this stock yet. It is filled in stock by stock (largest companies first) and refreshed every two weeks, or every few days while new quarters are being filed.'), mfLinkBtn());
      return;
    }
    st.hold = h; paintHold();
  }
  function mfLinkBtn() {
    const b = el('button', 'sd-mfbtn', 'Mutual fund holdings: every scheme, not just those above 1% →'); b.type = 'button';
    b.addEventListener('click', () => { setTab('mf'); dlg.querySelector('#sd-t-mf').focus(); });
    return b;
  }
  function paintHold() {
    const h = st.hold; if (!h || st.tab !== 'hold') return;
    const pane = dlg.querySelector('[data-pane="hold"]'); pane.replaceChildren();
    const cats = CATS.filter(([k]) => h.cat[k] && h.cat[k].some((v) => v != null));
    const n = h.k.length, L = n - 1;
    // latest quarter chips
    const sum = el('div', 'hp-sum');
    cats.forEach(([k, c]) => {
      const a = h.cat[k]; const v = a[L]; const d = v != null && a[L - 1] != null ? v - a[L - 1] : null;
      const chip = el('div', 'hp-chip'); const sw = el('i'); sw.style.background = c;
      const lab = el('span', 'hp-lab'); lab.append(sw, k);
      chip.append(lab, el('b', 'num', v == null ? '—' : v.toFixed(2) + '%'), el('span', 'num hp-d ' + (d > 0 ? 'up' : d < 0 ? 'down' : ''), d == null ? '' : pp(d) + ' QoQ'));
      sum.append(chip);
    });
    pane.append(el('p', 'hp-asof note', `As of ${h.q[L]} · % of total shares · change vs previous quarter`), sum);
    // stacked 100% bars, one per quarter
    const box = el('div', 'hp-plot'); pane.append(box);
    const W = Math.min(box.getBoundingClientRect().width || dlg.clientWidth - 40 || 800, innerWidth - 24), H = 220, mL = 34, mR = 6, mT = 8, mB = 24;
    const svg = d3.select(box).append('svg').attr('viewBox', `0 0 ${W} ${H}`).attr('width', '100%').attr('height', H).attr('role', 'img')
      .attr('aria-label', `Shareholding by category, ${h.q[0]} to ${h.q[L]}`);
    const x = d3.scaleBand().domain(d3.range(n)).range([mL, W - mR]).padding(0.25);
    const y = d3.scaleLinear().domain([0, 100]).range([H - mB, mT]);
    [0, 25, 50, 75, 100].forEach((t) => { svg.append('line').attr('x1', mL).attr('x2', W - mR).attr('y1', y(t)).attr('y2', y(t)).attr('stroke', 'var(--grid)'); svg.append('text').attr('class', 'sd-ax').attr('x', mL - 6).attr('y', y(t) + 4).attr('text-anchor', 'end').text(t + '%'); });
    const step = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(W / 64))));
    h.q.forEach((q, i) => { if (i % step === 0 || i === L) svg.append('text').attr('class', 'sd-ax').attr('x', x(i) + x.bandwidth() / 2).attr('y', H - 6).attr('text-anchor', 'middle').text(q.replace(/^(\w{3}) (\d{2})(\d{2})$/, '$1 $3')); });
    const tip = el('div', 'hp-tip'); tip.hidden = true; box.append(tip);
    for (let i = 0; i < n; i++) {
      let acc = 0; const g = svg.append('g');
      cats.forEach(([k, c]) => { const v = h.cat[k][i] || 0; g.append('rect').attr('x', x(i)).attr('width', x.bandwidth()).attr('y', y(acc + v)).attr('height', Math.max(0, y(acc) - y(acc + v))).attr('fill', c); acc += v; });
      g.append('rect').attr('x', x(i) - x.step() * x.padding() / 2).attr('width', x.step()).attr('y', mT).attr('height', H - mB - mT).attr('fill', 'transparent')
        .on('pointerenter pointermove', (ev) => {
          tip.hidden = false; tip.replaceChildren(el('b', null, h.q[i]), ...cats.map(([k]) => el('div', 'num', `${k} ${h.cat[k][i] == null ? '—' : h.cat[k][i].toFixed(2) + '%'}`)));
          const [px] = d3.pointer(ev, box); tip.style.left = Math.max(0, Math.min(px + 12, box.clientWidth - tip.offsetWidth - 4)) + 'px'; tip.style.top = '8px';
        })
        .on('pointerleave', () => { tip.hidden = true; });
    }
    // quarterly table (newest first)
    const show = d3.range(L, Math.max(-1, L - 8), -1);
    const tw = el('div', 'hp-tw'); const t = el('table', 'hp-tbl'); const th = el('tr'); th.append(el('th', null, ''), ...show.map((i) => el('th', 'num', h.q[i]))); t.append(el('thead')); t.tHead.append(th);
    const tb = el('tbody');
    cats.forEach(([k]) => { const tr = el('tr'); tr.append(el('th', null, k), ...show.map((i) => el('td', 'num', h.cat[k][i] == null ? '—' : h.cat[k][i].toFixed(2) + '%'))); tb.append(tr); });
    if (h.n) { const tr = el('tr', 'hp-n'); tr.append(el('th', null, 'No. of shareholders'), ...show.map((i) => el('td', 'num', h.n[i] == null ? '—' : h.n[i].toLocaleString('en-IN')))); tb.append(tr); }
    t.append(tb); tw.append(t); pane.append(tw);
    // named holders
    const hd = el('h3', 'hp-h', 'Named holders'); pane.append(hd, el('p', 'note hp-note', 'Exchange filings name an institution or person only when it holds more than 1% of the company, so smaller mutual fund positions don’t appear here. Some fund houses also report all their schemes as one line.'));
    LISTS.forEach(([key, label]) => {
      const rows = (h.holders || {})[key] || [];
      const det = el('details', 'hp-list'); if (key === 'dii' || (key === 'promoters' && rows.length && rows.length <= 8)) det.open = true;
      const tot = h.cat[label] ? h.cat[label][L] : null;
      det.append(el('summary', null, `${label}${tot != null ? ' · ' + tot.toFixed(2) + '%' : ''} · ${rows.length ? rows.length + ' named' : 'none named'}`));
      if (rows.length) {
        const t2 = el('table', 'hp-tbl hp-names'); const hr = el('tr'); hr.append(el('th', null, 'Holder'), el('th', 'num', h.q[L]), el('th', 'num', 'vs ' + h.q[L - 1] || 'prev')); t2.append(el('thead')); t2.tHead.append(hr);
        const b2 = el('tbody');
        rows.forEach(([nm, vals]) => {
          const v = vals[L], p = vals[L - 1]; const d = v != null && p != null ? v - p : null;
          const tr = el('tr'); tr.append(el('td', null, nm), el('td', 'num', v == null ? (p != null ? 'below 1% / exited' : '—') : v.toFixed(2) + '%'),
            el('td', 'num ' + (d > 0 ? 'up' : d < 0 ? 'down' : ''), d != null ? pp(d) : v != null && p == null ? 'new' : ''));
          b2.append(tr);
        });
        t2.append(b2); const w = el('div', 'hp-tw'); w.append(t2); det.append(w);
      }
      if (key === 'dii') det.append(mfLinkBtn());
      pane.append(det);
    });
    const f = el('p', 'note sd-foot'); f.textContent = `Source: shareholding pattern filed with the exchanges, via Screener.in. Updated ${F.day(h.u)}.`; pane.append(f);
  }

  // ------------------------------------------------------------ mutual funds tab
  async function showMf() {
    const pane = dlg.querySelector('[data-pane="mf"]'); const sym = st.sym;
    if (st.mf && st.mf.s === sym) { paintMf(); return; }
    pane.replaceChildren(el('p', 'note sd-wait', 'Loading mutual fund holdings…'));
    const [m, idx, h, bars] = await Promise.all([loadMf(sym), loadMfIdx(), st.hold && st.hold.s === sym ? st.hold : loadHold(sym), st.bars || loadSym(sym).catch(() => null)]);
    if (st.sym !== sym) return;
    if (!st.bars && bars) st.bars = bars;
    st.mfIdx = idx; if (h && !st.hold) st.hold = h;
    if (!idx) { pane.replaceChildren(el('p', 'err', 'Mutual fund holdings aren’t loaded yet. They are built each month from the fund houses’ portfolio disclosures, about 10 days after month end.')); return; }
    st.mf = m || { s: sym, rows: [], asof: idx.asof, prev: idx.prev };
    paintMf();
  }
  function paintMf() {
    const m = st.mf, idx = st.mfIdx; if (!m || st.tab !== 'mf') return;
    const pane = dlg.querySelector('[data-pane="mf"]'); pane.replaceChildren();
    const shares = st.hold && st.hold.s === m.s ? st.hold.shares : null;
    const px = st.bars && st.bars.length ? st.bars[st.bars.length - 1].c : null;
    const held = m.rows.filter((r) => r[2] > 0);
    const totQ = d3.sum(held, (r) => r[2]); const hasPrev = m.rows.some((r) => r[4] != null);
    const prevQ = hasPrev ? d3.sum(m.rows, (r) => r[4] || 0) : null;
    const amcs = new Set(held.map((r) => r[1]));
    const sum = el('div', 'hp-sum');
    const chip = (lab, val, sub, cls) => { const c = el('div', 'hp-chip'); c.append(el('span', 'hp-lab', lab), el('b', 'num', val), el('span', 'num hp-d ' + (cls || ''), sub || '')); sum.append(c); };
    chip('Schemes holding', String(held.length), `${amcs.size} fund house${amcs.size === 1 ? '' : 's'}`);
    chip('Shares held by MFs', sh(totQ), prevQ != null ? (totQ - prevQ >= 0 ? '+' : '−') + sh(Math.abs(totQ - prevQ)) + ' vs ' + F.month(String(m.prev || '').slice(0, 7)) : '', prevQ != null ? (totQ > prevQ ? 'up' : totQ < prevQ ? 'down' : '') : '');
    if (shares) chip('% of company', (totQ / shares * 100).toFixed(2) + '%', prevQ != null ? pp((totQ - prevQ) / shares * 100) : '', prevQ != null ? (totQ > prevQ ? 'up' : totQ < prevQ ? 'down' : '') : '');
    if (px) chip('Value at last close', cr(totQ * px), `at ₹${F.inr(px)}`);
    pane.append(el('p', 'hp-asof note', `Portfolios as of ${F.day(m.asof)} · every scheme that discloses this stock, however small the position`), sum);
    if (!m.rows.length) { pane.append(el('p', 'note', 'No mutual fund scheme in the covered fund houses reported holding this stock in its latest monthly portfolio.')); }
    else {
      const ctl = el('div', 'sd-ctl');
      const q = el('input', 'mf-q'); q.type = 'search'; q.placeholder = 'Filter schemes'; q.id = 'mf-q'; q.value = st.mfQ; q.setAttribute('aria-label', 'Filter schemes by name');
      const sel = el('select', 'mf-amc'); sel.id = 'mf-amc'; sel.setAttribute('aria-label', 'Fund house');
      sel.append(new Option('All fund houses', ''), ...[...d3.rollup(m.rows, (v) => d3.sum(v, (r) => r[2]), (r) => r[1])].sort((a, b) => b[1] - a[1]).map(([a]) => new Option(amcName(a), a)));
      sel.value = st.mfAmc;
      ctl.append(q, sel); pane.append(ctl);
      const tw = el('div', 'hp-tw mf-tw'); pane.append(tw);
      const draw = () => {
        const ql = st.mfQ.toLowerCase();
        const rows = m.rows.filter((r) => (!st.mfAmc || r[1] === st.mfAmc) && (!ql || r[0].toLowerCase().includes(ql)));
        const t = el('table', 'hp-tbl mf-tbl'); const hr = el('tr');
        hr.append(el('th', null, 'Scheme'), el('th', null, 'Fund house'), el('th', 'num', 'Shares'), el('th', 'num', '% of company'), el('th', 'num', '% of scheme'), el('th', 'num', 'Value'), el('th', 'num', hasPrev ? 'Change vs ' + F.month(String(m.prev || '').slice(0, 7)) : 'Change'));
        t.append(el('thead')); t.tHead.append(hr);
        const tb = el('tbody');
        rows.forEach((r) => {
          const [sc, am, qn, pn, pq] = r; const d = pq == null ? null : qn - pq;
          const tr = el('tr'); if (qn === 0) tr.className = 'mf-exit';
          const chg = pq == null ? '' : qn === 0 ? 'exited' : pq === 0 ? 'new' : d === 0 ? 'no change' : (d > 0 ? '+' : '−') + sh(Math.abs(d)) + ` (${(d / pq * 100 >= 0 ? '+' : '−') + Math.abs(d / pq * 100).toFixed(1)}%)`;
          tr.append(el('td', null, sc), el('td', 'mf-amcn', amcName(am)), el('td', 'num', qn ? sh(qn) : '—'),
            el('td', 'num', shares && qn ? (qn / shares * 100).toFixed(qn / shares * 100 < 0.01 ? 4 : 2) + '%' : '—'),
            el('td', 'num', pn == null ? '—' : pn.toFixed(2) + '%'), el('td', 'num', px && qn ? cr(qn * px) : '—'),
            el('td', 'num ' + (qn === 0 ? 'down' : pq === 0 ? 'up' : d > 0 ? 'up' : d < 0 ? 'down' : ''), chg));
          tb.append(tr);
        });
        t.append(tb); tw.replaceChildren(t);
        if (!rows.length) tw.append(el('p', 'note', 'No scheme matches this filter.'));
      };
      q.addEventListener('input', () => { st.mfQ = q.value; draw(); });
      sel.addEventListener('change', () => { st.mfAmc = sel.value; draw(); });
      draw();
    }
    const f = el('p', 'note sd-foot');
    const cov = idx ? `${idx.amcs.length} fund houses${idx.missing && idx.missing.length ? ` (not yet covered: ${idx.missing.map((x) => x[1].replace(/ Mutual Fund$/, '')).join(', ')})` : ''}` : '';
    f.append(document.createTextNode(`Source: each fund house’s SEBI-mandated monthly portfolio disclosure, downloaded from the AMC website and parsed with the open-source fund-disclosures toolkit. Covers ${cov}. % of company uses shares outstanding from Screener; value uses the last close. Index funds and ETFs are included; derivative positions are not.`));
    pane.append(f);
  }
  const amcName = (id) => { const x = st.mfIdx && st.mfIdx.amcs.find((a) => a[0] === id); return (x ? x[1] : id).replace(/ Mutual Fund$/, '').replace(/ MF$/, ''); };

  // ------------------------------------------------------------ boot
  const start = () => {
    addSearch();
    loadIndex().then(() => { decorate(document.body); mo.observe(document.body, { childList: true, subtree: true }); });
    const m = location.hash.match(/[?&]chart=([^&]+)/); const t = location.hash.match(/[?&]tab=([a-z]+)/);
    if (m) open(decodeURIComponent(m[1]), t && t[1]);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
  window.MPChart = { open };
})();
