#!/usr/bin/env python3
"""Every piece of the Mutopia Project with the header of its sources.  catalogue.py <clone> <out.json>"""
import json, os, re, sys

FIELDS = "title|composer|mutopiacomposer|mutopiainstrument|instrument|license|copyright|mutopialicense|mutopiacopyright|maintainer|footer"
root, out = os.path.join(sys.argv[1], "ftp"), {}
for folder, _, files in sorted(os.walk(root)):
    piece = os.sep.join(p for p in os.path.relpath(folder, root).split(os.sep) if not p.endswith("-lys"))
    for name in sorted(files, key=len):
        if not name.endswith(".ly"):
            continue
        text = open(os.path.join(folder, name), encoding="utf-8", errors="replace").read(20000)
        entry = out.setdefault(piece, {"dir": piece})
        for key, value in re.findall(r'^\s*(' + FIELDS + r')\s*=\s*"([^"]*)"', text, re.M):
            if value and not entry.get(key):
                entry[key] = value
json.dump([e for e in out.values() if "footer" in e and "title" in e], open(sys.argv[2], "w"), indent=0)
