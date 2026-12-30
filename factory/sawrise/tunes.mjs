// The built-in tunes. Classics whose composers' rights have long expired, and originals written for Sawrise.
// Note: { t, len (ticks, 48 to a quarter), n (MIDI key), v (0..1), part: 0 lead, 1 chords, 2 bass }
const Q = 48, S = 12, BAR = 192;
const PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
export const key = (s) => { const m = /^([A-G])([#b]*)(-?\d)$/.exec(s); if (!m) throw new Error("note " + s); let n = PC[m[1]]; for (const c of m[2]) n += c === "#" ? 1 : -1; return n + 12 * (+m[3] + 1); };
// "A5:2 r:4 F#5:1" -> notes; the number is the length in 16ths (t = triplet eighths)
function line(text, at, { up = 0, v = 0.9, part = 0, gap = 0.92, unit = S } = {}) {
  const out = [];
  for (const w of text.trim().split(/\s+/)) {
    const [n, l = "1"] = w.split(":"); const len = Math.round(+l * unit);
    if (n !== "r") for (const k of n.split("+")) out.push({ t: at, len: Math.max(2, Math.round(len * gap)), n: key(k) + up, v, part });
    at += len;
  }
  return out;
}
const Q_ = { "": [0, 4, 7], m: [0, 3, 7], 7: [0, 4, 7, 10], sus: [0, 5, 7] };
const parse = (c) => { const m = /^([A-G][#b]?)(m|7|sus)?$/.exec(c); return { root: key(m[1] + "3"), iv: Q_[m[2] || ""] }; };
// chord close to middle C
function voicing(c, low = 55) { const { root, iv } = parse(c); return iv.map((i) => { let n = root + i; while (n < low) n += 12; while (n >= low + 12) n -= 12; return n; }).sort((a, b) => a - b); }
const STAB = [[0, 2], [3, 2], [6, 2], [8, 2], [11, 2], [14, 2]];
function chords(list, at, { rhythm = [[0, 16]], v = 0.62, low = 55, per = BAR } = {}) {
  return list.flatMap((c, b) => rhythm.filter(([s]) => s * S < per).flatMap(([s, l]) => voicing(c, low).map((n) => ({ t: at + b * per + s * S, len: Math.round(Math.min(l * S, per - s * S) * 0.94), n, v, part: 1 }))));
}
function bass(list, at, { per = BAR, steps = [1, 2, 3], v = 0.8 } = {}) {
  return list.flatMap((c, b) => { let r = parse(c.replace(/\/.*/, "")).root; while (r > 40) r -= 12; while (r < 29) r += 12;
    const out = []; for (let q = 0; q < per / Q; q++) for (const s of steps) out.push({ t: at + b * per + q * Q + s * S, len: 9, n: r, v, part: 2 }); return out; });
}
const rep = (a, n) => Array.from({ length: n }, () => a).flat();

function canon() {
  const c = ["D", "A", "Bm", "F#m", "G", "D", "G", "A"], h = { per: 96 }, cyc = 4 * BAR;
  const long1 = "F#5:8 E5:8 D5:8 C#5:8 B4:8 A4:8 B4:8 C#5:8", long2 = "D5:8 C#5:8 B4:8 A4:8 G4:8 F#4:8 G4:8 E4:8";
  const run = "A5:2 F#5 G5 A5:2 F#5 G5  A5 A4 B4 C#5 D5 E5 F#5 G5  F#5:2 D5 E5 F#5:2 F#4 G4  A4 B4 A4 G4 A4 F#4 G4 A4  G4:2 B4 A4 G4:2 F#4 E4  F#4 E4 D4 E4 F#4 G4 A4 B4  G4:2 B4 A4 B4:2 C#5 D5  A4 B4 C#5 D5 E5 F#5 G5 A5";
  return { bars: 16, notes: [...chords(c, 0, { per: 96, rhythm: [[0, 8]] }), ...line(long1, 0),
    ...chords(c, cyc, { per: 96, rhythm: [[0, 8]] }), ...line(long1, cyc), ...line(long2, cyc, { v: 0.75 }), ...bass(c, cyc, h),
    ...[2, 3].flatMap((k) => [...chords(c, k * cyc, { per: 96, rhythm: [[0, 2], [3, 2], [6, 2]], v: 0.55 }), ...line(run, k * cyc), ...bass(c, k * cyc, h)])] };
}
function moonlight() {
  const tri = ["G#3 C#4 E4", "G#3 C#4 E4", "G#3 C#4 E4", "G#3 C#4 E4", "G#3 C#4 E4", "G#3 C#4 E4", "G#3 C#4 E4", "G#3 C#4 E4",
    "A3 C#4 E4", "A3 C#4 E4", "A3 D4 F#4", "A3 D4 F#4", "G#3 B#3 F#4", "G#3 C#4 E4", "G#3 C#4 D#4", "F#3 B#3 D#4",
    "E3 G#3 C#4", "G#3 C#4 E4", "G#3 C#4 E4", "G#3 C#4 E4", "G#3 D#4 F#4", "G#3 D#4 F#4", "G#3 D#4 F#4", "G#3 D#4 F#4",
    "G#3 C#4 E4", "G#3 C#4 E4", "A3 C#4 F#4", "A3 C#4 F#4", "G#3 B3 E4", "G#3 B3 E4", "A3 B3 D#4", "A3 B3 D#4"].join(" ");
  const mel = "r:12 G#5:3 G#5:1 G#5:12 G#5:3 G#5:1 G#5:8 A5:8 G#5:8 F#5:4 B5:4";
  const low = (at) => [["C#2", 0, 4], ["B1", 4, 4], ["A1", 8, 2], ["F#1", 10, 2], ["G#1", 12, 4], ["C#2", 16, 4], ["C2", 20, 4], ["C#2", 24, 2], ["F#1", 26, 2], ["B1", 28, 4]]
    .flatMap(([n, q, l]) => Array.from({ length: l }, (_, i) => [1, 2, 3].map((s) => ({ t: at + (q + i) * Q + s * S, len: 9, n: key(n), v: 0.8, part: 2 }))).flat());
  return { bars: 16, notes: [0, 1].flatMap((k) => { const at = k * 8 * BAR; return [...line(tri, at, { unit: 16, part: 1, up: 12 * k, v: 0.75 }), ...line(mel, at + 4 * BAR), ...low(at)]; }) };
}
function ode() {
  const a = "E5:4 E5:4 F5:4 G5:4 G5:4 F5:4 E5:4 D5:4 C5:4 C5:4 D5:4 E5:4 ", a1 = a + "E5:6 D5:2 D5:8", a2 = a + "D5:6 C5:2 C5:8";
  const b = "D5:4 D5:4 E5:4 C5:4 D5:4 E5:2 F5:2 E5:4 C5:4 D5:4 E5:2 F5:2 E5:4 D5:4 C5:4 D5:4 G4:8";
  const c = ["C", "G", "Am", "G", "C", "G", "Am", "C", "G", "C", "G", "G", "C", "G", "Am", "C"];
  return { bars: 16, notes: [...line(a1, 0), ...line(a2, 4 * BAR), ...line(b, 8 * BAR), ...line(a2, 12 * BAR), ...chords(c, 0, { rhythm: STAB, v: 0.5 }), ...bass(c, 0, { steps: [2] })] };
}
function mountain() {
  const x = "B3:2 C#4:2 D4:2 E4:2 F#4:2 D4:2 F#4:4  E#4:2 C#4:2 E#4:4 E4:2 C4:2 E4:4  B3:2 C#4:2 D4:2 E4:2 F#4:2 D4:2 F#4:2 B4:2  A4:2 F#4:2 D4:2 F#4:2 A4:8";
  const y = "F#4:2 G#4:2 A#4:2 B4:2 C#5:2 A#4:2 C#5:4  D5:2 A#4:2 D5:4 C#5:2 A#4:2 C#5:4  F#4:2 G#4:2 A#4:2 B4:2 C#5:2 A#4:2 C#5:4  D5:2 A#4:2 D5:4 C#5:8";
  const c = [...rep(["Bm"], 4), ...rep(["F#"], 4)];
  return { bars: 16, notes: [0, 1].flatMap((k) => [...line(x, k * 8 * BAR, { up: 12 * k, gap: 0.7 }), ...line(y, (k * 8 + 4) * BAR, { up: 12 * k, gap: 0.7 }), ...bass(c, k * 8 * BAR, { steps: k ? [1, 2, 3] : [2] }), ...(k ? chords(c, k * 8 * BAR, { rhythm: [[2, 2], [6, 2], [10, 2], [14, 2]], v: 0.5 }) : [])]) };
}
function mozart() {
  const c = ["Gm", "Gm", "Eb", "Cm", "D7", "D7", "D7", "Gm"];
  const m = "D5:4 Eb5:2 D5:2 D5:4 Eb5:2 D5:2  D5:4 Bb5:4 r:4 Bb5:2 A5:2  G5:4 G5:2 F5:2 Eb5:4 Eb5:2 D5:2  C5:4 C5:4 r:4 D5:2 C5:2  C5:4 D5:2 C5:2 C5:4 D5:2 C5:2  C5:4 A5:4 r:4 A5:2 G5:2  F#5:4 F#5:2 Eb5:2 D5:4 D5:2 C5:2  Bb4:4 Bb4:4 r:8";
  return { bars: 16, notes: [...chords(c, 0, { rhythm: STAB }), ...bass(c, 0), ...line("Eb5:2 D5:2", 7 * BAR + 3 * Q), ...line(m, 8 * BAR), ...chords(c, 8 * BAR, { rhythm: STAB, v: 0.5 }), ...bass(c, 8 * BAR)] };
}
function aurora() {
  const c = ["Am", "F", "C", "G"];
  const arp = c.map((x) => { const [a, b, d] = voicing(x, 64); return [d, a, b, d, a, b, d + (x === "G" ? 0 : 0), b, d, a, b, d, a + 12, d, b, a]; });
  const lead = "E5:3 A5:3 G5:2 E5:4 D5:2 C5:2  C5:3 F5:3 E5:2 C5:6 D5:2  E5:3 G5:3 C6:2 B5:4 G5:4  D5:3 G5:3 B5:2 A5:2 G5:2 D5:4";
  const end = "E5:3 A5:3 G5:2 E5:4 D5:2 C5:2  C5:3 F5:3 E5:2 C5:6 D5:2  E5:3 G5:3 C6:2 E6:4 D6:4  B5:6 A5:2 G5:4 B5:4";
  const runs = (at) => arp.flatMap((r, b) => r.map((n, i) => ({ t: at + b * BAR + i * S, len: 9, n, v: i % 4 ? 0.6 : 0.8, part: 0 })));
  return { bars: 16, notes: [...runs(0), ...runs(4 * BAR), ...line(lead, 8 * BAR), ...line(end, 12 * BAR), ...chords([...c, ...c], 0), ...chords([...c, ...c], 8 * BAR, { rhythm: STAB, v: 0.5 }), ...bass(rep(c, 3), 4 * BAR)] };
}
function harbour() {
  const c = ["Dm", "Bb", "F", "C"];
  const a = "D5 r A5 r F5 r D5 A5 r F5 r D5 E5 r F5 r  D5 r Bb5 r F5 r D5 Bb5 r F5 r D5 C5 r D5 r  C5 r A5 r F5 r C5 A5 r F5 r C5 E5 r F5 r  C5 r G5 r E5 r C5 G5 r E5 r G5 A5 r G5 r";
  const top = "A5:6 G5:2 F5:8  D5:6 F5:2 G5:4 F5:4  A5:6 C6:2 A5:8  G5:6 F5:2 E5:4 C5:4";
  return { bars: 16, notes: [...[0, 4, 8, 12].flatMap((b) => line(a, b * BAR, { v: b < 8 ? 0.85 : 0.55 })), ...line(top, 8 * BAR), ...line(top, 12 * BAR), ...chords(rep(c, 3), 4 * BAR, { rhythm: [[2, 2], [6, 2], [10, 2], [14, 2]], v: 0.5 }), ...bass(rep(c, 3), 4 * BAR, { steps: [2] })] };
}
function acid() {
  const a = "A2 A2 r A3 C3 r A2 E3 r A2 G3 A2 r C3 D3 Eb3", b = "A2 r A3 A2 r G2 A2 r C3 A2 r E3 D3 r C3 G2";
  return { bars: 8, notes: [a, b, a, "F2 F2 r F3 A2 r F2 C3 r G2 G3 G2 r B2 D3 G3"].flatMap((x, i) => [...line(x, i * BAR, { v: 0.85, gap: 1.02 }), ...line(x, (i + 4) * BAR, { v: 1, up: i === 3 ? 0 : 12, gap: 1.02 })]).concat(chords(["Am", "Am", "Am", "F"], 4 * BAR, { v: 0.35 })) };
}
function lastLight() {
  const c = ["F#m", "D", "A", "E"], l = "C#5:12 A4:4  F#5:8 E5:4 D5:4  E5:12 C#5:4  B4:8 G#4:4 B4:4";
  const l2 = "C#5:3 C#5:3 A5:6 G#5:4  F#5:3 F#5:3 A5:6 F#5:4  E5:3 E5:3 C#6:6 B5:4  B5:3 G#5:3 E5:6 G#5:4";
  return { bars: 16, notes: [...chords(rep(c, 2), 0), ...line(l, 0, { v: 0.75 }), ...line(l, 4 * BAR, { up: 12, v: 0.7 }), ...line(l2, 8 * BAR), ...line(l2, 12 * BAR), ...chords(rep(c, 2), 8 * BAR, { rhythm: STAB, v: 0.5 }), ...bass(rep(c, 2), 8 * BAR)] };
}
function monster() {
  const c = ["Em", "C", "G", "D"], top = "B4:6 E5:6 G5:4  F#5:6 E5:2 C5:8  D5:6 G5:6 B5:4  A5:8 F#5:8";
  const drop = "E2:6 r:2 E2:2 r:2 G2:4  E2:4 E2:2 r:2 Bb2:4 A2:4  E2:6 r:2 E2:2 r:2 D2:4  C2:8 D2:4 D#2:4";
  const stab = "r:4 E5+G5+B5:1 r:11  r:12 E5+G5+Bb5:2 r:2  r:4 E5+G5+B5:1 r:11  r:16";
  return { bars: 16, build: [4, 8], half: true, notes: [...chords([...c, ...c], 0, { v: 0.6 }), ...line(top, 0), ...line(top, 4 * BAR, { up: 12, v: 0.7 }),
    ...line(drop, 8 * BAR, { part: 2, v: 1, gap: 0.96 }), ...line(drop, 12 * BAR, { part: 2, v: 1, gap: 0.96 }), ...line(stab, 8 * BAR, { v: 0.55 }), ...line(stab, 12 * BAR, { v: 0.55 })] };
}
function lungs() {
  const c = ["Fm", "Db", "Ab", "C7"], top = "C5:3 Ab4:3 F4:2 C5:4 Db5:4  F5:6 Db5:2 Ab4:8  C5:3 Eb5:3 Ab5:2 G5:4 Eb5:4  E5:6 G5:2 Bb5:4 C6:4";
  const drop = "F1:3 r:1 F1:2 r:2 F1:3 r:1 Ab1:4  F1:3 r:1 F2:2 r:2 B1:4 Bb1:4  Db2:3 r:1 Db2:2 r:2 Db2:3 r:1 C2:4  C2:6 r:2 E2:2 G2:2 C2:4";
  const say = "r:8 C5+F5+Ab5:1 r:3 C5+F5+Ab5:1 r:3  r:16  r:8 Db5+F5+Ab5:1 r:3 Db5+F5+Ab5:1 r:3  r:12 C5+E5+Bb5:2 r:2";
  return { bars: 16, build: [4, 8], half: true, notes: [...chords([...c, ...c], 0, { v: 0.55 }), ...line(top, 0, { v: 0.8 }), ...line(top, 4 * BAR, { v: 0.8 }),
    ...line(drop, 8 * BAR, { part: 2, v: 1, gap: 0.96, up: 12 }), ...line(drop, 12 * BAR, { part: 2, v: 1, gap: 0.96, up: 12 }), ...line(say, 8 * BAR, { v: 0.5 }), ...line(say, 12 * BAR, { v: 0.5 })] };
}
export const tunes = [
  { id: "canon", title: "Pachelbel: Canon in D", kind: "Classic", bpm: 138, ...canon() },
  { id: "moonlight", title: "Beethoven: Moonlight Sonata", kind: "Classic", bpm: 134, ...moonlight() },
  { id: "ode", title: "Beethoven: Ode to Joy", kind: "Classic", bpm: 142, ...ode() },
  { id: "mountain-king", title: "Grieg: Hall of the Mountain King", kind: "Classic", bpm: 145, ...mountain() },
  { id: "mozart-40", title: "Mozart: Symphony No. 40", kind: "Classic", bpm: 140, ...mozart() },
  { id: "aurora", title: "Aurora 138", kind: "Original", bpm: 138, ...aurora() },
  { id: "harbour", title: "Glass Harbour", kind: "Original", bpm: 132, ...harbour() },
  { id: "acid", title: "Acid Cathedral", kind: "Original", bpm: 142, ...acid() },
  { id: "monster", title: "Monster in the Sunrise (dubstep drop)", kind: "Original", bpm: 140, ...monster() },
  { id: "lungs", title: "Concrete Lungs (dubstep drop)", kind: "Original", bpm: 145, ...lungs() },
  { id: "last-light", title: "Last Light", kind: "Original", bpm: 136, ...lastLight() },
];
for (const t of tunes) { t.notes.sort((a, b) => a.t - b.t || a.n - b.n); t.ticks = t.bars * BAR; for (const n of t.notes) if (n.t + n.len > t.ticks + 2 || n.t < 0) throw new Error(t.id + " note outside the loop"); }

// a type 1 MIDI file: tempo track + one track per part
export function toMidi(tune) {
  const vlq = (v) => { const b = [v & 127]; while ((v >>= 7)) b.unshift((v & 127) | 128); return b; };
  const chunk = (tag, b) => [...Buffer.from(tag), ...[24, 16, 8, 0].map((s) => (b.length >>> s) & 255), ...b];
  const name = (s) => [0, 255, 3, ...vlq(s.length), ...Buffer.from(s)];
  const us = Math.round(6e7 / tune.bpm);
  const tracks = [chunk("MTrk", [...name(tune.title), 0, 255, 81, 3, us >> 16, (us >> 8) & 255, us & 255, 0, 255, 88, 4, 4, 2, 24, 8, 0, 255, 47, 0])];
  ["Lead", "Chords", "Bass"].forEach((label, part) => {
    const ev = tune.notes.filter((n) => n.part === part).flatMap((n) => [[n.t, 1, n.n, Math.round(n.v * 127)], [n.t + n.len, 0, n.n, 0]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    if (!ev.length) return;
    let at = 0; const b = [...name(label)];
    for (const [t, on, n, v] of ev) { b.push(...vlq(t - at), (on ? 0x90 : 0x80) | part, n, v); at = t; }
    tracks.push(chunk("MTrk", [...b, 0, 255, 47, 0]));
  });
  return Buffer.from([...chunk("MThd", [0, 1, 0, tracks.length, 0, 48]), ...tracks.flat()]);
}
