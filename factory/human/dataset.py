"""Scores and how they were really played, beat by beat.
    python3 dataset.py <musicnet curves> <musicnet csv> <musicnet midis> <bach clone> <bach curves> <historic, from align.py> <cello scores> cache/data.pkl
A step is the beat a listener would tap (about 0.4 to 0.9 s). For every step: how long it took against the piece's usual, and how loud it was.
"""
import sys, os, csv, json, glob, pickle, re, struct, zipfile, numpy as np
from concurrent.futures import ProcessPoolExecutor
FREE = {"emil-telmanyi", "john-garner", "ko-donghwi", "minji-kim", "kinga-augustyn"}      # public domain or CC BY: may teach. The others only examine

def metres(path):
    """[(quarter, quarters a bar)] of a MIDI file"""
    d = open(path, "rb").read(); div = struct.unpack(">H", d[12:14])[0]; at = 14; out = []
    while at + 8 <= len(d):
        n = struct.unpack(">I", d[at + 4:at + 8])[0]; p = at + 8; end = p + n; at = end; t = 0; run = 0
        def var(p):
            v = 0
            while p < len(d):
                b = d[p]; p += 1; v = v << 7 | b & 127
                if b < 128: return v, p
            return v, len(d)                                                                    # a few files are cut off at the end
        while p < min(end, len(d)) - 3:
            dt, p = var(p); t += dt
            s = d[p]
            if s & 128: p += 1; run = s if s < 240 else run
            else: s = run
            if s == 255:
                k = d[p]; n, p = var(p + 1)
                if k == 0x58: out.append((t / div, d[p] * 4 / 2 ** d[p + 1], d[p]))
                p += n
            elif s in (240, 247): n, p = var(p); p += n
            else: p += 1 if s >> 4 in (12, 13) else 2
    return sorted(set(out)) or [(0, 4., 4)]

def refine(t, keys, B):
    """The labels are good to a frame of 30-46 ms: the start is where the energy of the new notes rises fastest nearby."""
    c = t / .02 - 2.3; lo = int(round(c)) - 5
    if lo < 2 or lo + 13 >= len(B): return t
    e = sum(np.maximum(B[lo - 2:lo + 13, np.clip(k - 24, 0, 84)].astype(np.float32), B[lo - 2:lo + 13, np.clip(k - 12, 0, 84)].astype(np.float32) - 3) for k in keys) / len(keys)
    d = (e[2:] - e[:-2]) * np.exp(-.5 * ((np.arange(13) + lo - 1 - c) / 2.) ** 2); i = int(np.argmax(d))
    if d[i] < 3: return t
    f = .5 * (d[i - 1] - d[i + 1]) / (d[i - 1] - 2 * d[i] + d[i + 1] - 1e-9) if 0 < i < 12 else 0
    return (lo - 1 + i + f + 2.3) * .02

def grid(notes, metre, curves, name, who, kind, may, off=0):
    """notes: beat, length (quarters), key, seconds, seconds off, instrument"""
    n = np.array(sorted(notes)); z = np.load(curves); B, rms = np.roll(z["bands"], off, 1), z["rms"].astype(float); first = n[0, 0]; last = (n[:, 0] + n[:, 1]).max()
    on = {}
    for x in n: on.setdefault(round(x[0] * 48) / 48, []).append(x)
    beats = np.array(sorted(on)); raw = np.array([np.median([x[3] for x in on[b]]) for b in beats]); t = np.array([refine(r, [int(x[2]) for x in on[b]], B) for r, b in zip(raw, beats)]) if not os.environ.get('RAW') else raw.copy()
    keep = np.r_[True, np.diff(t) > .01]; beats, t = beats[keep], np.maximum.accumulate(t[keep]); q = np.median(np.diff(t) / np.diff(beats))
    # the step
    bar, num = metre[0][1], metre[0][2]; opts = [1.5, .5, 3.] if num % 3 == 0 and num > 3 else [1.5, .5, 1.] if num == 3 and bar == 1.5 else [1., .5, 2., .25, 4.]
    step = min(opts, key=lambda u: abs(np.log(u * q / .6))); origin = metre[0][0]
    hit = lambda o: np.mean(np.min(abs(((beats - o + 1e-6) % step)[:, None] - np.array([0, step])), 1) < .02)              # some labels count from another place than their file
    if hit(origin) < .8 * max(hit(origin + k * step / 12) for k in range(12)): origin += max(range(12), key=lambda k: hit(origin + k * step / 12)) * step / 12
    g0 = origin + np.ceil((first - origin) / step - 1e-6) * step; G = np.arange(g0, last + 1e-6, step)
    if len(G) < 24: return None
    s = np.interp(G, beats, t); known = np.array([np.min(abs(beats - g)) < .02 for g in G]); dt = np.diff(s); usual = np.median(dt)
    y = np.log(np.maximum(dt, .03) / usual); ok = known[:-1] & known[1:] & (abs(y) < .9)
    L = np.array([10 * np.log10(np.mean(10 ** (rms[int(a * 100):max(int(b * 100), int(a * 100) + 3)] / 10)) + 1e-12) if int(a * 100) + 3 < len(rms) else np.nan for a, b in zip(s[:-1], s[1:])])
    if ok.mean() < .4: return None
    ok &= np.isfinite(L) & (L > np.nanmedian(L) - 25); L = L - np.median(L[ok]); 
    phase = np.zeros(len(G)); quarters = np.zeros(len(G))
    for a, br, _ in metre: m = G >= a - 1e-6; phase[m] = ((G[m] - a - (origin - metre[0][0]) + 1e-6) % br) / br; quarters[m] = br
    return dict(name=name, who=who, kind=kind, may=may, step=step, usual=float(usual), G=G, phase=phase, bar=quarters, y=y.astype(np.float32), loud=np.nan_to_num(L).astype(np.float32), ok=ok,
                notes=n[:, [0, 1, 2, 5]].astype(np.float32), raw=float(np.std(np.log(np.maximum(np.diff(np.interp(G, beats, raw[keep])), .03) / usual)[ok])))

def musicnet(a):
    p, npz, mids, r = a; rows = list(csv.DictReader(open(p))); id = r["id"]
    n = [(float(x["start_beat"]), float(x["end_beat"]), int(x["note"]), int(x["start_time"]) / 44100, int(x["end_time"]) / 44100, int(x["instrument"])) for x in rows]
    mid = glob.glob(f"{mids}/**/{id}_*.mid", recursive=True); m = metres(mid[0]) if mid else [(0, 4., 4)]
    free = "Colbent" not in r["source"]
    g = grid(n, m, npz, id, r["source"] + "/" + r["ensemble"], r["ensemble"], free)
    return g and g | dict(title=f"{r['composer']}: {r['composition']}, {r['movement']}", work=r["composer"] + r["catalog_name"])

def opening(x):
    """metre and upbeat of a MusicXML score"""
    num, den = map(int, re.search(r"<beats>(\d+)</beats>\s*<beat-type>(\d+)", x).groups()); bar = num * 4 / den; d = float(re.search(r"<divisions>(\d+)", x)[1]); tot = 0
    for k, body in re.findall(r"<(note|backup|forward)\b(.*?)</\1>", re.search(r"<measure .*?</measure>", x, re.S)[0], re.S):
        if "<chord" in body or "<grace" in body: continue
        q = re.search(r"<duration>(\d+)", body); q = int(q[1]) / d if q else 0
        if "<voice>1<" in body or "<voice>" not in body: tot += q
    up = tot % bar if tot < bar - .01 else 0
    return [(up - bar if up else 0, bar, num)]

def historic(a):
    """a soloist of the past, matched by align.py; what was not surely found is left out"""
    j, D, cello = a; r = json.load(open(j))
    if r["cost"] > (.52 if r["work"] < 100 else .46 if r["work"] < 1007 else .54) or r["stuck"] > (.1 if r["work"] < 1007 and r["cost"] < .4 else .03): return None
    if r["work"] < 100 and r["cost"] > .52: return None
    n = [(float(x["beat"]), float(x["length"]), int(x["key"]), float(x["start"]), float(x["end"]), 40 if r["work"] < 1007 else 42) for x in csv.DictReader(open(j[:-5] + ".csv"))]
    if r["work"] < 100: m = metres(f"{cello}/../pag/c{r['work']}.mid")
    elif r["work"] < 1007: m = opening(xml(D, r["name"].split()[0]))
    else: import align; m = align.suite(cello, r["work"], r["mov"])[2]
    g = grid(n, m, r["npz"], os.path.basename(j)[:-5], r["who"], "Solo Violin" if r["work"] < 1007 else "Solo Cello", True, r.get("off", 0))
    return g and g | dict(title=f"Bach: BWV {r['work']}, {r['mov']}" if r["work"] > 100 else f"Paganini: Caprice {r['work']}", work=f"BachBWV{r['work']}" if r["work"] > 100 else f"PaganiniCaprice{r['work']}")

def xml(D, name): z = zipfile.ZipFile(glob.glob(f"{D}/scores/*/{name}.mxl")[0]); return z.read([q for q in z.namelist() if q.endswith("xml") and "META" not in q][0]).decode()

def bach(a):
    r, D, npz = a; c = f"{r['collection']}/{r['filename']}.csv"; N = list(csv.DictReader(open(f"{D}/notes/{c}"))); A = list(csv.DictReader(open(f"{D}/alignments/{c}")))
    n = [(int(x["onset"]) / 24, (int(x["offset"]) - int(x["onset"])) / 24, int(x["pitch"]), float(y["start"]), float(y["end"]), 40) for x, y in zip(N, A)]
    g = grid(n, opening(xml(D, r["score_filename"])), npz, r["filename"], r["violinist"], "Solo Violin", r["violinist"] in FREE)
    return g | dict(title=f"Bach: {r['title']}, {r['movement']}", work="Bach" + r["work"]) if g else None

if __name__ == "__main__":
    mn, meta, mids, clone, bc, old, cello, out = sys.argv[1:]; D = clone + "/bach-violin"
    J = [(f"{mn}/{r['id']}.csv", f"{mn}/{r['id']}.npz", mids, r) for r in csv.DictReader(open(meta)) if os.path.exists(f"{mn}/{r['id']}.npz")]; K = [(r, D, f"{bc}/{r['filename']}.npz") for r in csv.DictReader(open(D + "/info.csv")) if os.path.exists(f"{bc}/{r['filename']}.npz")]
    with ProcessPoolExecutor(8) as ex: P = [p for p in [*ex.map(musicnet, J, chunksize=4), *ex.map(bach, K, chunksize=4), *ex.map(historic, [(j, D, cello) for j in sorted(glob.glob(old + "/*.json"))], chunksize=4)] if p]
    pickle.dump(P, open(out, "wb")); print(len(P), "performances,", sum(p["ok"].sum() for p in P), "beats")
    print("soloists on strings:", ", ".join(f"{w} {h/3600:.1f} h" for w, h in sorted(((w, sum(np.exp(p["y"]).sum() * p["usual"] for p in P if p["who"] == w and p["may"])) for w in {p["who"] for p in P if p["may"] and p["kind"] in ("Solo Violin", "Solo Cello")}), key=lambda x: -x[1])))
    by = {}
    for p in P: by.setdefault((p["kind"], p["may"]), []).append(p)
    print(f"{'':32s} pieces  beats  usable  beat s  tempo sd %  (before refining)  loudness sd dB  alike with the beat before")
    for k, v in sorted(by.items(), key=lambda x: -len(x[1])):
        ac = [np.corrcoef(p["y"][:-1][p["ok"][1:] & p["ok"][:-1]], p["y"][1:][p["ok"][1:] & p["ok"][:-1]])[0, 1] for p in v if p["ok"].sum() > 30]
        print(f"{k[0]:24s} {'learn' if k[1] else 'test':6s} {len(v):6d} {sum(len(p['y']) for p in v):7d} {100*np.mean(np.concatenate([p['ok'] for p in v])):5.0f} % {np.median([p['usual'] for p in v]):6.2f} {100*np.median([p['y'][p['ok']].std() for p in v]):8.1f} {100*np.median([p['raw'] for p in v]):14.1f} {np.median([p['loud'][p['ok']].std() for p in v]):16.1f} {np.median(ac):18.2f}")
