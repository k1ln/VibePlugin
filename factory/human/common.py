"""python3 common.py exam [steps] [copies]: the part of a performance that players share, straight from the score (no memory of its own playing)"""
import os, sys, json, pickle, time, zlib, numpy as np, torch, torch.nn as nn
from concurrent.futures import ProcessPoolExecutor
import net as M, train as T
num = lambda k: [float(x) for x in os.environ.get(k, "0").split(",")]
SHARE = {s: num(k)[0] for s, k in (("etudes", "ETUDES"), ("asap", "PIANO"), ("atepp", "ATEPP"))}; LOUD = {s: (num(k) + [1.])[1] for s, k in (("etudes", "ETUDES"), ("asap", "PIANO"), ("atepp", "ATEPP"))}   # "0.4,0" = tempo only     # how much the further collections (extra.py) count, a beat
def more():
    F = ["cache/extra.pkl"] * (SHARE["etudes"] + SHARE["asap"] > 0) + ["cache/atepp.pkl"] * (SHARE["atepp"] > 0); return [p for f in F for p in pickle.load(open(f, "rb")) if SHARE[p["src"]] > 0]
class Common(nn.Module):
    def __init__(self, hid=96, drop=.35):
        super().__init__(); self.inp = nn.Linear(M.NF, hid); self.c1 = nn.Conv1d(hid, hid, 5, padding=2); self.enc = nn.GRU(hid, hid, 2, batch_first=True, bidirectional=True, dropout=drop); self.drop = nn.Dropout(drop); self.out = nn.Linear(3 * hid, 2)
    def forward(self, x): a = torch.tanh(self.inp(x)); a = self.drop(a + torch.tanh(self.c1(a.transpose(1, 2)).transpose(1, 2))); e = self.enc(a)[0]; return self.out(self.drop(torch.cat([e, a], -1)))
def data(P):
    c = {}
    for p in P: c[p["work"], len(p["y"])] = c.get((p["work"], len(p["y"])), 0) + 1
    D = []
    for p in P:
        ok = p["ok"]; y = np.stack([p["y"], p["loud"]], 1) / M.SY; y = y - np.where(ok[:, None], y, 0).sum(0) / ok.sum(); y = y / (y[ok].std(0) + .3); D.append((p.get("F") or [M.features(p, k) for k in (0, -4, -2, 3, 5)], y.clip(-3, 3).astype(np.float32), np.stack([ok, ok * p.get("lok", True) * (LOUD[p["src"]] if "src" in p else 1.)], 1).astype(np.float32)))
    w = np.array([len(d[1]) * (SHARE[p["src"]] if "src" in p else 3. if "Violin" in p["kind"] else 3. if "Cello" in p["kind"] else 1.) for d, p in zip(D, P)]); return D, w / w.sum()
def fit(D, w, steps, seed, hid=96, LEN=128, lr=2e-3):
    torch.manual_seed(seed); torch.set_num_threads(2); rng = np.random.default_rng(seed); n = Common(hid); opt = torch.optim.AdamW(n.parameters(), lr, weight_decay=.05); ema = {k: v.clone() for k, v in n.state_dict().items()}
    for i in range(steps):
        X, Y, O = [], [], []
        for j in rng.choice(len(D), 24, p=w):
            x, y, ok = D[j]; x = x[rng.integers(len(x))]; a = rng.integers(0, max(1, len(y) - LEN)); f = lambda v: np.pad(v[a:a + LEN], [(0, LEN - len(v[a:a + LEN]))] + [(0, 0)] * (v.ndim - 1)); X.append(f(x)); Y.append(f(y)); O.append(f(ok))
        X, Y, O = (torch.tensor(np.array(v)) for v in (X, Y, O)); n.train(); l = (nn.functional.smooth_l1_loss(n(X), Y, reduction="none", beta=1.) * O).sum() / O[..., 0].sum()
        for g in opt.param_groups: g["lr"] = lr * min(1, i / 100) * (.5 + .5 * np.cos(np.pi * i / steps)) + 1e-5
        opt.zero_grad(); l.backward(); nn.utils.clip_grad_norm_(n.parameters(), 1.); opt.step()
        with torch.no_grad():
            for k, v in n.state_dict().items(): ema[k].lerp_(v, .01)
    n.load_state_dict(ema); return n.eval()
def job(a):
    k, steps, seed, kw = a; P = T.load(); D, w = data([p for p in P + more() if T.fold(p) != k and p["may"]]); n = fit(D, w, steps, seed, **kw)
    with torch.no_grad(): return k, {p["name"]: n(torch.tensor(M.features(p))[None])[0].numpy() for p in P if T.fold(p) == k}
def table(pred, P, say=""):
    for nm, f in (("violin, never heard", lambda p: p["kind"] == "Solo Violin" and not p["may"]), ("violin, others", lambda p: p["kind"] == "Solo Violin" and p["may"]), ("cello", lambda p: "Cello" in p["kind"]), ("everything", lambda p: True)):
        r = [[np.nan_to_num(np.corrcoef(pred[p["name"]][p["ok"], j], p[k][p["ok"]])[0, 1]) for j, k in ((0, "y"), (1, "loud"))] + [p["ok"].sum()] for p in P if f(p) and p["name"] in pred and p["ok"].sum() > 30]; r = np.array(r); print(f"{say:26s} {nm:20s} {len(r):4d} | tempo {np.average(r[:,0], weights=r[:,2]):.3f} loudness {np.average(r[:,1], weights=r[:,2]):.3f}")
if __name__ == "__main__" and sys.argv[1] == "exam":
    steps, copies = int(sys.argv[2]), int(sys.argv[3]); P = T.load(); t = time.time(); B = [{} for _ in range(copies)]
    with ProcessPoolExecutor(5) as ex:
        for (k, s), (_, r) in zip([(k, s) for s in range(copies) for k in range(5)], ex.map(job, [(k, steps, s, {}) for s in range(copies) for k in range(5)])): B[s].update(r)
    table(B[0], P, "one copy"); E = {n: np.mean([b[n] for b in B], 0) for n in B[0]}; table(E, P, f"{copies} copies")
    if not os.path.exists("cache/exam.json") or "alone" in sys.argv: sys.exit()
    ar = {r["name"]: np.array(r["mean"]) for r in json.load(open("cache/exam.json"))}; table({n: E[n] / E[n].std(0) + ar[n] / ar[n].std(0) for n in E if n in ar}, P, "with the playing network"); np.save("cache/common.npy", E, allow_pickle=True); print(f"{time.time()-t:.0f} s")
