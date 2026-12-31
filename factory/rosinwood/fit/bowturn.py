"""How a bow change on one pitch sounds with violinists playing alone: how far the tone gives way, for how long, and what remains.
    python3 fit/bowturn.py <vib folder of ../human/vibrato_measure.py> <historic> <bach clone>
Two places: a key played twice in a row without a rest (both at least half a second), and dips inside single notes of 2.5 s and more.
Level of the overtones and level between them, every 5 ms, against the median of 0.12 to 0.35 s on both sides."""
import sys, os, re, csv, glob, json, numpy as np
from concurrent.futures import ProcessPoolExecutor
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)) + "/../../human"); from vibrato_measure import load, SR
HOP = 110
def levels(x, f0):
    n = 1024; w = np.hanning(n); m = (len(x) - n) // HOP
    S = abs(np.fft.rfft(x[np.arange(m)[:, None] * HOP + np.arange(n)] * w, 4096)) ** 2; f = np.fft.rfftfreq(4096, 1 / SR); k = f / f0; near = abs(k - np.round(k)) * f0
    band = (f > 180) & (f < 9000); tone = band & (near < 50); rest = band & (near > min(.42 * f0, 110)) & (f > 1500)
    return 10 * np.log10(S[:, tone].sum(1) + 1e-12), 10 * np.log10(S[:, tone & (f > 2000)].sum(1) + 1e-12), 10 * np.log10(S[:, rest].mean(1) + 1e-14)
def dip(L, c, r=.14):
    """deepest place within r s of frame c -> depth dB, width at half depth ms, high overtones' depth, rise between the overtones, that against the tone"""
    a, h, b = L; F = SR / HOP; q = lambda s: int(s * F); lo, hi = max(0, c - q(r)), c + q(r); i = lo + int(np.argmin(a[lo:hi])); s = np.r_[a[max(0, i - q(.35)):max(0, i - q(.12))], a[i + q(.12):i + q(.35)]]
    if len(s) < q(.2): return None
    j = np.r_[np.arange(max(0, i - q(.35)), max(0, i - q(.12))), np.arange(i + q(.12), min(len(a), i + q(.35)))]; m = np.median(a[j]); d = m - a[i]; u = v = i
    while u > 0 and a[u] < m - d / 2: u -= 1
    while v < len(a) - 1 and a[v] < m - d / 2: v += 1
    z = slice(max(0, i - q(.04)), i + q(.08)); return i, d, (v - u) / F * 1000, np.median(h[j]) - h[z].min(), b[z].max() - np.median(b[j]), b[z].max() - m
def job(a):
    f, src = a; z = np.load(f); N, st, re_ = z["notes"].astype(float), z["start"], z["real"]; al = z["alone"] > 0; out = []; idx = np.where(al)[0]
    R = []
    for i, j in zip(idx[:-1], idx[1:]):
        if j == i + 1 and N[i, 2] == N[j, 2] and N[i, 1] - N[i, 0] > .5 and N[j, 1] - N[j, 0] > .5 and N[j, 0] - N[i, 1] < .05: R.append(("again", N[j, 0], N[i, 2], .5))
    for i in idx:
        if N[i, 1] - N[i, 0] > 2.5 and N[i, 1] - N[i, 0] < 15: R.append(("long", N[i, 0], N[i, 2], N[i, 1] - N[i, 0]))
    for kind, t, k, d in R:
        f0 = 440 * 2 ** ((k + float(z["tune"]) / 100 - 69) / 12); lo = OFF[os.path.basename(f)]
        if kind == "again":
            x = load(src, max(0, lo + t - .6), 1.2); L = levels(x, f0); r = dip(L, int(.6 * SR / HOP) - 4, .1)
            if r: out.append(("again", k, *r[1:]))
        else:
            x = load(src, max(0, lo + t), d); L = levels(x, f0); F = SR / HOP; best = []
            for c in range(int(.8 * F), len(L[0]) - int(.8 * F), int(.1 * F)):
                r = dip(L, c, .06)
                if r and r[2] < 260: best.append(r)
            if best: b = max(best, key=lambda r: r[1]); out.append(("long", k, *b[1:], d, b[0] / F))
    return out
if __name__ == "__main__":
    vib, old, clone = sys.argv[1:4]; D = clone + "/bach-violin"; J = []; OFF = {}; tag = lambda p: re.sub(r"\W+", "", os.path.basename(p))[:30]
    for r in csv.DictReader(open(D + "/info.csv")):
        p = f"{D}/audio/{r['collection']}/{r['source_filename']}"; v = f"{vib}/{r['filename']}.npz"
        if os.path.exists(p) and os.path.exists(v):
            q = [float(x["start"]) for x in csv.DictReader(open(f"{D}/alignments/{r['collection']}/{r['filename']}.csv"))]; OFF[os.path.basename(v)] = max(0, min(q) - .5); J.append((v, p))
    print(len(J), "movements"); import multiprocessing as mp
    with ProcessPoolExecutor(6, mp_context=mp.get_context("fork")) as ex: A = [y for r in ex.map(job, J) for y in r]
    for kind in ("again", "long"):
        r = np.array([y[2:7] for y in A if y[0] == kind]); print("\n%s: %d places" % (kind, len(r)))
        if len(r):
            for n, c in zip(("tone gives way dB", "for ms (half depth)", "overtones over 2 kHz dB", "between overtones, rise dB", "the same against the tone"), r.T): print("  %-28s 10%% %5.1f  25%% %5.1f  half %5.1f  75%% %5.1f  90%% %5.1f" % (n, *np.percentile(c, [10, 25, 50, 75, 90])))
    print("\nlong notes: key, depth, ms, overtones, between, against the tone | length, where"); [print("  %3d %5.1f %5.0f %5.1f %5.1f %5.1f | %4.1f %4.1f" % y[1:]) for y in sorted((y for y in A if y[0] == "long"), key=lambda y: -y[7])[:16]]
