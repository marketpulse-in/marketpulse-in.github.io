#!/usr/bin/env python3
"""Mutual fund holdings per stock, for the "Mutual funds" tab of the stock popup (assets/chart.js).

  python3 -I scripts/mf_holdings.py FD_DIR PERIOD OUT_DIR

FD_DIR  = checkout of github.com/subscriptionmanager26-png/fund-disclosures (MIT) after its own
          `npm run fetch -- --type=monthly --period=PERIOD` and `npm run parse:amc -- --type=monthly --period=PERIOD`.
          Those download each AMC's SEBI-mandated monthly portfolio disclosure straight from the AMC's website
          and parse it into data/parsed/monthly/<key>/<amc>/<scheme>/portfolio.json.
PERIOD  = YYYY-MM (the month-end the portfolios are as of)
OUT_DIR = checkout of the `mf` branch (may be empty)

Unlike the exchange shareholding pattern (only holders above 1% are named), this lists EVERY scheme that
holds the stock. Equity rows are kept when their ISIN is on NSE's main-board or SME list; derivative rows
(futures / short positions) are dropped.

Writes OUT_DIR/m/<SYMBOL>.json  {s, asof, prev, rows:[[scheme, amc, quantity, pct_of_scheme_nav, prev_quantity|null]]}
       OUT_DIR/index.json       {asof, prev, stocks, schemes, amcs:[[id, name, schemes]], missing:[[id, name]]}
A month's run only replaces OUT_DIR when it covers at least MF_MIN_AMCS AMCs (default 20), so a bad fetch
never wipes good data. The previous month's quantities are kept for the "change" column.
"""
import csv, datetime as dt, glob, io, json, os, re, shutil, sys, urllib.request

FD, PERIOD, OUT = sys.argv[1], sys.argv[2], sys.argv[3]
MIN_AMCS = int(os.environ.get("MF_MIN_AMCS", "20"))


def nse_isins():
    m = {}
    for u in ("https://archives.nseindia.com/content/equities/EQUITY_L.csv",
              "https://archives.nseindia.com/emerge/corporates/content/SME_EQUITY_L.csv"):
        try:
            req = urllib.request.Request(u, headers={"User-Agent": "Mozilla/5.0"})
            for r in csv.DictReader(io.StringIO(urllib.request.urlopen(req, timeout=30).read().decode("utf-8", "replace"))):
                r = {(a or "").strip().upper(): (b or "").strip() for a, b in r.items()}
                isin = r.get("ISIN NUMBER") or r.get("ISIN")
                if isin and r.get("SYMBOL"): m[isin.upper()] = r["SYMBOL"]
        except Exception as e:
            print("WARN list", u, e)
    return m


def num(v):
    if v is None: return None
    s = re.sub(r"[^\d.\-]", "", str(v))
    try: return float(s) if s not in ("", "-", ".") else None
    except ValueError: return None


def is_derivative(h):
    blob = " ".join(str(h.get(k) or "") for k in ("asset_class", "section", "instrument", "position_side")).lower()
    return any(w in blob for w in ("future", "deriv", "short", " option", "hedge"))


def main():
    isin2sym = nse_isins()
    if len(isin2sym) < 1000: sys.exit(f"NSE ISIN list too small ({len(isin2sym)}); not publishing")
    reg = json.load(open(os.path.join(FD, "registry", "amcs.json")))
    amcs = reg if isinstance(reg, list) else reg.get("amcs", list(reg.values()))
    amc_name = {a["id"]: a.get("name") or a["id"] for a in amcs if isinstance(a, dict) and a.get("id")}
    files = glob.glob(os.path.join(FD, "data", "parsed", "monthly", PERIOD + "*", "*", "*", "portfolio.json"))
    print(f"{len(files)} scheme files for {PERIOD}")
    by_sym, scheme_count, asof_seen = {}, {}, {}
    for f in files:
        try: d = json.load(open(f))
        except Exception as e: print("WARN", f, e); continue
        meta = d.get("meta") or {}
        amc = meta.get("amc_id") or f.split(os.sep)[-3]
        scheme = (meta.get("scheme_name") or meta.get("shortcode") or f.split(os.sep)[-2]).strip()
        got = False
        tot = sum(abs(num(h.get("pct_nav")) or 0) for h in d.get("holdings") or [])
        scale = 100.0 if 0 < tot <= 1.5 else 1.0     # some packs give % of NAV as fractions (whole scheme sums to ~1)
        for h in d.get("holdings") or []:
            isin = (h.get("isin") or "").strip().upper()
            sym = isin2sym.get(isin)
            if not sym or is_derivative(h): continue
            q = num(h.get("quantity"))
            if not q or q <= 0: continue
            p = num(h.get("pct_nav"))
            if p is not None: p *= scale
            key = (scheme, amc)
            row = by_sym.setdefault(sym, {}).get(key)
            if row: row[0] += q; row[1] = (row[1] or 0) + (p or 0)
            else: by_sym[sym][key] = [q, p]
            got = True
        if got:
            scheme_count[amc] = scheme_count.get(amc, 0) + 1
            if meta.get("as_of"): asof_seen[meta["as_of"]] = asof_seen.get(meta["as_of"], 0) + 1
    covered = sorted(scheme_count)
    print(f"stocks {len(by_sym)}, AMCs with equity holdings {len(covered)}")
    if len(covered) < MIN_AMCS: sys.exit(f"only {len(covered)} AMCs parsed (need {MIN_AMCS}); keeping the published data")

    asof = max(asof_seen, key=asof_seen.get) if asof_seen else PERIOD
    old_idx = {}
    try: old_idx = json.load(open(os.path.join(OUT, "index.json")))
    except Exception: pass
    same_month = (old_idx.get("asof") or "")[:7] == asof[:7]
    prev_label = old_idx.get("prev") if same_month else old_idx.get("asof")
    prev_q = {}
    for f in glob.glob(os.path.join(OUT, "m", "*.json")):
        try: j = json.load(open(f))
        except Exception: continue
        s = j.get("s")
        if same_month:   # re-run of the same month: carry the earlier month's quantities forward unchanged
            prev_q[s] = {(r[0], r[1]): r[4] for r in j.get("rows", []) if r[4] is not None}
        else:
            prev_q[s] = {(r[0], r[1]): r[2] for r in j.get("rows", [])}

    tmp = OUT + ".new"
    shutil.rmtree(tmp, ignore_errors=True); os.makedirs(os.path.join(tmp, "m"))
    for sym, rows in by_sym.items():
        pq = prev_q.get(sym, {})
        out = [[sc, am, int(round(q)), round(p, 3) if p is not None else None, int(pq[(sc, am)]) if (sc, am) in pq and pq[(sc, am)] is not None else (0 if pq else None)]
               for (sc, am), (q, p) in rows.items()]
        out.sort(key=lambda r: -r[2])
        json.dump({"s": sym, "asof": asof, "prev": prev_label, "rows": out}, open(os.path.join(tmp, "m", sym + ".json"), "w"),
                  separators=(",", ":"), ensure_ascii=False)
    # stocks that MFs sold out of entirely this month: keep a row set showing the exits
    for sym, pq in prev_q.items():
        if sym in by_sym or not pq: continue
        out = [[sc, am, 0, None, int(q)] for (sc, am), q in pq.items() if q]
        if out:
            json.dump({"s": sym, "asof": asof, "prev": prev_label, "rows": sorted(out, key=lambda r: -r[4])},
                      open(os.path.join(tmp, "m", sym + ".json"), "w"), separators=(",", ":"), ensure_ascii=False)
    missing = sorted((i, n) for i, n in amc_name.items() if i not in scheme_count)
    json.dump({"asof": asof, "prev": prev_label, "built": dt.datetime.utcnow().strftime("%Y-%m-%dT%H:%MZ"),
               "stocks": len(by_sym), "schemes": sum(scheme_count.values()),
               "amcs": [[i, amc_name.get(i, i), scheme_count[i]] for i in covered], "missing": [list(x) for x in missing],
               "source": "AMC monthly portfolio disclosures, fetched and parsed with github.com/subscriptionmanager26-png/fund-disclosures (MIT)"},
              open(os.path.join(tmp, "index.json"), "w"), separators=(",", ":"), ensure_ascii=False)
    for name in ("m", "index.json"):
        p = os.path.join(OUT, name)
        if os.path.isdir(p): shutil.rmtree(p)
        elif os.path.exists(p): os.remove(p)
        shutil.move(os.path.join(tmp, name), p)
    shutil.rmtree(tmp, ignore_errors=True)
    print(f"published {asof}: {len(by_sym)} stocks, {sum(scheme_count.values())} schemes, {len(covered)} AMCs; missing {len(missing)}")


if __name__ == "__main__":
    main()
