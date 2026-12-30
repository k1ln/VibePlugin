"""The body of the solo violin of Rosewood Strings, fitted to real violins: every note G3 to E6, twelve overtones, by pitch.

    python3 fit/lone.py <folder with solo recordings' notes R_*.npy (fit/overtones.py save)> [strings.wasm]
Prints LONE for dsp/ensemble.ts: dB in third-octave steps that bring the model's overtones to the middle of the real ones, and the miss before and after.
"""
import sys, glob, re, os, json, subprocess; from collections import defaultdict
import env, numpy as np, data
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
SR = 44100; HERE = os.path.dirname(os.path.abspath(__file__)); HZ = 349 * 2 ** (np.arange(14) / 3); Q = 4.3; NH = 12
def overtones(x, k):
    W = 8192; w = np.hanning(W); F = np.fft.rfftfreq(W, 1 / SR); x = x if x.ndim == 1 else x.mean(1)
    if len(x) < W: return None
    P = np.mean([np.abs(np.fft.rfft(x[i:i + W] * w)) ** 2 for i in range(0, len(x) - W + 1, 2048)], 0); f0 = 440 * 2 ** ((k - 69) / 12)
    c = f0 * 2 ** (np.arange(-60, 61, 5) / 1200); f0 = c[int(np.argmax([sum(np.log(P[int(j * q * W / SR + .5)] + 1e-12) for j in range(1, 6)) for q in c]))]
    h = np.array([P[abs(F - f0 * n) < 12 + .012 * f0 * n].sum() for n in range(1, NH + 1)]); return 10 * np.log10(h / h.sum() + 1e-7)
def one(a):
    p, k = a; x = data.trim(data.load(p)); x = x[int(.2 * SR):int(1.4 * SR)]; return k, overtones(x, k)
def sampled(ps):
    d = defaultdict(list)
    with ProcessPoolExecutor(7) as ex:
        for k, h in ex.map(one, ps, chunksize=4):
            if h is not None: d[k].append(h)
    return {k: np.median(v, 0) for k, v in d.items()}
def model(wasm, solo=None):
    with ThreadPoolExecutor(3) as ex: t = list(ex.map(lambda v: _model(wasm, (v,), solo), (.45, .6, .75)))
    return {k: np.mean([q[k] for q in t], 0) for k in t[0]}
def _model(wasm, vels, solo):
    js = """import {readFileSync} from "node:fs";const [w,l]=process.argv.slice(1),m=new WebAssembly.Module(readFileSync(w)),SR=44100,o=[];
for(const v of %s)for(let k=55;k<=88;k++)for(let r=0;r<3;r++){const ex=new WebAssembly.Instance(m,{env:{abort(){}}}).exports;ex.init(SR,128,2);for(const [i,h,g,q] of JSON.parse(l))ex.labLone(i,h,g,q);if(l!=="[]")ex.labBuild();const P=ex.getParamsPtr()>>>2,O=ex.getOutputPtr()>>>2,f=new Float32Array(ex.memory.buffer);f[P+16]=0;f[P+5]=%s;for(let i=0;i<r*9;i++)ex.process(128);
const x=new Float32Array(44032);const id=k|1<<7|1<<11;if(r){ex.noteOn(k-2|1<<7|1<<11,440*2**((k-71)/12),v);for(let i=0;i<60*r;i++)ex.process(128);ex.noteOff(k-2|1<<7|1<<11);for(let i=0;i<300;i++)ex.process(128);}ex.noteOn(id,440*2**((k-69)/12),v);for(let i=0;i<60;i++)ex.process(128);for(let i=0;i<344;i++){ex.process(128);const b=new Float32Array(ex.memory.buffer,O*4,256);for(let j=0;j<128;j++)x[i*128+j]=.5*(b[j]+b[128+j]);}o.push(Buffer.from(x.buffer));}
process.stdout.write(Buffer.concat(o));""" % (json.dumps(list(vels)), os.environ.get("VIB", "0.5"))
    b = np.frombuffer(subprocess.run(["node", "--input-type=module", "-e", js, wasm, json.dumps(solo or [])], capture_output=True, check=True).stdout, np.float32).astype(float).reshape(len(vels), 34, 3, -1)
    return {55 + i: np.mean([overtones(b[v, i, r], 55 + i) for v in range(len(vels)) for r in range(3)], 0) for i in range(34)}
def peak(f, f0, g, q):   # what a Biquad.peak does, dB
    A = 10 ** (g / 40); w0, w = 2 * np.pi * f0 / SR, 2 * np.pi * f / SR; al = np.sin(w0) / 2 / q; z = np.exp(-1j * w)
    return 20 * np.log10(abs(((1 + al * A) - 2 * np.cos(w0) * z + (1 - al * A) * z * z) / ((1 + al / A) - 2 * np.cos(w0) * z + (1 - al / A) * z * z)))
def table(M, R):
    keys = sorted(M); f = np.array([[440 * 2 ** ((k - 69) / 12) * n for n in range(1, NH + 1)] for k in keys]); m = np.array([M[k] for k in keys]); r = np.full(m.shape, np.nan)
    for i, k in enumerate(keys):
        v = [np.median([p[q] for q in (k - 1, k, k + 1) if q in p], 0) for p in R if any(q in p for q in (k - 1, k, k + 1))]
        if len(v) > 1: r[i] = np.median(v, 0)
    return keys, f, m, r
if __name__ == "__main__":
    root = str(data.ROOT) + "/audio/"; A = [(p, data.midi_of(q[1])) for p in glob.glob(root + "Strings_2/violin/*_arco-normal.mp3") if (q := re.match(r"violin_([A-G]s?\d)_(1|15)_(piano|mezzo-piano|mezzo-forte|forte)_", os.path.basename(p)))]
    B = []
    for p in glob.glob(root + "Strings/Solo Violin/Arco Vib/*"):
        q = re.search(r"(?<![A-Za-z])([A-G][#sb]?\d)(?!\d)", os.path.basename(p))
        if q: B.append((p, data.midi_of(q[1].replace("#", "s"))))
    R = [sampled(A), sampled(B)]; print(len(A), len(B), "sampled notes;", [len(r) for r in R], "pitches")
    for f in glob.glob(sys.argv[1] + "/R_*.npy"):
        d = defaultdict(lambda: defaultdict(list))
        for q, n, _, h in np.load(f): d[round(q)][int(n)].append(h)
        R.append({k: np.array([np.median(v[n]) for n in range(1, NH + 1)]) for k, v in d.items() if len(v) == NH})
    # the solo recordings are three players: one voice each
    wasm = sys.argv[2] if len(sys.argv) > 2 else HERE + "/../strings.wasm"; zero = [[i, h, 0, Q] for i, h in enumerate(HZ)]
    keys, f, m, r = table(model(wasm, solo=zero), R); ok = ~np.isnan(r) & (np.maximum(m, r) > -30) & (f < 9000)
    # least squares: EQ + one level per note
    G = np.zeros(len(HZ)); W = 10 ** (np.maximum(m, r) / 40)
    def shape(G): return sum(peak(f, h, g, Q) for h, g in zip(HZ, G)) + m
    norm = lambda z: z - 10 * np.log10((10 ** (z / 10)).sum(1, keepdims=True))
    miss = lambda G: ((norm(shape(G)) - r)[ok] * W[ok])
    for it in range(12):
        e = miss(G); J = np.stack([(miss(G + .5 * np.eye(len(G))[i]) - e) / .5 for i in range(len(G))], 1); lam = .02 * len(e) * .05
        G = np.clip(G - np.linalg.solve(J.T @ J + lam * np.eye(len(G)), J.T @ e + lam * G), -14, 12)
    show = lambda z, t: print(t, "typical miss %.1f dB, first two overtones %.1f, worst single %.0f" % (np.median(abs(z - r)[ok]), np.median(abs(z - r)[:, :2][ok[:, :2]]), np.nanmax(np.where(ok, z - r, np.nan))), "; holes (one of the first four overtones 9 dB or more too weak): %d of %d" % ((np.where(ok, r - z, 0)[:, :4] > 9).sum(), ok[:, :4].sum()))
    show(m, "no correction:"); was = table(model(wasm), R)[2]; show(was, "as it is:"); show(norm(shape(G)), "fitted (computed):"); G = np.round(G, 1)
    k2, _, m2, _ = table(model(wasm, solo=[[i, h, g, Q] for i, (h, g) in enumerate(zip(HZ, G))]), R); show(m2, "fitted (played):")
    print("LONE_HZ", [round(h) for h in HZ]); print("LONE", list(map(float, G)))
    for k in (69, 74, 76, 78, 79, 81, 83, 84): i = keys.index(k); print(k, "real", " ".join("%4.0f" % v for v in r[i, :8]), "| was", " ".join("%4.0f" % v for v in was[i, :8]), "| now", " ".join("%4.0f" % v for v in m2[i, :8]))
