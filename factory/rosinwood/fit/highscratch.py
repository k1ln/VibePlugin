"""Scratching of single high notes, without hall: every key alone, long and short, five times each.

    python3 fit/highscratch.py "file.wasm:59=0|lab" ...
What does not repeat from one vibration to the next, dB against the note: typical and worst 25 ms, by register; and the worst keys.
"""
import sys, json, subprocess, tempfile, os, numpy as np
from concurrent.futures import ThreadPoolExecutor, ProcessPoolExecutor
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); import rosin; SR = 44100; REG = eval(os.environ.get('REG', '[(72, 78), (79, 84), (85, 90), (91, 97)]')); LOW = float(os.environ.get('LOW', 0))
FAST = 'FAST' in os.environ; N, t = [], .1
for r in range(int(os.environ.get('TAKES', 5))):
    for k in range(REG[0][0], REG[-1][1] + 1):
        if FAST: # one note straight after another, a tenth of a second each, as in the Presto
            for i in range(6): N.append((t, t + .09, k - (i % 2))); t += .1
            t += .3
        else:
            for d in (.7, .2): N.append((t, t + d, k)); t += d + .25
def rough(a):
    x, notes = a; out = []
    for s, e, k in notes:
        f0 = 440 * 2 ** ((k - 69) / 12); y = x[int((s + (.035 if FAST else .02)) * SR):int((e - .01) * SR)] if FAST else rosin.straight(x[int((s + (.035 if FAST else .02)) * SR):int((e - .01) * SR)], f0)
        if y is None: out.append((k, e - s, np.nan, np.nan)); continue
        T = SR / f0; w = 551 if FAST else 1102; n = (len(y) - 2 * w) // 220
        if n < 2: out.append((k, e - s, np.nan, np.nan)); continue
        if FAST: w0 = np.hanning(441); y = y / np.sqrt(np.convolve(y * y, w0 / w0.sum(), 'same') + 1e-12) # swelling is no scratch
        full = y
        if LOW: from scipy.signal import butter, sosfiltfilt; y = sosfiltfilt(butter(4, LOW, 'high', fs=SR, output='sos'), y)
        res = []
        for off in np.arange(-.01, .0101, .002):
            q = 3 * T * (1 + off); i = np.arange(len(y) - int(q) - 2); g = i + q; j = g.astype(int); d = (y[i] - y[j] * (1 - g + j) - y[j + 1] * (g - j)) ** 2; c = np.r_[0, np.cumsum(d)]; res.append([(c[min(m * 220 + w, len(d))] - c[min(m * 220, len(d))]) / 2 for m in range(n)])
        p = np.array([(full[m * 220:m * 220 + w] ** 2).sum() for m in range(n)]); v = 10 * np.log10(np.min(res, 0) / np.maximum(p, .3 * np.median(p)) + 1e-9); out.append((k, e - s, np.median(v), np.percentile(v, 90)))
    return np.array(out)
if __name__ == "__main__":
    d = tempfile.mkdtemp(); json.dump(N, open(d + "/n", "w")); V = sys.argv[1:]
    def go(i):
        w, _, r = V[i].partition(":"); p, _, lab = r.partition("|"); subprocess.run(["node", "fit/rosin.mjs", d + "/n", d + "/%d" % i, w, json.dumps({"16": 0, "55": 0, **{z.split("=")[0]: float(z.split("=")[1]) for z in p.split(",") if z}}), lab], check=True); return np.fromfile(d + "/%d" % i, np.float32).astype(float)
    with ThreadPoolExecutor(8) as th: X = list(th.map(go, range(len(V))))
    c = np.array_split(np.array(N), 4)
    with ProcessPoolExecutor(8) as ex: Q = list(ex.map(rough, [(x, q) for x in X for q in c]))
    print(" " * 34 + "".join("%-26s" % ("keys %d-%d long | short" % r) for r in REG))
    for i, v in enumerate(V):
        r = np.concatenate(Q[4 * i:4 * i + 4]); L = r[:, 1] > (0 if FAST else .5); m = {k: np.nanmean(r[L & (r[:, 0] == k), 3]) for k in range(REG[0][0], REG[-1][1] + 1)}
        print("%-32s" % v.split("/")[-1][-32:], "".join("%5.0f %4.0f | %4.0f %4.0f     " % tuple(np.nanmedian(r[(r[:, 0] >= a) & (r[:, 0] <= b) & z, j]) for z in (L, ~L) for j in (2, 3)) for a, b in REG), "worst", " ".join("%d:%.0f" % q for q in sorted(m.items(), key=lambda q: -q[1])[:5]))
