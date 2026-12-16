// Special situations page: buybacks, offers for sale (OFS) and M&A (open offers, delistings, mergers, acquisitions).
// Data: corpact.json on the 'corpact' branch, rebuilt by scripts/corpact.py (.github/workflows/corpact.yml, nightly + during the day).
(() => {
  'use strict';
  const { $, el, ok, F, signCls, makeTable, seg, kpis } = window.MP;
  const RAW = window.MP_CA_RAW || 'https://raw.githubusercontent.com/marketpulse-in/marketpulse-in.github.io/corpact/';
  let P = null, started = false, view = 'bb', bbType = '', maCat = '', maDays = 30;
  const T = {};
  const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);   // IST date

  const rs = (v, d = 2) => (ok(v) ? '₹' + Number(v).toLocaleString('en-IN', { maximumFractionDigits: d }) : '—');
  const nf = (v, d = 2) => (ok(v) ? Number(v).toLocaleString('en-IN', { maximumFractionDigits: d }) : '—');
  const ds = (s) => (s ? F.dayShort(s) : '—');
  const daysTo = (s) => (s ? Math.round((Date.parse(s) - Date.parse(today)) / 864e5) : null);
  const ext = (href, txt, title) => { const a = el('a', '', txt); a.href = href; a.target = '_blank'; a.rel = 'noopener'; if (title) a.title = title; return a; };
  const frag = (...xs) => { const f = document.createDocumentFragment(); xs.filter((x) => x != null && x !== '').forEach((x) => f.append(x)); return f; };
  const pctSpan = (v) => el('span', 'num ' + signCls(v), F.pct(v, 1));
  const when = (s) => { const n = daysTo(s); return n === 0 ? 'today' : n === 1 ? 'tomorrow' : n > 1 ? `in ${n} days` : ''; };

  function nameCell(r, badges) {
    const a = el('a', 'ca-name', r.name); if (r.url) { a.href = r.url; a.target = '_blank'; a.rel = 'noopener'; a.title = 'Details on Chittorgarh'; }
    const f = frag(a);
    if (r.symbol) f.append(' ', el('span', 'tag ca-sym', r.symbol));
    (badges || []).filter(Boolean).forEach(([t, c]) => f.append(' ', el('span', 'badge ' + (c || ''), t)));
    return f;
  }
  const closeCell = (v, r) => (ok(v) ? frag(rs(v), ok(r.chg) ? el('span', 'ca-chg ' + signCls(r.chg), ' ' + F.pct(r.chg, 1)) : null, r.cmp_src === 'chittorgarh' ? el('span', 'note', ' *') : null) : '—');

  // ---------------------------------------------------------------- buybacks
  function bbCols(closed) {
    const c = [
      { key: 'name', label: 'Company', wrap: true, fmt: (v, r) => nameCell(r, [
        [r.type, r.type === 'Tender offer' ? 'ca-tender' : 'ca-om'],
        r.status === 'upcoming' ? ['Upcoming', 'ca-up'] : null,
        !closed && r.type === 'Tender offer' && r.buy_by && r.buy_by >= today ? ['Buy by ' + ds(r.buy_by), 'ca-hot'] : null]) },
      { key: 'price', label: 'Buyback price', num: true, fmt: (v, r) => frag(rs(v), r.type === 'Open market' ? el('span', 'note', ' max') : null) },
      { key: 'cmp', label: 'NSE close', num: true, fmt: closeCell },
      { key: 'premium', label: 'Premium', num: true, fmt: (v, r) => { if (!ok(v)) return '—'; if (r.type !== 'Open market') return pctSpan(v); const s = el('span', 'num note', F.pct(v, 1)); s.title = 'Room up to the maximum buyback price. Not a premium you receive: the company buys on the exchange at market prices.'; return s; } },
      { key: 'record', label: 'Record date', fmt: (v, r) => (v ? frag(ds(v), !closed && v >= today ? el('span', 'note', ' ' + when(v)) : null) : '—') },
      { key: 'open', label: 'Open', fmt: (v) => ds(v) },
      { key: 'close', label: 'Close', fmt: (v, r) => (v ? frag(ds(v), !closed && r.status === 'open' && daysTo(v) <= 3 ? el('span', 'note', ' ' + (when(v) || '')) : null) : '—') },
      { key: 'size_cr', label: 'Size (₹ cr)', num: true, fmt: (v) => nf(v, 1) },
      { key: 'pct_equity', label: '% of equity', num: true, fmt: (v) => (ok(v) ? nf(v) + '%' : '—') },
      { key: 'lof', label: 'Offer letter', sort: false, fmt: (v) => (v ? ext(v, 'PDF ↗', 'Letter of offer') : '—') },
    ];
    return c;
  }

  // ---------------------------------------------------------------- OFS
  function ofsCols(past) {
    return [
      { key: 'name', label: 'Company', wrap: true, fmt: (v, r) => nameCell(r, [
        !past && r.status === 'open' ? ['Bidding now', 'ca-hot'] : null, !past && r.status === 'upcoming' ? ['Upcoming', 'ca-up'] : null]) },
      { key: 'seller', label: 'Seller', wrap: true, fmt: (v) => v || '—' },
      { key: 'non_retail', label: 'Non-retail day', fmt: (v) => ds(v) },
      { key: 'retail', label: 'Retail day', fmt: (v) => ds(v) },
      { key: 'floor', label: 'Floor price', num: true, fmt: (v) => rs(v) },
      { key: 'cmp', label: 'NSE close', num: true, fmt: closeCell },
      { key: 'discount', label: 'Floor vs close', num: true, fmt: (v) => (ok(v) ? pctSpan(v) : '—') },
      { key: 'size_cr', label: 'Size (₹ cr)', num: true, fmt: (v) => nf(v, 1) },
      { key: 'pct_equity', label: '% of equity', num: true, fmt: (v) => (ok(v) ? nf(v) + '%' : '—') },
      { key: 'notice', label: 'Notice', sort: false, fmt: (v) => (v ? ext(v, 'PDF ↗', 'Exchange notice') : '—') },
    ];
  }

  // ---------------------------------------------------------------- M&A
  const CAT_CLS = { 'Open offer': 'ca-hot', Delisting: 'ca-hot', 'Merger / scheme': 'ca-tender', Acquisition: 'ca-om', Divestment: 'ca-up', Buyback: 'ca-tender' };
  function maCols() {
    return [
      { key: 'at', label: 'Filed', fmt: (v, r) => ds(r.date) },
      { key: 'name', label: 'Company', wrap: true, fmt: (v, r) => frag(el('strong', 'ca-co', v), r.symbol ? ' ' : null, r.symbol ? el('span', 'tag ca-sym', r.symbol) : null) },
      { key: 'cat', label: 'Type', fmt: (v) => el('span', 'badge ' + (CAT_CLS[v] || ''), v) },
      { key: 'title', label: 'What was filed', wrap: true, sort: false, fmt: (v, r) => frag(el('span', 'ca-what', v), r.meet ? el('span', 'note', ` · board meets ${ds(r.meet)}`) : null) },
      { key: 'cmp', label: 'NSE close', num: true, fmt: closeCell },
      { key: 'links', label: 'Filing', sort: false, fmt: (v, r) => {
        const f = frag(); (v || []).forEach((l, i) => { if (i) f.append(' · '); f.append(ext(l.u, (r.src === 'sebi' ? 'SEBI' : l.x ? 'XBRL' : 'PDF') + ' ↗')); }); return f;
      } },
    ];
  }

  // ---------------------------------------------------------------- paint
  function paint() {
    ['bb', 'ofs', 'ma'].forEach((v) => { $('#ca-v-' + v).hidden = v !== view; });
    const bb = (P.buybacks || []).filter((r) => !bbType || r.type === bbType);
    const bbLive = bb.filter((r) => r.status !== 'closed'), bbPast = bb.filter((r) => r.status === 'closed');
    T.bbLive.set(bbLive); T.bbPast.set(bbPast);
    $('#ca-n-bb').textContent = `${bbLive.length} buyback${bbLive.length === 1 ? '' : 's'}`;
    $('#ca-n-bbp').textContent = `${bbPast.length} in the last 90 days`;

    const of = P.ofs || [], ofLive = of.filter((r) => r.status !== 'closed'), ofPast = of.filter((r) => r.status === 'closed');
    T.ofLive.set(ofLive); T.ofPast.set(ofPast);
    $('#ca-n-ofs').textContent = ofLive.length ? `${ofLive.length} offer${ofLive.length === 1 ? '' : 's'}` : '';
    $('#ca-n-ofsp').textContent = `${ofPast.length} in the last 90 days`;

    const cut = maDays ? new Date(Date.parse(today) - maDays * 864e5).toISOString().slice(0, 10) : '';
    const ma = (P.ma || []).filter((r) => (!maCat || r.cat === maCat) && (!cut || (r.date || '') >= cut));
    T.ma.set(ma);
    $('#ca-n-ma').textContent = `${ma.length} filing${ma.length === 1 ? '' : 's'}`;
  }

  function header() {
    const B = P.buybacks || [], O = P.ofs || [], M = P.ma || [];
    const tender = B.filter((r) => r.type === 'Tender offer' && r.status !== 'closed' && ok(r.premium));
    const best = tender.slice().sort((a, b) => b.premium - a.premium)[0];
    const rec = B.filter((r) => r.type === 'Tender offer' && r.record && r.record >= today).sort((a, b) => a.record.localeCompare(b.record));
    const om = B.filter((r) => r.type === 'Open market' && r.status === 'open');
    const ofl = O.filter((r) => r.status !== 'closed');
    const wk = new Date(Date.parse(today) - 7 * 864e5).toISOString().slice(0, 10);
    const ma7 = M.filter((r) => (r.date || '') >= wk), oo = ma7.filter((r) => r.cat === 'Open offer' || r.cat === 'Delisting').length;
    kpis($('#ca-kpis'), [
      { k: 'Best tender-offer premium', v: best ? F.pct(best.premium, 1) : '—', s: best ? `${best.name} · ₹${nf(best.price)} vs ₹${nf(best.cmp)}` : 'no open or upcoming tender offer', cls: best ? signCls(best.premium) : '' },
      { k: 'Next record date', v: rec[0] ? ds(rec[0].record) : '—', s: rec[0] ? `${rec[0].name}${rec[0].buy_by ? ' · buy by ' + ds(rec[0].buy_by) : ''}` : 'none announced', href: '#corpact' },
      { k: 'Open-market buybacks running', v: F.int(om.length), s: om.length ? 'companies buying on the exchange' : '' },
      { k: 'OFS bidding now / upcoming', v: F.int(ofl.length), s: ofl[0] ? `${ofl[0].name} · floor ₹${nf(ofl[0].floor)}` : 'none announced' },
      { k: 'M&A filings, last 7 days', v: F.int(ma7.length), s: oo ? `${oo} open offer / delisting` : 'mergers, acquisitions, schemes' },
    ]);
    const u = new Date(P.updated);
    const fmt = u.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' });
    $('#ca-updated').textContent = `Updated ${fmt} IST` + (P.prices_on ? ` · NSE closing prices of ${F.day(P.prices_on)}` : '') + ' · rebuilt every night, plus during the day for new filings'
      + ((P.warnings || []).length ? ` · ⚠ ${P.warnings.join('; ')}` : '');
  }

  async function start() {
    if (started) return; started = true;
    const t = Math.floor(Date.now() / 600000);
    try {
      const r = await fetch(RAW + 'corpact.json?t=' + t, { cache: 'no-store' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      P = await r.json();
    } catch (e) { $('#ca-updated').textContent = 'Data is not available right now. Try again later.'; started = false; return; }
    T.bbLive = makeTable($('#ca-t-bb'), bbCols(false), { sort: { key: 'premium', dir: -1 }, empty: 'No buyback is open or announced right now.' });
    T.bbPast = makeTable($('#ca-t-bbp'), bbCols(true), { sort: { key: 'close', dir: -1 }, empty: 'None in the last 90 days.' });
    T.ofLive = makeTable($('#ca-t-ofs'), ofsCols(false), { sort: { key: 'non_retail', dir: 1 }, empty: 'No OFS is open or announced right now. OFS are usually announced only a day before they open, after market hours.' });
    T.ofPast = makeTable($('#ca-t-ofsp'), ofsCols(true), { sort: { key: 'non_retail', dir: -1 }, empty: 'None in the last 90 days.' });
    T.ma = makeTable($('#ca-t-ma'), maCols(), { sort: { key: 'at', dir: -1 }, empty: 'No filing of this kind in this period.' });
    const q = new URLSearchParams(location.hash.split('?')[1] || ''), qv = q.get('v');   // #corpact?v=ofs|ma opens that section
    if (['bb', 'ofs', 'ma'].includes(qv)) { view = qv; document.querySelectorAll('#ca-view button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.v === qv ? 'true' : 'false')); }
    seg('ca-view', (v) => { view = v; paint(); });
    seg('ca-bbtype', (v) => { bbType = v; paint(); });
    seg('ca-macat', (v) => { maCat = v; paint(); });
    seg('ca-madays', (v) => { maDays = +v; paint(); });
    header(); paint();
  }
  const check = () => { if (location.hash.split(/[/?]/)[0] === '#corpact') start(); };
  addEventListener('hashchange', check);
  document.addEventListener('mp:ready', check);
  check();
})();
