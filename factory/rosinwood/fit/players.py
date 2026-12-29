"""Fit how each violin's player moves the bow (or plucks), style by style, with CMA-ES on the match score.

    python3 fit/players.py [generations] [Style name ...]
"""
import env  # noqa: F401  (first)
import os, sys, json, time
import numpy as np
from multiprocessing import Pool
import metric, targets, tables, space

R = None
I = space.NAMES.index
BOWED = ["v0", "v1", "beta0", "beta1", "press0", "press1", "attack0", "attack1", "accent", "release",
         "noise0", "noise1", "noisef", "damp0", "damp2", "dmu", "tau", "jitter"]
PLUCK = ["damp0", "damp1", "damp2", "dpitch", "ppos", "pdur", "click", "thump", "fast", "sloww", "split", "attack0", "noisef", "hard"]

def free(style):
    if style in ("Pizzicato", "Snap pizz"):
        return PLUCK
    if style == "Col legno battuto":
        return PLUCK + ["contact", "rate", "accent"]
    extra = {"Spiccato": ["contact"], "Staccato": ["contact"], "Martele": ["contact"], "Tremolo": ["rate"],
             "Trill": ["rate"], "Con sordino": ["mute"], "Sustain": ["vdelay"], "Molto vibrato": ["vdelay"]}
    return BOWED + ["damp1", "dpitch", "thump"] + extra.get(style, [])

def score(args):
    global R
    from renderer import Renderer
    R = R or Renderer()
    r, gest, body, room = args
    real = targets.real_audio(r)
    y = targets.play(R, r, gesture=dict(enumerate(gest)), body=body, room=room)
    if not np.isfinite(y).all():
        return 0.0
    # tone colour counts as much as the frame-by-frame pattern, so bow jitter cannot buy points by blurring
    hiss = targets.hiss(r)
    return 0.6 * metric.match(real, y, hiss) + 0.4 * metric.tone_match(real, y, hiss)

class CMA:
    """Separable-start CMA-ES on the unit cube (Hansen's standard settings)."""
    def __init__(self, x0, sigma, pop, seed=1):
        n = len(x0)
        self.n, self.pop, self.m, self.sigma = n, pop, np.array(x0, float), sigma
        self.rng = np.random.default_rng(seed)
        mu = pop // 2
        w = np.log(mu + 0.5) - np.log(np.arange(1, mu + 1))
        self.w = w / w.sum(); self.mu = mu
        me = 1 / (self.w ** 2).sum(); self.me = me
        self.cc = (4 + me / n) / (n + 4 + 2 * me / n)
        self.cs = (me + 2) / (n + me + 5)
        self.c1 = 2 / ((n + 1.3) ** 2 + me)
        self.cmu = min(1 - self.c1, 2 * (me - 2 + 1 / me) / ((n + 2) ** 2 + me))
        self.ds = 1 + 2 * max(0, np.sqrt((me - 1) / (n + 1)) - 1) + self.cs
        self.pc = np.zeros(n); self.ps = np.zeros(n); self.C = np.eye(n); self.g = 0

    def ask(self):
        d, B = np.linalg.eigh(self.C)
        self.d, self.B = np.sqrt(np.maximum(d, 1e-12)), B
        z = self.rng.standard_normal((self.pop, self.n))
        return np.clip(self.m + self.sigma * (z * self.d) @ B.T, 0, 1)

    def tell(self, xs, losses):
        self.g += 1
        best = xs[np.argsort(losses)[: self.mu]]
        old = self.m
        self.m = self.w @ best
        y = (self.m - old) / self.sigma
        inv = self.B @ np.diag(1 / self.d) @ self.B.T
        self.ps = (1 - self.cs) * self.ps + np.sqrt(self.cs * (2 - self.cs) * self.me) * inv @ y
        hs = np.linalg.norm(self.ps) / np.sqrt(1 - (1 - self.cs) ** (2 * self.g)) < (1.4 + 2 / (self.n + 1)) * np.sqrt(self.n)
        self.pc = (1 - self.cc) * self.pc + hs * np.sqrt(self.cc * (2 - self.cc) * self.me) * y
        Y = (best - old) / self.sigma
        self.C = ((1 - self.c1 - self.cmu) * self.C
                  + self.c1 * (np.outer(self.pc, self.pc) + (not hs) * self.cc * (2 - self.cc) * self.C)
                  + self.cmu * Y.T @ np.diag(self.w) @ Y)
        self.sigma *= np.exp((self.cs / self.ds) * (np.linalg.norm(self.ps) / np.sqrt(self.n) - 1))

def fit_style(violin, sid, model, pool, gens, sigma=0.18):
    style = space.STYLES[sid]
    recs = [r for r in targets.load_all() if r["violin"] == violin and r["sid"] == sid and not r["held"]]
    if not recs:
        return None
    recs = targets.spread(recs, 16)
    idx = [I(n) for n in free(style)]
    base = np.array(model["gestures"][violin][sid], float)
    # what was measured needs no search: the vibrato of the recorded player
    long = [r for r in recs if r["off"] > 1.2]
    if len(long) >= 3 and style not in ("Trill", "Tremolo"):
        base[I("vdepth")] = min(45.0, float(np.median([r["vdepth"] for r in long])))
        base[I("vrate")] = float(np.clip(np.median([r["vrate"] for r in long]), 4.0, 7.5))
    body = tables.body_of(model, violin)
    room = [model["room_mix"][violin], model["room_rt"][violin]]

    def losses(us):
        jobs = []
        for u in us:
            g = base.copy(); g[idx] = space.from_unit(u, idx)
            jobs += [(r, g.tolist(), body, room) for r in recs]
        s = np.array(pool.map(score, jobs, chunksize=2)).reshape(len(us), len(recs))
        return 100 - s.mean(1)

    x0 = np.clip(space.to_unit(base[idx], idx), 0, 1)
    pop = 4 + int(3 * np.log(len(idx))) + 8
    es = CMA(x0, sigma, pop, seed=sid * 2 + violin + 1)
    best_x, best_l = x0, losses([x0])[0]
    first = best_l
    for _ in range(gens):
        xs = es.ask()
        ls = losses(xs)
        es.tell(xs, ls)
        if ls.min() < best_l:
            best_l, best_x = ls.min(), xs[ls.argmin()].copy()
    g = base.copy(); g[idx] = space.from_unit(best_x, idx)
    model["gestures"][violin][sid] = [float(v) for v in g]
    print(f"  violin {'AB'[violin]} {style:20s} {100 - first:5.1f} -> {100 - best_l:5.1f}  ({len(recs)} notes)", flush=True)
    return 100 - best_l

def fit_room(violin, model, pool, gens=12):
    """The room around each recorded violin, judged on every style that violin has."""
    groups = {}
    for r in targets.load_all():
        if r["violin"] == violin and not r["held"]:
            groups.setdefault(r["sid"], []).append(r)
    recs = sum((targets.spread(v, 4) for v in groups.values()), [])
    body = tables.body_of(model, violin)
    lo, hi = np.array([0.0, 0.15]), np.array([0.6, 2.5])

    def losses(us):
        jobs = [(r, model["gestures"][violin][r["sid"]], body, list(lo + u * (hi - lo))) for u in us for r in recs]
        return 100 - np.array(pool.map(score, jobs, chunksize=2)).reshape(len(us), len(recs)).mean(1)

    x0 = (np.array([model["room_mix"][violin], model["room_rt"][violin]]) - lo) / (hi - lo)
    es = CMA(x0, 0.2, 10, seed=violin + 50)
    best_x, best_l = x0, losses([x0])[0]
    first = best_l
    for _ in range(gens):
        xs = es.ask()
        ls = losses(xs)
        es.tell(xs, ls)
        if ls.min() < best_l:
            best_l, best_x = ls.min(), xs[ls.argmin()].copy()
    mix, rt = lo + best_x * (hi - lo)
    model["room_mix"][violin], model["room_rt"][violin] = float(mix), float(rt)
    print(f"  violin {'AB'[violin]} room mix {mix:.2f} rt {rt:.2f} s: {100 - first:.1f} -> {100 - best_l:.1f}", flush=True)

def share(model):
    """Styles one violin has no recording of are played as the other player plays them."""
    have = {(r["violin"], r["sid"]) for r in targets.load_all()}
    for v in (0, 1):
        for s in range(len(space.STYLES)):
            if (v, s) not in have and (1 - v, s) in have:
                g = list(model["gestures"][1 - v][s])
                for name in ("level0", "level1"):
                    g[I(name)] = model["gestures"][v][0][I(name)]
                model["gestures"][v][s] = g

if __name__ == "__main__":
    gens = int(sys.argv[1]) if len(sys.argv) > 1 else 30
    sigma = float(os.environ.get("SIGMA", "0.15"))
    only = [space.STYLES.index(s) for s in sys.argv[2:]] or range(len(space.STYLES))
    model = tables.read()
    with Pool(12) as pool:
        violins = [int(v) for v in os.environ.get("VIOLINS", "0 1").split()]
        if len(sys.argv) <= 2 or os.environ.get("ROOM"):
            for violin in violins:
                fit_room(violin, model, pool)
        for sid in only:
            for violin in violins:
                t = time.time()
                if fit_style(violin, sid, model, pool, gens, sigma) is None:
                    continue
                tables.MODEL.write_text(json.dumps(model))
    share(model)
    tables.MODEL.write_text(json.dumps(model))
    tables.write(model)
