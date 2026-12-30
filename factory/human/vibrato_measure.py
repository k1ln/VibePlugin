"""The left hand of soloists playing alone: how far every note of a recording swings, moment by moment.
    python3 vibrato_measure.py <historic, from align.py> <folder of players> <bach clone> <out>      one .npz a movement
    python3 vibrato_measure.py check                                                             the plugin with and without vibrato: is it measured right?
The notes come from the score, matched to the recording. The pitch is followed in the overtones of the written note, so old records and rooms do not matter much.
swing[n, j]: cents to either side a quarter second around 0.13 + 0.05 j s after the note began, 0 plain, nan not known.
"""
import sys, os, re, csv, glob, json, subprocess, numpy as np
from concurrent.futures import ProcessPoolExecutor
SR = 22050; H = 110; FR = SR / H; J = 60; RATES = np.arange(2.8, 9.8, .3); FREE = {"emil-telmanyi", "john-garner", "ko-donghwi", "minji-kim", "kinga-augustyn"}
def bases(n):
    """for windows of n frames: what a bent line explains, and what each steady swing explains on top"""
    t = np.arange(n) / FR; u = np.linspace(-1, 1, n); Q, _ = np.linalg.qr(np.stack([np.ones(n), u, u * u], 1)); out = []
    for f in RATES:
        if n / FR * f < .95: out.append(None); continue
        X = np.stack([np.sin(2 * np.pi * f * t), np.cos(2 * np.pi * f * t)], 1); Y = X - Q @ (Q.T @ X); q, r = np.linalg.qr(Y); out.append((q, np.linalg.inv(r)))
    return Q, out
WIN = {n: bases(n) for n in range(32, 53, 4)}
def swings(c, n):
    """c: windows x n, cents -> size, share explained, rate"""
    Q, B = WIN[n]; r = c - (c @ Q) @ Q.T; tot = (r ** 2).sum(1) + n * .3; best = np.zeros((len(c), 3))
    for f, b in zip(RATES, B):
        if b is None: continue
        p = r @ b[0]; e = (p ** 2).sum(1) / tot; a = np.hypot(*(p @ b[1].T).T); m = e > best[:, 1]; best[m] = np.stack([a, e, np.full(len(c), f)], 1)[m]
    return best
def pitch(x, f0):
    """cents against f0 every 5 ms from the strongest overtones, and how far they disagree"""
    t = np.arange(len(x)) / SR; w = np.hanning(1014); w /= w.sum(); C, A = [], []; m = (len(x) - 1014) // H
    if m < 8: return None
    ks = [k for k in range(1, 13) if 350 < k * f0 < 5200][:7]; n = 1 << int(np.ceil(np.log2(len(x) + 1014))); W = np.fft.fft(w, n)
    for k in ks:
        z = np.fft.ifft(np.fft.fft(x * np.exp(-2j * np.pi * k * f0 * t), n) * W)[1013:len(x)]; d = np.angle(z[8:] * np.conj(z[:-8])) * SR / 8 / 2 / np.pi; i = np.arange(m) * H
        C.append(1200 * np.log2(np.maximum(1 + d[i] / (k * f0), .5))); A.append(abs(z[i]) ** 2 * k)
    C, A = np.clip(np.array(C), -150, 150), np.array(A); W = A / (A.sum(0) + 1e-20); c = (W * C).sum(0); return c, np.sqrt((W * (C - c) ** 2).sum(0)), A.sum(0)
def movement(x, N, off=0):
    """N: onset, offset, key (s). x: the recording"""
    N = N[np.lexsort((-N[:, 2], N[:, 0]))]; out = np.full((len(N), J), np.nan, np.float32); rate = np.full(len(N), np.nan, np.float32); start = N[:, 0].copy(); real = N[:, 1] - N[:, 0]; lev = np.zeros(len(N)); PAD = .06; tune = 0.; alone = np.zeros(len(N), bool); T = []
    for turn in (0, 1):
        for i, (a, b, k) in enumerate(N):
            d = b - a; o = (N[:, 0] < b - .04) & (N[:, 1] > a + .06); alone[i] = o.sum() == 1
            if not alone[i] or d < .12 or (turn == 0 and (d < .25 or i % 3)): continue
            s = max(0, int((a - PAD) * SR) - 507); y = x[s:int((min(b, a + 3.4) + PAD) * SR) + 507]; r = pitch(y, 440 * 2 ** ((k + off + tune / 100 - 69) / 12))
            if r is None: continue
            c, dis, p = r; good = (abs(c) < 75) & (dis < 28) & (p > p.max() * 10 ** -2.6)
            if turn == 0:
                if good.sum() > 25: T.append(np.median(c[good]))
                continue
            j = np.where(good)[0]
            if len(j) < 24: continue
            cut = np.split(j, np.where(np.diff(j) > 3)[0] + 1); j = max(cut, key=len); u, v = j[0], j[-1] + 1
            if v - u < 32: continue
            start[i] = (s + 507 + u * H) / SR; real[i] = (v - u) / FR; lev[i] = 10 * np.log10(p[u:v].max() + 1e-12); c = c[u + 4:v - 3]; n = len(c)
            if n < 32: continue
            if n < 52: w = n // 4 * 4; r = swings(c[None, (n - w) // 2:(n - w) // 2 + w], w); at = [0]
            else: at = np.arange(0, n - 51, 10); r = swings(c[at[:, None] + np.arange(52)], 52); at = range(len(at))
            yes = (r[:, 1] > .6) & (r[:, 0] > 5) & (r[:, 2] > 4.4) & (r[:, 2] < 8.4) & (r[:, 0] < 70); m = min(J, len(r)); out[i, :m] = np.where(yes, r[:, 0], 0)[:m]
            if yes.any(): rate[i] = np.median(r[yes, 2])
        if turn == 0: tune = float(np.median(T)) if len(T) > 5 else 0.
    return dict(notes=N.astype(np.float32), start=start, real=real, swing=out, rate=rate, level=lev, alone=alone, tune=tune)
def load(p, a=0, d=None):
    r = subprocess.run(["ffmpeg", "-v", "error", *(["-ss", str(a)] if a else []), *(["-t", str(d)] if d else []), "-i", p, "-f", "f32le", "-ac", "1", "-ar", str(SR), "-"], capture_output=True, check=True).stdout; return np.frombuffer(r, np.float32).astype(float)
def job(a):
    out, src, t0, t1, N, off, meta = a
    if os.path.exists(out): return out
    lo = max(0, t0 - .5); x = load(src, lo, t1 - lo + 1); N = N.copy(); N[:, :2] -= lo; r = movement(x, N, off); np.savez_compressed(out, meta=json.dumps(meta), **r); return out
if __name__ == "__main__" and sys.argv[1] == "check":
    here = os.path.dirname(os.path.abspath(__file__)) + "/../rosinwood"; js = """import{readFileSync,writeFileSync}from"node:fs";const ex=new WebAssembly.Instance(new WebAssembly.Module(readFileSync("%s/rosinwood.wasm")),{env:{abort(){},seed:()=>1}}).exports;ex.init(22050,64,2);
const V=+process.argv[2],p=new Float32Array(ex.memory.buffer,ex.getParamsPtr(),64);p[12]=.72;p[0]=V?0:1;const out=new Float32Array(22050*400),N=[];let n=0;const run=s=>{for(let e=n+s*22050;n<e;n+=64){ex.process(64);out.set(new Float32Array(ex.memory.buffer,ex.getOutputPtr(),64),n)}};
const S=[56,58,60,63,65,67,70,72,74,77,79,82,84];let r=7;for(let i=0;i<260;i++){r=(r*16807)%%2147483647;const k=S[r%%13],d=[.2,.3,.45,.8,1.5][(r>>8)%%5],a=n/22050;ex.noteOn(1,440*2**((k-69)/12),.6);run(d);ex.noteOff(1);N.push([a,n/22050,k]);}
writeFileSync(process.argv[3],Buffer.from(out.buffer,0,n*4));writeFileSync(process.argv[3]+".json",JSON.stringify(N));""" % here
    import tempfile; d = tempfile.mkdtemp(); open(d + "/a.mjs", "w").write(js)
    for v in (1, 0):
        subprocess.run(["node", d + "/a.mjs", str(v), d + "/x"], check=True); r = movement(np.fromfile(d + "/x", np.float32).astype(float), np.array(json.load(open(d + "/x.json")))); D = r["notes"][:, 1] - r["notes"][:, 0]; print("plugin", "with vibrato" if v else "without")
        for a, b in ((.15, .25), (.25, .4), (.4, .6), (.6, 1), (1, 2)):
            m = (D > a) & (D < b) & np.isfinite(r["swing"][:, 0]); s = r["swing"][m]; print("  notes %.2f-%.2f s: %3d measured of %3d, swinging %3.0f %%, size %.1f cents, rate %.1f" % (a, b, m.sum(), ((D > a) & (D < b)).sum(), 100 * np.mean(np.nanmax(s, 1) > 0) if m.any() else 0, np.median(np.nanmax(s, 1)) if m.any() else 0, np.nanmedian(r["rate"][m]) if m.any() else 0))
elif __name__ == "__main__":
    old, H_, clone, out = sys.argv[1:5]; os.makedirs(out, exist_ok=True); jobs = []; tag = lambda p: re.sub(r"\W+", "", os.path.basename(p))[:30]; mp3 = {(os.path.basename(os.path.dirname(p)).rstrip("1"), tag(p)): p for p in glob.glob(H_ + "/*/*.mp3")}
    for j in sorted(glob.glob(old + "/*.json")):
        r = json.load(open(j))
        if r["cost"] > (.52 if r["work"] < 100 else .46 if r["work"] < 1007 else .54) or r["stuck"] > (.1 if r["work"] < 1007 and r["cost"] < .4 else .03): continue
        src = mp3.get((r["who"], os.path.basename(r["npz"])[:-4].split("_", 3)[3])); q = np.array([[float(x["start"]), float(x["end"]), float(x["key"])] for x in csv.DictReader(open(j[:-5] + ".csv"))])
        if src is None: print("no audio for", j); continue
        jobs.append((f"{out}/{os.path.basename(j)[:-5]}.npz", src, q[0, 0], q[:, 1].max(), q, r.get("off", 0), dict(who=r["who"], work=r["work"], mov=r["mov"], cello=1007 <= r["work"] < 1013, may=True)))
    D = clone + "/bach-violin"; sec = lambda s: sum(float(v) * 60 ** i for i, v in enumerate(reversed(s.split(":"))))
    for r in csv.DictReader(open(D + "/info.csv")):
        p = f"{D}/audio/{r['collection']}/{r['source_filename']}"
        if not os.path.exists(p): continue
        c = f"{r['collection']}/{r['filename']}.csv"; q = np.array([[float(y["start"]), float(y["end"]), float(x["pitch"])] for x, y in zip(csv.DictReader(open(f"{D}/notes/{c}")), csv.DictReader(open(f"{D}/alignments/{c}")))]); q[:, :2] += sec(r["start"])
        jobs.append((f"{out}/{r['filename']}.npz", p, q[0, 0], q[:, 1].max(), q, 0, dict(who=r["violinist"], work=int(r["work"][3:]), mov=int(r["mov"]), cello=False, may=r["violinist"] in FREE)))
    lim = int(sys.argv[5]) if len(sys.argv) > 5 else 10 ** 9
    with ProcessPoolExecutor(8) as ex:
        for i, f in enumerate(ex.map(job, jobs[::max(1, len(jobs) // lim)])): print(f, flush=True)
