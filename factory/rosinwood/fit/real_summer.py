"""Vivaldi's Summer, Presto: a real performance, then Rosewood Strings, the same bars, with spoken labels.

    python3 fit/real_summer.py <recording>     -> demo/summer-real-then-plugin.wav and .mp3        HALLS=1: only compare halls
Recording: John Harrison with the Wichita State University Chamber Players (archive.org; not part of this repository): a whole string orchestra against a whole string orchestra.
The plugin plays the notes with the tempo and the loudness of that performance, beat by beat, in a hall like that of the recording.
"""
import sys, os, json, tempfile, subprocess, env, numpy as np; from pathlib import Path; from concurrent.futures import ThreadPoolExecutor; HERE = Path(__file__).resolve().parent; sys.path.insert(0, str(HERE.parent))
import orchestra_check as oc, versus, say, record
SR = 44100; HALL = {"16": 0.86, "17": 0.6, "18": 0.45}
def play(params, warp=None):
    with tempfile.TemporaryDirectory() as d:
        e = dict(os.environ)
        if warp is not None: open(d + "/w", "w").write(json.dumps(warp)); e["WARP"] = d + "/w"
        subprocess.run(["node", str(HERE / "render-midi.mjs"), str(record.MIDI / "vivaldi-summer-presto-orchestra.mid"), d + "/x", "", json.dumps(params), "0", "1e9"], check=True, env=e, stderr=subprocess.DEVNULL); return oc.get_f32(d + "/x")
oc.get_f32 = lambda p: np.fromfile(p, np.float32).reshape(2, -1).T.astype(float)
def level(x, t, w=.4): y = x[max(0, int((t - w / 2) * SR)):int((t + w / 2) * SR)]; return 10 * np.log10((y ** 2).mean() + 1e-9) if len(y) > 999 else np.nan
def smooth(v, s): k = np.arange(-9, 10); g = np.exp(-.5 * (k / s) ** 2); g /= g.sum(); return np.convolve(np.pad(v, 9, mode="reflect", reflect_type="odd"), g, "valid")
def moving(x):
    """how deep the sound dips between one quick note and the next, 1 to 4 kHz: a hall fills it in"""
    F = np.fft.rfft(x.mean(1)); f = np.fft.rfftfreq(len(x), 1 / SR); F[(f < 1000) | (f > 4000)] = 0; e = np.fft.irfft(F, len(x)) ** 2; e = 10 * np.log10(np.convolve(e, np.ones(882) / 882, "same")[::220] + 1e-10); return float(np.median([np.ptp(e[i:i + 40]) for i in range(0, len(e) - 40, 20)]))
if __name__ == "__main__":
    real = oc.get(sys.argv[1]); ours = play(HALL); A, B = oc.spec(ours), oc.spec(real); path, cost = oc.align(oc.chroma(A), oc.chroma(B)); bar = oc.bars(); print("mismatch %.3f" % cost)
    beats = np.array([bar(1 + q / 3) for q in range(3 * 129)]); there = np.interp(beats * SR / oc.HOP, np.arange(len(path)), path) * oc.HOP / SR; there = np.maximum.accumulate(smooth(there, 1.5) + np.arange(len(beats)) * 1e-6)
    a, b = np.array([level(real, t) for t in there]), np.array([level(ours, t) for t in beats]); up = np.nan_to_num(a - b); up = np.clip(smooth(up - np.median(up), 1.5), -8, 8); warp = [[float(p), float(q), float(u)] for p, q, u in zip(beats, there, up)]
    pace = np.diff(there) / np.diff(beats); print("the players' tempo against the score's: %.2f to %.2f, loudness %.0f to %.0f dB" % (*np.percentile(1 / pace, (5, 95)), *np.percentile(up, (5, 95))))
    at = lambda q: float(np.interp(bar(q), beats, there)) if q < 129 else float(there[-1] + 1)
    if os.environ.get("HALLS"):
        G = [{}, {"16": .6}, HALL, {**HALL, "16": .85}]; runs = lambda x: ["%.1f" % moving(x[int(at(p) * SR):int(at(q) * SR)]) for p, q in ((1, 10), (10, 20), (20, 40), (40, 55), (85, 97))]; print("dips real", runs(real))
        with ThreadPoolExecutor(4) as ex:
            for g, x in zip(G, ex.map(lambda g: play(g, warp), G)): print("dips", g, runs(x))
        sys.exit()
    x = play(HALL, warp); out = []
    for p, q in ((1, 10), (10, 20), (20, 40), (40, 55), (119, 129)):
        s, e = at(p) - .05, at(q) - .03
        for w, y in (("real", real), ("plugin", x)): out += [say.word(w), versus.fade(versus.even(y[max(0, int(s * SR)):int(e * SR)])), np.zeros((SR // 2, 2))]
    record.save("summer-real-then-plugin", np.concatenate(out))
    if os.environ.get("SAMPLES"):   # a third voice: the single notes of the section library (fit/sampled_sections.py) at the same times
        import sampled_sections as ss, midi; js = "import('%s').then(m=>{const b=require('fs').readFileSync('%s');console.log(JSON.stringify(m.parseMidi(b.buffer.slice(b.byteOffset,b.byteOffset+b.length)).parts.map(p=>p.notes.map(n=>[n.on,n.off,n.note,n.vel]))))})" % (record.HERE.parents[1] / "docs/gallery/midi.js", record.MIDI / "vivaldi-summer-presto-orchestra.mid")
        N = json.loads(subprocess.run(["node", "-e", js], capture_output=True, check=True).stdout); stop = bar(40); to = lambda t: float(np.interp(t, beats, there)); vel = lambda t, v: float(np.clip(v + np.interp(t, beats, up) / 40, .1, 1)); y = 0
        for i, k in enumerate(("violins", "violins", "violas", "cellos", "basses")): y = y + ss.play([[to(a), to(b), m, vel(a, v)] for a, b, m, v in N[i + 1] if a < stop], k, to(stop) + 1, ss.PAN[k] + (.35 if i == 1 else 0)) * 10 ** (ss.GAIN[k] / 20)
        versus.ROOM = .45; y = versus.hall(y); out = []
        for p, q in ((1, 10), (10, 20), (20, 40)):
            s, e = at(p) - .05, at(q) - .03
            for w, z in (("one", real), ("two", x), ("three", y)): out += [say.word(w), versus.fade(versus.even(z[max(0, int(s * SR)):int(e * SR)])), np.zeros((SR // 2, 2))]
        record.save("summer-one-real-two-plugin-three-samples", np.concatenate(out))
