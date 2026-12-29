#!/usr/bin/env node
// Rosinwood Violin (assembly.ts, gui.html, spec.json) and Rosinwood Strings (strings.ts, gui-strings.html, spec-strings.json)
// -> their .vstai, here and in the web gallery.
//   node factory/rosinwood/pack.mjs && node scripts/build-gallery.mjs
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "../..");
execFileSync("node", [join(here, "build.mjs")], { stdio: "inherit" });
for (const spec of ["spec.json", "spec-strings.json"]) execFileSync("node", [join(root, "factory/tools/pack-vstai.mjs"), join(here, spec)], { stdio: "inherit", cwd: root });

// pack-vstai does not carry presets over: add them to both copies. 0 style, 12 hall, 13 legato.
const preset = (name, style, more = {}) => ({ name, values: { 0: style, 12: 0.5, 13: 0, ...more } });
const presets = [
  preset("Violin", 0), preset("Solo legato", 0, { 13: 1 }), preset("Molto vibrato", 2, { 13: 1 }),
  preset("Spiccato", 4), preset("Staccato", 5), preset("Martele", 6), preset("Pizzicato", 7), preset("Tremolo", 3), preset("Con sordino", 13),
  preset("Sul ponticello", 11), preset("Harmonics", 14), preset("Concert hall", 0, { 12: 0.75, 21: 0.68, 22: 0.45 }), preset("Ringing", 0, { 1: 0.75, 24: 0.75 }),
  preset("Folk fiddle", 1, { 5: 0.85, 16: 0.95, 18: 0.7, 19: 0.85, 12: 0.3 }), preset("Clean and even", 0, { 5: 0.25, 16: 0.2, 19: 0.1 }),
];
for (const file of [join(here, "rosinwood-violin.vstai"), join(root, "docs/gallery/data/rosinwood-violin.vstai")]) {
  const doc = JSON.parse(readFileSync(file, "utf8"));
  doc.presets = presets;
  writeFileSync(file, JSON.stringify(doc, null, 2));
}

// 0 section, 1 style, 2 players, 16 hall, 17 its length
const strings = (name, values = {}) => ({ name, values: { 0: 0, 1: 0, 2: 1, 16: 0.5, 17: 0.45, ...values } });
const ensemble = [
  strings("String orchestra"), strings("Chamber orchestra", { 2: 0.5 }), strings("One to a part", { 2: 0, 16: 0.45 }), strings("Violins I", { 0: 2 }), strings("Violas", { 0: 4 }),
  strings("Cellos", { 0: 5 }), strings("Basses", { 0: 6 }), strings("Tremolo", { 1: 3 }), strings("Spiccato", { 1: 4 }), strings("Pizzicato", { 1: 7 }), strings("Con sordino", { 1: 13, 5: 0.8 }),
  strings("Large hall", { 16: 0.7, 17: 0.68 }), strings("Dry and close", { 16: 0.15, 19: 0.7 }),
];
const midiParts = JSON.parse(readFileSync(join(here, "strings-parts.json"), "utf8"));
for (const file of [join(here, "rosinwood-strings.vstai"), join(root, "docs/gallery/data/rosinwood-strings.vstai")]) {
  const doc = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({ ...doc, presets: ensemble, midiParts }, null, 2));
}
