"""Count analyst congratulations in one earnings-call transcript.

score(text) -> dict with
  analysts        distinct analysts who asked questions (moderator-introduced Q&A blocks)
  congrats        congratulation mentions made by analysts
  congrats_results  of which about results/performance (excludes appointment, award, role etc.)
  analysts_congrats distinct analysts who congratulated at least once
  index           analysts_congrats / analysts (0-1): the Congratulations Index for the call
  snippets        up to 5 examples (analyst, sentence)
Heuristics only: no LLM. Mentions in opening remarks, moderator lines, and management replies
("thank you for the congratulations") are excluded.
"""
import re

CONG = re.compile(r"\bcongrat\w*", re.I)
THANKS = re.compile(r"\bthank(?:s| you)\b[^.?!]{0,20}?\b(?:for|on)\s+(?:the|your|all the|those|these|all your)?\s*(?:kind\s+|warm\s+)?(?:words\s+(?:of|and)\s+)?(?:wishes\s+and\s+)?congrat|\bcongrat\w*\b[^.?!]{0,15}\b(?:accepted|noted)\b|\bpass(?:ed)? on (?:the|your) congrat", re.I)
NON_RESULT = re.compile(r"\b(appoint\w*|new (?:role|position|assignment|responsibilit\w*|journey|innings|chapter)|elevat\w*|promot\w*|taking over|took over|take over|joining|joined|retir\w*|career|tenure|stint|leading the (?:bank|company|organi[sz]ation)|elected|award\w*|anniversary|birthday|wedding|baby|designation|honou?r\w*|recogni[sz]\w*|superannuat\w*|farewell|stepping (?:down|up)|successor|succession|new (?:CEO|CFO|COO|MD|chairman|chairperson)|(?:as|the) (?:new )?(?:CEO|CFO|COO|MD|chairman|chairperson)\b)", re.I)
RESULT = re.compile(r"\b(quarter\w*|numbers?|results?|performance|perform\w*|growth|grow\w*|margins?|execution|deliver\w*|set of|year|FY ?\d*|H[12]|momentum|turnaround|recovery|order\w*|profit\w*|revenue|top ?line|bottom ?line|EBITDA|PAT|volumes?|show\w*|print\w*|strong|good|great|excellent|robust|stellar|resilient|solid|record|improv\w*|progress|sustain\w*|steady|healthy|decent|fantastic|amazing|outstanding|commendable|remarkable|impressive|wonderful|superb|phenomenal|sterling|creditable|consistent\w*|guidance|launch\w*|approval|commission\w*|acquisition|merger|listing|QIP|fund ?rais\w*|capex|plant|milestone|achiev\w*|run|team)\b", re.I)
NOT_NAME = r"(?!(?:Sir|Madam|Ma'am|Team|Management|Everyone|Everybody|All|Again|Once|You|The|Guys|Gentlemen|Ladies|Folks|Friends|On|For|To|Thank|Thanks|And|So|Many|Hearty|Heartiest|Big|Huge)\b)"
PERSON_TARGET = re.compile(r"(?i:\bcongrat\w*)\b[^.?!]{0,6}?(?:to\s+)?(?:Mr\.?\s+|Ms\.?\s+|Dr\.?\s+)?" + NOT_NAME + r"[A-Z][a-z]+(?:\s+(?:sir|ji|bhai|ma'am|madam))?\s*[.!,]?\s*$|(?i:\bcongratulat\w*) (?:Mr\.?\s+|Ms\.?\s+)?" + NOT_NAME + r"[A-Z][a-z]+(?: [A-Z][a-z]+)?(?: (?:sir|ji|bhai))?\b(?! (?:and|&) (?:the )?team)")


def is_result(s, personal_call=False):
    """True if a congratulation is about results/performance rather than a person's role/career"""
    if re.search(r"\b(numbers?|results?|quarter\w*|performance|set of)\b", s, re.I):
        return True
    if NON_RESULT.search(s):
        return False
    if RESULT.search(s):
        return True
    if PERSON_TARGET.search(s) or personal_call:
        return False
    return True    # bare "Congratulations." is almost always about the quarter
NAME = r"(?:Mr\.?|Ms\.?|Mrs\.?|Dr\.?|Shri)?\s*([A-Z][A-Za-z'\.\-]+(?:\s+[A-Z][A-Za-z'\.\-]+){0,3})"
INTRO = re.compile(
    r"(?:question|questions|follow[- ]up)\s+(?:is\s+|comes\s+|will\s+be\s+|we\s+have\s+)?(?:from|by)\s+(?:the\s+line\s+of\s+)?" + NAME +
    r"|(?:from|is)\s+the\s+line\s+of\s+" + NAME +
    r"|next\s+in\s+(?:the\s+)?(?:line|queue)\s+is\s+" + NAME +
    r"|(?:we\s+have|next\s+we\s+have|now\s+we\s+have)\s+" + NAME + r"\s+(?:from|with)\s",
)
STOPNAME = re.compile(r"^(The|We|Our|This|That|Participant|Ladies|Thank|Please|Line|Next|Kindly|Analyst|Anyone|Mr|Ms)$")
LABEL_INLINE = re.compile(r"^\s*((?:Mr\.?|Ms\.?|Mrs\.?|Dr\.?)?\s*[A-Z][A-Za-z'\.\-]+(?:\s+[A-Z][A-Za-z'\.\-]+){0,4})\s*(?:[-–—]\s*[^:\n]{2,60})?\s*:\s*(.*)$")
LABEL_ALONE = re.compile(r"^\s*((?:Mr\.?|Ms\.?|Mrs\.?|Dr\.?)?\s*[A-Z][A-Za-z'\.\-]+(?:\s+[A-Z][A-Za-z'\.\-]+){0,4})\s*(?:[-–—,]\s*[A-Z][\w&\.,\- ]{2,70})?\s*$")
MOD = re.compile(r"^(moderator|operator|coordinator|host)\b", re.I)


def norm(n):
    n = re.sub(r"^(Mr|Ms|Mrs|Dr|Shri)\.?\s*", "", n.strip(), flags=re.I)
    return " ".join(n.lower().replace(".", " ").split())


def same(a, b):
    """loose person match: first or last token equal (transcripts abbreviate names)"""
    if not a or not b:
        return False
    ta, tb = a.split(), b.split()
    return a == b or ta[0] == tb[0] or ta[-1] == tb[-1] or (len(ta[0]) > 2 and tb[0].startswith(ta[0]))


DATE = re.compile(r"^\s*(?:[A-Z][a-z]+ \d{1,2},? \d{4}|\d{1,2}(?:st|nd|rd|th)? [A-Z][a-z]+,? \d{4}|\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4})\s*$")
QA_START = re.compile(r"question[- ]and[- ]answer|\bQ\s*&\s*A\b|first question|open (?:the )?(?:floor|line|call) (?:for|to) questions|begin (?:with )?the question|invite questions|take questions|questions? (?:is|comes) from|from the line of", re.I)


def strip_headers(lines):
    """drop running page headers/footers: lines repeated >=4 times next to a date or page number"""
    from collections import Counter
    c = Counter(l.strip() for l in lines if l.strip())
    rep = {l for l, n in c.items() if n >= 4 and len(l) < 80}
    bad = set()
    for l in rep:
        idx = [i for i, x in enumerate(lines) if x.strip() == l]
        near = sum(1 for i in idx if any(0 <= j < len(lines) and (DATE.match(lines[j]) or re.fullmatch(r"\s*\d{1,3}\s*", lines[j]) or (lines[j].strip() in rep and lines[j].strip() != l)) for j in (i - 1, i + 1)))
        if near >= 0.6 * len(idx):
            bad.add(l)
    return [x for x in lines if x.strip() not in bad and not DATE.match(x) and not re.fullmatch(r"\s*\d{1,3}\s*", x)]


def segment(text):
    """-> list of (speaker_norm or None, text) turns"""
    text = text.replace("\r", "").replace("’", "'").replace("\u00a0", " ")
    text = re.sub(r"Page \d+ of \d+", " ", text)
    lines = [re.sub(r"^\s*[-•●▪]\s+", "", l) for l in text.split("\n")]
    lines = strip_headers(lines)
    turns, cur, buf = [], None, []
    for line in lines:
        mm = re.match(r"^\s*(Moderator|Operator|Coordinator)\s*(?:[-–—]\s*[^:]{0,40})?[:\-–]?\s*(.*)$", line, re.I)
        if mm and len(line.strip()) < 400:
            turns.append((cur, " ".join(buf))); cur, buf = "moderator", [mm.group(2)]; continue
        m = LABEL_INLINE.match(line)
        if m and len(m.group(1).split()) <= 5 and not STOPNAME.match(m.group(1).split()[0]):
            turns.append((cur, " ".join(buf))); cur, buf = norm(m.group(1)), [m.group(2)]; continue
        m2 = LABEL_ALONE.match(line)
        if m2 and len(line.strip()) <= 70 and 2 <= len(m2.group(1).split()) <= 5 and not STOPNAME.match(m2.group(1).split()[0]) \
                and not line.strip().endswith("."):
            turns.append((cur, " ".join(buf))); cur, buf = norm(m2.group(1)), []; continue
        buf.append(line)
    turns.append((cur, " ".join(buf)))
    return [(s, " ".join(t.split())) for s, t in turns if t.strip()]


def sentences(t):
    return [s for s in re.split(r"(?<=[.!?])\s+", t) if s]


INTRO2 = re.compile(r"(?:start|begin) with\s+" + NAME + r"|(?:next|first|now),?\s+we have\s+" + NAME)


def intros(t):
    out = []
    for rx in (INTRO, INTRO2):
        for m in rx.finditer(t):
            nm = next((g for g in m.groups() if g), None)
            if nm and not STOPNAME.match(nm.split()[0]):
                out.append(norm(nm))
    return out


GOAHEAD = re.compile(r"^\s*(?:(?:Please|Kindly)\s+(?:go ahead|proceed|unmute[^.?]*|ask your question)[^.?]*[.?]\s*|(?:Sir|Ma'am|Madam),?\s+)+", re.I)


def split_intros(turns):
    """'...next question is from the line of X from Y. Please go ahead. Congrats on...' -> host turn + X's turn"""
    out = []
    for spk, t in turns:
        ms = list(INTRO.finditer(t)) + list(INTRO2.finditer(t))
        if not ms:
            out.append((spk, t)); continue
        m = max(ms, key=lambda m: m.end())
        nm = next((g for g in m.groups() if g), None)
        rest = t[m.end():]
        cut = re.search(r"[.?]\s+", rest)
        head, tail = (rest[:cut.end()], rest[cut.end():]) if cut else (rest, "")
        tail = GOAHEAD.sub("", tail)
        if nm and len(tail) > 25 and not STOPNAME.match(nm.split()[0]) and not (spk and same(spk, norm(nm))):
            out.append((spk, t[:m.end()] + head)); out.append((norm(nm), tail))
        else:
            out.append((spk, t))
    return out


def score(text):
    turns = split_intros(segment(text))
    named = {}
    for i, (spk, t) in enumerate(turns):
        if spk and spk != "moderator":
            named.setdefault(spk, []).append(i)
    intro_names, hosts = [], {"moderator"}
    for spk, t in turns:
        ns = intros(t)
        intro_names += ns
        if spk and spk != "moderator" and len(ns) >= 2:
            hosts.add(spk)
    qa = next((i for i, (spk, t) in enumerate(turns) if QA_START.search(t)), None)
    if qa is None:
        return dict(analysts=0, congrats=0, congrats_results=0, analysts_congrats=0, index=None, structured=False,
                    raw_mentions=len(CONG.findall(text)), snippets=[])
    nqa = max(1, len(turns) - qa)
    pre = {spk for spk, t in turns[:qa] if spk and spk not in hosts and len(t) > 150}
    role = {}
    for spk, idx in named.items():
        if spk in hosts:
            continue
        post = [i for i in idx if i > qa]
        if not post:
            continue
        introduced = any(same(spk, n) for n in intro_names)
        qr = sum(1 for i in post if "?" in turns[i][1]) / len(post)
        span = (post[-1] - post[0]) / nqa
        if any(same(spk, p) for p in pre) and not introduced:
            role[spk] = "mgmt"
        elif introduced:
            role[spk] = "analyst"
        elif len(post) >= 3 and span > 0.4 and qr < 0.35:
            role[spk] = "mgmt"
        elif qr >= 0.3 or span <= 0.4:
            role[spk] = "analyst"
        else:
            role[spk] = "mgmt"
    # merge analysts with near-identical names (e.g. 'abhijit' and 'abhijit tibrewal')
    analysts = []
    for spk, r in role.items():
        if r == "analyst" and not any(same(spk, a) and (spk.split()[-1] == a.split()[-1] or len(spk.split()) == 1 or len(a.split()) == 1) for a in analysts):
            analysts.append(spk)
    canon = lambda s: next((a for a in analysts if same(s, a) and (s.split()[-1] == a.split()[-1] or len(s.split()) == 1 or len(a.split()) == 1)), s)
    hits = []   # (analyst, sentence, count)
    for spk, t in turns[qa:]:
        if role.get(spk) != "analyst":
            continue
        for s in sentences(t):
            k = len(CONG.findall(s))
            if k and not THANKS.search(s):
                hits.append((canon(spk), spk, s, k))
    personal_call = sum(1 for h in hits if NON_RESULT.search(h[2])) >= 2
    cong = cong_res = 0; who, who_res, snips = set(), set(), []
    for a, spk, s, k in hits:
        res_ = is_result(s, personal_call)
        cong += k; who.add(a)
        if res_:
            cong_res += k; who_res.add(a)
        if len(snips) < 6:
            snips.append((spk.title(), s[:260], 1 if res_ else 0))
    n_an = len(analysts)
    return dict(analysts=n_an, congrats=cong_res, congrats_all=cong, congrats_personal=cong - cong_res,
                analysts_congrats=len(who_res), analysts_congrats_all=len(who),
                index=round(len(who_res) / n_an, 3) if n_an else None, index_all=round(len(who) / n_an, 3) if n_an else None,
                structured=n_an > 0, raw_mentions=len(CONG.findall(text)), snippets=snips)


if __name__ == "__main__":
    import sys, json
    for f in sys.argv[1:]:
        r = score(open(f, encoding="utf-8", errors="ignore").read())
        print(f, json.dumps({k: v for k, v in r.items() if k != "snippets"}))
        for s in r["snippets"][:3]:
            print("   ", s)
