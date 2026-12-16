// Concalls page: Claude-written call summaries + "Walking the Talk" management credibility meter.
// Data: `ccsum` branch (idx.json, c/<SYM>.json, q/<Q>.json), built and pushed from the Mac by
// output/concall-summaries/scripts/publish_site.py (summaries by Claude haiku; meter = guidance vs reported results).
(() => {
  'use strict';
  const { $, el, F, makeTable } = window.MP;
  const RAW = window.MP_CCSUM_RAW || 'https://raw.githubusercontent.com/marketpulse-in/marketpulse-in.github.io/ccsum/';
  const bust = () => Math.floor(Date.now() / 6e5);   // raw.githubusercontent caches ~5 min anyway
  const get = (p) => fetch(RAW + p + '?v=' + bust()).then((r) => { if (!r.ok) throw new Error(p + ' ' + r.status); return r.json(); });
  let idxP = null; const idx = () => (idxP = idxP || get('idx.json').catch(() => null));
  const coCache = new Map(); const co = (s) => { if (!coCache.has(s)) coCache.set(s, get('c/' + s.replace(/\//g, '_') + '.json').catch(() => null)); return coCache.get(s); };
  const GRADES = ['Walks the talk', 'Mostly delivers', 'Mixed', 'Over-promises', 'Too few targets'];
  const gcls = (g) => 'wt-' + (GRADES.indexOf(g) + 1 || 5);
  const TONE = { positive: 'Positive', neutral: 'Neutral', cautious: 'Cautious' };
  const toneBadge = (t) => (t ? el('span', 'badge tone-' + t, TONE[t] || t) : el('span', 'note', '—'));
  const fyTxt = (fy) => 'FY' + String(fy).slice(2);
  const svg = (tag, attrs) => { const n = document.createElementNS('http://www.w3.org/2000/svg', tag); Object.entries(attrs || {}).forEach(([k, v]) => n.setAttribute(k, v)); return n; };

  // ---------------------------------------------------------------- the meter (semicircle gauge)
  function gauge(score, grade) {
    const W = 220, H = 128, cx = 110, cy = 112, R = 92, T = 16;
    const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, class: 'wt-gauge', role: 'img', 'aria-label': `Walking the Talk score ${score} of 100: ${grade}` });
    const pt = (v, r) => { const a = Math.PI * (1 - v / 100); return [cx + r * Math.cos(a), cy - r * Math.sin(a)]; };
    const arc = (a, b, cls) => { const [x0, y0] = pt(a, R), [x1, y1] = pt(b, R); s.append(svg('path', { d: `M${x0},${y0} A${R},${R} 0 0 1 ${x1},${y1}`, class: cls, 'stroke-width': T, fill: 'none' })); };
    arc(0, 39.5, 'wt-band b4'); arc(40.5, 54.5, 'wt-band b3'); arc(55.5, 74.5, 'wt-band b2'); arc(75.5, 100, 'wt-band b1');
    const few = grade === 'Too few targets';
    if (!few) {
      const [nx, ny] = pt(score, R - T / 2 - 8);
      s.append(svg('line', { x1: cx, y1: cy, x2: nx, y2: ny, class: 'wt-needle' }), svg('circle', { cx, cy, r: 5, class: 'wt-hub' }));
    }
    const t = svg('text', { x: cx, y: cy - 30, class: 'wt-num', 'text-anchor': 'middle' }); t.textContent = few ? '—' : score; s.append(t);
    [[0, '0'], [100, '100']].forEach(([v, lab]) => { const [x, y] = pt(v, R + T / 2 + 2); const tt = svg('text', { x, y: y + 12, class: 'wt-tick', 'text-anchor': v ? 'end' : 'start' }); tt.textContent = lab; s.append(tt); });
    return s;
  }

  function meterCard(m, name) {
    const card = el('div', 'wt-card');
    const head = el('div', 'wt-head');
    head.append(el('h4', 'iv-h', 'Walking the Talk meter'), el('span', 'note', 'Did management deliver the numeric guidance it gave on its earnings calls?'));
    card.append(head);
    if (!m) { card.append(el('p', 'empty', 'No checkable revenue, margin or profit target from this company\'s calls yet (or the guided years are not reported yet). The meter fills in as guided years are reported.')); return card; }
    const row = el('div', 'wt-row');
    const g = el('div', 'wt-g'); g.append(gauge(m.score, m.grade), el('div', 'wt-grade ' + gcls(m.grade), m.grade));
    const facts = el('div', 'wt-facts');
    const hits = m.beat + m.met;
    facts.append(el('p', 'wt-big', `${hits} of ${m.scored} target${m.scored === 1 ? '' : 's'} met or beaten`),
      el('p', 'note', `${m.years} financial year${m.years === 1 ? '' : 's'} checked against reported results${m.cuts ? ` · guidance cut ${m.cuts}× during the year` : ''}`));
    // stacked bar beat / met / missed / big miss
    const bar = el('div', 'wt-bar'); const n = m.scored || 1;
    [['beat', 'Beat', m.beat], ['met', 'Met', m.met], ['missed', 'Missed', m.missed], ['big', 'Big miss', m.big_miss]].forEach(([k, lab, v]) => {
      if (!v) return; const seg = el('span', 'wt-s ' + k); seg.style.flexGrow = v; seg.title = `${lab}: ${v}`; bar.append(seg);
    });
    const leg = el('div', 'wt-leg');
    [['beat', 'Beat', m.beat], ['met', 'Met', m.met], ['missed', 'Missed', m.missed], ['big', 'Big miss', m.big_miss]].forEach(([k, lab, v]) => { const i = el('span'); i.append(el('i', 'wt-s ' + k), document.createTextNode(` ${lab} ${v}`)); leg.append(i); });
    // per-year chips
    const yrs = el('div', 'wt-years');
    Object.keys(m.by_fy || {}).sort().forEach((fy) => { const [k, h] = m.by_fy[fy]; const c = el('span', 'wt-yr ' + (h === k ? 'all' : h === 0 ? 'none' : 'some'), `${fyTxt(fy)} ${h}/${k}`); c.title = `${fyTxt(fy)}: ${h} of ${k} targets met or beaten`; yrs.append(c); });
    facts.append(bar, leg, yrs);
    row.append(g, facts); card.append(row);
    // targets table
    const tb = el('table'); const wrap = el('div', 'tbl-wrap'); wrap.append(tb);
    const VC = { Beat: 'up', Met: 'up', Missed: 'warn', 'Big miss': 'down' };
    makeTable(tb, [
      { key: 'fy', label: 'Year', fmt: (x) => fyTxt(x) },
      { key: 'metric', label: 'Target' },
      { key: 'guided', label: 'Guided', fmt: (x, r) => { const s = el('span', null, x); if (r.last && r.last !== x) s.append(el('span', 'note', ` → ${r.last} (${r.last_call})`)); return s; } },
      { key: 'actual', label: 'Actual' },
      { key: 'verdict', label: 'Verdict', fmt: (x) => el('span', 'wt-v ' + (VC[x] || ''), x) },
      { key: 'call', label: 'Said on', fmt: (x, r) => { const s = el('button', 'linkish', x); s.title = r.quote; s.addEventListener('click', () => alert(`${r.metric} ${fyTxt(r.fy)}, said on the ${x} call:\n\n“${r.quote}”`)); return s; } },
      { key: 'quote', label: 'What management said', sort: false, wrap: true, fmt: (x) => el('span', 'wt-q', '“' + x + (x.length >= 300 ? '…' : '') + '”') },
    ], { sort: { key: 'fy', dir: -1 } }).set(m.claims);
    card.append(wrap);
    if (m.open && m.open.length) {
      const o = el('div', 'wt-open'); o.append(el('h4', 'iv-h', `Open guidance for ${fyTxt(m.open[0].fy)}`));
      const ul = el('ul');
      m.open.forEach((x) => ul.append(el('li', null, `${x.metric}: ${x.guided} (${x.call})` + (x.pace ? ` · running at ${x.pace} so far, ${x.on_track ? 'on track' : 'behind'}` : ''))));
      o.append(ul); card.append(o);
    }
    return card;
  }

  // ---------------------------------------------------------------- call summaries
  function summaries(calls) {
    const box = el('div', 'cs-box');
    box.append(el('h4', 'iv-h', calls.length ? `Call summaries (${calls.length})` : 'Call summaries'));
    if (!calls.length) { box.append(el('p', 'empty', 'Summaries for this company are still being written. New calls are added within a day.')); return box; }
    const list = el('div', 'cs-list');
    const one = (c) => {
      const d = el('article', 'cs-item');
      const h = el('div', 'cs-h'); h.append(el('strong', null, c.q), el('span', 'note', c.d || ''), toneBadge(c.t));
      if (c.u) { const a = el('a', 'ext', 'Transcript'); a.href = c.u; a.target = '_blank'; a.rel = 'noopener noreferrer'; h.append(a); }
      const ul = el('ul'); (c.b || []).forEach((b) => ul.append(el('li', null, b)));
      d.append(h, ul);
      if (c.g) { const p = el('p', 'cs-g'); p.append(el('b', null, 'Guidance: '), document.createTextNode(c.g)); d.append(p); }
      if (c.w) { const p = el('p', 'cs-w'); p.append(el('b', null, 'Watch next: '), document.createTextNode(c.w)); d.append(p); }
      return d;
    };
    const N = 3;
    calls.slice(0, N).forEach((c) => list.append(one(c)));
    box.append(list);
    if (calls.length > N) {
      const b = el('button', 'cs-more', `Show all ${calls.length} summaries`);
      b.addEventListener('click', () => { calls.slice(N).forEach((c) => list.append(one(c))); b.remove(); });
      box.append(b);
    }
    box.append(el('p', 'note', 'Summaries are written automatically by an AI model (Claude) from the transcript. Figures can occasionally be wrong, so check the transcript before relying on them.'));
    return box;
  }

  // company view: app.js fires mp:cc-company after it renders the company block
  document.addEventListener('mp:cc-company', async (e) => {
    const { sym, name, box, anchor } = e.detail;
    const slot = el('div', 'wt-slot'); slot.append(el('p', 'empty', 'Loading meter and summaries…'));
    anchor.after(slot);
    const x = await co(sym);
    if (!box.contains(slot)) return;   // user picked another company meanwhile
    slot.replaceChildren(meterCard(x && x.meter, name), summaries((x && x.calls) || []));
  });

  // ---------------------------------------------------------------- leaderboard card
  let lbDone = false;
  document.addEventListener('mp:cc-ready', async (e) => {
    if (lbDone) return; lbDone = true;
    const { comps, pick } = e.detail;   // comps: [{s, n, sec, seg}], pick(sym) opens the company
    const I = await idx(); const box = $('#wt-board'); if (!box) return;
    if (!I) { box.replaceChildren(el('p', 'empty', 'Meter data could not be loaded.')); return; }
    const by = new Map(comps.map((c) => [c.s, c]));
    const rows = Object.entries(I.c).filter(([, v]) => v[1] && v[1] !== 'Too few targets').map(([s, v]) => {
      const c = by.get(s) || { n: s };
      return { s, n: c.n, seg: c.seg, sec: c.sec, score: v[0], grade: v[1], scored: v[2], hits: v[3], nsum: v[4], q: v[5], tone: v[6] };
    });
    const nsum = Object.values(I.c).reduce((a, v) => a + v[4], 0);
    $('#wt-note').textContent = `${F.int(rows.length)} companies scored on ${I.fy.map(fyTxt).join(', ')} guidance · ${F.int(nsum)} call summaries · updated ${F.dayShort(I.generated.slice(0, 10))}`;
    const cnt = el('div', 'wt-dist');
    GRADES.slice(0, 4).forEach((g) => { const k = rows.filter((r) => r.grade === g).length; const b = el('button', 'wt-chip ' + gcls(g)); b.dataset.g = g; b.append(el('strong', null, F.int(k)), el('span', null, g)); cnt.append(b); });
    const ctl = el('div', 'controls');
    const gs = el('select'); gs.setAttribute('aria-label', 'Grade'); gs.append(new Option('All grades', ''), ...GRADES.slice(0, 4).map((g) => new Option(g, g)));
    const zs = $('#cc-size').cloneNode(true); zs.id = 'wt-size';
    const mins = el('select'); mins.setAttribute('aria-label', 'Minimum targets'); [2, 4, 6].forEach((k) => mins.append(new Option(`${k}+ targets checked`, k)));
    const count = el('span', 'count');
    ctl.append(gs, zs, mins, count);
    const tbw = el('div', 'tbl-wrap'); const tb = el('table'); tbw.append(tb);
    const t = makeTable(tb, [
      { key: 'n', label: 'Company', wrap: true, fmt: (x, r) => { const b = el('button', 'linkish', x); b.title = `Open ${r.s}: meter + call summaries`; b.addEventListener('click', () => pick(r.s)); return b; } },
      { key: 's', label: 'Symbol' },
      { key: 'sec', label: 'Sector', wrap: true },
      { key: 'score', label: 'Score', num: true, fmt: (x, r) => { const w = el('span', 'wt-mini'); const f = el('i', gcls(r.grade)); f.style.width = x + '%'; w.append(f); const s = el('span', 'wt-sc'); s.append(w, document.createTextNode(' ' + x)); return s; } },
      { key: 'grade', label: 'Grade', fmt: (x) => el('span', 'wt-grade sm ' + gcls(x), x) },
      { key: 'hits', label: 'Delivered', num: true, fmt: (x, r) => `${x}/${r.scored}` },
      { key: 'tone', label: 'Latest call tone', fmt: (x, r) => (x ? (() => { const s = el('span'); s.append(toneBadge(x), el('span', 'note', ' ' + r.q)); return s; })() : el('span', 'note', '—')) },
    ], { sort: { key: 'score', dir: -1 }, empty: 'No company matches.' });
    const paint = () => {
      const g = gs.value, z = zs.value, k = +mins.value;
      const r = rows.filter((x) => (!g || x.grade === g) && (!z || x.seg === z) && x.scored >= k);
      count.textContent = `${F.int(r.length)} companies`; t.set(r);
    };
    [gs, zs, mins].forEach((s) => s.addEventListener('change', paint));
    cnt.addEventListener('click', (ev) => { const b = ev.target.closest('.wt-chip'); if (!b) return; gs.value = gs.value === b.dataset.g ? '' : b.dataset.g; paint(); });
    box.replaceChildren(cnt, ctl, tbw); paint();
  });

  // latest-transcripts table: tone + one-line summary per call (app.js asks through this hook)
  const qCache = new Map();
  window.MP.ccQuarter = (q) => { if (!qCache.has(q)) qCache.set(q, get('q/' + q + '.json').then((rows) => new Map(rows.map(([s, t, b]) => [s, { t, b }]))).catch(() => new Map())); return qCache.get(q); };
  window.MP.toneBadge = toneBadge;
})();
