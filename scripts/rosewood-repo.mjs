#!/usr/bin/env node
// Copies Rosewood (Violin and Strings) into its own repository, https://github.com/k1ln/Rosewood.
//
//     node scripts/rosewood-repo.mjs ../Rosewood
//
// The source lives here, in factory/rosinwood and factory/human; the other repository is a copy that builds by itself.
// Folders keep their places so that nothing has to be rewritten, only the old spelling "rosinwood" becomes "rosewood".
// What git ignores here (recordings, renders, caches) never goes along, nor the Purcell arrangement (its edition is not for commercial use). Commit and push over there by hand.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, chmodSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = resolve(dirname(fileURLToPath(import.meta.url)), ".."), to = resolve(process.argv[2] || join(here, "../Rosewood"));
if (!existsSync(join(to, ".git"))) { console.error(`${to} is not a git repository`); process.exit(1); }
const git = (...a) => execFileSync("git", a, { cwd: here, encoding: "utf8" }).split("\n").filter(Boolean);
const pieces = ["bach-air-rosewood", "vivaldi-summer-rosewood", "vivaldi-summer-presto", "vivaldi-summer-presto-orchestra", "tartini-devils-trill", "tartini-devils-trill-1798", "tartini-devils-trill-rosewood", "folk-the-boatman", "folk-bonny-at-morn", "folk-the-guard-came-running"];
const files = [
  ...git("ls-files", "-co", "--exclude-standard", "factory/rosinwood", "factory/human").filter((f) => !/__pycache__|\.pyc$|purcell\.py$|REPOSITORY\.md$/.test(f) && existsSync(join(here, f))),
  "LICENSE", "compiler/asc-driver.mjs", "factory/tools/pack-vstai.mjs", "factory/tools/sound-bar.mjs", "ui/sound-bar.js",
  ...["midi.js", "human.js", "soloist.js", "soloist.bin"].map((f) => `docs/gallery/${f}`),
  ...pieces.map((f) => `docs/gallery/midi/${f}.mid`), "docs/gallery/midi/concert/bach-air-on-the-g-string.mid", "docs/gallery/midi/concert/vivaldi-the-four-seasons-summer.mid",
  ...["violin", "strings"].flatMap((f) => [`docs/gallery/data/rosewood-${f}.vstai`, `docs/gallery/shots/rosewood-${f}.jpg`]),
];
const name = (s) => s.replaceAll("rosinwood", "rosewood").replaceAll("Rosinwood", "Rosewood").replaceAll("ROSINWOOD", "ROSEWOOD");
for (const old of ["factory", "docs", "compiler", "ui"]) rmSync(join(to, old), { recursive: true, force: true });
for (const f of files) {
  const from = join(here, f), out = join(to, name(f)); mkdirSync(dirname(out), { recursive: true });
  if (/\.(mjs|js|ts|py|sh|md|json|html|c|txt)$|\.gitignore$/.test(f)) { writeFileSync(out, name(readFileSync(from, "utf8"))); chmodSync(out, statSync(from).mode); } else copyFileSync(from, out);
}
writeFileSync(join(to, "README.md"), readFileSync(join(here, "factory/rosinwood/REPOSITORY.md"), "utf8"));
writeFileSync(join(to, "package.json"), JSON.stringify({ name: "rosewood", private: true, type: "module", license: "AGPL-3.0-only", scripts: { build: "node factory/rosewood/pack.mjs", test: ["params", "strings", "playing", "ensemble"].map((t) => `node factory/rosewood/tests/${t}.mjs`).join(" && ") }, devDependencies: { assemblyscript: "^0.27.30" } }, null, 2) + "\n");
writeFileSync(join(to, ".gitignore"), "node_modules/\npackage-lock.json\n__pycache__/\n.DS_Store\n/audio/\n");
console.log(`${files.length} files -> ${to}`);
