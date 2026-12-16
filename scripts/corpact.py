#!/usr/bin/env python3
"""Special situations page: buybacks, offers for sale (OFS) and M&A (open offers, delistings, mergers, acquisitions). Stdlib only.

  python3 -I scripts/corpact.py DIR

DIR holds the previous run's files (from the `corpact` branch) and gets the new ones:
  corpact.json   what the page reads
  state.json     carried between runs: detail-page cache and the NSE filings collected so far (NSE's feeds only cover ~12 hours)

Sources (all public, no login):
  Chittorgarh report API      buyback list (report 80) and OFS list (report 157), plus each one's detail page (symbol, record date,
                              letter of offer, retail / non-retail days, seller)
  NSE RSS (nsearchives)       Online_announcements.xml (all company filings, last ~12 h) and Board_Meetings.xml
  NSE archives                EQUITY_L.csv / SME_EQUITY_L.csv (name -> symbol) and the latest CM bhavcopy (closing prices)
  SEBI filings                Takeovers list (letters of offer for open offers)
Run by .github/workflows/corpact.yml several times a day (the NSE feeds roll over) and nightly; the page reads raw.githubusercontent.
"""
import csv, datetime as dt, html, io, json, os, re, sys, time, urllib.error, urllib.parse, urllib.request, zipfile

IST = dt.timezone(dt.timedelta(hours=5, minutes=30))
NOW = dt.datetime.now(IST)
TODAY = NOW.date()
UA = {"User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
      "Accept-Language": "en-IN,en;q=0.9"}
CG_API = "https://webnodejs.chittorgarh.com/cloud/report/data-read/{rid}/1/{m}/{y}/{fy}/0/{kind}/0"
CG = "https://www.chittorgarh.com"
NSE_RSS = "https://nsearchives.nseindia.com/content/RSS/{}.xml"
SEBI_TO = "https://www.sebi.gov.in/sebiweb/home/HomeAction.do?doListing=yes&sid=3&ssid=20&smid=0"
KEEP_DAYS = 180          # filings history
RECENT_DAYS = 90         # closed buybacks / past OFS shown
WARN = []


def log(*a): print(*a, flush=True)


def get(url, tries=3, timeout=40, binary=False):
    for i in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=timeout) as r:
                b = r.read()
                return b if binary else b.decode("utf-8", "replace")
        except urllib.error.HTTPError as e:
            if e.code == 404: return None
            log("fetch failed:", url[:100], e)
        except Exception as e:
            log("fetch failed:", url[:100], type(e).__name__, str(e)[:100])
        time.sleep(4 * (i + 1))
    return None


def num(v):
    if v is None: return None
    if isinstance(v, (int, float)): return float(v)
    m = re.search(r"-?\d[\d,]*\.?\d*", html.unescape(str(v)))
    return float(m.group().replace(",", "")) if m else None


def text(h): return " ".join(html.unescape(re.sub(r"<[^>]+>", " ", h or "")).split())


def day(v):
    """'2026-11-04T00:00:00.000Z' / 'December 10, 2026' / '10-Dec-2026' -> '2026-11-04'"""
    if not v: return None
    v = str(v).strip()
    if re.match(r"\d{4}-\d\d-\d\d", v): return v[:10]
    for f in ("%B %d, %Y", "%d-%b-%Y", "%d %b %Y", "%b %d, %Y", "%A, %B %d, %Y", "%d-%b-%Y %H:%M:%S"):
        try: return dt.datetime.strptime(v, f).date().isoformat()
        except ValueError: pass
    return None


def fy(y, m): return f"{y}-{str(y + 1)[2:]}" if m >= 4 else f"{y - 1}-{str(y)[2:]}"


# ---------------------------------------------------------------- name -> symbol, closing prices
def norm(n):
    n = html.unescape(n or "").lower().replace("&", " and ")
    n = re.sub(r"\b(the|limited|ltd|ltd\.|pvt|private|co|company|corporation|corp|inc|india|of)\b", " ", n)
    return re.sub(r"[^a-z0-9]", "", n)


def symbols():
    m = {}
    for url in ("https://nsearchives.nseindia.com/content/equities/EQUITY_L.csv",
                "https://nsearchives.nseindia.com/emerge/corporates/content/SME_EQUITY_L.csv"):
        t = get(url)
        if not t: WARN.append("NSE symbol list " + url.rsplit("/", 1)[-1] + " unavailable"); continue
        for r in csv.DictReader(io.StringIO(t)):
            r = {k.strip(): (v or "").strip() for k, v in r.items() if k}
            s, n = r.get("SYMBOL"), r.get("NAME OF COMPANY") or r.get("NAME_OF_COMPANY")
            if s and n: m.setdefault(norm(n), s)
    log(f"symbols: {len(m)}")
    return m


def closes():
    """Latest NSE CM bhavcopy: {symbol: (close, prev close)} and its date."""
    for back in range(0, 10):
        d = TODAY - dt.timedelta(days=back)
        if d.weekday() >= 5: continue
        b = get(f"https://nsearchives.nseindia.com/content/cm/BhavCopy_NSE_CM_0_0_0_{d:%Y%m%d}_F_0000.csv.zip", tries=2, binary=True)
        if not b: continue
        try:
            z = zipfile.ZipFile(io.BytesIO(b)); t = z.read(z.namelist()[0]).decode("utf-8", "ignore")
        except Exception: continue
        px, rank = {}, {"EQ": 0, "BE": 1, "SM": 2, "ST": 3, "BZ": 4}
        for r in csv.DictReader(io.StringIO(t)):
            s, sr = (r.get("TckrSymb") or "").strip(), (r.get("SctySrs") or "").strip()
            if sr not in rank: continue
            c, p = num(r.get("ClsPric")), num(r.get("PrvsClsgPric"))
            if s and c and (s not in px or rank[sr] < px[s][2]): px[s] = (c, p, rank[sr])
        log(f"bhavcopy {d}: {len(px)} prices")
        return {k: v[:2] for k, v in px.items()}, d.isoformat()
    WARN.append("NSE closing prices unavailable")
    return {}, None


# ---------------------------------------------------------------- Chittorgarh
def cg_list(rid, kind):
    rows, seen = [], set()
    years = [(TODAY.year, TODAY.month), (TODAY.year - 1, 12)]
    for y, m in years:
        t = get(CG_API.format(rid=rid, m=m, y=y, fy=fy(y, m), kind=kind))
        try: d = json.loads(t or "{}")
        except ValueError: d = {}
        for r in d.get("reportTableData") or []:
            if r.get("~id") in seen: continue
            seen.add(r.get("~id")); rows.append(r)
        time.sleep(1)
    if not rows: WARN.append(f"Chittorgarh report {rid} returned nothing")
    return rows


def flight_record(page, key):
    chunks = re.findall(r'self\.__next_f\.push\(\[1,"(.*?)"\]\)</script>', page, re.S)
    try: txt = "".join(json.loads('"' + c + '"') for c in chunks)
    except ValueError: return None
    k = txt.find('"' + key + '"'); dec = json.JSONDecoder(); j = k
    while k >= 0 and j > 0 and k - j < 80000:
        j = txt.rfind("{", 0, j)
        try:
            o, _ = dec.raw_decode(txt[j:])
            if isinstance(o, dict) and key in o: return o
        except ValueError: pass
    return None


def detail(cache, kind, rid, slug, fresh_hours):
    key = f"{kind}:{rid}"
    c = cache.get(key)
    if c and time.time() - c.get("at", 0) < fresh_hours * 3600: return c["d"]
    page = get(f"{CG}/{kind}/{slug}/{rid}/", tries=2)
    rec = flight_record(page, "nse_symbol") if page else None
    if rec:
        cache[key] = {"at": int(time.time()), "d": rec}; time.sleep(1); return rec
    return c["d"] if c else {}


def buy_by(rec):
    """Last day to buy and still be on the register on the record date (T+1 settlement: one weekday earlier; ignores holidays)."""
    if not rec: return None
    d = dt.date.fromisoformat(rec) - dt.timedelta(days=1)
    while d.weekday() >= 5: d -= dt.timedelta(days=1)
    return d.isoformat()


def link(u): return u if isinstance(u, str) and u.startswith("http") else None


def buybacks(cache, px, syms):
    out = []
    for r in cg_list(80, "tender-and-open-market-buyback"):
        rid, slug = r.get("~id"), r.get("~URLRewrite_Folder_Name") or r.get("~urlrewrite_folder_name")
        o, c, rec = day(r.get("~offer_open_date")), day(r.get("~offer_closure_date")), day(r.get("~record_dt"))
        if c and c < (TODAY - dt.timedelta(days=RECENT_DAYS)).isoformat(): continue
        status = ("upcoming" if not o or o > TODAY.isoformat() else "open" if not c or c >= TODAY.isoformat() else "closed")
        d = detail(cache, "buyback", rid, slug, 20 if status != "closed" else 24 * 14)
        sym = (d.get("nse_symbol") or "").strip() or syms.get(norm(r.get("Company Name")))
        price = num(r.get("BuyBack price (Rs. Per Share)")) or num(d.get("buyback_price_in_number"))
        cmp_, prev = px.get(sym, (None, None)) if sym else (None, None)
        cmp_src = "nse"
        if not cmp_: cmp_, cmp_src = num(r.get("Current Market Price (Rs. Per Share)")), "chittorgarh"
        typ = r.get("Buyback Type") or d.get("type_of_buyback_desc") or ""
        out.append({
            "id": rid, "name": r.get("Company Name"), "symbol": sym or None, "bse": d.get("bse_scripcode") or None,
            "type": "Tender offer" if "tender" in typ.lower() else "Open market" if "open market" in typ.lower() else typ,
            "type_raw": typ, "status": status, "price": price, "cmp": cmp_, "cmp_src": cmp_src if cmp_ else None,
            "chg": round((cmp_ / prev - 1) * 100, 2) if cmp_ and prev and cmp_src == "nse" else None,
            "premium": round((price / cmp_ - 1) * 100, 2) if price and cmp_ else None,
            "record": rec or day(d.get("record_date")), "buy_by": buy_by(rec), "open": o, "close": c,
            "size_cr": num(r.get("Issue Size - Amount (Rs. Cr.)")), "shares_cr": num(r.get("Issue Size - Shares (Rs. Cr.)")),
            "pct_equity": num(d.get("percentage_of_equity_shares")), "listing": d.get("listing_at") or None,
            "lof": link(d.get("letter_of_offer_url")), "added": day(d.get("date_added")),
            "url": f"{CG}/buyback/{slug}/{rid}/" if slug else None,
        })
    log(f"buybacks: {len(out)}")
    return out


def ofs(cache, px, syms):
    out = []
    for r in cg_list(157, "all"):
        rid, slug = r.get("~id"), r.get("~urlrewrite_folder_name")
        od = day(r.get("~offer_open_date")) or day(r.get("Offer date"))
        if od and od < (TODAY - dt.timedelta(days=RECENT_DAYS)).isoformat(): continue
        d = detail(cache, "ofs", rid, slug, 6 if (od or "9") >= TODAY.isoformat() else 24 * 14)
        nr, rt = day(d.get("offer_open_date_non_retail")) or od, day(d.get("offer_open_date_retail"))
        last = max(x for x in (nr, rt, od) if x) if (nr or rt or od) else None
        status = "upcoming" if (nr or od or "9") > TODAY.isoformat() else "open" if last and last >= TODAY.isoformat() else "closed"
        sym = (d.get("nse_symbol") or "").strip() or syms.get(norm(r.get("Company Name")))
        floor = num(r.get("Floor price (Rs.)")) or num(d.get("floor_price"))
        cmp_, prev = px.get(sym, (None, None)) if sym else (None, None)
        sh = num(d.get("total_issue_size_share")) or num(r.get("Total Shares offered"))
        out.append({
            "id": rid, "name": r.get("Company Name"), "symbol": sym or None, "bse": d.get("bse_scripcode") or None,
            "status": status, "non_retail": nr, "retail": rt, "floor": floor, "cmp": cmp_,
            "chg": round((cmp_ / prev - 1) * 100, 2) if cmp_ and prev else None,
            "discount": round((floor / cmp_ - 1) * 100, 2) if floor and cmp_ else None,
            "shares": sh, "base_shares": num(d.get("base_issue_size_shares")), "retail_shares": num(d.get("retail_shares")),
            "size_cr": num(d.get("total_issue_amount")) or (round(sh * floor / 1e7, 2) if sh and floor else None),
            "pct_equity": num(d.get("percentage_of_equity_shares")), "seller": d.get("seller_name") or None,
            "listing": r.get("Listing At") or d.get("ofs_listing_at") or None, "method": d.get("allocation_methodology") or None,
            "notice": link(d.get("opening_ofs_link")), "url": f"{CG}/ofs/{slug}/{rid}/" if slug else None,
        })
    log(f"ofs: {len(out)}")
    return out


# ---------------------------------------------------------------- NSE filings (M&A + buyback signals)
CATS = [  # (category, regex on subject + description); first match wins
    ("Delisting", r"\bdelist"),
    ("Open offer", r"open offer|public announcement|letter of offer|detailed public statement"),
    ("Buyback", r"buy[\s-]?back"),
    ("Merger / scheme", r"amalgamation|\bmerger|scheme of arrangement|demerger|composite scheme"),
    ("Acquisition", r"acqui"),
    ("Divestment", r"sale or disposal|divest|slump sale|disinvest|sale of (stake|subsidiary|business|undertaking)"),
]
NOT_DEAL = re.compile(r"regulation\s*(10|29|31)\b|reg\.?\s*(10|29|31)\b|pledge|encumbrance|newspaper|trading window|"
                      r"esop|esos|insider|record date updates|declaration of nav|regulation 7\(", re.I)


def rss(name):
    t = get(NSE_RSS.format(name))
    if not t: WARN.append(f"NSE {name} feed unavailable"); return []
    out = []
    for it in re.findall(r"<item>(.*?)</item>", t, re.S):
        g = lambda tag: html.unescape((re.search(f"<{tag}>(.*?)</{tag}>", it, re.S) or [None, ""])[1]).strip()
        out.append({"t": g("title"), "d": g("description"), "l": g("link"), "p": g("pubDate")})
    return out


def when(p):
    try: return dt.datetime.strptime(p, "%d-%b-%Y %H:%M:%S").strftime("%Y-%m-%dT%H:%M")
    except ValueError: return NOW.strftime("%Y-%m-%dT%H:%M")


def filings(state):
    hist = state.setdefault("filings", {})
    n = 0
    for it in rss("Online_announcements"):
        desc = it["d"]; sub = (re.search(r"SUBJECT:\s*(.*)$", desc) or [None, ""])[1].strip()
        body = re.sub(r"\s*\|SUBJECT:.*$", "", desc).strip()
        blob = sub + " " + body
        if NOT_DEAL.search(blob): continue
        cat = next((c for c, rx in CATS if re.search(rx, blob, re.I)), None)
        if not cat or not it["l"] or it["l"] in hist: continue
        hist[it["l"]] = {"at": when(it["p"]), "co": it["t"], "cat": cat, "sub": sub.replace("-XBRL", "").strip(), "txt": body,
                         "xbrl": it["l"].endswith(".xml")}
        n += 1
    for it in rss("Board_Meetings"):
        if not re.search(r"buy[\s-]?back", it["d"], re.I) or not it["l"] or it["l"] in hist: continue
        m = re.search(r"Meeting Date:\s*([\d]{2}-[A-Za-z]{3}-\d{4})", it["d"])
        hist[it["l"]] = {"at": when(it["p"]), "co": it["t"], "cat": "Buyback", "sub": "Board meeting to consider buyback",
                         "txt": it["d"], "meet": day(m.group(1)) if m else None, "xbrl": it["l"].endswith(".xml")}
        n += 1
    cut = (NOW - dt.timedelta(days=KEEP_DAYS)).strftime("%Y-%m-%d")
    for k in [k for k, v in hist.items() if v["at"] < cut]: del hist[k]
    log(f"filings: {n} new, {len(hist)} kept")
    return hist


def sebi_offers(state):
    """SEBI Takeovers filings (letters of offer for open offers), first two pages, carried forward."""
    keep = state.setdefault("sebi", {})
    t = get(SEBI_TO, tries=2, timeout=60)
    if not t: WARN.append("SEBI takeovers list unavailable this run (kept the last copy)")
    for r in re.findall(r"<tr.*?</tr>", t or "", re.S):   # SEBI leaves the title cell's </td> out
        d = re.search(r"<td[^>]*>\s*([A-Z][a-z]{2} \d{1,2}, \d{4})\s*</td>", r)
        a = re.search(r'href="(https://www\.sebi\.gov\.in/filings/takeovers/[^"]+)"[^>]*>(.*?)</a>', r, re.S)
        if not d or not a: continue
        u = a.group(1)
        if u not in keep: keep[u] = {"date": day(d.group(1)), "co": text(a.group(2))}
    cut = (TODAY - dt.timedelta(days=KEEP_DAYS)).isoformat()
    for k in [k for k, v in keep.items() if (v.get("date") or "") < cut]: del keep[k]
    log(f"sebi takeovers: {len(keep)}")
    return keep


def deals(hist, sebi, px, syms):
    """Group a company's filings of one kind on one day (NSE posts a PDF and an XBRL copy of most), newest first."""
    g = {}
    for l, v in hist.items():
        k = (norm(v["co"]), v["cat"], v["at"][:10])
        x = g.setdefault(k, {"date": v["at"][:10], "at": v["at"], "name": v["co"], "cat": v["cat"], "title": "", "subject": v["sub"], "links": [], "meet": v.get("meet")})
        x["links"].append({"u": l, "x": v.get("xbrl", False)})
        if not v.get("xbrl") or not x["title"]: x["title"] = v["txt"]
        if v["at"] > x["at"]: x["at"] = v["at"]
    out = list(g.values())
    for u, v in sebi.items():
        out.append({"date": v["date"], "at": v["date"], "name": v["co"], "cat": "Open offer", "title": "Letter of offer filed with SEBI (open offer to shareholders)",
                    "subject": "SEBI takeover filing", "links": [{"u": u, "x": False}], "src": "sebi"})
    for x in out:
        x["links"].sort(key=lambda a: a["x"])
        s = syms.get(norm(x["name"]))
        x["symbol"] = s
        c = px.get(s) if s else None
        x["cmp"], x["chg"] = (c[0], round((c[0] / c[1] - 1) * 100, 2) if c[1] else None) if c else (None, None)
    out.sort(key=lambda x: x["at"] or "", reverse=True)
    return out


def main():
    root = sys.argv[1]
    os.makedirs(root, exist_ok=True)
    sp = os.path.join(root, "state.json")
    try: state = json.load(open(sp))
    except (OSError, ValueError): state = {}
    cache = state.setdefault("details", {})
    syms = symbols()
    px, px_day = closes()
    bb = buybacks(cache, px, syms)
    of = ofs(cache, px, syms)
    hist = filings(state)
    sebi = sebi_offers(state)
    ma = deals(hist, sebi, px, syms)
    for k in [k for k, v in cache.items() if time.time() - v.get("at", 0) > 400 * 86400]: del cache[k]
    if not bb and not of and not ma: sys.exit("nothing collected")
    out = {"updated": NOW.isoformat(timespec="minutes"), "prices_on": px_day, "warnings": WARN,
           "buybacks": bb, "ofs": of, "ma": ma,
           "sources": {"buybacks": CG + "/report/latest-buyback-issues-in-india/80/", "ofs": CG + "/report/offer-for-sale-in-india/157/",
                       "nse": "https://www.nseindia.com/companies-listing/corporate-filings-announcements", "sebi": SEBI_TO}}
    json.dump(out, open(os.path.join(root, "corpact.json"), "w"), ensure_ascii=False, separators=(",", ":"))
    json.dump(state, open(sp, "w"), ensure_ascii=False, separators=(",", ":"))
    log(f"corpact: {len(bb)} buybacks, {len(of)} OFS, {len(ma)} M&A rows; warnings: {WARN}")


if __name__ == "__main__":
    main()
