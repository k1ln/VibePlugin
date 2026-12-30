#!/usr/bin/env python3
"""One real violin alone, then the model with that player's own timing (compare the sound), then the model playing by itself with the network (compare the playing).
    python3 factory/rosinwood/versus3.py <recording> <score.mid> <name> <quarters> <bpm,bpm,...> <quarters a passage>
Recordings and scores as in versus.py; the result goes to demo/, not into the repository. Phrase by phrase, equal loudness, a voice says which is which."""
import sys, json, subprocess
from pathlib import Path
HERE = Path(__file__).resolve().parent; sys.path[:0] = [str(HERE), str(HERE / "fit")]
import env, numpy as np, versus as V, phrases, say, record
rec, mid, name, beats, bpms, size = sys.argv[1:]; V.BEATS, V.BPMS, size = int(beats), tuple(map(int, bpms.split(","))), int(size); SR = V.SR
real, ns, at, cost = V.matched(rec, mid); real = V.hall(real); t0 = ns[0][0] - .1; end = ns[-1][1] + 1.2; pace = (at(V.BEATS) - at(0)) / V.BEATS
ev = sorted([e for a, b, m, v in ns for e in ([a - t0, 1, m, v], [b - t0 - .004, 0, m])], key=lambda e: (e[0], e[1]))
net = json.loads(subprocess.run(["node", str(HERE / "fit/perform.mjs"), mid, str(V.BEATS), str(pace), "0.5"], check=True, capture_output=True, text=True).stdout)
en = sorted([e for _, a, b, m, v in net for e in ([a + .1, 1, m, v], [b + .096, 0, m])], key=lambda e: (e[0], e[1])); last = max(n[2] for n in net)
x, y = phrases.play([dict(events=ev, dur=end - t0, params=V.KNOBS), dict(events=en, dur=last + 1.3, params=V.KNOBS)]); x, y = V.hall(x), V.hall(y)
B = np.array(sorted({round(n[0], 4) for n in net})); T = np.array([min(n[1] for n in net if abs(n[0] - b) < 1e-3) for b in B]); own = lambda b: float(np.interp(b, np.r_[B, V.BEATS], np.r_[T, last])) + .1
out = []; gap = np.zeros((SR // 3, 2))
for q in range(0, V.BEATS, size):
    fin = q + size >= V.BEATS; tail = .5 if fin else -.03; a, b = at(q) - .03, at(min(q + size, V.BEATS)) + tail; c, d = own(q) - .03, own(min(q + size, V.BEATS)) + (1. if fin else -.03)
    cut = lambda z, i, j: V.fade(V.even(z[int(max(i, 0) * SR):int(j * SR)]))
    out += [say.word("real"), cut(real, a, b), gap, say.word("plugin, same timing"), cut(x, a - t0, b - t0), gap, say.word("plugin, network"), cut(y, c, d), np.zeros((SR * 2 // 3, 2))]
z = np.concatenate(out); record.save(name, z * min(1, .97 / abs(z).max())); print(f"mismatch {cost:.3f}, {pace:.2f} s a quarter; length real {at(V.BEATS)-at(0):.1f} s, network {last:.1f} s")
