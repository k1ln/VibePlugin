"""Does the plugin's left hand do what the network and the soloists do?   python3 vibrato_check.py <folder from vibrato_measure.py> [violin movements]
First the numbers: the same notes through torch and through the plugin. Then the sound: the plugin plays whole movements, note for note at a soloist's times and loudness,
and the same ruler (vibrato_measure.py) says which of its notes swing.
"""
import sys, os, json, glob, subprocess, tempfile, numpy as np, torch; from concurrent.futures import ProcessPoolExecutor
import vibrato_net as V, vibrato_measure as M
HERE = os.path.dirname(os.path.abspath(__file__)); WASM = os.environ.get("WASM", HERE + "/../rosinwood/rosinwood.wasm")
HEAD = 'import{readFileSync,writeFileSync}from"node:fs";const ex=new WebAssembly.Instance(new WebAssembly.Module(readFileSync("%s")),{env:{abort(){},seed:()=>1}}).exports;const N=JSON.parse(readFileSync(process.argv[2]));' % WASM
def node(js, data, d): open(d + "/a.mjs", "w").write(HEAD + js); json.dump(data, open(d + "/n", "w")); subprocess.run(["node", d + "/a.mjs", d + "/n", d + "/o"], check=True)
def sound(p):
    d = tempfile.mkdtemp(); on, off = p["on"] - p["on"][0] + .3, p["on"] - p["on"][0] + .3 + np.where(p["known"], p["real"], p["off"] - p["on"]); nx = np.array([min([t for t in on[i + 1:i + 8] if t > a + .03], default=1e9) for i, a in enumerate(on)]); off = np.minimum(off, nx - .004); dyn = np.clip(.55 + p["X"][:, 9] / 2.3, .15, .95)
    ev = sorted([(float(a), 1, i) for i, a in enumerate(on)] + [(float(max(b, a + .05)), 0, i) for i, (a, b) in enumerate(zip(on, off))]); ev = [(t, k, i, float(p["key"][i]), float(dyn[i])) for t, k, i in ev]
    node("""ex.init(22050,64,2);const p=new Float32Array(ex.memory.buffer,ex.getParamsPtr(),64);p[12]=0;const O=process.env.OFTEN;if(O)p[28]=+O;const T=N[N.length-1][0]+1,out=new Float32Array(Math.ceil(T*22050/64)*64);let k=0;
for(let n=0;n<out.length;n+=64){while(k<N.length&&N[k][0]*22050<=n){const e=N[k++];if(e[1])ex.noteOn(e[2]+1,440*2**((e[3]-69)/12),e[4]);else ex.noteOff(e[2]+1);}ex.process(64);out.set(new Float32Array(ex.memory.buffer,ex.getOutputPtr(),64),n);}
writeFileSync(process.argv[3],Buffer.from(out.buffer));""", ev, d)
    r = M.movement(np.fromfile(d + "/o", np.float32).astype(float), np.stack([on, off, p["key"]], 1)); s = V.steady(r["swing"]); order = np.lexsort((-p["key"], on)); top = np.full(len(on), np.nan); top[order] = np.where(np.isfinite(s[:, 0]), np.nanmax(s, 1), np.nan); return top, r["rate"]
if __name__ == "__main__":
    P = [p for p in V.read(sys.argv[1]) if not p["cello"] and p["may"]]; net = V.Net(max(1, len(json.load(open(HERE + "/cache/vibrato.json"))["who.weight"]))); net.load_state_dict({k: torch.tensor(v) for k, v in json.load(open(HERE + "/cache/vibrato.json")).items()}); net.eval()
    p = P[0]; n = 300; p["X"][1:n, 14] = 1; y = net(torch.tensor(p["X"][:n])[None], torch.tensor([0]), V.TT)[0].detach().numpy(); q = [[float(v) for v in (p["key"][i], p["on"][i], p["off"][i], p["X"][i, 9], 0, 0)] for i in range(n)]
    for i in range(1, n): q[i][4:] = [float(p["X"][i, 12]), float(p["X"][i, 13])]
    d = tempfile.mkdtemp(); node("const o=[];for(const e of N){ex.labHear(...e);o.push([0.13,0.33,0.88,2.03].map(t=>[0,1,2].map(i=>ex.labAsk(t,i))));}writeFileSync(process.argv[3],JSON.stringify(o));", q, d); z = np.array(json.load(open(d + "/o"))); w = y[:, [0, 4, 15, 38]]; ok = np.arange(n) >= 0; e = abs(z - w)[ok].max((1, 2)); print("numbers: %d notes, median difference %.4f, largest %.4f (of a range of %.1f)" % (ok.sum(), np.median(e), e.max(), np.ptp(w)))
    K = int(sys.argv[2]) if len(sys.argv) > 2 else 24; Q = P[::max(1, len(P) // K)][:K]
    with ProcessPoolExecutor(8) as ex: R = list(ex.map(sound, Q))
    print("sound: %d movements. Share of notes that swing and how wide, soloist / plugin" % len(Q)); real = np.concatenate([p["real"] for p in Q]); a = np.concatenate([np.where(p["known"], p["a"] * V.USUAL, np.nan) for p in Q]); b = np.concatenate([t for t, _ in R]); ok = np.isfinite(a) & np.isfinite(b); op = np.concatenate([p["X"][:, 7] for p in Q]) > 0
    for lo, hi in ((.15, .25), (.25, .4), (.4, .7), (.7, 1.2), (1.2, 9)): m = ok & (real >= lo) & (real < hi); print("   %.2f-%.2f s %6d notes  %3.0f %% %3.0f %%   %4.1f %4.1f cents" % (lo, hi, m.sum(), 100 * (a[m] > 0).mean(), 100 * (b[m] > 0).mean(), np.median(a[m & (a > 0)]), np.median(b[m & (b > 0)])))
    u = [(V.auc(np.nan_to_num(p["v"])[g] > 0, np.nan_to_num(t)[g] > 0), g.sum()) for p, (t, _) in zip(Q, R) for g in [p["known"] & np.isfinite(t) & (p["real"] > .2)] if g.sum() > 20]; u = [(x, w) for x, w in u if np.isfinite(x)]; print("   one performance against the other, the same notes chosen: %.3f (0.5 chance)" % np.average([x for x, _ in u], weights=[w for _, w in u]))
    m = ok & op & (real > .4); print("   pitch of an open string, over 0.4 s: %.0f %% %.0f %%" % (100 * (a[m] > 0).mean(), 100 * (b[m] > 0).mean())); print("   speed: %.1f %.1f a second" % (np.nanmedian(np.concatenate([p["r"] for p in Q])), np.nanmedian(np.concatenate([r for _, r in R]))))
