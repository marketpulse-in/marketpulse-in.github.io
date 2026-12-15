#!/usr/bin/env python3
"""30-second price ticks for the Live page: Nifty 50, Nifty Bank and Sensex, and every ATM straddle. Stdlib only.

Usage: tick.py BASE_DIR END_EPOCH        (started in the background by live.sh; runs until END_EPOCH)
  BASE_DIR/live.json, BASE_DIR/straddle_series.json   the last full 15-minute snapshot (live.sh replaces them atomically)

Every 30 seconds while NSE (09:15-15:30) or MCX (09:00-23:55) is open it logs in once to Angel One, quotes the indices and
each expiry's ATM call + put (strike re-picked every tick), and force-pushes a single commit to the `live` branch holding
  live.json, straddle_series.json          the full snapshot, unchanged
  t/<slot>.json                            this tick; <slot> = epoch seconds rounded down to 30 (the last 12 are kept)
GitHub's raw file server caches a path for 5 minutes, so the page reads ticks by their time-slot name (a new path every
30 seconds is always fresh) instead of re-reading one file. Each tick carries the last 30 minutes of ticks, so a page
opened mid-session draws a recent tail at once. It also pushes when the snapshot changes while markets are shut.
"""
import datetime as dt, json, os, subprocess, sys, time, urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import straddle as S  # noqa: E402  (login, quotes, contracts, UNDERLYINGS, SCRIP)
import paper as PT  # noqa: E402  (paper trading, `paper` branch)
import paper_rs as RS  # noqa: E402  (the same rules in Rust, side by side, `paper-rs` branch)
import feed as FD  # noqa: E402  (real-time relay: the same prices every ~2 s over a WebSocket, scripts/feed.py)
import skew_live as SK  # noqa: E402  (Nifty 30-day volatility skew every 5 minutes -> skew_live.json on `live`)
import live as LV  # noqa: E402  (NSE live index values for the Overview's sectors / broad indices, every SW_EVERY s)

BASE, END = sys.argv[1], float(sys.argv[2])
IST = S.IST
INDICES = [("Nifty 50", "NSE", "99926000"), ("Nifty Bank", "NSE", "99926009"), ("Sensex", "BSE", "99919000")]
TAIL = 30 * 60      # seconds of ticks carried in each file
KEEP = 12           # tick files kept on the branch
PICKS = {}          # (underlying, expiry) -> the ATM pair quoted on the last tick, for the real-time feed
SW_EVERY = 30       # seconds: Overview sectors + broad indices week to date (NSE refreshes its live index values each minute)


def git(*a, inp=None):
    return subprocess.run(["git", *a], input=inp, capture_output=True, text=True, check=True).stdout.strip()


def blob(data):
    return git("hash-object", "-w", "--stdin", inp=data)


def push(files, note, branch="live"):
    """files: {path: text}; one commit with exactly these files, force-pushed to `branch` (default `live`)."""
    rows, sub = [], {}
    for p, txt in files.items():
        if "/" in p:
            d, n = p.split("/", 1)
            sub.setdefault(d, []).append(f"100644 blob {blob(txt)}\t{n}")
        else:
            rows.append(f"100644 blob {blob(txt)}\t{p}")
    for d, r in sub.items():
        rows.append(f"040000 tree {git('mktree', inp=chr(10).join(r) + chr(10))}\t{d}")
    tree = git("mktree", inp="\n".join(rows) + "\n")
    commit = git("commit-tree", tree, "-m", note)
    for k in range(3):
        if subprocess.run(["git", "push", "-q", "-f", "origin", f"{commit}:refs/heads/{branch}"], capture_output=True).returncode == 0:
            return True
        time.sleep(3)
    print(f"WARN tick: push to {branch} failed", flush=True)
    return False


def open_now(h, now):
    o0, c0 = (dt.datetime.combine(now.date(), dt.time(*map(int, x.split(":"))), IST) for x in h)
    return now.weekday() < 5 and o0 <= now <= c0 + dt.timedelta(minutes=2)


def read(p):
    try:
        return open(p).read()
    except OSError:
        return None


def main():
    key = jwt = master = None
    plans, planned = {}, None
    ticks = []          # recent ticks (dicts), newest last
    base_sig = None
    fails = 0
    paper = load_py()   # paper-trading state carried over from the previous run
    paper_push = rs_push = 0.0
    mfail = {}          # position id -> failed margin lookups this run
    rs_book = load_rs(paper)
    paper = apply_restore(paper, rs_book)
    rust = RS.Rust(rs_book, binpath=RS.BIN if rs_book is not None else "")
    feed = FD.Feed(END)
    feed.start()
    skew, skp, sk_t = load_skew(), None, 0.0
    sw, sw_t = None, 0.0   # Overview sectors (sectors_now), carried on every tick until the next refresh
    while time.time() < END:
        now = dt.datetime.now(IST)
        nse, mcx = open_now(("09:15", "15:30"), now), open_now(("09:00", "23:55"), now)
        lj, sj = read(os.path.join(BASE, "live.json")), read(os.path.join(BASE, "straddle_series.json"))
        sig = (len(lj or ""), hash(lj), hash(sj))
        tick = None
        if (nse or mcx) and lj:
            try:
                if not key:
                    key, jwt = S.login()
                    if not key:
                        print("SKIP tick: Angel One secrets not set", flush=True)
                        return
                if master is None or planned != now.date():
                    master = json.loads(urllib.request.urlopen(S.SCRIP, timeout=120).read())
                    plans = {U["name"]: S.contracts(master, U, now) for U in S.UNDERLYINGS}
                    paper.replan(master, now)
                    rust.replan(paper.plans)
                    try:
                        skp = SK.plan(master, now.date())
                    except Exception as e:
                        skp = None; print(f"WARN skew plan: {type(e).__name__}: {str(e)[:160]}", flush=True)
                    planned, master = now.date(), True   # plans kept; drop the 39 MB list
                tick = one_tick(key, jwt, plans, now, nse, mcx)
                fails = 0
                # every 5 minutes in NSE hours; on a weekday after the close, once from the day's last traded prices
                # when the day has no value yet (e.g. the job was not running at the close)
                after = (not nse and now.weekday() < 5 and now.time() >= dt.time(15, 31)
                         and now.date().isoformat() not in skew.get("days", {}) and not skew.get("tried_close"))
                if skp and (nse or after) and time.time() - sk_t >= SK.EVERY:
                    sk_t = time.time()
                    if after:
                        skew["tried_close"] = True
                    try:
                        v = SK.compute(key, jwt, skp, now, closed=after)
                        if v:
                            skew["now"] = v; skew.setdefault("days", {})[v["date"]] = {k: v[k] for k in ("rr25", "put25", "call25", "atm", "fut", "t")}
                            if not skew.get("logged"):
                                print(f"OK skew {v['t'][11:16]} rr25={v['rr25']} atm={v['atm']} put25={v['put25']} call25={v['call25']}", flush=True); skew["logged"] = 1
                        elif after:
                            print("WARN skew: no value from the day's last prices", flush=True)
                    except Exception as e:
                        print(f"WARN skew: {type(e).__name__}: {str(e)[:160]}", flush=True)
                if tick and nse and time.time() - sw_t >= SW_EVERY:
                    sw_t = time.time()
                    try:
                        v = sectors_now(lj)
                        if v:
                            sw = v
                    except Exception as e:
                        print(f"WARN sectors: {type(e).__name__}: {str(e)[:120]}", flush=True)
                if tick and nse and sw:
                    tick["sw"] = sw
                if tick and (skew.get("now") or {}).get("date") == now.date().isoformat():
                    tick["skew"] = skew["now"]
                pyms = None
                try:
                    RS.begin()
                    paper.step(key, jwt, now, {"NSE": nse, "MCX": mcx})
                    pyms = RS.py_ms()
                    if tick:   # live paper P&L for the page, every 30 s
                        tick["pt"] = paper.view(now)
                except Exception as e:
                    print(f"WARN paper: {type(e).__name__}: {str(e)[:160]}", flush=True)
                rust.step(key, jwt, now, {"NSE": nse, "MCX": mcx}, pyms)   # same rules in Rust, on the same quotes
                try:
                    margins(key, jwt, paper, rust, now, mfail)
                except Exception as e:
                    print(f"WARN margins: {type(e).__name__}: {str(e)[:160]}", flush=True)
                if tick and rust.ok:
                    v = rust.view(now)
                    if v is not None:
                        tick["pt_rs"] = v
                        tick["pt_cmp"] = rust.compare(tick.get("pt"), v)
                if tick and feed.on:   # hand the real-time feed what to watch until the next tick
                    tick["feed"] = feed.ws_url()
                    feed.watch({"idx": INDICES if nse else [], "st": dict(PICKS),
                                "open": {"py": (tick.get("pt") or {}).get("open") or [], "rs": (tick.get("pt_rs") or {}).get("open") or []}})
            except Exception as e:
                fails += 1
                print(f"WARN tick: {type(e).__name__}: {str(e)[:160]}", flush=True)
                if "Invalid Token" in str(e) or "AG8001" in str(e) or fails >= 3:
                    key = None   # log in again next time
                    time.sleep(10)
        if tick:
            ticks = [t for t in ticks if tick["t"] - t["t"] <= TAIL] + [tick]
            slot = tick["t"] - tick["t"] % 30
            files = {"live.json": lj, "straddle_series.json": sj or "{}"}
            if skew.get("days"):
                files["skew_live.json"] = skew_json(skew)
            out = dict(tick, tail=tails(ticks))
            files["tick.json"] = json.dumps(out, separators=(",", ":"))
            for t in ticks[-KEEP:]:
                s = t["t"] - t["t"] % 30
                files[f"t/{s}.json"] = files["tick.json"] if s == slot else t["_file"]
            tick["_file"] = files["tick.json"]
            if push(files, f"tick: {now:%Y-%m-%d %H:%M:%S} IST"):
                base_sig = sig
        elif lj and sig != base_sig:   # markets shut: still publish a fresh snapshot
            fl = {"live.json": lj, "straddle_series.json": sj or "{}"}
            if skew.get("days"):
                fl["skew_live.json"] = skew_json(skew)
            if push(fl, f"live: {now:%Y-%m-%d %H:%M} IST"):
                base_sig = sig
        if paper.dirty and (paper.event or time.time() - paper_push >= 120):
            if push({"paper.json": paper.dump()}, f"paper: {now:%Y-%m-%d %H:%M:%S} IST", branch="paper"):
                paper.dirty = paper.event = False
                paper_push = time.time()
        if rust.ok and rust.dirty and (rust.event or time.time() - rs_push >= 120):
            s = rust.dump()
            if s and push({"paper_rs.json": s}, f"paper-rs: {now:%Y-%m-%d %H:%M:%S} IST", branch="paper-rs"):
                rust.dirty = rust.event = False
                rs_push = time.time()
        nxt = (time.time() // 30 + 1) * 30 + 4      # 4 s after the next half-minute
        time.sleep(max(1.0, nxt - time.time()))
    if paper.dirty:
        push({"paper.json": paper.dump()}, f"paper: {dt.datetime.now(IST):%Y-%m-%d %H:%M:%S} IST", branch="paper")
    if rust.ok and rust.dirty:
        s = rust.dump()
        if s:
            push({"paper_rs.json": s}, f"paper-rs: {dt.datetime.now(IST):%Y-%m-%d %H:%M:%S} IST", branch="paper-rs")


def load_skew():
    """Live skew carried over from the previous run (skew_live.json on the `live` branch): {"days": {date: {...}}, "now": {...}}."""
    try:
        git("fetch", "-q", "--depth", "1", "origin", "+refs/heads/live:refs/remotes/origin/live")
        d = json.loads(git("show", "origin/live:skew_live.json"))
        d.pop("logged", None); d.pop("tried_close", None)
        return d if isinstance(d.get("days"), dict) else {"days": {}}
    except Exception:
        return {"days": {}}


def skew_json(skew):
    days = dict(sorted(skew.get("days", {}).items())[-400:])
    return json.dumps({"updated": (skew.get("now") or {}).get("t"), "now": skew.get("now"), "days": days,
                       "method": "scripts/skew_live.py: live Angel One bid/ask mids every 5 minutes in NSE hours"}, separators=(",", ":"))


def load_py():
    """The Python engine's book from the `paper` branch, read with retries. A brand-new book only when the branch does not
    exist; when it exists but cannot be read, the engine stays off for this run, so a bad read never wipes the book."""
    err = None
    for i in range(5):
        try:
            heads = subprocess.run(["git", "ls-remote", "--heads", "origin", "paper"], capture_output=True, text=True, timeout=60)
            if heads.returncode == 0 and not heads.stdout.strip():
                print("OK paper: no book yet, starting a new one", flush=True)
                return PT.Paper({})
            subprocess.run(["git", "fetch", "-q", "--depth", "1", "origin", "+refs/heads/paper:refs/remotes/origin/paper"],
                           capture_output=True, timeout=90, check=True)
            st = json.loads(git("show", "origin/paper:paper.json"))
            print(f"OK paper: book loaded ({len(st.get('open') or [])} open, {len(st.get('trades') or [])} closed)", flush=True)
            return PT.Paper(st)
        except Exception as e:
            err = e
            print(f"WARN paper: book read attempt {i + 1} failed ({type(e).__name__}: {str(e)[:160]})", flush=True)
            time.sleep(10)
    print(f"WARN paper: book could not be read ({type(err).__name__}); Python engine off this run, book left untouched", flush=True)
    return PT.Paper({}, off=True)


def margins(key, jwt, paper, rust, now, fail, per_tick=6):
    """Margin required for each new position, once (Angel One margin calculator), for both books: st["margins"] (Python)
    and st["margins_rs"] (Rust), keyed by position id. A few lookups per tick; a lookup that keeps failing is dropped."""
    if paper.off:
        return
    books = [("margins", paper.st.get("open") or [])]
    if rust.ok:
        v = rust.view(now)
        if v is not None:
            books.append(("margins_rs", v.get("open") or []))
    done = 0
    for name, opn in books:
        m = paper.st.setdefault(name, {})
        for p in opn:
            pid = p.get("id")
            if not pid or pid in m or fail.get((name, pid), 0) >= 3 or done >= per_tick:
                continue
            done += 1
            v = PT.margin(key, jwt, p["legs"], PT.LOT_MULT.get(p["u"], 1))
            if v:
                m[pid] = v
                paper.dirty = True
                print(f"OK margin {name} {pid}: {v}", flush=True)
            else:
                fail[(name, pid)] = fail.get((name, pid), 0) + 1


def apply_restore(paper, rs_book, path=os.path.join(os.path.dirname(os.path.abspath(__file__)), "paper_restore.json")):
    """One-time book repair described in scripts/paper_restore.json (applied once: the book remembers the repair's id).
    The Python book becomes the Rust book's open positions, EMA state and trades (same rules, same quotes) plus the
    `history` trades; positions/trades listed in `void` leave both books and are listed under "voided"."""
    try:
        R = json.load(open(path))
    except (OSError, ValueError):
        return paper
    if paper.off or rs_book is None or paper.st.get("restore") == R["id"]:
        return paper
    if "reset" in R:   # fresh trades: close every open intraday position (straddle, strangle, calendar) at its last
        # mark in both books, forget today's entries and reopen today's entry window, so each strategy enters again now
        day, why, now_s = R["reset"]["day"], R["reset"].get("reason", "closed for fresh trades"), dt.datetime.now(IST).isoformat(timespec="seconds")
        if dt.datetime.now(IST).date().isoformat() != day:
            return paper
        n = 0
        for b in (rs_book, paper.st):
            if b.get("restore") == R["id"]:
                continue
            for x in [x for x in b.get("open") or [] if x["strategy"] != "ema"]:
                for l in x["legs"]:
                    l["exit"] = l["mark"]
                x["closed"], x["reason"] = now_s, why
                x["pnl"] = round(sum(l["side"] * (l["mark"] - l["entry"]) * l["qty"] for l in x["legs"]) + x.get("booked", 0.0), 2)
                b["open"].remove(x); b.setdefault("trades", []).append(x); n += 1
            for d in (b.get("done") or {}).values():
                for k in [k for k, v in d.items() if v == day]:
                    del d[k]
            b["started"] = day   # the first-day entry window: entries allowed until 30 minutes before the exit time
            b["restore"] = R["id"]
        print(f"OK paper: reset ({R['id']}): closed {n} open intraday positions across both books; fresh entries today", flush=True)
        paper.dirty = paper.event = True
        return paper
    void = set(R.get("void") or [])
    note = {"reason": R.get("void_reason", "voided"), "at": dt.datetime.now(IST).isoformat(timespec="seconds")}
    if "history" not in R:   # void only: take the listed positions / trades out of both books, keep everything else
        n = 0
        for b in (rs_book, paper.st):
            if b.get("restore") == R["id"]:
                continue
            gone = []
            for k in ("open", "trades"):
                gone += [dict(id=x["id"], u=x["u"], strategy=x["strategy"], opened=x.get("opened"), mark_pnl=x.get("mark_pnl", x.get("pnl")), **note)
                         for x in b.get(k) or [] if x["id"] in void]
                b[k] = [x for x in b.get(k) or [] if x["id"] not in void]
            b["voided"] = (b.get("voided") or []) + gone
            b["restore"] = R["id"]
            n += len(gone)
        print(f"OK paper: voided {sorted(void)} ({R['id']}, {n} entries across both books)", flush=True)
        paper.dirty = paper.event = True
        return paper
    gone = []
    if rs_book.get("restore") != R["id"]:
        for k in ("open", "trades"):
            gone += [dict(id=x["id"], u=x["u"], strategy=x["strategy"], opened=x.get("opened"), **note) for x in rs_book.get(k) or [] if x["id"] in void]
            rs_book[k] = [x for x in rs_book.get(k) or [] if x["id"] not in void]
        rs_book["voided"] = (rs_book.get("voided") or []) + gone
        rs_book["restore"] = R["id"]
    st = json.loads(json.dumps(rs_book))
    for k in ("cmp", "copied_from_python", "restore", "voided"):
        st.pop(k, None)
    hist = [t for t in R.get("history") or [] if t["id"] not in void]
    st["trades"] = hist + [t for t in st.get("trades") or [] if t["id"] not in {h["id"] for h in hist}]
    st["started"] = R.get("started") or st.get("started")
    st["margins"] = paper.st.get("margins") or {}
    st["voided"] = (paper.st.get("voided") or []) + (gone or [dict(id=i, **note) for i in void])
    st["restore"] = R["id"]
    print(f"OK paper: book repaired ({R['id']}): {len(st.get('open') or [])} open, {len(st['trades'])} closed, voided {sorted(void)}; "
          f"replaced a book with {len(paper.st.get('open') or [])} open, {len(paper.st.get('trades') or [])} closed", flush=True)
    np = PT.Paper(st)
    np.dirty = np.event = True
    return np


def load_rs(paper):
    """The Rust engine's book from the `paper-rs` branch. First run: a copy of the Python book's open positions and EMA
    state (no closed trades), so both start level. None when the branch exists but could not be read (never overwrite it)."""
    try:
        heads = subprocess.run(["git", "ls-remote", "--heads", "origin", "paper-rs"], capture_output=True, text=True, timeout=60)
        if heads.returncode == 0 and not heads.stdout.strip():
            st = json.loads(json.dumps(paper.st, default=str))
            st.update(trades=[], copied_from_python=dt.datetime.now(IST).isoformat(timespec="seconds"))
            st.pop("cmp", None)
            print("OK paper-rs: new book, copied from the Python engine's open positions and EMA state", flush=True)
            return st
        subprocess.run(["git", "fetch", "-q", "--depth", "1", "origin", "+refs/heads/paper-rs:refs/remotes/origin/paper-rs"],
                       capture_output=True, timeout=60, check=True)
        return json.loads(git("show", "origin/paper-rs:paper_rs.json"))
    except Exception as e:
        print(f"WARN paper-rs: book did not load ({type(e).__name__}: {str(e)[:120]}); Rust engine off this run", flush=True)
        return None


def one_tick(key, jwt, plans, now, nse, mcx):
    """Two quote calls: every price source (indices, MCX futures), then every expiry's ATM call + put."""
    src = {}
    if nse:
        for _, x, t in INDICES:
            src.setdefault(x, set()).add(t)
    for U in S.UNDERLYINGS:
        if (U["exch"] == "MCX" and mcx) or (U["exch"] != "MCX" and nse):
            for x, t, _ in plans[U["name"]][3].values():
                src.setdefault(x, set()).add(t)
    q1 = S.quotes(key, jwt, {x: sorted(v) for x, v in src.items()})
    out = {"t": int(now.timestamp()), "updated": now.isoformat(timespec="seconds"), "idx": {}, "st": {}}
    if nse:
        for name, _, t in INDICES:
            q = q1.get(t)
            if q and float(q.get("ltp") or 0):
                out["idx"][name] = {"last": float(q["ltp"]), "prev": float(q.get("close") or 0) or None, "high": float(q.get("high") or 0) or None,
                                    "low": float(q.get("low") or 0) or None, "chg_pct": float(q.get("percentChange") or 0)}
    pick, legs_q = {}, {}
    PICKS.clear()
    for U in S.UNDERLYINGS:
        if not ((U["exch"] == "MCX" and mcx) or (U["exch"] != "MCX" and nse)):
            continue
        exps, monthly, legs, src_e = plans[U["name"]]
        for e in exps:
            if e < now.date() or src_e[e][1] not in q1:
                continue
            spot = float(q1[src_e[e][1]]["ltp"])
            k = min(legs[e], key=lambda s: abs(s - spot))
            pick[(U["name"], e)] = (k, spot, legs[e][k])
            legs_q.setdefault(U["exch"], []).extend([legs[e][k]["CE"], legs[e][k]["PE"]])
    if legs_q:
        q2 = S.quotes(key, jwt, legs_q)
        for (n, e), (k, spot, lg) in pick.items():
            ce, pe = q2.get(lg["CE"]), q2.get(lg["PE"])
            if not ce or not pe:
                continue
            v = round(float(ce["ltp"]) + float(pe["ltp"]), 2)
            PICKS[(n, e.isoformat())] = {"strike": k, "exch": next(U["exch"] for U in S.UNDERLYINGS if U["name"] == n),
                                         "ce": lg["CE"], "pe": lg["PE"], "src": plans[n][3][e][:2]}
            out["st"].setdefault(n, {})[e.isoformat()] = {"strike": k, "ce": float(ce["ltp"]), "pe": float(pe["ltp"]), "value": v,
                                                         "spot": round(spot, 2), "pct_spot": round(v / spot * 100, 3)}
    if not out["idx"] and not out["st"]:
        return None
    print(f"OK tick {now:%H:%M:%S} " + " ".join(f"{n}={v['last']}" for n, v in out["idx"].items())
          + f" straddles={sum(len(v) for v in out['st'].values())}", flush=True)
    return out


def sectors_now(lj):
    """The Overview's week-to-date sectors and broad indices from NSE's live index values, on the week base that the
    15-minute snapshot (live.py sectors_week) fixed; None when the snapshot has no base for this week yet."""
    try:
        SW = (json.loads(lj) or {}).get("sectors_week") or {}
    except Exception:
        return None
    base = SW.get("base_all") or {}
    if not base:
        return None
    d = LV.mcp_call("cm_get_live_indices", {"group": "", "nameFilter": ""}, timeout=8)
    ts = d.get("nseTimestamp")
    rows = [dict(r, group=g) for g, rs in (d.get("indices") or {}).items() for r in rs]
    try:
        session = dt.datetime.strptime(str(ts)[:11], "%d-%b-%Y").date()
    except ValueError:
        return None
    if (session - dt.timedelta(days=session.weekday())).isoformat() != SW.get("week_start"):
        return None   # a new week: wait for the snapshot to set its base
    items, broad, up, total = [], {}, 0, 0
    for r in rows:
        nm = r.get("indexName")
        if not nm or not r.get("last"):
            continue
        b = base.get(nm) or (r.get("previousClose") if SW.get("base_from") == session.isoformat() else None)
        w = round((r["last"] / b - 1) * 100, 2) if b else None
        if w is not None and r.get("group") != "fixed_income" and nm != "INDIA VIX":
            total += 1; up += w > 0
        row = dict(close=r["last"], day_pct=r.get("percChange"), week_pct=w)
        if nm in LV.SECTORS:
            items.append(dict(name=LV.SECTORS[nm], **row))
        if nm in LV.BROAD:
            broad[nm] = dict(name=LV.BROAD[nm], **row)
    if len(items) < 10:
        return None
    items.sort(key=lambda x: -(x["week_pct"] if x["week_pct"] is not None else -1e9))
    return {"nse_time": ts, "session": session.isoformat(), "items": items, "broad": [broad[k] for k in LV.BROAD if k in broad],
            "indices_up": up, "indices_total": total}


def tails(ticks):
    idx, st = {}, {}
    for t in ticks:
        for n, v in t["idx"].items():
            idx.setdefault(n, []).append([t["t"], v["last"]])
        for n, ex in t["st"].items():
            for e, v in ex.items():
                st.setdefault(n, {}).setdefault(e, []).append([t["t"], v["value"], v["strike"], v["spot"]])
    return {"idx": idx, "st": st}


if __name__ == "__main__":
    main()
