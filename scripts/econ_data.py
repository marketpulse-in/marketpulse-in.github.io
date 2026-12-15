#!/usr/bin/env python3
"""Economy page data: data/econ.json. Stdlib only; run daily by .github/workflows/econ-data.yml.

Sources (all free, no key):
  FRED (St. Louis Fed) CSV downloads: US policy rate, inflation, jobs, growth, yields; USD/INR; India 10-year yield and CPI
    (OECD series on FRED).
  MOSPI API (api.mospi.gov.in): India IIP (industrial production) growth, WPI.
  scripts/econ_events.json (hand-maintained): RBI repo decisions and the RBI / FOMC meeting schedules.
Each series is optional: one that fails or comes back stale is left out (the page shows what it has).
"""
import csv, datetime as dt, io, json, os, sys, time, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "data", "econ.json")
EVENTS = os.path.join(ROOT, "scripts", "econ_events.json")
UA = {"User-Agent": "Mozilla/5.0 (marketpulse econ data)"}


def get(url, tries=2, timeout=25):
    for i in range(tries):
        t0 = time.time()
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=timeout) as r:
                b = r.read().decode("utf-8", "replace")
            print(f"  GET {url[:90]} {len(b)} B {time.time() - t0:.1f}s", flush=True)
            return b
        except Exception as e:
            err = e
            print(f"  GET {url[:90]} failed after {time.time() - t0:.1f}s: {type(e).__name__}: {str(e)[:80]}", flush=True)
            time.sleep(2)
    raise err


def fred(sid, start="1999-01-01"):
    """[(YYYY-MM-DD, float)] from FRED's CSV download (missing values '.' dropped)."""
    t = get(f"https://fred.stlouisfed.org/graph/fredgraph.csv?id={sid}&cosd={start}")
    rows = list(csv.reader(io.StringIO(t)))
    out = []
    for r in rows[1:]:
        if len(r) >= 2 and r[1] not in (".", ""):
            try:
                out.append((r[0], float(r[1])))
            except ValueError:
                pass
    if not out:
        raise ValueError(f"{sid}: no rows")
    return out


def monthly(pts):
    """Last value per month -> [(YYYY-MM-01, v)]."""
    m = {}
    for d, v in pts:
        m[d[:7] + "-01"] = v
    return sorted(m.items())


def yoy(pts):
    """Year-on-year % change of a monthly index."""
    by = dict(pts)
    out = []
    for d, v in pts:
        p = by.get(f"{int(d[:4]) - 1}{d[4:]}")
        if p:
            out.append((d, round((v / p - 1) * 100, 2)))
    return out


def diff(pts, scale=1.0):
    return [(d, round((v - p) * scale, 1)) for (d, v), (_, p) in zip(pts[1:], pts)]


def fresh(pts, days):
    return pts and (dt.date.today() - dt.date.fromisoformat(pts[-1][0])).days <= days


def mospi(path):
    """All pages of a MOSPI API query."""
    rows, page = [], 1
    while True:
        j = json.loads(get(f"https://api.mospi.gov.in/api/{path}&Format=JSON&limit=100&page={page}"))
        rows += j.get("data") or []
        tp = ((j.get("meta_data") or {}).get("totalPages")) or 1
        if page >= tp or page > 25:
            return rows
        page += 1


MON = {m: i for i, m in enumerate(["January", "February", "March", "April", "May", "June", "July", "August", "September",
                                    "October", "November", "December"], 1)}


def main():
    E = json.load(open(EVENTS))
    S, src, warn = {}, {}, []

    def put(key, fn, label, url, stale_days):
        try:
            v = fn()
            if not fresh(v, stale_days):
                warn.append(f"{key}: stale (last {v[-1][0] if v else 'none'})")
                return
            S[key] = [[d, x] for d, x in v]
            src[key] = {"label": label, "url": url}
        except Exception as e:
            warn.append(f"{key}: {type(e).__name__}: {str(e)[:120]}")

    F = lambda sid: f"https://fred.stlouisfed.org/series/{sid}"
    # ---- United States
    def fed_upper():   # target range upper bound since Dec 2008, single target before
        old = [p for p in fred("DFEDTAR", "1999-01-01") if p[0] < "2008-12-16"]
        return monthly(old + fred("DFEDTARU", "2008-12-16"))
    put("us_fed", fed_upper, "Fed funds target (upper bound), %", F("DFEDTARU"), 60)
    put("us_cpi", lambda: yoy(monthly(fred("CPIAUCSL", "1998-01-01"))), "US CPI inflation, % y/y", F("CPIAUCSL"), 120)
    put("us_core_cpi", lambda: yoy(monthly(fred("CPILFESL", "1998-01-01"))), "US core CPI, % y/y", F("CPILFESL"), 120)
    put("us_core_pce", lambda: yoy(monthly(fred("PCEPILFE", "1998-01-01"))), "US core PCE, % y/y (Fed's target measure)", F("PCEPILFE"), 150)
    put("us_unemp", lambda: monthly(fred("UNRATE")), "US unemployment rate, %", F("UNRATE"), 120)
    put("us_payrolls", lambda: diff(monthly(fred("PAYEMS", "1998-12-01"))), "US payrolls, change in thousands", F("PAYEMS"), 120)
    put("us_gdp", lambda: fred("A191RL1Q225SBEA"), "US real GDP growth, % q/q annualised", F("A191RL1Q225SBEA"), 240)
    put("us_10y", lambda: monthly(fred("DGS10")), "US 10-year Treasury yield, %", F("DGS10"), 30)
    put("us_2y", lambda: monthly(fred("DGS2")), "US 2-year Treasury yield, %", F("DGS2"), 30)
    # ---- India
    put("inr", lambda: monthly(fred("DEXINUS")), "Rupees per US dollar", F("DEXINUS"), 30)
    put("in_10y", lambda: monthly(fred("INDIRLTLT01STM")), "India 10-year government bond yield, %", F("INDIRLTLT01STM"), 150)
    for sid in ("INDCPALTT01IXOBM", "INDCPALTT01IXNBM", "INDCPIALLMINMEI"):   # OECD India CPI index (first that is current)
        put("in_cpi", lambda sid=sid: yoy(monthly(fred(sid, "1998-01-01"))), "India CPI inflation, % y/y", F(sid), 150)
        if "in_cpi" in S:
            break

    def iip():
        rows = mospi("iip/getIIPMonthly?type=General&base_year=2022-23")
        pts = sorted((f"{r['year']}-{MON[r['month']]:02d}-01", float(r["growth_rate"])) for r in rows
                     if r.get("category") == "General" and r.get("growth_rate") not in (None, ""))
        return pts
    put("in_iip", iip, "India industrial production (IIP), % y/y", "https://www.mospi.gov.in/", 120)

    def wpi():
        rows = mospi("wpi/getWpiRecords?major_group_code=1000000000")
        idx = sorted((f"{r['year']}-{MON[r['month']]:02d}-01", float(r["index_value"])) for r in rows if r.get("index_value"))
        return yoy(idx)
    put("in_wpi", wpi, "India wholesale inflation (WPI), % y/y", "https://eaindustry.nic.in/", 150)

    # ---- RBI repo (monthly step series from the decisions)
    mv = sorted(E["rbi"]["moves"], key=lambda m: m["d"])
    rep, m, cur, i = [], dt.date(2000, 1, 1), None, 0
    today = dt.date.today()
    while m <= today:
        end = (m.replace(day=28) + dt.timedelta(days=4)).replace(day=1)
        while i < len(mv) and mv[i]["d"] < end.isoformat():
            cur = mv[i]["rate"]; i += 1
        if cur is not None:
            rep.append([m.isoformat(), cur])
        m = end
    S["in_repo"] = rep
    src["in_repo"] = {"label": "RBI policy repo rate, %", "url": "https://www.rbi.org.in/scripts/annualpolicy.aspx"}

    # ---- meeting calendar with decisions
    meet = []
    hold = set(E["rbi"]["holds"])
    byd = {m["d"]: m for m in mv}
    for a, b in E["rbi"]["schedule"]:
        x = {"bank": "RBI", "start": a, "end": b}
        if b in byd:
            x.update(rate=byd[b]["rate"], bps=byd[b]["bps"])
        elif b in hold:
            x.update(bps=0, rate=next((m["rate"] for m in reversed(mv) if m["d"] < b), None))
        meet.append(x)
    try:
        daily = fred("DFEDTARU", "2025-12-01")
        lo = dict(fred("DFEDTARL", "2025-12-01"))
    except Exception as e:
        daily, lo = [], {}
        warn.append(f"fed daily: {e}")
    def at(day):   # target range in force at the end of `day`
        v = [p for p in daily if p[0] <= day]
        return (lo.get(v[-1][0]), v[-1][1]) if v else (None, None)
    for row in E["fed"]["schedule"]:
        a, b, sep = row[:3]
        x = {"bank": "Fed", "start": a, "end": b, "sep": sep}
        if len(row) > 3:
            x["note"] = row[3]
        nxt = (dt.date.fromisoformat(b) + dt.timedelta(days=1)).isoformat()
        if daily and daily[-1][0] >= nxt and len(row) <= 3:
            l0, h0 = at((dt.date.fromisoformat(a) - dt.timedelta(days=1)).isoformat())
            l1, h1 = at(nxt)
            if h0 is not None and h1 is not None:
                x.update(lo=l1, hi=h1, bps=round((h1 - h0) * 100))
        meet.append(x)
    meet.sort(key=lambda x: x["end"])

    out = {"updated": dt.datetime.now(dt.timezone(dt.timedelta(hours=5, minutes=30))).isoformat(timespec="minutes"),
           "series": S, "src": src, "meetings": meet,
           "rbi": E["rbi"]["latest"], "fed": E["fed"]["latest"],
           "notes": {"rbi": E["rbi"]["schedule_note"], "fed": E["fed"]["schedule_note"]}, "warnings": warn}
    if len(S) < 6:
        sys.exit(f"econ: only {len(S)} series ({warn}); not writing")
    json.dump(out, open(OUT, "w"), separators=(",", ":"))
    print(f"OK econ: {len(S)} series, {len(meet)} meetings -> {OUT}")
    for w in warn:
        print("WARN", w)
    for k, v in S.items():
        print(f"  {k:12s} {v[-1]}  ({len(v)} pts)")


if __name__ == "__main__":
    main()
