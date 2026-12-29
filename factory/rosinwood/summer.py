#!/usr/bin/env python3
"""The benchmark piece: the solo violin of Vivaldi's Summer, last movement (Presto), opening to the first G minor close.

Taken from the score in docs/gallery/midi/concert (Mutopia Project, CC BY-SA 4.0); tempo, loudness and touch added here.
    python3 factory/rosinwood/summer.py            # writes docs/gallery/midi/vivaldi-summer-presto.mid
    python3 factory/rosinwood/summer.py --play     # and demo/vivaldi-summer-presto*.wav
"""
import sys, os, random, struct, subprocess
from pathlib import Path
HERE = Path(__file__).resolve().parent; sys.path.insert(0, str(HERE / "fit"))
import midi
OUT = HERE.parents[1] / "docs/gallery/midi/vivaldi-summer-presto.mid"
START, BAR, BARS, BPM = 198240, 1440, 31, 152   # ticks; 480 to a quarter, three quarters to a bar

def line():
    div, tracks = midi.read(HERE.parents[1] / "docs/gallery/midi/concert/vivaldi-the-four-seasons-summer.mid")
    top = {}
    for on, off, m, _ in tracks[1][1]:  # the file folds solo and first violins into one track: the solo is on top
        t = on - START
        if 0 <= t < BARS * BAR and m > top.get(t, 0): top[t] = m
    return top

def notes():
    """(start, end, midi, velocity) in ticks."""
    rng = random.Random(1725); out = []; top = line(); times = sorted(top)
    for t, u in zip(times, times[1:] + [BARS * BAR]):
        bar, at = divmod(t, BAR)
        base = 98 if bar < 4 else 66 if bar < 9 else 84 + 2.2 * min(bar - 9, 10) if bar < 19 else 100 if bar < 28 else 108
        base += 14 if at == 0 else 6 if at % 480 == 0 else 0
        length = min(u - t, 120)                 # sixteenths, a separate stroke each
        if u - t > 480 and at % 480 == 0: length = 300
        shake = rng.gauss(0, 2.5)                # ticks; 1 tick = 0.8 ms
        out.append((max(0, round(t + shake)), round(t + shake + length * .9), top[t], int(max(30, min(124, .88 * base + rng.gauss(0, 4))))))  # .88: a light bow, not a pressed one
    end = BARS * BAR
    out += [(end, end + 1500, 55, 98), (end, end + 1500, 67, 102)]
    return [(a, min(b, next((c[0] for c in out[i + 1:] if c[2] == m and c[0] > a), b)), m, v) for i, (a, b, m, v) in enumerate(out)]

def write(ns):
    def var(n):
        b = [n & 127]
        while n > 127: n >>= 7; b.insert(0, n & 127 | 128)
        return bytes(b)
    name = b"Solo violin"; lead = 240
    ev = [(0, 0, b"\xff\x03" + var(len(name)) + name), (0, 0, b"\xff\x51\x03" + int(6e7 / BPM).to_bytes(3, "big")), (0, 0, b"\xff\x58\x04\x03\x02\x18\x08"),
          (0, 0, b"\xff\x59\x02\xfe\x01"), (0, 0, b"\xc0\x28")]
    for a, b, m, v in ns: ev += [(a + lead, 2, bytes([0x90, m, v])), (b + lead, 1, bytes([0x80, m, 0]))]
    data = b""; last = 0
    for t, _, e in sorted(ev, key=lambda e: e[:2]): data += var(t - last) + e; last = t
    data += var(960) + b"\xff\x2f\x00"
    OUT.write_bytes(b"MThd" + struct.pack(">IHHH", 6, 0, 1, 480) + b"MTrk" + struct.pack(">I", len(data)) + data)

def play(ns, name, wasm=None, params=None):
    import wave, numpy as np, phrases
    s = 60 / BPM / 480; ev = []
    for a, b, m, v in ns: ev += [[.1 + a * s, 1, m, v / 127], [.1 + b * s, 0, m]]
    x = phrases.play([dict(events=ev, dur=.1 + max(b for _, b, _, _ in ns) * s + 2, params=params or {})], wasm)[0]
    x = x * .08 / np.sqrt((x ** 2).mean()); peak = abs(x).max(); x = np.clip(x, -.99, .99)
    with wave.open(str(HERE / "demo" / (name + ".wav")), "wb") as w:
        w.setnchannels(2); w.setsampwidth(2); w.setframerate(44100); w.writeframes((x * 32767).astype("<i2").tobytes())
    print(f"demo/{name}.wav  {len(x) / 44100:.0f} s, peak {peak:.2f}")
    return x

if __name__ == "__main__":
    ns = notes(); write(ns); print(f"{OUT.name}: {len(ns)} notes, {max(b for _, b, _, _ in ns) * 60 / BPM / 480:.0f} s")
    if "--play" in sys.argv:
        play(ns, "vivaldi-summer-presto")
