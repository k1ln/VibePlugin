"""Finds a score in a recording, note by note, and which repeats the player took.
    python3 align.py check <bach clone> <bach curves>       against the published matching of Emil Telmanyi's recordings
    python3 align.py all <folder of players> <bach clone> <cello scores> <out>     historic recordings -> note times (.csv) and curves (.npz)
"""
import sys, os, re, csv, glob, ctypes, subprocess, json, numpy as np
from concurrent.futures import ProcessPoolExecutor
HERE = os.path.dirname(os.path.abspath(__file__)); LIB = HERE + "/cache/dtw.so"
if not os.path.exists(LIB) or os.path.getmtime(LIB) < os.path.getmtime(HERE + "/dtw.c"): os.makedirs(HERE + "/cache", exist_ok=True); subprocess.run(["cc", "-O3", "-ffast-math", "-march=native", "-shared", "-o", LIB, HERE + "/dtw.c"], check=True)
walk = ctypes.CDLL(LIB).walk; walk.restype = ctypes.c_float; P = ctypes.POINTER(ctypes.c_float); STEP = .04; HARM = ((0, 1.), (12, .7), (19, .45), (24, .35), (28, .2), (31, .15))

def unit(x): return (x / (np.linalg.norm(x, axis=1, keepdims=True) + 1e-9)).astype(np.float32)
def heard(npz, off=0):
    """off: old records do not always turn at the right speed: semitones to shift by"""
    B = np.roll(np.load(npz)["bands"].astype(np.float32), off, 1); B = B[:len(B) // 2 * 2].reshape(-1, 2, 85).max(1); B = B[:, 6:72]; A = 10 ** (B / 20); A = A / (np.percentile(A.max(1), 90) + 1e-9); A = np.maximum(A - .4 * np.median(A, 1, keepdims=True), 0) ** .6
    F = np.maximum(A[1:] - A[:-1], 0); return A, unit(np.concatenate([unit(A + 1e-4), .7 * unit(np.r_[np.zeros((1, A.shape[1])), F] + 1e-3)], 1))
def written(n, q):
    """n: rows of beat, length, key; q: seconds a quarter"""
    t0 = n[:, 0].min(); M = int(((n[:, 0] + n[:, 1]).max() - t0) * q / STEP) + 1; A = np.zeros((M, 66 + 40)); O = np.zeros_like(A)
    for b, l, k in n:
        a = (b - t0) * q / STEP; i = int(round(a)); e = max(i + 1, int(round(a + l * q / STEP)))
        for h, w in HARM:
            c = int(k) - 30 + h
            if 0 <= c < 66: A[i:e, c] += w * np.exp(-np.arange(min(e, M) - i) * .015); O[i:i + 1, c] += w; O[i + 1:i + 2, c] += .4 * w
    return unit(np.concatenate([unit(A[:, :66] + 1e-4), .7 * unit(O[:, :66] + 1e-3)], 1))
def match(n, R, lead, q):
    S = written(n, q); path = np.zeros(len(S), np.int32); R = np.ascontiguousarray(R); c = walk(S.ctypes.data_as(P), len(S), R.ctypes.data_as(P), len(R), S.shape[1], lead, path.ctypes.data_as(ctypes.POINTER(ctypes.c_int)))
    t0 = n[:, 0].min(); at = lambda b: float(np.interp((b - t0) * q / STEP, np.arange(len(path)), path)) * STEP + .046; return c, at, path

def times(n, at): return [(at(b), at(b + l)) for b, l, k in n]

def scores(clone):
    """{(work, movement): [notes with repeats as different players took them]}"""
    D = clone + "/bach-violin"; out = {}
    for r in csv.DictReader(open(D + "/info.csv")):
        n = np.array([(int(x["onset"]) / 24, (int(x["offset"]) - int(x["onset"])) / 24, int(x["pitch"])) for x in csv.DictReader(open(f"{D}/notes/{r['collection']}/{r['filename']}.csv"))], float); v = out.setdefault((int(r["work"][3:]), int(r["mov"])), [])
        if not any(len(a) == len(n) and abs(a[-1, 0] - n[-1, 0]) < .1 for a, _ in v): v.append((n, r["score_filename"]))
    return out

def fit(v, R, lead):
    """the version (repeats) and tempo that suit best; between equals the longer"""
    best = None
    for n, name in v:
        L = (n[:, 0] + n[:, 1]).max() - n[:, 0].min(); full = len(R) * STEP / L
        for q in {round(full * f, 4) for f in ((1., .85) if lead < 200 else (.35, .5, .7, 1.))}:
            c, at, path = match(n, R, lead, q); adj = c * (1 - .03 * np.log2(L / 60))
            slope = np.diff(path[::25]).astype(float) / 25; stuck = np.mean((slope < .3) | (slope > 2.7)); adj += .4 * stuck
            if best is None or adj < best[0]: best = (adj, c, n, name, at, path, q, stuck)
    return best

if __name__ == "__main__" and sys.argv[1] == "check":
    clone, bc = sys.argv[2:4]; S = scores(clone); D = clone + "/bach-violin"; J = [r for r in csv.DictReader(open(D + "/info.csv")) if r["violinist"] == "emil-telmanyi"]
    def job(r):
        _, R = heard(f"{bc}/{r['filename']}.npz"); b = fit(S[int(r["work"][3:]), int(r["mov"])], R, 150); A = [float(x["start"]) for x in csv.DictReader(open(f"{D}/alignments/emil-telmanyi/{r['filename']}.csv"))]; mine = [t for t, _ in times(b[2], b[4])]
        e = np.abs(np.array(mine) - A) if len(mine) == len(A) else np.array([9.]); return r["filename"], b[3], r["score_filename"], b[1], b[7], np.median(e), np.mean(e < .1)
    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(6) as ex:
        for x in ex.map(job, J): print("%-28s chose %-16s true %-16s cost %.3f stuck %.2f  median error %.3f s, within 0.1 s %.0f %%" % (*x[:6], 100 * x[6]))

def midi_notes(path):
    d = open(path, "rb").read(); div = int.from_bytes(d[12:14], "big"); at = 14; out = []
    while at + 8 <= len(d):
        L = int.from_bytes(d[at + 4:at + 8], "big"); p = at + 8; end = p + L; at = end; t = run = 0; on = {}
        def var(p):
            v = 0
            while True:
                b = d[p]; p += 1; v = v << 7 | b & 127
                if b < 128: return v, p
        while p < end:
            dt, p = var(p); t += dt; s = d[p]
            if s & 128: p += 1; run = s if s < 240 else run
            else: s = run
            if s >= 240:
                if s == 255: p += 1
                n, p = var(p); p += n
            elif s >> 4 in (12, 13): p += 1
            else:
                k, v = d[p], d[p + 1]; p += 2
                if s >> 4 == 9 and v: on[k] = t
                elif s >> 4 in (8, 9) and k in on: a = on.pop(k); out.append((a / div, (t - a) / div, k))
    return np.array(sorted(out), float)

def halves(n):
    """from a score with its repeats written out: start and length of the two halves, or nothing"""
    B = sorted({round(b, 3) for b in n[:, 0]}); end = (n[:, 0] + n[:, 1]).max()
    def twice(s):
        r = []
        for t in B:
            L = t - s
            if L < 6: continue
            a, b = n[(n[:, 0] >= s - .01) & (n[:, 0] < t - .01)], n[(n[:, 0] >= t - .01) & (n[:, 0] < t + L - .01)]
            if len(b) < .9 * len(a): continue
            x, y = {(round(q - s, 2), k) for q, _, k in a}, {(round(q - t, 2), k) for q, _, k in b}; q = len(x & y) / max(len(x), len(y))
            if q > .7: r.append((L * q, L))
        return max(r)[1] if r else None
    s = n[0, 0]; L = twice(s)
    if not L: return []
    M = twice(s + 2 * L) if s + 2 * L < end - 6 else None; return [(s, L), (s + 2 * L, M)] if M else []
def patterns(v, key):
    """every way to take the two repeats, from the version that has them all; kept in cache/halves.json"""
    f = HERE + "/cache/halves.json"; C = json.load(open(f)) if os.path.exists(f) else {}; k = "%d_%d" % key; n, name = max(v, key=lambda x: len(x[0]))
    h = C[k] if k in C else halves(n)
    if not h: return v
    (s, L), (c, M) = h; cut = lambda a, b: n[(n[:, 0] >= a - .01) & (n[:, 0] < b - .01)]; A, B, T = cut(s, s + L), cut(c, c + M), cut(c + 2 * M, 1e9); m = lambda x, d: x + [d, 0, 0]; out = list(v)
    for a, b in ((1, 1), (2, 1), (1, 2), (2, 2)):
        x = np.concatenate([*(m(A, i * L) for i in range(a)), *(m(B, a * L + i * M - 2 * L) for i in range(b)), m(T, (a - 2) * L + (b - 2) * M)])
        if not any(len(x) == len(y) for y, _ in v): out.append((x, f"{name} {'A' * a}{'B' * b}"))
    return out

def repeats(n, bar):
    """a dance of two halves, each played once or twice; the double bar may be at any barline of the middle"""
    end = np.ceil((n[:, 0] + n[:, 1]).max() / bar) * bar; up = 0; v = [(n, "AB")]
    for s in np.arange(np.ceil(.15 * end / bar), .7 * end / bar) * bar:
        for u in (0., .25, .5, 1.):                                                                      # an upbeat belongs to what follows
            c = s - u
            if u and not (np.any(abs(n[:, 0] - c) < .01)): continue
            a, b = n[n[:, 0] < c - .01], n[n[:, 0] >= c - .01]
            if len(a) < 8 or len(b) < 8: continue
            m = lambda x, d: x + [d, 0, 0]; l1, l2 = c - n[0, 0], end - c
            if u: l2 = end - u - c if n[0, 0] > 0 or True else l2
            v += [(np.r_[a, m(b, l1)[:0], m(a, l1), m(b, l1)], f"AAB {c}"), (np.r_[a, m(a, l1), m(b, l1), m(b, l1 + l2)], f"AABB {c}")]
    return v

CELLO = {1007: "bwv1007", 1008: "bwv1008", 1009: "cellosuite3", 1010: "bwv1010", 1011: "bwv1011"}
def suite(folder, w, m):
    """movement m (1 prelude, 2 allemande, 3 courante, 4 sarabande, 5 and 6 the pair of dances, 7 gigue): notes, quarters a bar"""
    import dataset
    if w == 1012: f = f"{folder}/bwv-1012-{['1','2','3','4','5-1','5-2','6'][m-1]}__bwv-1012-{['1','2','3','4','5-1','5-2','6'][m-1]}.mid"
    else:
        k = m - 1
        if w == 1009 and m >= 5: k = 4 if m == 5 else 5 if m == 7 else None
        if k is None: return None
        f = glob.glob(f"{folder}/{CELLO[w]}__*mids/**/{CELLO[w]}{'-%d' % k if k else ''}.mid", recursive=True)[0]
    n = midi_notes(f)
    if w == 1011: n[:, 2] -= 2 * (n[:, 2] >= 57)                                                          # written for a cello whose top string is tuned down to G
    return n, dataset.metres(f)[0][1], dataset.metres(f)

def work(a):
    """one file: its movements one after another"""
    src, who, w, movs, clone, cello, out = a; tag = re.sub(r"\W+", "", os.path.basename(src))[:30]; npz = f"{out}/{who}_{w}_{movs[0]}_{tag}.npz"
    if not os.path.exists(npz):
        import measure; measure.piece(src, 0, 3600, npz)
    S = scores(clone) if w < 1007 else None; off = 0
    if w < 100: import dataset; f = f"{cello}/../pag/c{w}.mid"; n = midi_notes(f); S = {(w, 1): [(n, 'AB'), *(repeats(n, dataset.metres(f)[0][1])[1:] if w != 24 else [])]}
    if S:                                                                                                 # the tuning that suits the first movement best
        t = [min(match(S[w, movs[0]][0][0], heard(npz, o)[1][:int(200 / STEP)] if len(movs) > 1 else heard(npz, o)[1], 250, REF.get((w, movs[0]), .5))[0], 9) for o in (0, 1, -1)]; off = (0, 1, -1)[int(np.argmin(np.array(t) + [0, .03, .03]))]
    elif who == "janigro":                                                                                # this record turns at another speed
        n = suite(cello, w, movs[0])[0]; t = [match(n, heard(npz, o)[1][:int(400 / STEP)], 250, .75)[0] for o in (0, 1, -1, 2, -2)]; off = (0, 1, -1, 2, -2)[int(np.argmin(np.array(t) + [0, .02, .02, .02, .02]))]; print(who, w, "semitones off", off, np.round(t, 3), flush=True)
    _, R = heard(npz, off); pos = 0; res = []
    for i, m in enumerate(movs):
        only = len(movs) == 1; X = R[pos:]
        if S: v = S.get((w, m)) if w < 100 else patterns(S[w, m], (w, m)); bar = None
        else:
            s = suite(cello, w, m)
            if s is None: continue
            n, bar, _ = s
            if w == 1009 and m == 5: v = [(n, "AB")]                                                  # both bourrees in one: repeats too many to guess
            else:
                v = [(n, "AB")] if m == 1 else repeats(n, bar); known = f"{out}/fournier_{w}_{m}.json"
                if who != "fournier" and m > 1 and os.path.exists(known): c = json.load(open(known))["name"].split()[-1]; v = [y for y in v if y[1] == "AB" or y[1].split()[-1] == c]
        if only:
            b = best_whole(v, X)
        else: b = best_first(v, X, REF.get((w, m), .5))
        if b is None: break
        cost, n, name, at, path, stuck = b; t = times(n, at); lab = f"{who}_{w}_{m}" + ("" if (w, m) not in [r[1:3] for r in res] else "_again")
        res.append((who, w, m, lab, name, cost, stuck, pos * STEP + t[0][0], pos * STEP + t[-1][1], len(n)))
        with open(f"{out}/{lab}.csv", "w") as f: f.write("beat,length,key,start,end\n" + "\n".join("%.4f,%.4f,%d,%.3f,%.3f" % (*x, pos * STEP + y[0], pos * STEP + y[1]) for x, y in zip(n, t)))
        json.dump(dict(npz=npz, who=who, work=w, mov=m, off=off, name=name, cost=cost, stuck=stuck), open(f"{out}/{lab}.json", "w")); pos += int(path[-1])
    return res

REF = {}                                                                                                  # seconds a quarter others take
def know(d): REF.update(d)
def best_whole(v, R):
    lead = min(250, len(R) // 4); r = []
    for n, name in v:
        q = len(R) * STEP / ((n[:, 0] + n[:, 1]).max() - n[:, 0].min()) * .96
        if q < .15 or q > 4: continue
        c, at, path = match(n, R, lead, q); d = np.diff(path[::25]) / 25.; st = np.mean((d < .3) | (d > 2.7)); left = 1 - path[-1] / len(R); r.append((c + .3 * st + .3 * max(0, left - .06), c, n, name, at, path, st))
    b = min(r, key=lambda x: x[0]); return b[1:]
def best_first(v, R, q0):
    r = []
    for n, name in v:
        L = (n[:, 0] + n[:, 1]).max() - n[:, 0].min()
        for f in (.78, 1., 1.28):
            X = R[:int(L * q0 * f * 1.35 / STEP) + 300]
            if len(X) < 100: continue
            c, at, path = match(n, X, 250, q0 * f); d = np.diff(path[::25]) / 25.; st = np.mean((d < .3) | (d > 2.7)); r.append((c * (1 - .03 * np.log2(L / 60)) + .3 * st, c, n, name, at, path, st))
    return min(r, key=lambda x: x[0])[1:] if r else None

if __name__ == "__main__" and sys.argv[1] == "all":
    H, clone, cello, out = sys.argv[2:6]; os.makedirs(out, exist_ok=True); J = []; NUM = {1001: 4, 1002: 8, 1003: 4, 1004: 5, 1005: 4, 1006: 7}
    D = clone + "/bach-violin"; ref = {}
    for r in csv.DictReader(open(D + "/info.csv")):
        c = f"{r['collection']}/{r['filename']}.csv"; a = list(csv.DictReader(open(f"{D}/alignments/{c}"))); n = list(csv.DictReader(open(f"{D}/notes/{c}")))
        ref.setdefault((int(r["work"][3:]), int(r["mov"])), []).append((float(a[-1]["start"]) - float(a[0]["start"])) / (int(n[-1]["onset"]) - int(n[0]["onset"])) * 24)
    REF.update({k: float(np.median(v)) for k, v in ref.items()}); ls = lambda who: [f for f in sorted(glob.glob(f"{H}/{who}/*.mp3")) if "sample" not in f]; add = lambda f, who, w, m: J.append((f, who, w, m, clone, cello, out))
    for f, m in zip(ls("enescu"), range(1, 9)): add(f, "enescu", 1002, [m])
    for f, w in zip(ls("szigeti"), (1001, 1003)): add(f, "szigeti", w, list(range(1, 5))) if w == 1003 else None
    for f, (w, m) in zip(ls("busch"), [(1004, i) for i in range(1, 6)] + [(1005, i) for i in range(1, 5)]): add(f, "busch", w, [m])
    for f in ls("menuhin"): add(f, "menuhin", 1004, [5])
    for f in ls("heifetz"): p, k = re.search(r"(Partita|Sonata)_(\d)", f).groups(); w = 1000 + 2 * int(k) - (p == "Sonata"); add(f, "heifetz", w, list(range(1, NUM[w] + 1)))
    g = [(w, [m]) for w in range(1001, 1006) for m in range(1, NUM[w] + 1)] + [(1006, m) for m in ([1], [2], [3], [4, 5, 4], [6], [7])]
    g[4:12] = [(1002, m) for m in ([1], None, [2], [3], [4], [5], [6, 7], [8])]                             # that disc was cut in the wrong places; its first piece lies in two files
    for f, (w, m) in zip(ls("grumiaux"), g): add(f, "grumiaux", w, m) if m else None
    c = lambda ws: [(w, m) for w in ws for m in ([1], [2], [3], [4], [5, 6, 5], [7])]
    for who, ws in (("casals", range(1007, 1011)), ("fournier", range(1007, 1013))):
        for f, (w, m) in zip(ls(who), c(ws)): add(f, who, w, m)
    for f, m in zip(ls("schneiderhan"), range(1, 6)): add(f, "schneiderhan", 1004, [m])
    for f, m in zip(ls("campoli"), ([1, 2], [3, 4])): add(f, "campoli", 1004, m)
    for f, m in zip(ls("renardy"), (1, 3, 4)): add(f, "renardy", 1005, [m])
    for f, m in zip(ls("spivakovsky"), range(1, 5)): add(f, "spivakovsky", 1001, [m])
    for f, m in zip(ls("szigeti1"), range(1, 5)): add(f, "szigeti", 1001, [m])
    for f, w in zip(ls("janigro"), (1008, 1012)): add(f, "janigro", w, [1, 2, 3, 4, 5, 6, 5, 7])
    for f in ls("ricci"): add(f, "ricci", int(re.search(r"No\. (\d+)", f)[1]), [1])
    if len(sys.argv) > 6: J = [j for j in J if j[1] in sys.argv[6]]
    with ProcessPoolExecutor(4, initializer=know, initargs=(dict(REF),)) as ex:
        for r in ex.map(work, J):
            for x in r: print("%-26s %-16s cost %.3f stuck %.2f  %6.1f - %6.1f s, %d notes" % (x[3], x[4], x[5], x[6], x[7], x[8], x[9]))
