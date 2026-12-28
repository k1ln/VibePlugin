#!/usr/bin/env node
// Joins dsp/{tables,violin,plugin}.ts into assembly.ts and compiles rosinwood.wasm.
//   node factory/rosinwood/build.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const read = (f) => readFileSync(join(here, "dsp", f), "utf8");
writeFileSync(join(here, "assembly.ts"), ["tables.ts", "violin.ts", "plugin.ts"].map(read).join("\n"));
execFileSync("node", [join(here, "../../compiler/asc-driver.mjs"), join(here, "assembly.ts"), join(here, "rosinwood.wasm")], { stdio: "inherit" });
