"""The network: reads the whole score both ways, then plays it beat by beat, each beat knowing how the ones before were played.
Out come not one tempo and one loudness but the spread of what players do there (a mixture), to be drawn from.
`style` says what kind of player: how freely in time, how steadily that freedom runs on, how wide in loudness, how smoothly.
"""
import numpy as np, torch, torch.nn as nn, torch.nn.functional as F
NF = 56; NS = 4; NC = 8; NY = 2; K = 4; HID = 96
SY = np.array([.12, 4.5], np.float32)              # usual size of a beat's deviation (log length) and of loudness (dB)

def features(p, shift=0):
    """One row per step from notes (beat, length, key, instrument) alone, so that any MIDI file can give it. human.js must do the same."""
    G, st, n = p["G"], p["step"], p["notes"]; N = len(G) - 1; X = np.zeros((N, NF), np.float32); on, end, key = n[:, 0], n[:, 0] + n[:, 1], n[:, 2] + shift
    mid = np.average(key, weights=np.minimum(n[:, 1], 4) + .1); last = 0.; o = np.argsort(on, kind="stable"); on, end, key = on[o], end[o], key[o]
    for i in range(N):
        a, b = G[i] - .01, G[i] + st - .01; s = (on < b) & (end > a + .02); q = (on >= a) & (on < b); x = X[i]
        if s.any():
            k = key[s]; w = np.minimum(end[s], b) - np.maximum(on[s], a); top = k.max(); x[0] = (top - mid) / 12; x[1] = (k.min() - mid) / 12; x[2] = (top - last) / 12 if last else 0; last = top; x[3] = 1
            c = np.zeros(12); np.add.at(c, k.astype(int) % 12, w); x[4:16] = c / (c.sum() + 1e-9)
            x[16] = np.log2(max(.05, (end[s] - on[s]).max() / st)) / 3; x[17] = np.clip((end[s].max() - b) / st, -1, 4) / 4
        x[18] = min(q.sum(), 24) / 8; x[19] = len(np.unique(np.round(on[q] * 24))) / 4; x[20] = float(((on >= a) & (on < a + .03)).any())
        if q.any(): x[21] = (key[q].max() - key[q].min()) / 12
    ph, br = p["phase"][:N], p["bar"][:N]; X[:, 22] = np.sin(2 * np.pi * ph); X[:, 23] = np.cos(2 * np.pi * ph); X[:, 24] = np.sin(4 * np.pi * ph); X[:, 25] = np.cos(4 * np.pi * ph); X[:, 26] = ph < .01
    t = np.arange(N) * p["usual"]; X[:, 27] = np.exp(-t / 3); X[:, 28] = np.exp(-(t[-1] - t) / 3); X[:, 29] = np.exp(-(t[-1] - t) / 12); X[:, 30] = np.log(p["usual"] / .6); X[:, 31] = np.log2(br / st + 1e-6) / 3
    many = np.array([((on < G[i] + st - .01) & (end > G[i] + .01)).sum() for i in range(N)]); X[:, 32] = many / 4; X[:, 33] = np.median(many) <= 1.5
    d = np.r_[X[1:, 0] - X[:-1, 0], 0]; X[:, 34] = d; X[:, 35] = np.convolve(np.pad(X[:, 0], 4, mode="edge"), np.ones(9) / 9, "valid") ; X[:, 36] = X[:, 0] - X[:, 35]; X[:, 37] = np.convolve(np.pad(X[:, 19], 4, mode="edge"), np.ones(9) / 9, "valid")
    # how the beat is built: where notes begin in it, the chord on it, the step into it, the note before it
    hear = np.zeros((N, 12), np.float32); prev = -1.; pk = 0.
    for i in range(N):
        a = G[i]; q = np.nonzero((on >= a - .01) & (on < a + st - .01))[0]; x = X[i]
        for j in q: x[38 + min(5, int((on[j] - a + .01) / st * 6))] = 1
        z = [j for j in q if on[j] < a + .03]
        if z: x[44] = len(z) / 4; l = max(key[j] for j in z); x[45] = np.log2(max(.05, min(end[j] - on[j] for j in z) / st)) / 3; x[46] = np.clip((l - pk) / 12, -2, 2) if pk else 0
        x[47] = np.log2(max(.05, (a - prev) / st)) / 3 if prev >= 0 else 0                                 # how long since the last note began
        if q.size: prev = on[q[-1]]; pk = key[q[-1]]
        hear[i] = x[4:16]
    # harmony: how far the notes of this beat lie from the key around it and from the beat before; how rich
    run = np.array([hear[max(0, i - 8):i + 9].mean(0) for i in range(N)]); whole = hear.mean(0); cs = lambda u, v: (u * v).sum(-1) / (np.linalg.norm(u, axis=-1) * np.linalg.norm(v, axis=-1) + 1e-6)
    X[:, 48] = cs(hear, run); X[:, 49] = cs(hear, whole[None]); X[1:, 50] = cs(hear[1:], hear[:-1]); X[:, 51] = cs(run, whole[None]); X[:, 52] = (hear > .02).sum(1) / 6; bass = X[:, 1]; X[1:, 53] = np.abs(bass[1:] - bass[:-1])
    # heard before? the same four beats earlier in the piece
    sig = [tuple(np.round(np.r_[hear[i:i + 4].ravel(), X[i:i + 4, 18]], 2)) for i in range(N)]; seen = {}
    for i, g in enumerate(sig): X[i, 54] = min(seen.get(g, 0), 2) / 2; seen[g] = seen.get(g, 0) + 1
    v = X[:, 0]; X[:, 55] = np.array([v[i] >= v[max(0, i - 6):i + 7].max() - 1e-6 for i in range(N)])                # a peak of the line
    return X

def style(p):
    ok = p["ok"]; o = []
    for k, u in (("y", SY[0]), ("loud", SY[1])):
        v = p[k]; m = ok[1:] & ok[:-1]; s = v[ok].std() + 1e-3; o += [np.log(s / u), np.corrcoef(v[1:][m], v[:-1][m])[0, 1]]
    return np.nan_to_num(np.array(o, np.float32))

class Net(nn.Module):
    """`who` is a soloist's number, 0 nobody in particular: eight numbers that hold what the four of `style` cannot say, learnt with the rest"""
    def __init__(self, hid=HID, drop=.3, players=1):
        super().__init__(); self.char = nn.Embedding(players, NC); nn.init.normal_(self.char.weight, 0, .05); self.inp = nn.Linear(NF, hid); self.enc = nn.GRU(hid, hid, 2, batch_first=True, bidirectional=True, dropout=drop); self.drop = nn.Dropout(drop)
        self.dec = nn.GRU(2 * hid + NS + NC + 2 * NY, hid, 1, batch_first=True); self.out = nn.Linear(hid + 2 * hid, K * (1 + 2 * NY))
    def read(self, x): return self.drop(self.enc(self.drop(torch.tanh(self.inp(x))))[0])
    def forward(self, x, s, who, y, ok):
        """y already in units of SY; what was not heard clearly is fed as 0 with a flag"""
        s = torch.cat([s, self.char(who)], -1); e = self.read(x); prev = torch.cat([torch.zeros_like(y[:, :1]), (y * ok[..., None])[:, :-1]], 1); flag = torch.cat([torch.zeros_like(ok[:, :1]), ok[:, :-1]], 1)
        slow = self.trail(prev, flag); h, _ = self.dec(torch.cat([e, s[:, None].expand(-1, e.shape[1], -1), self.drop(prev), slow], -1)); return self.out(torch.cat([self.drop(h), e], -1))
    @staticmethod
    def trail(prev, flag):
        """a running memory of the last beats: one noisy beat should not decide the next"""
        o, m = [], torch.zeros_like(prev[:, 0])
        for i in range(prev.shape[1]): m = m + .3 * flag[:, i, None] * (prev[:, i] - m); o.append(m)
        return torch.stack(o, 1)

def split(o):
    w, m, s = o[..., :K], o[..., K:K + K * NY], o[..., K + K * NY:]; f = lambda v: v.reshape(*v.shape[:-1], K, NY); return F.log_softmax(w, -1), f(m), f(s).clamp(-3, 1.5)
def nll(o, y, ok):
    w, m, s = split(o); z = (y[..., None, :] - m) / s.exp(); l = torch.logsumexp(w + (-.5 * z.clamp(-12, 12) ** 2 - s - .919).sum(-1), -1); return -(l * ok).sum() / ok.sum()

@torch.no_grad()
def play(net, x, s, n=16, heat=1., seed=0, who=0):
    """n performances of a score: (n, steps, 2) in units of SY"""
    g = torch.Generator().manual_seed(seed); net.eval(); e = net.read(x[None]).expand(n, -1, -1); s = torch.cat([s, net.char.weight[who]])[None].expand(n, -1); y = torch.zeros(n, NY); m = torch.zeros(n, NY); h = None; out = []
    for i in range(e.shape[1]):
        if i: m = m + .3 * (y - m)
        d, h = net.dec(torch.cat([e[:, i], s, y, m], -1)[:, None], h); w, mu, sd = split(net.out(torch.cat([d[:, 0], e[:, i]], -1)))
        k = torch.multinomial((w / max(heat, .05)).exp(), 1, generator=g)[:, 0]; r = torch.arange(n); y = mu[r, k] + heat * sd[r, k].exp() * torch.randn(n, NY, generator=g); y = y.clamp(-5, 5); out.append(y)
    return torch.stack(out, 1)
