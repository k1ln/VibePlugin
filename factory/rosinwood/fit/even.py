"""How evenly a player plays: notes of violinists alone (Bach) against the plugin playing the same notes at the same moments, all with the same force.

    python3 fit/even.py <vib> <bach violin audio> <wasm> "" "53=0.5" ...
Short-term level (50 ms), 10th to 90th percentile; the level of each note against the ones around it; how much a held note wanders.
"""
import sys, json, subprocess, tempfile, os, glob, numpy as np
from concurrent.futures import ThreadPoolExecutor
SR = 44100
def facts(x, notes):
    e = np.convolve(x ** 2, np.ones(2205) / 2205, "same")[::441]; L = 10 * np.log10(e + 1e-10); a, b = int(notes[0][0] * 100), int(notes[-1][1] * 100); v = np.percentile(L[a:b], (10, 90))
    lev = np.array([np.median(L[int(s * 100) + 4:max(int(s * 100) + 7, int(q * 100) - 2)]) for s, q, _ in notes]); near = np.array([lev[i] - np.median(lev[max(0, i - 3):i + 4]) for i in range(len(lev))])
    wander = [np.std(L[int(s * 100) + 8:int(q * 100) - 4]) for s, q, _ in notes if q - s > .35]
    return v[1] - v[0], np.percentile(near, 5), np.percentile(near, 95), np.median(wander)
def show(n, r): print("%-46s level 10-90 %% %5.1f dB | a note against its neighbours %5.1f to %4.1f | a held note wanders %4.1f" % (n, *np.mean(r, 0)))
vib, audio, wasm, *V = sys.argv[1:]; d = tempfile.mkdtemp(); T = []
for name, S in (("john-garner_bwv1002_mov1", 4.7), ("john-garner_bwv1002_mov2", 5), ("john-garner_bwv1002_mov5", 5), ("minji-kim_bwv1003_mov1", 5), ("minji-kim_bwv1003_mov2", 5), ("kinga-augustyn_bwv1005_mov2", 5)):
    q = np.load(f"{vib}/{name}.npz", allow_pickle=True); s = q["start"]; e = s + q["real"]; k = q["notes"][:, 2]; z = (s > S) & (s < S + 25); n = [[float(a - S + .3), float(b - S + .3), int(c)] for a, b, c in sorted(zip(s[z], e[z], k[z]))]
    x = np.frombuffer(subprocess.run(["ffmpeg", "-v", "error", "-ss", str(S - .3), "-t", "28", "-i", glob.glob(f"{audio}/*/{name}.*")[0], "-f", "f32le", "-ac", "1", "-ar", str(SR), "-"], capture_output=True, check=True).stdout, np.float32).astype(float)
    json.dump(n, open(d + "/n%d" % len(T), "w")); T.append((name, n, facts(x, n)))
for p in ("john", "minji", "kinga"): show("real: " + p, [t[2] for t in T if t[0].startswith(p)])
def go(a):
    v, i = a; p, _, lab = V[v].partition("|"); o = d + "/%d_%d" % a; subprocess.run(["node", "fit/rosin.mjs", d + "/n%d" % i, o, wasm, json.dumps({"16": .5, **{z.split("=")[0]: float(z.split("=")[1]) for z in p.split(",") if z}}), lab], check=True); return facts(np.fromfile(o, np.float32).astype(float), T[i][1])
with ThreadPoolExecutor(8) as ex: Q = list(ex.map(go, [(v, i) for v in range(len(V)) for i in range(len(T))]))
for v in range(len(V)): show(V[v] or "now", Q[v * len(T):(v + 1) * len(T)])
