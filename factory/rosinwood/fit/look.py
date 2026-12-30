"""Look at the waves: a real performance above, the plugin below, the same notes.   python3 fit/look.py <real> <ours> <real from s> <ours from s> <out.png> [title]"""
import env, sys, numpy as np, matplotlib; matplotlib.use("Agg"); import matplotlib.pyplot as plt, orchestra_check as oc; from scipy.signal import spectrogram
SR = 44100
def draw(real, ours, t0, t1, out, title=""):
    fig, ax = plt.subplots(4, 2, figsize=(17, 14)); 
    for c, (n, x, t) in enumerate((("REAL", real, t0), ("PLUGIN", ours, t1))):
        y = x[int(t * SR):int((t + 4) * SR)].mean(1); y = y / np.sqrt((y ** 2).mean()) * .12; s = np.arange(len(y)) / SR
        ax[0, c].plot(s, y, lw=.3); ax[0, c].set_ylim(-.6, .6); ax[0, c].set_title(n + " " + title + ": 4 seconds")
        ax[1, c].plot(s[:int(.5 * SR)], y[int(1 * SR):int(1.5 * SR)], lw=.5); ax[1, c].set_ylim(-.6, .6); ax[1, c].set_title("half a second")
        ax[2, c].plot(s[:int(.04 * SR)] * 1000, y[int(1.2 * SR):int(1.24 * SR)], lw=.9); ax[2, c].set_ylim(-.6, .6); ax[2, c].set_title("40 ms: the single cycles")
        f, a, S = spectrogram(y, SR, nperseg=2048, noverlap=1700, window="hann"); k = f < 9000; ax[3, c].pcolormesh(a, f[k], 10 * np.log10(S[k] + 1e-12), vmin=-95, vmax=-35, cmap="magma"); ax[3, c].set_title("overtones over time, 0-9 kHz")
    plt.tight_layout(); plt.savefig(out, dpi=62); plt.close()
if __name__ == "__main__": draw(oc.get(sys.argv[1]), oc.get(sys.argv[2]), float(sys.argv[3]), float(sys.argv[4]), sys.argv[5], " ".join(sys.argv[6:]))
