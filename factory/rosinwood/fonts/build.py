"""Subset the panel's fonts and write them into gui.html (between the /*fonts*/ marks), so it needs no network.
All three are under the SIL Open Font License (texts beside this file); the subsets carry other names, as it asks.
    python3 factory/rosinwood/fonts/build.py <folder with Bravura.otf, PinyonScript.ttf, CormorantGaramond.ttf (variable)> [gui-strings.html]
"""
import sys, io, re, base64
from pathlib import Path
from fontTools.ttLib import TTFont
from fontTools import subset
from fontTools.varLib import instancer
src = Path(sys.argv[1]); gui = Path(__file__).resolve().parents[1] / (sys.argv[2] if len(sys.argv) > 2 else "gui.html")
html = gui.read_text()
TEXT = "".join(chr(c) for c in range(32, 127)) + "éàü·–—×%♭♯°…’“”"
MUSIC = "".join(set(re.findall(r"&#x(E[0-9A-F]{3});", html)) and [chr(int(h, 16)) for h in sorted(set(re.findall(r"&#x(E[0-9A-F]{3});", html)))]) + "".join(chr(int(h, 16)) for h in sorted(set(re.findall(r"\\u(E[0-9A-F]{3})", html))))
def cut(path, chars, family, weight=None):
    f = TTFont(path)
    if weight: f = instancer.instantiateVariableFont(f, {"wght": weight})
    o = subset.Options(); o.layout_features = ["kern", "liga", "lnum", "tnum", "smcp", "c2sc"]; o.flavor = "woff2"; o.name_IDs = [0, 13, 14]
    s = subset.Subsetter(o); s.populate(text=chars); s.subset(f)
    for i, v in ((1, family), (2, "Regular"), (4, family), (6, family.replace(" ", ""))): f["name"].setName(v, i, 3, 1, 0x409)
    if "CFF " in f: f["CFF "].cff.fontNames = [family.replace(" ", "")]; f["CFF "].cff.topDictIndex[0].FullName = family; f["CFF "].cff.topDictIndex[0].FamilyName = family
    f.flavor = "woff2"; b = io.BytesIO(); f.save(b)
    print(family, weight or "", len(chars), "characters", len(b.getvalue()), "bytes")
    return f"@font-face{{font-family:'{family}';{'font-weight:%d;' % weight if weight else ''}src:url(data:font/woff2;base64,{base64.b64encode(b.getvalue()).decode()}) format('woff2')}}"
css = [cut(src / "Bravura.otf", MUSIC, "RW Music"), cut(src / "PinyonScript.ttf", "".join(map(chr, range(65, 91))) + "".join(map(chr, range(97, 123))) + " ,.", "RW Script"),
       cut(src / "CormorantGaramond.ttf", TEXT, "RW Text", 600)]
gui.write_text(re.sub(r"/\*fonts\*/.*?/\*end fonts\*/", lambda m: "/*fonts*/" + "\n".join(css) + "/*end fonts*/", html, flags=re.S))
