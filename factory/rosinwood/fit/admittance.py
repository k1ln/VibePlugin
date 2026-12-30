"""How much the wood takes from the string, read off real plucks: every overtone's own decay, against its frequency.
    python3 fit/admittance.py            -> fit/admittance.json   (string by string is unknown: the highest it can be played on, as in the engine)
sigma = own loss of the string + z^2 Re Y(f) / (2 M):  Y is what the bridge gives way with (m/s per N)."""
import sys, re, json, subprocess, numpy as np
from pathlib import Path
from concurrent.futures import ProcessPoolExecutor
SR = 44100; A = Path(__file__).resolve().parents[3] / "audio"; OPEN = np.array([55, 62, 69, 76]); RHO = np.array([2.6e-3, 1.35e-3, .72e-3, .39e-3]); TEN = np.array([44., 49., 55., 72.])
NOTE = {"C": 0, "Cs": 1, "Db": 1, "D": 2, "Ds": 3, "Eb": 3, "E": 4, "F": 5, "Fs": 6, "Gb": 6, "G": 7, "Gs": 8, "Ab": 8, "A": 9, "As": 10, "Bb": 10, "B": 11}
def load(f): return np.frombuffer(subprocess.run(["ffmpeg", "-v", "quiet", "-i", str(f), "-f", "f32le", "-ac", "1", "-ar", str(SR), "-"], capture_output=True).stdout, np.float32).astype(float)
def pitch(f):
    n = re.findall(r"(?:^|[_ .-])([A-G](?:s|#|b)?)(-?\d)(?=[_ .-]|$)", Path(f).stem); return None if not n else 12 * (int(n[0][1]) + 1) + NOTE[n[0][0].replace("#", "s")]
def decays(f):
    x = load(f); m = pitch(f)
    if m is None or len(x) < SR // 5: return []
    e = np.convolve(x ** 2, np.ones(220) / 220, "same"); i0 = int(np.argmax(e > .25 * e.max())) + int(.02 * SR); x = x[i0:]
    f0 = 440 * 2 ** ((m - 69) / 12); W = int(max(.03, 5 / f0) * SR); N = 1 << 15; w = np.blackman(W); H = 220; t = np.arange(0, len(x) - W, H)
    if len(t) < 12: return []
    S = 20 * np.log10(np.abs(np.fft.rfft(np.stack([x[a:a + W] * w for a in t]), N)) + 1e-9); fr = np.fft.rfftfreq(N, 1 / SR); floor = np.median(S[-8:], 0); best = None
    c0 = max(np.arange(-60, 61, 4), key=lambda c: sum(S[:6, int(round(k * f0 * 2 ** (c / 1200) * N / SR))].mean() for k in (1, 2, 3))); f0 *= 2 ** (c0 / 1200); out = []
    for k in range(1, 40):
        fk = k * f0 * np.sqrt(1 + 5e-5 * k * k)
        if fk > 7000: break
        j = int(fk * N / SR); d = max(3, int(.02 * fk * N / SR if k < 4 else 20 * N / SR)); y = S[:, j - d:j + d].max(1); fl = np.median(floor[max(0, j - 6 * d):j + 6 * d]); a = int(np.argmax(y[:8])); lim = max(y[a] - 24, fl + 9); b = a
        while b < len(y) and y[b] > lim: b += 1
        if b - a < 7 or y[a] - lim < 9: continue
        tt = np.arange(b - a) * H / SR; p = np.polyfit(tt, y[a:b], 1); r = (y[a:b] - np.polyval(p, tt)).std()
        if p[0] < 0 and r < 2.5: out.append((m, k, fk, -p[0] / 8.686, r))
    return out
if __name__ == "__main__":
    F = [f for f in sorted((A / "Strings_2/violin").glob("*pizz-normal*"))] + sorted((A / "Strings/Solo Violin/Pizz").glob("**/*.*"))
    with ProcessPoolExecutor(8) as ex: R = [(str(f.parent.parent.name) == "Solo Violin", *q) for f, r in zip(F, ex.map(decays, F)) for q in r]
    R = np.array(R, float); print(len(F), "files,", len(R), "overtones"); s = np.array([max(np.where(OPEN <= m + .4)[0], default=0) for m in R[:, 1]]); f0 = 440 * 2 ** ((R[:, 1] - 69) / 12); c = np.sqrt(TEN[s] / RHO[s]); L = c / (2 * f0); z = np.sqrt(TEN[s] * RHO[s]); M = RHO[s] * L / 2; G = z ** 2 / (2 * M)
    E = np.geomspace(190, 6500, 32); print("Hz: decay per s, quartiles | if the wood took it all, Re Y (m/s/N) | n")
    for a, b in zip(E, E[1:]):
        q = (R[:, 3] >= a) & (R[:, 3] < b)
        if q.sum() > 5: print("%5.0f  %5.1f %5.1f %5.1f | %.3f %.3f | A %5.1f B %5.1f | %d" % (np.sqrt(a * b), *np.percentile(R[q, 4], [25, 50, 75]), *np.percentile(R[q, 4] / G[q], [25, 50]), *[np.median(R[q & (R[:, 0] == v), 4]) if (q & (R[:, 0] == v)).any() else np.nan for v in (1, 0)], q.sum()))
    json.dump(np.c_[R, s, G].tolist(), open(Path(__file__).with_name("admittance.json"), "w"))
