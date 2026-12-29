#!/usr/bin/env python3
"""Rosinwood beside "Cremona in Faust" (https://github.com/sletz/faust-violin, AGPL-3.0) and one real violin playing alone.
    python3 factory/rosinwood/cremona.py DIR <recording> <score.mid>
DIR holds the engine of its web page (see fit/cremona.mjs); recording and score as in versus.py.
Both models get the same notes, times and loudness, each with its default settings, and are heard equally loud. Writes to demo/:
  bach-real-cremona-rosinwood.wav      each phrase three times: real violin, Cremona, Rosinwood A
  vivaldi-cremona-then-rosinwood.wav   each phrase twice; vivaldi-cremona.wav the whole piece
and prints the comparison in numbers against the real violin (both models without their room).
"""
import sys, json, subprocess
from pathlib import Path
HERE = Path(__file__).resolve().parent; sys.path[:0] = [str(HERE), str(HERE / "fit")]
import env, numpy as np, data, phrases, summer, versus
from versus import SR, even, fade, save
from solo import GROUPS, ED, bands, moving
from noise import between
gap = lambda s: np.zeros((int(s * SR), 2))

def cremona(d, jobs):
    b = subprocess.run(["node", str(HERE / "fit/cremona.mjs"), d], input=json.dumps(jobs).encode(), capture_output=True, check=True).stdout
    x = np.frombuffer(b, np.float32).astype(float); out = []; at = 0
    for j in jobs: n = int(np.ceil(j["dur"] * SR)); out.append(x[at:at + 2 * n].reshape(2, n).T); at += 2 * n
    return out

def events(ns): return sorted([e for a, b, m, v in ns for e in ([a, 1, m, v], [b - .004, 0, m])], key=lambda e: (e[0], e[1]))

if __name__ == "__main__":
    d = sys.argv[1]; real, ns, at, _ = versus.matched(sys.argv[2], sys.argv[3]); t0 = ns[0][0] - .1; end = ns[-1][1] + .3
    bach = [[a - t0, b - t0, m, v] for a, b, m, v in ns]; s = 60 / summer.BPM / 480
    viv = [[.1 + a * s, .1 + b * s, m, v / 127] for a, b, m, v in summer.notes()]; dv = viv[-1][1] + 2
    C = cremona(d, [dict(notes=bach, dur=end - t0), dict(notes=viv, dur=dv), dict(notes=bach, dur=end - t0, reverb=0)])
    R = phrases.play([dict(events=events(bach), dur=end - t0), dict(events=events(viv), dur=dv)] + [dict(events=events(bach), dur=end - t0, params={'violin': v, 12: 0}) for v in (0, 1)])
    out = []
    for q in range(0, versus.BEATS, 8):
        a, b = at(q) - .03, at(min(q + 8, versus.BEATS)) + (.2 if q + 8 >= versus.BEATS else -.03)
        for x, off in ((real, 0), (C[0], t0), (R[0], t0)): out += [fade(even(x[max(0, int((a - off) * SR)):int((b - off) * SR)])), gap(.35)]
        out.append(gap(.5))
    save("bach-real-cremona-rosinwood.wav", np.concatenate(out)); save("vivaldi-cremona.wav", even(C[1])); out = []
    CUTS = [0, 5, 9, 13, 19, 25, 28, 31.6]
    for a, b in zip(CUTS, CUTS[1:]):
        for x in (C[1], R[1]): out += [fade(even(x[int((.07 + a * 1440 * s) * SR):int((.07 + b * 1440 * s) * SR)])), gap(.35)]
        out.append(gap(.4))
    save("vivaldi-cremona-then-rosinwood.wav", np.concatenate(out))
    print("\nenergy by band, dB, from Hz " + " ".join(f"{e:4d}" for e in ED[:-1]) + " | overtones move | noise between overtones 350-5600 Hz: at the start, later | start: level at 15 ms")
    size = {}
    for name, lo, hi in GROUPS:
        q = [n for n in ns if lo <= n[2] < hi and n[1] - n[0] > .2 and sum(o[0] < n[1] - .02 and o[1] > n[0] + .02 for o in ns) == 1]; ref = None
        for who, x, off in (("real violin", real, 0), ("Cremona", C[2], t0), ("Rosinwood A", R[2], t0), ("Rosinwood B", R[3], t0)):
            cut = [x[int((a - off + .04) * SR):int((b - off) * SR)] for a, b, *_ in q]; B = np.median([bands(c) for c in cut], 0); w = int(.095 * SR)
            nz = [[10 * np.log10(np.nansum(10 ** (between(x[int((n[0] - off + z) * SR):int((n[0] - off + z) * SR) + w], data.hz(n[2]), 4096)[0][:4] / 10))) for n in q] for z in (-.005, .1)]
            lv = [10 * np.log10((x[int((n[0] - off + .005) * SR):int((n[0] - off + .025) * SR)] ** 2).mean() / (x[int((n[0] - off + .08) * SR):int((n[0] - off + .19) * SR)] ** 2).mean() + 1e-9) for n in q]
            if ref is None: ref = B
            e = np.abs(B - ref)[B.clip(ref) > -40].mean(); size.setdefault(who, []).append(e)
            print(f"{name:14s} n={len(q):3d} {who:11s} " + " ".join(f"{v:4.0f}" for v in B) + f" | {np.nanmedian([moving(c, n[2]) for c, n in zip(cut, q)]):4.1f} | {np.nanmedian(nz[0]):5.0f} {np.nanmedian(nz[1]):5.0f} | {np.median(lv):5.1f} | bands off by {e:.1f} dB")
    print("bands off, mean: " + ", ".join(f"{k} {np.mean(v):.1f} dB" for k, v in size.items() if k != "real violin"))
