#!/usr/bin/env python3
"""1-minute candles (Angel One historical API) for MCX gold, silver and crude oil. Stdlib only.

Usage: mcx_1min.py OUT_DIR [DAYS=30] [BAND=0.10] [EXPIRIES=2]
  futures: every listed futures contract (each fetched back until 2 empty 15-day chunks in a row)
  options: calls and puts of the EXPIRIES nearest option expiries, strikes within +/-BAND of the front futures price
Writes OUT_DIR/<NAME>_futures.csv and OUT_DIR/<NAME>_options.csv (time in IST, open, high, low, close, volume) and
OUT_DIR/summary.json. Angel serves only contracts that are still listed: anything that expired inside the window is missing.
Run by .github/workflows/mcx-1min.yml (needs the ANGEL_* secrets).
"""
import csv, datetime as dt, json, os, sys, time, urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import straddle as S  # noqa: E402  (login, post, quotes, SCRIP)

OUT = sys.argv[1]
DAYS = int(sys.argv[2]) if len(sys.argv) > 2 else 30
BAND = float(sys.argv[3]) if len(sys.argv) > 3 else 0.10
NEXP = int(sys.argv[4]) if len(sys.argv) > 4 else 2
NAMES = ["GOLD", "SILVER", "CRUDEOIL"]
CHUNK = dt.timedelta(days=15)          # Angel allows up to 30 days of 1-minute candles per call; stay well inside it
STATS = {"calls": 0, "throttled": 0, "failed": []}


def exp(r):
    return dt.datetime.strptime(r["expiry"], "%d%b%Y").date()


def hist(key, jwt, tok, frm, to):
    body = {"exchange": "MCX", "symboltoken": tok, "interval": "ONE_MINUTE",
            "fromdate": frm.strftime("%Y-%m-%d %H:%M"), "todate": to.strftime("%Y-%m-%d %H:%M")}
    hk = os.environ.get("ANGEL_HIST_API_KEY", "").strip() or key
    for wait in (0.4, 2, 10, 30, 60, 120):
        time.sleep(wait)
        try:
            STATS["calls"] += 1
            return S.post("/rest/secure/angelbroking/historical/v1/getCandleData", body, hk, jwt) or []
        except RuntimeError as e:
            if not any(m in str(e) for m in ("access rate", "AB1021", "Too many", "exceed")) or wait == 120:
                raise
            STATS["throttled"] += 1


def candles(key, jwt, tok, frm, to):
    """Newest chunk first, going back; stops after 2 empty chunks in a row (the contract was not listed / not trading
    yet), so a long window costs little for contracts that are only a few months old."""
    out, b, empty = {}, to, 0
    while b > frm and empty < 2:
        a = max(b - CHUNK, frm)
        got = hist(key, jwt, tok, a, b)
        for c in got:
            out[c[0]] = c[1:6]
        empty = 0 if got else empty + 1
        b = a
    return sorted(out.items())


def main():
    os.makedirs(OUT, exist_ok=True)
    key, jwt = S.login()
    if not key:
        sys.exit("SETUP: Angel One secrets not set")
    master = json.loads(urllib.request.urlopen(S.SCRIP, timeout=180).read())
    now = dt.datetime.now(S.IST).replace(second=0, microsecond=0)
    frm, today = now - dt.timedelta(days=DAYS), now.date()
    summary = {"from": frm.isoformat(), "to": now.isoformat(), "band": BAND, "expiries": NEXP, "underlyings": {}}
    for name in NAMES:
        rows = [r for r in master if r.get("exch_seg") == "MCX" and r.get("name") == name and r.get("expiry")
                and r.get("instrumenttype") in ("FUTCOM", "OPTFUT") and exp(r) >= today]
        futs = sorted((r for r in rows if r.get("instrumenttype") == "FUTCOM"), key=exp)
        opts = [r for r in rows if r.get("instrumenttype") == "OPTFUT"]
        if not futs:
            print(f"WARN {name}: no futures listed", flush=True)
            continue
        q = S.quotes(key, jwt, {"MCX": [futs[0]["token"]]}).get(futs[0]["token"]) or {}
        ref = float(q.get("ltp") or 0)
        exps = sorted({exp(r) for r in opts})[:NEXP]
        sel = sorted((r for r in opts if exp(r) in exps and ref and abs(float(r["strike"]) / 100 - ref) <= BAND * ref),
                     key=lambda r: (exp(r), float(r["strike"]), r["symbol"][-2:]))
        print(f"{name}: front future {futs[0]['symbol']} @ {ref}; {len(futs)} futures, {len(sel)} options "
              f"({', '.join(e.isoformat() for e in exps)}, strikes within ±{BAND:.0%})", flush=True)
        info = {"futures_price": ref, "option_expiries": [e.isoformat() for e in exps], "futures": {}, "options": 0, "option_rows": 0}
        with open(os.path.join(OUT, f"{name}_futures.csv"), "w", newline="") as f:
            w = csv.writer(f)
            w.writerow(["symbol", "token", "expiry", "time", "open", "high", "low", "close", "volume"])
            for r in futs:
                try:
                    c = candles(key, jwt, r["token"], frm, now)
                except Exception as e:
                    STATS["failed"].append(r["symbol"]); print(f"WARN {r['symbol']}: {e}", flush=True); continue
                for t, v in c:
                    w.writerow([r["symbol"], r["token"], exp(r).isoformat(), t, *v])
                info["futures"][r["symbol"]] = len(c)
        with open(os.path.join(OUT, f"{name}_options.csv"), "w", newline="") as f:
            w = csv.writer(f)
            w.writerow(["symbol", "token", "expiry", "strike", "type", "time", "open", "high", "low", "close", "volume"])
            for i, r in enumerate(sel, 1):
                try:
                    c = candles(key, jwt, r["token"], frm, now)
                except Exception as e:
                    STATS["failed"].append(r["symbol"]); print(f"WARN {r['symbol']}: {e}", flush=True); continue
                k = float(r["strike"]) / 100
                for t, v in c:
                    w.writerow([r["symbol"], r["token"], exp(r).isoformat(), f"{k:g}", r["symbol"][-2:], t, *v])
                info["options"] += 1
                info["option_rows"] += len(c)
                if i % 25 == 0:
                    print(f"  {name} options {i}/{len(sel)} ({info['option_rows']} rows, {STATS['throttled']} throttled)", flush=True)
        summary["underlyings"][name] = info
    summary["stats"] = STATS
    json.dump(summary, open(os.path.join(OUT, "summary.json"), "w"), indent=1)
    print("DONE " + json.dumps({n: {k: v for k, v in i.items() if k != "futures"} for n, i in summary["underlyings"].items()}), flush=True)
    print(f"calls {STATS['calls']}, throttled {STATS['throttled']}, failed {len(STATS['failed'])}", flush=True)


if __name__ == "__main__":
    main()
