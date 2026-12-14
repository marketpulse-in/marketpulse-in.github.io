#!/usr/bin/env python3
"""Live Nifty 30-day volatility skew for the Volatility skew page, every 5 minutes in NSE hours. Stdlib only.

Same method as the nightly market-jobs nifty-skew/skew.py (see output/nifty-skew/README.md), on live Angel One quotes:
Black-76 with r = 6.5% and the same-expiry futures price as the forward; implied vols of out-of-the-money Nifty options
(bid/ask mid, spread within 10%, price >= 0.5); 25-delta put, 25-delta call and ATM read off the first two monthly
expiries with at least 7 days left, interpolated in total variance to 30 days. rr25 = put25 - call25.

Run by tick.py: plan(master, today) once a day, then compute(key, jwt, P, now) -> dict or None.
"""
import datetime as dt, math, os, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import paper as PT  # noqa: E402  (bs, implied_vol, bid_ask, quotes, RATE)

IST = PT.IST
EVERY = 300          # seconds between calculations
BAND = 0.08          # strikes within +-8% of the forward
STEP = 100           # every 100 points (Nifty lists 50)
MAX_SPREAD = 0.10
CLOSE = dt.time(15, 30)


def plan(master, today):
    """The first two monthly expiries (= NIFTY futures expiries) with >= 7 days left: futures token + {strike: {CE, PE}}."""
    futs, chain = {}, {}
    for r in master:
        if r.get("name") != "NIFTY" or r.get("exch_seg") != "NFO":
            continue
        try:
            e = dt.datetime.strptime(r["expiry"], "%d%b%Y").date()
        except (KeyError, ValueError):
            continue
        if r.get("instrumenttype") == "FUTIDX":
            futs[e] = r["token"]
        elif r.get("instrumenttype") == "OPTIDX":
            chain.setdefault(e, {}).setdefault(float(r["strike"]) / 100, {})[r["symbol"][-2:]] = r["token"]
    exps = [e for e in sorted(futs) if (e - today).days >= 7 and e in chain][:2]
    return [{"expiry": e, "fut": futs[e], "chain": chain[e]} for e in exps] if len(exps) == 2 else None


def years(e, now):
    x = dt.datetime.combine(e, CLOSE, IST)
    return max((x - now).total_seconds(), 900) / (365 * 86400)


def mid(q):
    b, a = PT.bid_ask(q)
    if b > 0 and a >= b:
        m = (a + b) / 2
        if a - b <= MAX_SPREAD * m and m >= 0.5:
            return m
    return None


def interp(pts, x):
    """pts: [(x, y)] sorted by x; linear interpolation at x (None outside the range)."""
    for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
        if x0 <= x <= x1:
            return y0 if x1 == x0 else y0 + (y1 - y0) * (x - x0) / (x1 - x0)
    return None


def last_px(q, floor):
    """After the close: the last traded price, like the nightly method's closes (traded today, volume above the floor)."""
    q = q or {}
    p, v = float(q.get("ltp") or 0), float(q.get("tradeVolume") or 0)
    return p if p >= 0.5 and v > 0 and v >= floor else None


def smile(F, T, chain, q, closed=False):
    """25-delta put / call and ATM vol for one expiry, from OTM option mids (or last prices after the close)."""
    df = math.exp(-PT.RATE * T)
    puts, calls, ivk = [], [], []
    floor = 0.0
    if closed:   # volume floor: 0.2% of the busiest selected strike (drops stale thin trades, as the nightly job does)
        vols = [float((q.get(l[("PE" if k <= F else "CE")]) or {}).get("tradeVolume") or 0) for k, l in chain.items()
                if abs(k / F - 1) <= BAND and not k % STEP and ("PE" if k <= F else "CE") in l]
        floor = 0.002 * max(vols or [0])
    for k, legs in chain.items():
        if abs(k / F - 1) > BAND or k % STEP:
            continue
        typ = "PE" if k <= F else "CE"
        if typ not in legs:
            continue
        m = last_px(q.get(legs[typ]), floor) if closed else mid(q.get(legs[typ]))
        if not m:
            continue
        iv = PT.implied_vol(F, k, T, m, typ, True)
        if not iv:
            continue
        d = PT.bs(F, k, T, iv, typ)[1] * df
        (puts if typ == "PE" else calls).append((d, iv))
        ivk.append((k, iv))
    puts.sort(); calls.sort(); ivk.sort()
    p25, c25, atm = interp(puts, -0.25), interp(calls, 0.25), interp(ivk, F)
    return (p25, c25, atm) if None not in (p25, c25, atm) else None


def compute(key, jwt, P, now, closed=False):
    if not P:
        return None
    fq = PT.quotes(key, jwt, {"NFO": {x["fut"] for x in P}})
    toks, Fs = set(), []
    for x in P:
        F = float((fq.get(x["fut"]) or {}).get("ltp") or 0)
        if F <= 0:
            return None
        Fs.append(F)
        for k, legs in x["chain"].items():
            if abs(k / F - 1) <= BAND and not k % STEP:
                typ = "PE" if k <= F else "CE"
                if typ in legs:
                    toks.add(legs[typ])
    q = PT.quotes(key, jwt, {"NFO": toks})
    res = []
    for x, F in zip(P, Fs):
        T = years(x["expiry"], now)
        s = smile(F, T, x["chain"], q, closed)
        if not s:
            return None
        res.append((T, s))
    (T1, s1), (T2, s2) = res
    T30 = 30 / 365
    def to30(a, b):   # total-variance interpolation (or extrapolation) to 30 days
        w = a * a * T1 + (b * b * T2 - a * a * T1) * (T30 - T1) / (T2 - T1)
        return math.sqrt(max(w, 1e-8) / T30) * 100
    put25, call25, atm = (to30(s1[i], s2[i]) for i in range(3))
    return {"t": now.isoformat(timespec="seconds"), "date": now.date().isoformat(), "rr25": round(put25 - call25, 2),
            "put25": round(put25, 2), "call25": round(call25, 2), "atm": round(atm, 2), "fut": round(Fs[0], 2),
            "expiries": [x["expiry"].isoformat() for x in P], "src": "last traded prices after the close" if closed else "bid/ask mids"}
