"""Reads tartini1798.txt: movements of bars, three voices each, every bar checked for its length."""
import re
from pathlib import Path
Q = dict(w=4, h=2, q=1, e=.5, s=.25, t=.125, S=1 / 6); STEP = dict(c=0, d=2, e=4, f=5, g=7, a=9, b=11); KEY = dict(b=-1, e=-1); SIGN = {"b": -1, "n": 0, "#": 1}
TOKEN = re.compile(r"([_\s]*)(\^?)(\(*)([a-g][bn#]?\d(?:[a-zA-Z.]*)(?:\+[a-g][bn#]?\d[a-zA-Z.]*)*|r[whqestS]?\.*)([~%_]*)(\)*)")

def bar(text, dur, sharps):
    """notes of one voice: dict(at, dur, keys, orn, slur, tie, grace, up)"""
    out = []; at = 0.; open_ = 0; graces = []
    for word in re.findall(r"\^?\(*[a-gr][^\s()~%_^]*[~%_]*\)*", text.replace("(", " (").replace(")", ") ")):
        small = word[0] == "^"; w = word.lstrip("^"); opens = w.count("("); closes = w.count(")"); w = w.strip("()"); orn = "~" if "~" in w else "%" if "%" in w else ""; tie = "_" in w; w = w.rstrip("~%_")
        open_ += opens; keys = []; up = []
        if w[0] == "r":
            if w[1:]: dur = w[1:]
            at += Q[dur[0]] * (2 - .5 ** dur.count(".")); open_ = max(0, open_ - closes); continue
        for p in w.split("+"):
            m = re.fullmatch(r"([a-g])([bn#]?)(\d)([whqestS]?\.*)", p); assert m, (text, word)
            l, s, o, d = m.groups(); o = int(o)
            if s: sharps[l, o] = SIGN[s]
            if d: dur = d
            al = lambda l, o: sharps.get((l, o), KEY.get(l, 0))
            keys.append(12 * (o + 1) + STEP[l] + al(l, o)); n = "cdefgab"[("cdefgab".index(l) + 1) % 7]; no = o + (l == "b"); up.append(12 * (no + 1) + STEP[n] + al(n, no))
        if small: graces.append(keys[0]); continue
        n = Q[dur[0]] * (2 - .5 ** dur.count(".")); open_ = max(0, open_)
        out.append(dict(at=at, dur=n, keys=keys, orn=orn, slur=open_ > closes, tie=tie, grace=graces, up=up[0])); graces = []; at += n; open_ = max(0, open_ - closes)
    return out, at

def read(path=Path(__file__).with_name("tartini1798.txt")):
    moves = []; bad = 0
    for line in path.read_text().splitlines():
        if line[:1] in ("#", ""): continue
        if line.startswith("=="): _, n, metre, length, *title = line.split(); moves.append(dict(name=n, metre=metre, len=float(length), title=" ".join(title), bars=[], repeats=[])); continue
        if line == ":|": moves[-1]["repeats"].append(len(moves[-1]["bars"])); continue
        free = line[0] == "*"; v = [bar(x, "e", {}) for x in line.lstrip("*").split("|")]; assert len(v) == 3, line
        L = [round(t, 4) for _, t in v]
        if len(set(L)) > 1 or not free and abs(L[0] - moves[-1]["len"]) > 1e-3: bad += 1; print("LENGTH", moves[-1]["name"], len(moves[-1]["bars"]) + 1, L, line)
        moves[-1]["bars"].append(([x for x, _ in v], L[0]))
    return moves, bad

if __name__ == "__main__":
    m, bad = read()
    for x in m: print(x["name"], x["title"], len(x["bars"]), "bars, repeats after", x["repeats"], sum(len(v) for b, _ in x["bars"] for v in b), "notes")
    print(bad, "bars of the wrong length")
