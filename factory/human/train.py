"""python3 train.py exam [share of the data]   five times: learn on four fifths of the works, play the unseen fifth
   python3 train.py final                      learn on everything free, write cache/net.pt"""
import os, sys, pickle, json, time, zlib, numpy as np, torch
from concurrent.futures import ProcessPoolExecutor
import net as M
STR = ("Violin", "String", "Cello", "Viola", "Trio", "Quintet", "Quartet"); FOLDS = 5; LEN = 96
fold = lambda p: zlib.crc32(p["work"].replace(" ", "").encode()) % FOLDS

ONLY = os.environ.get("ONLY", "Solo").split(",")                       # soloists: every sound is one person's
def load(): return [p for p in pickle.load(open("cache/data.pkl", "rb")) if any(k in p["kind"] for k in ONLY)]
def fit(P, steps, seed=0, watch=None):
    torch.manual_seed(seed); torch.set_num_threads(2); rng = np.random.default_rng(seed); count = {}
    for p in P: count[p["who"]] = count.get(p["who"], 0) + 1
    names = [w for w, c in sorted(count.items(), key=lambda x: -x[1]) if c >= 3]; num = {w: i + 1 for i, w in enumerate(names)}; net = M.Net(players=len(names) + 1); net.names = num; opt = torch.optim.AdamW(net.parameters(), 2e-3, weight_decay=.02); D = []
    for p in P: D.append(([M.features(p, k) for k in (0, -3, 4)], M.style(p), np.stack([p["y"], p["loud"]], 1) / M.SY, p["ok"].astype(np.float32), num.get(p["who"], 0)))
    w = np.array([len(d[2]) * (3. if "Solo Violin" in p["kind"] else 2. if any(s in p["kind"] for s in STR) else 1.) for d, p in zip(D, P)]); w /= w.sum(); best = None; ema = {k: v.clone() for k, v in net.state_dict().items()}
    for i in range(steps):
        X, S, Y, O, W = [], [], [], [], []
        for j in rng.choice(len(D), 24, p=w):
            x, s, y, ok, who = D[j]; W.append(who if rng.random() > .3 else 0); x = x[rng.integers(3)]; a = rng.integers(0, max(1, len(y) - LEN)); f = lambda v: np.pad(v[a:a + LEN], [(0, LEN - len(v[a:a + LEN]))] + [(0, 0)] * (v.ndim - 1))
            X.append(f(x)); S.append(s + rng.normal(0, .1, 4)); Y.append(f(y)); O.append(f(ok))
        X, S, Y, O = (torch.tensor(np.array(v), dtype=torch.float32) for v in (X, S, Y, O)); net.train(); l = M.nll(net(X, S, torch.tensor(W), Y, O), Y.clamp(-5, 5), O)
        for g in opt.param_groups: g["lr"] = 2e-3 * min(1, i / 100) * (.5 + .5 * np.cos(np.pi * i / steps)) + 1e-5
        opt.zero_grad(); l.backward(); nn = torch.nn.utils.clip_grad_norm_(net.parameters(), 1.); opt.step()
        with torch.no_grad():
            for k, v in net.state_dict().items(): ema[k].lerp_(v, .01)
        if watch and (i + 1) % watch[1] == 0:
            now = {k: v.clone() for k, v in net.state_dict().items()}; net.load_state_dict(ema); e = score(net, watch[0]); net.load_state_dict(now)
            if best is None or e < best[0]: best = (e, i + 1, {k: v.clone() for k, v in ema.items()})
    net.load_state_dict(best[2] if best else ema); return net, best and best[:2]

@torch.no_grad()
def score(net, P, who=None):
    """how surprised it is by real playing it has not heard (nats a beat; less is better)"""
    net.eval(); a = b = 0
    for p in P: ok = torch.tensor(p["ok"], dtype=torch.float32)[None]; y = torch.tensor(np.stack([p["y"], p["loud"]], 1) / M.SY, dtype=torch.float32)[None]; a += float(M.nll(net(torch.tensor(M.features(p))[None], torch.tensor(M.style(p))[None], torch.tensor([net.names.get(p["who"], 0) if who is None else who]), y, ok), y.clamp(-5, 5), ok) * ok.sum()); b += float(ok.sum())
    return a / b

def exam(a):
    k, share, steps = a; P = load(); rng = np.random.default_rng(1); works = sorted({p["work"] for p in P if fold(p) != k and p["may"]}); works = set(rng.permutation(works)[:max(2, round(share * len(works)))])
    T = [p for p in P if p["work"] in works and p["may"]]; V = [p for p in P if fold(p) == k]; inner = [p for i, p in enumerate(T) if zlib.crc32(p["work"].encode()) % 7 == 0] or T[:1]; net, at = fit([p for p in T if p not in inner] if len(inner) < len(T) else T, steps, k, (inner, 100)) ; R = []
    for p in V:
        x = torch.tensor(M.features(p)); st = torch.tensor(M.style(p)); me = net.names.get(p["who"], 0); s = M.play(net, x, st, 24, .8, who=me).numpy(); m = s.mean(0); ok = p["ok"]; c = lambda u, v: np.corrcoef(u[ok], v[ok])[0, 1]; one = s[0]
        ac = lambda v: np.corrcoef(v[1:], v[:-1])[0, 1]; y = np.stack([p["y"] - p["y"][ok].mean(), p["loud"]], 1) / M.SY
        R.append(dict(name=p["name"], kind=p["kind"], who=p["who"], may=p["may"], title=p["title"], n=int(ok.sum()), tempo=c(m[:, 0], y[:, 0]), loud=c(m[:, 1], y[:, 1]), nll=score(net, [p]), nobody=score(net, [p], 0), others=float(np.mean([score(net, [p], i) for i in net.names.values() if i != me])) if me else None, sd=[float(one[:, 0].std() * M.SY[0]), float(p["y"][ok].std())], ac=[ac(one[:, 0]), float(M.style(p)[1])], sdl=[float(one[:, 1].std() * M.SY[1]), float(p["loud"][ok].std())], acl=[ac(one[:, 1]), float(M.style(p)[3])], mean=m.tolist()))
    return R, at, len(T), sum(int(p["ok"].sum()) for p in T)

if __name__ == "__main__":
    if sys.argv[1] == "exam":
        share = float(sys.argv[2]) if len(sys.argv) > 2 else 1.; steps = int(sys.argv[3]) if len(sys.argv) > 3 else 1200; t = time.time()
        with ProcessPoolExecutor(5) as ex: Q = list(ex.map(exam, [(k, share, steps) for k in range(FOLDS)]))
        R = [r for q in Q for r in q[0]]; print("share", share, "| learnt from", [q[2] for q in Q], "performances, beats", [q[3] for q in Q], "| best at", [q[1] for q in Q], f"| {time.time()-t:.0f} s")
        if share == 1: json.dump(R, open("cache/exam.json", "w"))
        for nm, f in (("solo violin, players never heard", lambda r: r["kind"] == "Solo Violin" and not r["may"]), ("solo violin, others", lambda r: r["kind"] == "Solo Violin" and r["may"]), ("solo cello", lambda r: "Cello" in r["kind"]), ("everything", lambda r: True)):
            v = [r for r in R if f(r) and r["n"] > 30]; w = np.array([r["n"] for r in v], float); g = lambda k: np.average([np.nan_to_num(r[k]) for r in v], weights=w); h = lambda k: tuple(np.median(np.array([r[k] for r in v]), 0))
            if v: print(f"{nm:34s} {len(v):3d} | follows the player: tempo {g('tempo'):.2f}, loudness {g('loud'):.2f} | surprise {g('nll'):.3f} | tempo sd net/real %.3f/%.3f  runs on %.2f/%.2f | loud sd %.1f/%.1f runs on %.2f/%.2f" % (*h('sd'), *h('ac'), *h('sdl'), *h('acl')))
        ch = {}
        for r in R:
            if r["others"] is not None: ch.setdefault(r["who"], []).append(r)
        print("does knowing the soloist from other pieces help? surprise as himself / as nobody / as another")
        for w, v in sorted(ch.items(), key=lambda x: -len(x[1])):
            if len(v) >= 3: print(f"  {w:32s} {len(v):3d} pieces  " + "  ".join(f"{np.average([r[k] for r in v], weights=[r['n'] for r in v]):.3f}" for k in ("nll", "nobody", "others")))
    else:
        P = [p for p in load() if p["may"]]; n, _ = fit(P, int(sys.argv[2])); torch.save(n.state_dict(), "cache/net.pt"); print("learnt from", len(P), "performances;", sum(v.numel() for v in n.state_dict().values()), "numbers")
