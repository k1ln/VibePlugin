"""When does a violinist vibrate and when not? Every note of recordings of ONE VIOLIN ALONE, or of the model.

    python3 fit/vibrato.py <cache folder> name=recording[:from:to] ...

For each note: how far the pitch swings (cents, half of top to bottom), how fast, how much of the movement is a regular swing, and when it begins;
against the note's length, height, loudness, neighbours and place in the phrase. A note counts as vibrated if the swing is regular and wider than 5 cents.
"""
import sys, os, hashlib
import env, numpy as np, data, many
from concurrent.futures import ProcessPoolExecutor
SR = 44100; RATES = np.arange(4., 8.6, .2); CELLO = 'CELLO' in os.environ; OPEN = (36, 43, 50, 57) if CELLO else (55, 62, 69, 76)

def swing(c, w=None):
    """The best steady swing in a pitch curve (cents, every 10 ms) over a bent line: size, rate, share of the movement it explains"""
    n = len(c); t = np.arange(n) / 100; u = np.linspace(-1, 1, n); base = np.stack([np.ones(n), u] + ([u * u] if n > 24 else []), 1); Q, _ = np.linalg.qr(base); r = c - Q @ (Q.T @ c); tot = (r ** 2).sum() + 1e-9; best = (0, 0, 0)
    for f in RATES:
        if n / 100 * f < .95: continue
        X = np.stack([np.sin(2 * np.pi * f * t), np.cos(2 * np.pi * f * t)], 1); X = X - Q @ (Q.T @ X); b, *_ = np.linalg.lstsq(X, r, rcond=None); e = 1 - ((r - X @ b) ** 2).sum() / tot
        if e > best[2]: best = (float(np.hypot(*b)), f, float(e))
    return best

def study(x):
    m = x.mean(1) if x.ndim == 2 else x; p, ap = many.track(m, 720 if CELLO else 240); N = many.notes(p, ap); e = 10 * np.log10(np.convolve(m ** 2, np.ones(1764) / 1764, "same")[::441] + 1e-12); out = []; ref = np.percentile(e, 80)
    f = np.array([q for _, _, q in N]); tune = np.median(((f + .5) % 1) - .5) if len(f) else 0
    for i, (a, b, q) in enumerate(N):
        d = b - a
        if d < 14 or np.median(ap[a:b]) > .12: continue
        c = 100 * (p[a:b] - q); s0 = 3 if d < 30 else 5; y = c[s0:d - 3]
        if abs(y).max() > 70: continue
        A, r, share = swing(y); on = np.nan
        if d >= 45 and share > .4 and A > 5:       # when: the first moment a quarter-second window swings at 60 % of what the note reaches
            W = 22; z = np.array([swing(c[k:k + W])[0] if swing(c[k:k + W])[2] > .5 else 0 for k in range(2, d - W, 3)]); top = np.percentile(z, 85) if len(z) else 0; k = np.where(z > .6 * top)[0]
            if len(k): on = (2 + 3 * k[0] + W / 2) / 100 - W / 200
        gap = lambda j: 9 if not 0 <= j < len(N) else (a - N[j][1] if j < i else N[j][0] - b) / 100
        up = N[i - 1][2] if i and gap(i - 1) < .1 else np.nan; dn = N[i + 1][2] if i + 1 < len(N) and gap(i + 1) < .1 else np.nan
        out.append([d / 100, q - tune, A, r, share, on, e[a + 3:b].max() - ref, up - q, dn - q, gap(i - 1), gap(i + 1), (N[i - 1][1] - N[i - 1][0]) / 100 if i else np.nan, a / 100])
    return np.array(out)
def job(a):
    cache, s = a; n, r = s.split("=", 1); r, *w = r.split(":"); w = [float(v) for v in w] or [0, 1e9]; f = f"{cache}/{hashlib.md5((s + ('cello' if CELLO else '') + str(os.path.getmtime(r))).encode()).hexdigest()}.npy"
    if not os.path.exists(f): x = data.load(r); np.save(f, study(x[int(w[0] * SR):int(w[1] * SR)]))
    return n, np.load(f)

def table(R):
    yes = lambda v: (v[:, 4] > .4) & (v[:, 2] > 5)
    def row(name, pick):
        s = f"{name:26s}"
        for n, v in R.items():
            k = pick(v); s += f"{100 * yes(v[k]).mean():6.0f}% {np.median(v[k][:, 2]):5.1f}c {k.sum():4d}" if k.sum() > 11 else " " * 18
        print(s)
    print(" " * 26 + "".join(f"{n[:16]:>18s}" for n in R)); L = lambda v: v[:, 0]; opn = lambda v: np.min([abs(v[:, 1] - o) for o in OPEN], 0) < .4; long = lambda v: L(v) > .3
    for a, b in ((.14, .2), (.2, .3), (.3, .45), (.45, .7), (.7, 1.2), (1.2, 9)): row(f"length {a}-{b} s", lambda v: (L(v) >= a) & (L(v) < b) & ~opn(v))
    row("open-string pitch, >0.3 s", lambda v: long(v) & opn(v)); row("  a semitone from it", lambda v: long(v) & ~opn(v) & (np.min([abs(v[:, 1] - o) for o in OPEN], 0) < 1.4)); row("G string alone, G3", lambda v: long(v) & (v[:, 1] < 55.4))
    for a, b in (((36.5, 43), (43, 50), (50, 57), (57, 64), (64, 80)) if CELLO else ((55.5, 62), (62, 69), (69, 76), (76, 83), (83, 99))): row(f"pitch {a}-{b}, >0.3 s", lambda v: long(v) & ~opn(v) & (v[:, 1] >= a) & (v[:, 1] < b))
    q = {n: np.percentile(v[long(v) & ~opn(v), 6], [33, 67]) if (long(v) & ~opn(v)).sum() > 9 else (0, 0) for n, v in R.items()}; ids = {id(v): n for n, v in R.items()}
    row("softest third, >0.3 s", lambda v: long(v) & ~opn(v) & (v[:, 6] < q[ids[id(v)]][0])); row("loudest third, >0.3 s", lambda v: long(v) & ~opn(v) & (v[:, 6] > q[ids[id(v)]][1]))
    row("higher than neighbours", lambda v: long(v) & ~opn(v) & (v[:, 7] < -.5) & (v[:, 8] < -.5)); row("lower than neighbours", lambda v: long(v) & ~opn(v) & (v[:, 7] > .5) & (v[:, 8] > .5))
    row("after a rest", lambda v: long(v) & ~opn(v) & (v[:, 9] > .15)); row("before a rest", lambda v: long(v) & ~opn(v) & (v[:, 10] > .15)); row("in running notes", lambda v: long(v) & ~opn(v) & (v[:, 11] < .25)); row("after a long note", lambda v: long(v) & ~opn(v) & (v[:, 11] > .4))
    def stat(name, f): print(f"{name:26s}" + "".join(f"{f(v[yes(v) & long(v)]):18.2f}" if (yes(v) & long(v)).sum() > 5 else " " * 18 for v in R.values()))
    stat("rate, a second", lambda v: np.median(v[:, 3])); stat("rate, low half", lambda v: np.median(v[v[:, 1] < (52 if CELLO else 72), 3])); stat("rate, high half", lambda v: np.median(v[v[:, 1] >= (52 if CELLO else 72), 3])); stat("rate spread", lambda v: v[:, 3].std())
    stat("begins after, s", lambda v: np.nanmedian(v[:, 5])); stat("  a quarter begin by", lambda v: np.nanpercentile(v[:, 5], 25)); stat("  three quarters by", lambda v: np.nanpercentile(v[:, 5], 75)); stat("size, cents", lambda v: np.median(v[:, 2])); stat("  widest tenth from", lambda v: np.percentile(v[:, 2], 90))
if __name__ == "__main__":
    os.makedirs(sys.argv[1], exist_ok=True); R = {}
    with ProcessPoolExecutor(8) as ex:
        for n, v in ex.map(job, [(sys.argv[1], s) for s in sys.argv[2:]]):
            if len(v): R[n] = np.concatenate([R[n], v]) if n in R else v
    table(R)
