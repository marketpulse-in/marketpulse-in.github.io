#!/usr/bin/env python3
"""Bulk & block deals page data, daily and weekly. Stdlib only.

Usage: deals_data.py DIR
  DIR/d/{bulk,block}_YYYY-MM-DD.csv   NSE's own files, one per session (NSE only serves the latest day, so they are kept)
  DIR/deals.json                      written: {"latest", "days": {date: [rows]}} for the last DAYS sessions
Fetches today's bulk.csv / block.csv from NSE archives (the date comes from the file's Date column), saves them under d/,
drops files older than KEEP days, and rebuilds deals.json. Run by .github/workflows/deals-data.yml every weekday evening;
the result goes to the `deals` branch (one force-pushed commit, no Pages build) and assets/app.js reads it from there.
Row: {kind, symbol, name, client, side "Buy"/"Sell", qty, price, value_cr}. NSE often lists a block trade in the bulk
file too; only the block copy is kept (same rule as market-jobs cloud/publish_site.py).
"""
import csv, datetime as dt, io, json, os, sys, time, urllib.request

URL = "https://nsearchives.nseindia.com/content/equities/{}.csv"
DAYS, KEEP = 15, 60


def num(v):
    try:
        return float(str(v).replace(",", ""))
    except (TypeError, ValueError):
        return None


def fetch(root):
    os.makedirs(os.path.join(root, "d"), exist_ok=True)
    got = []
    for kind in ("bulk", "block"):
        txt = None
        for t in range(3):
            try:
                txt = urllib.request.urlopen(urllib.request.Request(URL.format(kind), headers={"User-Agent": "Mozilla/5.0"}), timeout=30).read().decode("utf-8", "ignore")
                break
            except Exception as e:
                print(f"WARN {kind}: {type(e).__name__}: {str(e)[:120]}", flush=True); time.sleep(5 * (t + 1))
        rows = list(csv.reader(io.StringIO(txt or "")))
        if len(rows) < 2 or rows[0][0].strip() != "Date":
            print(f"{kind}: nothing to save", flush=True); continue
        try:
            day = dt.datetime.strptime(rows[1][0].strip(), "%d-%b-%Y").date()
        except ValueError:
            print(f"{kind}: no deals today ({rows[1][0][:30]})", flush=True); continue
        open(os.path.join(root, "d", f"{kind}_{day}.csv"), "w").write(txt)
        got.append(f"{kind}_{day}")
    return got


def parse(path, kind):
    out = []
    for r in csv.DictReader(open(path, encoding="utf-8", errors="ignore")):
        r = {k.strip(): (v or "").strip() for k, v in r.items() if k}
        q, p = num(r.get("Quantity Traded")), num(r.get("Trade Price / Wght. Avg. Price"))
        if q is None or p is None:
            continue
        out.append(dict(kind=kind, symbol=r.get("Symbol"), name=r.get("Security Name"), client=r.get("Client Name"),
                        side=(r.get("Buy/Sell") or "").title(), qty=q, price=p, value_cr=round(q * p / 1e7, 2)))
    return out


def build(root):
    d = os.path.join(root, "d")
    cut = (dt.date.today() - dt.timedelta(days=KEEP)).isoformat()
    files = {}
    for f in sorted(os.listdir(d)):
        kind, _, day = f[:-4].partition("_")
        if not f.endswith(".csv") or kind not in ("bulk", "block"):
            continue
        if day < cut:
            os.remove(os.path.join(d, f)); continue
        files.setdefault(day, {})[kind] = os.path.join(d, f)
    days = {}
    for day in sorted(files)[-DAYS:]:
        rows = [r for k in ("bulk", "block") if k in files[day] for r in parse(files[day][k], k)]
        blocks = {(r["symbol"], r["client"], r["side"], r["qty"], r["price"]) for r in rows if r["kind"] == "block"}
        days[day] = [r for r in rows if r["kind"] == "block" or (r["symbol"], r["client"], r["side"], r["qty"], r["price"]) not in blocks]
    out = {"latest": max(days) if days else None, "days": days,
           "updated": dt.datetime.now(dt.timezone(dt.timedelta(hours=5, minutes=30))).isoformat(timespec="minutes"),
           "source": "NSE bulk.csv / block.csv (saved every evening)"}
    json.dump(out, open(os.path.join(root, "deals.json"), "w"), separators=(",", ":"))
    print(f"OK deals: {len(days)} sessions, latest {out['latest']} ({len(days.get(out['latest'], []))} trades)", flush=True)


if __name__ == "__main__":
    root = sys.argv[1]
    if "--no-fetch" not in sys.argv:
        print("saved:", " ".join(fetch(root)) or "nothing new", flush=True)
    build(root)
