"""python3 export.py [steps] [copies]   learn on every soloist who may teach, write docs/gallery/soloist.bin (8 bits a number) and cache/check.json, by which soloist.js is tested"""
import sys, json, struct, time, numpy as np, torch
from concurrent.futures import ProcessPoolExecutor
import net as M, train as T, common as C
OUT = "../../docs/gallery/soloist.bin"
def job(a):
    kind, steps, seed = a; P = [p for p in T.load() if p["may"]]
    if kind == "play": n, _ = T.fit(P, steps, seed); return kind, n.state_dict(), n.names
    D, w = C.data(P + C.more()); return kind, C.fit(D, w, steps, seed).state_dict(), None
if __name__ == "__main__":
    steps, copies = int(sys.argv[1]), int(sys.argv[2]); t = time.time()
    with ProcessPoolExecutor(copies + 1) as ex: R = list(ex.map(job, [("play", steps, 0)] + [("common", int(steps * .8), s) for s in range(copies)]))
    P = [p for p in T.load() if p["may"]]; names = R[0][2]; st = {w: np.mean([M.style(p) for p in P if p["who"] == w], 0).tolist() for w in names}; strings = [p for p in P if "Piano" not in p["kind"]]
    head = dict(nf=M.NF, copies=copies, sy=M.SY.tolist(), usual=np.mean([M.style(p) for p in strings], 0).tolist(), players=[dict(name=w, style=[round(x, 4) for x in st[w]]) for w in names], tensors=[]); blob = b""; back = []
    for i, (kind, sd, _) in enumerate(R):
        q = {}
        for k, v in sd.items():
            v = v.numpy().astype(np.float32); m = v.reshape(v.shape[0], -1); s = np.abs(m).max(1) / 127 + 1e-12; b = np.round(m / s[:, None]).astype(np.int8); head["tensors"].append(dict(name=f"{i}.{k}", shape=list(v.shape), at=len(blob))); blob += s.astype(np.float32).tobytes() + b.tobytes(); blob += b"\0" * (-len(blob) % 4); q[k] = torch.tensor((b * s[:, None]).reshape(v.shape), dtype=torch.float32)
        back.append(q)
    h = json.dumps(head).encode(); h += b" " * (-(len(h) + 4) % 4); open(OUT, "wb").write(struct.pack("<I", len(h)) + h + blob)
    # what soloist.js has to give, with the rounded numbers
    n = M.Net(players=len(names) + 1); n.load_state_dict(back[0]); n.eval(); V = [p for p in P if p["kind"] in ("Solo Violin", "Solo Cello")][::29]; check = []
    for p in V:
        x = M.features(p); com = []
        with torch.no_grad():
            for q in back[1:]: c = C.Common(); c.load_state_dict(q); c.eval(); com.append(c(torch.tensor(x)[None])[0].numpy())
            y = torch.tensor(np.stack([p["y"], p["loud"]], 1) / M.SY, dtype=torch.float32)[None]; o = n(torch.tensor(x)[None], torch.tensor(M.style(p))[None], torch.tensor([1]), y, torch.ones(1, len(y[0])))[0]
        check.append(dict(title=p["title"], who=p["who"], G=p["G"].tolist(), step=p["step"], usual=p["usual"], phase=p["phase"].tolist(), bar=p["bar"].tolist(), notes=p["notes"].tolist(), style=M.style(p).tolist(), y=y[0].tolist(), features=np.round(x, 5).tolist(), common=np.mean(com, 0).tolist(), play=o.tolist()))
    json.dump(check, open("cache/check.json", "w")); print(f"learnt from {len(P)} performances in {time.time()-t:.0f} s; {len(blob)/1e6:.2f} MB; players", names)
