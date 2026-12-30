#!/usr/bin/env python3
"""Recordings of Rosewood Strings for listening, into demo/ (not part of the repository).

    python3 factory/rosinwood/record.py [vivaldi] [tartini] [tartini1798] [summer] [whole] [air] [boatman] [bonny] [guard] [purcell]               # the whole pieces, .wav and .mp3
    python3 factory/rosinwood/record.py compare <orchestra recording>         # passage by passage; a voice says "real" or "plugin"
"""
import sys, subprocess, wave, tempfile, os
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
HERE = Path(__file__).resolve().parent; sys.path[:0] = [str(HERE / "fit")]
import env, numpy as np, metric
SR = 44100; MIDI = HERE.parents[1] / "docs/gallery/midi"
HUMAN = {"tartini1798": "0.5", "tartini": "0.3", "whole": "0.3", "air": "0.5", "boatman": "0.5", "bonny": "0.5", "guard": "0.3"}  # the human touch (docs/gallery/human.js), 0-1
KNOBS = {"summer": '{"16":0.8,"17":0.6}', "air": '{"5":0.25,"10":-0.4,"16":0.94,"17":0.72,"18":0.6}', "boatman": '{"5":0.25,"16":0.88,"17":0.68,"18":0.6}', "bonny": '{"5":0.25,"16":0.85,"17":0.65,"18":0.6}'}  # {piece: '{"parameter index": value}'} where a piece wants other settings than the defaults
LOUD = {"air": -23}  # LUFS, where a piece should be quieter than the others (-18)
PIECES = {"vivaldi": ("vivaldi-summer-presto-orchestra", "vivaldi-summer-presto-orchestra.mid", ""),
          "tartini": ("tartini-devils-trill", "tartini-devils-trill-rosewood.mid", ""),
          "tartini1798": ("tartini-devils-trill-1798", "tartini-devils-trill-1798.mid", ""),
          "summer": ("vivaldi-summer-highlight", str(HERE / "demo/vivaldi-summer-highlight.mid"), ""),   # made by summer_highlight.py
          "whole": ("vivaldi-summer-whole", "vivaldi-summer-rosewood.mid", ""),   # made by summer_whole.py
          "air": ("bach-air", "bach-air-rosewood.mid", ""),   # made by air.py
          "boatman": ("folk-the-boatman", "folk-the-boatman.mid", ""), "bonny": ("folk-bonny-at-morn", "folk-bonny-at-morn.mid", ""),   # made by folk.py
          "guard": ("folk-the-guard-came-running", "folk-the-guard-came-running.mid", ""),
          "purcell": ("purcell-pavane-chaconne", str(HERE / "demo/purcell-pavane-chaconne.mid"), "")}   # made by purcell.py, not in the repository

def render(piece):
    with tempfile.TemporaryDirectory() as d:
        _, mid, names = PIECES[piece]
        subprocess.run(["node", str(HERE / "fit/render-midi.mjs"), str(MIDI / mid), d + "/x", "", KNOBS.get(piece, ""), "0", "1e9", names, HUMAN.get(piece, "0")], check=True)
        return np.fromfile(d + "/x", np.float32).reshape(2, -1).T.astype(float)

def save(name, x, lufs=None):
    if lufs is not None: x = x * min(10 ** ((lufs - metric.lufs(x)) / 20), .97 / abs(x).max())
    p = HERE / "demo" / name
    with wave.open(str(p) + ".wav", "wb") as w: w.setnchannels(2); w.setsampwidth(2); w.setframerate(SR); w.writeframes((np.clip(x, -.99, .99) * 32767).astype("<i2").tobytes())
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(p) + ".wav", "-b:a", "256k", str(p) + ".mp3"], check=True)
    print(f"demo/{name}.wav and .mp3  {len(x) // SR // 60}:{len(x) // SR % 60:02d}, peak {abs(x).max():.2f}, {metric.lufs(x):.1f} LUFS")

def compare(recording):
    import orchestra_check as oc, say
    a, b = render("vivaldi"), oc.get(recording); A, B = oc.spec(a), oc.spec(b); path, _ = oc.align(oc.chroma(A), oc.chroma(B)); at = oc.bars(); out = []
    even = lambda x: x * 10 ** ((-20 - metric.lufs(x)) / 20)
    def fade(x): n = 1300; x = x.copy(); r = np.linspace(0, 1, n)[:, None]; x[:n] *= r; x[-n:] *= r[::-1]; return x
    for p, q in ((1, 9), (10, 19), (20, 28), (40, 49), (55, 63), (74, 84), (97, 108), (116, 130)):
        i, j = at(p), at(q + 1) + (1.5 if q == 130 else 0); f = lambda t: int(path[min(len(path) - 1, int(t * SR / oc.HOP))]) * oc.HOP
        r = b[f(i):f(at(q + 1)) + (int(1.5 * SR) if q == 130 else 0)]
        out += [say.word("real"), fade(even(r)), np.zeros((SR // 3, 2)), say.word("plugin"), fade(even(a[int(i * SR):int(j * SR)])), np.zeros((SR * 2 // 3, 2))]
    x = np.concatenate(out); save("vivaldi-orchestra-real-then-plugin", x * min(1, .97 / abs(x).max()))

if __name__ == "__main__":
    if sys.argv[1:2] == ["compare"]: compare(sys.argv[2])
    else:
        with ThreadPoolExecutor(2) as ex: list(ex.map(lambda p: save(PIECES[p][0], render(p), LOUD.get(p, -18)), sys.argv[1:] or [p for p in PIECES if (MIDI / PIECES[p][1]).exists()]))
