#!/usr/bin/env python3
"""Earnings growth by index and sector, for the "Earnings growth" card on the Sector rotation page (assets/earnings.js).

  python3 -I scripts/earnings.py HOLD_DIR      # HOLD_DIR = checkout of the `hold` branch (f/<SYMBOL>.json from hold_data.py)

Indices: Nifty 50, Nifty 100, Nifty Midcap 150, Nifty Smallcap 250 (current NSE constituent lists, with NSE's
Industry column as the sector). Figures: Screener quarterly results already saved by hold_data.py ("Sales", or
"Revenue" for banks/lenders, and "Net Profit"), consolidated where filed.

Growth is year on year and like for like: for quarter Q, sum of Q over sum of the same quarter a year earlier,
across members that have both quarters on the same basis (consolidated vs standalone "(S)"). Profit growth is
left blank when the year-ago sum is zero or negative. TTM = last four quarters vs the four before.
Membership is today's list applied to every quarter (survivorship: past quarters use current members).

Writes HOLD_DIR/earnings.json
  {asof, idx:{key:{name, n, q:[labels], sales:{yoy:[...], med:[...], up:[...], cov:[...]}, profit:{...},
               ttm:{sales, profit}, latest, sectors:[{name, n, sales:{yoy:[...], ttm}, profit:{...}, w}],
               cos:[[sym, name, sector, latest label, sales yoy, profit yoy, sales Q, profit Q, profit Q-4, one-off 0/1]],
               oneoff:[[sym, quarter]], members:[[sym, name, industry]]}}}
  profit.adj = aggregate profit YoY leaving out company-quarters flagged as one-offs: Other Income above 3x the
  company's median |Other Income| and above half of |PBT| (demerger gains, stake sales, big write-offs).
"""
import csv, datetime as dt, io, json, os, re, statistics, sys, time, urllib.request

HOLD = sys.argv[1] if len(sys.argv) > 1 else "hold"
OUT = os.path.join(HOLD, "earnings.json")
IST = dt.timezone(dt.timedelta(hours=5, minutes=30))
INDICES = (("n50", "Nifty 50", "nifty50"), ("n100", "Nifty 100", "nifty100"),
           ("mid", "Midcap 150", "niftymidcap150"), ("small", "Smallcap 250", "niftysmallcap250"))
MONTHS = {m: i + 1 for i, m in enumerate("Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split())}
NQ = 9          # quarters of YoY history to show


def members(slug, old):
    url = f"https://archives.nseindia.com/content/indices/ind_{slug}list.csv"
    for k in range(4):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
            rows = csv.DictReader(io.StringIO(urllib.request.urlopen(req, timeout=30).read().decode("utf-8", "replace")))
            out = []
            for r in rows:
                r = {(a or "").strip().upper(): (b or "").strip() for a, b in r.items()}
                if r.get("SYMBOL"): out.append([r["SYMBOL"], r.get("COMPANY NAME", ""), r.get("INDUSTRY", "") or "Other"])
            if len(out) >= 40: return out
        except Exception as e:
            print("WARN list", slug, e)
        time.sleep(3 * (k + 1))
    return old                     # keep the last good list when NSE refuses


def qkey(label):
    m = re.match(r"([A-Z][a-z]{2})\s+(\d{4})", label or "")
    return (int(m.group(2)), MONTHS[m.group(1)]) if m and m.group(1) in MONTHS else None


def qlabel(k):
    return f"{list(MONTHS)[k[1] - 1]} {k[0]}"


def series(sym):
    """{(year, month): (sales, profit, standalone?)} from the saved quarterly results."""
    try: d = json.load(open(os.path.join(HOLD, "f", sym + ".json")))
    except Exception: return None
    q = (d.get("t") or {}).get("quarters")
    if not q: return None
    rows = {r[0]: r[1] for r in q.get("r", [])}
    sales = rows.get("Sales") or rows.get("Revenue")
    profit = rows.get("Net Profit")
    if not sales or not profit: return None
    oi, pbt = rows.get("Other Income") or [], rows.get("Profit before tax") or []
    base = [abs(x) for x in oi if x is not None]
    typical = statistics.median(base) if base else 0
    out = {}
    for i, h in enumerate(q.get("h", [])):
        k = qkey(h)
        if not k or i >= len(sales) or i >= len(profit): continue
        o = oi[i] if i < len(oi) else None
        b = pbt[i] if i < len(pbt) else None
        # one-off: other income (or a write-off booked there) far above the company's normal level and over half of PBT
        odd = o is not None and b is not None and abs(o) > 3 * max(typical, 1) and abs(o) > 0.5 * max(abs(b), 1)
        out[k] = (sales[i], profit[i], "(S)" in h, odd)
    return out


def prev(k, n=4):
    y, m = k
    m -= 3 * n
    while m <= 0: m += 12; y -= 1
    return (y, m)


def yoy(cur, base):
    return round((cur / base - 1) * 100, 1) if base and base > 0 and cur is not None else None


def pair(s, k, i, clean=False):
    a, b = s.get(k), s.get(prev(k))
    if not a or not b or a[2] != b[2] or a[i] is None or b[i] is None: return None
    if clean and (a[3] or b[3]): return None
    return a[i], b[i]


def agg(data, syms, keys, i):
    """Aggregate YoY (reported, and without one-off quarters), median company YoY, % of companies up, coverage."""
    out = {"yoy": [], "adj": [], "med": [], "up": [], "cov": []}
    for k in keys:
        cur = base = ac = ab = 0.0; one = []; n = 0
        for s in syms:
            p = pair(data[s], k, i) if data.get(s) else None
            if not p: continue
            n += 1; cur += p[0]; base += p[1]
            if pair(data[s], k, i, True): ac += p[0]; ab += p[1]
            if p[1] > 0: one.append((p[0] / p[1] - 1) * 100)
        out["yoy"].append(yoy(cur, base) if n else None)
        out["adj"].append(yoy(ac, ab) if n else None)
        out["med"].append(round(statistics.median(one), 1) if one else None)
        out["up"].append(round(100 * sum(1 for x in one if x > 0) / len(one)) if one else None)
        out["cov"].append(n)
    if i == 0: del out["adj"]          # one-offs are a profit issue
    return out


def ttm(data, syms, k, i, clean=False):
    cur = base = 0.0; n = 0
    for s in syms:
        d = data.get(s)
        if not d: continue
        ks = [prev(k, j) for j in range(8)]
        if not all(x in d and d[x][i] is not None for x in ks): continue
        if len({d[x][2] for x in ks}) > 1: continue
        if clean and any(d[x][3] for x in ks): continue
        cur += sum(d[x][i] for x in ks[:4]); base += sum(d[x][i] for x in ks[4:]); n += 1
    return yoy(cur, base) if n else None


def main():
    try: old = json.load(open(OUT))
    except Exception: old = {}
    res = {"asof": dt.datetime.now(IST).strftime("%Y-%m-%d %H:%M IST"), "idx": {}}
    cache = {}
    for key, name, slug in INDICES:
        mem = members(slug, ((old.get("idx") or {}).get(key) or {}).get("members") or [])
        if not mem: print("WARN no members for", name); continue
        syms = [m[0] for m in mem]
        for s in syms:
            if s not in cache: cache[s] = series(s)
        data = {s: cache[s] for s in syms}
        # latest quarter = newest one at least a third of members have reported (results season fills in)
        cnt = {}
        for s in syms:
            for k in (data[s] or {}):
                if pair(data[s], k, 0): cnt[k] = cnt.get(k, 0) + 1
        ready = sorted(k for k, c in cnt.items() if c >= len(syms) / 3)
        if not ready: continue
        latest = ready[-1]
        keys = [prev(latest, j) for j in range(NQ - 1, -1, -1)]
        sect = {}
        for s, nm, ind in mem: sect.setdefault(ind, []).append(s)
        tot_p = sum(max(0, data[s][latest][1]) for s in syms if data[s] and latest in data[s] and data[s][latest][1] is not None) or 1
        sectors = []
        for ind, ss in sorted(sect.items()):
            pq = sum(max(0, data[s][latest][1]) for s in ss if data[s] and latest in data[s] and data[s][latest][1] is not None)
            sectors.append({"name": ind, "n": len(ss),
                            "sales": dict(agg(data, ss, keys, 0), ttm=ttm(data, ss, latest, 0)),
                            "profit": dict(agg(data, ss, keys, 1), ttm=ttm(data, ss, latest, 1), ttm_adj=ttm(data, ss, latest, 1, True)),
                            "w": round(100 * pq / tot_p, 1)})
        cos, oneoffs = [], []
        for s, nm, ind in mem:
            d = data[s]
            for k in keys:
                if d and k in d and d[k][3]: oneoffs.append([s, qlabel(k)])
            k = (latest if latest in d else max(d)) if d else None
            if not k or k < prev(latest, 2):     # nothing recent (suspended, merged, new listing without history)
                cos.append([s, nm, ind, None, None, None, None, None, None, 0]); continue
            ps, pp = pair(d, k, 0), pair(d, k, 1)
            cos.append([s, nm, ind, qlabel(k), yoy(*ps) if ps else None, yoy(*pp) if pp else None,
                        d[k][0], d[k][1], pp[1] if pp else None, int(d[k][3] or bool(d.get(prev(k)) and d[prev(k)][3]))])
        res["idx"][key] = {"name": name, "n": len(syms), "q": [qlabel(k) for k in keys], "latest": qlabel(latest),
                           "sales": agg(data, syms, keys, 0), "profit": agg(data, syms, keys, 1),
                           "ttm": {"sales": ttm(data, syms, latest, 0), "profit": ttm(data, syms, latest, 1), "profit_adj": ttm(data, syms, latest, 1, True)},
                           "oneoff": oneoffs,
                           "sectors": sectors, "cos": cos, "members": mem}
        x = res["idx"][key]
        print(f"{name}: {qlabel(latest)} sales {x['sales']['yoy'][-1]}% profit {x['profit']['yoy'][-1]}% (ex one-offs {x['profit']['adj'][-1]}%) "
              f"({x['sales']['cov'][-1]}/{len(syms)} reported), TTM sales {x['ttm']['sales']}% profit {x['ttm']['profit']}%")
    if not res["idx"]: print("no data; keeping old file"); return
    json.dump(res, open(OUT, "w"), separators=(",", ":"))


if __name__ == "__main__":
    main()
