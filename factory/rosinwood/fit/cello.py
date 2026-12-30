"""The single cello against a real cello playing alone: every note C2 to C6 at every recorded loudness (audio/Strings_2/cello).

    python3 fit/cello.py [strings.wasm ...]      # tone in half-octave steps, buzz and hiss, by register

buzz: how strongly 1.5 to 6 kHz pulses once per period of the note (0 = even, 1 = all in one spike a period);
hiss: what lies between the overtones, dB against the overtones, 1 to 6 kHz.
"""
import sys, os, re, json, glob, subprocess, pickle
from concurrent.futures import ThreadPoolExecutor, ProcessPoolExecutor
import env, numpy as np, data, metric
from scipy.signal import butter, sosfiltfilt
HERE = os.path.dirname(os.path.abspath(__file__)); SR = 44100
HZ = [62., 88., 125., 177., 250., 354., 500., 707., 1000., 1414., 2000., 2828., 4000., 5657., 8000., 11314.]
VEL = {"pianissimo": .2, "piano": .35, "mezzo-piano": .45, "forte": .75, "fortissimo": .95}
REG = [(36, 43, "C string"), (43, 50, "G string"), (50, 57, "D string"), (57, 69, "A string"), (69, 85, "high")]
CACHE = os.environ.get("CELLO_CACHE", str(data.CACHE / "cello.pkl"))

def pitch(x, m):
    f, ap = data.f0_track(x, data.hz(m), hop=2048, win=4096); g = ap < .3
    return float(np.median(f[g])) if g.sum() > 2 else None

def facts(x, m):
    """x: a held note without its start. Mono is enough: tone, buzz, hiss."""
    f0 = pitch(x, m)
    if f0 is None: return None
    n = 16384; w = np.hanning(n); fr = [x[i:i + n] * w for i in range(0, max(1, len(x) - n + 1), n // 4)]
    p = np.mean([np.abs(np.fft.rfft(f, 32768)) ** 2 for f in fr if len(f) == n], 0); f = np.fft.rfftfreq(32768, 1 / SR)
    b = np.array([p[(f >= c * 2 ** -.25) & (f < c * 2 ** .25)].sum() for c in HZ]); tone = 10 * np.log10(b / b.sum() + 1e-9)
    env2 = sosfiltfilt(butter(4, [1500, 6000], "band", fs=SR, output="sos"), x) ** 2
    e = env2[int(.05 * SR):-int(.05 * SR)]; t = np.arange(len(e)) / SR; k = int(.06 * SR); buzz = []   # short windows: vibrato does not blur it
    for i in range(0, len(e) - k, k):
        s = e[i:i + k] * np.hanning(k); buzz.append(max(abs((s * np.exp(-2j * np.pi * g * t[i:i + k])).sum()) for g in f0 * np.array([.98, .99, 1, 1.01, 1.02])) / s.sum())
    near = np.abs(f / f0 - np.round(f / f0)) * f0; band = (f > 1000) & (f < 6000)
    hiss = 10 * np.log10(p[band & (near > .38 * f0)].mean() / p[band].mean() + 1e-9) if f0 > 60 else np.nan
    return dict(midi=m, cents=1200 * np.log2(f0 / data.hz(m)), tone=tone, buzz=float(np.median(buzz)), hiss=float(hiss), lufs=metric.lufs(x))

def one(p):
    q = re.match(r"cello_([A-G]s?\d)_(1|15)_([a-z-]+)_arco-normal", os.path.basename(p)); m = data.midi_of(q[1])
    x = data.trim(data.load(p)); x = x[int(.2 * SR):int(1.2 * SR)]
    r = facts(x, m) if len(x) > .5 * SR else None
    return r and dict(r, dyn=q[3], vel=VEL[q[3]])

def real():
    if os.path.exists(CACHE): return pickle.load(open(CACHE, "rb"))
    ps = sorted(p for p in glob.glob(str(data.ROOT) + "/audio/Strings_2/cello/*_arco-normal.mp3") if re.search(r"_(1|15)_", p) and re.search(r"_(%s)_" % "|".join(VEL), p))
    with ProcessPoolExecutor(8) as ex: r = [x for x in ex.map(one, ps, chunksize=8) if x]
    os.makedirs(os.path.dirname(CACHE), exist_ok=True); pickle.dump(r, open(CACHE, "wb")); return r

def render(jobs, wasm):
    b = subprocess.run(["node", HERE + "/cello.mjs", wasm], input=json.dumps(jobs).encode(), capture_output=True, check=True).stdout
    return np.frombuffer(b, np.float32).astype(float).reshape(len(jobs), 2, -1)
def job(a):
    jobs, wasm = a; return [facts(x.mean(0)[int(.25 * SR):int(1.25 * SR)], j["midi"]) for j, x in zip(jobs, render(jobs, wasm))]
def model(ref, wasm, **more):
    keys = sorted({(r["midi"], r["vel"]) for r in ref}); jobs = [dict(midi=m, vel=v, **more) for m, v in keys]; cut = [jobs[i::8] for i in range(8)]
    with ProcessPoolExecutor(8) as ex: got = list(ex.map(job, [(c, wasm) for c in cut]))
    return {(j["midi"], j["vel"]): r for c, g in zip(cut, got) for j, r in zip(c, g)}

def show(name, rows):
    """rows: (real, model or None)"""
    for a, b, s in REG:
        r = [x for x in rows if a <= x["midi"] < b]
        if r: print(f"{name:10s}{s:9s}{len(r):4d} " + " ".join(f"{v:5.0f}" for v in np.median([x['tone'] for x in r], 0)) + f"   {np.median([x['buzz'] for x in r]):.2f}  {np.nanmedian([x['hiss'] for x in r]):5.1f}")

if __name__ == "__main__":
    ref = real(); print(len(ref), "recorded notes,", len({r["midi"] for r in ref}), "pitches; tuned", round(np.median([r["cents"] for r in ref]), 1), "cents")
    print(" " * 23 + "".join(f"{h:6.0f}" for h in HZ) + "   buzz  hiss"); show("real", ref)
    for w in sys.argv[1:] or [HERE + "/../strings.wasm"]:
        fine = w.endswith("+fine"); got = model(ref, w.removesuffix("+fine"), **({"fine": 1} if fine else {}))
        show("plugin", [got[r["midi"], r["vel"]] for r in ref if got[r["midi"], r["vel"]]])
        d = [np.where(np.maximum(r["tone"], g["tone"]) > -45, g["tone"] - r["tone"], np.nan) for r in ref if (g := got[r["midi"], r["vel"]])]
        print("typical miss %.1f dB" % np.nanmedian(np.abs(d)), "; failed", sum(v is None for v in got.values()))
