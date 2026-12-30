"""The tone of the sections, overtone by overtone: every long and short note recorded of each section against the model playing it.

    python3 fit/tone.py [--fit]     # prints the miss as it is; --fit: gentle corrections (TONE in dsp/ensemble.ts), printed, not written
"""
import env, sys, re, glob, json, subprocess, os, numpy as np; from concurrent.futures import ThreadPoolExecutor, ProcessPoolExecutor
import data, section as se, lone
SR = 44100; NH = 24; A = se.A; HZ = np.array(list(se.HZ) + [8000.0, 11314.0]); Q = 1.4; HERE = se.HERE
SETS = [("violins", 2, "Violin Section/susVib/*", "Violin Section/Spic/*"), ("violas", 4, "Viola Section/susvib/*", "Viola Section/spic/*"), ("cellos", 5, "Cello Section/susvib/*", "Cello Section/spic/*"), ("basses", 6, "Solo Contrabass/SusVib/*", "Solo Contrabass/Spic/*")]
def over(x, k, long):
    """levels of the overtones, dB against all of them together"""
    x = x if x.ndim == 2 else x[:, None]; x = x[int(.4 * SR):int(2.1 * SR)] if long else x[int(.02 * SR):int(.02 * SR) + 8192]; W = 8192
    if len(x) < W: x = np.pad(x, ((0, W - len(x)), (0, 0)))
    w = np.hanning(W)[:, None]; P = np.mean([(abs(np.fft.rfft(x[i:i + W] * w, axis=0)) ** 2).mean(1) for i in range(0, len(x) - W + 1, 4096)], 0); F = np.fft.rfftfreq(W, 1 / SR); f0 = 440 * 2 ** ((k - 69) / 12)
    h = np.array([P[abs(F - n * f0) < 9 + .015 * n * f0].sum() if n * f0 < 9000 else np.nan for n in range(1, NH + 1)]); return 10 * np.log10(h / np.nansum(h) + 1e-7)
def load(a):
    p, long = a; q = re.search(r"_([A-G]#?\d)_v(\d)", p); k = 24 + 12 * int(q[1][-1]) + se.NOTES.index(q[1][:-1]); x = data.load(p, stereo=True)
    if not long: x = data.trim(x)
    return k, .4 if q[2] == "1" else .8, long, over(x, k, long)
def model(who, keys, tone=None):
    jobs = [dict(who=who, midi=k, vel=v, style=0 if l else 4, **({"tone": tone} if tone is not None else {})) for k, v, l in keys]
    b = subprocess.run(["node", HERE + "/section.mjs", HERE + "/../strings.wasm"], input=json.dumps(jobs).encode(), capture_output=True, check=True).stdout
    X = np.frombuffer(b, np.float32).astype(float).reshape(len(jobs), 2, -1); return np.array([over(x.T if l else data.trim(x.T), k, l) for x, (k, v, l) in zip(X, keys)])
norm = lambda z: z - 10 * np.log10(np.nansum(10 ** (z / 10), 1, keepdims=True))
def one(a):
    name, who, rows, now = a; keys = sorted({r[:3] for r in rows}); R = np.array([np.nanmedian([r[3] for r in rows if r[:3] == k], 0) for k in keys]); f = np.array([440 * 2 ** ((k - 69) / 12) * np.arange(1, NH + 1) for k, _, _ in keys])
    M = model(who, keys); ok = np.isfinite(R) & (np.maximum(R, M) > -32); ok2 = ok
    miss = lambda Z, s=slice(None): (np.median(abs(Z - R)[ok]), np.median(np.nanmax(np.where(ok, abs(Z - R), np.nan)[:, :6], 1)))
    out = "%-8s %3d notes  as it is: typical miss %.1f dB, worst of a note's first six %.1f" % (name, len(keys), *miss(M))
    if "--fit" not in sys.argv: return out, None, [(k, r[:7], m[:7]) for k, r, m in zip(keys, R, M)]
    eq = lambda G: sum(lone.peak(f, h, g, Q) for h, g in zip(HZ, G)); N = M - eq(now); W = 10 ** (np.maximum(R, M) / 50); best = None
    for lam in (.3,):
        G = np.zeros(len(HZ)); e = lambda G: ((norm(N + eq(G)) - R) * W)[ok]
        for it in range(15):
            r0 = e(G); J = np.stack([(e(G + .5 * d) - r0) / .5 for d in np.eye(len(G))], 1); D = np.diff(np.eye(len(G)), axis=0); L = lam * (len(r0) * .02 * np.eye(len(G)) * .3 + len(r0) * .02 * D.T @ D); G = np.clip(G - np.linalg.solve(J.T @ J + L, J.T @ r0 + L @ G), -14, 10)
    G = np.round(G, 1); return out + "\n     refitted: typical miss %.1f dB, worst %.1f\n     TONE " % miss(M2 := model(who, keys, G.tolist())) + ", ".join("%.1f" % g for g in G), G, [(k, r[:7], m[:7]) for k, r, m in zip(keys, R, M2)]
if __name__ == "__main__":
    src = open(HERE + "/../dsp/ensemble.ts").read(); T = np.array([float(v) for v in re.search(r"const TONE: StaticArray<f64> = \[(.*?)\]", src, re.S)[1].replace("\n", " ").split(",")]).reshape(4, -1)
    with ProcessPoolExecutor(8) as ex: rows = [list(ex.map(load, [(p, True) for p in sorted(glob.glob(A + l))] + [(p, False) for p in sorted(glob.glob(A + s))], chunksize=6)) for _, _, l, s in SETS]
    with ThreadPoolExecutor(4) as ex: res = list(ex.map(one, [(n, w, r, T[w - 2 if w == 2 else w - 3]) for (n, w, _, _), r in zip(SETS, rows)]))
    for o, G, ex_ in res:
        print(o)
        for (k, v, l), r, m in ex_[:6]: print("       ", se.NOTES[k % 12] + str(k // 12 - 1), "long " if l else "short", v, "real", " ".join("%4.0f" % z for z in r), "| ours", " ".join("%4.0f" % z for z in m))
