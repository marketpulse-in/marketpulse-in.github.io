// Congratulations index page (#congrats): how often sell-side analysts congratulate management on results, per
// earnings call, for every NSE-listed company that hosts calls. Counts and transcript links only (no transcript text).
// Data: data/congrats.json, built on the Mac by output/congrats-index-nse/scripts/export_site.py.
(() => {
  'use strict';
  const { $, el, ok, F, signCls, chart, redraw, lineChart, makeTable, seg, kpis, BASE } = window.MP;
  let C = null, started = false, T = null, period = null, size = '', minA = 2;

  const qEnd = (q) => {   // 'Q1FY27' -> 30 Jun 2026 (Indian fiscal year, April-March)
    const n = +q[1], fy = 2000 + +q.slice(4);
    return new Date(Date.UTC(n === 4 ? fy : fy - 1, [0, 6, 9, 12, 3][n], 0));
  };
  const pc = (v, d = 0) => (ok(v) ? (100 * v).toFixed(d) + '%' : '—');
  const qTxt = (q) => (q && q[0] === 'Q' ? `Q${q[1]} ${q.slice(2)}` : q);
  const prevOf = (p) => {
    if (p[0] === 'Q') { const i = C.window.indexOf(p); return C.window[i + 1]; }
    const i = C.years.indexOf(p); return C.years[i + 1];
  };
  const url = (u) => (u && u[0] === '~' ? C.bse + u.slice(1) : u);

  function rowsFor(p) {
    const pp = prevOf(p);
    return C.companies.filter((c) => !size || c[3] === size).map(([s, n, sec, sz, per, lq, u]) => {
      const r = per[p]; if (!r || r[1] < minA) return null;
      const pr = pp && per[pp] && per[pp][1] >= minA ? per[pp] : null;
      const i = r[2] / r[1];
      return { symbol: s, name: n, sector: sec, size: sz, c: r[0], a: r[1], w: r[2], nq: r[3], i, ch: pr ? 100 * (i - pr[2] / pr[1]) : null, lq, u: url(u) };
    }).filter(Boolean);
  }

  function header() {
    const M = C.market.filter((m) => m.n >= 30), last = M[0], prev = M[1];
    const fy = C.market_fy.filter((m) => m.n >= 30);
    const tot = C.market.reduce((a, m) => a + (m.congrats || 0), 0), calls = C.market.reduce((a, m) => a + (m.n || 0), 0);
    kpis($('#cg-kpis'), [
      { k: `Congratulations index, ${qTxt(last.q)}`, v: pc(last.pooled, 1), s: `of analysts on ${F.int(last.n)} calls congratulated management` },
      { k: 'vs previous quarter', v: F.pct(100 * (last.pooled - prev.pooled), 1).replace('%', ' pts'), cls: signCls(last.pooled - prev.pooled), s: `${qTxt(prev.q)}: ${pc(prev.pooled, 1)}` },
      { k: 'Calls with at least one', v: pc(last.any, 0), s: `${qTxt(last.q)} earnings calls` },
      { k: `${fy[0].q} so far vs ${fy[fy.length - 1].q}`, v: pc(fy[0].pooled, 1), s: `against ${pc(fy[fy.length - 1].pooled, 1)} in ${fy[fy.length - 1].q}` },
      { k: 'Congratulations counted', v: F.int(tot), s: `on ${F.int(calls)} calls since ${qTxt(C.window[C.window.length - 1])}` },
    ]);
    $('#cg-updated').textContent = `${F.int(C.companies.length)} NSE-listed companies with scored calls (of ${F.int(C.universe)} in AMFI's list) · updated ${F.dayShort(C.generated.slice(0, 10))} · refreshed after each results season`;
  }

  function drawChart() {
    const M = C.market.filter((m) => m.n >= 30).slice().reverse();
    chart($('#cg-chart'), (node, w) => lineChart(node, w, {
      x: M.map((m) => qEnd(m.q)), height: 300, label: 'Congratulations index by quarter',
      series: [{ name: 'Index (share of analysts)', color: 'var(--s1)', v: M.map((m) => 100 * m.pooled), width: 2.2 },
        { name: 'Calls with at least one', color: 'var(--s2)', v: M.map((m) => 100 * m.any) }],
      yFmt: (v) => v + '%', tipFmt: (v) => v.toFixed(1) + '%',
      tipX: (d) => qTxt(M[M.findIndex((m) => +qEnd(m.q) === +d)].q),
      tipExtra: (i) => [['Calls scored', F.int(M[i].n)], ['Congratulations', F.int(M[i].congrats)]],
    }));
  }

  function cols() {
    return [
      { key: 'name', label: 'Company', wrap: true },
      { key: 'symbol', label: 'Symbol' },
      { key: 'sector', label: 'Sector', wrap: true },
      { key: 'c', label: 'Congratulations', num: true, fmt: F.int },
      { key: 'w', label: 'Analysts who did', num: true, fmt: (v, r) => `${F.int(v)} of ${F.int(r.a)}` },
      { key: 'i', label: 'Index', num: true, fmt: (v) => { const s = el('span', 'wt-sc'); const b = el('span', 'wt-mini'); const f = el('i'); f.style.width = Math.round(100 * v) + '%'; b.append(f); s.append(b, document.createTextNode(' ' + pc(v))); return s; } },
      { key: 'ch', label: 'Change', num: true, fmt: (v) => (ok(v) ? el('span', signCls(v), (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(0) + ' pts') : el('span', 'note', '—')) },
      { key: 'u', label: 'Latest transcript', sort: false, fmt: (v, r) => { if (!v || !/^https?:\/\//.test(v)) return '—'; const a = el('a', '', qTxt(r.lq) + ' ↗'); a.href = v; a.target = '_blank'; a.rel = 'noopener'; a.addEventListener('click', (e) => e.stopPropagation()); return a; } },
    ];
  }

  function paint() {
    const r = rowsFor(period);
    const isQ = period[0] === 'Q';
    $('#cg-count').textContent = `${F.int(r.length)} companies · ${isQ ? 'calls' : 'all calls in the year'} with ${minA}+ analysts · change vs ${qTxt(prevOf(period)) || '—'}`;
    T.set(r);
  }

  async function start() {
    if (started) return; started = true;
    try {
      const res = await fetch(`${BASE}data/congrats.json?v=${Math.floor(Date.now() / 864e5)}`);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      C = await res.json();
    } catch (e) { $('#cg-updated').textContent = 'Data is not available right now. Try again later.'; started = false; return; }
    const ps = $('#cg-period');
    ps.replaceChildren(...C.quarters.map((q) => new Option(qTxt(q), q)), ...C.years.map((y) => new Option(`${y} (full year${y === C.years[0] ? ' so far' : ''})`, y)));
    period = C.quarters[0]; ps.value = period;
    ps.addEventListener('change', () => { period = ps.value; paint(); });
    $('#cg-size').addEventListener('change', (e) => { size = e.target.value; paint(); });
    seg('cg-min', (v) => { minA = +v; paint(); });
    T = makeTable($('#cg-table'), cols(), { sort: { key: 'c', dir: -1 }, empty: 'No company matches.' });
    header(); drawChart(); paint();
  }
  const check = () => { if (location.hash.split(/[/?]/)[0] === '#congrats') { start(); if (C) redraw($('#cg-chart')); } };
  addEventListener('hashchange', check);
  document.addEventListener('mp:ready', check);
  check();
})();
