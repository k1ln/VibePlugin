#!/usr/bin/env python3
"""Tartini's Devil's Trill as Cartier printed it in Paris in 1798: one violin and a bass, for Rosewood Strings.

    python3 factory/rosinwood/tartini1798.py            # tartini1798.txt -> docs/gallery/midi/tartini-devils-trill-1798.mid
    python3 factory/rosinwood/tartini1798.py --check    # and measures the violin against the cello, movement by movement

The notes, slurs, ornaments, repeats, f and p are the print's (public domain); tartini1798.txt holds the reading. Added here:
tempo, touch, how the trills are played, and accidentals the engraver left out. The violin's second voice is a track of its
own with the same name: two parts, one player, so that a trill and the line under it do not cut each other off.
"""
import bisect, sys, json, random, struct, subprocess, tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
HERE = Path(__file__).resolve().parent
from orchestra import var, chunk
import score1798
Q = 480; OUT = HERE.parents[1] / "docs/gallery/midi/tartini-devils-trill-1798.mid"
BPM = dict(I=46, II=104, III=34, IV=114, V=32, VI=114, VII=32, VIII=114, IX=36)     # quarters a minute
LOUD = dict(I=84, II=92, III=78, IV=94, V=84, VI=95, VII=84, VIII=98, IX=86)
MARK = {("III", 3): 98, ("V", 3): 100, ("V", 5): 72, ("VII", 3): 98, ("VII", 5): 70}   # from this bar on
PAUSE = dict(I=1.6, II=1.8, III=0, IV=.25, V=0, VI=.25, VII=0, VIII=.3, IX=0)       # seconds after the movement
CELLO = -11; CELLO_CC = 67; SOLO_CC = 118; RATE = .078                              # RATE: seconds a note of a trill

def order(moves):
    """The bars in the order they are played: (movement, bar, second time, last bar of its section)."""
    for m in moves:
        n = len(m["bars"]); cuts = [0] + m["repeats"] + ([n] if not m["repeats"] or m["repeats"][-1] < n else [])
        for a, b in zip(cuts, cuts[1:]):
            for time in range(2 if b in m["repeats"] else 1):
                for i in range(a, b): yield m, i, time, i == b - 1, time == 1 or b not in m["repeats"]

def line_up():
    """Beats become ticks at a steady 60, the tempo sits in the notes: (start in seconds, seconds a quarter) for every bar."""
    t = .3; out = []
    for m, i, time, last, final in order(score1798.read()[0]):
        (v, L), q = m["bars"][i], 60 / BPM[m["name"]]
        fast = m["name"] in ("II", "IV", "VI", "VIII"); ends = last and (final or not fast)
        slow = (1.32 if fast else 1.22) if ends else 1.1 if fast and final and i == len(m["bars"]) - 2 else 1.0
        if m["name"] == "IX": slow = [1, 1.04, 1.1, 1.3][i]
        out.append((m, i, time, t, q * slow, v, L)); t += L * q * slow
        if last and final and i == len(m["bars"]) - 1: t += PAUSE[m["name"]]
        elif last: t += .35 if m["name"] == "I" else .0
    return out, t

def trill(a, b, key, up, long, rng):
    """(on, off, key) of a trill or, on a quick note, of a single shake."""
    d = b - a
    if d < .1: return [(a, b, key)]                                                             # no room for a shake
    if d < .3: e = min(.045, d * .28); return [(a, a + e, key), (a + e, a + 2 * e, up), (a + 2 * e, b, key)]
    end = b if long else a + d * .72; n = max(3, round((end - a) / RATE)); n += n % 2 == 0; out = []; t = a
    w = [1.45 if k == 0 else 1.2 - .3 * min(1, k / 8) + rng.gauss(0, .03) for k in range(n)]; s = (end - a) / sum(w)   # sets off a little slower
    for k in range(n): out.append((t, t + w[k] * s, key if k % 2 == 0 else up)); t += w[k] * s
    out[-1] = (out[-1][0], b, key); return out

def perform():
    bars, total = line_up(); rng = random.Random(1713); tracks = [[], [], []]; swell = [[], [], []]; mark = None
    for k in range(3):
        flat = []
        for m, i, time, t, q, v, L in bars:
            loud = LOUD[m["name"]]
            for (n, b), x in MARK.items():
                if n == m["name"] and i + 1 >= b: loud = x
            if time: loud -= 7
            for n in v[k]:
                other = [o for o in v[0] if o["at"] < n["at"] + n["dur"] - 1e-6 and o["at"] + o["dur"] > n["at"] + 1e-6] if k == 1 else []
                keys = [x for x in n["keys"] if not any(x in o["keys"] for o in other)]      # both voices on one key: one note
                if keys: flat.append(dict(n, keys=keys, a=t + n["at"] * q, b=t + (n["at"] + n["dur"]) * q, loud=loud, move=m["name"], beat=n["at"], q=q, under=any(o["orn"] for o in other)))
        i = 0
        while i < len(flat):                                                                   # ties
            while flat[i]["tie"] and i + 1 < len(flat) and flat[i + 1]["keys"] == flat[i]["keys"] and abs(flat[i + 1]["a"] - flat[i]["b"]) < .02 and not (k == 0 and flat[i]["orn"]):
                flat[i].update(b=flat[i + 1]["b"], tie=flat[i + 1]["tie"], orn=flat[i]["orn"] or flat[i + 1]["orn"]); del flat[i + 1]
            i += 1
        for i, n in enumerate(flat):
            a, b, d = n["a"], n["b"], n["b"] - n["a"]; nx = flat[i + 1] if i + 1 < len(flat) else None; joined = nx and nx["a"] - b < .02
            near = [x["keys"][0] for x in flat[max(0, i - 5):i + 6]]; v = n["loud"] + max(-6, min(8, (n["keys"][0] - sum(near) / len(near)) * .7))
            unit = 1.5 if n["move"] == "I" else 1; v += 5 if n["beat"] == 0 else 2 if n["beat"] % unit == 0 else -4 if n["beat"] % .5 else -1
            if k == 1: v -= 20 if n["under"] else 4                                                # the line under a trill must not cover it
            if k == 2: v += CELLO - (6 if n["move"] in ("V", "VII", "VIII") else 0)
            v = lambda e=0, v=v: int(max(28, min(122, v + e + rng.gauss(0, 2))))
            quick = d < .3
            if n["slur"] and joined and nx["keys"] != n["keys"]: end = b + .006                # under one bow
            elif joined: end = b - (.012 if quick else .03) if k < 2 else b - d * (.22 if d < .7 else .06)
            else: end = b - min(.03, d * .06)
            at = a + (rng.gauss(0, .003) if k < 2 else 0)
            if n["grace"]:
                if len(n["grace"]) > 1:
                    g = .075
                    for x in n["grace"]: tracks[k].append((at, at + g, x, v(-8))); at += g
                else:
                    g = min(d / 2, .5 * n["q"]); tracks[k].append((at, at + g, n["grace"][0], v(2))); at += g    # leans on the beat
            deep = n["orn"] and k == 0 and n["keys"][0] < 70                                      # low on the strings a trill is easily lost
            devil = n["orn"] and k == 0 and n["dur"] >= 1.5 and n["move"] in ("IV", "VI", "VIII")
            if n["orn"] and not (k == 1 and n["under"]):
                parts = trill(at, end, n["keys"][0], n["up"], devil, rng)
                for j, (x, y, key) in enumerate(parts): tracks[k].append((x, y - (0 if j < len(parts) - 1 else .004), key, v((4 if j == 0 else -7 if j % 2 else -3) + (9 if deep else 0))))
            else:
                ks = sorted(n["keys"]); step = .028 if len(ks) > 1 and k == 1 else 0
                for j, key in enumerate(ks): tracks[k].append((at + j * step, end, key, v()))
            if d > .8 and k != 1:
                for c in range(11): x = c / 10; swell[k].append((a + d * x * .97, .84 + .16 * min(1, x / .4) - .15 * max(0, (x - .5) / .5)))
                swell[k].append((b - .01, .92))
    swell[1] = swell[0]
    for tr in tracks:                                                                          # a key must be up before it comes again
        tr.sort(); last = {}
        for j, (a, b, key, v) in enumerate(tr):
            if key in last and tr[last[key]][1] > a - .004: x = tr[last[key]]; tr[last[key]] = (x[0], max(x[0] + .01, a - .004), x[2], x[3])
            last[key] = j
    return tracks, swell, bars, total

def write(path, only=None):
    tracks, swell, bars, total = perform(); knots = [(0., 0)]; before = 0; head = [(0, 0, b"\xff\x59\x02\xfe\x01")]    # real bars and tempi, so that a player (docs/gallery/human.js) can read them
    def go(t, quarters):                                                                        # a stretch at one tempo
        (t0, k), n = knots[-1], round(quarters * Q); micro = round((t - t0) / n * Q * 1e6); knots.append((t0 + n * micro / Q / 1e6, k + n)); head.append((k, 1, b"\xff\x51\x03" + micro.to_bytes(3, "big")))
    metre = lambda L: head.append((knots[-1][1], 0, b"\xff\x58\x04" + bytes([round(L * 4), 4, 24, 8])))
    for m, i, time, t, q, v, L in bars:
        if t - knots[-1][0] > .02: metre(1); go(t, 1); before = 1                                          # the silence between two movements
        if L != before: metre(L)
        go(t + L * q, L); before = L
        if i + 1 in m["repeats"] or i + 1 == len(m["bars"]): head.append((knots[-1][1], 0, b"\xff\x06\x07section"))
    head.sort(key=lambda e: e[:2]); out = [chunk(head)]
    def T(s):
        j = min(len(knots) - 2, max(0, bisect.bisect_right(knots, (s, 1e9)) - 1)); (a, k), (b, l) = knots[j:j + 2]; return round(k + (s - a) / (b - a) * (l - k))
    for k, (name, prog, cc) in enumerate((("Solo violin", 40, SOLO_CC), ("Solo violin", 40, SOLO_CC), ("Single cello", 42, CELLO_CC))):
        if only is not None and k not in only: continue
        n = name.encode(); ev = [(0, 0, b"\xff\x03" + var(len(n)) + n), (0, 0, bytes([0xc0 | k, prog])), (0, 0, bytes([0xb0 | k, 11, round(cc * .92)]))]
        for a, b, key, v in tracks[k]: ev += [(T(a), 2, bytes([0x90 | k, key, v])), (max(T(a) + 8, T(b)), 1, bytes([0x80 | k, key, 0]))]
        ev += [(T(t), 0, bytes([0xb0 | k, 11, max(1, min(127, round(cc * x)))])) for t, x in swell[k]]
        out.append(chunk(ev))
        if only is None: print(f"{name:13s} {len(tracks[k]):5d} notes, {min(x[2] for x in tracks[k])}-{max(x[2] for x in tracks[k])}, velocity {min(x[3] for x in tracks[k])}-{max(x[3] for x in tracks[k])}, shortest {min(x[1] - x[0] for x in tracks[k]) * 1000:.0f} ms")
    Path(path).write_bytes(b"MThd" + struct.pack(">IHHH", 6, 1, len(out), Q) + b"".join(out)); return bars, total

def check():
    sys.path.insert(0, str(HERE / "fit")); import env, numpy as np, metric
    bars, total = write(OUT); span = {}
    for m, i, time, t, q, v, L in bars: s = span.setdefault(m["name"], [t, t]); s[1] = t + L * q
    span = {n: (a, min(b, a + 60)) for n, (a, b) in span.items()}
    def job(x):
        only, (a, b) = x
        with tempfile.TemporaryDirectory() as d:
            write(d + "/m.mid", only); subprocess.run(["node", str(HERE / "fit/render-midi.mjs"), d + "/m.mid", d + "/x", "", '{"13":0.3}', str(a), str(b)], check=True, capture_output=True)
            y = np.fromfile(d + "/x", np.float32).reshape(2, -1).T.astype(float)
        return metric.lufs(y) if abs(y).max() > 1e-4 else float("nan")
    jobs = [(o, s) for s in span.values() for o in ([0, 1], [2])]
    with ThreadPoolExecutor(8) as ex: r = list(ex.map(job, jobs))
    for j, n in enumerate(span): print(f"{n:5s} violin {r[2*j]:6.1f}  cello {r[2*j+1]:6.1f} LUFS   the violin leads by {r[2*j] - r[2*j+1]:+.1f} dB")

if __name__ == "__main__":
    bars, total = write(OUT); print(OUT.name, "%d:%02d" % divmod(round(total), 60))
    if "--check" in sys.argv: check()
