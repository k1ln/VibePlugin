"""How the loudness of a section changes with pitch: recorded short and long notes against the model's. Prints the curve for CLIMB in dsp/violin.ts.

    python3 fit/climb.py [wasm]
"""
import env, sys, re, glob, json, subprocess, numpy as np; from concurrent.futures import ThreadPoolExecutor
import data, section as se
SR = 44100; A = se.A; LOW = [55, 48, 36, 28]; WASM = sys.argv[1] if len(sys.argv) > 1 else se.HERE + "/../strings.wasm"
SETS = [("violins", 2, ("Violin Section/Spic/*", "Violin Section/susVib/*")), ("violas", 4, ("Viola Section/spic/*", "Viola Section/susvib/*")), ("cellos", 5, ("Cello Section/spic/*", "Cello Section/susvib/*")), ("basses", 6, ("Solo Contrabass/Spic/*", "Solo Contrabass/SusVib/*"))]
def level(x, long):
    """loudness as the ear weighs it (A-weighting), dB"""
    x = x[int(.4 * SR):int(1.6 * SR)] if long else data.trim(x)[:int(.25 * SR)]; P = (abs(np.fft.rfft(x, axis=0)) ** 2).mean(1); f = np.fft.rfftfreq(len(x), 1 / SR) + 1e-9
    a = 12194 ** 2 * f ** 4 / ((f ** 2 + 20.6 ** 2) * np.sqrt((f ** 2 + 107.7 ** 2) * (f ** 2 + 737.9 ** 2)) * (f ** 2 + 12194 ** 2)); return 10 * np.log10((P * a * a).sum() / len(x) + 1e-15)
def one(s):
    name, who, pats = s; low = LOW[[z[0] for z in SETS].index(name)]; D = []
    for long, pat in enumerate(pats):
        T = {}
        for p in glob.glob(A + pat):
            q = re.search(r"_([A-G]#?\d)_v(\d)", p)
            if q and q[2] != "1": T.setdefault(24 + 12 * int(q[1][-1]) + se.NOTES.index(q[1][:-1]), []).append(level(data.load(p, stereo=True), long))
        K = sorted(T); jobs = [dict(who=who, midi=k, vel=.8, style=0 if long else 4) for k in K]
        b = subprocess.run(["node", se.HERE + "/section.mjs", WASM], input=json.dumps(jobs).encode(), capture_output=True, check=True).stdout; X = np.frombuffer(b, np.float32).astype(float).reshape(len(jobs), 2, -1)
        r, m = np.array([np.median(T[k]) for k in K]), np.array([level(x.T, long) for x in X]); D += list(zip(K, r - np.median(r), m - np.median(m)))
    D = np.array(D); x = (D[:, 0] - low) / 6; at = np.arange(8); g = D[:, 1] - D[:, 2]; c = np.polyfit(x, g, 2); y = np.polyval(c, np.clip(at, x.min(), x.max())); y -= np.polyval(c, x).mean()
    third = np.percentile(D[:, 0], (33, 67)); t = lambda z: "low %5.1f  middle %5.1f  high %5.1f" % tuple(np.mean(D[i, z]) for i in (D[:, 0] <= third[0], (D[:, 0] > third[0]) & (D[:, 0] < third[1]), D[:, 0] >= third[1]))
    return "%-8s real %s | ours %s | add %s" % (name, t(1), t(2), ", ".join("%.1f" % v for v in y))
if __name__ == "__main__":
    with ThreadPoolExecutor(4) as ex: print("\n".join(ex.map(one, SETS)))
