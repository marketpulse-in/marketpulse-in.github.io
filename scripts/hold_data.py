#!/usr/bin/env python3
"""Shareholding pattern for every NSE stock, for the "Holding pattern" tab of the stock popup (assets/chart.js).

  python3 -I scripts/hold_data.py OUT_DIR        # OUT_DIR = checkout of the `hold` branch (may be empty)

Source: Screener.in company page (quarterly shareholding table: Promoters / FIIs / DIIs / Government / Public,
No. of shareholders, last 12 quarters) plus its named-holder lists for promoters, FIIs, DIIs and public.
Those lists come from the exchange filings, which name an institution or person only when it holds more
than 1% -- the Mutual funds tab (scripts/mf_holdings.py) covers every scheme below that.

Polite: one request at a time, HOLD_PAUSE seconds apart (default 2.5), stops for the run on repeated HTTP 429.
Stalest-first within BUDGET_MIN minutes; a stock is due again after HOLD_MAX_AGE days (default 14), and after
3 days in the filing season (the 1st-25th of Jan/Apr/Jul/Oct) when its latest quarter is not the newest one.
Order: Nifty 500 first (NSE list), then the rest of the main board, then SME.
The same page also carries the company's financials, so each fetch also writes the "Financials" tab of the popup:
key ratios, about, pros/cons, quarterly results, profit & loss, balance sheet, cash flow, ratios and compounded growth.
The page is the /consolidated/ one: Screener shows consolidated figures where a company files them and falls back to
standalone ("(S)" after the year) where it does not, so one request covers both.
Writes OUT_DIR/f/<SYMBOL>.json  {s, u, basis, top:{name: value|[values]}, about, pros, cons,
                                 t:{quarters|pl|bs|cf|ratios: {h:[column labels], r:[[name, [value|null], pct]]}},
                                 growth:[[title, [[period, value]]]]}   (values in Rs crore unless pct)
Writes OUT_DIR/h/<SYMBOL>.json  {s, u, q:[quarter labels], k:[yyyy-mm-dd], cat:{name:[pct|null]}, n:[holders],
                                 shares, holders:{promoters|fii|dii|public: [[name, [pct|null per quarter]]]}}
       OUT_DIR/index.json       {asof, n, rows:[[symbol, latest quarter key]]}
       OUT_DIR/_state.json      {symbol: {"t": last attempt, "miss": consecutive misses, "id": screener id}}
"""
import csv, datetime as dt, html, io, json, os, re, sys, time, urllib.error, urllib.parse, urllib.request

OUT = sys.argv[1] if len(sys.argv) > 1 else "hold"
BUDGET = float(os.environ.get("BUDGET_MIN", "45")) * 60
PAUSE = float(os.environ.get("HOLD_PAUSE", "2.5"))
MAX_AGE = float(os.environ.get("HOLD_MAX_AGE", "14"))
UA = {"User-Agent": "Mozilla/5.0 (MarketPulse research; one request at a time)", "Accept-Language": "en-IN,en;q=0.9"}
T0 = time.time()
IST = dt.timezone(dt.timedelta(hours=5, minutes=30))
NOW = dt.datetime.now(IST)
os.makedirs(os.path.join(OUT, "h"), exist_ok=True)
os.makedirs(os.path.join(OUT, "f"), exist_ok=True)
CLASSES = (("promoters", "promoters"), ("fii", "foreign_institutions"), ("dii", "domestic_institutions"), ("public", "public"))
CAT_NAMES = {"promoters": "Promoters", "fiis": "FIIs", "diis": "DIIs", "government": "Government", "public": "Public", "others": "Others"}


class RateLimited(Exception):
    pass


_last = [0.0]
def get(url, timeout=30, tries=3):
    for k in range(tries):
        wait = PAUSE - (time.time() - _last[0])
        if wait > 0: time.sleep(wait)
        _last[0] = time.time()
        try:
            return urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=timeout).read().decode("utf-8", "replace")
        except urllib.error.HTTPError as e:
            if e.code == 404: return None
            if e.code == 429:
                time.sleep(60 * (k + 1))
                if k == tries - 1: raise RateLimited(url)
                continue
            if k == tries - 1: raise
            time.sleep(5)
        except Exception:
            if k == tries - 1: raise
            time.sleep(5)


def nse_list(url):
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        rows = csv.DictReader(io.StringIO(urllib.request.urlopen(req, timeout=30).read().decode("utf-8", "replace")))
        out = []
        for r in rows:
            r = {(a or "").strip().upper(): (b or "").strip() for a, b in r.items()}
            if r.get("SYMBOL"): out.append(r["SYMBOL"])
        return out
    except Exception as e:
        print("WARN list", url, e); return []


def universe():
    n500 = nse_list("https://archives.nseindia.com/content/indices/ind_nifty500list.csv")
    main = nse_list("https://archives.nseindia.com/content/equities/EQUITY_L.csv")
    sme = nse_list("https://archives.nseindia.com/emerge/corporates/content/SME_EQUITY_L.csv")
    order, seen = [], set()
    for s in n500 + main + sme:
        if s and s not in seen and "/" not in s: seen.add(s); order.append(s)
    return order, set(n500)


def pct(t):
    t = re.sub(r"<[^>]+>", "", t).replace("%", "").replace(",", "").strip()
    try: return round(float(t), 2)
    except ValueError: return None


def parse_page(h):
    cid = re.search(r'data-company-id="(\d+)"', h)
    i = h.find('<div id="quarterly-shp"')
    if i < 0: return None
    j = h.find('<div id="yearly-shp"', i)
    seg = h[i:j if j > 0 else i + 40000]
    keys = re.findall(r'data-date-key="([\d-]+)"', seg)
    labels = [html.unescape(x).strip() for x in re.findall(r'<th data-date-key="[\d-]+">([^<]+)</th>', seg)]
    cat, holders_n = {}, None
    for row in re.findall(r"<tr[^>]*>(.*?)</tr>", seg, re.S):
        tds = re.findall(r"<td[^>]*>(.*?)</td>", row, re.S)
        if len(tds) < 2: continue
        name = html.unescape(re.sub(r"<[^>]+>", "", tds[0])).replace("\xa0", " ").replace("+", "").strip()
        vals = [pct(t) for t in tds[1:]]
        if name.lower().startswith("no. of shareholders"):
            holders_n = [int(v) if v is not None else None for v in vals]
        elif name:
            cat[CAT_NAMES.get(name.lower(), name)] = vals
    shares = None
    m1 = re.search(r"Market Cap\s*</span>.*?<span class=\"number\">([\d,\.]+)</span>", h, re.S)
    m2 = re.search(r"Current Price\s*</span>.*?<span class=\"number\">([\d,\.]+)</span>", h, re.S)
    try:
        mc, px = float(m1.group(1).replace(",", "")), float(m2.group(1).replace(",", ""))
        if px > 0: shares = round(mc * 1e7 / px)
    except Exception:
        pass
    return {"id": cid.group(1) if cid else None, "k": keys, "q": labels, "cat": cat, "n": holders_n, "shares": shares}


FIN_SECTIONS = (("quarters", "quarters"), ("profit-loss", "pl"), ("balance-sheet", "bs"), ("cash-flow", "cf"), ("ratios", "ratios"))


def _txt(t):
    return html.unescape(re.sub(r"<[^>]+>", " ", t)).replace("\xa0", " ").replace("+", " ").strip()


def _num(t):
    t = _txt(t).replace(",", "").replace("%", "").replace("₹", "").strip()
    try: return float(t)
    except ValueError: return None


def parse_fin(h):
    """Screener-style financials from a company page; None when the page has no profit & loss table."""
    out = {"basis": "consolidated" if re.search(r"Consolidated\s+Figures", h) else "standalone", "t": {}}
    i = h.find('id="top-ratios"')
    if i >= 0:
        top = {}
        for li in re.findall(r"<li[^>]*>(.*?)</li>", h[i:h.find("</ul>", i)], re.S):
            nm = re.search(r'<span class="name">(.*?)</span>', li, re.S)
            vals = [_num(x) for x in re.findall(r'<span class="number">(.*?)</span>', li, re.S)]
            if nm and any(v is not None for v in vals):
                top[_txt(nm.group(1))] = vals[0] if len(vals) == 1 else vals
        out["top"] = top
    m = re.search(r'show-more-box about"[^>]*>(.*?)</div>', h, re.S)
    if m: out["about"] = re.sub(r"\s+", " ", re.sub(r"\[\d+\]", "", _txt(m.group(1)))).strip()[:700]
    for k in ("pros", "cons"):
        m = re.search(r'<div class="%s[^"]*"[^>]*>(.*?)</div>' % k, h, re.S)
        if m: out[k] = [re.sub(r"\s+", " ", _txt(x)) for x in re.findall(r"<li[^>]*>(.*?)</li>", m.group(1), re.S)][:6]
    for sec, key in FIN_SECTIONS:
        i = h.find(f'<section id="{sec}"')
        if i < 0: continue
        j = h.find("</section>", i)
        seg = h[i:j]
        tb = re.search(r'<table class="data-table[^"]*">(.*?)</table>', seg, re.S)
        if not tb: continue
        heads = [re.sub(r"\s+", " ", _txt(x)) for x in re.findall(r"<th[^>]*>(.*?)</th>", tb.group(1), re.S)][1:]
        rows = []
        for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", tb.group(1), re.S):
            tds = re.findall(r"<td[^>]*>(.*?)</td>", tr, re.S)
            if len(tds) < 2: continue
            name = re.sub(r"\s+", " ", _txt(re.sub(r'<span class="tooltip[^"]*"[^>]*>.*?</span>', "", tds[0], flags=re.S)))
            if not name or name.lower().startswith("raw pdf"): continue
            pct = any("%" in x for x in tds[1:])
            rows.append([name, [_num(x) for x in tds[1:len(heads) + 1]], 1 if pct else 0])
        if rows:
            out["t"][key] = {"h": heads, "r": rows}
        if sec == "profit-loss":
            g = []
            for tb2 in re.findall(r'<table class="ranges-table">(.*?)</table>', seg, re.S):
                th = re.search(r"<th[^>]*>(.*?)</th>", tb2, re.S)
                prs = [[_txt(a).rstrip(":"), _txt(b)] for a, b in re.findall(r"<td[^>]*>(.*?)</td>\s*<td[^>]*>(.*?)</td>", tb2, re.S) if _num(b) is not None]
                if th and prs: g.append([_txt(th.group(1)), prs])
            if g: out["growth"] = g
    return out if "pl" in out["t"] else None


def holder_lists(cid, labels):
    out = {}
    for short, cls in CLASSES:
        txt = get(f"https://www.screener.in/api/3/{cid}/investors/{cls}/quarterly/")
        if not txt: continue
        try: d = json.loads(txt)
        except ValueError: continue
        rows = []
        for name, by_q in (d or {}).items():
            if not isinstance(by_q, dict): continue
            vals = [pct(str(by_q[l])) if l in by_q else None for l in labels]
            if any(v is not None for v in vals): rows.append([html.unescape(name).strip(), vals])
        rows.sort(key=lambda r: -(next((v for v in reversed(r[1]) if v is not None), 0)))
        out[short] = rows
    return out


def season_due(prev_key):
    # filing season: quarter results/holdings for the quarter just ended are filed by the 21st
    if NOW.month not in (1, 4, 7, 10) or NOW.day > 25 or not prev_key: return False
    qe = dt.date(NOW.year, NOW.month, 1) - dt.timedelta(days=1)
    return prev_key < qe.isoformat()


def main():
    sp = os.path.join(OUT, "_state.json")
    try: state = json.load(open(sp))
    except Exception: state = {}
    order, n500 = universe()
    if not order:
        order = sorted({f[:-5] for f in os.listdir(os.path.join(OUT, "h")) if f.endswith(".json")})
    rank = {s: i for i, s in enumerate(order)}
    latest = {}
    for s in order:
        p = os.path.join(OUT, "h", s + ".json")
        if os.path.exists(p):
            try: latest[s] = (json.load(open(p)).get("k") or [None])[-1]
            except Exception: pass

    def due(s):
        st = state.get(s) or {}
        age = (time.time() - st.get("t", 0)) / 86400
        if s not in latest: return age > (1 if st.get("miss", 0) < 3 else 30)
        if not st.get("nofin") and not os.path.exists(os.path.join(OUT, "f", s + ".json")): return True   # fetched before financials existed
        return age > MAX_AGE or (age > 3 and season_due(latest.get(s)))
    todo = [s for s in order if due(s)]
    todo.sort(key=lambda s: (s in latest, s not in n500, (state.get(s) or {}).get("t", 0), rank[s]))
    print(f"universe {len(order)}, have {len(latest)}, due {len(todo)}")
    done = miss = fins = 0
    try:
        for s in todo:
            if time.time() - T0 > BUDGET: break
            st = state.setdefault(s, {})
            st["t"] = int(time.time())
            try:
                h = get(f"https://www.screener.in/company/{urllib.parse.quote(s)}/consolidated/")
                p = parse_page(h) if h else None
                if not p or not p["k"]:
                    st["miss"] = st.get("miss", 0) + 1; miss += 1; continue
                hl = holder_lists(p["id"], p["q"]) if p["id"] else {}
                rec = {"s": s, "u": NOW.strftime("%Y-%m-%d"), "q": p["q"], "k": p["k"], "cat": p["cat"], "n": p["n"],
                       "shares": p["shares"], "holders": hl}
                json.dump(rec, open(os.path.join(OUT, "h", s + ".json"), "w"), separators=(",", ":"), ensure_ascii=False)
                try:
                    fin = parse_fin(h)
                    st["nofin"] = 0 if fin else 1   # no profit & loss table on the page: don't refetch just for it
                    if fin:
                        json.dump({"s": s, "u": rec["u"], **fin}, open(os.path.join(OUT, "f", s + ".json"), "w"), separators=(",", ":"), ensure_ascii=False)
                        fins += 1
                except Exception as e:
                    print("WARN fin", s, e)
                st["miss"] = 0; st["id"] = p["id"]; latest[s] = p["k"][-1]; done += 1
            except RateLimited:
                print("rate limited by Screener; stopping this run"); break
            except Exception as e:
                print("WARN", s, e); st["miss"] = st.get("miss", 0) + 1; miss += 1
    finally:
        json.dump(state, open(sp, "w"), separators=(",", ":"))
        rows = sorted([[s, k] for s, k in latest.items() if k], key=lambda r: rank.get(r[0], 1e9))
        json.dump({"asof": NOW.strftime("%Y-%m-%d %H:%M IST"), "n": len(rows), "rows": rows},
                  open(os.path.join(OUT, "index.json"), "w"), separators=(",", ":"))
        print(f"updated {done} (financials {fins}), misses {miss}, total with data {len(rows)}, {int(time.time() - T0)} s")


if __name__ == "__main__":
    main()
