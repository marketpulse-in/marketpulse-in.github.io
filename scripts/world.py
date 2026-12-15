#!/usr/bin/env python3
"""World markets for the Overview heatmap: ~45 indices, currencies, commodities and crypto. Stdlib only.

Usage: world.py END_EPOCH        (run by .github/workflows/world.yml inside a checkout; loops until END_EPOCH)
       world.py --once FILE      (one snapshot written to FILE, nothing pushed; for testing)

Every FAST seconds (10) it sends the snapshot as {"w": {...}} to the live relay (cloud/live-feed, the Cloudflare Worker that
feed.py uses; FEED_URL / FEED_KEY), which pushes it to every open page at once. Every 60 seconds (15 minutes at the
weekend) it also force-pushes ONE commit to the `world` branch, the fallback when the relay is unreachable:
  world.json          the latest snapshot
  w/<slot>.json       the same snapshot under its time-slot name, <slot> = epoch seconds rounded down to 60 (last 6 kept)
GitHub's raw server caches a path for 5 minutes, so the page reads w/<slot>.json (a new path each minute is fetched fresh).

Sources
  Yahoo Finance v7 spark (20 symbols a call, no key): official last price, previous close, day change, session times.
    A minute or so behind for most markets, ~15 minutes for some exchanges.
  Hyperliquid (public API, no key): perpetual futures that trade every second on its main exchange and on trade.xyz
    (S&P 500, Nasdaq-100, Nikkei 225, KOSPI 200, Nifty 50, gold, silver, oil, gas, copper, platinum, EUR, GBP, JPY, crypto).
    For each market that has one, `ref` is the perp's price at Yahoo's quote time (1-minute candle close), so the page can
    move the official change on with the perp every second: live change = (1 + chg) * (perp now / ref) - 1.
"""
import datetime as dt, json, os, subprocess, sys, time, urllib.parse, urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

IST = dt.timezone(dt.timedelta(hours=5, minutes=30))
UA = {"User-Agent": "Mozilla/5.0"}
HL = "https://api.hyperliquid.xyz/info"
KEEP = 6
FAST = 10          # seconds between relay updates
# id, name, region, Yahoo symbol (None = Hyperliquid only), Hyperliquid coin (None = Yahoo only), kind
MARKETS = [
    ("spx", "S&P 500", "am", "^GSPC", "xyz:SP500", "eq"), ("ndx", "Nasdaq 100", "am", "^NDX", "xyz:XYZ100", "eq"),
    ("dji", "Dow Jones", "am", "^DJI", None, "eq"), ("rut", "Russell 2000", "am", "^RUT", None, "eq"),
    ("tsx", "Canada TSX", "am", "^GSPTSE", None, "eq"), ("bvsp", "Brazil Bovespa", "am", "^BVSP", None, "eq"),
    ("mxx", "Mexico IPC", "am", "^MXX", None, "eq"),
    ("sx5e", "Euro Stoxx 50", "eu", "^STOXX50E", None, "eq"), ("dax", "Germany DAX", "eu", "^GDAXI", None, "eq"),
    ("ftse", "UK FTSE 100", "eu", "^FTSE", None, "eq"), ("cac", "France CAC 40", "eu", "^FCHI", None, "eq"),
    ("mib", "Italy FTSE MIB", "eu", "FTSEMIB.MI", None, "eq"), ("ibex", "Spain IBEX 35", "eu", "^IBEX", None, "eq"),
    ("aex", "Netherlands AEX", "eu", "^AEX", None, "eq"), ("smi", "Switzerland SMI", "eu", "^SSMI", None, "eq"),
    ("bist", "Turkey BIST 100", "eu", "XU100.IS", None, "eq"), ("ta125", "Israel TA-125", "eu", "^TA125.TA", None, "eq"),
    ("jse", "South Africa JSE", "eu", "^J203.JO", None, "eq"),
    ("nifty", "Nifty 50", "in", "^NSEI", "xyz:NIFTY", "eq"), ("sensex", "Sensex", "in", "^BSESN", None, "eq"),
    ("bank", "Nifty Bank", "in", "^NSEBANK", None, "eq"), ("mid", "Nifty Midcap 150", "in", "NIFTYMIDCAP150.NS", None, "eq"),
    ("n225", "Japan Nikkei 225", "ap", "^N225", "xyz:JP225", "eq"), ("hsi", "Hong Kong Hang Seng", "ap", "^HSI", None, "eq"),
    ("sse", "China Shanghai", "ap", "000001.SS", None, "eq"), ("csi", "China CSI 300", "ap", "000300.SS", None, "eq"),
    ("kospi", "Korea KOSPI", "ap", "^KS11", "xyz:KR200", "eq"), ("twii", "Taiwan TAIEX", "ap", "^TWII", None, "eq"),
    ("asx", "Australia ASX 200", "ap", "^AXJO", None, "eq"), ("sti", "Singapore STI", "ap", "^STI", None, "eq"),
    ("jkse", "Indonesia JCI", "ap", "^JKSE", None, "eq"), ("klse", "Malaysia KLCI", "ap", "^KLSE", None, "eq"),
    ("set", "Thailand SET", "ap", "^SET.BK", None, "eq"), ("nz50", "New Zealand NZX 50", "ap", "^NZ50", None, "eq"),
    ("gold", "Gold", "cm", "GC=F", "xyz:GOLD", "cm"), ("silver", "Silver", "cm", "SI=F", "xyz:SILVER", "cm"),
    ("wti", "WTI crude", "cm", "CL=F", "xyz:CL", "cm"), ("brent", "Brent crude", "cm", "BZ=F", "xyz:BRENTOIL", "cm"),
    ("ng", "Natural gas", "cm", "NG=F", "xyz:NATGAS", "cm"), ("cu", "Copper", "cm", "HG=F", "xyz:COPPER", "cm"),
    ("pt", "Platinum", "cm", "PL=F", "xyz:PLATINUM", "cm"),
    ("dxy", "US dollar index", "fx", "DX-Y.NYB", None, "fx"), ("eur", "EUR/USD", "fx", "EURUSD=X", "xyz:EUR", "fx"),
    ("gbp", "GBP/USD", "fx", "GBPUSD=X", "xyz:GBP", "fx"), ("jpy", "USD/JPY", "fx", "JPY=X", "xyz:JPY", "fx"),
    ("inr", "USD/INR", "fx", "INR=X", None, "fx"), ("cny", "USD/CNY", "fx", "CNY=X", None, "fx"),
    ("btc", "Bitcoin", "cx", None, "BTC", "cx"), ("eth", "Ether", "cx", None, "ETH", "cx"),
    ("sol", "Solana", "cx", None, "SOL", "cx"), ("xrp", "XRP", "cx", None, "XRP", "cx"),
]
REGIONS = [("am", "Americas"), ("eu", "Europe, Middle East & Africa"), ("in", "India"), ("ap", "Asia-Pacific"),
           ("cm", "Commodities"), ("fx", "Currencies"), ("cx", "Crypto")]


def get(url, data=None, timeout=25):
    h = dict(UA, **({"Content-Type": "application/json"} if data else {}))
    return json.loads(urllib.request.urlopen(urllib.request.Request(url, data=data, headers=h), timeout=timeout).read())


def hl(body):
    return get(HL, json.dumps(body).encode())


def yahoo(syms):
    out = {}
    for i in range(0, len(syms), 20):
        part = syms[i:i + 20]
        u = ("https://query1.finance.yahoo.com/v7/finance/spark?symbols=" + urllib.parse.quote(",".join(part))
             + "&range=1d&interval=1d")
        for t in range(3):
            try:
                for r in get(u)["spark"]["result"]:
                    out[r["symbol"]] = r["response"][0]["meta"]
                break
            except Exception as e:
                if t == 2:
                    print(f"WARN yahoo {part[0]}..: {type(e).__name__}: {str(e)[:120]}", flush=True)
                time.sleep(2 * (t + 1))
    return out


def perps():
    """coin -> (mid, prevDayPx) for the main exchange and trade.xyz."""
    want, out = {m[4] for m in MARKETS if m[4]}, {}
    for body in ({"type": "metaAndAssetCtxs"}, {"type": "metaAndAssetCtxs", "dex": "xyz"}):
        try:
            meta, ctx = hl(body)
            for u, c in zip(meta["universe"], ctx):
                if u["name"] in want:
                    px = float(c.get("midPx") or c.get("markPx") or 0)
                    if px > 0:
                        out[u["name"]] = (px, float(c.get("prevDayPx") or 0))
        except Exception as e:
            print(f"WARN hyperliquid {body.get('dex', 'main')}: {type(e).__name__}: {str(e)[:120]}", flush=True)
    return out


REF = {}   # (coin, quote time) -> perp price then; quote times of shut markets don't change, so each is fetched once


def ref_at(coin, ts):
    ts = ts - ts % 60    # one lookup per perp per minute of quote time (Hyperliquid's rate limit)
    k = (coin, ts)
    if k in REF:
        return REF[k]
    try:
        c = hl({"type": "candleSnapshot", "req": {"coin": coin, "interval": "1m", "startTime": (ts - 300) * 1000, "endTime": (ts + 60) * 1000}})
        c = [x for x in c if x["t"] <= ts * 1000]   # the candle of the quote's minute (its close = the price then)
        v = float(c[-1]["c"]) if c else None
    except Exception:
        return None   # try again next minute
    if len(REF) > 500:
        REF.clear()
    REF[k] = v
    return v


def snapshot():
    now = int(time.time())
    Y = yahoo([m[3] for m in MARKETS if m[3]])
    P = perps()
    rows = []
    for mid, name, reg, ysym, coin, kind in MARKETS:
        r = {"id": mid, "n": name, "r": reg, "k": kind}
        if coin:
            r["hl"] = coin
            if coin in P:
                r["mid"] = P[coin][0]
        if ysym:
            m = Y.get(ysym)
            if not m or not m.get("regularMarketPrice"):
                continue
            last, prev = m["regularMarketPrice"], m.get("chartPreviousClose") or m.get("previousClose")
            chg = m.get("regularMarketChangePercent")
            if chg is None and prev:
                chg = (last / prev - 1) * 100
            reg_p = (m.get("currentTradingPeriod") or {}).get("regular") or {}
            qt = int(m.get("regularMarketTime") or 0)
            # open: inside today's regular session and the quote is recent (holidays keep yesterday's quote)
            r.update(y=ysym, last=last, prev=prev, chg=round(chg, 3) if chg is not None else None, qt=qt,
                     ccy=m.get("currency"), tz=m.get("exchangeTimezoneName"),
                     s0=reg_p.get("start"), s1=reg_p.get("end"),
                     open=bool(reg_p.get("start") and reg_p["start"] <= now <= reg_p["end"] + 120 and now - qt < 3600))
            if coin and qt:
                v = ref_at(coin, qt)
                if v:
                    r["ref"] = v
        elif coin in P:   # Hyperliquid only (crypto): change vs 24 hours ago
            r.update(last=P[coin][0], prev=P[coin][1], chg=round((P[coin][0] / P[coin][1] - 1) * 100, 3) if P[coin][1] else None,
                     qt=now, open=True, h24=True, ccy="USD")
        else:
            continue
        rows.append(r)
    return {"t": now, "updated": dt.datetime.fromtimestamp(now, IST).strftime("%Y-%m-%d %H:%M:%S IST"),
            "regions": REGIONS, "m": rows,
            "source": "Yahoo Finance (official levels, about a minute delayed; some exchanges ~15 min); "
                      "Hyperliquid perpetuals (every second)"}


def git(*a, inp=None):
    return subprocess.run(["git", *a], input=inp, capture_output=True, text=True, check=True).stdout.strip()


def push(files, note):
    rows, sub = [], []
    for p, txt in files.items():
        sha = git("hash-object", "-w", "--stdin", inp=txt)
        (sub if p.startswith("w/") else rows).append(f"100644 blob {sha}\t{p.split('/', 1)[-1]}")
    rows.append(f"040000 tree {git('mktree', inp=chr(10).join(sub) + chr(10))}\tw")
    commit = git("commit-tree", git("mktree", inp="\n".join(rows) + "\n"), "-m", note)
    for k in range(3):
        if subprocess.run(["git", "push", "-q", "-f", "origin", f"{commit}:refs/heads/world"], capture_output=True).returncode == 0:
            return True
        time.sleep(3)
    print("WARN: push to world failed", flush=True)
    return False


class Relay:
    """{"w": snapshot} to the live relay over one WebSocket (/pubws); off without FEED_URL / FEED_KEY."""
    def __init__(self):
        self.url, self.key = os.environ.get("FEED_URL", "").strip().rstrip("/"), os.environ.get("FEED_KEY", "").strip()
        self.ws, self.retry, self.sent, self.ping = None, 0.0, 0, 0.0

    def send(self, snap):
        if not (self.url and self.key):
            return
        now = time.time()
        if self.ws is None:
            if now < self.retry:
                return
            try:
                from orderflow import WS   # stdlib WebSocket client
                self.ws = WS(self.url.split("://", 1)[1].split("/", 1)[0], "/pubws", {"Authorization": "Bearer " + self.key, "User-Agent": "marketpulse-world/1"})
                print(f"OK world: publishing to the live relay every {FAST} s", flush=True)
            except Exception as e:
                self.ws, self.retry = None, now + 60
                print(f"WARN world relay: {type(e).__name__}: {str(e)[:120]}", flush=True)
                return
        try:
            self.ws.send(json.dumps({"w": snap}, separators=(",", ":")))
            self.sent += 1   # the relay never writes to publishers, so there is nothing to read back
        except Exception as e:
            print(f"WARN world relay dropped: {type(e).__name__}: {str(e)[:120]}", flush=True)
            try:
                self.ws.close()
            except Exception:
                pass
            self.ws, self.retry = None, now + 5


def busy(t):
    """World markets trade from Monday morning in New Zealand (Sun ~20:00 UTC) to the US close (Fri ~21:00 UTC)."""
    d = dt.datetime.fromtimestamp(t, dt.timezone.utc)
    return not (d.weekday() == 5 and d.hour >= 1 or d.weekday() == 6 and d.hour < 20)


def main():
    if sys.argv[1:2] == ["--once"]:
        s = snapshot()
        open(sys.argv[2], "w").write(json.dumps(s, separators=(",", ":")))
        print(f"OK {len(s['m'])} markets, {sum(1 for r in s['m'] if 'ref' in r)} with a perp reference, "
              f"{sum(1 for r in s['m'] if r.get('open'))} open")
        return
    end, kept, n, last_push = float(sys.argv[1]), [], 0, 0
    relay = Relay()
    while time.time() < end:
        on = busy(time.time())
        try:
            s = snapshot()
            if len(s["m"]) >= 20:
                relay.send(s)
                step = 60 if on else 900
                if s["t"] // step != last_push // step:     # the GitHub copy: once a minute (15 at the weekend)
                    txt = json.dumps(s, separators=(",", ":"))
                    slot = s["t"] - s["t"] % 60
                    kept = [(k, v) for k, v in kept if k != slot][-(KEEP - 1):] + [(slot, txt)]
                    if push({"world.json": txt, **{f"w/{k}.json": v for k, v in kept}}, f"world: {s['updated']}"):
                        last_push, n = s["t"], n + 1
                        if n == 1 or n % 60 == 0:
                            print(f"OK {s['updated']}: {len(s['m'])} markets, {sum(1 for r in s['m'] if r.get('open'))} open, "
                                  f"{relay.sent} relay updates", flush=True)
            else:
                print(f"WARN: only {len(s['m'])} markets, not published", flush=True)
        except Exception as e:
            print(f"WARN world: {type(e).__name__}: {str(e)[:160]}", flush=True)
        step = FAST if on else 300
        nxt = (time.time() // step + 1) * step + 1
        if nxt >= end:
            break
        time.sleep(max(1.0, nxt - time.time()))


if __name__ == "__main__":
    main()
