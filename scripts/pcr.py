#!/usr/bin/env python3
"""Put-Call ratio (PCR) for Nifty and Bank Nifty, end of day, for the F&O positioning page. Stdlib only.

  python3 scripts/pcr.py                       # latest ~10 days, append to the history
  python3 scripts/pcr.py 2026-06-01 [END]      # backfill a range (resumable; skips days already stored)

Source: NSE F&O bhavcopy (reuses scripts/opt_data.py's fetch + parse). For each session it sums open interest and the
day's traded contracts across every listed option strike and expiry of the index:
  PCR (OI)     = total put OI / total call OI       -- the headline; > 1 = more puts open (often read as bearish/hedged)
  PCR (volume) = total put contracts / total call contracts
Writes pcr.json (last DAYS sessions of history + the latest reading per index); published to the `pcr` branch by
.github/workflows/pcr.yml and read by assets/app.js on the F&O page.
"""
import datetime as dt, json, os, sys, time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import opt_data as OD  # noqa: E402  (url, get, parse for the NSE F&O bhavcopy)

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
UNDER = ["NIFTY", "BANKNIFTY"]
DAYS = 260          # sessions of history kept (about a year)


def pcr_for(P):
    """P = parse() output for one underlying -> dict of OI / volume totals and ratios, or None if no options that day."""
    ce_oi = pe_oi = ce_vol = pe_vol = 0.0
    und = 0.0
    for exp, k, t, px, con, oi, u in P["opt"]:
        und = und or u
        if t == "CE":
            ce_oi += oi; ce_vol += con
        elif t == "PE":
            pe_oi += oi; pe_vol += con
    if ce_oi <= 0 and pe_oi <= 0:
        return None
    futs = sorted(P["fut"])
    return {"pcr_oi": round(pe_oi / ce_oi, 3) if ce_oi else None,
            "pcr_vol": round(pe_vol / ce_vol, 3) if ce_vol else None,
            "ce_oi": int(ce_oi), "pe_oi": int(pe_oi),
            "spot": round(und, 2) if und else (futs[0][1] if futs else None)}


def load(path):
    try:
        return json.load(open(path))
    except (OSError, ValueError):
        return {"hist": {u: {} for u in UNDER}}


def main():
    a = sys.argv[1:]
    today = dt.date.today()
    start = dt.date.fromisoformat(a[0]) if a else today - dt.timedelta(days=10)
    end = dt.date.fromisoformat(a[1]) if len(a) > 1 else today
    path = os.path.join(ROOT, "pcr.json")
    data = load(path)
    hist = data.setdefault("hist", {u: {} for u in UNDER})
    for u in UNDER:
        hist.setdefault(u, {})
    deadline = time.time() + 60 * float(os.environ.get("BUDGET_MIN", "45"))

    days = [start + dt.timedelta(days=i) for i in range((end - start).days + 1)]
    done = 0
    for d in days:
        if d.weekday() >= 5:
            continue
        iso = d.isoformat()
        if a and all(iso in hist[u] for u in UNDER):   # backfill: skip days already stored
            continue
        if time.time() > deadline:
            print("time budget reached; stopping", flush=True)
            break
        _, raw = OD.get(d)
        if not raw or raw == "ERROR":
            continue
        try:
            P = OD.parse(d, raw)
        except Exception as e:
            print(f"WARN parse {iso}: {type(e).__name__}: {str(e)[:120]}", flush=True)
            continue
        for u in UNDER:
            v = pcr_for(P.get(u, {"opt": [], "fut": []}))
            if v:
                hist[u][iso] = v
        done += 1

    # trim to the most recent DAYS sessions and build the latest-reading block
    out_hist, latest = {}, {}
    for u in UNDER:
        keep = dict(sorted(hist[u].items())[-DAYS:])
        out_hist[u] = keep
        ds = sorted(keep)
        if ds:
            cur = dict(keep[ds[-1]], date=ds[-1])
            if len(ds) > 1:
                cur["prev_oi"] = keep[ds[-2]].get("pcr_oi")
                cur["prev_date"] = ds[-2]
            latest[u] = cur
    data["hist"] = out_hist
    data["u"] = latest
    data["latest"] = max((latest[u]["date"] for u in latest), default=None)
    data["updated"] = dt.datetime.now(dt.timezone(dt.timedelta(hours=5, minutes=30))).isoformat(timespec="minutes")
    data["source"] = "NSE F&O bhavcopy: put OI / call OI across all strikes and expiries"
    json.dump(data, open(path, "w"), separators=(",", ":"))
    n = {u: len(out_hist[u]) for u in UNDER}
    print(f"OK pcr: processed {done} session(s), latest {data['latest']}; history {n}; "
          + " ".join(f"{u} OI={latest[u]['pcr_oi']}" for u in latest), flush=True)


if __name__ == "__main__":
    main()
