"""python3 extra.py <violin etudes: MTG/violin-transcription/dataset> <piano: CPJKU/asap-dataset>  -> cache/extra.pkl
Etudes: every note of the score at the time it was played, but no beats: the rhythm is what the players have in common. Loudness there is the score's, so it is left out (lok).
Piano: beats are marked, loudness comes from the keys' velocity."""
import sys, os, re, json, pickle, collections, numpy as np
from concurrent.futures import ProcessPoolExecutor
import align
def make(name, who, kind, title, work, src, G, step, t, ok, L, lok, notes, bar, origin=0.):
    """t: seconds at every G"""
    dt = np.maximum(np.diff(t), .03); usual = float(np.median(dt)); y = np.log(dt / usual); ok = ok & (abs(y) < .9)
    if ok.mean() < .4 or len(G) < 24 or not .2 < usual < 1.6: return None
    L = L - np.median(L[ok]) if lok else np.zeros(len(y)); ph = ((G - origin + 1e-6) % bar) / bar; ph[ph < 1e-4] = 0
    return dict(name=name, who=who, kind=kind, may=True, step=float(step), usual=usual, G=G, phase=ph, bar=np.full(len(G), float(bar)), y=y.astype(np.float32), loud=L.astype(np.float32), ok=ok, lok=lok, notes=np.array(notes, np.float32), raw=0., title=title, work=work, src=src)

MUL = np.array([.25, 1 / 3, .5, 2 / 3, .75, 1, 1.5, 2, 3, 4, 6, 8]); DEAR = np.array([.3, .3, .06, .3, .3, 0, .2, .05, .15, .12, .25, .3])
def rhythm(d, unit):
    """the note values (in units) that explain the times best, a note always finding back to the grid; the place within two units is the state, in twelfths"""
    near = abs(np.log(d / unit)) < .4; x = np.nonzero(near)[0]
    if len(x) < 12: return np.ones(len(d)), 9e9
    v = np.log(d[x]); tau = np.exp(np.interp(np.arange(len(d)), x, [np.median(v[max(0, i - 6):i + 7]) for i in range(len(x))])); W = np.round(MUL * 12).astype(int); C = np.full(24, 1e9); C[0] = 0; back = []
    for i, y in enumerate(d):
        D = np.full(24, 1e9); B = np.zeros((24, 2), int); fit = np.minimum(abs(np.log(y / (tau[i] * MUL))), 1.2) + DEAR
        for s0 in range(24):
            if C[s0] > 1e8: continue
            for k, w in enumerate(W):
                e = (s0 + w) % 24; c = C[s0] + fit[k] + (.35 if s0 % 12 and w >= 12 else 0) + (.12 if e % 12 else 0) + (.1 if w >= 24 and e else 0)
                if c < D[e]: D[e] = c; B[e] = s0, k
        C = D; back.append(B)
    s0 = int(C.argmin()); cost = C[s0]; m = []
    for B in back[::-1]: p, k = B[s0]; m.append(MUL[k]); s0 = p
    return np.array(m[::-1]), cost
def etudes(a):
    piece, F = a; X = [(f, align.midi_notes(f)) for f in F]; groups = collections.defaultdict(list); out = []
    for f, n in X: groups[tuple(np.lexsort((n[:, 2],))[:0]) + (len(n), int(n[:, 2].sum()))].append((f, n))
    for g in groups.values():
        if len(g) < 3: continue
        T = np.array([n[:, 0] * .5 for _, n in g]); key = g[0][1][:, 2]                                   # 120 a minute in the files
        U = (T - T[:, :1]) / (T[:, -1:] - T[:, :1]); c = np.median(U, 0) * np.median(T[:, -1] - T[:, 0]); o = np.argsort(c, kind="stable"); c, T, key = c[o], T[:, o], key[o]
        first = np.r_[True, np.diff(c) > .035]; at = np.cumsum(first) - 1; O = c[first]; d = np.diff(O)
        if len(d) < 30: continue
        h, e = np.histogram(np.log(d), 40); u = np.exp(np.median(np.log(d)[abs(np.log(d) - (e[h.argmax()] + e[h.argmax() + 1]) / 2) < .15])); best = None
        for unit in (u, u * 2, u / 2):                                                                    # which note value is the one that keeps the tempo most even
            m, cost = rhythm(d, unit)
            if best is None or cost < best[0]: best = (cost, unit, m)
        cost, unit, m = best
        if cost / len(d) > .22: continue
        q = .25 if unit < .24 else .5 if unit < .6 else 1.; B = np.r_[0, np.cumsum(m)] * q; end = B[-1] + 1
        beat = B[at]; ln = np.array([max(.05, np.median([n[o[i], 1] * .5 for _, n in g]) / unit * q) for i in range(len(o))]); notes = np.c_[beat, ln, key, np.full(len(key), 40)]
        # the bar: at which distance rhythm and line come again
        s = np.arange(0, B[-1], .5); top = np.interp(s, B, np.maximum.reduceat(key, np.nonzero(first)[0])); w = np.array([((B >= x) & (B < x + .5)).sum() for x in s]); hit = np.isin(np.round(s, 2), np.round(B, 2)); score = {}
        for bar in (1.5, 2., 3., 4.):
            l = int(bar * 2); a1, b1 = np.diff(top[:-l]), np.diff(top[l:]); score[bar] = np.nan_to_num(np.corrcoef(a1, b1)[0, 1]) + .5 * np.mean((w[:-l] == w[l:]) & (hit[:-l] == hit[l:])) + .15 * (abs(B[-1] / bar - round(B[-1] / bar)) < .02) + .02 * bar
        bar = max(score, key=score.get); per = unit / q; step = min([.5, 1., 2.] if bar in (2., 4.) else [.5, 1., 3.] if bar == 3. else [.5, 1.5], key=lambda z: abs(np.log(z * per / .6))); G = np.arange(0, B[-1] + 1e-6, step); known = np.array([np.min(abs(B - x)) < .02 for x in G]); i0 = np.nonzero(first)[0]
        no = int(piece.split("-")[1]); work = f"PaganiniCaprice{no}" if "Paganini" in piece else piece
        for (f, n), t in zip(g, T):
            on = np.maximum.accumulate(t[i0]); p = make(os.path.basename(f)[:-4], "etude/" + os.path.basename(f).split("_")[2], "Solo Violin", piece, work, "etudes", G, step, np.interp(G, B, on), known[:-1] & known[1:], None, False, notes, bar)
            if p: out.append(p)
    return out

def tempi(path):
    """seconds -> quarters of a MIDI file"""
    b = open(path, "rb").read(); div = int.from_bytes(b[12:14], "big"); at = 14; ev = []
    while at + 8 <= len(b):
        p = at + 8; end = p + int.from_bytes(b[at + 4:at + 8], "big"); at = end; t = run = 0
        def var(p):
            v = 0
            while True:
                x = b[p]; p += 1; v = v << 7 | x & 127
                if x < 128: return v, p
        while p < end:
            dt, p = var(p); t += dt; s = b[p]
            if s & 128: p += 1; run = s if s < 240 else run
            else: s = run
            if s >= 240:
                k = b[p] if s == 255 else 0; p += s == 255; n, p = var(p)
                if k == 0x51: ev.append((t / div, int.from_bytes(b[p:p + 3], "big") / 1e6))
                p += n
            else: p += 1 if s >> 4 in (12, 13) else 2
    ev = sorted(ev) or [(0, .5)]; ev = ([(0., .5)] if ev[0][0] > 0 else []) + ev; Q = np.array([e[0] for e in ev]); S = np.r_[0, np.cumsum(np.diff(Q) * [e[1] for e in ev[:-1]])]
    return lambda s: (lambda i: Q[i] + (s - S[i]) / ev[i][1])(max(0, np.searchsorted(S, s, "right") - 1))

def loudnotes(path):
    """seconds, velocity of every key"""
    q = tempi(path); b = open(path, "rb").read(); div = int.from_bytes(b[12:14], "big"); at = 14; out = []
    while at + 8 <= len(b):
        p = at + 8; end = p + int.from_bytes(b[at + 4:at + 8], "big"); at = end; t = run = 0
        while p < end:
            v = 0
            while True:
                x = b[p]; p += 1; v = v << 7 | x & 127
                if x < 128: break
            t += v; s = b[p]
            if s & 128: p += 1; run = s if s < 240 else run
            else: s = run
            if s >= 240:
                p += s == 255; n = 0
                while True:
                    x = b[p]; p += 1; n = n << 7 | x & 127
                    if x < 128: break
                p += n
            else:
                if s >> 4 == 9 and b[p + 1]: out.append((t / div, b[p + 1]))
                p += 1 if s >> 4 in (12, 13) else 2
    o = np.array(sorted(out), float); g = np.arange(0, o[-1, 0] + 4); z = [0.]; e = np.array([0.])          # quarters -> seconds by turning the map round
    s = np.linspace(0, 7200, 72001); m = np.array([q(x) for x in s[::50]]); o[:, 0] = np.interp(o[:, 0], m, s[::50]); return o

def piano(a):
    root, k, r = a
    try:
        if not r.get("score_and_performance_aligned"): return None
        d = f"{root}/{os.path.dirname(k)}"; sc = f"{d}/midi_score.mid"; f = tempi(sc); g = np.array([f(x) for x in r["midi_score_beats"]]); t = np.array(r["performance_beats"], float); ty = [r["performance_beats_type"].get(str(x), "b") for x in r["performance_beats"]]
        if len(g) != len(t) or len(t) < 30: return None
        dq = np.median(np.diff(g)); good = abs(np.diff(g) - dq) < .02 * dq + .01; down = set(np.round(r["midi_score_downbeats"], 3)); isd = np.array([round(x, 3) in down for x in r["midi_score_beats"]]); per = int(np.median(np.diff(np.nonzero(isd)[0]))) if isd.sum() > 3 else 4; med = np.median(np.diff(t))
        if good.mean() < .97: return None
        cut = np.nonzero(~good)[0]
        if len(cut): i = max(np.split(np.arange(len(t)), cut + 1), key=len); t, g, isd, ty = t[i], g[i], isd[i], [ty[j] for j in i]
        grp = 1
        if med < .4: grp = 3 if per in (3, 6, 9, 12) and per != 3 else 2 if per % 2 == 0 else per
        s0 = int(np.nonzero(isd)[0][0]) % grp if isd.any() else 0; sel = np.arange(s0, len(t), grp); G = g[0] * 0 + np.arange(len(sel)) * dq * grp; T = t[sel]; off = g[sel[0]]; bar = per * dq; origin = (np.nonzero(isd)[0][0] - sel[0]) * dq if isd.any() else 0
        n = align.midi_notes(sc); n = n[(n[:, 0] >= off - .01) & (n[:, 0] < off + G[-1] + dq)]; notes = np.c_[n[:, 0] - off, n[:, 1], n[:, 2], np.zeros(len(n))]
        v = loudnotes(f"{root}/{k}"); L = np.array([10 * np.log10(np.mean(10 ** (.035 * v[(v[:, 0] >= x - .04) & (v[:, 0] < y - .04), 1])) + 1e-9) if ((v[:, 0] >= x - .04) & (v[:, 0] < y - .04)).any() else np.nan for x, y in zip(T[:-1], T[1:])])
        ok = np.isfinite(L) & np.array([ty[i] != "bR" and ty[j] != "bR" for i, j in zip(sel[:-1], sel[1:])]); who = re.sub(r"\d.*", "", os.path.basename(k)[:-4])
        return make("asap/" + k, "asap/" + who, "Solo Piano", os.path.dirname(k), "asap/" + os.path.dirname(k), "asap", G, dq * grp, T, ok, np.nan_to_num(L), True, notes, bar, origin)
    except (IndexError, FileNotFoundError, ValueError) as e: return None

def pianists(a):
    """ATEPP: a transcribed performance found in its score, note by note"""
    root, r = a
    try:
        sc = f"{root}/x/{r['score']}"; n = align.midi_notes(sc); pf = f"{root}/x/{r['perf']}"; f = tempi(pf); m = align.midi_notes(pf); g = np.linspace(0, m[-1, 0] + 8, 4000); q = np.array([f(x) for x in np.linspace(0, 3600, 36001)]); sec = lambda b: np.interp(b, q, np.linspace(0, 3600, 36001))
        m = np.c_[sec(m[:, 0]), sec(m[:, 0] + m[:, 1]) - sec(m[:, 0]), m[:, 2]]; m = m[np.argsort(m[:, 0], kind="stable")]; t0 = m[0, 0]; m[:, 0] -= t0; long = (m[:, 0] + m[:, 1]).max(); L = (n[:, 0] + n[:, 1]).max() - n[0, 0]
        if long > 480 or long < 25 or len(n) < 60 or not .7 < len(m) / len(n) < 1.4: return None, "length"
        m[:, 1] = np.minimum(m[:, 1], .6); R = align.written(m, 1.); c, at, path = align.match(n, R, min(250, len(R) // 4), long / L * .98); key = {}
        for x in m: key.setdefault(int(x[2]), []).append(x[0])
        key = {k: np.array(v) for k, v in key.items()}; T = []; hit = 0
        for b, l, k in n:
            e = at(b) - .046; v = key.get(int(k)); d = v[np.argmin(abs(v - e))] if v is not None else 1e9
            if abs(d - e) < .13: hit += 1; T.append(d)
            else: T.append(np.nan)
        if hit / len(n) < .8: return None, "notes"
        T = np.array(T); on = {}
        for x, t in zip(n, T):
            if t == t: on.setdefault(round(x[0] * 48) / 48, []).append(t)
        import dataset; B = np.array(sorted(on)); S = np.array([np.median(on[b]) for b in B]); k = np.r_[True, np.diff(S) > .01]; B, S = B[k], np.maximum.accumulate(S[k]); me = dataset.metres(sc); origin, bar, num = me[0]
        if len({x[1] for x in me}) > 1 and min(sum(np.diff([x[0] for x in me] + [B[-1]])[[x[1] == u for x in me]]) for u in {x[1] for x in me}) > .1 * B[-1]: return None, "metre"
        per = np.median(np.diff(S) / np.diff(B)); opts = [1.5, .5, 3.] if num % 3 == 0 and num > 3 else [1.5, .5, 1.] if num == 3 and bar == 1.5 else [1., .5, 2., .25, 4.]; step = min(opts, key=lambda u: abs(np.log(u * per / .6)))
        G = np.arange(origin + np.ceil((B[0] - origin) / step - 1e-6) * step, B[-1] + 1e-6, step); t = np.interp(G, B, S); known = np.array([np.min(abs(B - x)) < .02 for x in G]); v = loudnotes(pf); v[:, 0] -= t0
        E = np.array([10 * np.log10(np.mean(10 ** (.035 * v[(v[:, 0] >= x - .04) & (v[:, 0] < y - .04), 1])) + 1e-9) if ((v[:, 0] >= x - .04) & (v[:, 0] < y - .04)).any() else np.nan for x, y in zip(t[:-1], t[1:])])
        p = make("atepp/" + r["perf"], "atepp/" + r["who"], "Solo Piano", r["title"], "atepp/" + r["title"], "atepp", G, step, t, known[:-1] & known[1:] & np.isfinite(E), np.nan_to_num(E), True, np.c_[n, np.zeros(len(n))], bar, origin); return p, "ok" if p else "few"
    except (IndexError, ValueError, KeyError) as e: return None, "broken"

def read(p):
    import net; return [net.features(p, k) for k in (0, -4, 5)]

if __name__ == "__main__":
    E, A = sys.argv[1:3]; J = collections.defaultdict(list)
    for d in sorted(os.listdir(E)):
        for f in sorted(os.listdir(f"{E}/{d}")): J["_".join(f.split("_")[:2])].append(f"{E}/{d}/{f}")
    R = json.load(open(A + "/asap_annotations.json"))
    with ProcessPoolExecutor(10) as ex: V = [p for v in ex.map(etudes, J.items(), chunksize=4) for p in v]; K = [p for p in ex.map(piano, [(A, k, r) for k, r in R.items()], chunksize=8) if p]
    with ProcessPoolExecutor(10) as ex:
        for p, f in zip(V + K, ex.map(read, V + K, chunksize=8)): p["F"] = f                                # the slow part, done once
    pickle.dump(V + K, open("cache/extra.pkl", "wb"))
    for nm, P in (("etudes", V), ("piano", K)):
        print(nm, len(P), "of", sum(map(len, J.values())) if nm == "etudes" else len(R), "| hours %.1f" % sum(np.exp(p["y"]).sum() * p["usual"] / 3600 for p in P), "| beats", sum(len(p["y"]) for p in P), "| pieces", len({p["work"] for p in P}), "| tempo sd %.3f" % np.median([p["y"][p["ok"]].std() for p in P]), "loud sd %.1f" % np.median([p["loud"][p["ok"]].std() for p in P]), "beat s %.2f" % np.median([p["usual"] for p in P]), "bars", collections.Counter(p["bar"][0] for p in P).most_common(6))
        by = collections.defaultdict(list)
        for p in P: by[p["title"], len(p["y"]), p["step"]].append(p)
        c = [[np.corrcoef(a[k][m], b[k][m])[0, 1] for k in ("y", "loud")] for v in by.values() for i, a in enumerate(v) for b in v[:i] if (m := a["ok"] & b["ok"]).sum() > 30]; print("   one player foretells another: tempo %.2f loudness %.2f" % tuple(np.nanmean(c, 0)), len(c), "pairs")
