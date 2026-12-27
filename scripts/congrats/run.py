"""Congratulations index, cloud runner (GitHub Actions: .github/workflows/congrats.yml).

python3 -I scripts/congrats/run.py STATE_DIR SITE_DIR [--probe]

STATE_DIR (the `congrats` branch, force-pushed by the workflow):
  universe.json   [{rank, name, nse, bse, sector, url}]  NSE-listed companies (AMFI list, seeded from the Mac)
  calls.json      {rank: {refreshed, calls: [{date, quarter, transcript}]}}   from each company's Screener page
  res.jsonl       one scored call per line: {rank, id, quarter, date, url, status, analysts, congrats, ...}
Each run:
  1. refreshes the stalest call lists on Screener (REFRESH_MIN minutes, one page at a time)
  2. downloads and scores new transcripts in the window, newest quarter first (FETCH_MIN minutes); failed downloads
     are retried after 7 days, at most 3 times
  3. writes SITE_DIR/data/congrats.json for the #congrats page (counts and transcript links only)
No transcript text is stored or published. Scoring: scripts/congrats/congrats.py (regex heuristics, no AI model).
"""
import gzip, hashlib, html, io, json, os, re, sys, time, urllib.error, urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.append(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".pydeps"))   # pypdf, installed there by the workflow
from congrats import score

ST, SITE = (os.path.abspath(a) for a in sys.argv[1:3])
PROBE = "--probe" in sys.argv
T0 = time.time()
REFRESH_S = float(os.environ.get("REFRESH_MIN", "30")) * 60
FETCH_S = float(os.environ.get("FETCH_MIN", "15")) * 60
PAUSE = float(os.environ.get("SCREENER_PAUSE", "2.5"))
UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 Chrome/126 Safari/537.36"
MON = {m: i for i, m in enumerate("Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(), 1)}
TX = lambda s: " ".join(html.unescape(re.sub("<[^>]+>", " ", s)).split())
cid = lambda u: hashlib.md5(u.encode()).hexdigest()[:12]
log = lambda *a: print(time.strftime("%H:%M:%S"), *a, flush=True)
THROTTLED = [0]   # Screener 429 answers this run


def quarter(date):
    """call month -> results quarter it discusses (Indian FY): Jan-Mar->Q3, Apr-Jun->Q4, Jul-Sep->Q1, Oct-Dec->Q2"""
    m = re.match(r"([A-Z][a-z]{2}) (\d{4})", date or "")
    if not m or m.group(1) not in MON:
        return None
    mo, y = MON[m.group(1)], int(m.group(2))
    q, fy = (3, y) if mo <= 3 else (4, y) if mo <= 6 else (1, y + 1) if mo <= 9 else (2, y + 1)
    return f"Q{q}FY{fy % 100:02d}"


def window():
    """Q1FY21 .. the quarter being discussed on calls this month, newest first"""
    cur = quarter(time.strftime("%b %Y", time.gmtime(time.time() + 5.5 * 3600)))
    out, q, fy = [], 1, 21
    while True:
        k = f"Q{q}FY{fy:02d}"; out.append(k)
        if k == cur or fy > 40:
            break
        q, fy = (1, fy + 1) if q == 4 else (q + 1, fy)
    return out[::-1]


def get(url, binary=False, tries=3, timeout=40):
    for t in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "*/*", "Accept-Language": "en-IN,en;q=0.9"})
            with urllib.request.urlopen(req, timeout=timeout) as r:
                b = r.read(30_000_000)
                return b if binary else b.decode("utf-8", "ignore")
        except urllib.error.HTTPError as e:
            if e.code in (403, 404, 410):
                raise
            if e.code == 429:
                THROTTLED[0] += 1
            time.sleep(60 * (t + 1) if e.code == 429 else 5)
        except Exception:
            if t == tries - 1:
                raise
            time.sleep(5)
    raise RuntimeError("no response")


def calls_from(page):
    m = re.search(r'<section id="documents".*?</section>', page, re.S)
    cc = re.search(r"Concalls.*?</ul>", m.group(0), re.S) if m else None
    out = []
    for li in re.findall(r"<li[^>]*>(.*?)</li>", cc.group(0), re.S) if cc else []:
        d = re.search(r'<div[^>]*class="[^"]*ink-600[^"]*"[^>]*>(.*?)</div>', li, re.S)
        links = {TX(lbl): u for u, lbl in re.findall(r'href="([^"]+)"[^>]*>(.*?)</a>', li, re.S)}
        date = TX(d.group(1)) if d else None
        if links.get("Transcript"):
            out.append(dict(date=date, quarter=quarter(date), transcript=links["Transcript"]))
    return out


def pdf_text(data):
    from pypdf import PdfReader
    return "\n".join((pg.extract_text() or "") for pg in PdfReader(io.BytesIO(data)).pages)


# ------------------------------------------------------------------ load state
U = json.load(open(os.path.join(ST, "universe.json")))
CALLS = {int(k): v for k, v in json.load(open(os.path.join(ST, "calls.json"))).items()}
RES = {}
if os.path.exists(os.path.join(ST, "res.jsonl")):
    for line in open(os.path.join(ST, "res.jsonl")):
        if line.strip():
            r = json.loads(line); RES[(r["rank"], r["id"])] = r
W = window()
log(f"universe {len(U)}, call lists {len(CALLS)}, scored calls {len(RES)}, window {W[-1]}..{W[0]}")


def save():
    json.dump({str(k): v for k, v in sorted(CALLS.items())}, open(os.path.join(ST, "calls.json"), "w"), separators=(",", ":"))
    with open(os.path.join(ST, "res.jsonl.tmp"), "w") as fh:
        for k in sorted(RES):
            fh.write(json.dumps(RES[k], separators=(",", ":")) + "\n")
    os.replace(os.path.join(ST, "res.jsonl.tmp"), os.path.join(ST, "res.jsonl"))


# ------------------------------------------------------------------ 1. refresh call lists, stalest first
n_ref = n_new = 0
def age_days(rk):
    t = CALLS.get(rk, {}).get("refreshed")
    return (time.time() - time.mktime(time.strptime(t[:16], "%Y-%m-%d %H:%M"))) / 86400 if t else 999


def priority(u):
    """0 = hosts calls but this quarter's call not seen yet (every 3 days), 1 = other hosts (14 days), 2 = never hosts (30 days)"""
    qs = {c.get("quarter") for c in CALLS.get(u["rank"], {}).get("calls", [])}
    hosts = bool(qs & set(W[:6])); a = age_days(u["rank"])
    if hosts and W[0] not in qs:
        return 0 if a >= 3 else 9
    if hosts:
        return 1 if a >= 14 else 9
    return 2 if a >= 30 else 9


order = sorted((u for u in U if priority(u) < 9), key=lambda u: (priority(u), -age_days(u["rank"])))
log("due for a call-list check:", {k: sum(1 for u in U if priority(u) == k) for k in (0, 1, 2)}, "(0 = awaiting this quarter's call, 1 = other hosts, 2 = no calls)")
for u in order[:3] if PROBE else order:
    if time.time() - T0 > REFRESH_S:
        break
    if not u.get("url"):
        continue
    try:
        page = get(u["url"])
        calls = calls_from(page)
        old = {c["transcript"] for c in CALLS.get(u["rank"], {}).get("calls", [])}
        n_new += sum(1 for c in calls if c["transcript"] not in old)
        CALLS[u["rank"]] = dict(refreshed=time.strftime("%Y-%m-%d %H:%M"), calls=calls)
        n_ref += 1
        if PROBE:
            log("probe screener", u["nse"], len(calls), "calls with transcript")
    except Exception as e:
        log("screener failed", u["nse"], type(e).__name__, str(e)[:80])
        CALLS.setdefault(u["rank"], {"calls": []})["refreshed"] = time.strftime("%Y-%m-%d %H:%M")   # try others first next time
    time.sleep(PAUSE)
log(f"refreshed {n_ref} call lists, {n_new} new transcript links, Screener throttled {THROTTLED[0]} times")

# ------------------------------------------------------------------ 2. download + score new transcripts
byrank = {u["rank"]: u for u in U}
todo = []
for rk, c in CALLS.items():
    for x in c.get("calls") or []:
        if x.get("quarter") in W and x.get("transcript"):
            k = (rk, cid(x["transcript"])); r = RES.get(k)
            retry = r and r.get("status") == "download failed" and r.get("tries", 1) < 3 and \
                time.time() - time.mktime(time.strptime(r["done"][:10], "%Y-%m-%d")) > 7 * 86400
            if not r or retry:
                todo.append((W.index(x["quarter"]), rk, x))
todo.sort(key=lambda t: (t[0], t[1]))
seen = set(); n_ok = n_fail = 0
log(f"{len(todo)} transcripts to fetch")
if PROBE:   # two exchange filings and two company-site links
    bse = [t for t in todo if "bseindia.com" in t[2]["transcript"]]
    todo = bse[:2] + [t for t in todo if t not in bse][:2]
for _, rk, x in todo:
    if time.time() - T0 > REFRESH_S + FETCH_S:
        break
    k = (rk, cid(x["transcript"]))
    if k in seen:
        continue
    seen.add(k); u = byrank.get(rk, {})
    prev = RES.get(k) or {}
    base = dict(rank=rk, id=k[1], nse=u.get("nse"), date=x["date"], quarter=x["quarter"], url=x["transcript"],
                done=time.strftime("%Y-%m-%d %H:%M:%S"), tries=prev.get("tries", 0) + 1)
    try:
        data = get(html.unescape(x["transcript"]).replace(" ", "%20"), binary=True, timeout=60)
        if not data.startswith(b"%PDF"):
            raise ValueError("not a PDF")
        text = pdf_text(data)
        if len(text) < 2000:
            base["status"] = "unreadable"
        else:
            r = score(text); r.pop("snippets", None); base.update(r)
            base["status"] = "ok" if r["structured"] else "no Q&A detected"
        n_ok += 1
    except Exception as e:
        base["status"] = "download failed"; base["error"] = f"{type(e).__name__}: {str(e)[:100]}"; n_fail += 1
    RES[k] = base
    log(rk, u.get("nse"), x["quarter"], base["status"], f"analysts={base.get('analysts', '-')} congrats={base.get('congrats', '-')}", base.get("error", ""), x["transcript"][:70] if PROBE else "")
    time.sleep(0.8)
log(f"fetched {n_ok}, failed {n_fail}")
save()

# ------------------------------------------------------------------ 3. build data/congrats.json
FY = lambda q: q[2:]
YEARS = sorted({FY(q) for q in W}, reverse=True)
by_cq = {}
for r in RES.values():
    if r.get("status") == "ok":
        by_cq.setdefault((r["rank"], r["quarter"]), []).append(r)
companies = []
for u in U:
    rk = u["rank"]; q = {}
    for k in W:
        rs = by_cq.get((rk, k))
        if rs:
            b = max(rs, key=lambda r: r.get("analysts", 0))        # the results call, not an investor day
            q[k] = dict(i=b["index"], a=b["analysts"], c=b["congrats"], w=b["analysts_congrats"], p=b.get("congrats_personal", 0), u=b["url"])
    for y in YEARS:
        rs = [q[k] for k in W if FY(k) == y and q.get(k, {}).get("a")]
        if rs:
            A = sum(r["a"] for r in rs); Wn = sum(r["w"] for r in rs)
            q[y] = dict(i=round(Wn / A, 4), a=A, w=Wn, c=sum(r["c"] for r in rs), p=sum(r["p"] for r in rs), nq=len(rs))
    companies.append((u, q))


def market(keys_of):
    out = []
    for key in keys_of:
        rows = [(u, x) for u, q in companies for k, x in q.items() if k in W and (k == key or FY(k) == key) and x.get("a", 0) >= 2]
        if not rows:
            continue
        A = sum(x["a"] for _, x in rows); Wn = sum(x["w"] for _, x in rows)
        out.append(dict(q=key, n=len(rows), pooled=round(Wn / A, 4), any=round(sum(1 for _, x in rows if x["w"] > 0) / len(rows), 4),
                        congrats=sum(x["c"] for _, x in rows), analysts=A, personal=sum(x["p"] for _, x in rows),
                        companies=len({u["rank"] for u, _ in rows}) if key[0] == "F" else None))
    return out


cc = json.load(open(os.path.join(SITE, "data", "cc_index.json")))
BSE = cc.get("bse") or ""; seg = {c[0]: c[3] for c in cc["companies"]}
QS = W[:8]; cos = []
for u, q in companies:
    per = {k: [q[k]["c"], q[k]["a"], q[k]["w"]] for k in QS if q.get(k, {}).get("a")}
    per.update({y: [q[y]["c"], q[y]["a"], q[y]["w"], q[y]["nq"]] for y in YEARS if q.get(y, {}).get("a")})
    if not per:
        continue
    last = next((k for k in W if q.get(k, {}).get("u") and q[k].get("a")), None)
    url = q[last]["u"] if last else None
    if url and BSE and url.startswith(BSE):
        url = "~" + url[len(BSE):]
    cos.append([u["nse"], u["name"], u.get("sector") or "Unclassified", seg.get(u["nse"], "Other"), per, last, url])
out = dict(generated=time.strftime("%Y-%m-%dT%H:%M+05:30", time.gmtime(time.time() + 5.5 * 3600)), window=W, quarters=QS, years=YEARS,
           bse=BSE, universe=len(U), market=market(W), market_fy=market(YEARS), companies=cos)
for m in out["market"]:
    m.pop("companies")
path = os.path.join(SITE, "data", "congrats.json")
if not PROBE:
    json.dump(out, open(path, "w"), separators=(",", ":"))
log(f"{'probe: not written' if PROBE else 'wrote'} {path}: {len(cos)} companies, latest {out['market'][0]['q']} pooled {out['market'][0]['pooled']}")
