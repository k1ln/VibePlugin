"""The anchors, per violin and style, measured exactly as the model is: what two real takes of one note
score against each other (the most to hope for), and what a filtered sawtooth scores (no model at all)."""
import env  # noqa: F401
import collections
import numpy as np
from scipy.signal import butter, lfilter
import data, metric, targets, space
from metric import SR

def saw(r, n):
    t = np.arange(n) / SR
    f = data.hz(r["midi"]) * 2 ** (r["cents"] / 1200)
    x = sum(np.sin(2 * np.pi * f * k * t) / k for k in range(1, int(16000 / f) + 1))
    x *= np.minimum(1, t / 0.05) * np.clip((r["off"] + 0.05 - t) / 0.05, 0, 1)
    b, a = butter(1, 4000 / (SR / 2))
    return lfilter(b, a, x)

def anchors():
    pairs = collections.defaultdict(list)
    for r in targets.load_all():
        take = "" if r["set"] == "B" else r["take"].lower().replace("rr1", "").replace("rr2", "")
        if (r["set"] == "A" and r["take"].lower().startswith("rr")) or (r["set"] == "B"):
            pairs[(r["violin"], r["sid"], r["midi"], r["dyn"], take)].append(r)
    res = collections.defaultdict(list)
    for k, v in pairs.items():
        if len(v) < 2:
            continue
        v = sorted(v, key=lambda r: r["off"])[-2:]
        a, b = targets.real_audio(v[0]), targets.real_audio(v[1])
        n = min(len(a), len(b))  # over the length both have: bow length itself is not scored
        s = saw(v[0], n)
        res[(k[0], k[1])].append((metric.match(a[:n], b[:n]), metric.tone_match(a[:n], b[:n]),
                                  metric.match(a[:n], s), metric.tone_match(a[:n], s)))
    return {k: (len(v), np.median(np.array(v), axis=0)) for k, v in res.items()}

if __name__ == "__main__":
    print("violin style                pairs | take vs take: match tone | sawtooth: match tone")
    for (v, s), (n, m) in sorted(anchors().items()):
        print(f"  {'AB'[v]}    {space.STYLES[s]:20s} {n:4d} |              {m[0]:5.1f} {m[1]:5.1f} |         {m[2]:5.1f} {m[3]:5.1f}")
