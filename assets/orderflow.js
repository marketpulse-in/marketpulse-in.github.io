// Order flow page (#orderflow): Nifty and Bank Nifty near-month futures. Footprint, cumulative delta, delta per bar,
// order-book imbalance, session volume profile and large prints. Data: the `of` branch, written every 30 s in market hours
// by scripts/orderflow.py (Angel One websocket feed). today.json is cached ~5 min by raw.githubusercontent, so the page
// patches it with o/<slot>.json files (a new path every 30 s, always fresh), each holding the last 12 minutes.
(() => {
  'use strict';
  const { $, el, ok, F, seg, kpis, makeTable, chart, redraw, tipShow, tipHide } = window.MP;
  const RAW = window.MP_OF_RAW || 'https://raw.githubusercontent.com/marketpulse-in/marketpulse-in.github.io/of/';
  const st = { inst: 'NIFTY', tf: 1, day: null, doc: null, days: [], today: null, offset: 0, live: null };
  let started = false;
  const fmtT = d3.timeFormat('%H:%M');
  const fmtL = (v) => (Math.abs(v) >= 1e5 ? (v / 1e5).toFixed(1) + 'L' : Math.abs(v) >= 1e3 ? (v / 1e3).toFixed(1) + 'k' : String(Math.round(v)));
  const sgn = (v, f = fmtL) => (v > 0 ? '+' : v < 0 ? '−' : '') + f(Math.abs(v));
  const marketOpen = () => {
    const n = new Date(Date.now() + 5.5 * 36e5); const d = n.getUTCDay(), m = n.getUTCHours() * 60 + n.getUTCMinutes();
    return d >= 1 && d <= 5 && m >= 9 * 60 + 14 && m <= 15 * 60 + 32;
  };
  const getJ = async (p, fresh) => { const r = await fetch(RAW + p + (fresh ? '?t=' + Math.floor(Date.now() / 30000) : ''), { cache: 'no-store' }); if (!r.ok) throw new Error(p + ' ' + r.status); return r.json(); };

  // ---------------------------------------------------------------- data
  const inst = () => (st.doc && st.doc.inst || []).find((x) => x.name === st.inst);
  function merge(recent) {   // patch today's doc with a 12-minute slot file
    if (!st.doc || st.day !== st.today) return;
    (recent.inst || []).forEach((r) => {
      let I = st.doc.inst.find((x) => x.name === r.name);
      if (!I) { st.doc.inst.push(r); return; }
      const from = r.bars.length ? r.bars[0].t : Infinity;
      I.bars = I.bars.filter((b) => b.t < from).concat(r.bars);
      const seen = new Set(I.big.map((x) => x.join()));
      r.big.forEach((x) => { if (!seen.has(x.join())) I.big.push(x); });
    });
    st.doc.updated = new Date(recent.t * 1000).toISOString();
  }
  function bars() {   // 1-minute bars -> chosen timeframe; footprint rows merged
    const I = inst(); if (!I) return [];
    const s = st.tf * 60, out = [];
    I.bars.forEach((b) => {
      if (b.o == null) return;
      const t = b.t - (b.t + 19800) % s;   // align to IST clock
      let c = out[out.length - 1];
      if (!c || c.t !== t) { c = { t, o: b.o, h: b.h, l: b.l, c: b.c, b: 0, s: 0, v: 0, lv: {}, imbS: 0, imbN: 0, tq: b.tq, oi: b.oi }; out.push(c); }
      c.h = Math.max(c.h, b.h); c.l = Math.min(c.l, b.l); c.c = b.c; c.b += b.b; c.s += b.s; c.v += b.v;
      if (b.imb != null) { c.imbS += b.imb; c.imbN += 1; }
      if (b.tq != null) c.tq = b.tq; if (b.oi) c.oi = b.oi;
      for (const [k, v] of Object.entries(b.lv)) { const x = c.lv[k] || (c.lv[k] = [0, 0]); x[0] += v[0]; x[1] += v[1]; }
    });
    let cvd = 0;
    out.forEach((c) => { c.d = c.b - c.s; cvd += c.d; c.cvd = cvd; c.imb = c.imbN ? c.imbS / c.imbN : null; });
    return out;
  }

  // ---------------------------------------------------------------- paint
  function paint() {
    const I = inst();
    const upd = st.doc && st.doc.updated ? new Date(st.doc.updated) : null;
    const live = st.day === st.today && marketOpen();
    $('#of-updated').textContent = !st.doc ? 'No order-flow data yet: collection starts with the next NSE session (09:15 IST, Mon–Fri).'
      : `${I ? `${I.symbol} · lot ${I.lot} · ` : ''}${live ? 'live, refreshed every 30 seconds · ' : ''}last update ${upd ? upd.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' }) + ' IST' : '—'}`;
    const B = bars();
    const box = $('#of-body'); box.hidden = !B.length; $('#of-empty').hidden = !!B.length;
    if (!B.length) { $('#of-kpis').replaceChildren(); return; }
    const lot = I.lot || 1, L = (q) => q / lot;
    const vol = d3.sum(B, (b) => b.v), buy = d3.sum(B, (b) => b.b), sell = d3.sum(B, (b) => b.s);
    const first = B[0], last = B[B.length - 1];
    const k15 = B.filter((b) => b.t >= last.t - 15 * 60 + 1); const d15 = d3.sum(k15, (b) => b.d);
    const oi0 = (B.find((b) => b.oi) || {}).oi, oi1 = [...B].reverse().find((b) => b.oi);
    kpis($('#of-kpis'), [
      { k: 'Last price', v: F.inr(last.c, 1), s: `${sgn(last.c - first.o, (v) => v.toFixed(1))} pts since ${fmtT(new Date(first.t * 1000))}`, cls: last.c >= first.o ? 'up' : 'down' },
      { k: 'Session delta (buy − sell)', v: sgn(L(buy - sell)) + ' lots', s: `${(buy / Math.max(1, vol) * 100).toFixed(1)}% of ${fmtL(L(vol))} lots bought at the ask`, cls: buy >= sell ? 'up' : 'down' },
      { k: 'Delta, last 15 minutes', v: sgn(L(d15)) + ' lots', s: d15 * (last.c - (k15[0] || last).o) < 0 ? 'diverging from price' : 'in line with price', cls: d15 >= 0 ? 'up' : 'down' },
      { k: 'Book imbalance (top 5)', v: last.imb == null ? '—' : sgn(last.imb * 100, (v) => v.toFixed(0)) + '%', s: last.tq ? `whole book: ${last.tq.toFixed(2)}× more bids than offers` : 'resting bids vs offers', cls: (last.imb || 0) >= 0 ? 'up' : 'down' },
      { k: 'Open interest', v: oi1 ? fmtL(oi1.oi / lot) + ' lots' : '—', s: oi0 && oi1 ? `${sgn((oi1.oi - oi0) / lot)} lots today · ${oiRead(last.c - first.o, oi1.oi - oi0)}` : '' },
    ]);
    redraw($('#of-foot')); redraw($('#of-cvd')); redraw($('#of-delta')); redraw($('#of-imb')); redraw($('#of-prof'));
    bigTable(I);
    $('#of-older').disabled = st.offset >= B.length - 1; $('#of-newer').disabled = st.offset <= 0;
  }
  const oiRead = (dp, doi) => (doi > 0 ? (dp >= 0 ? 'long build-up' : 'short build-up') : (dp >= 0 ? 'short covering' : 'long unwinding'));

  // footprint: each bar is a column of price rows "sell × buy" (in lots); green / red = one side 3× the other; box = busiest row
  function drawFoot(node, w) {
    const I = inst(); const B = bars(); node.replaceChildren(); if (!B.length) return;
    const lot = I.lot || 1;
    const colW = w < 560 ? 92 : 112, n = Math.max(1, Math.floor((w - 70) / colW));
    st.offset = Math.min(st.offset, Math.max(0, B.length - n));
    const vis = B.slice(Math.max(0, B.length - n - st.offset), B.length - st.offset);
    const H = w < 560 ? 420 : 520, top = 6, foot = 40, plotH = H - top - foot;
    let row = I.row; const lo0 = d3.min(vis, (b) => b.l), hi0 = d3.max(vis, (b) => b.h);
    while ((hi0 - lo0) / row + 1 > plotH / 15) row *= 2;
    const key = (p) => Math.floor(p / row) * row;
    const lo = key(lo0), hi = key(hi0), nRows = Math.round((hi - lo) / row) + 1, rh = plotH / nRows;
    const y = (p) => top + (hi - key(p)) / row * rh;
    const svg = d3.select(node).append('svg').attr('viewBox', `0 0 ${w} ${H}`).attr('height', H).attr('role', 'img')
      .attr('aria-label', `Footprint, ${st.tf}-minute bars, ${vis.length} bars from ${fmtT(new Date(vis[0].t * 1000))}`);
    // price axis
    const tickEvery = Math.max(1, Math.ceil(16 / rh));
    for (let i = 0; i < nRows; i += tickEvery) {
      const p = hi - i * row;
      svg.append('text').attr('x', w - 4).attr('y', top + i * rh + rh / 2 + 4).attr('text-anchor', 'end').attr('class', 'of-ax').text(F.inr(p, 0));
      svg.append('line').attr('x1', 0).attr('x2', w - 66).attr('y1', top + i * rh).attr('y2', top + i * rh).attr('stroke', 'var(--grid)');
    }
    const maxCell = d3.max(vis, (b) => d3.max(Object.values(b.lv), (v) => v[0] + v[1])) || 1;
    vis.forEach((b, j) => {
      const x0 = 4 + j * colW, g = svg.append('g');
      const rows = new Map();
      for (const [k, v] of Object.entries(b.lv)) { const kk = key(+k); const r = rows.get(kk) || [0, 0]; r[0] += v[0]; r[1] += v[1]; rows.set(kk, r); }
      let poc = null; rows.forEach((v, k) => { if (!poc || v[0] + v[1] > poc[1]) poc = [k, v[0] + v[1]]; });
      // candle wick + body on the left edge
      const cx = x0 + 5, up = b.c >= b.o;
      g.append('line').attr('x1', cx).attr('x2', cx).attr('y1', y(b.h)).attr('y2', y(b.l) + rh).attr('stroke', up ? 'var(--up)' : 'var(--down)');
      g.append('rect').attr('x', cx - 3).attr('width', 6).attr('y', y(Math.max(b.o, b.c))).attr('height', Math.max(2, y(Math.min(b.o, b.c)) - y(Math.max(b.o, b.c)) + rh)).attr('fill', up ? 'var(--up)' : 'var(--down)');
      const cw = colW - 18;
      rows.forEach(([bu, se], k) => {
        const yy = y(k), tot = bu + se;
        const cls = bu >= 3 * Math.max(se, 1) && bu > 0 ? 'of-cb' : se >= 3 * Math.max(bu, 1) && se > 0 ? 'of-cs' : '';
        const r = g.append('rect').attr('x', x0 + 12).attr('y', yy + 0.5).attr('width', cw).attr('height', Math.max(1, rh - 1)).attr('rx', 2)
          .attr('class', 'of-cell ' + cls).style('opacity', 0.25 + 0.75 * Math.sqrt(tot / maxCell));
        if (poc && k === poc[0]) r.attr('stroke', 'var(--ink)').attr('stroke-width', 1.2);
        if (rh >= 11) {
          g.append('text').attr('x', x0 + 12 + cw / 2 - 5).attr('y', yy + rh / 2 + 4).attr('text-anchor', 'end').attr('class', 'of-n of-ns').text(fmtL(se / lot));
          g.append('text').attr('x', x0 + 12 + cw / 2).attr('y', yy + rh / 2 + 4).attr('text-anchor', 'middle').attr('class', 'of-n of-x').text('×');
          g.append('text').attr('x', x0 + 12 + cw / 2 + 5).attr('y', yy + rh / 2 + 4).attr('class', 'of-n of-nb').text(fmtL(bu / lot));
        }
        g.append('rect').attr('x', x0 + 12).attr('y', yy).attr('width', cw).attr('height', rh).attr('fill', 'transparent')
          .on('pointermove', (ev) => tipShow(ev, `${F.inr(k, 0)}–${F.inr(k + row, 0)} · ${fmtT(new Date(b.t * 1000))}`, [['Bought at the ask', fmtL(bu / lot) + ' lots', 'up'], ['Sold at the bid', fmtL(se / lot) + ' lots', 'down'], ['Delta', sgn((bu - se) / lot) + ' lots']]))
          .on('pointerleave', tipHide);
      });
      g.append('text').attr('x', x0 + 12 + cw / 2).attr('y', H - foot + 16).attr('text-anchor', 'middle').attr('class', 'of-n ' + (b.d >= 0 ? 'of-nb' : 'of-ns')).text(sgn(b.d / lot));
      g.append('text').attr('x', x0 + 12 + cw / 2).attr('y', H - foot + 32).attr('text-anchor', 'middle').attr('class', 'of-ax').text(fmtT(new Date(b.t * 1000)));
    });
    $('#of-foot-note').textContent = `${st.tf}-minute bars · rows of ${row} points · numbers in lots (sold at bid × bought at ask) · bar delta below`;
  }

  // price (line) over cumulative delta
  function drawCvd(node, w) {
    const B = bars(); node.replaceChildren(); if (!B.length) return;
    const lot = inst().lot || 1, H = 340, mL = 8, mR = 64, split = 190;
    const svg = d3.select(node).append('svg').attr('viewBox', `0 0 ${w} ${H}`).attr('height', H).attr('role', 'img').attr('aria-label', 'Price and cumulative delta through the session');
    const x = d3.scaleTime().domain([new Date(B[0].t * 1000), new Date(B[B.length - 1].t * 1000)]).range([mL, w - mR]);
    const yp = d3.scaleLinear().domain(d3.extent(B.flatMap((b) => [b.h, b.l]))).nice(5).range([split - 10, 8]);
    const yc = d3.scaleLinear().domain(d3.extent([0, ...B.map((b) => b.cvd / lot)])).nice(4).range([H - 24, split + 14]);
    const axis = (ys, ticks, fmt) => ticks.forEach((t) => { svg.append('line').attr('x1', mL).attr('x2', w - mR).attr('y1', ys(t)).attr('y2', ys(t)).attr('stroke', 'var(--grid)'); svg.append('text').attr('x', w - mR + 6).attr('y', ys(t) + 4).attr('class', 'of-ax').text(fmt(t)); });
    axis(yp, yp.ticks(5), (v) => F.inr(v, 0)); axis(yc, yc.ticks(4), (v) => sgn(v));
    svg.append('text').attr('x', mL).attr('y', split + 8).attr('class', 'of-ax').text('Cumulative delta (lots)');
    svg.append('line').attr('x1', mL).attr('x2', w - mR).attr('y1', yc(0)).attr('y2', yc(0)).attr('stroke', 'var(--faint)');
    svg.append('path').datum(B).attr('d', d3.line().x((b) => x(new Date(b.t * 1000))).y((b) => yp(b.c))).attr('fill', 'none').attr('stroke', 'var(--s1)').attr('stroke-width', 1.6);
    svg.append('path').datum(B).attr('d', d3.area().x((b) => x(new Date(b.t * 1000))).y0(yc(0)).y1((b) => yc(b.cvd / lot))).attr('fill', 'var(--s3)').attr('opacity', 0.18);
    svg.append('path').datum(B).attr('d', d3.line().x((b) => x(new Date(b.t * 1000))).y((b) => yc(b.cvd / lot))).attr('fill', 'none').attr('stroke', 'var(--s3)').attr('stroke-width', 1.6);
    x.ticks(6).forEach((t) => svg.append('text').attr('x', x(t)).attr('y', H - 6).attr('text-anchor', 'middle').attr('class', 'of-ax').text(fmtT(t)));
    hover(svg, B, x, mL, w - mR, H - 24, (b) => [['Price', F.inr(b.c, 1)], ['Bar delta', sgn(b.d / lot) + ' lots', b.d >= 0 ? 'up' : 'down'], ['Cumulative delta', sgn(b.cvd / lot) + ' lots']]);
  }
  function hover(svg, B, x, x0, x1, y1, rows) {
    const v = svg.append('line').attr('y1', 4).attr('y2', y1).attr('stroke', 'var(--muted)').attr('stroke-dasharray', '3 3').attr('opacity', 0);
    const ts = B.map((b) => b.t * 1000);
    svg.append('rect').attr('x', x0).attr('y', 0).attr('width', x1 - x0).attr('height', y1).attr('fill', 'transparent')
      .on('pointermove', (ev) => { const t = x.invert(d3.pointer(ev)[0]); const i = Math.min(B.length - 1, d3.bisectCenter(ts, +t)); v.attr('x1', x(ts[i])).attr('x2', x(ts[i])).attr('opacity', 1); tipShow(ev, fmtT(new Date(ts[i])), rows(B[i])); })
      .on('pointerleave', () => { v.attr('opacity', 0); tipHide(); });
  }
  function drawDelta(node, w) {
    const B = bars(); node.replaceChildren(); if (!B.length) return;
    const lot = inst().lot || 1, H = 220, mL = 8, mR = 56;
    const svg = d3.select(node).append('svg').attr('viewBox', `0 0 ${w} ${H}`).attr('height', H).attr('role', 'img').attr('aria-label', 'Delta per bar');
    const x = d3.scaleBand().domain(B.map((b) => b.t)).range([mL, w - mR]).padding(0.2);
    const m = d3.max(B, (b) => Math.abs(b.d / lot)) || 1; const y = d3.scaleLinear().domain([-m, m]).nice(4).range([H - 24, 6]);
    y.ticks(4).forEach((t) => { svg.append('line').attr('x1', mL).attr('x2', w - mR).attr('y1', y(t)).attr('y2', y(t)).attr('stroke', t ? 'var(--grid)' : 'var(--faint)'); svg.append('text').attr('x', w - mR + 6).attr('y', y(t) + 4).attr('class', 'of-ax').text(sgn(t)); });
    svg.append('g').selectAll('rect').data(B).join('rect').attr('x', (b) => x(b.t)).attr('width', Math.max(1, x.bandwidth())).attr('y', (b) => y(Math.max(0, b.d / lot))).attr('height', (b) => Math.max(1, Math.abs(y(b.d / lot) - y(0))))
      .attr('fill', (b) => (b.d >= 0 ? 'var(--up)' : 'var(--down)'))
      .on('pointermove', (ev, b) => tipShow(ev, fmtT(new Date(b.t * 1000)), [['Bought', fmtL(b.b / lot) + ' lots', 'up'], ['Sold', fmtL(b.s / lot) + ' lots', 'down'], ['Delta', sgn(b.d / lot) + ' lots']])).on('pointerleave', tipHide);
    const step = Math.ceil(B.length / Math.max(2, Math.floor(w / 80)));
    B.forEach((b, i) => { if (i % step === 0) svg.append('text').attr('x', x(b.t) + x.bandwidth() / 2).attr('y', H - 6).attr('text-anchor', 'middle').attr('class', 'of-ax').text(fmtT(new Date(b.t * 1000))); });
  }
  function drawImb(node, w) {
    const B = bars().filter((b) => b.imb != null); node.replaceChildren(); if (!B.length) return;
    const H = 220, mL = 8, mR = 56;
    const svg = d3.select(node).append('svg').attr('viewBox', `0 0 ${w} ${H}`).attr('height', H).attr('role', 'img').attr('aria-label', 'Order book imbalance');
    const x = d3.scaleTime().domain([new Date(B[0].t * 1000), new Date(B[B.length - 1].t * 1000)]).range([mL, w - mR]);
    const y = d3.scaleLinear().domain([-1, 1]).range([H - 24, 6]);
    [-1, -0.5, 0, 0.5, 1].forEach((t) => { svg.append('line').attr('x1', mL).attr('x2', w - mR).attr('y1', y(t)).attr('y2', y(t)).attr('stroke', t ? 'var(--grid)' : 'var(--faint)'); svg.append('text').attr('x', w - mR + 6).attr('y', y(t) + 4).attr('class', 'of-ax').text(sgn(t * 100, (v) => v.toFixed(0)) + '%'); });
    const ar = (pos) => d3.area().x((b) => x(new Date(b.t * 1000))).y0(y(0)).y1((b) => y(pos ? Math.max(0, b.imb) : Math.min(0, b.imb)));
    svg.append('path').datum(B).attr('d', ar(true)).attr('fill', 'var(--up)').attr('opacity', 0.35);
    svg.append('path').datum(B).attr('d', ar(false)).attr('fill', 'var(--down)').attr('opacity', 0.35);
    svg.append('path').datum(B).attr('d', d3.line().x((b) => x(new Date(b.t * 1000))).y((b) => y(b.imb))).attr('fill', 'none').attr('stroke', 'var(--muted)').attr('stroke-width', 1);
    x.ticks(5).forEach((t) => svg.append('text').attr('x', x(t)).attr('y', H - 6).attr('text-anchor', 'middle').attr('class', 'of-ax').text(fmtT(t)));
    hover(svg, B, x, mL, w - mR, H - 24, (b) => [['Top-5 imbalance', sgn(b.imb * 100, (v) => v.toFixed(0)) + '%', b.imb >= 0 ? 'up' : 'down'], ['Whole book bids ÷ offers', b.tq ? b.tq.toFixed(2) + '×' : '—']]);
  }
  // session volume profile: total volume per price row, split buy/sell; POC and the 70% value area marked
  function drawProf(node, w) {
    const I = inst(); const B = bars(); node.replaceChildren(); if (!B.length) return;
    const lot = I.lot || 1; let row = I.row;
    const lo0 = d3.min(B, (b) => b.l), hi0 = d3.max(B, (b) => b.h);
    while ((hi0 - lo0) / row > 60) row *= 2;
    const rows = new Map();
    B.forEach((b) => { for (const [k, v] of Object.entries(b.lv)) { const kk = Math.floor(+k / row) * row; const r = rows.get(kk) || [0, 0]; r[0] += v[0]; r[1] += v[1]; rows.set(kk, r); } });
    const R = [...rows].map(([p, v]) => ({ p, b: v[0], s: v[1], t: v[0] + v[1] })).sort((a, b) => b.p - a.p);
    if (!R.length) return;
    const total = d3.sum(R, (r) => r.t); const poc = R.reduce((a, r) => (r.t > a.t ? r : a));
    // value area: grow from the POC towards the busier side until 70% of volume
    let i = R.indexOf(poc), j = i, acc = poc.t;
    while (acc < 0.7 * total && (i > 0 || j < R.length - 1)) { const up = i > 0 ? R[i - 1].t : -1, dn = j < R.length - 1 ? R[j + 1].t : -1; if (up >= dn) acc += R[--i].t; else acc += R[++j].t; }
    const vah = R[i].p + row, val = R[j].p;
    const rh = Math.max(8, Math.min(16, 360 / R.length)), H = R.length * rh + 30, mL = 64, mR = 70;
    const svg = d3.select(node).append('svg').attr('viewBox', `0 0 ${w} ${H}`).attr('height', H).attr('role', 'img').attr('aria-label', `Volume profile; point of control ${F.inr(poc.p, 0)}`);
    const x = d3.scaleLinear().domain([0, poc.t]).range([0, w - mL - mR]);
    R.forEach((r, k) => {
      const yy = 4 + k * rh, inVA = r.p >= val && r.p < vah;
      svg.append('rect').attr('x', mL).attr('y', yy).attr('width', x(r.s)).attr('height', rh - 1).attr('fill', 'var(--down)').attr('opacity', inVA ? 0.75 : 0.35);
      svg.append('rect').attr('x', mL + x(r.s)).attr('y', yy).attr('width', x(r.b)).attr('height', rh - 1).attr('fill', 'var(--up)').attr('opacity', inVA ? 0.75 : 0.35);
      if (r === poc) svg.append('rect').attr('x', mL - 2).attr('y', yy - 1).attr('width', x(r.t) + 4).attr('height', rh + 1).attr('fill', 'none').attr('stroke', 'var(--ink)');
      if (rh >= 12 || k % Math.ceil(12 / rh) === 0) svg.append('text').attr('x', mL - 6).attr('y', yy + rh / 2 + 3).attr('text-anchor', 'end').attr('class', 'of-ax').text(F.inr(r.p, 0));
      svg.append('rect').attr('x', mL).attr('y', yy).attr('width', w - mL - mR).attr('height', rh).attr('fill', 'transparent')
        .on('pointermove', (ev) => tipShow(ev, `${F.inr(r.p, 0)}–${F.inr(r.p + row, 0)}`, [['Volume', fmtL(r.t / lot) + ' lots'], ['Bought', fmtL(r.b / lot), 'up'], ['Sold', fmtL(r.s / lot), 'down'], ['Delta', sgn((r.b - r.s) / lot)]])).on('pointerleave', tipHide);
    });
    $('#of-prof-note').textContent = `Point of control ${F.inr(poc.p, 0)}–${F.inr(poc.p + row, 0)} · value area (70% of volume) ${F.inr(val, 0)}–${F.inr(vah, 0)} · rows of ${row} points`;
  }
  let bigT = null;
  function bigTable(I) {
    if (!bigT) bigT = makeTable($('#of-big'), [
      { key: 't', label: 'Time', fmt: (v) => d3.timeFormat('%H:%M:%S')(new Date(v * 1000)) },
      { key: 'side', label: 'Side', fmt: (v) => el('span', v > 0 ? 'up' : 'down', v > 0 ? 'Bought at ask' : 'Sold at bid') },
      { key: 'px', label: 'Price', num: true, fmt: (v) => F.inr(v, 1) },
      { key: 'lots', label: 'Lots', num: true, fmt: (v) => F.int(v) },
      { key: 'cr', label: '₹ cr', num: true, fmt: (v) => F.inr(v, 1) },
    ], { sort: { key: 't', dir: -1 }, empty: 'No large prints yet.', limit: () => 15 });
    const lot = I.lot || 1;
    bigT.set((I.big || []).map(([t, px, q, side]) => ({ t, px, side, lots: q / lot, cr: px * q / 1e7 })));
    $('#of-big-note').textContent = `Volume bursts of 25 lots or more between two feed updates (${F.int(25 * lot)} units). Newest first, last 15.`
      + (ofFast() ? ' Streaming live, twice a second.' : '');
  }

  // ---------------------------------------------------------------- load + live
  async function loadDay(d) {
    st.day = d; st.offset = 0;
    try { st.doc = d === st.today ? await getJ('today.json', true) : await getJ(`days/${d}.json`); }
    catch (e) { st.doc = null; }
    if (d === st.today) await poll();
    paint();
  }
  async function poll() {
    if (st.day !== st.today || !st.doc) return;
    const now = Math.floor(Date.now() / 1000);
    for (const back of [0, 30, 60]) {   // newest slot file published so far
      const s = now - (now % 30) - back;
      try { merge(await getJ(`o/${s}.json`)); return true; } catch (e) { /* not pushed yet */ }
    }
    return false;
  }
  async function start() {
    if (started) { paint(); return; } started = true;
    seg('of-inst', (v) => { st.inst = v; st.offset = 0; paint(); });
    seg('of-tf', (v) => { st.tf = +v; st.offset = 0; paint(); });
    $('#of-older').addEventListener('click', () => { st.offset += Math.max(1, Math.floor(($('#of-foot').clientWidth - 70) / 112) - 1); redraw($('#of-foot')); paint(); });
    $('#of-newer').addEventListener('click', () => { st.offset = Math.max(0, st.offset - Math.max(1, Math.floor(($('#of-foot').clientWidth - 70) / 112) - 1)); redraw($('#of-foot')); paint(); });
    chart($('#of-foot'), drawFoot); chart($('#of-cvd'), drawCvd); chart($('#of-delta'), drawDelta); chart($('#of-imb'), drawImb); chart($('#of-prof'), drawProf);
    let idx = { days: [], today: null };
    try { idx = await getJ('days.json', true); } catch (e) { /* branch not created yet */ }
    const istToday = new Date(Date.now() + 5.5 * 36e5).toISOString().slice(0, 10);
    st.today = idx.today || istToday;
    const days = [...new Set([...(idx.days || []), st.today])].sort().reverse();
    const sel = $('#of-day'); sel.replaceChildren(...days.map((d) => { const o = el('option', null, d === st.today ? `${F.day(d)} (latest)` : F.day(d)); o.value = d; return o; }));
    sel.addEventListener('change', () => loadDay(sel.value));
    await loadDay(st.today);
    st.live = setInterval(async () => {
      if (location.hash.split(/[/?]/)[0] !== '#orderflow' || document.hidden || st.day !== st.today || !marketOpen()) return;
      if (!st.doc) { try { st.doc = await getJ('today.json', true); } catch (e) { return; } }
      if (await poll()) paint();
    }, 30000);
  }
  // fast lane: large prints twice a second from the live relay (scripts/orderflow.py FastPub, via app.js feedOpen)
  let ofAt = 0, ofPaint = 0;
  document.addEventListener('mp:of', (ev) => {
    const o = ev.detail || {};
    if (!st.doc || st.day !== st.today) return;
    let added = false;
    (o.inst || []).forEach((r) => {
      const I = st.doc.inst.find((x) => x.name === r.name); if (!I) return;
      I.big = I.big || [];
      const seen = new Set(I.big.map((x) => x.join()));
      (r.big || []).forEach((x) => { if (!seen.has(x.join())) { I.big.push(x); added = true; } });
    });
    const was = ofFast(); ofAt = Date.now();
    if (location.hash.split(/[/?]/)[0] !== '#orderflow' || document.hidden || Date.now() - ofPaint < 400) return;
    const I = inst(); if (!I || !(added || !was)) return;
    ofPaint = Date.now(); bigTable(I);
  });
  function ofFast() { return Date.now() - ofAt < 15000; }
  const check = () => { if (location.hash.split(/[/?]/)[0] === '#orderflow') start(); };
  addEventListener('hashchange', check);
  document.addEventListener('mp:ready', check);
  check();
})();
