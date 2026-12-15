// Economy page: India and US rates, inflation, growth, jobs, yields, rupee + RBI MPC / Fed FOMC calendar.
// Data: data/econ.json from scripts/econ_data.py (FRED, MOSPI, scripts/econ_events.json), refreshed twice a day.
(() => {
  'use strict';
  const { $, el, ok, F, chart, redraw, lineChart, makeTable, seg, kpis, BASE, parseDay } = window.MP;
  let E = null, started = false, years = 5, bank = '', when = 'all';
  const C = { in: 'var(--s1)', us: 'var(--s2)', in2: 'var(--s3)', us2: 'var(--s4)', us3: 'var(--s6)' };
  const S = (k) => (E && E.series[k]) || [];
  const last = (k) => { const s = S(k); return s.length ? s[s.length - 1] : null; };
  const prev = (k) => { const s = S(k); return s.length > 1 ? s[s.length - 2] : null; };
  const pc = (v, d = 2) => (ok(v) ? Number(v).toFixed(d) + '%' : '—');
  const mon = (d) => (d ? d3.utcFormat('%b %Y')(parseDay(d)) : '');
  const bp = (b) => (b > 0 ? `+${b} bp` : b < 0 ? `−${-b} bp` : '');
  const today = () => new Date().toISOString().slice(0, 10);

  // US daylight saving (second Sunday of March to first Sunday of November): FOMC statements are 2:00 pm New York time
  function usDst(d) {
    const y = d.getUTCFullYear(), sun = (m, day) => { const x = new Date(Date.UTC(y, m, day)); x.setUTCDate(day + ((7 - x.getUTCDay()) % 7)); return x; };
    return d >= sun(2, 8) && d < sun(10, 1);
  }
  function decisionIST(m) {
    if (m.bank === 'RBI') return { d: m.end, t: '10:00 am' };
    const d = parseDay(m.end);
    if (usDst(d)) return { d: m.end, t: '11:30 pm' };
    const n = new Date(d); n.setUTCDate(n.getUTCDate() + 1);
    return { d: n.toISOString().slice(0, 10), t: '12:30 am' };
  }
  const span = (m) => { const a = parseDay(m.start), b = parseDay(m.end); return a.getUTCMonth() === b.getUTCMonth() ? `${a.getUTCDate()}–${d3.utcFormat('%-d %b %Y')(b)}` : `${d3.utcFormat('%-d %b')(a)} – ${d3.utcFormat('%-d %b %Y')(b)}`; };
  const daysTo = (d) => Math.round((parseDay(d) - parseDay(today())) / 864e5);
  function outcome(m) {
    if (m.note) return m.note;
    if (m.bank === 'RBI') {
      if (!ok(m.bps)) return null;
      return m.bps === 0 ? `Hold at ${pc(m.rate)}` : `${m.bps > 0 ? 'Hike' : 'Cut'} ${bp(m.bps)} → ${pc(m.rate)}`;
    }
    if (!ok(m.bps)) return null;
    const r = `${Number(m.lo).toFixed(2)}–${Number(m.hi).toFixed(2)}%`;
    return m.bps === 0 ? `Hold at ${r}` : `${m.bps > 0 ? 'Hike' : 'Cut'} ${bp(m.bps)} → ${r}`;
  }

  // ---------------------------------------------------------------- calendar
  function nextOf(b) { return E.meetings.find((m) => m.bank === b && decisionIST(m).d >= today() && !m.note); }
  function paintNext() {
    const box = $('#ec-next'); box.replaceChildren();
    [['RBI', 'Next RBI MPC decision', E.rbi], ['Fed', 'Next Fed FOMC decision', E.fed]].forEach(([b, label, L]) => {
      const m = nextOf(b), t = el('div');
      t.append(el('span', 'k', label));
      if (!m) { t.append(el('span', 'v', 'Not announced yet'), el('span', 's', b === 'RBI' ? E.notes.rbi : E.notes.fed)); box.append(t); return; }
      const di = decisionIST(m), n = daysTo(di.d);
      t.append(el('span', 'v', `${F.day(di.d)}, ${di.t}`),
        el('span', 's', `${n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : 'In ' + n + ' days'} · meeting ${span(m)}${m.sep ? ' · with projections (dot plot)' : ''}. Now: ${b === 'RBI' ? `repo ${pc(L.repo)}; RBI projects FY2026-27 CPI inflation ${pc(L.cpi_proj_fy27, 1)} and GDP growth ${pc(L.gdp_proj_fy27, 1)}` : Number(L.lo).toFixed(2) + '–' + Number(L.hi).toFixed(2) + '%'}`));
      box.append(t);
    });
  }
  let calT = null;
  const isNext = (m) => m === nextOf(m.bank);
  function paintCal() {
    const t = today();
    const rows = E.meetings.filter((m) => (!bank || m.bank === bank) && (when === 'all' || (when === 'up' ? decisionIST(m).d >= t : decisionIST(m).d < t)))
      .map((m) => ({ m, bank: m.bank, end: m.end, di: decisionIST(m) }));
    if (!calT) {
      calT = makeTable($('#ec-cal'), [
        { key: 'bank', label: 'Bank', fmt: (v, r) => { const s = el('span', 'badge'); s.textContent = r.bank === 'RBI' ? 'RBI MPC' : 'Fed FOMC'; s.style.color = r.bank === 'RBI' ? C.in : C.us; return s; } },
        { key: 'end', label: 'Meeting', fmt: (v, r) => span(r.m) + (r.m.sep ? ' *' : '') },
        { key: 'dec', label: 'Decision (IST)', sort: false, fmt: (v, r) => `${F.dayShort(r.di.d)}, ${r.di.t}` },
        { key: 'out', label: 'Decision', sort: false, fmt: (v, r) => {
          const o = outcome(r.m);
          if (o) { const s = el('span', 'num ' + (r.m.bps > 0 ? 'down' : r.m.bps < 0 ? 'up' : ''), o); return s; }
          const n = daysTo(r.di.d); return el('span', 'note', n < 0 ? 'awaiting data' : n === 0 ? 'today' : `in ${n} day${n === 1 ? '' : 's'}`);
        } },
      ].map((c) => Object.assign(c, { cls: (v, r) => (isNext(r.m) ? 'ec-hl' : '') })), { sort: { key: 'end', dir: 1 }, empty: 'No meetings.' });
    }
    calT.set(rows);
  }

  // ---------------------------------------------------------------- charts
  // align several monthly series on one date axis; short gaps (quarterly data) are carried forward up to 3 months
  function aligned(keys) {
    const from = years ? new Date(Date.UTC(new Date().getUTCFullYear() - years, new Date().getUTCMonth(), 1)).toISOString().slice(0, 10) : '2000-01-01';
    const dates = [...new Set(keys.flatMap((k) => S(k).map((p) => p[0])))].filter((d) => d >= from).sort();
    const vals = keys.map((k) => {
      const m = new Map(S(k)); let lastV = null, gap = 99;
      return dates.map((d) => { if (m.has(d)) { lastV = m.get(d); gap = 0; return lastV; } gap++; return gap <= 3 && lastV !== null && d <= S(k)[S(k).length - 1][0] ? lastV : null; });
    });
    return { x: dates.map(parseDay), vals };
  }
  const CH = [
    { id: 'ec-rates', lg: 'ec-lg-rates', series: [['in_repo', 'RBI repo rate', C.in], ['us_fed', 'Fed funds (upper)', C.us]], fmt: (v) => v.toFixed(2) + '%', step: true },
    { id: 'ec-infl', lg: 'ec-lg-infl', series: [['in_cpi', 'India CPI', C.in], ['in_wpi', 'India WPI', C.in2], ['us_cpi', 'US CPI', C.us], ['us_core_pce', 'US core PCE', C.us3]], fmt: (v) => v.toFixed(1) + '%',
      refs: [{ v: 4, color: C.in, label: 'RBI 4%' }, { v: 2, color: C.us, label: 'Fed 2%', below: true }] },
    { id: 'ec-yld', lg: 'ec-lg-yld', series: [['us_10y', 'US 10-year', C.us], ['us_2y', 'US 2-year', C.us3]], fmt: (v) => v.toFixed(2) + '%' },
    { id: 'ec-inr', lg: 'ec-lg-inr', series: [['inr', '₹ per US$', C.in]], fmt: (v) => '₹' + v.toFixed(2) },
    { id: 'ec-gr', lg: 'ec-lg-gr', series: [['in_iip', 'India IIP growth', C.in], ['us_gdp', 'US GDP growth', C.us]], fmt: (v) => v.toFixed(1) + '%', ref: 0 },
    { id: 'ec-jobs', lg: 'ec-lg-jobs', series: [['us_unemp', 'US unemployment', C.us]], fmt: (v) => v.toFixed(1) + '%' },
  ];
  function drawAll() {
    CH.forEach((c) => {
      const have = c.series.filter(([k]) => S(k).length);
      $('#' + c.lg).innerHTML = have.map(([, n, col]) => `<span><i style="background:${col}"></i>${n}</span>`).join('')
        + (c.refs ? c.refs.map((r) => `<span><i class="dash" style="border-color:${r.color}"></i>${r.label} target</span>`).join('') : '');
      const node = $('#' + c.id);
      if (!have.length) { node.replaceChildren(el('p', 'empty', 'This data is not available right now.')); return; }
      chart(node, (n, w) => {
        const A = aligned(have.map((h) => h[0]));
        lineChart(n, w, { height: 260, label: c.id, x: A.x, series: have.map(([, name, color], i) => ({ name, color, v: A.vals[i] })),
          yFmt: c.fmt, tipFmt: c.fmt, refs: c.refs, ref: c.ref, tipX: d3.utcFormat('%b %Y'), refInDomain: true });
      });
      redraw(node);
    });
  }

  // ---------------------------------------------------------------- KPIs + table
  function paintKpis() {
    const f = (k, d = 2) => { const l = last(k); return l ? pc(l[1], d) : '—'; };
    const R = E.rbi, U = E.fed, nr = nextOf('RBI'), nf = nextOf('Fed');
    const items = [
      { k: 'RBI repo rate', v: pc(R.repo), s: `${bp(R.bps)} on ${F.dayShort(R.d)}${nr ? ' · next ' + F.dayShort(decisionIST(nr).d) : ''}`, cls: R.bps > 0 ? 'down' : R.bps < 0 ? 'up' : '' },
      { k: 'Fed funds target', v: `${Number(U.lo).toFixed(2)}–${Number(U.hi).toFixed(2)}%`, s: `${bp(U.bps)} on ${F.dayShort(U.d)}${nf ? ' · next ' + F.dayShort(decisionIST(nf).d) : ''}`, cls: U.bps > 0 ? 'down' : U.bps < 0 ? 'up' : '' },
      last('in_cpi') ? { k: 'India CPI inflation', v: f('in_cpi', 1), s: mon(last('in_cpi')[0]) + ' · RBI target 4% (2–6%)' } : { k: 'India CPI, RBI projection', v: pc(R.cpi_proj_fy27, 1), s: 'FY2026-27 (Dec 2026 policy)' },
      { k: 'US CPI inflation', v: f('us_cpi', 1), s: last('us_cpi') ? mon(last('us_cpi')[0]) + (last('us_core_pce') ? ' · core PCE ' + f('us_core_pce', 1) : '') : '' },
      { k: 'India industrial output', v: last('in_iip') ? F.pct(last('in_iip')[1]) : '—', s: last('in_iip') ? 'IIP growth, ' + mon(last('in_iip')[0]) : '' },
      { k: 'US 10-year yield', v: f('us_10y'), s: last('us_2y') ? `2-year ${f('us_2y')}` : '' },
      { k: 'Rupee per US$', v: last('inr') ? '₹' + last('inr')[1].toFixed(2) : '—', s: last('inr') ? F.day(last('inr')[0]).replace(/^\d+ /, '') : '' },
    ];
    kpis($('#ec-kpis'), items);
  }
  function paintTable() {
    const rows = Object.keys(E.src).map((k) => {
      const l = last(k), p = prev(k), lab = E.src[k].label;
      const unit = /Rupees/.test(lab) ? 'inr' : /thousands/.test(lab) ? 'k' : '%';
      return { k, label: lab, url: E.src[k].url, d: l && l[0], v: l && l[1], p: p && p[1], ch: l && p ? l[1] - p[1] : null, unit };
    });
    const fv = (r, v) => (!ok(v) ? '—' : r.unit === 'inr' ? '₹' + v.toFixed(2) : r.unit === 'k' ? Math.round(v).toLocaleString('en-IN') + 'k' : v.toFixed(2) + '%');
    const t = makeTable($('#ec-tbl'), [
      { key: 'label', label: 'Indicator' },
      { key: 'v', label: 'Latest', num: true, fmt: (v, r) => fv(r, r.v) },
      { key: 'd', label: 'Period', fmt: (v, r) => (r.k === 'us_gdp' ? 'Q' + (Math.floor(parseDay(r.d).getUTCMonth() / 3) + 1) + ' ' + r.d.slice(0, 4) : mon(r.d)) },
      { key: 'p', label: 'Previous', num: true, fmt: (v, r) => fv(r, r.p) },
      { key: 'ch', label: 'Change', num: true, fmt: (v, r) => (ok(r.ch) ? (r.ch > 0 ? '+' : r.ch < 0 ? '−' : '') + (r.unit === 'k' ? Math.round(Math.abs(r.ch)).toLocaleString('en-IN') + 'k' : Math.abs(r.ch).toFixed(2)) : '—') },
      { key: 'url', label: 'Source', sort: false, fmt: (v, r) => { const a = el('a', '', [['newyorkfed', 'New York Fed'], ['bls.gov', 'BLS'], ['bea.gov', 'BEA'], ['treasury.gov', 'US Treasury'], ['yahoo', 'Yahoo Finance'], ['rbi.org', 'RBI'], ['mospi', 'MoSPI']].find(([k]) => r.url.includes(k))?.[1] || 'Source'); a.href = r.url; a.target = '_blank'; a.rel = 'noopener'; return a; } },
    ]);
    t.set(rows);
  }

  async function start() {
    if (started) return; started = true;
    try {
      const r = await fetch(`${BASE}data/econ.json?v=${Math.floor(Date.now() / 600000)}`);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      E = await r.json();
    } catch (e) { $('#ec-updated').textContent = 'Economic data is not available right now. Try again later.'; started = false; return; }
    $('#ec-updated').textContent = `Updated ${new Date(E.updated).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })} IST · refreshed twice a day`;
    paintKpis(); paintNext(); paintCal(); paintTable(); drawAll();
    $('#ec-cal-note').textContent = `RBI announces at 10:00 am IST on the last day of the meeting; the Fed at 2:00 pm New York time (11:30 pm IST in US summer time, 12:30 am IST the next day in winter). ${E.notes.rbi} ${E.notes.fed}`;
    $('#ec-foot').textContent = "Sources: Fed target range from the New York Fed (before March 2016: the effective rate from the Fed's H.15); US inflation and jobs from the Bureau of Labor Statistics; Treasury yields from the US Treasury (monthly averages); US GDP and core PCE from the Bureau of Economic Analysis (via DBnomics); the rupee from Yahoo Finance (month end); India CPI from MoSPI press releases (base 2024 from January 2026, base 2012 before, earlier years via the IMF); industrial production from MoSPI; RBI decisions and projections from rbi.org.in; meeting dates from rbi.org.in and federalreserve.gov. India's 10-year bond yield has no free automated source, so it is not shown. Not investment advice.";
  }
  seg('ec-bank', (v) => { bank = v; if (E) paintCal(); });
  seg('ec-when', (v) => { when = v; if (E) paintCal(); });
  seg('ec-range', (v) => { years = +v; if (E) drawAll(); });
  const check = () => { if (location.hash.split(/[/?]/)[0] === '#economy') start(); };
  addEventListener('hashchange', check);
  document.addEventListener('mp:ready', check);
  check();
})();
