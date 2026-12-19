// Earnings growth cards on the Sector rotation page: year-on-year sales / net profit growth for Nifty 50, Nifty 100,
// Midcap 150 and Smallcap 250, by quarter and by sector, plus every member company.
// Data: earnings.json on the `hold` branch, built by scripts/earnings.py from the Screener quarterly results that
// scripts/hold_data.py saves (.github/workflows/hold-data.yml, twice a day).
(() => {
  'use strict';
  const { $, el, ok, F, signCls, chart, redraw, svgFor, makeTable, seg, kpis, tipShow, tipHide } = window.MP;
  const RAW = window.MP_EG_RAW || 'https://raw.githubusercontent.com/marketpulse-in/marketpulse-in.github.io/hold/earnings.json';
  let E = null, started = false, idx = 'n50', metric = 'profit', adj = false, sector = '';
  const T = {};
  const pp = (v) => (ok(v) ? (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(1) + ' pp' : '—');
  const cr = (v) => (ok(v) ? '₹' + Math.round(v).toLocaleString('en-IN') + ' cr' : '—');
  const short = (s) => s.replace(' and Auto Components', '').replace('Fast Moving Consumer Goods', 'FMCG').replace('Oil Gas & Consumable Fuels', 'Oil, gas & fuels')
    .replace('Information Technology', 'IT').replace('Media Entertainment & Publication', 'Media').replace('Automobile', 'Auto');
  const qs = (q) => q.replace(/^(\w{3}) (\d{2})(\d{2})$/, "$1 '$3");

  const X = () => E.idx[idx];
  const M = (o) => o[metric];
  const growth = (o) => (metric === 'profit' && adj ? o.adj : o.yoy);
  const ttmOf = (x) => (metric === 'sales' ? x.ttm.sales : adj ? x.ttm.profit_adj : x.ttm.profit);
  const secTtm = (s) => (metric === 'sales' ? s.sales.ttm : adj ? s.profit.ttm_adj : s.profit.ttm);
  const word = () => (metric === 'sales' ? 'Sales' : 'Net profit');

  // profit YoY is meaningless across a loss; say what happened instead
  function coProfit(r) {
    const [cur, base] = [r[7], r[8]];
    if (ok(r[5])) return { v: r[5], t: F.pct(r[5]) };
    if (!ok(cur) || !ok(base)) return { v: null, t: '—' };
    if (base <= 0 && cur > 0) return { v: 1e6, t: 'Turned profitable', c: 'up' };
    if (base <= 0 && cur <= 0) return cur > base ? { v: 5e5, t: 'Loss narrowed', c: 'up' } : { v: -5e5, t: 'Loss widened', c: 'down' };
    return { v: -1e6, t: 'Swung to loss', c: 'down' };
  }

  function header() {
    const x = X(), g = growth(M(x)), n = g.length - 1, cov = M(x).cov[n];
    const med = M(x).med[n], up = M(x).up[n];
    kpis($('#eg-kpis'), [
      { k: `${word()} growth, ${x.latest} qtr`, v: F.pct(g[n]), cls: signCls(g[n]), s: 'aggregate, year on year' },
      { k: `Previous quarter (${x.q[n - 1]})`, v: F.pct(g[n - 1]), cls: signCls(g[n - 1]), s: ok(g[n]) && ok(g[n - 1]) ? `${pp(g[n] - g[n - 1])} change in growth` : '' },
      { k: 'Trailing 12 months', v: F.pct(ttmOf(x)), cls: signCls(ttmOf(x)), s: 'last 4 quarters vs the 4 before' },
      { k: 'Median company', v: F.pct(med), cls: signCls(med), s: `${ok(up) ? up + '% of companies grew' : ''}` },
      { k: 'Reported so far', v: `${cov} / ${x.n}`, s: `companies with ${x.latest} results` },
    ]);
    const pr = metric === 'profit';
    $('#eg-adj-wrap').hidden = !pr;
    const one = (x.oneoff || []).filter((o) => o[1] === x.latest || o[1] === x.q[n - 4]);
    const tm = E.asof ? `Built ${E.asof} from quarterly results (Screener, consolidated where filed).` : '';
    $('#eg-note').textContent = `Aggregate growth = total ${word().toLowerCase()} of the index's companies in a quarter vs the same quarter a year earlier, counting only companies with both quarters (like for like). `
      + `Bars weight big companies by size; the dots show the median company. Today's index members are used for every quarter. `
      + (pr ? (adj ? 'One-off quarters are left out: other income above 3× the company\'s usual level and above half its pre-tax profit (demerger or stake-sale gains, big write-offs). '
        : 'Reported profit includes one-offs; tick "Exclude one-offs" to drop quarters dominated by unusual other income. ')
        + (one.length ? `One-offs in the latest comparison: ${[...new Set(one.map((o) => o[0]))].join(', ')}. ` : '') : '') + tm;
  }

  function drawQuarters() {
    chart($('#eg-chart'), (node, w) => {
      const x = X(), g = growth(M(x)), med = M(x).med, H = 260, m = { l: 44, r: 12, t: 22, b: 28 };
      const svg = svgFor(node, w, H, `${x.name} ${word().toLowerCase()} growth by quarter`);
      const vals = [...g, ...med].filter(ok);
      const lo = Math.min(0, d3.min(vals)), hi = Math.max(0, d3.max(vals));
      const y = d3.scaleLinear().domain([lo, hi]).nice().range([H - m.b, m.t]);
      const xb = d3.scaleBand().domain(x.q).range([m.l, w - m.r]).padding(0.28);
      const ticks = y.ticks(5);
      svg.append('g').selectAll('line').data(ticks).join('line').attr('class', 'gridline').attr('x1', m.l).attr('x2', w - m.r).attr('y1', y).attr('y2', y);
      svg.append('g').selectAll('text').data(ticks).join('text').attr('x', m.l - 8).attr('y', y).attr('dy', '0.32em').attr('text-anchor', 'end').text((v) => v + '%');
      svg.append('line').attr('x1', m.l).attr('x2', w - m.r).attr('y1', y(0)).attr('y2', y(0)).style('stroke', 'var(--faint)');
      const every = Math.ceil(x.q.length / Math.max(1, Math.floor((w - m.l) / 62)));
      svg.append('g').selectAll('text').data(x.q).join('text').attr('x', (q) => xb(q) + xb.bandwidth() / 2).attr('y', H - 8).attr('text-anchor', 'middle')
        .text((q, i) => ((x.q.length - 1 - i) % every === 0 ? qs(q) : ''));
      svg.append('g').selectAll('rect').data(x.q).join('rect')
        .attr('x', (q) => xb(q)).attr('width', xb.bandwidth())
        .attr('y', (q, i) => (ok(g[i]) ? y(Math.max(0, g[i])) : y(0))).attr('height', (q, i) => (ok(g[i]) ? Math.abs(y(g[i]) - y(0)) : 0))
        .attr('rx', 3).style('fill', (q, i) => (g[i] >= 0 ? 'var(--s1)' : 'var(--down)')).style('fill-opacity', (q, i) => (i === x.q.length - 1 ? 1 : 0.75));
      if (xb.bandwidth() > 28) svg.append('g').selectAll('text').data(x.q).join('text').attr('x', (q) => xb(q) + xb.bandwidth() / 2)
        .attr('y', (q, i) => (ok(g[i]) ? (g[i] >= 0 ? y(g[i]) - 6 : y(g[i]) + 13) : 0)).attr('text-anchor', 'middle')
        .style('font-family', 'var(--f-mono)').style('fill', 'var(--ink)').text((q, i) => (ok(g[i]) ? F.plain(g[i], 1) : ''));
      svg.append('g').selectAll('circle').data(x.q).join('circle').attr('cx', (q) => xb(q) + xb.bandwidth() / 2).attr('cy', (q, i) => (ok(med[i]) ? y(med[i]) : -99))
        .attr('r', 4).style('fill', 'var(--surface)').style('stroke', 'var(--s2)').style('stroke-width', 2);
      svg.append('g').attr('transform', `translate(${m.l},10)`).call((lg) => {
        lg.append('rect').attr('width', 10).attr('height', 10).attr('y', -8).attr('rx', 2).style('fill', 'var(--s1)');
        lg.append('text').attr('x', 14).text('Aggregate');
        lg.append('circle').attr('cx', 92).attr('cy', -3).attr('r', 4).style('fill', 'var(--surface)').style('stroke', 'var(--s2)').style('stroke-width', 2);
        lg.append('text').attr('x', 100).text('Median company');
      });
      svg.append('g').selectAll('rect').data(x.q).join('rect').attr('class', 'hit').attr('x', (q) => xb(q) - (xb.step() - xb.bandwidth()) / 2).attr('width', xb.step())
        .attr('y', m.t).attr('height', H - m.t - m.b).style('fill', 'transparent')
        .on('pointermove', (ev, q) => { const i = x.q.indexOf(q); tipShow(ev, `${q} quarter, year on year`, [
          ['Aggregate', F.pct(g[i])], metric === 'profit' ? [adj ? 'Reported' : 'Ex one-offs', F.pct(adj ? M(x).yoy[i] : M(x).adj[i])] : null,
          ['Median company', F.pct(med[i])], ['Companies growing', ok(M(x).up[i]) ? M(x).up[i] + '%' : '—'], ['Companies counted', `${M(x).cov[i]} of ${x.n}`]].filter(Boolean)); })
        .on('pointerleave', tipHide);
    });
  }

  function drawSectors() {
    chart($('#eg-sectors'), (node, w) => {
      const x = X(), n = x.q.length - 1;
      const rows = x.sectors.map((s) => ({ s, v: growth(M(s))[n], p: growth(M(s))[n - 1] })).filter((r) => ok(r.v)).sort((a, b) => b.v - a.v);
      if (!rows.length) { node.replaceChildren(el('p', 'empty', 'No sector has results for this quarter yet.')); return; }
      const rh = 24, m = { l: Math.min(150, Math.max(96, w * 0.28)), r: 56, t: 22, b: 8 }, H = m.t + m.b + rows.length * rh;
      const svg = svgFor(node, w, H, `${x.name} ${word().toLowerCase()} growth by sector`);
      const all = rows.flatMap((r) => [r.v, r.p]).filter(ok);
      const CAP = 120;   // a sector at +900% would flatten everything else; bars are clipped, labels show the real value
      const lo = Math.max(-CAP, Math.min(0, d3.min(all))), hi = Math.min(CAP, Math.max(0, d3.max(all)));
      const xs = d3.scaleLinear().domain([lo, hi]).nice().range([m.l, w - m.r]);
      const cl = (v) => Math.max(xs.domain()[0], Math.min(xs.domain()[1], v));
      const ticks = xs.ticks(Math.max(3, Math.floor((w - m.l) / 90)));
      svg.append('g').selectAll('line').data(ticks).join('line').attr('class', 'gridline').attr('x1', xs).attr('x2', xs).attr('y1', m.t).attr('y2', H - m.b);
      svg.append('g').selectAll('text').data(ticks).join('text').attr('x', xs).attr('y', 12).attr('text-anchor', 'middle').text((v) => v + '%');
      svg.append('line').attr('x1', xs(0)).attr('x2', xs(0)).attr('y1', m.t).attr('y2', H - m.b).style('stroke', 'var(--faint)');
      const g = svg.append('g').selectAll('g').data(rows).join('g').attr('transform', (r, i) => `translate(0,${m.t + i * rh})`);
      g.append('text').attr('x', m.l - 8).attr('y', rh / 2).attr('dy', '0.32em').attr('text-anchor', 'end').style('fill', 'var(--ink)').style('font-size', '12px')
        .text((r) => { const t = short(r.s.name); return t.length > 22 && w < 520 ? t.slice(0, 20) + '…' : t; });
      g.append('rect').attr('x', (r) => xs(Math.min(0, cl(r.v)))).attr('width', (r) => Math.abs(xs(cl(r.v)) - xs(0))).attr('y', 4).attr('height', rh - 8).attr('rx', 3)
        .style('fill', (r) => (r.v >= 0 ? 'var(--s1)' : 'var(--down)')).style('fill-opacity', 0.85);
      g.append('line').attr('x1', (r) => (ok(r.p) ? xs(cl(r.p)) : -9)).attr('x2', (r) => (ok(r.p) ? xs(cl(r.p)) : -9)).attr('y1', 2).attr('y2', rh - 2)
        .style('stroke', 'var(--ink)').style('stroke-width', 2).style('stroke-opacity', 0.55);
      g.append('text').attr('x', (r) => (r.v >= 0 ? xs(cl(r.v)) + 5 : xs(0) + 5)).attr('y', rh / 2).attr('dy', '0.32em')
        .style('font-family', 'var(--f-mono)').style('fill', 'var(--ink)').text((r) => F.pct(r.v));
      g.append('rect').attr('class', 'hit').attr('x', 0).attr('width', w).attr('height', rh).style('fill', 'transparent').style('cursor', 'pointer')
        .on('pointermove', (ev, r) => tipShow(ev, r.s.name, [[`${x.latest} qtr`, F.pct(r.v)], [`${x.q[n - 1]} qtr (tick)`, F.pct(r.p)], ['Trailing 12 months', F.pct(secTtm(r.s))],
          ['Companies', `${M(r.s).cov[n]} of ${r.s.n} reported`], ['Share of index profit', ok(r.s.w) ? r.s.w + '%' : '—'], ['', 'Click to list its companies']]))
        .on('pointerleave', tipHide).on('click', (ev, r) => pickSector(r.s.name));
    });
  }

  function sectorTable() {
    const x = X(), n = x.q.length - 1;
    T.sec.set(x.sectors.map((s) => {
      const g = growth(M(s));
      return { name: s.name, n: s.n, cov: M(s).cov[n], w: s.w, v: g[n], p: g[n - 1], d: ok(g[n]) && ok(g[n - 1]) ? g[n] - g[n - 1] : null, ttm: secTtm(s), med: M(s).med[n], hist: g };
    }));
  }

  function spark(vals) {
    const W = 84, H = 22, v = vals.map((a) => (ok(a) ? Math.max(-100, Math.min(150, a)) : null));
    const f = v.filter(ok); if (f.length < 2) return '—';
    const y = d3.scaleLinear().domain([Math.min(0, d3.min(f)), Math.max(0, d3.max(f))]).range([H - 2, 2]);
    const bw = W / v.length;
    const s = d3.create('svg').attr('width', W).attr('height', H).attr('viewBox', `0 0 ${W} ${H}`).attr('aria-hidden', 'true').style('vertical-align', 'middle');
    s.append('line').attr('x1', 0).attr('x2', W).attr('y1', y(0)).attr('y2', y(0)).style('stroke', 'var(--line)');
    s.selectAll('rect').data(v).join('rect').attr('x', (a, i) => i * bw + 1).attr('width', bw - 2)
      .attr('y', (a) => (ok(a) ? y(Math.max(0, a)) : y(0))).attr('height', (a) => (ok(a) ? Math.max(1, Math.abs(y(a) - y(0))) : 0))
      .style('fill', (a) => (a >= 0 ? 'var(--s1)' : 'var(--down)')).style('fill-opacity', (a, i) => (i === v.length - 1 ? 1 : 0.6));
    return s.node();
  }

  function coTable() {
    const x = X();
    const rows = x.cos.filter((r) => !sector || r[2] === sector).map((r) => {
      const p = coProfit(r);
      return { s: r[0], n: r[1], sec: r[2], q: r[3], sales: r[4], pv: p.v, pt: p.t, pc: p.c, sq: r[6], pq: r[7], one: r[9] };
    });
    T.co.set(rows);
    $('#eg-co-note').textContent = `${rows.length} companies${sector ? ' in ' + sector : ''}, ${x.name}. Latest reported quarter vs the same quarter a year earlier. Click a name for its chart and financials.`;
  }

  function pickSector(name) {
    sector = name || '';
    $('#eg-sector').value = sector;
    coTable();
    if (name) $('#eg-co-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function fillSectors() {
    const s = $('#eg-sector'); const keep = sector;
    s.replaceChildren(el('option', '', 'All sectors'), ...X().sectors.map((x) => { const o = el('option', '', x.name); o.value = x.name; return o; }));
    s.firstChild.value = '';
    sector = X().sectors.some((x) => x.name === keep) ? keep : '';
    s.value = sector;
  }

  function paint() {
    if (!E || !X()) return;
    $('#eg-sec-note').textContent = `${X().name} · ${word().toLowerCase()} growth, ${X().latest} quarter vs a year earlier; the tick marks the previous quarter. Click a sector to see its companies.`;
    header(); fillSectors(); redraw($('#eg-chart')); redraw($('#eg-sectors')); sectorTable(); coTable();
  }

  async function start() {
    if (started) return; started = true;
    try {
      const r = await fetch(RAW + '?t=' + Math.floor(Date.now() / 600000), { cache: 'no-store' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      E = await r.json();
    } catch (e) { $('#eg-note').textContent = 'Earnings data is not available right now. Try again later.'; started = false; return; }
    if (!E.idx || !E.idx[idx]) idx = Object.keys(E.idx || {})[0];
    if (!idx) { $('#eg-note').textContent = 'Earnings data is not available right now.'; return; }
    $$('#eg-idx button').forEach((b) => { b.hidden = !E.idx[b.dataset.v]; b.setAttribute('aria-pressed', b.dataset.v === idx ? 'true' : 'false'); });
    seg('eg-idx', (v) => { idx = v; paint(); });
    seg('eg-metric', (v) => { metric = v; paint(); });
    $('#eg-adj').addEventListener('change', (e) => { adj = e.target.checked; paint(); });
    $('#eg-sector').addEventListener('change', (e) => { sector = e.target.value; coTable(); });
    T.sec = makeTable($('#eg-st'), [
      { key: 'name', label: 'Sector', fmt: (v) => { const a = el('a', '', v); a.href = '#rotation'; a.addEventListener('click', (e) => { e.preventDefault(); pickSector(v); }); return a; } },
      { key: 'n', label: 'Cos', num: true, fmt: (v, r) => (r.cov < v ? `${r.cov}/${v}` : String(v)) },
      { key: 'w', label: 'Profit share', num: true, fmt: (v) => (ok(v) ? F.plain(v, 1) + '%' : '—') },
      { key: 'v', label: 'Latest qtr', num: true, fmt: (v) => signed(v) },
      { key: 'p', label: 'Prev qtr', num: true, fmt: (v) => signed(v) },
      { key: 'd', label: 'Change', num: true, fmt: (v) => el('span', 'num ' + signCls(v), pp(v)) },
      { key: 'ttm', label: 'TTM', num: true, fmt: (v) => signed(v) },
      { key: 'med', label: 'Median co', num: true, fmt: (v) => signed(v) },
      { key: 'hist', label: 'Last 9 qtrs', sort: false, fmt: (v) => spark(v) },
    ], { sort: { key: 'v', dir: -1 } });
    T.co = makeTable($('#eg-ct'), [
      { key: 's', label: 'Symbol', fmt: (v) => el('strong', '', v) },
      { key: 'n', label: 'Company', wrap: true },
      { key: 'sec', label: 'Sector', fmt: (v) => short(v || '—') },
      { key: 'q', label: 'Quarter', fmt: (v) => v || 'no recent results' },
      { key: 'sales', label: 'Sales YoY', num: true, fmt: (v) => signed(v) },
      { key: 'pv', label: 'Profit YoY', num: true, fmt: (v, r) => { const s = el('span', 'num ' + (r.pc || signCls(v)), r.pt); if (r.one) { s.append(el('span', 'note', ' *')); s.title = 'One-off: unusual other income in this quarter or its year-ago quarter'; } return s; } },
      { key: 'sq', label: 'Sales (qtr)', num: true, fmt: (v) => cr(v) },
      { key: 'pq', label: 'Net profit (qtr)', num: true, fmt: (v) => cr(v) },
    ], { sort: { key: metric === 'sales' ? 'sales' : 'pv', dir: -1 }, empty: 'No companies.' });
    drawQuarters(); drawSectors(); paint();
  }
  const signed = (v) => el('span', 'num ' + signCls(v), F.pct(v));
  const $$ = (s) => [...document.querySelectorAll(s)];

  const check = () => { if (location.hash.split(/[/?]/)[0] === '#rotation') start(); };
  addEventListener('hashchange', check);
  document.addEventListener('mp:ready', check);
  check();
})();
