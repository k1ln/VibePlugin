#!/usr/bin/env python3
"""Turns the files fetch.py downloaded from the Mutopia Project into the gallery's concert programme.

    python3 -I factory/concert/midi/build.py <download folder> docs/gallery/midi

One .mid per work: movements one after another with their tempo, one track per instrument of the
concert orchestra (its General MIDI program says which), and the licence of every source file."""
import json, os, re, struct, sys, unicodedata
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from smf import read_full

DIV = 480
LOADED_FOR_ORCHESTRA = "Symphony No. 5"
# works that are left out of the hundred (fetch.py gets a few spares)
SPARE = {"A Musical Joke: first movement", "Sextet for horns and strings", "Emperor's Hymn", "Bourree in E minor",
         "Swan Lake: Neapolitan Dance", "Masonic Funeral Music", "Waltz in A flat, Op. 39 No. 15", "Prelude in A",
         "Gnossienne No. 3", "The Magic Flute: Bei Maennern"}
# which of a download's files make up the work, in playing order (default: all of them)
PICK = {
    "Air on the G String": ["bach-air-score"], "Messiah: Hallelujah Chorus": ["combined-score"],
    "The Magic Flute: Overture": ["MFO-Score", "MFO-Score-1", "MFO-Score-2", "MFO-Score-3"],
    "A Midsummer Night's Dream": ["Sommernachtstraum"], "Brandenburg Concerto No. 5": ["score"],
    "Violin Concerto in E, BWV 1042": ["score", "score-1", "score-2"],
    "Concerto for Two Violins, BWV 1043": ["score", "score-1", "score-2"],
    "Coriolan Overture": ["coriolan"], "Fidelio Overture": ["fidelio"], "Andante in C for flute, K. 315": ["k315-score"],
    "Horn Concerto No. 3": ["mozart-hrn3-allegro", "mozart-hrn3-romanze", "mozart-hrn3-rondo"],
    "The Magic Flute: Queen of the Night aria": ["MF14-ArieScore"], "The Magic Flute: March of the Priests": ["MF9-MarschScore"],
    "Clarinet Quintet, K. 581": ["k581-score", "k581-score-1", "k581-score-2", "k581-score-3"],
    "Piano Quartet in G minor, K. 478": ["k478-score"],
    "String Quartet No. 14, Op. 131": ["quartet_o131"] + [f"quartet_o131-{i}" for i in range(1, 7)],
    "Fantasia and Fugue in G minor": ["bwv542", "bwv542-a4-1"],
    "Partita for flute in A minor": ["bwv1013"] + [f"bwv1013-{i}" for i in range(1, 4)],
    "Peer Gynt: The Death of Aase": ["aasesdeath"], "Peer Gynt: Anitra's Dance": ["anitrasdance"], "Lullaby": ["Wiegenlied"],
    "Pictures at an Exhibition": ["pictures-at-an-exhibition-all"] + [f"pictures-at-an-exhibition-all-{i}" for i in range(1, 16)],
    "Octet": [f"MendelssohnOctet-1{s}" for s in ("", "-1", "-2", "-3")],
    "The Four Seasons: Spring": ["spring-score", "spring-score-1", "spring-score-2"],
    "The Four Seasons: Summer": ["summer-score", "summer-score-1", "summer-score-2"],
    "The Four Seasons: Autumn": ["autumn-score", "autumn-score-1", "autumn-score-2"],
    "The Four Seasons: Winter": ["winter-score", "winter-score-1", "winter-score-2"],
    "Sextet for horns and strings": ["score", "score-1", "score-2"],
}
# the gallery's concert orchestra: instrument -> General MIDI program
GM = {"Piccolo": 72, "Flute": 73, "Oboe": 68, "English horn": 69, "Clarinet": 71, "Bass clarinet": 71, "Bassoon": 70,
      "Contrabassoon": 70, "French horn": 60, "Trumpet": 56, "Trombone": 57, "Bass trombone": 57, "Tuba": 58, "Violin": 40,
      "Violin II": 40, "Viola": 41, "Cello": 42, "Double bass": 43, "Pizzicato strings": 45, "Harp": 46, "Timpani": 47,
      "Piano": 0, "Harpsichord": 6, "Organ": 19, "Percussion": 0, "Guitar": 24, "Choir": 52}
BY_PROGRAM = {0: "Piano", 3: "Piano", 6: "Harpsichord", 19: "Organ", 24: "Guitar", 40: "Violin", 41: "Viola", 42: "Cello",
              43: "Double bass", 45: "Pizzicato strings", 46: "Harp", 47: "Timpani", 48: "Violin", 52: "Choir",
              53: "Choir", 54: "Choir", 56: "Trumpet", 57: "Trombone", 58: "Tuba", 60: "French horn", 61: "French horn",
              68: "Oboe", 69: "English horn", 70: "Bassoon", 71: "Clarinet", 72: "Piccolo", 73: "Flute", 74: "Flute",
              75: "Flute", 112: "Percussion"}
BY_NAME = [(r"harpsichord|cembalo", "Harpsichord"), (r"trombone.?bass|bass.?trombone", "Bass trombone"),
           (r"trombon", "Trombone"), (r"tromb[ae]|trumpet", "Trumpet"), (r"cornibassetto|basset", "Bass clarinet"),
           (r"corni|french horn|^horn", "French horn"), (r"english horn|cor angl", "English horn"),
           (r"piccolo", "Piccolo"), (r"flaut|flute", "Flute"), (r"obo", "Oboe"), (r"clarin", "Clarinet"),
           (r"fagot|bassoon", "Bassoon"), (r"timpan", "Timpani"), (r"triang|tinkle|tambour", "Percussion"),
           (r"contrab|violone|^bassi", "Double bass"), (r"cell", "Cello"), (r"viol[ae]\b|viole|^viola", "Viola"),
           (r"violin", "Violin"), (r"organ", "Organ")]
GROUP = {"piano": "Piano", "organ": "Organ", "harpsichord": "Harpsichord", "guitar": "Guitar", "choir": "Choir"}
CHOIR_NAMES = re.compile(r"^:?(sop|alto|tenor|bass|soprano|tenore|basso)(:|$)|pamina|papageno|konigin", re.I)
OVERRIDE = {  # tracks that say nothing about their instrument
    ("Symphony No. 9: Ode to Joy (choral theme)", "upper"): "Violin", ("Symphony No. 9: Ode to Joy (choral theme)", "lower"): "Cello",
    ("Partita for violin No. 2", ""): "Violin", ("Partita for flute in A minor", ""): "Flute",
}
SCORING = {"piano": "piano", "organ": "organ", "harpsichord": "harpsichord", "guitar": "guitar", "choir": "voices"}


def instrument(title, group, name, program, channel):
    n = name.lower()
    if (title, name) in OVERRIDE: return OVERRIDE[(title, name)]
    if channel == 9: return "Percussion"
    if group in GROUP and not (group == "guitar" and program == 73): return GROUP[group]
    if title.startswith("Peer Gynt: In the Hall"): return "Piano"
    if program in (45, 52, 53, 54): return BY_PROGRAM[program]
    if CHOIR_NAMES.search(n): return "Choir"
    if "orchestral strings" in n: return "Violin"
    for pattern, instr in BY_NAME:
        if re.search(pattern, n): return instr
    if re.search(r"^(mel|:uniquecontext0$)", n): return "Violin"
    if program is None:
        return "Flute" if n == "flute" else "Piano"
    return BY_PROGRAM.get(program, "Piano")


def by_range(instr, notes):
    """A violin part that goes too low is a viola or cello part."""
    if instr not in ("Violin", "Viola"): return instr
    low = min(n[2] for n in notes)
    if low < 48: return "Cello"
    if instr == "Violin" and low < 55: return "Viola"
    return instr


def movement_notes(path, title, group):
    """[(instrument, source track, [(on, off, key, velocity)])], tempo list, length in ticks."""
    division, tracks, tempi = read_full(open(path, "rb").read())
    scale = DIV / division
    parts, length = {}, 0
    for t, (name, events) in enumerate(tracks):
        program, open_notes, pedal, held = {}, {}, set(), {}
        for tick, kind, ch, a, b in events:
            tick = round(tick * scale)
            length = max(length, tick)
            if kind == 0xC0: program[ch] = a
            elif kind == 0x90 and b > 0:
                key = (t, ch, instrument(title, group, name, program.get(ch), ch))
                open_notes.setdefault((ch, a), []).append([tick, None, a, b, key])
            elif kind in (0x80, 0x90):
                if open_notes.get((ch, a)):
                    note = open_notes[(ch, a)].pop(0)
                    if ch in pedal: held.setdefault(ch, []).append(note)
                    else: note[1] = tick; parts.setdefault(note[4], []).append(tuple(note[:4]))
            elif kind == 0xB0 and a == 64:
                if b >= 64: pedal.add(ch)
                else:
                    pedal.discard(ch)
                    for note in held.pop(ch, []): note[1] = tick; parts.setdefault(note[4], []).append(tuple(note[:4]))
        for notes in list(open_notes.values()) + list(held.values()):
            for note in notes:
                if note[1] is None: note[1] = note[0] + DIV; parts.setdefault(note[4], []).append(tuple(note[:4]))
    out = []
    for (t, ch, instr), notes in parts.items():
        out.append((by_range(instr, notes), t, sorted(notes)))
    return out, [(round(k * scale), v) for k, v in tempi], length


def arrange(out):
    """One list of notes per instrument; two lines of violins stay apart."""
    merged, lines = {}, {}
    for instr, track, notes in out:
        if instr == "Violin":
            seen = lines.setdefault("v", [])
            if track not in seen: seen.append(track)
            if seen.index(track) % 2: instr = "Violin II"
        merged.setdefault(instr, []).extend(notes)
    return merged


def canon(movements):
    """Pachelbel's canon: the file has the violin line alone. Three violins play it two bars apart over the ground."""
    merged, tempi, length = movements
    line = merged.popitem()[1]
    step = line[1][0] - line[0][0]                       # one note of the ground
    entry = 8 * step
    ground = [50, 45, 47, 42, 43, 38, 43, 45]
    out = {}
    for i, name in enumerate(["Violin", "Violin II", "Viola"]):
        out[name] = [(on + entry * (i + 1), off + entry * (i + 1), key, vel) for on, off, key, vel in line]
    end = max(off for notes in out.values() for _, off, _, _ in notes)
    out["Cello"] = [(k * step, (k + 1) * step, ground[k % 8], 80) for k in range(end // step)]
    out["Cello"].append((end // step * step, end // step * step + 2 * step, 50, 80))
    return out, tempi, max(off for notes in out.values() for _, off, _, _ in notes)


def varlen(v):
    out = [v & 127]
    while v > 127:
        v >>= 7
        out.insert(0, (v & 127) | 128)
    return bytes(out)


def track(events):
    body, last = b"", 0
    for tick, order, data in sorted(events):
        body += varlen(tick - last) + data
        last = tick
    body += b"\x00\xff\x2f\x00"
    return b"MTrk" + struct.pack(">I", len(body)) + body


def write(path, title, parts, tempi):
    meta = [(0, 0, b"\xff\x03" + varlen(len(title.encode())) + title.encode())]
    meta += [(t, 1, b"\xff\x51\x03" + v.to_bytes(3, "big")) for t, v in tempi]
    chunks = [track(meta)]
    free = [c for c in range(16) if c != 9]
    for i, (name, notes) in enumerate(parts.items()):
        ch = 9 if name == "Percussion" else free[i % len(free)]
        ev = [(0, 0, b"\xff\x03" + varlen(len(name)) + name.encode()), (0, 1, bytes([0xC0 | ch, GM[name]]))]
        for on, off, key, vel in notes:
            if name == "Percussion" and ch == 9: key = {72: 81, 74: 81}.get(key, key)
            ev.append((on, 3, bytes([0x90 | ch, key, max(1, vel)])))
            ev.append((max(off, on + 1), 2, bytes([0x80 | ch, key, 0])))
        chunks.append(track(ev))
    open(path, "wb").write(b"MThd" + struct.pack(">IHHH", 6, 1, len(chunks), DIV) + b"".join(chunks))


def licence_name(s):
    s = s or ""
    if re.search(r"ShareAlike|BY-SA", s, re.I): return "CC BY-SA " + (re.search(r"[234]\.[05]", s) or ["4.0"])[0]
    if re.search(r"CC0", s, re.I): return "CC0 1.0"
    if re.search(r"Attribution|CC-BY", s, re.I): return "CC BY " + (re.search(r"[234]\.[05]", s) or ["4.0"])[0]
    if re.search(r"Public Domain", s, re.I): return "Public Domain"
    raise ValueError("unknown licence: " + s)


def slug(s):
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", "-", s).strip("-")[:70]


def seconds_of(length, tempi):
    t, last, micro = 0.0, 0, 500000
    for tick, v in sorted(tempi):
        t += (min(tick, length) - last) * micro / 1e6 / DIV
        last, micro = min(tick, length), v
    return t + (length - last) * micro / 1e6 / DIV


# What the list shows, where it differs from the work's name (which stays in the file name)
RETITLE = {
    'Grieg: Peer Gynt: In the Hall of the Mountain King':
        'Grieg: Peer Gynt: In the Hall of the Mountain King (piano)',
    'Mozart: Horn Concerto No. 3':
        'Mozart: Horn Concerto No. 3 (solo horn part only)',
    'Chopin: Minute Waltz family: Waltz Op. 64 No. 1 (piano)':
        'Chopin: Minute Waltz, Op. 64 No. 1 (piano)',
    'Mussorgsky: Night on Bald Mountain (piano) (piano)':
        'Mussorgsky: Night on Bald Mountain (piano)',
}


def main(src, dest):
    works = json.load(open(os.path.join(src, "works.json")))
    os.makedirs(os.path.join(dest, "concert"), exist_ok=True)
    index, credits = [], []
    for work in works:
        title, group, composer = work["title"], work["group"], work["composer"]
        if title in SPARE or len(index) >= 100: continue
        files = [(os.path.basename(n).rsplit(".", 1)[0], f, m) for m in work["movements"] for n, f in zip(m["names"], m["files"])]
        if title in PICK:
            have = {n: (n, f, m) for n, f, m in files}
            files = [have[n] for n in PICK[title]]
        merged, tempi, offset = {}, [], 0
        for _, f, _ in files:
            out, t, length = movement_notes(os.path.join(src, f), title, group)
            tempi.append((offset, 500000))
            tempi += [(offset + k, v) for k, v in t]
            for name, notes in arrange(out).items():
                merged.setdefault(name, []).extend((on + offset, off + offset, key, vel) for on, off, key, vel in notes)
            offset += (length // DIV + 5) * DIV              # a breath of a few beats between movements
        length = max(off for notes in merged.values() for _, off, _, _ in notes)
        if title == "Canon in D":
            merged, tempi, length = canon((merged, tempi, length))
        order = list(GM)
        merged = {k: sorted(merged[k]) for k in sorted(merged, key=order.index)}
        name = slug(composer + " " + title) + ".mid"
        write(os.path.join(dest, "concert", name), composer + ": " + title, merged, tempi)
        metas = [m for _, _, m in files]
        licences = sorted({licence_name(m["license"]) for m in metas})
        licence = next((l for l in licences if "SA" in l), licences[-1] if "Public Domain" not in licences[-1] else licences[0])
        by = ", ".join(sorted({m["maintainer"] for m in metas if m["maintainer"]})) or "Mutopia volunteers"
        source = "https://www.mutopiaproject.org/ftp/" + metas[0]["dir"] + "/"
        label = composer + ": " + title + (" (" + SCORING[group] + ")" if group in SCORING else "")
        label = RETITLE.get(label, label)
        entry = {"id": "concert-" + name[:-4], "title": label, "composer": composer, "group": "Concert programme",
                 "seconds": round(seconds_of(length, tempi)), "full": "concert/" + name,
                 "files": [{"file": "concert/" + name}],
                 "credit": "Typeset by " + by + " (Mutopia Project), " + licence, "source": source}
        if LOADED_FOR_ORCHESTRA in title: entry["loadFor"] = ["concert-orchestra"]
        index.append(entry)
        credits.append(f"| [{label}]({name}) | {by} | {licence} | [source]({source}) |")
    kept = [e for e in json.load(open(os.path.join(dest, "index.json"))) if not e["id"].startswith("concert-")]
    json.dump(kept + index, open(os.path.join(dest, "index.json"), "w"), indent=1, ensure_ascii=False)
    with open(os.path.join(dest, "concert", "CREDITS.md"), "w") as f:
        f.write("# The concert programme\n\n"
                "The music is in the public domain. The MIDI files were made from the editions of the\n"
                "[Mutopia Project](https://www.mutopiaproject.org); each keeps the licence of its edition, shown below\n"
                "(CC BY-SA files stay CC BY-SA). Changes made here (factory/concert/midi/build.py): movements joined,\n"
                "tracks assigned to the instruments of the concert orchestra, and for Pachelbel's canon the second and\n"
                "third entries and the ground bass added to the single violin line.\n\n"
                "Licences: [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/),\n"
                "[CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/),\n"
                "[CC BY-SA 2.5](https://creativecommons.org/licenses/by-sa/2.5/),\n"
                "[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/),\n"
                "[CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/).\n\n"
                "| Work | Typeset by | Licence | From |\n|---|---|---|---|\n" + "\n".join(credits) + "\n")
    print(len(index), "works,", round(sum(e["seconds"] for e in index) / 3600, 1), "hours")


if __name__ == "__main__":
    main(*sys.argv[1:3])
