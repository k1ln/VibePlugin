// Puts the sonata together for the plugin (build.mjs) and the MIDI files (midi.mjs): score.ts and
// accomp.ts, bar by bar, with the repeats taken (the repeated half a little softer). The result has
// an explicit length on every note, so bars can be joined in any order.
// Tempo and loudness come from expression.json, measured in a recording by measure.py, beat by
// beat: it replaces the marked tempos and dynamics, and interpret() shares it out among the lines.
// {plain: true} leaves the score as marked.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const source = (file, name) => readFileSync(join(here, file), "utf8").match(new RegExp("const " + name + ": string = `([\\s\\S]*?)`"))[1];

const STEPS = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };
export function pitch(s) {
  const m = s.match(/^([a-g])([#b]?)(\d)/);
  if (!m) throw new Error("bad note " + s);
  return 12 * (+m[3] + 1) + STEPS[m[1]] + (m[2] === "#" ? 1 : m[2] === "b" ? -1 : 0);
}

// The tempo and level over a stretch of a written bar: the time each measured step takes, added up.
function measured(steps, from, length) {
  let time = 0, level = 0, covered = 0;
  for (const [offset, size, bpm, loud] of steps) {
    const overlap = Math.min(from + length, offset + size) - Math.max(from, offset);
    if (overlap <= 0) continue;
    time += overlap / bpm;
    level += overlap * loud;
    covered += overlap;
  }
  return covered ? { bpm: covered / time, level: level / covered } : null;
}

const WORD = /^([^:~'>^/{]+)(?::([\d.]+))?(.*)$/;

// every word of a bar with its length written out; `state.length` carries over between bars
function explicit(bar, state) {
  return bar.trim().split(/\s+/).filter(Boolean).map((w) => {
    if (/^[!=&]/.test(w)) return w;
    const [, what, length, rest] = w.match(WORD);
    if (length) state.length = +length;
    return what + ":" + state.length + rest;
  });
}

// the top note of a chord to violin II, the notes under it to violin III
function split(words) {
  const top = [], rest = [];
  for (const w of words) {
    const [what, length] = w.split(":");
    if (what === "r") { top.push(w); rest.push(w); continue; }
    const notes = what.split("+").sort((a, b) => pitch(a) - pitch(b));
    top.push(notes[notes.length - 1] + ":" + length);
    rest.push((notes.length > 1 ? notes.slice(0, -1).join("+") : "r") + ":" + length);
  }
  return [top, rest];
}

const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

// which bars, in which order: [bar, how loud, replacement for the solo bar]
function form(number, solo) {
  const n = solo.length;
  const plain = (list, level = 1) => list.map((i) => [i, level]);
  if (number === "I") return [...plain(range(0, 11)), ...plain(range(0, 11), 0.85), ...plain(range(12, n - 1)), ...plain(range(12, n - 1), 0.85)];
  if (number === "II") {
    // bar 0 is the upbeat "d5:2"; bar 59 ends with the upbeat into the second half
    const change = (words, from, to) => {
      const text = words.join(" ");
      if (!text.includes(from)) throw new Error("score.ts changed: " + from);
      return text.replace(from, to).split(" ");
    };
    return [...plain(range(0, 58)), [59, 1, change(solo[59], "f5:2", "d5:2")], ...plain(range(1, 58), 0.85), [59, 0.85],
      ...plain(range(60, n - 2)), [n - 1, 1, change(solo[n - 1], "g3+g4:8", "g3+g4:6 f5:2")],
      ...plain(range(60, n - 2), 0.85), [n - 1, 0.85]];
  }
  return plain(range(0, n - 1));
}

export const MOVEMENTS = [
  { number: "I", tempo: 46, start: 0.75, vib: 0.8 },
  { number: "II", tempo: 88, start: 1.1, vib: 0.45 },
  { number: "III", tempo: 72, start: 0.75, vib: 0.6 },
];

// ---- the interpretation --------------------------------------------------
// The recording gives the tempo and the loudness of the whole. How the four lines share it is this
// arrangement's own: each has its place in the balance and is shaped by its own notes. Every note
// gets a level ("!") and long notes a swell ("%where:how much", both relative to the note).
const BALANCE = [1, 0.7, 0.6, 1.05]; // solo, violin II, violin III, cello
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));

function interpret(parts, order, softs, curves) {
  // where each played bar starts, and the measured level and tempo along the whole movement
  const starts = [], points = [], steps = [];
  let position = 0;
  order.forEach((bar, k) => {
    starts.push(position);
    for (const [offset, size, bpm, level] of curves[bar]) {
      steps.push([position + offset, size, bpm, level * softs[k]]);
      points.push([position + offset + size / 2, level * softs[k]]);
    }
    position += parts[0][k].reduce((sum, w) => sum + (/^[!=&%]/.test(w) ? 0 : +w.match(WORD)[2]), 0);
  });
  const level = (at) => {
    let i = 0, j = points.length - 1;
    if (at <= points[0][0]) return points[0][1];
    if (at >= points[j][0]) return points[j][1];
    while (j - i > 1) { const m = (i + j) >> 1; if (points[m][0] <= at) i = m; else j = m; }
    return points[i][1] + (points[j][1] - points[i][1]) * (at - points[i][0]) / (points[j][0] - points[i][0]);
  };

  // every part as a list of notes and rests with their place
  const lines = parts.map((bars) => {
    const list = [];
    bars.forEach((words, k) => {
      let at = starts[k];
      words.forEach((w, index) => {
        if (/^[!=&%]/.test(w)) return;
        const [, what, length, marks] = w.match(WORD);
        const pitches = what === "r" || what === "-" ? [] : what.split("+").map((n) => pitch(n));
        list.push({ k, index, at, length: +length, marks, rest: what === "r", top: pitches.length ? Math.max(...pitches) : 0,
          bottom: pitches.length ? Math.min(...pitches) : 0, key: pitches.join() });
        at += +length;
      });
    });
    return list;
  });
  const sounding = (line, at) => { // the note of a line that sounds at a position
    let i = 0, j = line.length;
    while (j - i > 1) { const m = (i + j) >> 1; if (line[m].at <= at) i = m; else j = m; }
    return line[i];
  };

  const out = parts.map((bars) => bars.map(() => null));
  lines.forEach((line, p) => {
    const marks = parts[p].map(() => new Map()); // word index -> [before, after]
    let bpm = 0;
    line.forEach((n, i) => {
      const before = [];
      if (p === 0) {
        const m = measured(steps, n.at, n.length);
        if (m && +m.bpm.toFixed(1) !== bpm) before.push("=" + (bpm = +m.bpm.toFixed(1)));
      }
      const after = [];
      marks[n.k].set(n.index, [before, after]);
      if (n.rest) return;
      const tempo = measured(steps, n.at, n.length)?.bpm || 60;
      const seconds = n.length * 15 / tempo;
      const whole = level(n.at + Math.min(n.length, 4) / 2);
      let v = p === 0 ? whole : 0.9 * (whole / 0.9) ** 0.85 * BALANCE[p];

      // its own melody: higher than its surroundings is louder
      let sum = 0, weight = 0;
      for (let j = i; j >= 0 && n.at - line[j].at <= 32; j--) if (!line[j].rest) { sum += line[j].top * line[j].length; weight += line[j].length; }
      for (let j = i + 1; j < line.length && line[j].at - n.at <= 32; j++) if (!line[j].rest) { sum += line[j].top * line[j].length; weight += line[j].length; }
      v *= 1 + (p === 0 ? 0.01 : 0.022) * clamp(n.top - sum / weight, -8, 8);

      const offset = n.at - starts[n.k], prev = line[i - 1], next = line[i + 1];
      const joined = prev && !prev.rest;
      if (offset === 0) v *= p === 0 ? 1.04 : 1.1; // the beat
      else if (offset % 2) v *= 0.95;
      if (p > 0 && joined && n.length <= prev.length / 2) v *= 0.84; // long, short: the short one is light
      if (p > 0 && joined && n.key === prev.key) v *= 0.92; // a repeated note
      const phraseEnd = !next || next.rest;
      if (phraseEnd) v *= 0.86;
      if (p !== 3) { // a dissonance against the bass is leaned on
        const bass = sounding(lines[3], n.at);
        if (!bass.rest && [1, 2, 6, 10, 11].includes((n.top - bass.bottom + 120) % 12)) v *= 1.09;
      }
      if (p > 0) { // an accompanying line comes forward while the solo rests or holds
        const lead = sounding(lines[0], n.at);
        if (lead.rest || lead.length * 15 / tempo > 1.2) v *= 1.15;
      }
      v = clamp(v, 0.22, 1.45);

      // a long note starts a little under its level, grows and falls back
      if (seconds >= 0.6 && !n.marks.includes("'")) {
        v *= 0.88;
        const peak = 1.2 + 0.08 * clamp((seconds - 0.6) / 1.5, 0, 1), end = phraseEnd ? 0.6 : 0.92;
        const shape = (x) => x < 0.45 ? 1 + (peak - 1) * Math.sin(Math.PI / 2 * x / 0.45) : end + (peak - end) * Math.cos(Math.PI / 2 * (x - 0.45) / 0.55);
        for (const x of seconds < 1.8 ? [0.45, 1] : [0.22, 0.45, 0.72, 1]) {
          const follow = clamp(level(n.at + x * n.length) / whole, 0.6, 1.5);
          after.push(`%${x}:${+clamp(shape(x) * follow, 0.4, 1.27).toFixed(2)}`);
        }
      }
      before.push("!" + +v.toFixed(3));
    });
    out[p] = parts[p].map((words, k) => words.flatMap((w, index) => {
      if (w[0] === "!" || w[0] === "=" || w[0] === "%") return []; // the marks of the edition give way
      const found = marks[k].get(index);
      return found ? [...found[0], w, ...found[1]] : [w];
    }));
  });
  return out;
}

// { parts: [solo, violin II, violin III, cello], each a list of bars (lists of words) in playing order }
export function arrange({ number, tempo, start, vib }, { plain = false } = {}) {
  const state = { length: 2 };
  const solo = source("score.ts", "SCORE_" + number).split("|").map((bar) => explicit(bar, state));
  const acc = source("accomp.ts", "ACC_" + number).trim().split("\n");
  if (solo.length !== acc.length) throw new Error(`movement ${number}: ${solo.length} solo bars, ${acc.length} accompaniment bars`);
  const others = [[], [], []];
  for (const line of acc) {
    const [up, bass] = line.split(" / ");
    const words = (text) => explicit(text, { length: 2 });
    const [a, b] = number === "I" ? up.split(" ; ").map(words) : split(words(up));
    others[0].push(a); others[1].push(b); others[2].push(words(bass));
  }

  // the dynamic, tempo and vibrato in force at the start of each written bar
  let level = start, bpm = tempo, shake = vib;
  const at = solo.map((words) => {
    const before = { level, bpm, shake };
    for (const w of words) { if (w[0] === "!") level = +w.slice(1); if (w[0] === "=") bpm = +w.slice(1); if (w[0] === "&") shake = +w.slice(1); }
    return before;
  });

  const parts = [[], [], [], []], order = [], softs = [];
  let now = { level: start, bpm: tempo, shake: vib };
  for (const [bar, soft, replaced] of form(number, solo)) {
    order.push(bar);
    softs.push(soft);
    const scale = (v) => "!" + +(v * soft).toFixed(3);
    const head = [];
    if (at[bar].bpm !== now.bpm) head.push("=" + at[bar].bpm);
    if (at[bar].shake !== now.shake) head.push("&" + at[bar].shake);
    head.push(scale(at[bar].level));
    now = { ...at[bar] };
    const words = (replaced || solo[bar]).map((w) => {
      if (w[0] === "=") now.bpm = +w.slice(1);
      if (w[0] === "&") now.shake = +w.slice(1);
      return w[0] === "!" ? scale(+w.slice(1)) : w;
    });
    parts[0].push([...head, ...words]);
    for (let p = 0; p < 3; p++) parts[p + 1].push(others[p][bar]);
  }
  const curves = plain ? null : JSON.parse(readFileSync(join(here, "expression.json"), "utf8")).movements[number];
  // order: the written bar each played bar is
  return { number, tempo, start, vib, parts: curves ? interpret(parts, order, softs, curves) : parts, order };
}
