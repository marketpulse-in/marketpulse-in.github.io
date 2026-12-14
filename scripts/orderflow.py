#!/usr/bin/env python3
"""Order flow for Nifty and Bank Nifty near-month futures, from Angel One's live feed. Stdlib only.

Usage: orderflow.py END_EPOCH          (started by live.sh next to tick.py; runs NSE hours until END_EPOCH)
       orderflow.py --probe            (connect, print the first parsed packets, exit: checks login + feed + parser)
       orderflow.py --selftest         (run the aggregator on synthetic ticks, no network)

Feed: SmartAPI WebSocket 2.0, SnapQuote mode (LTP, last traded qty, day volume, total bid/ask quantity, best 5 levels, OI),
one packet per change. Each rise in day volume is traded volume since the previous packet; it is called a BUY when it
printed at/above the previous best ask, a SELL at/below the previous best bid, otherwise by the tick rule (up = buy,
down = sell, unchanged = same side as before). This is the standard way to read aggressor side from a retail feed: it is
an estimate, since a packet can bundle several trades.

Published to the `of` branch (one force-pushed commit, like `live`):
  today.json            the whole session so far: 1-minute bars with footprint levels, CVD, book imbalance, large prints
  o/<slot>.json         the last 12 minutes, every 30 s (<slot> = epoch seconds rounded down to 30; raw.githubusercontent
                        caches a path for 5 minutes, so the page reads new paths to stay live). Last 12 kept.
  days/<date>.json      finished sessions (last 10 kept); days.json lists them
"""
import base64, datetime as dt, json, os, random, socket, ssl, struct, subprocess, sys, time, urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import straddle as S  # noqa: E402  (post, totp, SCRIP, IST)

IST = S.IST
HOST, PATH = "smartapisocket.angelone.in", "/smart-stream"
SYMS = [("NIFTY", "Nifty", 5.0), ("BANKNIFTY", "Bank Nifty", 10.0)]   # name in scrip master, label, footprint row size (points)
OPEN, CLOSE = dt.time(9, 15), dt.time(15, 30)
PUSH_EVERY = 30
FAST_EVERY = 0.5     # large prints + last price to the live relay (FastPub), twice a second
KEEP_SLOTS, KEEP_DAYS, RECENT_MIN = 12, 10, 12
BIG_LOTS = 25        # a volume burst of at least this many lots is listed as a large print


# ------------------------------------------------------------------ login + contracts
def login():
    env = {k: os.environ.get("ANGEL_" + k, "").strip() for k in ("API_KEY", "CLIENT_ID", "PIN", "TOTP_SECRET")}
    if not all(env.values()):
        return None
    d = S.post("/rest/auth/angelbroking/user/v1/loginByPassword",
               {"clientcode": env["CLIENT_ID"], "password": env["PIN"], "totp": S.totp(env["TOTP_SECRET"])}, env["API_KEY"])
    return {"key": env["API_KEY"], "client": env["CLIENT_ID"], "jwt": d["jwtToken"], "feed": d["feedToken"]}


def futures(master, today):
    """Near-month future per index; on its expiry day, the next month (volume has moved there)."""
    out = {}
    for name, label, row in SYMS:
        fs = []
        for r in master:
            if r.get("exch_seg") == "NFO" and r.get("instrumenttype") == "FUTIDX" and r.get("name") == name:
                try: e = dt.datetime.strptime(r["expiry"], "%d%b%Y").date()
                except Exception: continue
                if e > today: fs.append((e, r))
        if fs:
            e, r = min(fs, key=lambda x: x[0])
            out[r["token"]] = {"name": name, "label": label, "row": row, "symbol": r["symbol"], "expiry": e.isoformat(),
                               "lot": int(float(r.get("lotsize") or 1)), "tick": float(r.get("tick_size") or 5) / 100}
    return out


# ------------------------------------------------------------------ minimal websocket client (RFC 6455)
class WS:
    def __init__(self, host, path, headers):
        raw = socket.create_connection((host, 443), timeout=20)
        self.s = ssl.create_default_context().wrap_socket(raw, server_hostname=host)
        key = base64.b64encode(os.urandom(16)).decode()
        h = [f"GET {path} HTTP/1.1", f"Host: {host}", "Upgrade: websocket", "Connection: Upgrade",
             f"Sec-WebSocket-Key: {key}", "Sec-WebSocket-Version: 13"] + [f"{k}: {v}" for k, v in headers.items()]
        self.s.sendall(("\r\n".join(h) + "\r\n\r\n").encode())
        resp = b""
        while b"\r\n\r\n" not in resp:
            c = self.s.recv(4096)
            if not c: raise ConnectionError("closed during handshake")
            resp += c
        head, self.buf = resp.split(b"\r\n\r\n", 1)
        if b" 101 " not in head.split(b"\r\n")[0]:
            raise ConnectionError("handshake refused: " + head.split(b"\r\n")[0].decode(errors="replace"))
        self.s.settimeout(1.0)

    def send(self, data, op=1):
        if isinstance(data, str): data = data.encode()
        m = os.urandom(4); n = len(data)
        hdr = bytes([0x80 | op]) + (bytes([0x80 | n]) if n < 126 else bytes([0x80 | 126]) + struct.pack(">H", n) if n < 65536 else bytes([0x80 | 127]) + struct.pack(">Q", n))
        self.s.sendall(hdr + m + bytes(b ^ m[i % 4] for i, b in enumerate(data)))

    def _need(self, k):
        while len(self.buf) < k:
            c = self.s.recv(65536)
            if not c: raise ConnectionError("socket closed")
            self.buf += c

    def recv(self):
        """One message (op, payload) or None on a 1 s timeout."""
        msg, op0 = b"", None
        while True:
            try: self._need(2)
            except socket.timeout:
                if msg or self.buf: continue
                return None
            b0, b1 = self.buf[0], self.buf[1]; n = b1 & 0x7F; i = 2
            if n == 126: self._need(4); n = struct.unpack(">H", self.buf[2:4])[0]; i = 4
            elif n == 127: self._need(10); n = struct.unpack(">Q", self.buf[2:10])[0]; i = 10
            if b1 & 0x80: i += 4   # servers never mask; skip a key if one is there
            self._need(i + n)
            data, self.buf = self.buf[i:i + n], self.buf[i + n:]
            op = b0 & 0x0F
            if op == 9: self.send(data, 10); continue          # ping -> pong
            if op == 10: continue
            if op == 8: raise ConnectionError("server closed")
            if op != 0: op0 = op
            msg += data
            if b0 & 0x80: return op0, msg

    def close(self):
        try: self.s.close()
        except Exception: pass


def parse_snap(b):
    """SmartAPI v2 SnapQuote packet (mode 3), little-endian; prices are in paise."""
    if len(b) < 379 or b[0] != 3: return None
    q = lambda o: struct.unpack_from("<q", b, o)[0]
    d = lambda o: struct.unpack_from("<d", b, o)[0]
    best = []
    for k in range(10):
        o = 147 + k * 20
        flag, qty, px, n = struct.unpack_from("<hqqh", b, o)
        best.append((flag, qty, px / 100, n))
    bids = [(p, x) for f, x, p, _ in best if f == 1 and p > 0]
    asks = [(p, x) for f, x, p, _ in best if f == 0 and p > 0]
    return {"tok": b[2:27].split(b"\0")[0].decode(), "seq": q(27), "ts": q(35), "ltp": q(43) / 100, "ltq": q(51), "atp": q(59) / 100,
            "vol": q(67), "tbq": d(75), "tsq": d(83), "o": q(91) / 100, "h": q(99) / 100, "l": q(107) / 100, "c": q(115) / 100,
            "ltt": q(123), "oi": q(131), "bids": sorted(bids, reverse=True), "asks": sorted(asks)}


# ------------------------------------------------------------------ aggregation
class Book:
    """One instrument's session: 1-minute bars with buy/sell volume per price row."""
    def __init__(self, meta, st=None):
        self.m = meta
        st = st or {}
        self.bars = st.get("bars", [])          # [{t, o, h, l, c, b, s, v, lv:{row:[buy, sell]}, imb, tq, oi}]
        self.big = st.get("big", [])
        self.prev = None                        # last packet
        self.side = 1
        self.imb_n = 0
        self.cvd = sum(x["b"] - x["s"] for x in self.bars)

    def bar(self, t):
        mt = t - t % 60
        if not self.bars or self.bars[-1]["t"] != mt:
            if self.bars and self.bars[-1]["t"] > mt: return self.bars[-1]   # late packet: keep it in the current bar
            self.bars.append({"t": mt, "o": None, "h": None, "l": None, "c": None, "b": 0, "s": 0, "v": 0, "lv": {}, "imb": None, "tq": None, "oi": None})
            self.imb_n = 0
        return self.bars[-1]

    def on(self, p, now_s):
        t = now_s   # receive time: last-trade time goes stale on depth-only packets
        B = self.bar(t)
        px = p["ltp"]
        if px <= 0: return
        B["o"] = B["o"] if B["o"] is not None else px
        B["h"] = max(B["h"] or px, px); B["l"] = min(B["l"] or px, px); B["c"] = px
        # resting book: top-5 bid vs ask quantity (−1 … +1), and whole-book total bid / ask quantity
        sb, sa = sum(x for _, x in p["bids"]), sum(x for _, x in p["asks"])
        if sb + sa > 0:
            imb = (sb - sa) / (sb + sa); self.imb_n += 1
            B["imb"] = imb if B["imb"] is None else B["imb"] + (imb - B["imb"]) / self.imb_n
        if p["tbq"] + p["tsq"] > 0: B["tq"] = round(p["tbq"] / max(1.0, p["tsq"]), 3)
        if p["oi"]: B["oi"] = p["oi"]
        P = self.prev; self.prev = p
        if P is None or p["vol"] <= P["vol"]: return
        dv = p["vol"] - P["vol"]
        bid = P["bids"][0][0] if P["bids"] else None; ask = P["asks"][0][0] if P["asks"] else None
        if ask is not None and px >= ask: side = 1
        elif bid is not None and px <= bid: side = -1
        elif px > P["ltp"]: side = 1
        elif px < P["ltp"]: side = -1
        else: side = self.side
        self.side = side
        row = self.m["row"]; key = f"{(px // row) * row:.0f}"
        lv = B["lv"].setdefault(key, [0, 0])
        if side > 0: B["b"] += dv; lv[0] += dv
        else: B["s"] += dv; lv[1] += dv
        B["v"] += dv; self.cvd += side * dv
        if dv >= BIG_LOTS * self.m["lot"]:
            self.big.append([t, px, dv, side])
            self.big = self.big[-300:]

    def dump(self, since=None):
        bars = self.bars if since is None else [b for b in self.bars if b["t"] >= since]
        out = []
        for b in bars:
            x = dict(b); x["imb"] = None if b["imb"] is None else round(b["imb"], 3)
            out.append(x)
        big = self.big if since is None else [x for x in self.big if x[0] >= since]
        return {**self.m, "bars": out, "big": big}


# ------------------------------------------------------------------ git publishing (same scheme as tick.py)
def git(*a, inp=None):
    return subprocess.run(["git", *a], input=inp, capture_output=True, text=True, check=True).stdout.strip()


def push(files, note):
    rows, sub = [], {}
    for p, txt in files.items():
        b = git("hash-object", "-w", "--stdin", inp=txt)
        if "/" in p: d, n = p.split("/", 1); sub.setdefault(d, []).append(f"100644 blob {b}\t{n}")
        else: rows.append(f"100644 blob {b}\t{p}")
    for d, r in sub.items():
        rows.append(f"040000 tree {git('mktree', inp=chr(10).join(r) + chr(10))}\t{d}")
    commit = git("commit-tree", git("mktree", inp="\n".join(rows) + "\n"), "-m", note)
    for _ in range(3):
        if subprocess.run(["git", "push", "-q", "-f", "origin", f"{commit}:refs/heads/of"], capture_output=True).returncode == 0:
            return True
        time.sleep(3)
    print("WARN orderflow: push failed", flush=True)
    return False


def load_branch():
    """Previous state from the `of` branch: today's file and the stored finished days."""
    out = {"today": None, "days": {}}
    try:
        subprocess.run(["git", "fetch", "-q", "--depth", "1", "origin", "+refs/heads/of:refs/remotes/origin/of"], capture_output=True, timeout=60, check=True)
        out["today"] = json.loads(git("show", "origin/of:today.json"))
        for n in git("ls-tree", "--name-only", "origin/of", "days/").split():
            out["days"][n.split("/")[-1][:-5]] = git("show", f"origin/of:{n}")
    except Exception:
        pass
    return out


def files_for(state_days, today_doc, slot_files):
    files = {"today.json": json.dumps(today_doc, separators=(",", ":"))}
    days = sorted(state_days)[-KEEP_DAYS:]
    for d in days: files[f"days/{d}.json"] = state_days[d]
    files["days.json"] = json.dumps({"days": days, "today": today_doc.get("date")}, separators=(",", ":"))
    files.update(slot_files)
    return files


# ------------------------------------------------------------------ main loop
def session_open(now):
    return now.weekday() < 5 and OPEN <= now.time() <= CLOSE


class FastPub:
    """Large prints + last price to the live relay (cloud/live-feed /pubws, the same Worker as feed.py) over one WebSocket,
    as {"of": {...}}, every FAST_EVERY seconds when something changed. Off without FEED_URL / FEED_KEY; any failure only
    stops this fast lane (the 30-second files on the `of` branch keep the page going)."""
    def __init__(self):
        self.url, self.key = os.environ.get("FEED_URL", "").rstrip("/"), os.environ.get("FEED_KEY", "")
        self.ws, self.retry, self.t, self.sig, self.sent = None, 0.0, 0.0, None, 0

    def send(self, books, t):
        if not (self.url and self.key) or t - self.t < FAST_EVERY:
            return
        inst = [{"name": b.m["name"], "lot": b.m["lot"], "last": b.prev["ltp"] if b.prev else None, "big": b.big[-30:]} for b in books.values()]
        sig = json.dumps([[i["last"], len(i["big"]), i["big"][-1:]] for i in inst])
        if sig == self.sig and t - self.t < 20:
            return
        self.t = t
        if self.ws is None:
            if t < self.retry:
                return
            try:
                self.ws = WS(self.url.split("://", 1)[1].split("/", 1)[0], "/pubws", {"Authorization": "Bearer " + self.key, "User-Agent": "marketpulse-feed/1"})
                print("OK orderflow fast lane: large prints to the live relay twice a second", flush=True)
            except Exception as e:
                self.ws, self.retry = None, t + 60
                print(f"WARN orderflow fast lane: {type(e).__name__}: {str(e)[:120]}", flush=True)
                return
        try:
            self.ws.send(json.dumps({"of": {"t": round(t, 1), "inst": inst}}, separators=(",", ":")))
            self.sig = sig; self.sent += 1
        except Exception as e:
            print(f"WARN orderflow fast lane dropped: {type(e).__name__}: {str(e)[:120]}", flush=True)
            try:
                self.ws.close()
            except Exception:
                pass
            self.ws, self.retry = None, t + 5


def run(end):
    prev = load_branch()
    days = prev["days"]
    if prev["today"] and prev["today"].get("date") and prev["today"]["date"] != dt.datetime.now(IST).date().isoformat():
        days[prev["today"]["date"]] = json.dumps(prev["today"], separators=(",", ":"))   # yesterday's session -> history
        prev["today"] = None
    books, meta, slots = {}, None, {}
    last_push = 0
    fast = FastPub()
    while time.time() < end:
        now = dt.datetime.now(IST)
        if not session_open(now):
            if books and now.time() > CLOSE:   # session over: final push, then idle
                doc = today_doc(books, now); push(files_for(days, doc, slots), f"orderflow: {now:%Y-%m-%d} close"); books = {}
            time.sleep(30); continue
        try:
            auth = login()
            if not auth: print("SKIP orderflow: Angel One secrets not set", flush=True); return
            if meta is None or meta.get("_d") != now.date():
                master = json.loads(urllib.request.urlopen(S.SCRIP, timeout=120).read())
                meta = futures(master, now.date()); meta["_d"] = now.date(); del master
                old = {b["name"]: b for b in ((prev["today"] or {}).get("inst") or [])} if (prev["today"] or {}).get("date") == now.date().isoformat() else {}
                books = {tok: Book({k: v for k, v in m.items()}, old.get(m["name"])) for tok, m in meta.items() if tok != "_d"}
                print("orderflow: " + ", ".join(f"{m['symbol']} lot {m['lot']}" for t, m in meta.items() if t != "_d"), flush=True)
            ws = WS(HOST, PATH, {"Authorization": auth["jwt"], "x-api-key": auth["key"], "x-client-code": auth["client"], "x-feed-token": auth["feed"]})
            ws.send(json.dumps({"correlationID": "of", "action": 1, "params": {"mode": 3, "tokenList": [{"exchangeType": 2, "tokens": list(books)}]}}))
            ping = time.time(); n = 0
            while time.time() < end and session_open(dt.datetime.now(IST)):
                m = ws.recv()
                t = time.time()
                if m and m[0] == 2:
                    p = parse_snap(m[1])
                    if p and p["tok"] in books: books[p["tok"]].on(p, int(t)); n += 1
                if t - ping > 25: ws.send("ping"); ping = t
                fast.send(books, t)
                if t - last_push >= PUSH_EVERY:
                    now = dt.datetime.now(IST); slot = int(t) - int(t) % 30
                    recent = {"t": int(t), "inst": [b.dump(since=int(t) - RECENT_MIN * 60) for b in books.values()]}
                    slots[f"o/{slot}.json"] = json.dumps(recent, separators=(",", ":"))
                    for k in sorted(slots)[:-KEEP_SLOTS]: slots.pop(k)
                    doc = today_doc(books, now)
                    if push(files_for(days, doc, slots), f"orderflow: {now:%H:%M:%S} IST"):
                        print(f"OK orderflow {now:%H:%M:%S} packets={n} " + " ".join(f"{b.m['name']}={b.prev['ltp'] if b.prev else '-'} cvd={b.cvd}" for b in books.values()), flush=True)
                    last_push = t
            ws.close()
        except Exception as e:
            print(f"WARN orderflow: {type(e).__name__}: {str(e)[:200]}", flush=True)
            time.sleep(10)


def today_doc(books, now):
    return {"date": now.date().isoformat(), "updated": now.isoformat(timespec="seconds"), "inst": [b.dump() for b in books.values()]}


def probe():
    auth = login()
    if not auth: sys.exit("no secrets")
    master = json.loads(urllib.request.urlopen(S.SCRIP, timeout=120).read())
    meta = futures(master, dt.datetime.now(IST).date())
    print("contracts:", {t: (m["symbol"], m["lot"], m["tick"]) for t, m in meta.items()})
    ws = WS(HOST, PATH, {"Authorization": auth["jwt"], "x-api-key": auth["key"], "x-client-code": auth["client"], "x-feed-token": auth["feed"]})
    ws.send(json.dumps({"correlationID": "of", "action": 1, "params": {"mode": 3, "tokenList": [{"exchangeType": 2, "tokens": list(meta)}]}}))
    t0 = time.time(); got = 0
    while time.time() - t0 < 25 and got < 6:
        m = ws.recv()
        if not m: continue
        if m[0] == 2:
            p = parse_snap(m[1]); got += 1
            print("packet", len(m[1]), {k: p[k] for k in ("tok", "ltp", "ltq", "vol", "tbq", "tsq", "oi", "ltt")} if p else m[1][:40], "bids", p and p["bids"][:2], "asks", p and p["asks"][:2])
        else:
            print("text", m[1][:200])
    print("packets:", got); ws.close()


def selftest():
    b = Book({"name": "NIFTY", "label": "Nifty", "row": 5.0, "lot": 75, "tick": 0.1, "symbol": "X", "expiry": "2026-12-29"})
    t0 = 1_800_000_000; px = 26000.0; vol = 0; first = None
    for i in range(600):
        px = round(px + random.choice([-0.5, 0, 0.5]) * random.randint(1, 4), 1); vol += random.randint(0, 3000)
        first = vol if first is None else first
        b.on({"ltp": px, "vol": vol, "ltt": (t0 + i) * 1000, "tbq": 1e6, "tsq": 9e5, "oi": 1, "bids": [(px - 0.1, 500)], "asks": [(px + 0.1, 400)]}, t0 + i)
    d = b.dump()
    tot = sum(x["v"] for x in d["bars"]); bs = sum(x["b"] + x["s"] for x in d["bars"])
    lv = sum(sum(v) for x in d["bars"] for v in x["lv"].values())
    assert tot == bs == lv == vol - first, (tot, bs, lv, vol, first)
    print("selftest ok:", len(d["bars"]), "bars, volume", tot, "cvd", b.cvd, "big prints", len(d["big"]))


if __name__ == "__main__":
    if sys.argv[1:] == ["--probe"]: probe()
    elif sys.argv[1:] == ["--selftest"]: selftest()
    else: run(float(sys.argv[1]))
