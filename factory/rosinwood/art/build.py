"""Draw the panel's wood and roses and write them into a gui, between its /*art*/ marks. Everything is computed here, nothing is a photo.
    python3 factory/rosinwood/art/build.py [gui-strings.html]
"""
import sys, re, io, base64, math
from pathlib import Path
import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter as blur

def wood(W=1100, H=1880, seed=11):
    """Rosewood as a cabinet maker would draw it: two mirrored leaves of veneer, long dark lines that swell round a few quiet figures."""
    rng = np.random.default_rng(seed); w = W // 2
    y, x = np.mgrid[0:H, 0:w].astype(float)
    def noise(sy, sx, mode="nearest"): n = blur(rng.standard_normal((H, w)), (sy, sx), mode=mode); return n / n.std()
    f = x / w * 9 + .75 * noise(420, 90) + .10 * noise(120, 30)                                  # rings cut lengthways
    for cy, cx, r, a in ((360, 385, 120, 3.6), (1080, 330, 150, 4.2)):                           # the figures the lines flow round
        f += a * np.exp(-(((x - cx) / (r * .8)) ** 2 + ((y - cy) / (r * 2.6)) ** 2) ** .8)
    f += .018 * noise(30, 3)
    edge = lambda q: np.where(q < .82, q / .82, (1 - q) / .18)                                   # a ring darkens slowly and ends sharply
    t = .74 - .40 * edge(f % 1) ** 3 - .20 * edge((f * 3.3 + .4) % 1) ** 4 - .10 * edge((f * 9.1) % 1) ** 2
    t += .05 * noise(200, 60) + .022 * noise(40, .7)
    pore = noise(9, .55); t -= .10 * np.clip(pore - 1.7, 0, 1)                                   # short dark pores along the grain
    t = np.hstack([t, t[:, ::-1]]); t = np.clip(t, 0, 1)[..., None]
    dark, mid, light = (np.array(c) / 255 for c in ((8, 4, 3), (27, 13, 9), (52, 27, 18)))
    rgb = np.where(t < .5, dark + (mid - dark) * t * 2, mid + (light - mid) * (t * 2 - 1))
    b = io.BytesIO(); Image.fromarray((rgb * 255).astype(np.uint8)).save(b, "webp", quality=56, method=6); return b.getvalue()

def petal(r0, r1, half, turn, lean=0.):
    """One petal from radius r0 to r1, half as wide as the angle half, its lip drawn to a soft point."""
    p = lambda r, a: "%.1f %.1f" % (r * math.sin(turn + a), -r * math.cos(turn + a))
    return (f"M{p(r0, -half * .55)}C{p(r0 + (r1 - r0) * .45, -half * 1.25)} {p(r1 * 1.0, -half * 1.05)} {p(r1 * .985, -half * .42 + lean)}"
            f"Q{p(r1 * 1.0, -half * .15 + lean)} {p(r1 * 1.07, lean)}Q{p(r1 * 1.0, half * .15 + lean)} {p(r1 * .985, half * .42 + lean)}"
            f"C{p(r1 * 1.0, half * 1.05)} {p(r0 + (r1 - r0) * .45, half * 1.25)} {p(r0, half * .55)}Z")
def rose(stroke):
    rings = [(12, 50, .74, 5, 0), (9, 39, .78, 5, .63), (6, 28.5, .86, 5, .2), (3, 19, 1.05, 3, .5)]
    out = "".join(f'<path d="{petal(a, b, h, turn + 2 * math.pi * k / n, .10)}" fill="url(#p{min(j, 3)})" stroke="#f8fafd" stroke-width="{stroke}" stroke-linejoin="round"/>' for j, (a, b, h, n, turn) in enumerate(rings) for k in range(n))
    pts = [(1.0 + 9.6 * t, 2 * math.pi * 1.7 * t) for t in np.linspace(0, 1, 40)]                  # the heart, one turning line
    return out + '<circle r="11.500" fill="#3a3e45" stroke="url(#s)" stroke-width="%s"/>' % stroke + '<path d="M' + "L".join("%.1f %.1f" % (r * math.sin(a), -r * math.cos(a)) for r, a in pts) + f'" fill="none" stroke="url(#s)" stroke-width="{stroke}" stroke-linecap="round"/>'
def leaf(x, y, turn, size):
    veins = "".join(f"M0 {-v}Q{s * 7} {-v - 5} {s * w} {-v - 11}" for v, w in ((14, 13), (26, 15.5), (38, 14), (50, 10)) for s in (-1, 1))
    return (f'<g transform="translate({x} {y}) rotate({turn}) scale({size})"><path d="M0 0C-26-16-24-52 0-80 24-52 26-16 0 0Z" fill="url(#l)" stroke="url(#s)" stroke-width="1.6"/>'
            f'<path d="M0 0V-76{veins}" fill="none" stroke="#22252a" stroke-width="1.300" stroke-linecap="round" opacity=".75"/></g>')
DEFS = ('<defs><linearGradient id="s" gradientUnits="userSpaceOnUse" x1="-50" y1="-50" x2="50" y2="50"><stop stop-color="#fff"/><stop offset=".4" stop-color="#b4bac5"/><stop offset=".6" stop-color="#7d8490"/><stop offset="1" stop-color="#f1f3f6"/></linearGradient>'
        '<linearGradient id="l" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#fbfcfd"/><stop offset=".48" stop-color="#b9bfca"/><stop offset=".52" stop-color="#7f8692"/><stop offset="1" stop-color="#d9dde4"/></linearGradient>'
        + "".join(f'<radialGradient id="p{i}" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="{r}"><stop offset=".40" stop-color="{a}"/><stop offset=".78" stop-color="#626873"/><stop offset="1" stop-color="{b}"/></radialGradient>' for i, (r, a, b) in enumerate(((53, "#14161a", "#c2c8d2"), (42, "#1b1d22", "#d3d8e0"), (31, "#23262b", "#e0e4ea"), (21, "#2f3238", "#f3f5f8")))) + "</defs>")
def svg(box, body): return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{box}">{DEFS}{body}</svg>'
def place(x, y, k, turn, body): return f'<g transform="translate({x} {y}) scale({k}) rotate({turn})">{body}</g>'
# all of it silver: one open rose and a smaller one beside it, on five silver leaves
spray = svg("0 0 260 180", leaf(70, 72, -72, .92) + leaf(78, 112, -128, .86) + leaf(120, 128, 172, .62) + leaf(205, 118, 122, .74) + leaf(118, 40, -14, .5) + leaf(214, 62, 52, .66)
            + place(194, 86, .74, 20, rose(1.9)) + place(112, 88, 1.16, 0, rose(1.5)))

if __name__ == "__main__":
    here = Path(__file__).resolve().parent; gui = here.parent / (sys.argv[1] if len(sys.argv) > 1 else "gui.html")
    uri = lambda kind, b: f"url(data:image/{kind};base64,{base64.b64encode(b).decode()})"
    css = f"--wood:{uri('webp', wood())};--roses:{uri('svg+xml', spray.encode())};"
    html, n = re.subn(r"/\*art\*/.*?/\*end art\*/", lambda m: "/*art*/:root{" + css + "}/*end art*/", gui.read_text(), flags=re.S)
    if n != 1: sys.exit(f"no /*art*/ marks in {gui}")
    gui.write_text(html); print(gui.name, len(css), "bytes of wood and roses")
