"""The narrow resonances of the wood: place and strength of each, fitted on held and short notes so that every
harmonic of every note comes as near its recorded strength as they allow. They stay narrow and strong (that is what
keeps a note alive under vibrato). Run after body.py: python3 fit/wood.py && python3 fit/evenness.py
"""
import env  # noqa: F401
import sys, json
import numpy as np
N, LO, HI, Q, MIX, SR, NF = 120, 330.0, 9500.0, 60.0, 0.9, 44100, 16384

def lot(side):
    r = np.random.default_rng(100 + side)
    return [float(v) for v in r.random(N)], [float(v) for v in r.choice([-1.0, 1.0], N)]

R = None
def prepare(r):
    """Mean power spectra of the recording and of the model without this wood, both sides."""
    global R
    import metric, targets
    from renderer import Renderer
    R = R or Renderer()
    real = targets.real_audio(r); y = targets.play(R, r, nowood=True)
    w = np.hanning(NF)
    def spec(x):
        x = x if x.ndim == 2 else x[:, None]; x = np.pad(x, ((0, max(0, NF - len(x))), (0, 0)))
        return np.mean([np.abs(np.fft.rfft(x[i:i + NF] * w[:, None], axis=0)) ** 2 for i in range(0, len(x) - NF + 1, NF // 4)], 0).T
    a, b = spec(real), spec(y)
    n = max(len(a), len(b)); a, b = np.repeat(a, n // len(a), 0), np.repeat(b, n // len(b), 0)
    return (a / a.sum()).astype(np.float32), (b / b.sum()).astype(np.float32), r["midi"] + r["cents"] / 100

def fit(violin, model, pool, iters=500):
    import torch, targets, space
    torch.set_num_threads(8)
    keep = [space.STYLES.index(s) for s in ("Sustain", "Non vibrato", "Molto vibrato", "Tremolo", "Spiccato", "Staccato", "Pizzicato")]
    data = {}
    for held in (False, True):
        by = {}
        for r in targets.load_all():
            if r["violin"] == violin and r["held"] == held and r["sid"] in keep: by.setdefault(r["sid"], []).append(r)
        recs = sum((targets.spread(v, 90 if s == 0 else 24) for s, v in by.items()), [])
        if recs: data[held] = pool.map(prepare, recs, chunksize=2)
    f = np.fft.rfftfreq(NF, 1 / SR)
    # bands a sixth of an octave wide: wider than a resonance, narrow enough to tell the harmonics apart
    edges = np.geomspace(120, 11000, 80); c = np.sqrt(edges[1:] * edges[:-1])
    B = np.zeros((len(c), len(f)), np.float32)
    for i, (a, b) in enumerate(zip(edges[:-1], edges[1:])): B[i, (f >= a) & (f < b)] = 1
    B = torch.from_numpy(B)
    sides = next(iter(data.values()))[0][0].shape[0]
    pack = {h: (torch.from_numpy(np.stack([a for a, _, _ in v])), torch.from_numpy(np.stack([b for _, b, _ in v]))) for h, v in data.items()}
    z = torch.exp(-1j * torch.from_numpy(2 * np.pi * f / SR)); step = np.log(HI / LO) / N; even = np.sqrt(Q * step / 1.5708)
    start = [lot(violin * 2 + s) for s in range(sides)]
    U = torch.tensor([[np.log(u / (1 - u)) for u in np.clip(s[0], .02, .98)] for s in start], requires_grad=True)
    G = torch.tensor([[.9 * g for g in s[1]] for s in start], requires_grad=True)
    k = torch.arange(N)
    def response():
        w = 2 * np.pi * LO * torch.exp(step * (k + torch.sigmoid(U))) / SR
        al = torch.sin(w) / (2 * Q); a0 = 1 + al
        num = (G * al / a0 * even)[..., None] * (1 - z * z); den = 1 - (2 * torch.cos(w) / a0)[..., None] * z + ((1 - al) / a0)[..., None] * z * z
        H = np.sqrt(1 - MIX ** 2) + MIX * (num / den).sum(1)
        return (H.real ** 2 + H.imag ** 2).float()
    def loss(held):
        a, b = pack[held]; p = b * response()[None]
        a, p = a @ B.T, p @ B.T; p = p / p.sum((1, 2), keepdim=True) * a.sum((1, 2), keepdim=True)
        a, p = (a + 1e-7) ** .3, (p + 1e-7) ** .3
        return ((a - p).abs().sum((1, 2)) / (a + p).sum((1, 2))).mean()
    opt = torch.optim.Adam([dict(params=[U], lr=.08), dict(params=[G], lr=.03)])
    for it in range(iters + 1):
        if it % 100 == 0:
            with torch.no_grad(): print(f"  violin {'AB'[violin]} {it}: " + "  ".join(f"{'held-out' if h else 'fitted'} {100 * (1 - loss(h).item()):.2f}" for h in pack) + f"  strength {G.abs().mean():.2f}", flush=True)
        l = loss(False) + .02 * ((G ** 2 - 1) ** 2).mean()  # none may fade away
        opt.zero_grad(); l.backward(); opt.step()
    out = [([float(v) for v in torch.sigmoid(U[s])], [float(v) for v in G[s]]) for s in range(sides)]
    return out if sides == 2 else out * 2

if __name__ == "__main__":
    from multiprocessing import Pool
    import tables
    model = tables.read()
    with Pool(10) as pool:
        model["wood"] = fit(0, model, pool) + fit(1, model, pool)
    tables.MODEL.write_text(json.dumps(model)); tables.write(model)
