"""The left hand as a network: when a soloist vibrates, how wide and how fast, learnt from violinists and cellists playing alone.
    python3 vibrato_net.py exam <folder from vibrato_measure.py>        on works it has never heard, against rules and against other players
    python3 vibrato_net.py final <folder> <vibrato.json>                the one the plugin gets
It knows what a player at the keyboard knows: the notes so far, and how long this one has lasted. So it works live. For every moment of a held note it gives the
chance that the hand swings by then, and how wide; dsp/hand.ts must compute the same.
"""
import sys, glob, json, numpy as np, torch, torch.nn as nn, torch.nn.functional as F
NF = 15; HID = 24; NP = 4; J = 60; T0 = .13; DT = .05; USUAL = 13.
VLOW, CLOW = (55, 62, 69, 76), (36, 43, 50, 57)
def features(on, off, key, dyn, cello):
    """one row a note; swing of the note before is added by the caller (columns 12 to 14)"""
    n = len(on); X = np.zeros((n, NF), np.float32); O = np.array(CLOW if cello else VLOW); c = np.clip
    X[:, 0] = (key - O[0]) / 24
    d = np.diff(key, prepend=key[:1]); X[:, 1] = c(d / 12, -1.5, 1.5); X[1:, 2] = X[:-1, 1]
    ioi = np.diff(on, prepend=on[:1] - 1); X[:, 3] = c(np.log2(np.maximum(ioi, .03) / .3) / 3, -1, 1); X[1:, 4] = X[:-1, 3]
    X[0, 5] = 0; X[1:, 5] = c(np.log2(np.maximum(off[:-1] - on[:-1], .03) / .3) / 3, -1, 1); X[0, 6] = 1; X[1:, 6] = c(on[1:] - off[:-1], 0, 1)
    X[:, 7] = np.isin(np.round(key), O); X[:, 8] = np.isin(np.round(key) - 1, O); X[:, 9] = c(dyn, -1.5, 1.5); X[:, 10] = cello; X[:, 11] = d == 0; X[0, 11] = 0
    return X
def steady(s):
    """a single window can be fooled: a moment of a longer note counts as swinging if most of the windows around it do"""
    s = s.copy(); n = np.isfinite(s).sum(1)
    for i in np.where(n >= 3)[0]:
        q = s[i, :n[i]]; k = min(5, n[i] // 2 * 2 - 1 if n[i] < 5 else 5); w = np.lib.stride_tricks.sliding_window_view(np.pad(q, k // 2, mode="edge"), k); on = (w > 0).mean(1) > .5; m = np.where(on, np.where((w > 0).any(1), np.nanmedian(np.where(w > 0, w, np.nan), 1), 0), 0); s[i, :n[i]] = m
    return s
def read(folder):
    P = []
    for f in sorted(glob.glob(folder + "/*.npz")):
        z = np.load(f); m = json.loads(str(z["meta"])); N = z["notes"]; s = steady(z["swing"])
        if np.isfinite(s[:, 0]).sum() < 40: continue
        on, off = np.where(np.isfinite(s[:, 0]), z["start"], N[:, 0]), N[:, 1]; key = np.round(N[:, 2]); al = z["alone"]
        L = z["level"].copy(); L[~np.isfinite(s[:, 0])] = np.nan; dyn = np.nan_to_num((L - np.nanmedian(L)) / 10); top = np.nanmax(s, 1); v = np.where(np.isfinite(top), top > 0, 0); a = np.nan_to_num(np.where(top > 0, top, 0)) / USUAL
        X = features(on, off, key, dyn, m["cello"]); k = np.isfinite(top); X[1:, 12] = v[:-1]; X[1:, 13] = np.clip(a[:-1], 0, 3); X[1:, 14] = k[:-1]
        P.append(m | dict(X=X, s=s, r=z["rate"], on=on, off=off, real=z["real"], key=key, v=v, a=a, full=np.nan_to_num(np.nanmean(s, 1)) / USUAL, known=k, file=f))
    return P
class Net(nn.Module):
    def __init__(self, players):
        super().__init__(); self.who = nn.Embedding(players, NP); nn.init.normal_(self.who.weight, 0, .05); self.gru = nn.GRU(NF + NP, HID, batch_first=True); self.h = nn.Linear(HID + NF + NP + 3, 24); self.o = nn.Linear(24, 3); self.ls = nn.Parameter(torch.tensor([-1., -2.]))
    def forward(self, X, who, t):
        """X: B N NF, t: J times -> chance (logit), log size, log speed: B N J"""
        w = self.who(who)[:, None].expand(-1, X.shape[1], -1); I = torch.cat([X, w], -1); h, _ = self.gru(I); h = F.dropout(h, .15, self.training); c = torch.cat([h, I], -1)
        tt = torch.stack([t, torch.log(t / .3), torch.exp(-t / .25)], -1); B, N, _ = c.shape; M = len(t); return self.o(torch.tanh(self.h(torch.cat([c[:, :, None].expand(-1, -1, M, -1), tt[None, None].expand(B, N, -1, -1)], -1))))
TT = torch.arange(J).float() * DT + T0; SEQ = 96
def batchify(P, ids):
    out = []
    for p in P:
        n = len(p["X"])
        for a in range(0, n, SEQ // 2):
            b = min(n, a + SEQ)
            if b - a < 12: continue
            pad = SEQ - (b - a); g = lambda q, f=0.: np.concatenate([q[a:b], np.full((pad, *q.shape[1:]), f, q.dtype)]); out.append((g(p["X"]), g(p["s"], np.nan), g(p["r"].astype(np.float32), np.nan), ids.get(p["who"], 0)))
            if b == n: break
    return [torch.tensor(np.array(q)) for q in zip(*out)]
def train(P, ids, steps=1500, seed=0, late=0):
    torch.manual_seed(seed); np.random.seed(seed); net = Net(len(ids) + 1); opt = torch.optim.AdamW(net.parameters(), 4e-3, weight_decay=.02); sch = torch.optim.lr_scheduler.OneCycleLR(opt, 6e-3, steps); X, S, R, W = batchify(P, ids); B = torch.cummax(torch.nan_to_num(S), 2)[0].gt(0).float(); # has the hand begun to swing by then?
    jj = torch.arange(0, J)
    for k in range(steps):
        i = torch.randint(0, len(X), (48,)); x = X[i].clone(); w = torch.where(torch.rand(48) < .35, 0, W[i]); sel = torch.cat([jj[:8], 8 + torch.randperm(J - 8)[:8]]); s = S[i][:, :, sel]
        x[:, :, 0] += torch.randn(48, 1) * .05; x[:, :, 9] += torch.randn(48, 1) * .15; hide = torch.rand(48, x.shape[1]) < .25; x[:, :, 12:][hide] = 0     # not to lean on the note before alone
        y = net(x, w, TT[sel]); ok = torch.isfinite(s); yes = ok & (s > 0); begun = B[i][:, :, sel]; wt = 1 / ok.sum(-1, keepdim=True).clamp(min=1) ** .5; wt = wt.expand_as(s)
        l = (F.binary_cross_entropy_with_logits(y[..., 0], begun, reduction="none") * wt)[ok].sum() / wt[ok].sum()
        z = (torch.log(s.clamp(min=1) / USUAL) - y[..., 1])[yes]; l = l + .4 * (.5 * (z / net.ls[0].exp()) ** 2 + net.ls[0]).mean(); r = R[i][:, :, None].expand_as(s); q = yes & torch.isfinite(r); z = (torch.log(r.clamp(min=1) / 6.6) - y[..., 2])[q]; l = l + .15 * (.5 * (z / net.ls[1].exp()) ** 2 + net.ls[1]).mean() + 1e-3 * (net.who.weight ** 2).sum()
        opt.zero_grad(); l.backward(); nn.utils.clip_grad_norm_(net.parameters(), 1.); opt.step(); sch.step()
    return net.eval()
def auc(y, p):
    y = np.asarray(y, bool); r = np.argsort(np.argsort(p + 1e-9 * np.random.rand(len(p)))) + 1.; n = y.sum(); return (r[y].sum() - n * (n + 1) / 2) / (n * (len(y) - n)) if 0 < n < len(y) else np.nan
def play(net, p, who=0, own=None):
    """chance and width at the end of every note; own: random generator, then the hand hears its own notes before (as in the plugin), else the real player's"""
    with torch.no_grad():
        X = p["X"].copy(); last = np.clip(((p["real"] - .26) / DT).astype(int), 0, J - 1)
        if own is None: y = net(torch.tensor(X)[None], torch.tensor([who]), TT)[0].numpy()
        else:
            w = net.who(torch.tensor([who])); h = None; y = np.zeros((len(X), J, 3)); X[:, 12:] = 0; tt = torch.stack([TT, torch.log(TT / .3), torch.exp(-TT / .25)], -1)
            for i in range(len(X)):
                x = torch.cat([torch.tensor(X[i:i + 1]), w], -1); o, h = net.gru(x[None], h); c = torch.cat([o[0], x], -1).expand(J, -1); y[i] = net.o(torch.tanh(net.h(torch.cat([c, tt], -1)))).numpy()
                if i + 1 < len(X): q = y[i, :last[i] + 1]; pr = 1 / (1 + np.exp(-q[:, 0].max())); v = own.random() < pr; X[i + 1, 12:] = v, v * np.clip(np.exp(q[-1, 1]), 0, 3), 1
        L = np.arange(J)[None] <= last[:, None]; pr = np.where(L, 1 / (1 + np.exp(-y[..., 0])), 0).max(1); pm = 1 / (1 + np.exp(-y[..., 0])) * np.exp(y[..., 1]); return pr, np.exp(y[np.arange(len(X)), last, 1]), (pm * L).sum(1) / L.sum(1)
def exam(folder, folds=4):
    from concurrent.futures import ProcessPoolExecutor
    P = read(folder); works = sorted({p["work"] for p in P}); print(len(P), "movements,", sum(p["known"].sum() for p in P), "notes measured,", len({p["who"] for p in P}), "players"); learn = {p["who"] for p in P if p["may"]}; ids = {w: i + 1 for i, w in enumerate(sorted(learn))}
    with ProcessPoolExecutor(8) as ex: nets = list(ex.map(fold, [(folder, k, s) for k in range(folds) for s in range(2)]))
    for p in P:
        k = works.index(p["work"]) % folds; q = [play(nets[2 * k + s], p, ids.get(p["who"], 0)) for s in range(2)]; p["same"] = np.mean([a for a, _, _ in q], 0); p["size"] = np.mean([b for _, b, _ in q], 0); p["fsame"] = np.mean([c for _, _, c in q], 0); q = [play(nets[2 * k + s], p, 0) for s in range(2)]; p["any"] = np.mean([a for a, _, _ in q], 0); p["fany"] = np.mean([c for _, _, c in q], 0); p["free"] = play(nets[2 * k], p, 0, np.random.default_rng(1))[0]
    # another player on the same notes
    G = {}
    for p in P: G.setdefault((p["work"], p["mov"], len(p["key"])), []).append(p)
    for g in G.values():
        for p in g:
            o = [q for q in g if q is not p and q["who"] != p["who"] and (q["key"] == p["key"]).mean() > .97]
            if o: v = np.array([np.where(q["known"], q["v"], np.nan) for q in o]); p["other"] = v[0].astype(float); p["others"] = np.nanmean(v, 0); f = np.array([np.where(q["known"], q["full"], np.nan) for q in o]); p["fother"] = f[0]; p["fothers"] = np.nanmean(f, 0); p["no"] = len(o)
    from scipy.stats import spearmanr
    def row(name, pick, need, lo, hi=99):
        A = {}
        for p in P:
            if not pick(p) or (need and "others" not in p): continue
            m = p["known"] & (p["real"] > lo) & (p["real"] < hi)
            if need: m &= np.isfinite(p["others"]) & np.isfinite(p["other"])
            if m.sum() < 15: continue
            for n, a, b in (("length alone", p["real"], p["real"]), ("network", p["same"], p["fsame"]), ("network, player unknown", p["any"], p["fany"]), *((("another player", p["other"], p["fother"]), ("all others averaged", p["others"], p["fothers"])) if need else ())):
                u = auc(p["v"][m], a[m]); c = spearmanr(p["full"][m], b[m])[0]; A.setdefault(n, []).append((u, c, m.sum()))
        k = max(map(len, A.values()), default=0); print("%s, %d movements, %d notes" % (name, k, sum(c for _, _, c in A.get("network", []))))
        for n, v in A.items(): v = np.array(v, float); g = np.isfinite(v[:, 0]); h = np.isfinite(v[:, 1]); print("   %-28s which %.3f   how much %.3f" % (n, np.average(v[g, 0], weights=v[g, 2]), np.average(v[h, 1], weights=v[h, 2])))
    print("which notes swing: 0.5 tossed coin, 1 every note right; how much each swings: 0 chance, 1 the same order")
    for lo, hi, w in ((.2, .4, "0.2-0.4 s"), (.4, 99, "over 0.4 s")):
        row("VIOLIN " + w, lambda p: not p["cello"] and p["may"], False, lo, hi); row("violin, other players to compare " + w, lambda p: not p["cello"] and p["may"], True, lo, hi); row("violinists never heard " + w, lambda p: not p["may"], False, lo, hi); row("CELLO " + w, lambda p: p["cello"], False, lo, hi); row("cello, other players to compare " + w, lambda p: p["cello"], True, lo, hi)
    M = {}
    for p in P:
        m = p["known"]
        for a, b in ((.15, .25), (.25, .4), (.4, .7), (.7, 1.2), (1.2, 9)): q = m & (p["real"] >= a) & (p["real"] < b); M.setdefault((a, b), []).append((p["v"][q].sum(), p["any"][q].sum(), p["free"][q].sum(), q.sum()))
    print("share of notes that swing, by length: real / network / hearing itself"); [print("   %.2f-%.2f s  %3.0f %% %3.0f %% %3.0f %%" % (*k, *(100 * np.array(v)[:, :3].sum(0) / np.array(v)[:, 3].sum()))) for k, v in M.items()]
def fold(a):
    folder, k, s = a; torch.set_num_threads(1); P = read(folder); works = sorted({p["work"] for p in P}); ids = {w: i + 1 for i, w in enumerate(sorted({p["who"] for p in P if p["may"]}))}; return train([p for p in P if p["may"] and works.index(p["work"]) % 4 != k], ids, STEPS, s)
STEPS = int(sys.argv[4]) if len(sys.argv) > 4 and sys.argv[1] == "final" else 1500
def one(a): folder, s = a; torch.set_num_threads(1); P = read(folder); ids = {w: i + 1 for i, w in enumerate(sorted({p["who"] for p in P if p["may"]}))}; return train([p for p in P if p["may"]], ids, STEPS, s)
if __name__ == "__main__":
    if sys.argv[1] == "exam": exam(sys.argv[2])
    else: net = one((sys.argv[2], 0)); json.dump({k: np.round(v.numpy(), 4).tolist() for k, v in net.state_dict().items()}, open(sys.argv[3], "w"))
