// Puts the sonata together for the plugin (build.mjs) and the MIDI files (midi.mjs): score.ts and
// accomp.ts, bar by bar, with the repeats taken (the repeated half a little softer). The result has
// an explicit length on every note, so bars can be joined in any order.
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

// { parts: [solo, violin II, violin III, cello], each a list of bars (lists of words) in playing order }
export function arrange({ number, tempo, start, vib }) {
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

  const parts = [[], [], [], []];
  let now = { level: start, bpm: tempo, shake: vib };
  for (const [bar, soft, replaced] of form(number, solo)) {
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
  return { number, tempo, start, vib, parts };
}
