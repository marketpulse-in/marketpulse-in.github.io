#!/usr/bin/env python3
"""Build data/live.json: intraday snapshot for the MarketPulse 'Live' panel. Stdlib only.

Usage: live.py OUT_FILE
Sources: Yahoo Finance chart API (index levels, 5-minute bars, Nifty 50 stocks; a few minutes delayed),
NSE archives (Nifty 50 constituent list), NSE live MCP market wrap (breadth, movers) when its feed is up.
"""
import concurrent.futures as cf, csv, datetime as dt, io, json, os, sys, time, urllib.parse, urllib.request

OUT = sys.argv[1] if len(sys.argv) > 1 else "live.json"
IST = dt.timezone(dt.timedelta(hours=5, minutes=30))
UA = {"User-Agent": "Mozilla/5.0"}
INDICES = [  # name, yahoo symbol, group
    ("Nifty 50", "^NSEI", "broad"), ("Sensex", "^BSESN", "broad"), ("Nifty Bank", "^NSEBANK", "broad"),
    ("Nifty Next 50", "^NSMIDCP", "broad"), ("Nifty 500", "^CRSLDX", "broad"),
    ("Nifty Midcap 150", "NIFTYMIDCAP150.NS", "broad"), ("Nifty Smallcap 250", "NIFTYSMLCAP250.NS", "broad"),
    ("India VIX", "^INDIAVIX", "vix"),
    ("Private Bank", "NIFTY_PVT_BANK.NS", "sector"), ("PSU Bank", "^CNXPSUBANK", "sector"),
    ("Fin Services", "NIFTY_FIN_SERVICE.NS", "sector"), ("IT", "^CNXIT", "sector"), ("Auto", "^CNXAUTO", "sector"),
    ("FMCG", "^CNXFMCG", "sector"), ("Pharma", "^CNXPHARMA", "sector"), ("Healthcare", "NIFTY_HEALTHCARE.NS", "sector"),
    ("Metal", "^CNXMETAL", "sector"), ("Realty", "^CNXREALTY", "sector"), ("Energy", "^CNXENERGY", "sector"),
    ("Oil & Gas", "NIFTY_OIL_AND_GAS.NS", "sector"), ("Infra", "^CNXINFRA", "sector"), ("PSE", "^CNXPSE", "sector"),
    ("Consumption", "^CNXCONSUM", "sector"), ("MNC", "^CNXMNC", "sector"), ("Media", "^CNXMEDIA", "sector"),
    ("Commodities", "^CNXCMDT", "sector"), ("India Defence", "NIFTY_IND_DEFENCE.NS", "sector"),
    ("USD/INR", "INR=X", "global"), ("Brent crude ($)", "BZ=F", "global"), ("Gold ($/oz)", "GC=F", "global"),
]
SERIES = {"Nifty 50", "Nifty Bank", "Sensex"}
FALLBACK_N50 = "ADANIENT ADANIPORTS APOLLOHOSP ASIANPAINT AXISBANK BAJAJ-AUTO BAJFINANCE BAJAJFINSV BEL BHARTIARTL CIPLA COALINDIA DRREDDY EICHERMOT ETERNAL GRASIM HCLTECH HDFCBANK HDFCLIFE HINDALCO HINDUNILVR ICICIBANK INDIGO INFY ITC JIOFIN JSWSTEEL KOTAKBANK LT M&M MARUTI MAXHEALTH NESTLEIND NTPC ONGC POWERGRID RELIANCE SBILIFE SBIN SHRIRAMFIN SUNPHARMA TATACONSUM TATAMOTORS TATASTEEL TCS TECHM TITAN TRENT ULTRACEMCO WIPRO".split()


def get(url, timeout=20):
    return urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=timeout).read()


def chart(sym):
    for t in range(3):
        try:
            u = f"https://query1.finance.yahoo.com/v8/finance/chart/{urllib.parse.quote(sym)}?range=1d&interval=5m"
            return json.loads(get(u))["chart"]["result"][0]
        except Exception:
            time.sleep(2 * (t + 1))
    return None


def quote(c, keep_series=False):
    m = c["meta"]
    last, prev = m.get("regularMarketPrice"), m.get("chartPreviousClose") or m.get("previousClose")
    o = dict(last=last, prev=prev, chg_pct=round((last / prev - 1) * 100, 2) if last and prev else None,
             high=m.get("regularMarketDayHigh"), low=m.get("regularMarketDayLow"), time=m.get("regularMarketTime"))
    if keep_series:
        ts, cl = c.get("timestamp") or [], (c["indicators"]["quote"][0].get("close") or [])
        o["series"] = [[t, round(v, 2)] for t, v in zip(ts, cl) if v is not None]
    return o


def nifty50():
    try:
        rows = list(csv.DictReader(io.StringIO(get("https://nsearchives.nseindia.com/content/indices/ind_nifty50list.csv").decode())))
        syms = [(r["Symbol"].strip(), r["Company Name"].strip(), r["Industry"].strip()) for r in rows if r.get("Symbol")]
        if len(syms) >= 45:
            return syms
    except Exception:
        pass
    return [(s, s, "") for s in FALLBACK_N50]


def nse_wrap():
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                       "params": {"name": "cm_get_market_wrap", "arguments": {}}}).encode()
    hdr = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream", **UA}
    try:
        txt = urllib.request.urlopen(urllib.request.Request("https://mcp.nseindia.in/cmmkt/mcp", body, hdr), timeout=30).read().decode()
        d = json.loads(json.loads(txt[txt.find("{"):])["result"]["content"][0]["text"])
        return None if "error" in d else d
    except Exception:
        return None


# NSE live index names -> the names the Overview uses (data/market.json); week to date is measured from the close
# before the first session of the week seen by this job (kept in live.json under sectors_week.base).
SECTORS = {"NIFTY IT": "Nifty IT", "NIFTY CONSR DURBL": "Nifty Consumer Durables", "NIFTY IND DIGITAL": "Nifty India Digital",
    "NIFTY CHEMICALS": "Nifty Chemicals", "NIFTY EV": "Nifty EV & New Age Automotive", "NIFTY METAL": "Nifty Metal",
    "NIFTY AUTO": "Nifty Auto", "NIFTY PHARMA": "Nifty Pharma", "NIFTY INDIA MFG": "Nifty India Manufacturing",
    "NIFTY HEALTHCARE": "Nifty Healthcare Index", "NIFTY COMMODITIES": "Nifty Commodities", "NIFTY IND DEFENCE": "Nifty India Defence",
    "NIFTY CONSUMPTION": "Nifty India Consumption", "NIFTY FMCG": "Nifty FMCG", "NIFTY CEMENT": "Nifty Cement",
    "NIFTY OIL AND GAS": "Nifty Oil & Gas", "NIFTY MNC": "Nifty MNC", "NIFTY PSU BANK": "Nifty PSU Bank", "NIFTY PSE": "Nifty PSE",
    "NIFTY ENERGY": "Nifty Energy", "NIFTY INFRA": "Nifty Infrastructure", "NIFTY FIN SERVICE": "Nifty Financial Services",
    "NIFTY BANK": "Nifty Bank", "NIFTY CPSE": "Nifty CPSE", "NIFTY RAILWAYSPSU": "Nifty India Railways PSU",
    "NIFTY IND TOURISM": "Nifty India Tourism", "NIFTY IPO": "Nifty IPO", "NIFTY REALTY": "Nifty Realty",
    "NIFTY PVT BANK": "Nifty Private Bank", "NIFTY CAPITAL MKT": "Nifty Capital Markets", "NIFTY MEDIA": "Nifty Media",
    "NIFTY INSURANCE": "Nifty Insurance", "NIFTY HOSPITALS": "Nifty Hospitals", "NIFTY CAPITAL GOODS": "Nifty Capital Goods",
    "NIFTY POWER": "Nifty Power", "NIFTY TELECOM": "Nifty Telecommunications"}


BROAD = {"NIFTY 50": "Nifty 50", "NIFTY NEXT 50": "Nifty Next 50", "NIFTY 500": "Nifty 500", "NIFTY MIDCAP 150": "Nifty Midcap 150",
         "NIFTY SMLCAP 250": "Nifty Smallcap 250", "NIFTY MICROCAP250": "Nifty Microcap 250", "NIFTY BANK": "Nifty Bank",
         "INDIA VIX": "India VIX"}


def nse_indices():
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                       "params": {"name": "cm_get_live_indices", "arguments": {"group": "", "nameFilter": ""}}}).encode()
    hdr = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream", **UA}
    for t in range(3):
        try:
            txt = urllib.request.urlopen(urllib.request.Request("https://mcp.nseindia.in/cmmkt/mcp", body, hdr), timeout=30).read().decode()
            d = json.loads(json.loads(txt[txt.find("{"):])["result"]["content"][0]["text"])
            rows = [dict(r, group=g) for g, rs in (d.get("indices") or {}).items() for r in rs]
            if rows:
                return d.get("nseTimestamp"), rows
        except Exception:
            time.sleep(3 * (t + 1))
    return None, []


def mcp_call(name, args, timeout=30):
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": name, "arguments": args}}).encode()
    hdr = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream", **UA}
    txt = urllib.request.urlopen(urllib.request.Request("https://mcp.nseindia.in/cmmkt/mcp", body, hdr), timeout=timeout).read().decode()
    return json.loads(json.loads(txt[txt.find("{"):])["result"]["content"][0]["text"])


def equity_quotes(want):
    """Live NSE quotes (cm_get_equity_stocks, 500 per call, by symbol prefix) for the symbols in `want`: {sym: (ltp, prev close)}."""
    out, todo = {}, sorted({s[0] for s in want})
    while todo:
        pre = todo.pop(0)
        try:
            d = mcp_call("cm_get_equity_stocks", {"limit": 500, "symbolFilter": pre})
        except Exception:
            continue
        rows = d.get("stocks") or []
        if len(rows) >= 500 and len(pre) < 3:          # more than one page: split the prefix
            todo += sorted({s[:len(pre) + 1] for s in want if s.startswith(pre) and len(s) > len(pre)})
            if pre in want:
                todo.append(pre + " ")                  # never matches; the exact symbol is picked up below if listed
        for r in rows:
            s = r.get("symbol")
            if s in want and r.get("series") in ("EQ", "BE") and r.get("lastTradedPrice"):
                out[s] = (r["lastTradedPrice"], r.get("preClosePrice"))
    return out


MOVERS_EVERY = 1800   # seconds: biggest movers are recomputed every 30 minutes
MCAP_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "mcap2000.json")


def sectors_week(prev_file, wrap=None):
    ts, rows = nse_indices()
    if not ts:
        return None
    try:
        session = dt.datetime.strptime(ts[:11], "%d-%b-%Y").date()
    except ValueError:
        return None
    monday = (session - dt.timedelta(days=session.weekday())).isoformat()
    try:
        prev = (json.load(open(prev_file)) or {}).get("sectors_week") or {}
    except Exception:
        prev = {}
    # base: NSE index name -> the close before the week's first session (every index, for the up/down count)
    same = prev.get("week_start") == monday and prev.get("base_all")
    base = dict(prev["base_all"]) if same else {}
    base_from = prev.get("base_from") if same else session.isoformat()
    items, broad, up, total = [], {}, 0, 0
    for r in rows:
        nm = r.get("indexName")
        if not nm or not r.get("last"):
            continue
        if nm not in base and r.get("previousClose") and (not same or base_from == session.isoformat()):
            base[nm] = r["previousClose"]
        b = base.get(nm)
        w = round((r["last"] / b - 1) * 100, 2) if b else None
        if w is not None and r.get("group") != "fixed_income" and nm != "INDIA VIX":
            total += 1; up += w > 0
        row = dict(close=r["last"], day_pct=r.get("percChange"), week_pct=w)
        if nm in SECTORS:
            items.append(dict(name=SECTORS[nm], **row))
        if nm in BROAD:
            broad[nm] = dict(name=BROAD[nm], **row)
    items.sort(key=lambda x: -(x["week_pct"] if x["week_pct"] is not None else -1e9))
    # daily breadth (NSE market wrap: mainboard EQ stocks advancing / declining), one entry per session this week
    breadth = {d: v for d, v in (prev.get("breadth") or {}).items() if same and d >= monday}
    st = (wrap or {}).get("stocks") or {}
    try:
        wd = dt.datetime.strptime(str((wrap or {}).get("nseTimestamp", ""))[:11], "%d-%b-%Y").date().isoformat()
    except ValueError:
        wd = None
    if wd and wd >= monday and st.get("advanced") is not None:
        breadth[wd] = dict(adv=st["advanced"], dec=st.get("declined"), unch=st.get("unchanged"), n=st.get("count"),
                           final=bool((wrap or {}).get("final")))
    # biggest movers this week: stocks of ₹2,000 cr and up (AMFI average market cap list), from the close before the week
    movers = None
    slot = int(time.time()) // MOVERS_EVERY          # recomputed once per half hour (on the hour and half past)
    if same and prev.get("movers") and prev.get("movers_slot") == slot:
        return dict(movers=prev["movers"], movers_slot=slot, movers_at=prev.get("movers_at"), stock_base=prev.get("stock_base"),
                    breadth=breadth, nse_time=ts, session=session.isoformat(), week_start=monday, base_from=base_from, base_all=base,
                    items=items, broad=[broad[k] for k in BROAD if k in broad], indices_up=up, indices_total=total)
    try:
        cap = json.load(open(MCAP_FILE))
        sb = {k: v for k, v in (prev.get("stock_base") or {}).items()} if same else {}
        q = equity_quotes(set(cap["stocks"]))
        rows = []
        for s, (ltp, pc) in q.items():
            if s not in sb and pc and (not same or base_from == session.isoformat()):
                sb[s] = pc
            if sb.get(s):
                nm, mc = cap["stocks"][s]
                rows.append(dict(symbol=s, name=nm, week_pct=round((ltp / sb[s] - 1) * 100, 2), close=ltp, mcap_cr=mc))
        if len(rows) >= 200:
            rows.sort(key=lambda r: -r["week_pct"])
            movers = dict(universe=len(rows), up=sum(r["week_pct"] > 0 for r in rows), down=sum(r["week_pct"] < 0 for r in rows),
                          gainers=rows[:12], losers=rows[::-1][:12], source=cap.get("source"))
        stock_base = sb
    except Exception as e:
        print("WARN movers", type(e).__name__, str(e)[:120]); stock_base = prev.get("stock_base") if same else None
    return dict(movers=movers, movers_slot=slot if movers else None, movers_at=dt.datetime.now(IST).isoformat(timespec="minutes") if movers else None,
                stock_base=stock_base, breadth=breadth, nse_time=ts, session=session.isoformat(), week_start=monday, base_from=base_from, base_all=base, items=items,
                broad=[broad[k] for k in BROAD if k in broad], indices_up=up, indices_total=total)


def main():
    now = dt.datetime.now(IST)
    n50 = nifty50()
    with cf.ThreadPoolExecutor(12) as ex:
        idx = list(ex.map(lambda x: chart(x[1]), INDICES))
        stk = list(ex.map(lambda x: chart(x[0] + ".NS"), n50))
        wrap = ex.submit(nse_wrap)
        wrap = wrap.result()
    indices = []
    for (name, sym, grp), c in zip(INDICES, idx):
        if c:
            indices.append(dict(name=name, group=grp, **quote(c, name in SERIES)))
    stocks = []
    for (s, nm, ind), c in zip(n50, stk):
        if c:
            q = quote(c)
            stocks.append(dict(symbol=s, name=nm, industry=ind, last=q["last"], chg_pct=q["chg_pct"]))
    if len(indices) < 5:
        print("FAILED: Yahoo returned too few indices", len(indices)); sys.exit(1)
    nifty = next((i for i in indices if i["name"] == "Nifty 50"), indices[0])
    last_trade = dt.datetime.fromtimestamp(nifty["time"], IST) if nifty.get("time") else None
    open_now = (now.weekday() < 5 and dt.time(9, 15) <= now.time() <= dt.time(15, 30)
                and last_trade is not None and last_trade.date() == now.date())
    out = dict(updated=now.isoformat(timespec="seconds"), market_open=open_now,
               session=last_trade.date().isoformat() if last_trade else None,
               last_trade=last_trade.isoformat(timespec="minutes") if last_trade else None,
               source="Yahoo Finance (a few minutes delayed)" + ("; NSE live feed" if wrap else ""),
               indices=indices, nifty50=stocks, nse_wrap=wrap)
    try:
        sw = sectors_week(sys.argv[2] if len(sys.argv) > 2 else "", wrap)
    except Exception as e:
        print("WARN sectors_week", e); sw = None
    if sw:
        out["sectors_week"] = sw
    with open(OUT, "w") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    up = sum(1 for s in stocks if (s["chg_pct"] or 0) > 0)
    print(f"OK live {out['updated']} open={open_now} indices={len(indices)} stocks={len(stocks)} up={up} nse_wrap={'yes' if wrap else 'no'} sectors={len(out.get('sectors_week', {}).get('items', []))}")


if __name__ == "__main__":   # tick.py imports this file for SECTORS / BROAD / mcp_call
    main()
