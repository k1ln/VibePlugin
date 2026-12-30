#!/usr/bin/env python3
"""Vivaldi, Summer (L'estate, RV 315), all three movements, for Rosewood Strings.

    python3 factory/rosinwood/summer_whole.py <dir>     # writes docs/gallery/midi/vivaldi-summer-rosewood.mid

<dir> holds summer-score.mid, summer-score-1.mid, summer-score-2.mid and summer-lys/ from the Mutopia Project,
https://www.mutopiaproject.org/ftp/VivaldiA/O8/summer/ (typeset by Anonymous, CC BY-SA 4.0), not part of this repository.
Slurs and trills are read from the LilyPond source, as the MIDI files leave them out. Added here: tempo, loudness, touch and the double bass.
The Presto is orchestra.py's.
"""
import re, sys, random, struct
from pathlib import Path
HERE = Path(__file__).resolve().parent; sys.path[:0] = [str(HERE), str(HERE / "fit")]
import midi, orchestra
from orchestra import chunk, var, NAMES, DIV
OUT = HERE.parents[1] / "docs/gallery/midi/vivaldi-summer-rosewood.mid"
LY = dict(solo="", violinone="a", violintwo="b", viola="c", cello="d")
E, Q = DIV // 2, DIV

# ---- where the bars are, and what happens in them (bar numbers from 1; loudness as velocity)
def grid(n, metre): t = [0]; [t.append(t[-1] + metre(b)) for b in range(1, n + 1)]; return t
ONE = grid(174, lambda b: 4 * Q if 31 <= b <= 51 else 3 * Q if b == 174 else 3 * E)
TWO = grid(22, lambda b: 4 * Q)
# (from bar, quarter notes a minute): languor under the sun, cuckoo, turtle dove, goldfinch, breeze, north wind, the shepherd's tears, storm
TEMPO1 = [(1, 40), (11, 30), (12, 40), (31, 122), (51.75, 104), (52, 40), (59, 42), (70, 46), (72, 44), (78, 43), (90, 62), (109, 56), (110, 40), (115.5, 34), (116, 41), (126, 37),
          (127, 41), (139, 38), (140, 42), (152, 38), (154, 32), (155, 62), (172, 60), (173, 54), (173.7, 44), (174, 50)]
LOUD1 = [(1, 46), (9, 52), (11, 44), (12, 52), (20, 42), (21, 50), (30, 42), (31, 92), (48, 100), (49, 94), (51, 102), (52, 46), (58, 42), (59, 80), (69, 86), (71, 76), (72, 88), (77, 92), (78, 56), (81, 58), (82, 60),
         (90, 98), (97, 100), (98, 104), (101, 100), (102, 92), (105, 98), (109, 90), (110, 46), (115, 40), (116, 78), (124, 90), (127, 96), (133, 80), (138, 92), (142, 98), (146, 88), (153, 100), (155, 102), (163, 104), (166, 98), (170, 106), (174, 108)]
ALONE1 = [(31, 48.99), (58.5, 77.99), (116, 154.99)]           # the solo violin over the bass
ECHO = {83, 85, 87, 89}                                        # pianissimo after piano
STORM2 = [(3.5, 5.0), (8.5, 10.0), (16.0, 17.25), (20.0, 21.25)]  # "Presto e forte": thunder between the shepherd's sighs; bars 4 and 9 end in silence

def line(points, x):
    for (a, u), (b, v) in zip(points, points[1:]):
        if a <= x < b: return u + (v - u) * (x - a) / (b - a)
    return points[-1][1]
def bar(g, t):
    b = max(i for i, x in enumerate(g[:-1]) if x <= t); return b + 1 + (t - g[b]) / (g[b + 1] - g[b])
within = lambda x, spans: any(a <= x < b for a, b in spans)

# ---- slurs and trills out of the LilyPond text
def marks(path):
    """[(pitch class, slurred to the next, trill)] in playing order; tied notes are one."""
    s = re.sub(r"%[^\n]*", "", path.read_text(errors="replace"))
    s = re.sub(r'"[^"]*"', "", s); s = re.sub(r"\\relative\s+\S+|\\key\s+\S+\s+\\\w+|\\clef\s+\S+|#\([^\n]*|\\set[^\n]*|\\time\s+\S+|\\times\s+\S+|\\version.*", " ", s)
    s = re.sub(r"^\s*\w+\s*=\s*\{", " ", s, flags=re.M); out = []; slur = tie = False; grace = 0
    for k in re.finditer(r"\\appoggiatura|\\trill|\\\w+|(?<![a-zA-Z\\])([a-g])((?:es|is|s)*)[',!?]*\d*\.*(?![a-zA-Z])|[()~]", s):
        w = k.group(0)
        if w == "\\appoggiatura": grace = 2
        elif w == "\\trill" and out: out[-1][2] = True
        elif w == "(" and out: slur = True; out[-1][1] = True
        elif w == ")" and out: slur = False; out[-1][1] = False
        elif w == "~": tie = True
        elif k.group(1):
            pc = dict(c=0, d=2, e=4, f=5, g=7, a=9, b=11)[k.group(1)] + k.group(2).count("is") - len(re.findall(r"es|s", k.group(2).replace("is", "")))
            if tie and out and out[-1][0] == pc % 12: out[-1][1] = slur
            else: out.append([pc % 12, slur or grace == 2, False])
            tie = False; grace = max(0, grace - 1)
    return out

def part(track, text, name, g, rng, first):
    ns = sorted(track); m = marks(text); same = len(m) == len(ns) and all(a[0] == n[2] % 12 for a, n in zip(m, ns))
    if not same:  # line them up all the same, note by note
        import difflib
        o = [None] * len(ns)
        for a, b, k in difflib.SequenceMatcher(None, [n[2] % 12 for n in ns], [x[0] for x in m], autojunk=False).get_matching_blocks():
            for i in range(k): o[a + i] = m[b + i]
        print(f"   {text.name}: {sum(x is None for x in o)} of {len(ns)} notes without a mark"); m = [x or [0, False, False] for x in o]
    solo = name == "Solo violin"; out = []
    for i, (on, off, key, _) in enumerate(ns):
        x = bar(g, on); b = int(x + 1e-6); at = on - g[b - 1]; n = off - on; beat = E if g[b] - g[b - 1] == 3 * E else Q
        if first:
            v = line(LOUD1, x); alone = within(x, ALONE1)
            if b in ECHO: v = 42
            if alone: v = v + 8 if solo else 70 if b < 49 else 50
        elif within(x, STORM2): v = 104; alone = False
        else: v = [62, 78, 86, 74, 80, 88, 94, 84, 80, 76, 84, 90, 96, 92, 98, 80, 80, 78, 84, 92, 82, 62][b - 1] if solo else 44; alone = True
        v += 7 if at == 0 else 3 if at % beat == 0 else 0
        slurred = m[i][1] and i + 1 < len(ns)
        keep = .97 if n >= Q else .9 if n > E // 2 else .84 if n > E // 4 else .92
        end = on + n * keep
        if slurred: end = ns[i + 1][0] + 5 if ns[i + 1][0] - off < 20 else off
        s = rng.gauss(0, 2) if solo else 0
        if m[i][2] and n >= E // 2:  # a trill: from the note above, gathering speed, and rest on the main note
            up = key + (1 if key % 12 in (2, 6, 9, 11) else 2); up = key + 1 if (key + 1) % 12 in (3, 10) else up; t = on; j = 0; stop = on + n * (.8 if n > E else .72); fast = 60 / line(TEMPO1, x) / Q if first else 60 / 40 / Q
            while t < stop:
                d = (.105 - .04 * min(1, (t - on) / max(1, .5 * n))) / fast; out.append([round(t), round(t + d + 4), up if j % 2 == 0 else key, v - (4 if j else 0)]); t += d; j += 1
            if j % 2: t -= 0  # ended on the note above: the main note follows
            else: out.pop(); t = out[-1][1] - 4
            out.append([round(t), round(end), key, v]); continue
        out.append([max(0, round(on + s)), round(end + s), key, v + rng.gauss(0, 2.5)])
    last = {}
    for n in out:
        n[3] = int(max(25, min(124, n[3])))
        if n[2] in last and last[n[2]][1] >= n[0]: last[n[2]][1] = n[0] - 4
        last[n[2]] = n
    return out

def main(folder):
    d = Path(folder); rng = random.Random(1725); lead = 192; tempo = lambda bpm: b"\xff\x51\x03" + int(6e7 / bpm).to_bytes(3, "big")
    parts = {n[1]: [] for n in NAMES}; meta = []; at = lead
    where = lambda g, x: g[int(x) - 1] + round((x - int(x)) * (g[int(x)] - g[int(x) - 1]))
    sig = lambda n, p: b"\xff\x58\x04" + bytes([n, p, 24, 8]); starts = []
    for no, (f, g, first) in enumerate([("summer-score.mid", ONE, True), ("summer-score-1.mid", TWO, False)]):
        div, tr = midi.read(d / f); assert div == DIV; tr = dict(tr); starts.append(at)
        for key, label, _ in NAMES: parts[label] += [[a + at, b + at, k, v] for a, b, k, v in part(tr[key], d / "summer-lys" / f"summer{no + 1}{LY[key]}.ly", label, g, rng, first)]
        if first:
            meta += [(at, 0, sig(3, 3)), (at + ONE[30], 0, sig(4, 2)), (at + ONE[51], 0, sig(3, 3)), (at + ONE[173], 0, sig(3, 2))] + [(at + where(g, x), 1, tempo(b)) for x, b in TEMPO1]
            end = at + g[-1]; meta += [(end - Q, 1, tempo(36)), (end, 1, tempo(60)), (end, 0, sig(4, 2))]; at = end + 4 * Q
        else:
            meta += [(at, 0, sig(4, 2)), (at, 1, tempo(41))]
            for a, b in STORM2: b2 = b if b % 1 else b - .75; meta += [(at + where(g, a), 1, tempo(104)), (at + where(g, b2), 1, tempo(60 if b % 1 == 0 else 41)), (at + where(g, b) if b < 22 else 0, 1, tempo(41))]
            end = at + g[-1]; meta += [(at + g[21], 1, tempo(36)), (end, 1, tempo(60)), (end, 0, sig(3, 2))]; at = end + 3 * Q
    # the Presto, as orchestra.py has it
    div, tr = midi.read(d / "summer-score-2.mid"); tr = dict(tr); starts.append(at); B = orchestra.BPM; g = grid(130, lambda b: 3 * Q)
    for key, label, _ in NAMES: parts[label] += [[a + at, b + at, k, v] for a, b, k, v in orchestra.notes(tr[key], label, rng)]
    meta += [(at + where(g, x), 1, tempo(b)) for x, b in [(1, B), (5, 100), (6, B), (40, 146), (55, B), (74, 148), (85, B), (128 + 2 / 3, 146), (129, 138), (129 + 1 / 3, 128), (129 + 2 / 3, 114), (130, 92)]]
    meta += [(t, 2, b"\xff\x06" + var(len(n)) + n) for t, n in zip(starts, (b"I. Allegro non molto", b"II. Adagio", b"III. Presto"))]
    uniq = {}
    for t, o, e in meta: uniq[(t, o, e[:2])] = (t, o, e)
    prog = {n[1]: n[2] for n in NAMES} | {"Double bass": 43}
    alone = lambda t: within(bar(ONE, t - starts[0]), ALONE1) if t < starts[1] else False      # the bass rests under the solos of the first movement
    parts["Double bass"] = [[a, b, k - 12 if k - 12 >= 28 else k, max(25, v - 4)] for a, b, k, v in parts["Cello"] if not alone(a)]
    out = [chunk([(0, 0, b"\xff\x59\x02\xfe\x01")] + list(uniq.values()))]
    for ch, (label, ns) in enumerate(parts.items()):
        n = label.encode(); ev = [(0, 0, b"\xff\x03" + var(len(n)) + n), (0, 0, bytes([0xc0 | ch, prog[label]]))]
        for a, b, k, v in ns: assert b > a, (label, a, b, k); ev += [(a, 2, bytes([0x90 | ch, k, v])), (b, 1, bytes([0x80 | ch, k, 0]))]
        out.append(chunk(ev)); print(f"{label:12s} {len(ns)} notes, {min(n[2] for n in ns)}-{max(n[2] for n in ns)}")
    OUT.write_bytes(b"MThd" + struct.pack(">IHHH", 6, 1, len(out), DIV) + b"".join(out)); print(OUT.name)

if __name__ == "__main__": main(sys.argv[1])
