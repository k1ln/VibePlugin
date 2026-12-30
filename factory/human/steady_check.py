"""How much does the loudness of a long held note wander? Soloists playing alone against the plugin playing the same notes (dry and in its hall).
    python3 steady_check.py <folder from vibrato_measure.py> <historic, from align.py> <players> <bach clone> ["LAB" ...]
"""
import sys, os, glob, json, re, csv, numpy as np; from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor; import subprocess, tempfile
import vibrato_measure as M
HERE = os.path.dirname(os.path.abspath(__file__)); SR = M.SR
def wander(x, a, b):
    """dB (sd) slower than 3 a second after taking the player's line away; and faster than that"""
    y = x[int((a + .3) * SR):int((b - .2) * SR)]; n = len(y) // 441
    if n < 45: return None
    e = 10 * np.log10(np.convolve(y ** 2, np.hanning(2646) / 1323, "same")[::441][:n] + 1e-12); t = np.linspace(-1, 1, n); e = (e - np.polyval(np.polyfit(t, e, 2), t))[3:-3]; k = np.ones(16) / 16; s = np.convolve(np.pad(e, 8, mode="edge"), k, "same")[8:-8]; return s.std(), (e - s).std()
def ours(a):
    notes, lab, hall = a; d = tempfile.mkdtemp(); json.dump(notes, open(d + "/n", "w")); open(d + "/a.mjs", "w").write("""import{readFileSync,writeFileSync}from"node:fs";const ex=new WebAssembly.Instance(new WebAssembly.Module(readFileSync("%s")),{env:{abort(){},seed:()=>1}}).exports;ex.init(%d,64,2);
for(const q of "%s".split(";").filter(Boolean)){const[f,...v]=q.split(":");ex[f](...v.map(Number));}const p=new Float32Array(ex.memory.buffer,ex.getParamsPtr(),64);p[12]=%g;const N=JSON.parse(readFileSync(process.argv[2])),o=[],W=[];let n=0;const run=s=>{for(let i=0;i<s*%d/64;i++){ex.process(64);o.push(new Float32Array(ex.memory.buffer,ex.getOutputPtr(),64).slice());n+=64}};
for(const[k,L]of N){run(.5);const a=n/%d;ex.noteOn(1,440*2**((k-69)/12),.6);run(L);W.push([a,n/%d]);ex.noteOff(1);}
const x=new Float32Array(n);o.forEach((b,i)=>x.set(b,i*64));writeFileSync(process.argv[2]+"o",Buffer.from(x.buffer));writeFileSync(process.argv[2]+"w",JSON.stringify(W));""" % (HERE + "/../rosinwood/rosinwood.wasm", SR, lab, hall, SR, SR, SR)); subprocess.run(["node", d + "/a.mjs", d + "/n"], check=True)
    x = np.fromfile(d + "/no", np.float32).astype(float); return [r for a, b in json.load(open(d + "/nw")) for r in [wander(x, a, b)] if r]
def real(a): src, t, L = a; x = M.load(src, max(0, t - .1), L + .3); return wander(x, min(t, .1), min(t, .1) + L)
if __name__ == "__main__":
    vib, old, H_, clone = sys.argv[1:5]; tag = lambda p: re.sub(r"\W+", "", os.path.basename(p))[:30]; mp3 = {(os.path.basename(os.path.dirname(p)).rstrip("1"), tag(p)): p for p in glob.glob(H_ + "/*/*.mp3")}; info = {r["filename"]: r for r in csv.DictReader(open(clone + "/bach-violin/info.csv"))}; sec = lambda s: sum(float(v) * 60 ** i for i, v in enumerate(reversed(s.split(":")))); J = []
    for f in sorted(glob.glob(vib + "/*.npz")):
        z = np.load(f); n = os.path.basename(f)[:-4]; m = json.loads(str(z["meta"]))
        if m["cello"]: continue
        if n in info: r = info[n]; src = f"{clone}/bach-violin/audio/{r['collection']}/{r['source_filename']}"; q = np.array([float(y["start"]) for y in csv.DictReader(open(f"{clone}/bach-violin/alignments/{r['collection']}/{n}.csv"))]) + sec(r["start"])
        else: j = json.load(open(f"{old}/{n}.json")); src = mp3[j["who"], os.path.basename(j["npz"])[:-4].split("_", 3)[3]]; q = np.array([float(x["start"]) for x in csv.DictReader(open(f"{old}/{n}.csv"))])
        lo = max(0, q[0] - .5)
        for i in np.where(z["alone"] & np.isfinite(z["swing"][:, 0]) & (z["real"] > 1.0))[0]: J.append((src, float(z["start"][i] + lo), float(min(z["real"][i], 6)), int(z["notes"][i, 2]), m["who"]))
    with ThreadPoolExecutor(10) as ex: R = [(r, j) for r, j in zip(ex.map(real, [j[:3] for j in J]), J) if r]
    notes = [(j[3], j[2]) for _, j in R]; show = lambda n, v: print("%-34s %4d notes: slow wander %.2f dB (a tenth over %.1f), quick %.2f dB" % (n, len(v), np.median([a for a, _ in v]), np.percentile([a for a, _ in v], 90), np.median([b for _, b in v])))
    show("soloists", [r for r, _ in R]); L = lambda lo: [r for r, j in R if j[2] > lo]; show("soloists, over 2 s", L(2)); V = [(l, h) for l in ([""] + sys.argv[5:]) for h in (.72,)]
    with ThreadPoolExecutor(6) as ex:
        for (l, h), v in zip(V, ex.map(ours, [(notes, l, h) for l, h in V])): show("plugin " + (l or "as it is"), v); show("   over 2 s", [r for r, n in zip(v, notes) if n[1] > 2])
