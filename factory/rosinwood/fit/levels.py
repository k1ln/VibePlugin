"""Loudness normalisation of the instrument: every style of both violins is equally loud at forte
(K-weighted, BS.1770), and piano lies below it by the range the recordings themselves show.
The match score ignores level, so this changes nothing there."""
import env  # noqa: F401
import json, collections
import numpy as np
from multiprocessing import Pool
import metric, targets, tables, space
from data import CACHE

FORTE_LUFS = -26.0
PIANO, FORTE = 0.25, 0.85     # the velocities calibrated
R = None

def recorded_range():
    """dB between soft and loud takes of the same pitch, median, for ordinary bowing and plucking."""
    out = {}
    for name in ("Sustain", "Pizzicato"):
        sid = space.STYLES.index(name)
        by = collections.defaultdict(lambda: collections.defaultdict(list))
        for r in targets.load_all():
            if r["sid"] == sid:
                by[(r["violin"], r["midi"])]["soft" if r["vel"] <= 0.35 else "loud" if r["vel"] >= 0.8 else "mid"].append(r["lufs"])
        d = [np.median(v["loud"]) - np.median(v["soft"]) for v in by.values() if v["soft"] and v["loud"]]
        out[name] = float(np.median(d))
    return out

def loudness(args):
    global R
    from renderer import Renderer
    R = R or Renderer()
    violin, sid, vel, gest = args
    held = space.STYLES[sid] not in ("Pizzicato", "Snap pizz", "Col legno battuto", "Spiccato", "Staccato", "Martele")
    out = []
    # the whole range, since the wood makes some notes much louder than their neighbours; harmonics where they lie
    notes = (76, 79, 81, 83, 86, 88, 91) if "harmonic" in space.STYLES[sid] else range(55, 92, 3)
    for midi in notes:
        x = R.render(style=sid, violin=violin, midi=midi, vel=vel, off=1.6 if held else 0.5, dur=1.8 if held else 0.9, gesture=gest, stereo=True)
        out.append((metric.lufs(x), float(np.abs(x).max())))
    return float(np.median([l for l, _ in out])), max(p for _, p in out)

if __name__ == "__main__":
    model = tables.read()
    i0, i1 = space.NAMES.index("level0"), space.NAMES.index("level1")
    span = recorded_range()
    print("recorded piano-to-forte range, dB:", {k: round(v, 1) for k, v in span.items()})
    keys = [(v, s) for v in (0, 1) for s in range(len(space.STYLES))]
    with Pool(12) as pool:
        jobs = [(v, s, vel, {i0: 0.0, i1: 0.0}) for v, s in keys for vel in (PIANO, FORTE)]
        now = pool.map(loudness, jobs)
        for k, (v, s) in enumerate(keys):
            name = space.STYLES[s]
            rng = span["Pizzicato" if name in ("Pizzicato", "Snap pizz", "Col legno battuto") else "Sustain"]
            need_p = FORTE_LUFS - rng - now[2 * k][0]
            need_f = FORTE_LUFS - now[2 * k + 1][0]
            # the trim runs linearly from level0 (dynamic 0) to level1 (dynamic 1)
            l0, l1 = np.linalg.solve([[1 - PIANO, PIANO], [1 - FORTE, FORTE]], [need_p, need_f])
            model["gestures"][v][s][i0] = float(np.clip(l0, -45, 45))
            model["gestures"][v][s][i1] = float(np.clip(l1, -45, 45))
        check = pool.map(loudness, [(v, s, vel, None) if False else (v, s, vel, {i0: model["gestures"][v][s][i0], i1: model["gestures"][v][s][i1]})
                                    for v, s in keys for vel in (PIANO, FORTE)])
        # a sharp pluck or strike can reach the loudness only with peaks too high: bring such a style down, both
        # ends alike. A peak that was soft-clipped hides its true height, so repeat until none is left.
        for _ in range(12):
            over = [(k, v, s) for k, (v, s) in enumerate(keys) if check[2 * k + 1][1] > 0.52]
            if not over:
                break
            for k, v, s in over:
                cut = min(-1.0, 20 * np.log10(0.5 / check[2 * k + 1][1]) - (6.0 if check[2 * k + 1][1] > 0.9 else 0.0))
                model["gestures"][v][s][i0] += cut; model["gestures"][v][s][i1] += cut
            again = pool.map(loudness, [(v, s, FORTE, {i0: model["gestures"][v][s][i0], i1: model["gestures"][v][s][i1]}) for _, v, s in over])
            for (k, _, _), c in zip(over, again):
                check[2 * k + 1] = c
    tables.MODEL.write_text(json.dumps(model))
    tables.write(model)
    f = np.array([c[0] for c in check[1::2]]); p = np.array([c[0] for c in check[0::2]])
    print(f"forte: {f.mean():.1f} LUFS, spread {f.std():.1f}; piano: {p.mean():.1f} LUFS, spread {p.std():.1f}")
    print("highest peak at forte: %.2f" % max(c[1] for c in check[1::2]))
