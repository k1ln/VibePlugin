#!/usr/bin/env node
// node factory/sawrise/build.mjs   -> build/assembly.ts, build/sawrise.wasm, gui.html, spec.json, midi/*.mid
//   --pack                          -> also the .vstai here and in the web gallery, with the sounds and the MIDI files
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as params from "./params.mjs";
import { presets } from "./presets.mjs";
import { tunes, toMidi } from "./tunes.mjs";
const { P, C, SLOTS } = params;
const here = dirname(fileURLToPath(import.meta.url)), root = join(here, "../..");
const rd = (f) => readFileSync(join(here, f), "utf8"), wr = (f, x) => writeFileSync(join(here, f), x);
mkdirSync(join(here, "build"), { recursive: true });

const f32 = (v) => (/[.e]/.test(String(v)) ? String(v) : v + ".0");
const all = tunes.flatMap((t) => t.notes); let at = 0;
const first = tunes.map((t) => { const x = at; at += t.notes.length; return x; }).concat(all.length);
const ints = (name, a) => `const ${name}: StaticArray<i32> = [${a.join(",")}];`;
wr("build/assembly.ts", [
  "// Written by factory/sawrise/build.mjs from factory/sawrise/dsp: do not edit.",
  `const NUM_PARAMS: i32 = ${P.length};`, `const NCTRL: i32 = ${C.length};`, `const SIDES: i32 = ${params.SIDES};`, `const MAXOSC: i32 = ${params.MAXOSC};`, ...C.map((p) => `const P_${p.key}: i32 = ${p.index};`),
  ints("SFIRST", SLOTS.map((_, i) => SLOTS.slice(0, i).reduce((n, s) => n + s.length, 0)).concat(SLOTS.flat().length)), ints("FC", SLOTS.flat().map((f) => f[0])), ints("FN", SLOTS.flat().map((f) => f[1])), ints("FK", SLOTS.flat().map((f) => f[2])),
  `const CMIN: StaticArray<f32> = [${C.map((c) => f32(c.min))}];`, `const CMAX: StaticArray<f32> = [${C.map((c) => f32(c.max))}];`,
  `function setDefaults(): void {\n${P.map((p) => `  params[${p.index}] = ${f32(p.default)};`).join("\n")}\n}`,
  `const NTUNES: i32 = ${tunes.length};`, ints("OWN", params.OWN), ints("DUB", params.PATTERNS.flatMap((p) => p.slice(1))), ints("TB0", tunes.map((t) => t.build?.[0] ?? 0)), ints("TB1", tunes.map((t) => t.build?.[1] ?? 0)), ints("THALF", tunes.map((t) => (t.half ? 1 : 0))), ints("TBPM", tunes.map((t) => t.bpm)), ints("TLEN", tunes.map((t) => t.ticks)), ints("TFIRST", first),
  ints("TT", all.map((n) => n.t)), ints("TL_", all.map((n) => n.len)), ints("TK", all.map((n) => (n.n << 4) | Math.round(n.v * 15))), ints("TP", all.map((n) => n.part)),
  rd("dsp/main.ts"), rd("dsp/filter.ts"), rd("dsp/fx.ts"), rd("dsp/drop.ts"), rd("dsp/finish.ts"), rd("dsp/tune.ts")].join("\n"));
execFileSync("node", [join(root, "compiler/asc-driver.mjs"), join(here, "build/assembly.ts"), join(here, "build/sawrise.wasm")], { stdio: "inherit" });

for (const t of tunes) wr(`midi/${t.id}.mid`, toMidi(t));
const host = presets.map(({ c, ...p }) => p);
const data = { C, SLOTS, MAXOSC: params.MAXOSC, WAVES: params.WAVES, FILTERS: params.FILTERS, LISTS: params.LISTS, OWN: params.OWN, STEPS: params.STEPS, BUILD: params.BUILD, PATTERNS: params.PATTERNS.map((p) => p.slice(1)), SETUP: params.SETUP, presets: host, tunes: tunes.map(({ id, title, kind, bpm }) => ({ id, title, kind, bpm })) };
if (existsSync(join(here, "gui/template.html")))
  wr("gui.html", rd("gui/template.html").replace("/*fonts*/", () => rd("gui/fonts.css")).replace("/*style*/", () => rd("gui/style.css")).replace("/*data*/", () => "var D=" + JSON.stringify(data) + ";").replace("/*app*/", () => rd("pack.js").replace(/^export /gm, "") + rd("gui/app.js")));
const explanation = "A supersaw synth you play with by hand: every supersaw is a bar around the note you play. Drag a bar sideways to detune it and up or down for its loudness, spread them all at once, or snap them to notes to build chords and octaves. Up to 41 supersaws, each a stack of its own, six oscillator types, two filters with nine types, ADSR envelopes, overdrive, distortion, trance gate, pump, synced wobble with a talking growl, build-up and drop with half-time drums, a second layer, multiband glue, mono bass, chorus, delay and reverb. Nine tunes are built in, and you can drop in your own MIDI file.";
wr("spec.json", JSON.stringify({ name: "Sawrise", isInstrument: true, explanation, assembly: "factory/sawrise/build/assembly.ts", out: "factory/sawrise/x.vstai", guiFile: "factory/sawrise/gui.html", publishedAt: 1798588800000, theme: { accent: "#bdf5d6", accent2: "#f4a9b8" }, params: P }, null, 2));

if (process.argv.includes("--pack")) {
  execFileSync("node", [join(root, "factory/tools/pack-vstai.mjs"), join(here, "spec.json")], { stdio: "inherit", cwd: root });
  for (const f of [join(here, "sawrise.vstai"), join(root, "docs/gallery/data/sawrise.vstai")]) { const doc = JSON.parse(readFileSync(f, "utf8")); doc.presets = host; writeFileSync(f, JSON.stringify(doc, null, 2)); }
  const idx = join(root, "docs/gallery/midi/index.json"), dir = join(root, "docs/gallery/midi/trance"); mkdirSync(dir, { recursive: true });
  for (const t of tunes) writeFileSync(join(dir, t.id + ".mid"), toMidi(t));
  const others = JSON.parse(readFileSync(idx, "utf8")).filter((e) => !e.id.startsWith("trance-"));
  const mine = tunes.map((t, i) => ({ id: "trance-" + t.id, title: t.title + " (trance)", ...(t.kind === "Classic" ? { composer: t.title.split(":")[0] } : {}), group: "Trance", seconds: Math.round(t.bars * 240 / t.bpm), full: `trance/${t.id}.mid`, files: [{ file: `trance/${t.id}.mid` }], credit: t.kind === "Classic" ? "Trance arrangement written for Sawrise; the composition is in the public domain" : "Written for Sawrise" }));
  writeFileSync(idx, JSON.stringify([...others, ...mine], null, 1) + "\n");
}
