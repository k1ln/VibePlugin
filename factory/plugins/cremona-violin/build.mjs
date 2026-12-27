#!/usr/bin/env node
// Joins the sources into assembly.ts (the one file a .vstai carries) and packs the plugin.
//   node factory/plugins/cremona-violin/build.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { MOVEMENTS, arrange } from "./arrange.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "../../..");
// score.ts goes in with its repeats written out, and accomp.ts as one text per movement and part
let score = readFileSync(join(here, "score.ts"), "utf8");
const arranged = MOVEMENTS.map((movement) => arrange(movement));
const lines = (bars) => bars.map((words) => words.join(" ")).join(" |\n");
for (const m of arranged) {
  score = score.replace(new RegExp(`(const SCORE_${m.number}: string = \`)[\\s\\S]*?\``), (_, head) => `${head}\n${lines(m.parts[0])}\n\``);
}
const accompaniment = arranged.flatMap((m) => [1, 2, 3].map((p) => `const ACC_${m.number}_${p}: string = \`\n${lines(m.parts[p])}\n\`;\n`)).join("") +
  "function accompaniment(movement: i32, part: i32): string {\n" +
  arranged.map((m, i) => [1, 2, 3].map((p) => `  if (movement == ${i} && part == ${p - 1}) return ACC_${m.number}_${p};`).join("\n")).join("\n") +
  '\n  return "";\n}\n';
const read = (f) => readFileSync(join(here, f), "utf8");
writeFileSync(join(here, "assembly.ts"), [read("model.ts"), read("sequencer.ts"), score, accompaniment, read("take.ts"), read("plugin.ts")].join("\n"));
execFileSync("node", [join(root, "factory/tools/pack-vstai.mjs"), join(here, "spec.json")], { stdio: "inherit", cwd: root });

// pack-vstai does not carry presets over: add them to both copies
const spec = JSON.parse(readFileSync(join(here, "spec.json"), "utf8"));
for (const file of [join(here, "cremona-violin.vstai"), join(root, "docs/gallery/data/cremona-violin.vstai")]) {
  const doc = JSON.parse(readFileSync(file, "utf8"));
  doc.presets = spec.presets;
  doc.midiParts = ["Violin", "Viola", "Cello"]; // the gallery's MIDI player offers these per part
  writeFileSync(file, JSON.stringify(doc, null, 2));
}
