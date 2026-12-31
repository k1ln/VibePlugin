#!/usr/bin/env node
// Copies Rosewood (Violin and Strings) into its own repository, https://github.com/k1ln/Rosewood.
//
//     node scripts/rosewood-repo.mjs ../Rosewood
//
// The source lives here, in factory/rosinwood and factory/human; the other repository is a copy that builds by itself.
// Folders keep their places so that nothing has to be rewritten, only the old spelling "rosinwood" becomes "rosewood".
// What git ignores here (recordings, renders, caches) never goes along, nor the Purcell arrangement (its edition is not for commercial use). Commit and push over there by hand.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, chmodSync, statSync, renameSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = resolve(dirname(fileURLToPath(import.meta.url)), ".."), to = resolve(process.argv[2] || join(here, "../Rosewood"));
if (!existsSync(join(to, ".git"))) { console.error(`${to} is not a git repository`); process.exit(1); }
const git = (...a) => execFileSync("git", a, { cwd: here, encoding: "utf8" }).split("\n").filter(Boolean);
const pieces = ["bach-air-rosewood", "vivaldi-summer-rosewood", "vivaldi-summer-presto", "vivaldi-summer-presto-orchestra", "tartini-devils-trill", "tartini-devils-trill-1798", "tartini-devils-trill-rosewood", "folk-the-boatman", "folk-bonny-at-morn", "folk-the-guard-came-running"];
const files = [
  ...git("ls-files", "-co", "--exclude-standard", "factory/rosinwood", "factory/human").filter((f) => !/__pycache__|\.pyc$|purcell\.py$|REPOSITORY\.md$|rosinwood\/site\//.test(f) && existsSync(join(here, f))),
  "LICENSE", "compiler/asc-driver.mjs", "factory/tools/pack-vstai.mjs", "factory/tools/sound-bar.mjs", "ui/sound-bar.js",
  ...["midi.js", "human.js", "soloist.js", "soloist.bin"].map((f) => `docs/gallery/${f}`),
  ...pieces.map((f) => `docs/gallery/midi/${f}.mid`), "docs/gallery/midi/concert/bach-air-on-the-g-string.mid", "docs/gallery/midi/concert/vivaldi-the-four-seasons-summer.mid",
  ...["violin", "strings"].flatMap((f) => [`docs/gallery/data/rosewood-${f}.vstai`, `docs/gallery/shots/rosewood-${f}.jpg`]),
];
const name = (s) => s.replaceAll("rosinwood", "rosewood").replaceAll("Rosinwood", "Rosewood").replaceAll("ROSINWOOD", "ROSEWOOD");
const audio = join(to, "docs/audio"), kept = join(to, ".audio"); if (existsSync(audio)) renameSync(audio, kept);
for (const old of ["factory", "docs", "compiler", "ui"]) rmSync(join(to, old), { recursive: true, force: true });
for (const f of files) {
  const from = join(here, f), out = join(to, name(f)); mkdirSync(dirname(out), { recursive: true });
  if (/\.(mjs|js|ts|py|sh|md|json|html|c|txt)$|\.gitignore$/.test(f)) { writeFileSync(out, name(readFileSync(from, "utf8"))); chmodSync(out, statSync(from).mode); } else copyFileSync(from, out);
}
// the web page (GitHub Pages, from docs) and the pieces to hear on it, out of the recordings in demo, if they are here
const site = join(here, "factory/rosinwood/site"); for (const f of readdirSync(site)) copyFileSync(join(site, f), join(to, "docs", f)); writeFileSync(join(to, "docs/.nojekyll"), "");
{ // the version under the headline is the one the plugins are built with
  const page = join(to, "docs/index.html"), version = readFileSync(join(here, "scripts/export-native.py"), "utf8").match(/"rosewood-strings": "([\d.]+)"/)[1];
  writeFileSync(page, readFileSync(page, "utf8").replace(/>Version [\d.]+</, `>Version ${version}<`).replace(/>v[\d.]+</, `>v${version}<`));
}
if (existsSync(kept)) renameSync(kept, audio); else mkdirSync(audio);
for (const [f, out, from, long] of [["vivaldi-summer-presto-orchestra", "summer-presto"], ["tartini-devils-trill", "devils-trill", 795, 100], ["vivaldi-summer-whole", "summer-whole"], ["tartini-devils-trill-1798", "devils-trill-1798"], ["bach-air", "air"], ["folk-the-boatman", "the-boatman"]]) {
  const wav = join(here, "factory/rosinwood/demo", f + ".wav"); if (!existsSync(wav)) continue;
  execFileSync("ffmpeg", ["-v", "error", "-y", ...(long ? ["-ss", from, "-t", long] : []), "-i", wav, ...(long ? ["-af", `afade=t=in:d=0.3,afade=t=out:st=${long - 3}:d=3`] : []), "-map_metadata", "-1", "-b:a", "160k", join(audio, out + ".mp3")].map(String));
}
writeFileSync(join(to, "README.md"), readFileSync(join(here, "factory/rosinwood/REPOSITORY.md"), "utf8"));
writeFileSync(join(to, "package.json"), JSON.stringify({ name: "rosewood", private: true, type: "module", license: "MIT", scripts: { build: "node factory/rosewood/pack.mjs", test: ["params", "strings", "playing", "ensemble"].map((t) => `node factory/rosewood/tests/${t}.mjs`).join(" && ") }, devDependencies: { assemblyscript: "^0.27.30" } }, null, 2) + "\n");
writeFileSync(join(to, ".gitignore"), "node_modules/\npackage-lock.json\n__pycache__/\n.DS_Store\n/audio/\n");
console.log(`${files.length} files -> ${to}`);
