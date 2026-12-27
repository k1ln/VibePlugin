#!/usr/bin/env node
// Writes the Devil's Trill sonata as MIDI from score.ts (solo violin) and accomp.ts (two more
// violins and a cello): one file with all four parts, and one file per part.
//   node factory/plugins/cremona-violin/midi.mjs
// Repeats are taken (the repeated half a little softer), trills and grace groups are written out.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { MOVEMENTS, arrange, pitch } from "./arrange.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "../../../docs/gallery/midi");
const NAME = "tartini-devils-trill";
const PPQ = 480, SIXTEENTH = PPQ / 4;
const TRILL = 0.072; // seconds per note of a trill, as in sequencer.ts

// a word of the notation of sequencer.ts ("_" after a note: held over from the note before)
function parse(w) {
  if (/^[!=&]/.test(w)) return { kind: w[0], value: +w.slice(1) };
  if (w[0] === "%") { const [where, much] = w.slice(1).split(":").map(Number); return { kind: "%", where, much }; }
  const m = w.match(/^([^:~'>^/{]+):([\d.]+)([~'>^]*)(?:\/(\d))?(?:\{([^}]+)\})?$/);
  if (!m) throw new Error("bad word " + w);
  const [, what, length, marks, , upper] = m;
  const t = { kind: what === "r" ? "r" : what === "-" ? "-" : "n", length: +length, notes: [], held: new Set(),
    slur: marks.includes("~"), staccato: marks.includes("'"), accent: marks.includes(">"), upper: upper ? pitch(upper) : 0 };
  if (t.kind === "n") {
    for (const n of what.split("+")) {
      t.notes.push(pitch(n));
      if (n.endsWith("_")) t.held.add(pitch(n));
    }
  }
  return t;
}

// ---- notes in ticks ----------------------------------------------------
const PARTS = [
  { id: "solo", name: "Solo violin", program: 40 },
  { id: "violin2", name: "Violin II", program: 40 },
  { id: "violin3", name: "Violin III", program: 40 },
  { id: "cello", name: "Cello", program: 42 },
];
// The plugin strikes a note at 0.15 + 1.35 * velocity; expression (CC 11) 100 leaves it at that.
const velocityOf = (level) => Math.max(4, Math.min(127, Math.round((level - 0.15) / 1.35 * 127)));
// no two bows are alike: a few percent either way, the same every time
let seed = 1;
const uneven = () => 1 + 0.08 * ((seed = (seed * 48271) % 2147483647) / 2147483647 - 0.5);
// the shape of a note that swells, at x of its length (points: [where, how much], from [0, 1])
function shape(points, x) {
  for (let i = 1; i < points.length; i++) {
    if (x <= points[i][0]) return points[i - 1][1] + (points[i][1] - points[i - 1][1]) * (x - points[i - 1][0]) / (points[i][0] - points[i - 1][0]);
  }
  return points[points.length - 1][1];
}
const controls = PARTS.map(() => []); // [tick, expression]
let tracks = PARTS.map(() => []);
const tempi = []; // [tick, quarter notes per minute]
let tick = 0;

for (const movement of MOVEMENTS) {
  const m = arrange(movement);
  const bars = m.parts.map((part) => part.map((words) => words.map(parse)));
  const open = PARTS.map(() => new Map()); // pitch -> the last note of that pitch, for ties
  let previous = PARTS.map(() => []);
  const dynamic = PARTS.map(() => m.start), struck = PARTS.map(() => m.start);
  let bpm = m.tempo;
  const sectionStart = tick;
  bars[0].forEach((_, k) => {
    let barLength = 0;
    const setTempo = (position) => tempi.push([position, bpm]);
    setTempo(tick);
    PARTS.forEach((part, p) => {
      let at = tick;
      const toks = bars[p][k];
      for (let x = 0; x < toks.length; x++) {
        const t = toks[x];
        if (t.kind === "!") { dynamic[p] = t.value; continue; }
        if (t.kind === "=") { bpm = t.value; setTempo(at); continue; }
        if (t.kind === "&" || t.kind === "%") continue;
        const length = Math.round(t.length * SIXTEENTH);
        const notes = tracks[p];
        if (t.kind !== "n") { previous[p] = []; at += length; continue; }
        const seconds = t.length * 15 / bpm;
        const perSecond = bpm / 60 * PPQ;
        const follow = toks.slice(x + 1).find((n) => !"!=&%".includes(n.kind));
        const points = [[0, 1]];
        for (let y = x + 1; y < toks.length && "!=&%".includes(toks[y].kind); y++) if (toks[y].kind === "%") points.push([toks[y].where, toks[y].much]);
        const level = dynamic[p] * (t.accent ? 1.25 : 1) * (t.notes.length > 1 ? 0.92 : 1);
        const sorted = [...t.notes].sort((a, b) => a - b);
        const top = sorted[sorted.length - 1];
        const gap = Math.min(length * 0.12, 0.025 * perSecond);
        const sounding = t.staccato ? Math.min(length * 0.55, 0.16 * perSecond) : length - gap;
        const made = [];
        let started = false;
        sorted.forEach((note, i) => {
          const tie = (t.held.has(note) || t.slur) && previous[p].includes(note) && open[p].get(note);
          const roll = sorted.length > 2 && i < sorted.length - 2 ? -Math.round(0.07 * perSecond) : 0;
          if (note === top && t.upper && seconds > 0.1) {
            const goesOn = follow && follow.kind === "n" && follow.upper === t.upper && Math.max(...follow.notes) === top;
            let count = Math.floor(seconds / TRILL);
            if (goesOn) count = Math.max(2, Math.round(seconds / TRILL / 2) * 2);
            else count = Math.max(3, count % 2 === 0 ? count - 1 : count);
            for (let c = 0; c < count; c++) {
              const on = at + Math.round(c * length / count), off = at + Math.round((c + 1) * length / count);
              // the swell goes into the notes of the trill; the voice under it stays in front
              const velocity = velocityOf(level * shape(points, c / count) * (c % 2 ? 0.84 : 0.92) * uneven());
              const n = { on, off: c === count - 1 ? Math.round(off - gap) : off + 6, note: c % 2 ? t.upper : top, velocity };
              notes.push(n);
              made.push(n);
            }
            return;
          }
          if (tie) { tie.off = Math.round(at + sounding); made.push(tie); return; }
          const n = { on: Math.max(0, at + roll), off: Math.round(at + sounding), note, velocity: velocityOf(level * (t.upper ? 1.08 : 1) * uneven()) };
          struck[p] = level; started = true;
          notes.push(n);
          open[p].set(note, n);
          made.push(n);
        });
        // a slur: let the note before run into this one
        if (t.slur && previous[p].length) {
          for (const n of notes) if (previous[p].includes(n.note) && !sorted.includes(n.note) && n.off <= at && n.off > at - length - 1 && n.off >= at - 0.03 * perSecond) n.off = at + 6;
        }
        // expression: back to 100 for a new note, then along its swell (a held note goes on from
        // the level it was struck at); a trill has the swell in its notes
        const base = started ? 1 : t.upper ? 0 : level / struck[p];
        if (base) {
          const steps = points.length > 1 ? Math.max(1, Math.floor(length / 30)) : 1;
          for (let c = 0; c < steps; c++) {
            const value = Math.max(30, Math.min(127, Math.round(100 * base * shape(points, c / steps))));
            controls[p].push([at + Math.round(c * length / steps), value]);
          }
        }
        previous[p] = sorted;
        at += length;
      }
      barLength = Math.max(barLength, at - tick);
    });
    tick += barLength;
  });
  console.log(`movement ${m.number}: ${bars[0].length} bars, ${(tick - sectionStart) / SIXTEENTH} sixteenths`);
  tick += PPQ * 4; // a breath between movements
}

// two notes of one pitch in one part must not overlap; a unison (one pitch on two strings) is one note
for (let p = 0; p < tracks.length; p++) {
  tracks[p].sort((a, b) => a.on - b.on || a.note - b.note);
  const last = new Map();
  tracks[p] = tracks[p].filter((n) => {
    const before = last.get(n.note);
    if (before && n.on - before.on < 4) { before.off = Math.max(before.off, n.off); return false; }
    if (before && before.off >= n.on) before.off = n.on - 2;
    last.set(n.note, n);
    return true;
  });
}

// ---- Standard MIDI File --------------------------------------------------
const bytes = (value, count) => Array.from({ length: count }, (_, i) => (value >> (8 * (count - 1 - i))) & 255);
function variable(value) {
  const list = [value & 127];
  while ((value >>= 7)) list.unshift((value & 127) | 128);
  return list;
}
const meta = (type, data) => [255, type, ...variable(data.length), ...data];
function chunk(events) { // [tick, order, bytes]
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const body = [];
  let at = 0;
  for (const [when, , data] of events) {
    body.push(...variable(when - at), ...data);
    at = when;
  }
  body.push(0, ...meta(0x2f, []));
  return Buffer.from([...Buffer.from("MTrk"), ...bytes(body.length, 4), ...body]);
}
const text = (s) => [...Buffer.from(s, "utf8")];
function conductor(title) {
  const events = [[0, 0, meta(3, text(title))], [0, 0, meta(2, text("Public domain music; arranged for VibePlugin"))]];
  let current = 0;
  for (const [when, bpm] of tempi.slice().sort((a, b) => a[0] - b[0])) {
    const micro = Math.round(60e6 / bpm);
    if (micro !== current) { events.push([when, 1, meta(0x51, bytes(micro, 3))]); current = micro; }
  }
  return chunk(events);
}
function track(p, channel) {
  const part = PARTS[p];
  const events = [[0, 0, meta(3, text(part.name))], [0, 1, [0xc0 | channel, part.program]]];
  let current = -1;
  for (const [when, value] of controls[p].slice().sort((a, b) => a[0] - b[0])) {
    if (value !== current) events.push([when, 2.5, [0xb0 | channel, 11, (current = value)]]);
  }
  for (const n of tracks[p]) {
    events.push([n.on, 3, [0x90 | channel, n.note, n.velocity]]);
    events.push([Math.max(n.on + 1, n.off), 2, [0x80 | channel, n.note, 0]]);
  }
  return chunk(events);
}
const file = (list) => Buffer.concat([Buffer.from([...Buffer.from("MThd"), ...bytes(6, 4), 0, 1, ...bytes(list.length, 2), ...bytes(PPQ, 2)]), ...list]);

mkdirSync(out, { recursive: true });
const TITLE = "Tartini: Sonata in G minor, Devil's Trill";
writeFileSync(join(out, NAME + ".mid"), file([conductor(TITLE), ...PARTS.map((_, p) => track(p, p))]));
PARTS.forEach((part, p) => writeFileSync(join(out, `${NAME}-${part.id}.mid`), file([conductor(`${TITLE} (${part.name})`), track(p, p)])));

let seconds = 0, at = 0, bpm = 120;
for (const [when, next] of [...tempi.slice().sort((a, b) => a[0] - b[0]), [tick, 120]]) {
  seconds += (when - at) / PPQ * 60 / bpm;
  at = when; bpm = next;
}
const index = [{
  id: NAME,
  title: "Tartini: Devil's Trill Sonata (violins and cello)",
  seconds: Math.round(seconds),
  full: NAME + ".mid",
  files: PARTS.map((part) => ({ file: `${NAME}-${part.id}.mid`, name: part.name })),
  loadFor: ["cremona-violin"],
  credit: "Tempo and loudness after Alfredo Campoli and Eric Gritton (1949); the four lines are shaped by this arrangement",
  source: "https://archive.org/details/tartini-violin-sonata-the-devils-trill-alfredo-campoli-dvg",
}];
// other examples in the list are not ours to touch
let others = [];
try { others = JSON.parse(readFileSync(join(out, "index.json"), "utf8")).filter((e) => e.id !== NAME); } catch {}
writeFileSync(join(out, "index.json"), JSON.stringify([...index, ...others], null, 1) + "\n");
console.log(`${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, "0")}`, PARTS.map((p, i) => `${p.name} ${tracks[i].length}`).join(", "));
