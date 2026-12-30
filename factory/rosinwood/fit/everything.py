"""The violin against every recording in audio/ (two violins, 17 ways of playing): the same notes, played by the plugin as it stands
(its own vibrato, no hall), and what is different, in plain measures. Every difference stands beside the one between two real takes.

    python3 fit/everything.py [out.json]
"""
import env, sys, json, collections, numpy as np
from multiprocessing import Pool
import data, metric, targets, space
from data import SR
BANDS = [(150, 300), (300, 600), (600, 1200), (1200, 2400), (2400, 4800), (4800, 9000), (9000, 15000)]
db = lambda p: 10 * np.log10(p + 1e-14); R = None
def stft(x, W, H):
    x = np.pad(x, (0, max(0, W - len(x)))); i = np.arange(0, len(x) - W + 1, H)[:, None] + np.arange(W); return np.abs(np.fft.rfft(x[i] * np.hanning(W), axis=1)) ** 2
def power(x, W, H): return stft(x, W, H) if x.ndim == 1 else (stft(x[:, 0], W, H) + stft(x[:, 1], W, H)) / 2
def facts(x, r, off):
    """x starts at the onset; off: when the player lets go, seconds."""
    f0 = data.hz(r["midi"] + r["cents"] / 100); o = {}; m = x if x.ndim == 1 else x.mean(1)
    P = power(x[:int(min(off + .1, 3) * SR)], 4096, 1024); F = np.fft.rfftfreq(4096, 1 / SR); S = P.mean(0); T = S[F > 100].sum()
    for a, b in BANDS: o["band %d-%d" % (a, b)] = db(S[(F >= a) & (F < b)].sum() / T)
    e = data.envelope(x, 64, 512); pk = e[:int(.8 * SR / 64)].max(); at = lambda q: int(np.argmax(e > q * pk)) * 64 / SR * 1000
    o["start: 10 to 80 %, ms"] = at(.8) - at(.1)
    A = power(x[:int(.09 * SR)], 1024, 256).mean(0); f = np.fft.rfftfreq(1024, 1 / SR); o["start: share above 2.5 kHz, dB"] = db(A[f > 2500].sum() / A[f > 100].sum())
    if off > .3 and r["sid"] not in targets.STRUCK:   # the end, seen from where the tone has sunk by 12 dB: the same point in both
        g = data.envelope(x, 64, 1024); hold = np.median(g[int(.15 * SR / 64):int(.8 * off * SR / 64)]) if off > .4 else np.percentile(g, 75); above = np.flatnonzero(g > .25 * hold); i = above[-1]; half = np.flatnonzero(g > .7 * hold)[-1]
        o["end: from -3 to -12 dB, ms"] = (i - half) * 64 / SR * 1000
        for t in (.1, .3):
            j = i + int(t * SR / 64)
            if j < len(g): o["end: %.1f s after that, dB" % t] = float(20 * np.log10(g[j] / hold + 1e-6))
    if off > .8 and r["sid"] not in targets.STRUCK:
        h = x[int(.3 * SR):int(min(off - .1, 3.3) * SR)]; mid = lambda lo, hi: [k for k in range(1, 40) if lo < (k + .5) * f0 < hi]
        Q = power(h, 8192, 2048); G = np.fft.rfftfreq(8192, 1 / SR); q = Q.mean(0)
        for n, lo, hi in (("1-4", 1000, 4000), ("4-9", 4000, 9000)):
            k = mid(lo, hi)
            if len(k) > 1: o["noise between overtones %s kHz, dB" % n] = float(np.mean([db(q[abs(G - (j + .5) * f0) < .12 * f0].mean()) - db(max(q[abs(G - j * f0) < .2 * f0].max(), q[abs(G - (j + 1) * f0) < .2 * f0].max())) for j in k]))
        H = np.array([q[abs(G - j * f0) < 10 + .012 * j * f0].sum() for j in range(1, 13)]); H = db(H / H.sum())
        for j in range(12):
            if (j + 1) * f0 < 12000: o["overtone %02d" % (j + 1)] = H[j]
        U = power(h, 2048, 512); g = np.fft.rfftfreq(2048, 1 / SR); K = [j for j in range(1, 9) if j * f0 < 7000]; L = np.array([db(U[:, abs(g - j * f0) < max(25, .25 * f0)].sum(1)) for j in K]).T; tot = db(U.sum(1))
        slow = lambda z: z - np.convolve(np.pad(z, 21, "edge"), np.ones(43) / 43, "valid")
        o["loudness wobble, dB"] = np.std(slow(tot)); o["each overtone's own movement, dB"] = float(np.median([np.std(slow(L[:, i] - tot)) for i in range(len(K))]))
        t, ap = data.f0_track(m[int(.3 * SR):int(min(off - .1, 3.3) * SR)], f0, hop=512); c = 1200 * np.log2(t / f0); c = c[ap < .25]
        if len(c) > 60:
            c = c - np.median(c); z = np.abs(np.fft.rfft((c - c.mean()) * np.hanning(len(c)), 4096)) ** 2; ff = np.fft.rfftfreq(4096, 512 / SR); b = (ff > 3.5) & (ff < 8.5)
            o["vibrato size, cents"] = float(np.sqrt(2) * np.sqrt(np.var(c) * z[b].sum() / z.sum())); o["vibrato speed, per s"] = float(ff[b][np.argmax(z[b])]); o["pitch drift, cents"] = float(np.sqrt(np.var(c) * z[(ff > 0) & (ff < 3)].sum() / z.sum()))
    return {k: float(v) for k, v in o.items()}
def job(a):
    global R
    i, r = a
    from renderer import Renderer
    R = R or Renderer(); off = min(r["off"], 4.0); cut = int((off + .55) * SR); D = targets.data
    x = targets.onset(targets._decoded(r["path"], tuple(r.get("seg", ())), 10 ** 7), r["sid"]); held = r["off"] <= 4
    y = targets.onset(D.trim(R.render(style=r["sid"], violin=0, midi=r["midi"] + r["cents"] / 100, vel=r["vel"], off=off if held else off + 9, dur=off + .7, params={14: 0.0, 12: 0.0}, stereo=True, seed=7919 * i + 1)), r["sid"])
    x, y = x[:cut], y[:cut]; n = min(len(x), int(2.5 * SR)); k = lambda z: z[:n]
    fx, fy = facts(x, r, off), facts(y, r, off)
    if not held:
        for q in list(fx):
            if q.startswith("end:"): fx.pop(q); fy.pop(q, 0)
    return i, metric.match(k(x), k(y)), metric.tone_match(k(x), k(y)), fx, fy
if __name__ == "__main__":
    recs = [r for r in targets.load_all() if "legno" not in space.STYLES[r["sid"]]]; print(len(recs), "recordings", flush=True); out = [None] * len(recs)
    with Pool(10) as p:
        for i, m, t, a, b in p.imap_unordered(job, enumerate(recs), 4): r = recs[i]; out[i] = dict(set=r["set"], style=space.STYLES[r["sid"]], midi=r["midi"], dyn=r["dyn"], vel=r["vel"], off=r["off"], path=r["path"], match=m, tone=t, real=a, model=b)
    json.dump(out, open(sys.argv[1] if len(sys.argv) > 1 else "/tmp/everything.json", "w"))
    med = lambda v: float(np.nanmedian(v)) if len(v) else np.nan
    print("\n%-22s %5s | match tone | A and B: typical difference in tone per band, dB (model minus real) %s" % ("style", "n", " ".join("%d" % a for a, _ in BANDS)))
    for s in space.STYLES:
        for v in "AB":
            q = [o for o in out if o["style"] == s and o["set"] == v]
            if q: print("%-20s %s %5d | %5.1f %5.1f | " % (s, v, len(q), med([o["match"] for o in q]), med([o["tone"] for o in q])) + " ".join("%5.1f" % med([o["model"][k] - o["real"][k] for o in q]) for k in ["band %d-%d" % b for b in BANDS]))
    # two takes of one note: same violin, style, pitch and loudness
    G = collections.defaultdict(list)
    for o in out: G[(o["set"], o["style"], o["midi"], o["dyn"])].append(o)
    twins = [(v[0], v[1]) for v in G.values() if len(v) > 1]
    def report(title, sel):
        q = [o for o in out if sel(o)]; w = [t for t in twins if sel(t[0])]; print("\n== %s: %d notes, %d pairs of real takes\n%-40s %8s %8s | typical miss: %6s %10s" % (title, len(q), len(w), "", "real", "plugin", "plugin", "two takes"))
        for k in sorted({k for o in q for k in o["real"]}):
            z = [(o["real"][k], o["model"][k]) for o in q if k in o["real"] and k in o["model"]]; u = [abs(a["real"][k] - b["real"][k]) for a, b in w if k in a["real"] and k in b["real"]]
            if len(z) > 4: z = np.array(z); print("%-40s %8.1f %8.1f | %21.1f %10.1f" % (k, med(z[:, 0]), med(z[:, 1]), med(abs(z[:, 0] - z[:, 1])), med(u)))
    LONG = ("Sustain", "Non vibrato", "Molto vibrato"); QUICK = ("Spiccato", "Staccato", "Martele")
    report("held notes, violin A", lambda o: o["style"] in LONG and o["set"] == "A"); report("held notes, violin B", lambda o: o["style"] in LONG and o["set"] == "B")
    for n, a, b in (("G string", 55, 61), ("D string", 62, 68), ("A string", 69, 75), ("E string", 76, 87), ("very high", 88, 110)): report("held, " + n, lambda o: o["style"] in LONG and a <= o["midi"] <= b)
    for n, a, b in (("quiet", 0, .35), ("loud", .75, 1)): report("held, " + n, lambda o: o["style"] in LONG and a <= o["vel"] <= b)
    report("short strokes", lambda o: o["style"] in QUICK); report("plucked", lambda o: o["style"] in ("Pizzicato", "Snap pizz")); report("tremolo", lambda o: o["style"] == "Tremolo")
