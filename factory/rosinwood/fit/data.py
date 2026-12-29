"""Sample index and audio analysis for the violin recordings in audio/.

Two recorded violins are used (the audio itself is never copied into the plugin):
  A = audio/Strings/Solo Violin   (44.1 kHz WAV: arco vibrato, tremolo, spiccato, pizzicato)
  B = audio/Strings_2/violin      (MP3, many playing techniques, one note per file)
"""
import os, re, subprocess
from pathlib import Path
import numpy as np

SR = 44100
ROOT = Path(__file__).resolve().parents[3]
CACHE = Path(os.environ.get("ROSINWOOD_CACHE", ROOT / "factory/rosinwood/fit/.cache"))
NOTE = {"C": 0, "Cs": 1, "D": 2, "Ds": 3, "E": 4, "F": 5, "Fs": 6, "G": 7, "Gs": 8, "A": 9, "As": 10, "B": 11}

def midi_of(name):
    m = re.fullmatch(r"([A-G]s?)(\d)", name)
    return 12 * (int(m.group(2)) + 1) + NOTE[m.group(1)]

def hz(m):
    return 440.0 * 2 ** ((m - 69) / 12)

def load(path, sr=SR, stereo=False):
    """Mono (n,), or with stereo the two channels (n, 2) if the file has two different ones."""
    out = subprocess.run(["ffmpeg", "-v", "quiet", "-i", str(path), "-f", "f32le", "-ac", "2" if stereo else "1", "-ar", str(sr), "-"],
                         capture_output=True, check=True).stdout
    x = np.frombuffer(out, np.float32).astype(np.float64)
    if not stereo:
        return x
    x = x.reshape(-1, 2)
    return x[:, 0] if np.abs(x[:, 0] - x[:, 1]).max() < 1e-4 else x

def index():
    """Every usable recording as a dict: set, style, midi (as named), dyn, take, path."""
    out = []
    a = ROOT / "audio/Strings/Solo Violin"
    for folder, style in (("Arco Vib", "sus"), ("Trem", "trem"), ("spic", "spic"), ("Pizz", "pizz")):
        for p in sorted((a / folder).glob("*.wav")):
            parts = p.stem.split("_")[2:]
            # the Trem and spic folders count octaves one lower: their "A2" sounds A3 (220 Hz)
            midi = midi_of(parts[0]) + (12 if style in ("trem", "spic") else 0)
            out.append(dict(set="A", style=style, midi=midi, dyn=parts[1],
                            take=parts[2] if len(parts) > 2 else "rr1", path=str(p)))
    for p in sorted((ROOT / "audio/Strings_2/violin").glob("*.mp3")):
        _, note, length, dyn, style = p.stem.split("_", 4)
        rec = dict(set="B", style=style, midi=midi_of(note), dyn=dyn, take=length, path=str(p))
        if length == "phrase" and style in STROKES:
            # several repeated strokes of one note: each is its own reference
            for k, seg in enumerate(strokes(load(p))[:2]):
                out.append(dict(rec, take=f"stroke{k}", seg=seg))
        elif length != "phrase" or style in ("arco-tremolo", "arco-major-trill"):
            out.append(rec)
    return out

STROKES = ("arco-spiccato", "arco-staccato", "arco-martele")

def strokes(x):
    """(start, end) samples of the separate bow strokes in a phrase."""
    e = envelope(x, 256, 1024)
    th = e.max() * 0.2
    on = []
    for i in range(1, len(e)):
        if e[i] > th and e[i - 1] <= th and (not on or (i - on[-1]) * 256 > 0.15 * SR):
            on.append(i)
    edges = [max(0, i * 256 - 1024) for i in on] + [len(x)]
    return [(a, b) for a, b in zip(edges[:-1], edges[1:]) if b - a > 0.1 * SR]

def audio(rec, stereo=False):
    """The recording (or the stroke cut from it), silence trimmed."""
    x = load(rec["path"], stereo=stereo)
    if "seg" in rec:
        x = x[rec["seg"][0]: rec["seg"][1]]
    return trim(x)

# ---- analysis ------------------------------------------------------------

def envelope(x, hop=256, win=1024):
    n = max(1, (len(x) - win) // hop + 1)
    power = x * x if x.ndim == 1 else (x * x).mean(1)
    c = np.concatenate([[0.0], np.cumsum(np.pad(power, (0, max(0, win - len(x)))))])
    i = np.arange(n) * hop
    return np.sqrt((c[i + win] - c[i]) / win)

def trim(x, db=-30.0):
    """Cut leading silence (and trailing below -55 dB of the peak envelope)."""
    e = envelope(x, 64, 256)
    peak = e.max() + 1e-12
    on = np.argmax(e > peak * 10 ** (db / 20))
    off = len(e) - np.argmax(e[::-1] > peak * 10 ** (-55 / 20))
    return x[max(0, on * 64 - 64): off * 64 + 256]

def f0_track(x, guess, sr=SR, hop=256, win=2048):
    """YIN pitch track searched within +-1.5 semitones of guess. Returns (Hz, aperiodicity) per hop."""
    lo, hi = int(sr / (guess * 2 ** (1.5 / 12))), int(sr / (guess * 2 ** (-1.5 / 12))) + 2
    w = max(win, hi * 3)
    pad = np.pad(x, (0, w + hi))
    n = max(1, (len(x) - w // 2) // hop)
    f = np.zeros(n); ap = np.ones(n)
    nfft = 1 << int(np.ceil(np.log2(w + hi + 1)))
    for k in range(n):
        s = pad[k * hop: k * hop + w + hi]
        a = s[:w]
        r = np.fft.irfft(np.conj(np.fft.rfft(a, 2 * nfft)) * np.fft.rfft(s, 2 * nfft))[:hi + 1]
        c = np.concatenate([[0.0], np.cumsum(s * s)])
        d = c[w] + (c[np.arange(hi + 1) + w] - c[np.arange(hi + 1)]) - 2 * r
        d[0] = 0
        cm = d[1:] * np.arange(1, hi + 1) / (np.cumsum(d[1:]) + 1e-20)
        cm = np.concatenate([[1.0], cm])
        seg = cm[lo:hi]
        i = lo + int(np.argmin(seg))
        if 0 < i < hi:
            y0, y1, y2 = cm[i - 1], cm[i], cm[i + 1]
            den = y0 - 2 * y1 + y2
            i2 = i + (0.5 * (y0 - y2) / den if abs(den) > 1e-12 else 0.0)
        else:
            i2 = i
        f[k] = sr / max(i2, 1); ap[k] = cm[i]
    return f, ap

def analyse(rec):
    """Performance facts of one recording: what a player would need to be told to repeat it."""
    x = audio(rec)
    e = envelope(x)
    peak = e.max() + 1e-12
    midi = rec["midi"]
    f, ap = f0_track(x, hz(midi))
    env_at = np.interp(np.arange(len(f)) * 256 + 1024, np.arange(len(e)) * 256 + 512, e)
    good = (ap < 0.25) & (env_at > peak * 0.1)
    cents = 1200 * np.log2(f / hz(midi))
    offset = float(np.median(cents[good])) if good.sum() > 3 else 0.0
    # vibrato: the strongest 3.5..8.5 Hz wobble of the pitch in the held part
    vrate, vdepth, vdelay = 5.5, 0.0, 0.2
    idx = np.flatnonzero(good)
    if len(idx) > 100:
        c = np.interp(np.arange(idx[0], idx[-1] + 1), idx, cents[idx])
        fr = SR / 256
        n = 1 << int(np.ceil(np.log2(len(c) * 4)))
        spec = np.fft.rfft(c - c.mean(), n)
        fq = np.fft.rfftfreq(n, 1 / fr)
        band = (fq >= 3.5) & (fq <= 8.5)
        vrate = float(fq[band][np.argmax(np.abs(spec[band]))])
        # a player's vibrato drifts in speed, so take everything in the band, not one line of it
        wave = np.fft.irfft(np.where(band, spec, 0), n)[: len(c)]
        vdepth = float(np.sqrt(2) * np.sqrt(np.mean(wave[20: -20] ** 2)))  # cents, peak
    # attack: time from 10 % to 80 % of the early peak
    early = e[: int(1.5 * SR / 256) + 1]
    t10 = np.argmax(early > 0.1 * early.max()) * 256 / SR
    t80 = np.argmax(early > 0.8 * early.max()) * 256 / SR
    # release: where the level last falls below -12 dB of the held level
    held = float(np.percentile(e, 75))
    above = np.flatnonzero(e > held * 0.25)
    off = float((above[-1] * 256 + 512) / SR) if len(above) else len(x) / SR
    rms = float(np.sqrt(np.mean(x[: int(off * SR) + 1] ** 2)))
    from metric import lufs
    return dict(rec, midi=midi, cents=offset, lufs=lufs(x), vrate=vrate, vdepth=vdepth, attack=float(t80 - t10),
                off=off, dur=len(x) / SR, rms=rms, aper=float(np.median(ap[good])) if good.any() else 1.0)
