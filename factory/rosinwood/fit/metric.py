"""Loudness normalisation and the match score. Fixed before any fitting.

Both signals are brought to the same K-weighted loudness (ITU-R BS.1770, gated) first.
Each is then turned into a loudness pattern: 64 mel bands, 2048-point frames, magnitude^0.6
(Stevens' law: perceived loudness grows about as intensity^0.3).

    match = 100 * (1 - sum|real - model| / sum(real + model))

100 = identical loudness pattern in every band and frame; 0 = nothing in common.
The score means little on its own, so every report sets it between two anchors measured
the same way: two different real takes of the same note (the most a model can hope for)
and a plain filtered sawtooth (what no modelling at all scores).
"""
import numpy as np
from scipy.signal import lfilter

SR = 44100
NFFT, HOP, NMEL = 2048, 512, 64
TARGET_LUFS = -23.0

def _k_coeffs(sr):
    # BS.1770 pre-filter (high shelf) and RLB high-pass, derived for any sample rate
    f0, G, Q = 1681.9744509555319, 3.999843853973347, 0.7071752369554196
    K = np.tan(np.pi * f0 / sr); Vh = 10 ** (G / 20); Vb = Vh ** 0.4996667741545416
    a0 = 1 + K / Q + K * K
    b1 = [(Vh + Vb * K / Q + K * K) / a0, 2 * (K * K - Vh) / a0, (Vh - Vb * K / Q + K * K) / a0]
    a1 = [1, 2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0]
    f0, Q = 38.13547087602444, 0.5003270373238773
    K = np.tan(np.pi * f0 / sr); a0 = 1 + K / Q + K * K
    b2 = [1.0, -2.0, 1.0]
    a2 = [1, 2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0]
    return b1, a1, b2, a2

def lufs(x, sr=SR):
    b1, a1, b2, a2 = _k_coeffs(sr)
    y = lfilter(b2, a2, lfilter(b1, a1, x, axis=0), axis=0)
    win, hop = int(0.4 * sr), int(0.1 * sr)
    if len(y) < win:
        z = np.array([np.mean(y ** 2)])
    else:
        z = np.array([np.mean(y[i:i + win] ** 2) for i in range(0, len(y) - win + 1, hop)])
    db = -0.691 + 10 * np.log10(z + 1e-20)
    keep = db > -70
    if not keep.any():
        return -70.0
    gate = -0.691 + 10 * np.log10(z[keep].mean()) - 10
    keep &= db > gate
    return float(-0.691 + 10 * np.log10(z[keep].mean()))

def gain_to(x, target=TARGET_LUFS):
    """The factor that brings x to the target loudness, whatever level it arrives at: the gate's absolute
    floor (-70 LUFS) is applied to the peak-scaled signal, so a very quiet take is measured like any other."""
    peak = np.abs(x).max() + 1e-20
    return 10 ** ((target - lufs(x / peak)) / 20) / peak

def normalise(x, target=TARGET_LUFS):
    return x * gain_to(x, target)

def _mel_matrix():
    mel = lambda f: 2595 * np.log10(1 + f / 700)
    imel = lambda m: 700 * (10 ** (m / 2595) - 1)
    pts = imel(np.linspace(mel(80.0), mel(16000.0), NMEL + 2))
    f = np.fft.rfftfreq(NFFT, 1 / SR)
    M = np.zeros((NMEL, len(f)))
    for i in range(NMEL):
        lo, c, hi = pts[i:i + 3]
        M[i] = np.maximum(0, np.minimum((f - lo) / (c - lo), (hi - f) / (hi - c)))
    return M

MEL = _mel_matrix()
MEL_HZ = 700 * (10 ** (np.linspace(2595 * np.log10(1 + 80 / 700), 2595 * np.log10(1 + 16000 / 700), NMEL + 2) / 2595) - 1)
MEL_HZ = MEL_HZ[1:-1]
WIN = np.hanning(NFFT)

def mel_power(x):
    """Mel band power per frame. Stereo (n, 2): the average of the two channels' power. (Adding the channels
    first would cancel parts of a wide recording, several dB on some harmonics.)"""
    if x.ndim == 2:
        return (mel_power(x[:, 0]) + mel_power(x[:, 1])) / 2
    pad = np.pad(x, (NFFT // 2, NFFT))
    n = 1 + len(x) // HOP
    idx = np.arange(NFFT)[None, :] + HOP * np.arange(n)[:, None]
    S = np.abs(np.fft.rfft(pad[idx] * WIN, axis=1)) ** 2
    return S @ MEL.T

def pattern(x):
    """Loudness pattern (frames x bands) of an already loudness-normalised signal."""
    return mel_power(x) ** 0.3

def patterns(real, model, hiss=None):
    """hiss: mel power of the recording's own background noise (in the recording's level). Given, the model
    is heard through the same noise, as if it had been recorded in that room with that microphone."""
    g = gain_to(real)
    a = mel_power(real * g)
    b = mel_power(normalise(model))
    if hiss is not None:
        b = b + hiss * g * g
    return a ** 0.3, b ** 0.3

def match(real, model, hiss=None):
    """Score of two signals (any level). The model may be a few frames early or late."""
    a, b = patterns(real, model, hiss)
    n = max(len(a), len(b))
    a = np.pad(a, ((0, n - len(a)), (0, 0))); b = np.pad(b, ((0, n - len(b)), (0, 0)))
    best = 0.0
    for lag in range(-3, 4):
        bb = np.roll(b, lag, axis=0)
        if lag > 0: bb[:lag] = 0
        if lag < 0: bb[lag:] = 0
        best = max(best, 100 * (1 - np.abs(a - bb).sum() / (a + bb).sum()))
    return float(best)

def tone_match(real, model, hiss=None):
    """The same score on the average spectrum only: tone colour without timing or vibrato."""
    a, b = patterns(real, model, hiss)
    a, b = (a ** (1 / 0.3)).mean(0) ** 0.3, (b ** (1 / 0.3)).mean(0) ** 0.3
    return float(100 * (1 - np.abs(a - b).sum() / (a + b).sum()))
