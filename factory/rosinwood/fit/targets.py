"""Which recording teaches which style of which violin, and how to ask the model to play the same."""
import json, functools
import numpy as np
import data, metric, space
from data import CACHE, SR

S = {n: i for i, n in enumerate(space.STYLES)}
STYLE_OF = {
    "A": {"sus": "Sustain", "trem": "Tremolo", "spic": "Spiccato", "pizz": "Pizzicato"},
    "B": {"arco-normal": "Sustain", "non-vibrato": "Non vibrato", "molto-vibrato": "Molto vibrato",
          "arco-tremolo": "Tremolo", "arco-spiccato": "Spiccato", "arco-staccato": "Staccato",
          "arco-martele": "Martele", "pizz-normal": "Pizzicato", "snap-pizz": "Snap pizz",
          "arco-col-legno-battuto": "Col legno battuto", "arco-col-legno-tratto": "Col legno tratto",
          "arco-sul-ponticello": "Sul ponticello", "arco-sul-tasto": "Sul tasto", "con-sord": "Con sordino",
          "natural-harmonic": "Natural harmonic", "artificial-harmonic": "Artificial harmonic",
          "arco-major-trill": "Trill"},
}
VEL = {"pianissimo": .1, "piano": .3, "mezzo-piano": .45, "mezzo-forte": .6, "forte": .8, "fortissimo": .95,
       "p": .25, "f": .85, "mf": .6, "mp": .45, "v1": .3, "v2": .85}
MAXLEN = 2.5  # seconds compared: the start and enough of the held note

def load_all():
    recs = json.loads((CACHE / "survey.json").read_text())
    out = []
    for r in recs:
        style = STYLE_OF[r["set"]].get(r["style"])
        if style is None or r["dyn"] not in VEL or not 55 <= r["midi"] <= 108:
            continue
        noisy = style in ("Col legno battuto", "Col legno tratto", "Snap pizz", "Trill", "Tremolo", "Sul ponticello")
        if r["aper"] > (0.6 if noisy else 0.2):
            continue
        r = dict(r, violin="AB".index(r["set"]), sid=S[style], vel=VEL[r["dyn"]])
        # every fourth pitch is never used for fitting: it shows whether the model generalises
        r["held"] = r["midi"] % 4 == 2
        out.append(r)
    return out

@functools.lru_cache(maxsize=None)
def _decoded(path, seg, n):
    r = dict(path=path)
    if seg:
        r["seg"] = seg
    return data.audio(r, stereo=True)[:n]

# plucked and struck notes are aligned on the blow itself, not on a finger or bow hair touching before it
STRUCK = tuple(space.STYLES.index(s) for s in ("Pizzicato", "Snap pizz", "Col legno battuto"))

def onset(x, sid):
    return data.trim(x, -20.0) if sid in STRUCK else x

def real_audio(r):
    x = _decoded(r["path"], tuple(r.get("seg", ())), int(min(r["off"] + 0.25, MAXLEN) * SR))
    return onset(x, r["sid"])

@functools.lru_cache(maxsize=None)
def _hiss(path):
    """The recording's background noise per mel band: its quietest tenth of a second, if it has a
    really quiet one (35 dB under the loudest); otherwise none is assumed."""
    x = data.load(path, stereo=True)
    S = metric.mel_power(x)
    total = np.convolve(S.sum(1), np.ones(9) / 9, mode="valid")
    i = int(np.argmin(total))
    if total[i] > total.max() * 10 ** (-3.5):
        return None
    return S[i: i + 9].mean(0)

def hiss(r):
    return _hiss(r["path"])

def play(renderer, r, **kw):
    """The model playing what the recording plays, cut at its onset the same way."""
    j = job(r)
    j["dur"] += 0.15
    return onset(data.trim(renderer.render(**j, **kw)), r["sid"])[: len(real_audio(r))]

def job(r):
    n = min(r["off"] + 0.25, MAXLEN)
    j = dict(style=r["sid"], violin=r["violin"], midi=r["midi"] + r["cents"] / 100, vel=r["vel"],
             off=r["off"] if r["off"] + 0.25 <= MAXLEN else MAXLEN + 1, dur=n,
             # output level far down, so no fit can use the output soft-clipper as part of the instrument
             params={14: 0.0}, recorded=True, stereo=r["violin"] == 0)
    # play it with the vibrato that was played, where the note is long enough to tell
    if r["off"] > 1.2 and r["sid"] not in (S["Trill"], S["Tremolo"]):
        j["vib"] = [min(r["vdepth"], 45.0), r["vrate"], -1]
    return j

def spread(recs, n):
    """n recordings spread evenly over pitch and dynamic."""
    recs = sorted(recs, key=lambda r: (r["vel"], r["midi"], r["take"]))
    if len(recs) <= n:
        return recs
    return [recs[int(i)] for i in np.linspace(0, len(recs) - 1, n)]
