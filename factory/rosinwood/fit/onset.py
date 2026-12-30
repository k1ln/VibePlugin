"""How abruptly does the sound change from note to note? Level step (dB within 12 ms) in the whole tone and at 2 to 7 kHz, new overtones only.
    python3 fit/onset.py name=recording[:from:to] ...
"""
import sys
import env, numpy as np, data, many
from concurrent.futures import ProcessPoolExecutor
SR = 44100
def job(a):
    n, r = a.split("=", 1); r, *w = r.split(":"); x = data.load(r); w = [float(v) for v in w] or [0, 1e9]; m = x[int(w[0] * SR):int(w[1] * SR)]
    p, ap = many.track(m); N = many.notes(p, ap); out = []
    for (a, b, q), nx in zip(N, N[1:]):
        d = (nx[1] - nx[0]) / 100
        if not .1 < d < .4 or nx[0] - b > 8 or abs(q - nx[2]) < .8: continue
        i0 = int((b / 100 - .03) * SR); y = m[max(0, i0):i0 + int(.2 * SR)]
        if len(y) < 8800 or i0 < 0: continue
        F = np.array([np.abs(np.fft.rfft(y[i:i + 1024] * np.hanning(1024), 8192)) ** 2 for i in range(0, len(y) - 1024, 132)]); f0 = data.hz(nx[2]); hs = [h for h in range(1, 14) if f0 * h < 7000 and min(abs(h * 2 ** ((nx[2] - q) / 12) - g) / h for g in range(1, 24)) > .035]
        if len(hs) < 2: continue
        L = 10 * np.log10(np.array([F[:, int(f0 * h * 8192 / SR) - 3:int(f0 * h * 8192 / SR) + 4].max(1) for h in hs]) + 1e-12); hi = [k for k, h in enumerate(hs) if f0 * h > 2000]
        s = (L[4:] - L[:-4]).max(1) if 0 else (L[:, 4:] - L[:, :-4]).max(1); t = [np.argmax(l > l[20:].max() - 3) * 3 - np.argmax(l > l[20:].max() - 15) * 3 for l in L]
        out.append((np.median(s), np.median(s[hi]) if hi else np.nan, np.median(t), np.std([np.argmax(l > l[20:].max() - 6) * 3 for l in L])))
    return n, np.nanmedian(np.array(out), 0), len(out)
if __name__ == "__main__":
    print(" " * 16 + "steepest step, dB in 12 ms: all, above 2 kHz | ms from -15 to -3 dB | overtones apart by, ms")
    with ProcessPoolExecutor(6) as ex:
        for n, v, k in ex.map(job, sys.argv[1:]): print(f"{n:16s}" + "   ".join(f"{u:6.1f}" for u in v), f"  n={k}")
