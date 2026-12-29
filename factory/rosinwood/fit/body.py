"""Fit each violin's body filter: the resonances that turn the model's bridge force into the recording.
Gradient descent on the same loudness pattern the match score uses."""
import env  # noqa: F401  (first)
import sys
import numpy as np
import torch
from multiprocessing import Pool
import data, metric, targets, tables, space
from metric import NFFT, HOP, SR

torch.set_num_threads(10)
R = None

def frames(x):
    pad = np.pad(x, (NFFT // 2, NFFT))
    n = 1 + len(x) // HOP
    idx = np.arange(NFFT)[None, :] + HOP * np.arange(n)[:, None]
    return (np.abs(np.fft.rfft(pad[idx] * metric.WIN, axis=1)) ** 2).astype(np.float32)

def prepare(args):
    global R
    from renderer import Renderer
    R = R or Renderer()
    r, gest = args
    real = targets.real_audio(r)
    j = targets.job(r)
    j["dur"] += 0.15
    j["stereo"] = False  # the body comes after this: what goes into it is one signal
    dry = targets.onset(data.trim(R.render(**j, dry=True, gesture=dict(enumerate(gest)))), r["sid"])
    n = min(len(real), len(dry))
    y = metric.normalise(real[:n])
    mel = metric.MEL.T.astype(np.float32)
    channels = [y] if y.ndim == 1 else [y[:, 0], y[:, 1]]
    a = np.stack([frames(c) @ mel for c in channels], 1)  # frames, channels, bands
    d = frames(dry[:n] / (np.abs(dry[:n]).max() + 1e-9))
    keep = np.arange(0, len(a), max(1, len(a) // 48))
    return a[keep].astype(np.float32), d[keep], 2.0 if r["midi"] >= 72 else 1.0

# in double precision and on the unit circle itself: the expanded |H|^2 loses every digit at low frequencies
Z1 = torch.exp(-1j * torch.linspace(0, np.pi, NFFT // 2 + 1, dtype=torch.float64))
Z2 = Z1 * Z1

def power(b0, b1, b2, a1, a2):
    """|H|^2 of sections given as tensors of the same shape, over all bins; multiplied together."""
    num = b0[:, None] + b1[:, None] * Z1 + b2[:, None] * Z2
    den = 1 + a1[:, None] * Z1 + a2[:, None] * Z2
    return torch.exp(2 * (torch.log(num.abs() + 1e-9) - torch.log(den.abs() + 1e-9)).sum(0))

class Body(torch.nn.Module):
    def __init__(self, start):
        super().__init__()
        s = torch.tensor(start, dtype=torch.float64)
        self.f0 = torch.log(s[4::3]); self.hpf = s[0].log(); self.lpf = s[2].log()
        self.df = torch.nn.Parameter(torch.zeros(tables.NPEAK, dtype=torch.float64))
        self.g = torch.nn.Parameter(s[5::3].clone())
        self.lq = torch.nn.Parameter(torch.log(s[6::3]))
        self.hp = torch.nn.Parameter(torch.zeros(2, dtype=torch.float64))  # log cutoff offsets
    def values(self):
        f = torch.exp(self.f0 + 0.25 * torch.tanh(self.df))
        g = 26 * torch.tanh(self.g / 26)
        q = torch.exp(self.lq.clamp(np.log(1.0), np.log(25.0)))
        hpf = torch.exp(self.hpf + 0.5 * torch.tanh(self.hp[0]))
        lpf = torch.exp(self.lpf + 0.7 * torch.tanh(self.hp[1]))
        return f, g, q, hpf, lpf
    def response(self):
        f, g, q, hpf, lpf = self.values()
        w = 2 * np.pi * f / SR; A = 10 ** (g / 40); al = torch.sin(w) / (2 * q); a0 = 1 + al / A
        H = power((1 + al * A) / a0, -2 * torch.cos(w) / a0, (1 - al * A) / a0, -2 * torch.cos(w) / a0, (1 - al / A) / a0)
        for fc, Q, high in ((hpf, 0.8, True), (lpf, 0.7, False)):
            w = 2 * np.pi * fc / SR; al = torch.sin(w) / (2 * Q); c = torch.cos(w); a0 = 1 + al
            b0 = ((1 + c) if high else (1 - c)) / 2 / a0
            b1 = (-(1 + c) if high else (1 - c)) / a0
            H = H * power(b0.reshape(1), b1.reshape(1), b0.reshape(1), (-2 * c / a0).reshape(1), ((1 - al) / a0).reshape(1))
        return H
    def export(self):
        f, g, q, hpf, lpf = [v.detach().numpy() for v in self.values()]
        out = [float(hpf), 0.8, float(lpf), 0.7]
        for a, b, c in zip(f, g, q):
            out += [float(a), float(b), float(c)]
        return out

def fit_violin(violin, model, pool, iters=900):
    recs = [r for r in targets.load_all() if r["violin"] == violin and not r["held"]]
    by = {}
    for r in recs:
        by.setdefault(r["sid"], []).append(r)
    chosen = []
    for sid, v in by.items():
        # ordinary bowing and plucking say most about the wood
        n = 140 if sid == 0 else 40 if space.STYLES[sid] in ("Pizzicato", "Spiccato", "Non vibrato") else 12
        if space.STYLES[sid] in ("Con sordino", "Col legno battuto", "Col legno tratto", "Snap pizz", "Natural harmonic", "Artificial harmonic"):
            continue
        chosen += targets.spread(v, n)
    items = pool.map(prepare, [(r, model["gestures"][violin][r["sid"]]) for r in chosen], chunksize=2)
    nc = max(a.shape[1] for a, _, _ in items)
    # a mono recording among stereo ones counts for both sides
    real = torch.from_numpy(np.concatenate([np.repeat(a, nc // a.shape[1], 1) for a, _, _ in items]))
    dry = torch.from_numpy(np.concatenate([d for _, d, _ in items]))
    note = torch.from_numpy(np.concatenate([np.full(len(a), i) for i, (a, _, _) in enumerate(items)])).long()
    weight = torch.tensor([w for _, _, w in items], dtype=torch.float32)
    nn = len(items)
    mel = torch.from_numpy(metric.MEL.astype(np.float32))
    # K-weighting per mel band, to set each note's loudness as the score does
    hz = metric.MEL_HZ
    kw = torch.from_numpy((10 ** (np.where(hz > 1700, 4.0, 4.0 * (hz / 1700) ** 2) / 10) / (1 + (60 / hz) ** 4)).astype(np.float32))
    er = torch.zeros(nn).index_add_(0, note, (real @ kw).mean(1))
    a = real ** 0.3
    starts = [model["bodies"][violin], model.get("bodies_r", {}).get(str(violin), model["bodies"][violin])][:nc]
    bodies = [Body(s) for s in starts]
    opt = torch.optim.Adam([p for body in bodies for p in body.parameters()], lr=0.06)
    sch = torch.optim.lr_scheduler.CosineAnnealingLR(opt, iters, 0.006)
    for it in range(iters):
        pred = torch.stack([(dry * body.response().float()) @ mel.T for body in bodies], 1)
        # one level for both sides of a note: the balance between left and right is part of the recording
        ep = torch.zeros(nn).index_add_(0, note, (pred @ kw).mean(1))
        b = (pred * (er / (ep + 1e-12))[note][:, None, None] + 1e-12) ** 0.3
        num = torch.zeros(nn).index_add_(0, note, (a - b).abs().sum((1, 2)))
        den = torch.zeros(nn).index_add_(0, note, (a + b).sum((1, 2)))
        loss = (weight * num / den).sum() / weight.sum()
        reg = sum(2e-5 * (body.values()[1] ** 2).mean() for body in bodies)
        opt.zero_grad(); (loss + reg).backward(); opt.step(); sch.step()
        if it % 150 == 0 or it == iters - 1:
            print(f"  violin {'AB'[violin]} body it {it}: {100 * (1 - loss.item()):.2f} % over {nn} notes", flush=True)
    model["bodies"][violin] = bodies[0].export()
    if nc == 2:
        model.setdefault("bodies_r", {})[str(violin)] = bodies[1].export()

if __name__ == "__main__":
    model = tables.read()
    with Pool(10) as pool:
        for v in [int(a) for a in sys.argv[1:]] or (0, 1):
            fit_violin(v, model, pool)
    tables.MODEL.write_text(__import__("json").dumps(model))
    tables.write(model)
