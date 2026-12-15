#!/usr/bin/env python3
"""Economy page data: data/econ.json. Stdlib only; run daily by .github/workflows/econ-data.yml.

Sources (all free, no key):
  New York Fed (Fed target range), BLS (US CPI, jobs), US Treasury (yields), BEA via DBnomics (GDP, core PCE),
    Yahoo Finance (USD/INR), IMF via DBnomics + MoSPI press releases kept in econ_events.json (India CPI).
  MOSPI API (api.mospi.gov.in): India IIP (industrial production) growth, WPI.
  scripts/econ_events.json (hand-maintained): RBI repo decisions and the RBI / FOMC meeting schedules.
Each series is optional: one that fails or comes back stale is left out (the page shows what it has).
"""
import csv, datetime as dt, io, json, os, sys, time, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "data", "econ.json")
EVENTS = os.path.join(ROOT, "scripts", "econ_events.json")
UA = {"User-Agent": "Mozilla/5.0 (marketpulse econ data)"}


def get(url, tries=3, timeout=40):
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


def dbn(sid):
    """DBnomics series (public mirror of BEA, Fed, IMF...) -> [(YYYY-MM-01, v)]; quarterly periods map to their first month."""
    j = json.loads(get(f"https://api.db.nomics.world/v22/series/{sid}?observations=1&format=json"))
    d = j["series"]["docs"][0]
    out = []
    for p, v in zip(d["period"], d["value"]):
        if v in (None, "NA") or v != v:
            continue
        if "-Q" in p:
            y, q = p.split("-Q"); p = f"{y}-{(int(q) - 1) * 3 + 1:02d}"
        out.append((p[:7] + "-01", float(v)))
    if not out:
        raise ValueError(f"{sid}: empty")
    return out


def bls_get(ids):
    """BLS public API v1 (no key; 25 queries a day, 10 years each): monthly values since 1998."""
    out = {i: {} for i in ids}
    y1 = dt.date.today().year
    for a in range(1998, y1 + 1, 10):
        body = json.dumps({"seriesid": ids, "startyear": str(a), "endyear": str(min(a + 9, y1))}).encode()
        req = urllib.request.Request("https://api.bls.gov/publicAPI/v1/timeseries/data/", data=body, headers={**UA, "Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=60) as r:
            j = json.load(r)
        if j.get("status") != "REQUEST_SUCCEEDED":
            raise RuntimeError(f"BLS: {j.get('status')} {j.get('message')}")
        for s in j["Results"]["series"]:
            for x in s["data"]:
                if x["period"].startswith("M") and x["period"] != "M13" and x["value"] not in ("-", ""):
                    out[s["seriesID"]][f"{x['year']}-{x['period'][1:]}-01"] = float(x["value"])
        print(f"  BLS {a}-{min(a + 9, y1)} ok", flush=True)
    return {i: sorted(v.items()) for i, v in out.items()}


def treasury():
    """US Treasury daily par yield curve CSVs (one per year since 2000) -> monthly averages per tenor."""
    acc = {}
    for y in range(2000, dt.date.today().year + 1):
        t = get(f"https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/{y}/all"
                f"?type=daily_treasury_yield_curve&field_tdr_date_value={y}&page&_format=csv")
        rows = list(csv.reader(io.StringIO(t)))
        head = rows[0]
        for r in rows[1:]:
            m, d, yy = r[0].split("/")
            key = f"{yy}-{m}-01"
            for col in ("10 Yr", "2 Yr"):
                if col in head:
                    v = r[head.index(col)]
                    if v:
                        acc.setdefault(col, {}).setdefault(key, []).append(float(v))
    return {c: sorted((k, round(sum(v) / len(v), 2)) for k, v in m.items()) for c, m in acc.items()}


def yahoo_inr():
    j = json.loads(get("https://query1.finance.yahoo.com/v8/finance/chart/INR=X?range=max&interval=1mo"))
    r = j["chart"]["result"][0]
    out = {}
    for ts, c in zip(r["timestamp"], r["indicators"]["quote"][0]["close"]):
        if c:
            out[dt.datetime.utcfromtimestamp(ts).strftime("%Y-%m-01")] = round(c, 3)
    return sorted(out.items())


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

    # ---- United States (official sources; FRED's CSV download refuses scripts)
    FEDURL = "https://www.newyorkfed.org/markets/reference-rates/effr"
    def fed_daily():   # [(day, lower, upper)] from the New York Fed's EFFR records (since March 2016)
        j = json.loads(get(f"https://markets.newyorkfed.org/api/rates/unsecured/effr/search.json?startDate=2016-03-01&endDate={dt.date.today()}"))
        return sorted((r["effectiveDate"], float(r["targetRateFrom"]), float(r["targetRateTo"])) for r in j["refRates"] if r.get("targetRateTo") is not None)
    try:
        FD = fed_daily()
    except Exception as e:
        FD = []
        warn.append(f"fed: {type(e).__name__}: {str(e)[:120]}")
    def fed_upper():
        old = []
        try:   # before March 2016: monthly effective rate (Fed H.15 via DBnomics)
            old = [p for p in dbn("FED/H15/RIFSPFF_N.M") if p[0] < "2016-03-01"]
        except Exception as e:
            warn.append(f"fed history: {type(e).__name__}")
        return old + monthly([(d, h) for d, _, h in FD])
    put("us_fed", fed_upper, "Fed funds target (upper bound), %", FEDURL, 60)

    BLSURL = "https://www.bls.gov/"
    bls = {}
    try:
        bls = bls_get(["CUSR0000SA0", "CUSR0000SA0L1E", "LNS14000000", "CES0000000001"])
    except Exception as e:
        warn.append(f"bls: {type(e).__name__}: {str(e)[:120]}")
    put("us_cpi", lambda: yoy(bls["CUSR0000SA0"]), "US CPI inflation, % y/y", BLSURL + "cpi/", 120)
    put("us_core_cpi", lambda: yoy(bls["CUSR0000SA0L1E"]), "US core CPI, % y/y", BLSURL + "cpi/", 120)
    put("us_unemp", lambda: bls["LNS14000000"], "US unemployment rate, %", BLSURL + "cps/", 120)
    put("us_payrolls", lambda: diff(bls["CES0000000001"]), "US payrolls, change in thousands", BLSURL + "ces/", 120)
    put("us_core_pce", lambda: yoy(dbn("BEA/NIPA-T20804/DPCCRG-M")), "US core PCE, % y/y (Fed's target measure)", "https://www.bea.gov/data/personal-consumption-expenditures-price-index-excluding-food-and-energy", 150)
    put("us_gdp", lambda: dbn("BEA/NIPA-T10101/A191RL-Q"), "US real GDP growth, % q/q annualised", "https://www.bea.gov/data/gdp/gross-domestic-product", 240)
    try:
        TY = treasury()
    except Exception as e:
        TY = {}
        warn.append(f"treasury: {type(e).__name__}: {str(e)[:120]}")
    TURL = "https://home.treasury.gov/resource-center/data-chart-center/interest-rates"
    put("us_10y", lambda: TY["10 Yr"], "US 10-year Treasury yield, % (monthly average)", TURL, 30)
    put("us_2y", lambda: TY["2 Yr"], "US 2-year Treasury yield, % (monthly average)", TURL, 30)
    # ---- India
    put("inr", yahoo_inr, "Rupees per US dollar (month end)", "https://finance.yahoo.com/quote/INR=X/", 30)
    def in_cpi():
        old = []
        try:   # IMF IFS via DBnomics, to mid-2025 (base 2012)
            old = dbn("IMF/IFS/M.IN.PCPI_PC_CP_A_PT")
        except Exception as e:
            warn.append(f"india cpi history: {type(e).__name__}")
        man = {k: v for k, v in E.get("in_cpi", {}).items() if not k.startswith("_")}
        return sorted({**dict((d, round(v, 2)) for d, v in old), **man}.items())
    put("in_cpi", in_cpi, "India CPI inflation, % y/y", "https://www.mospi.gov.in/", 75)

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
    def at(day):   # target range (lower, upper) in force at the end of `day` (New York Fed records)
        v = [p for p in FD if p[0] <= day]
        return (v[-1][1], v[-1][2]) if v else (None, None)
    daily = FD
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
