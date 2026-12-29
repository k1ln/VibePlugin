#!/usr/bin/env node
// Joins dsp/{tables,violin}.ts with plugin.ts (the violin) or ensemble.ts (Rosinwood Strings) and compiles both.
//   node factory/rosinwood/build.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const read = (f) => readFileSync(join(here, "dsp", f), "utf8");
for (const [last, source, wasm] of [["plugin.ts", "assembly.ts", "rosinwood.wasm"], ["ensemble.ts", "strings.ts", "strings.wasm"]]) {
  writeFileSync(join(here, source), ["tables.ts", "violin.ts", last].map(read).join("\n"));
  execFileSync("node", [join(here, "../../compiler/asc-driver.mjs"), join(here, source), join(here, wasm)], { stdio: "inherit" });
}
