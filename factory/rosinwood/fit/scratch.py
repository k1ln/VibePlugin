"""Scratching: what in a note does not repeat from one vibration to the next, in dB against the note (each note first straightened, so vibrato does not count).

    python3 fit/scratch.py <vib> <bach violin audio> <wasm> "" "59=0" ...  or  "file.wasm:59=0|lab"
Typical and worst (95th percentile) 30 ms: at the start of notes (first 0.1 s) and while they are held; above 1.5 kHz only. Violinists alone (rooms count against them) and the plugin playing their notes.
"""
import sys, json, subprocess, tempfile, os, glob, numpy as np
from concurrent.futures import ThreadPoolExecutor, ProcessPoolExecutor
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); import rosin; from scipy.signal import butter, sosfiltfilt; SR = 44100
def every(a):
    x, notes, tune = a; st, he = [], []; F = butter(4, 1500, "high", fs=SR, output="sos")
    for s, e, k in notes:
        if e - s < .16: continue
        f0 = tune * 2 ** ((k - 69) / 12); y = rosin.straight(x[max(0, int((s + .01) * SR)):int(min(e, s + .8) * SR)], f0)
        if y is None or len(y) < 4000: continue
        h = sosfiltfilt(F, y); w = 1323; n = (len(y) - 2 * w) // 441; best = np.full(n, 9.); T = SR / f0
        for off in np.arange(-.012, .0121, .003):
            q = 2 * T * (1 + off); i = np.arange(len(h) - int(q) - 2); g = i + q; j = g.astype(int); sh = h[j] * (1 - g + j) + h[j + 1] * (g - j); d = (h[i] - sh) ** 2; c = np.cumsum(np.r_[0, d]); m = [(c[min(t * 441 + w, len(d))] - c[min(t * 441, len(d))]) for t in range(n)]; best = np.minimum(best, np.array(m) / 2 if (best > 8).all() else np.minimum(best, np.array(m) / 2))
        full = np.array([(y[t * 441:t * 441 + w] ** 2).sum() for t in range(n)]); r = 10 * np.log10(best / np.maximum(full, np.median(full) * .3) + 1e-9); st += list(r[:8]); he += list(r[8:])
    return st, he
def show(n, R): a = np.concatenate([r[0] for r in R]); b = np.concatenate([r[1] for r in R]); print("%-44s start: typical %5.1f, worst %5.1f | held: typical %5.1f, worst %5.1f" % (n[-44:], np.median(a), np.percentile(a, 95), np.median(b), np.percentile(b, 95)))
if __name__ == "__main__":
    vib, audio, wasm, *V = sys.argv[1:]; d = tempfile.mkdtemp(); T = []
    for name in ("john-garner_bwv1002_mov1", "john-garner_bwv1002_mov2", "minji-kim_bwv1003_mov1", "minji-kim_bwv1003_mov2", "kinga-augustyn_bwv1005_mov2"):
        q = np.load(f"{vib}/{name}.npz", allow_pickle=True); s = q["start"]; e = s + q["real"]; k = q["notes"][:, 2]; z = (s > 5) & (s < 25); al = q["alone"][z]; n = np.c_[s[z] - 4.7, e[z] - 4.7, k[z]]
        x = np.frombuffer(subprocess.run(["ffmpeg", "-v", "error", "-ss", "4.7", "-t", "23", "-i", glob.glob(f"{audio}/*/{name}.*")[0], "-f", "f32le", "-ac", "1", "-ar", str(SR), "-"], capture_output=True, check=True).stdout, np.float32).astype(float)
        n = n[np.argsort(n[:, 0])]; json.dump([[float(a), float(b), int(c)] for a, b, c in n], open(d + "/n%d" % len(T), "w")); T.append((name, x, np.c_[s[z] - 4.7, e[z] - 4.7, k[z]][al.astype(bool)], 440 * 2 ** (float(q["tune"]) / 1200)))
    def go(a):
        v, i = a; w, _, r = V[v].rpartition(":") if ".wasm:" in V[v] else (wasm, "", V[v]); p, _, lab = r.partition("|"); o = d + "/%d_%d" % a
        subprocess.run(["node", "fit/rosin.mjs", d + "/n%d" % i, o, w, json.dumps({"16": .5, **{z.split("=")[0]: float(z.split("=")[1]) for z in p.split(",") if z}}), lab], check=True); return np.fromfile(o, np.float32).astype(float), T[i][2], 440.
    with ThreadPoolExecutor(8) as th: X = list(th.map(go, [(v, i) for v in range(len(V)) for i in range(len(T))]))
    with ProcessPoolExecutor(8) as ex: R = list(ex.map(every, [t[1:] for t in T] + X))
    for p in ("john", "minji", "kinga"): show("real: " + p, [r for t, r in zip(T, R) if t[0].startswith(p)])
    for v in range(len(V)): show(V[v] or "now", R[(v + 1) * len(T):(v + 2) * len(T)])
