/* Live page: "How it works & payoff" for the paper-trading strategies (assets/paper.js).
   Opens from any [data-st] link (scoreboard, open positions, the card header) or #live?strategy=<key>&u=<underlying>.
   Payoff = P&L in rupees for 1 lot across a range of prices of the underlying, drawn three ways:
     at expiry (intrinsic value; for the calendar, at the near expiry with the far legs still priced),
     at today's exit time (intraday strategies) and now. Option values use Black-Scholes (NSE index options) or Black-76
     (MCX options on futures), r = 6.5%, each leg at its own implied volatility backed out of its current price, the same
     model paper.py uses for delta. The open paper position is used when there is one; otherwise an example built from
     the live ATM straddle (same strike, premiums and implied volatility as on the page). Illustration only. */
(() => {
  'use strict';
  const { el, ok, F } = window.MP;
  const R = 0.065, SL_PCT = 0.30, OTM = 0.01;
  const U = { NIFTY: 'Nifty', BANKNIFTY: 'Bank Nifty', CRUDEOIL: 'Crude oil', GOLD: 'Gold', SILVER: 'Silver' };
  const MCX = new Set(['CRUDEOIL', 'GOLD', 'SILVER']);
  const STEP = { NIFTY: 50, BANKNIFTY: 100, CRUDEOIL: 50, GOLD: 500, SILVER: 1000 };
  const LOT = { NIFTY: 65, BANKNIFTY: 30, CRUDEOIL: 100, GOLD: 100, SILVER: 30 };
  const EXIT = { NSE: '15:15', MCX: '23:15' }, CLOSE = { NSE: '15:30', MCX: '23:30' };
  const GUIDE = {
    straddle: {
      name: 'Short straddle', one: 'Sell the at-the-money call and the at-the-money put of the same expiry, and collect both premiums.',
      win: 'The price stays close to the strike: both options lose value as time passes (time decay), and faster still if implied volatility falls.',
      lose: 'A big move in either direction, or a jump in implied volatility. The loss is open-ended on both sides, which is why a stop-loss matters.',
      rules: ['Nearest expiry (MCX: the nearest with at least a day left), strike nearest the price at entry.',
        'Entered at 9:20 am on NSE, 9:15 am on MCX; closed at 3:15 pm (NSE) or 11:15 pm (MCX). Intraday only.',
        'Stop-loss: the day\'s loss reaches 30% of the premium collected.',
        'Kept delta-neutral: when net delta goes beyond ±0.30, the cheaper leg is rolled toward the price (re-centred if that is not enough).'],
      be: 'Breakevens at expiry: strike ± total premium collected.' },
    strangle: {
      name: 'Short strangle', one: 'Sell a call about 1% above the price and a put about 1% below it, and collect both premiums.',
      win: 'The price stays between the two strikes. The profit zone is wider than a straddle\'s, but the premium collected is smaller.',
      lose: 'A big move beyond either strike, or a jump in implied volatility. Open-ended loss on both sides.',
      rules: ['Nearest expiry; call strike nearest 1% above the price, put strike nearest 1% below.',
        'Same times as the straddle: in at 9:20 am (NSE) / 9:15 am (MCX), out at 3:15 pm / 11:15 pm.',
        'Stop-loss: 30% of the premium collected, on the day\'s total.',
        'Kept delta-neutral the same way as the straddle (band ±0.30).'],
      be: 'Breakevens at expiry: call strike + total premium, put strike − total premium.' },
    calendar: {
      name: 'Double calendar', one: 'Sell the near-expiry at-the-money call and put, and buy the next expiry\'s call and put at the same strike. You pay a net amount (a debit).',
      win: 'The price stays near the strike: the near options you sold lose value faster than the later ones you bought. A rise in implied volatility of the later expiry also helps.',
      lose: 'A large move away from the strike (all four options head towards the same intrinsic value), or a fall in implied volatility. The loss is roughly limited to the amount paid.',
      rules: ['Strike nearest the price; near leg = nearest expiry, far leg = the next one.',
        'Intraday, same times as the straddle.',
        'Stop-loss: 30% of the amount paid.'],
      be: 'The expiry line is drawn at the near expiry, with the bought options still valued at their implied volatility.' },
    ema: {
      name: '21/50 EMA short option', one: 'Sell an at-the-money option in the direction of the trend: a put when the 21 EMA crosses above the 50 EMA on 15-minute candles, a call when it crosses below.',
      win: 'The trend continues or the price drifts sideways: the option sold loses value and you keep the premium (the most you can make).',
      lose: 'A sharp move against the position before the next crossover. There is no stop-loss, and the loss on that side is open-ended.',
      rules: ['15-minute candles of the index (MCX: the futures contract behind the options).',
        'Held across days until the opposite crossover, then flipped to the other side.',
        'Rolled to the next expiry on expiry day. No stop-loss.'],
      be: 'Breakeven at expiry: strike − premium for a short put, strike + premium for a short call.' },
  };

  // ---------------------------------------------------------------- pricing
  const ncdf = (x) => { const t = 1 / (1 + 0.2316419 * Math.abs(x)); const d = 0.3989423 * Math.exp(-x * x / 2);
    const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); return x > 0 ? 1 - p : p; };
  function price(S, K, T, v, typ, fut) {
    if (T <= 0 || v <= 0) return Math.max(0, typ === 'CE' ? S - K : K - S);
    const sq = v * Math.sqrt(T), d1 = (Math.log(S / K) + (fut ? 0.5 * v * v : R + 0.5 * v * v) * T) / sq, d2 = d1 - sq;
    if (fut) { const df = Math.exp(-R * T); return typ === 'CE' ? df * (S * ncdf(d1) - K * ncdf(d2)) : df * (K * ncdf(-d2) - S * ncdf(-d1)); }
    return typ === 'CE' ? S * ncdf(d1) - K * Math.exp(-R * T) * ncdf(d2) : K * Math.exp(-R * T) * ncdf(-d2) - S * ncdf(-d1);
  }
  function iv(px, S, K, T, typ, fut) {
    if (!(px > 0) || T <= 0) return null;
    let lo = 0.01, hi = 3;
    if (price(S, K, T, hi, typ, fut) < px) return hi;
    if (price(S, K, T, lo, typ, fut) > px) return lo;
    for (let k = 0; k < 60; k++) { const m = (lo + hi) / 2; if (price(S, K, T, m, typ, fut) > px) hi = m; else lo = m; }
    return (lo + hi) / 2;
  }
  const IST = 5.5 * 3600e3;
  const at = (day, hm) => Date.parse(`${day}T${hm}:00+05:30`);
  const yrs = (ms) => Math.max(0, ms) / (365 * 864e5);
  const todayIST = () => new Date(Date.now() + IST).toISOString().slice(0, 10);

  // ---------------------------------------------------------------- data: open paper position or an example
  let LIVE = null;
  document.addEventListener('mp:live', (e) => { LIVE = e.detail; });
  const book = () => (window.MP.paperBook ? window.MP.paperBook() : null);
  function liveSt(u) {
    const I = ((LIVE || {}).straddles || {})[u]; if (!I) return [];
    return (I.expiries || []).filter((x) => x.value > 0 && x.spot > 0 && x.strike > 0);
  }
  function build(s, u) {
    const mkt = MCX.has(u) ? 'MCX' : 'NSE', fut = mkt === 'MCX', now = Date.now();
    const P = book(); const pos = P && (P.open || []).find((p) => p.u === u && p.strategy === s);
    const lot = ((P && P.rules && P.rules.lots) || {})[u] || LOT[u];
    const E = liveSt(u);
    let spot, legs, src;
    if (pos) {
      const x = E.find((e) => e.expiry === pos.legs[0].expiry) || E[0];
      spot = (x && x.spot) || pos.spot;
      legs = pos.legs.map((l) => ({ type: l.type, strike: +l.strike, expiry: l.expiry, side: l.side, qty: l.qty || lot, entry: +l.entry, mark: +(l.mark || l.entry) }));
      src = `Your open paper position, opened ${new Date(pos.opened).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' })} at ${F.inr(pos.spot)}; current price ${F.inr(spot)}.`;
    } else {
      // example from the live ATM straddle of the expiry the strategy would use
      const near = (fut ? E.find((e) => (at(e.expiry, CLOSE.MCX) - now) > 864e5) : null) || E[0];
      if (!near) return null;
      spot = near.spot;
      const K = near.strike, Tn = yrs(at(near.expiry, CLOSE[mkt]) - now);
      const v = iv(near.ce, spot, K, Tn, 'CE', fut) || iv(near.pe, spot, K, Tn, 'PE', fut) || 0.15;
      const leg = (e, k, typ, side, px, T) => ({ type: typ, strike: k, expiry: e, side, qty: lot, entry: px != null ? px : price(spot, k, T, v, typ, fut), mark: null });
      const round = (k) => Math.round(k / STEP[u]) * STEP[u];
      if (s === 'straddle') legs = [leg(near.expiry, K, 'CE', -1, near.ce), leg(near.expiry, K, 'PE', -1, near.pe)];
      else if (s === 'strangle') legs = [leg(near.expiry, round(spot * (1 + OTM)), 'CE', -1, null, Tn), leg(near.expiry, round(spot * (1 - OTM)), 'PE', -1, null, Tn)];
      else if (s === 'ema') legs = [leg(near.expiry, K, 'PE', -1, near.pe)];
      else {
        const far = E.find((e) => e.expiry > near.expiry);
        const fe = far ? far.expiry : new Date(at(near.expiry, '12:00') + 28 * 864e5).toISOString().slice(0, 10);
        const Tf = yrs(at(fe, CLOSE[mkt]) - now);
        const vf = far ? (iv(far.ce, far.spot, far.strike, Tf, 'CE', fut) || v) : v;
        legs = [leg(near.expiry, K, 'CE', -1, near.ce), leg(near.expiry, K, 'PE', -1, near.pe),
          { type: 'CE', strike: K, expiry: fe, side: 1, qty: lot, entry: price(spot, K, Tf, vf, 'CE', fut), mark: null, vol: vf },
          { type: 'PE', strike: K, expiry: fe, side: 1, qty: lot, entry: price(spot, K, Tf, vf, 'PE', fut), mark: null, vol: vf }];
      }
      src = `No ${s === 'ema' ? 'EMA short option' : GUIDE[s].name.toLowerCase()} is open on ${U[u]} right now, so this is an example at today's prices: ${U[u]} ${F.inr(spot)}, `
        + `${F.inr(K, 0)} straddle ₹${F.inr(near.value)} (implied volatility ${(v * 100).toFixed(1)}%)${s === 'ema' ? ', shown as a short put (after an up-cross); a short call is the mirror image' : ''}.`;
    }
    // each leg's implied volatility from its current price
    legs.forEach((l) => {
      l.T = yrs(at(l.expiry, CLOSE[mkt]) - now);
      l.vol = l.vol || iv(l.mark || l.entry, spot, l.strike, l.T, l.type, fut) || 0.15;
    });
    return { s, u, mkt, fut, spot, legs, lot, pos, src, now };
  }

  // P&L in rupees at underlying price X, `dt` years from now
  const pnlAt = (M, X, dt) => M.legs.reduce((sum, l) => sum + l.side * (price(X, l.strike, Math.max(0, l.T - dt), l.vol, l.type, M.fut) - l.entry) * l.qty, 0)
    + ((M.pos && M.pos.booked) || 0);

  // ---------------------------------------------------------------- dialog
  let dlg, cur = null;
  function ensure() {
    if (dlg) return;
    dlg = el('dialog', 'sym-dlg st-dlg'); dlg.setAttribute('aria-labelledby', 'st-title');
    dlg.innerHTML = `<div class="sd-head"><div><h2 id="st-title"></h2><p class="note" id="st-one"></p></div>
      <button type="button" class="sd-x" aria-label="Close">×</button></div>
      <div class="st-pick"><div class="seg" id="st-s" role="group" aria-label="Strategy"></div><div class="seg" id="st-u" role="group" aria-label="Underlying"></div></div>
      <div class="st-grid"><div><h3>Makes money when</h3><p id="st-win"></p></div><div><h3>Loses money when</h3><p id="st-lose"></p></div></div>
      <h3>How this paper strategy trades</h3><ul id="st-rules"></ul>
      <h3>Payoff · 1 lot</h3><p class="note" id="st-src"></p>
      <div class="kpis" id="st-kpis"></div>
      <div id="st-leg" class="st-legend"></div>
      <div class="chart" id="st-chart" style="min-height:300px"></div>
      <p class="note" id="st-be"></p>
      <p class="note">Values use Black-Scholes (NSE) or Black-76 (MCX) with each option's implied volatility held where it is now, so they are an estimate: real premiums also move with volatility. Brokerage, taxes and slippage are not included. Not investment advice.</p>`;
    document.body.append(dlg);
    dlg.querySelector('.sd-x').addEventListener('click', () => dlg.close());
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
    dlg.addEventListener('close', () => { if (/strategy=/.test(location.hash)) history.replaceState(null, '', location.pathname + location.search + '#live'); });
    window.addEventListener('resize', () => { if (dlg.open && cur) draw(cur); });
  }
  function segBtns(box, items, val, onPick) {
    box.replaceChildren(...items.map(([v, t]) => { const b = el('button', '', t); b.type = 'button'; b.setAttribute('aria-pressed', v === val ? 'true' : 'false'); b.addEventListener('click', () => onPick(v)); return b; }));
  }
  function open(s, u) {
    ensure();
    s = GUIDE[s] ? s : 'straddle'; u = U[u] ? u : 'NIFTY';
    const G = GUIDE[s];
    dlg.querySelector('#st-title').textContent = G.name;
    dlg.querySelector('#st-one').textContent = G.one;
    dlg.querySelector('#st-win').textContent = G.win;
    dlg.querySelector('#st-lose').textContent = G.lose;
    dlg.querySelector('#st-rules').replaceChildren(...G.rules.map((r) => el('li', '', r)));
    segBtns(dlg.querySelector('#st-s'), Object.entries(GUIDE).map(([k, g]) => [k, g.name]), s, (v) => open(v, u));
    segBtns(dlg.querySelector('#st-u'), Object.entries(U), u, (v) => open(s, v));
    const M = build(s, u); cur = M;
    const kp = dlg.querySelector('#st-kpis'), ch = dlg.querySelector('#st-chart');
    if (!M) {
      dlg.querySelector('#st-src').textContent = `Live ${U[u]} option prices are not loaded yet, so the payoff can't be drawn. Open the Live page during market hours, or pick another underlying.`;
      kp.replaceChildren(); ch.replaceChildren(); dlg.querySelector('#st-leg').replaceChildren(); dlg.querySelector('#st-be').textContent = G.be;
    } else {
      dlg.querySelector('#st-src').textContent = M.src;
      summary(M);
    }
    if (!dlg.open) dlg.showModal();
    if (M) requestAnimationFrame(() => draw(M));
    const want = `#live?strategy=${s}&u=${u}`;
    if (location.hash !== want) history.replaceState(null, '', location.pathname + location.search + want);
  }

  function horizons(M) {
    const H = [];
    const nearT = Math.min(...M.legs.map((l) => l.T));
    const nearE = M.legs.reduce((a, l) => (l.T < a.T ? l : a)).expiry;
    if (M.s !== 'ema') {
      const ex = at(todayIST(), EXIT[M.mkt]) - M.now;
      if (ex > 0 && yrs(ex) < nearT) H.push({ k: 'exit', name: `Today ${EXIT[M.mkt] === '15:15' ? '3:15 pm' : '11:15 pm'} (exit time)`, dt: yrs(ex), color: 'var(--s2)' });
    }
    H.unshift({ k: 'now', name: 'Now', dt: 0, color: 'var(--s1)', dash: '5 4' });
    H.push({ k: 'exp', name: `At expiry (${F.dayShort ? F.dayShort(nearE) : nearE})`, dt: nearT, color: 'var(--ink)', width: 2.4 });
    return H;
  }
  function summary(M) {
    const prem = -M.legs.reduce((a, l) => a + l.side * l.entry, 0) * (M.lot);
    const exp = Math.min(...M.legs.map((l) => l.T));
    const lo = M.spot * 0.5, hi = M.spot * 1.5, N = 600;
    const xs = d3.range(N + 1).map((k) => lo + (hi - lo) * k / N).concat(M.legs.map((l) => l.strike)).sort((a, b) => a - b);   // strikes included: the peak sits on one
    const ys = xs.map((x) => pnlAt(M, x, exp));
    const be = []; for (let k = 1; k < xs.length; k++) if ((ys[k - 1] < 0) !== (ys[k] < 0)) be.push(xs[k - 1] + (xs[k] - xs[k - 1]) * (0 - ys[k - 1]) / (ys[k] - ys[k - 1]));
    const maxP = d3.max(ys), minP = d3.min(ys);
    const naked = M.legs.some((l) => l.side < 0) && M.s !== 'calendar';
    const sl = M.s === 'ema' ? null : Math.abs(prem) * SL_PCT;
    const items = [
      { k: prem >= 0 ? 'Premium collected' : 'Amount paid', v: '₹' + F.inr(Math.abs(prem), 0), s: `${M.legs.length} leg${M.legs.length > 1 ? 's' : ''} × ${F.int(M.lot)}` },
      { k: 'Most it can make', v: '₹' + F.inr(maxP, 0), s: M.s === 'calendar' ? 'near expiry, price at the strike' : M.s === 'strangle' ? 'price between the strikes at expiry' : M.s === 'ema' ? `price ${M.legs[0].type === 'PE' ? 'above' : 'below'} the strike at expiry` : 'price at the strike at expiry' },
      { k: 'Most it can lose', v: naked ? 'Open-ended' : '≈ ₹' + F.inr(Math.min(Math.abs(minP), Math.abs(prem)), 0), s: naked ? 'grows with the move' : 'about the amount paid' },
      { k: 'Breakevens at expiry', v: be.length ? be.map((b) => F.inr(b, 0)).join(' / ') : '—', s: be.length === 2 ? `${((be[0] / M.spot - 1) * 100).toFixed(1)}% / +${((be[1] / M.spot - 1) * 100).toFixed(1)}% from now` : be.length === 1 ? `${((be[0] / M.spot - 1) * 100).toFixed(1)}% from now` : '' },
    ];
    if (sl) items.push({ k: 'Stop-loss', v: '−₹' + F.inr(sl, 0), s: '30% of ' + (prem >= 0 ? 'premium' : 'amount paid') + ', day\'s total' });
    if (M.pos) items.push({ k: 'P&L now', v: (M.pos.mark_pnl >= 0 ? '+₹' : '−₹') + F.inr(Math.abs(M.pos.mark_pnl), 0), s: 'from the live book', cls: M.pos.mark_pnl >= 0 ? 'up' : 'down' });
    window.MP.kpis(dlg.querySelector('#st-kpis'), items);
    M.sl = sl; M.be = be;
    dlg.querySelector('#st-be').textContent = GUIDE[M.s].be;
  }

  function draw(M) {
    const node = dlg.querySelector('#st-chart'); node.replaceChildren();
    const w = Math.max(280, node.clientWidth || 600), H = 300, m = { l: 64, r: 14, t: 12, b: 34 };
    const vol = Math.max(...M.legs.map((l) => l.vol)), T = Math.max(Math.min(...M.legs.map((l) => l.T)), 1 / 365);
    const span = Math.min(0.2, Math.max(0.025, 2.8 * vol * Math.sqrt(T)));
    const lo = M.spot * (1 - span), hi = M.spot * (1 + span);
    const xs = d3.range(161).map((k) => lo + (hi - lo) * k / 160);
    const HZ = horizons(M).map((h) => ({ ...h, v: xs.map((x) => pnlAt(M, x, h.dt)) }));
    const all = HZ.flatMap((h) => h.v).concat([0]); if (M.sl) all.push(-M.sl);
    const y = d3.scaleLinear().domain(d3.extent(all)).nice().range([H - m.b, m.t]);
    const x = d3.scaleLinear().domain([lo, hi]).range([m.l, w - m.r]);
    const svg = d3.select(node).append('svg').attr('width', w).attr('height', H).attr('role', 'img').attr('aria-label', `Payoff of the ${GUIDE[M.s].name} on ${U[M.u]}`);
    const fmtR = (v) => (v < 0 ? '−₹' : '₹') + d3.format(',.0f')(Math.abs(v));
    // profit / loss shading under the expiry line
    const exp = HZ[HZ.length - 1];
    const defs = svg.append('defs'); const id = 'stc' + Math.random().toString(36).slice(2, 7);
    defs.append('clipPath').attr('id', id + 'a').append('rect').attr('x', m.l).attr('width', w - m.l - m.r).attr('y', m.t).attr('height', Math.max(0, y(0) - m.t));
    defs.append('clipPath').attr('id', id + 'b').append('rect').attr('x', m.l).attr('width', w - m.l - m.r).attr('y', y(0)).attr('height', Math.max(0, H - m.b - y(0)));
    const area = d3.area().x((d, i) => x(xs[i])).y0(y(0)).y1((d) => y(d));
    svg.append('path').attr('d', area(exp.v)).attr('clip-path', `url(#${id}a)`).style('fill', 'var(--up)').style('opacity', 0.12);
    svg.append('path').attr('d', area(exp.v)).attr('clip-path', `url(#${id}b)`).style('fill', 'var(--down)').style('opacity', 0.12);
    // axes
    y.ticks(5).forEach((t) => {
      svg.append('line').attr('x1', m.l).attr('x2', w - m.r).attr('y1', y(t)).attr('y2', y(t)).style('stroke', t === 0 ? 'var(--faint)' : 'var(--grid)');
      svg.append('text').attr('x', m.l - 6).attr('y', y(t)).attr('dy', '0.32em').attr('text-anchor', 'end').attr('class', 'ax').text(fmtR(t));
    });
    x.ticks(Math.max(3, Math.floor(w / 110))).forEach((t) => {
      svg.append('text').attr('x', x(t)).attr('y', H - m.b + 16).attr('text-anchor', 'middle').attr('class', 'ax').text(d3.format(',.0f')(t));
    });
    svg.append('text').attr('x', w - m.r).attr('y', H - 4).attr('text-anchor', 'end').attr('class', 'ax').text(`${U[M.u]}${M.fut ? ' futures' : ''} price →`);
    // stop-loss, strikes, current price
    if (M.sl) {
      svg.append('line').attr('x1', m.l).attr('x2', w - m.r).attr('y1', y(-M.sl)).attr('y2', y(-M.sl)).style('stroke', 'var(--down)').style('stroke-dasharray', '2 4');
      svg.append('text').attr('x', w - m.r - 4).attr('y', y(-M.sl) - 5).attr('text-anchor', 'end').attr('class', 'ax').style('fill', 'var(--down)').text('stop-loss');
    }
    [...new Set(M.legs.map((l) => l.strike))].forEach((k) => { if (k > lo && k < hi) svg.append('line').attr('x1', x(k)).attr('x2', x(k)).attr('y1', m.t).attr('y2', H - m.b).style('stroke', 'var(--grid)').style('stroke-dasharray', '1 3'); });
    svg.append('line').attr('x1', x(M.spot)).attr('x2', x(M.spot)).attr('y1', m.t).attr('y2', H - m.b).style('stroke', 'var(--accent)');
    svg.append('text').attr('x', x(M.spot) + 4).attr('y', m.t + 10).attr('class', 'ax').style('fill', 'var(--accent)').text('now ' + d3.format(',.0f')(M.spot));
    // lines
    HZ.forEach((h) => svg.append('path').attr('d', d3.line().x((d, i) => x(xs[i])).y((d) => y(d))(h.v)).style('fill', 'none').style('stroke', h.color)
      .style('stroke-width', h.width || 1.8).style('stroke-dasharray', h.dash || null));
    (M.be || []).forEach((b) => { if (b > lo && b < hi) svg.append('circle').attr('cx', x(b)).attr('cy', y(0)).attr('r', 3.5).style('fill', 'var(--surface)').style('stroke', 'var(--ink)'); });
    // hover
    const g = svg.append('g').style('display', 'none');
    const vl = g.append('line').attr('y1', m.t).attr('y2', H - m.b).style('stroke', 'var(--faint)');
    const dots = HZ.map((h) => g.append('circle').attr('r', 3).style('fill', h.color));
    svg.append('rect').attr('x', m.l).attr('y', m.t).attr('width', w - m.l - m.r).attr('height', H - m.t - m.b).style('fill', 'transparent')
      .on('pointermove', (ev) => {
        const [px] = d3.pointer(ev); const X = x.invert(px); g.style('display', null); vl.attr('x1', px).attr('x2', px);
        const vals = HZ.map((h) => pnlAt(M, X, h.dt));
        dots.forEach((d, i) => d.attr('cx', px).attr('cy', y(vals[i])));
        window.MP.tipShow(ev, `${U[M.u]} at ${F.inr(X, 0)} (${X >= M.spot ? '+' : ''}${((X / M.spot - 1) * 100).toFixed(2)}%)`, HZ.map((h, i) => [h.name, fmtR(vals[i])]));
      })
      .on('pointerleave', () => { g.style('display', 'none'); window.MP.tipHide(); });
    dlg.querySelector('#st-leg').replaceChildren(...HZ.map((h) => { const s = el('span', 'note'); const sw = el('span', 'st-sw'); sw.style.borderTopColor = h.color; if (h.dash) sw.style.borderTopStyle = 'dashed'; s.append(sw, h.name); return s; }),
      (() => { const s = el('span', 'note'); s.append(el('span', 'st-sw st-now'), 'current price'); return s; })());
  }

  // ---------------------------------------------------------------- links
  document.addEventListener('click', (e) => {
    const a = e.target.closest('[data-st]'); if (!a) return;
    e.preventDefault(); e.stopPropagation();
    open(a.dataset.st, a.dataset.u || (document.querySelector('#pt-u [aria-pressed="true"]') || {}).dataset?.v || 'NIFTY');
  }, true);
  function fromHash() {
    const m = location.hash.match(/^#live\?(.*)$/); if (!m) return;
    const q = new URLSearchParams(m[1]); if (q.get('strategy')) open(q.get('strategy'), q.get('u') || 'NIFTY');
  }
  window.addEventListener('hashchange', fromHash);
  let tried = false;
  document.addEventListener('mp:live', () => { if (!tried) { tried = true; fromHash(); } });
  window.MP.strategyGuide = open;
})();
