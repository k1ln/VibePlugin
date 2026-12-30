"""Hear a piece played by recordings of real single notes (fit/sampled.py), then by the plugin (not a performance: the label says "samples"): same notes, same times, same hall, spoken labels.

    python3 fit/hear.py out.wav from:to[,from:to...] <violin notes.json> <cello notes.json> name=violin.f32,cello.f32 [name=...]
"""
import sys, json, os; os.environ.setdefault("ROOM", "0.35")
import env, numpy as np, sampled, metric, say; from pathlib import Path; sys.path.insert(0, str(Path(__file__).resolve().parent.parent)); import versus
SR = 44100; out, spans, vn, cn, *rest = sys.argv[1:]; spans = [tuple(map(float, s.split(":"))) for s in spans.split(",")]; end = max(b for _, b in spans) + 1
even = lambda x, to: x * 10 ** ((to - metric.lufs(np.stack([x, x], 1))) / 20)
def mix(v, c): n = min(len(v), len(c), int(end * SR)); v, c = even(v[:n], -20), even(c[:n], -25); return versus.hall(np.stack([.95 * v + .65 * c, .65 * v + .95 * c], 1))
takes = [("samples", mix(sampled.play(json.load(open(vn)), "violin", end), sampled.play(json.load(open(cn)), "cello", end)))]
for r in rest: n, f = r.split("="); v, c = f.split(","); takes.append((n, mix(*(np.fromfile(p, np.float32).astype(float) for p in (v, c)))))
o = []
for a, b in spans:
    for n, x in takes: y = x[int(a * SR):int(b * SR)]; o += [say.word(n), versus.fade(versus.even(y)), np.zeros((SR // 2, 2))]
sampled.save(out, np.concatenate(o))
