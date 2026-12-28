#!/usr/bin/env node
// assembly.ts + gui.html + spec.json -> rosinwood-violin.vstai, here and in the web gallery.
//   node factory/rosinwood/pack.mjs && node scripts/build-gallery.mjs
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "../..");
execFileSync("node", [join(here, "build.mjs")], { stdio: "inherit" });
execFileSync("node", [join(root, "factory/tools/pack-vstai.mjs"), join(here, "spec.json")], { stdio: "inherit", cwd: root });

// pack-vstai does not carry presets over: add them to both copies. 0 style, 1 violin, 12 room, 13 legato solo.
const preset = (name, style, violin, more = {}) => ({ name, values: { 0: style, 1: violin, 12: 0.5, 13: 0, ...more } });
const presets = [
  preset("Violin A", 0, 0), preset("Violin B", 0, 1),
  preset("Solo legato", 0, 0, { 13: 1 }), preset("Molto vibrato", 2, 1, { 13: 1 }),
  preset("Spiccato", 4, 0), preset("Staccato", 5, 1), preset("Martele", 6, 1),
  preset("Pizzicato", 7, 0), preset("Tremolo", 3, 0), preset("Con sordino", 13, 1),
  preset("Sul ponticello", 11, 1), preset("Harmonics", 14, 1), preset("Concert hall", 0, 1, { 12: 1 }),
];
for (const file of [join(here, "rosinwood-violin.vstai"), join(root, "docs/gallery/data/rosinwood-violin.vstai")]) {
  const doc = JSON.parse(readFileSync(file, "utf8"));
  doc.presets = presets;
  writeFileSync(file, JSON.stringify(doc, null, 2));
}
