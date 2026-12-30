"""Loudness of a recording: in all every 10 ms, by semitone (24-108) every 20 ms. The audio itself is not kept.
    curl -L https://zenodo.org/records/5120004/files/musicnet.tar.gz | python3 -I measure.py musicnet <out>
    python3 measure.py bach <clone of github.com/salu133445/bach-violin-dataset> <out>
"""
import sys, os, io, csv, subprocess, tarfile, time, numpy as np
from concurrent.futures import ProcessPoolExecutor
SR, H, W = 44100, 882, 4096; f = np.fft.rfftfreq(W, 1 / SR); b = np.round(69 + 12 * np.log2(np.maximum(f, 1) / 440)).astype(int) - 24; use = (b >= 0) & (b < 85)

def curves(x, path):
    w = np.hanning(W); n = (len(x) - W) // H; B = np.zeros((n, 85), np.float32)
    for i in range(0, n, 512):
        k = np.arange(i, min(n, i + 512)); P = np.abs(np.fft.rfft(x[k[:, None] * H + np.arange(W)] * w, axis=1)) ** 2
        for s in range(85): B[i:i + len(k), s] = P[:, (b == s) & use].sum(1)
    m = len(x) // 441; rms = 10 * np.log10((x[:m * 441].reshape(m, 441) ** 2).mean(1) + 1e-12)
    np.savez_compressed(path, bands=(10 * np.log10(B + 1e-9)).astype(np.float16), rms=rms.astype(np.float16)); return path

def wav(data, path):
    from scipy.io import wavfile
    sr, x = wavfile.read(io.BytesIO(data)); assert sr == SR; x = x.astype(np.float32); return curves(x if x.ndim == 1 else x.mean(1), path)

def piece(src, a, d, path):
    raw = subprocess.run(["ffmpeg", "-v", "error", "-ss", str(a), "-t", str(d), "-i", src, "-ac", "1", "-ar", str(SR), "-f", "f32le", "-"], capture_output=True, check=True).stdout
    return curves(np.frombuffer(raw, np.float32), path)

if __name__ == "__main__":
    with ProcessPoolExecutor(4) as ex:
        jobs = []
        if sys.argv[1] == "musicnet":
            t = tarfile.open(fileobj=sys.stdin.buffer, mode="r|gz")
            for m in t:
                if not m.isfile(): continue
                base = os.path.basename(m.name); data = t.extractfile(m).read()
                if base.endswith(".csv"): open(f"{sys.argv[2]}/{base}", "wb").write(data)
                elif base.endswith(".wav"):
                    jobs.append(ex.submit(wav, data, f"{sys.argv[2]}/{base[:-4]}.npz"))
                    while sum(not j.done() for j in jobs) > 6: time.sleep(.2)
        else:
            root, out = sys.argv[2:]; s = lambda x: sum(float(v) * 60 ** i for i, v in enumerate(reversed(x.split(":")))); D = f"{root}/bach-violin"
            for r in csv.DictReader(open(D + "/info.csv")):
                p = f"{D}/audio/{r['collection']}/{r['source_filename']}"
                if os.path.exists(p): jobs.append(ex.submit(piece, p, s(r["start"]), s(r["end"]) - s(r["start"]), f"{out}/{r['filename']}.npz"))
        print(len([j.result() for j in jobs]), "recordings")
