#!/usr/bin/env python3
"""Real-time feed for the Live page: index levels, ATM straddle prices and paper-trading P&L twice a second. Stdlib only.

Runs as a background thread inside tick.py (which stays the source of truth every 30 s). After each 30-second tick,
tick.py hands over what to watch -- the indices, each expiry's ATM call + put and the spot it is measured against, and
the legs of every open paper position -- with Feed.watch(). The thread keeps one Angel One WebSocket (SmartAPI 2.0, its
own login, like orderflow.py) subscribed to those tokens and, every PUB_EVERY seconds when something changed, POSTs a
small JSON message to the relay (cloud/live-feed, a Cloudflare Worker + Durable Object), which pushes it to every open
page over a WebSocket:

  {"t": epoch, "updated": iso, "idx": {name: {last, prev, chg_pct, high, low}},
   "st": {underlying: {expiry: {strike, ce, pe, value, spot, pct_spot}}},
   "pt": {"py": {position id: mark P&L}, "rs": {...}}, "pm": {"py": {position id: [mark per leg]}, "rs": {...}}}

Paper P&L is marked exactly like paper.py: options at the bid/ask mid when the spread is within 5%, otherwise the
previous mark kept inside the bid/ask (paper.opx). It only re-marks positions; entries, exits, stop-losses and rolls
are still decided by paper.py on the 30-second tick, so both books stay identical.
Anything failing here only stops the fast feed; the 30-second files keep the page going.
Env: FEED_URL (https://mp-live.<subdomain>.workers.dev), FEED_KEY (shared secret for /pub). Either missing: off.
"""
import datetime as dt, json, os, struct, sys, threading, time, urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import orderflow as OF  # noqa: E402  (login with feed token, WS client)
import paper as PT  # noqa: E402  (opx)

IST = OF.IST
PUB_EVERY = float(os.environ.get("FEED_EVERY", "0.5"))   # twice a second; sent over one WebSocket to /pubws
POST_EVERY = 2.0     # fallback when the publishing WebSocket is down: POST /pub no more often than this (free-plan request limit)
STALE = 120          # stop publishing when tick.py has not refreshed the watch list for this long (seconds)
XT = {"NSE": 1, "NFO": 2, "BSE": 3, "BFO": 4, "MCX": 5}


def parse(b):
    """Any SmartAPI v2 packet: mode 1 LTP (51 bytes), 2 Quote (123), 3 SnapQuote (379). Prices in paise."""
    if len(b) < 51 or b[0] not in (1, 2, 3):
        return None
    q = lambda o: struct.unpack_from("<q", b, o)[0]
    p = {"tok": b[2:27].split(b"\0")[0].decode(errors="replace"), "ltp": q(43) / 100}
    if len(b) >= 123:
        p.update(h=q(99) / 100, l=q(107) / 100, c=q(115) / 100)
    if len(b) >= 379 and b[0] == 3:
        s = OF.parse_snap(b)
        if s:
            p["bid"] = s["bids"][0][0] if s["bids"] else 0.0
            p["ask"] = s["asks"][0][0] if s["asks"] else 0.0
    return p


def as_quote(p):
    """A packet in the shape paper.opx expects (REST quote with depth)."""
    return {"ltp": p.get("ltp"), "depth": {"buy": [{"price": p.get("bid") or 0}], "sell": [{"price": p.get("ask") or 0}]}}


class Feed(threading.Thread):
    def __init__(self, end):
        super().__init__(daemon=True)
        self.url = os.environ.get("FEED_URL", "").strip().rstrip("/")
        self.key = os.environ.get("FEED_KEY", "").strip()
        self.end = end
        self.ctx, self.ctx_t = None, 0.0
        self.q = {}          # token -> latest packet
        self.marks = {}      # (engine, position id, token) -> running mark between ticks
        self.sent = self.fails = 0

    @property
    def on(self):
        return bool(self.url and self.key)

    def ws_url(self):
        return ("wss://" + self.url.split("://", 1)[-1] + "/ws") if self.on else None

    def watch(self, ctx):
        """ctx = {"idx": [(name, exch, token)], "st": {(u, expiry): {strike, exch, ce, pe, src: (exch, token)}},
                  "open": {"py": [positions], "rs": [positions]}}  -- called by tick.py after every 30-second tick."""
        self.marks = {}
        self.ctx, self.ctx_t = ctx, time.time()

    def tokens(self, ctx):
        """{(exchangeType, mode): set(tokens)}: indices and spot sources in Quote mode, options in SnapQuote."""
        want = {}
        add = lambda x, t, m: want.setdefault((XT.get(x, 1), m), set()).add(str(t))
        for _, x, t in ctx.get("idx", []):
            add(x, t, 2)
        for v in ctx.get("st", {}).values():
            add(v["src"][0], v["src"][1], 2)
            add(v["exch"], v["ce"], 3); add(v["exch"], v["pe"], 3)
        for ps in ctx.get("open", {}).values():
            for p in ps or []:
                for l in p.get("legs", []):
                    add(l["exch"], l["tok"], 3)
        return want

    def message(self, ctx, now):
        Q = self.q
        out = {"t": int(now.timestamp()), "updated": now.isoformat(timespec="seconds"), "idx": {}, "st": {}, "pt": {}, "pm": {}}
        for name, _, t in ctx.get("idx", []):
            p = Q.get(str(t))
            if p and p["ltp"] > 0:
                prev = p.get("c") or None
                out["idx"][name] = {"last": p["ltp"], "prev": prev, "chg_pct": round((p["ltp"] / prev - 1) * 100, 2) if prev else None,
                                    "high": p.get("h") or None, "low": p.get("l") or None}
        for (u, e), v in ctx.get("st", {}).items():
            ce, pe, sp = Q.get(str(v["ce"])), Q.get(str(v["pe"])), Q.get(str(v["src"][1]))
            if not (ce and pe and sp and ce["ltp"] > 0 and pe["ltp"] > 0 and sp["ltp"] > 0):
                continue
            val = round(ce["ltp"] + pe["ltp"], 2)
            out["st"].setdefault(u, {})[e] = {"strike": v["strike"], "ce": ce["ltp"], "pe": pe["ltp"], "value": val,
                                             "spot": round(sp["ltp"], 2), "pct_spot": round(val / sp["ltp"] * 100, 3)}
        for eng, ps in ctx.get("open", {}).items():
            got, marks = {}, {}
            for p in ps or []:
                tot, ok, ms = p.get("booked", 0.0), True, []
                for l in p.get("legs", []):
                    k = (eng, p.get("id"), l["tok"])
                    prev = self.marks.get(k, l.get("mark"))
                    pk = Q.get(str(l["tok"]))
                    # calendar far legs priced by the engines' model (no usable market): keep the book's mark
                    m = l.get("mark") if l.get("model") else PT.opx(as_quote(pk), prev) if pk else prev
                    if not m:
                        ok = False; break
                    self.marks[k] = m
                    ms.append(m)
                    tot += l["side"] * (m - l["entry"]) * l["qty"]
                if ok and p.get("id"):
                    got[p["id"]], marks[p["id"]] = round(tot, 2), ms
            if got:
                out["pt"][eng], out["pm"][eng] = got, marks
        return out

    def publish(self, msg):
        body = json.dumps(msg, separators=(",", ":")).encode()
        now = time.time()
        if getattr(self, "pws", None) is None and now >= getattr(self, "pws_retry", 0):
            try:
                host = self.url.split("://", 1)[1].split("/", 1)[0]
                self.pws = OF.WS(host, "/pubws", {"Authorization": "Bearer " + self.key, "User-Agent": "marketpulse-feed/1"})
                self.pws_t = now
                print("OK feed: publishing over a WebSocket (twice a second)", flush=True)
            except Exception as e:
                self.pws, self.pws_retry = None, now + 60
                print(f"WARN feed: publishing WebSocket refused, using POST every {POST_EVERY:.0f} s: {type(e).__name__}: {str(e)[:120]}", flush=True)
        if self.pws is not None:
            try:
                self.pws.send(body); self.pws_t = now
                self.sent += 1; self.fails = 0
                if self.sent == 1 or self.sent % 3600 == 0:
                    print(f"OK feed: {self.sent} updates sent ({len(msg['idx'])} indices, {sum(len(v) for v in msg['st'].values())} straddles, "
                          f"{sum(len(v) for v in msg['pt'].values())} paper positions)", flush=True)
                return
            except Exception as e:
                print(f"WARN feed: publishing WebSocket dropped: {type(e).__name__}: {str(e)[:120]}", flush=True)
                self.pws_close(); self.pws_retry = now + 5
        if now - getattr(self, "post_t", 0) < POST_EVERY:
            return
        self.post_t = now
        req = urllib.request.Request(self.url + "/pub", data=body, method="POST",
                                     headers={"Authorization": "Bearer " + self.key, "Content-Type": "application/json",
                                              "User-Agent": "marketpulse-feed/1"})   # Cloudflare refuses Python's default agent (error 1010)
        try:
            urllib.request.urlopen(req, timeout=5).read()
            self.sent += 1; self.fails = 0
            if self.sent == 1 or self.sent % 900 == 0:
                print(f"OK feed: {self.sent} updates sent ({len(msg['idx'])} indices, {sum(len(v) for v in msg['st'].values())} straddles, "
                      f"{sum(len(v) for v in msg['pt'].values())} paper positions)", flush=True)
        except Exception as e:
            self.fails += 1
            if self.fails in (1, 10) or self.fails % 300 == 0:
                print(f"WARN feed: publish failed x{self.fails}: {type(e).__name__}: {str(e)[:120]}", flush=True)

    def pws_close(self):
        try:
            if getattr(self, "pws", None) is not None:
                self.pws.close()
        except Exception:
            pass
        self.pws = None

    def pws_keep(self, t):
        # keep the publishing socket open through quiet spells (answered by the relay without waking it)
        if getattr(self, "pws", None) is not None and t - self.pws_t > 30:
            try:
                self.pws.send("ping"); self.pws_t = t
                while self.pws.recv() is not None:   # drain the 'pong' replies
                    pass
            except Exception:
                self.pws_close()

    def run(self):
        if not self.on:
            print("SKIP feed: FEED_URL / FEED_KEY not set (page stays on 30-second updates)", flush=True)
            return
        while time.time() < self.end:
            if not self.ctx or time.time() - self.ctx_t > STALE:
                time.sleep(5); continue
            ws = None
            try:
                auth = OF.login()
                if not auth:
                    print("SKIP feed: Angel One secrets not set", flush=True); return
                ws = OF.WS(OF.HOST, OF.PATH, {"Authorization": auth["jwt"], "x-api-key": auth["key"],
                                              "x-client-code": auth["client"], "x-feed-token": auth["feed"]})
                subbed, ping, last_pub, last_sig = {}, time.time(), 0.0, None
                print("OK feed: connected to the Angel One live feed", flush=True)
                while time.time() < self.end:
                    ctx = self.ctx
                    if time.time() - self.ctx_t > STALE:
                        break                                   # markets shut / ticker stopped: hang up
                    want = self.tokens(ctx)
                    for (xt, mode), toks in want.items():
                        new = sorted(toks - subbed.get((xt, mode), set()))
                        for i in range(0, len(new), 200):
                            ws.send(json.dumps({"correlationID": "mpfeed", "action": 1,
                                                "params": {"mode": mode, "tokenList": [{"exchangeType": xt, "tokens": new[i:i + 200]}]}}))
                        if new:
                            subbed.setdefault((xt, mode), set()).update(new)
                    m = ws.recv()
                    t = time.time()
                    if m and m[0] == 2:
                        p = parse(m[1])
                        if p and p["ltp"] > 0:
                            old = self.q.get(p["tok"])
                            if old and "bid" in old and "bid" not in p:
                                p.update(bid=old["bid"], ask=old["ask"])
                            self.q[p["tok"]] = p
                    if t - ping > 25:
                        ws.send("ping"); ping = t
                    self.pws_keep(t)
                    if t - last_pub >= PUB_EVERY:
                        msg = self.message(ctx, dt.datetime.now(IST))
                        sig = json.dumps([msg["idx"], msg["st"], msg["pt"]], sort_keys=True)
                        if (msg["idx"] or msg["st"] or msg["pt"]) and sig != last_sig:
                            self.publish(msg); last_sig = sig
                        last_pub = t
            except Exception as e:
                print(f"WARN feed: {type(e).__name__}: {str(e)[:160]}", flush=True)
                time.sleep(10)
            finally:
                if ws:
                    ws.close()


if __name__ == "__main__" and sys.argv[1:] == ["--selftest"]:
    # message building + P&L marking on synthetic packets (no network)
    f = Feed(0)
    f.q = {"99926000": {"tok": "99926000", "ltp": 26010.5, "c": 25900.0, "h": 26050.0, "l": 25880.0},
           "1": {"tok": "1", "ltp": 120.0, "bid": 119.5, "ask": 120.5}, "2": {"tok": "2", "ltp": 95.0, "bid": 94.0, "ask": 96.0}}
    pos = {"id": "NIFTY-straddle-1", "booked": -50.0, "legs": [
        {"tok": "1", "exch": "NFO", "side": -1, "entry": 130.0, "mark": 128.0, "qty": 75},
        {"tok": "2", "exch": "NFO", "side": -1, "entry": 90.0, "mark": 92.0, "qty": 75}]}
    ctx = {"idx": [("Nifty 50", "NSE", "99926000")],
           "st": {("NIFTY", "2026-12-15"): {"strike": 26000.0, "exch": "NFO", "ce": "1", "pe": "2", "src": ("NSE", "99926000")}},
           "open": {"py": [pos], "rs": [pos]}}
    m = f.message(ctx, dt.datetime(2026, 12, 14, 10, 0, tzinfo=IST))
    assert m["idx"]["Nifty 50"]["chg_pct"] == round((26010.5 / 25900 - 1) * 100, 2), m["idx"]
    assert m["st"]["NIFTY"]["2026-12-15"]["value"] == 215.0, m["st"]
    exp = -50.0 + (-1) * (120.0 - 130.0) * 75 + (-1) * (95.0 - 90.0) * 75   # mids 120.0 and 95.0 (spreads within 5%)
    assert m["pt"]["py"]["NIFTY-straddle-1"] == exp == m["pt"]["rs"]["NIFTY-straddle-1"], (m["pt"], exp)
    assert m["pm"]["py"]["NIFTY-straddle-1"] == [120.0, 95.0], m["pm"]
    w = f.tokens(ctx)
    assert w[(1, 2)] == {"99926000"} and w[(2, 3)] == {"1", "2"}, w
    print("feed selftest ok:", json.dumps(m)[:200])
