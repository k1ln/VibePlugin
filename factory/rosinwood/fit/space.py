"""The player's gesture values per style, their bounds and starting points (same order as violin.ts)."""
import numpy as np

STYLES = ["Sustain", "Non vibrato", "Molto vibrato", "Tremolo", "Spiccato", "Staccato", "Martele", "Pizzicato",
          "Snap pizz", "Col legno battuto", "Col legno tratto", "Sul ponticello", "Sul tasto", "Con sordino",
          "Natural harmonic", "Artificial harmonic", "Trill"]

# name, low, high, start, logarithmic
GEST = [
    ("v0", .02, .6, .10, True), ("v1", .08, 1.5, .40, True),
    ("beta0", .03, .22, .12, True), ("beta1", .03, .22, .09, True),
    ("press0", .08, 1.6, .45, True), ("press1", .08, 1.6, .55, True),
    ("attack0", .005, .6, .12, True), ("attack1", .005, .5, .06, True),
    ("accent", .5, 3.0, 1.2, True), ("release", .02, .6, .08, True),
    ("noise0", .0, .8, .08, False), ("noise1", .0, .8, .08, False),
    ("damp0", .3, 25.0, 2.0, True), ("damp2", .01, 4.0, .12, True),
    ("contact", .02, .4, .09, True), ("rate", 3.0, 16.0, 11.0, False),
    ("dmu", .2, 1.2, .6, False), ("tau", .03, 1.5, .2, True),
    ("vdepth", 0.0, 45.0, 14.0, False), ("vrate", 4.0, 7.5, 5.6, False), ("vdelay", 0.0, .8, .18, False),
    ("ppos", .06, .4, .18, False), ("pdur", .3, 12.0, 2.5, True), ("click", 0.0, 1.0, .05, False),
    ("level0", -30.0, 30.0, 0.0, False), ("level1", -30.0, 30.0, 0.0, False),
    ("noisef", 500.0, 9000.0, 2500.0, True), ("jitter", 0.0, .15, .02, False), ("mute", 800.0, 16000.0, 4000.0, True),
    ("damp1", .01, 25.0, .9, True), ("thump", 0.0, 4.0, 0.0, False), ("dpitch", -1.5, 2.0, 0.0, False),
    ("fast", 1.0, 30.0, 6.0, True), ("sloww", 0.02, 0.9, 0.25, True), ("split", 0.0, 12.0, 2.0, False), ("hard", -1.0, 2.5, 0.0, False),
]
NAMES = [g[0] for g in GEST]
NG = len(GEST)

# what differs from the start above, per style
START = {
    "Non vibrato": dict(vdepth=0.0), "Molto vibrato": dict(vdepth=28.0),
    "Tremolo": dict(vdepth=3.0, attack0=.05, attack1=.03),
    "Spiccato": dict(contact=.07, attack0=.012, attack1=.01, accent=1.6, vdepth=0.0, damp0=5.0),
    "Staccato": dict(contact=.14, attack0=.02, attack1=.015, accent=1.6, vdepth=0.0),
    "Martele": dict(contact=.2, attack0=.012, attack1=.008, accent=2.0, vdepth=0.0),
    "Pizzicato": dict(damp0=2.0, damp1=1.0, damp2=.3, thump=.4, vdepth=0.0, attack0=.02), "Snap pizz": dict(damp0=2.0, damp2=.2, pdur=.8, click=.3, vdepth=0.0, attack0=.01),
    "Col legno battuto": dict(damp0=9.0, damp1=4.0, damp2=.5, pdur=.6, click=.4, ppos=.14, thump=.6, contact=.085, rate=11.0, accent=1.2, vdepth=0.0),
    "Col legno tratto": dict(noise0=.5, noise1=.5, press0=.25, press1=.3, vdepth=4.0),
    "Sul ponticello": dict(beta0=.045, beta1=.04, noise0=.2, noise1=.2),
    "Sul tasto": dict(beta0=.19, beta1=.17, press0=.35, press1=.4),
    "Natural harmonic": dict(vdepth=0.0), "Artificial harmonic": dict(vdepth=5.0),
    "Trill": dict(rate=7.0, vdepth=0.0),
}

def start(style):
    v = {g[0]: g[3] for g in GEST}
    v.update(START.get(style, {}))
    return np.array([v[n] for n in NAMES])

def to_unit(x, idx):
    out = []
    for val, i in zip(x, idx):
        _, lo, hi, _, lg = GEST[i]
        out.append(np.log(val / lo) / np.log(hi / lo) if lg else (val - lo) / (hi - lo))
    return np.array(out)

def from_unit(u, idx):
    out = []
    for val, i in zip(np.clip(u, 0, 1), idx):
        _, lo, hi, _, lg = GEST[i]
        out.append(lo * (hi / lo) ** val if lg else lo + val * (hi - lo))
    return np.array(out)
