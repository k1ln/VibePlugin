#!/usr/bin/env node
// Checks the AssemblyScript port against the original: the JavaScript model and score player of
// georgi/violin, run in Node. Events, gesture tracks and audio are compared.
//   node factory/plugins/cremona-violin/parity.mjs <index.html of georgi/violin> <plugin.wasm>
// The reference page at the ported commit: https://github.com/georgi/violin, commit
// 5a62250ef0daee3f63b6722683f6cae4d5d797f9 (also reference/ in sletz/faust-violin).
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const [page, wasmPath] = process.argv.slice(2);
if (!page || !wasmPath) { console.error("usage: parity.mjs <index.html> <plugin.wasm>"); process.exit(2); }
const html = readFileSync(page, "utf8");

const between = (from, to) => { const i = html.indexOf(from); const j = html.indexOf(to, i + from.length); return html.slice(i + from.length, j); };
const model = between('<script type="text/plain" id="dsp">', "</script>");
let seq = html.slice(html.indexOf("const TAKE = {"), html.indexOf("</script>", html.indexOf("const TAKE = {")));

// the trill notation, which the original does not have, added to its score player
const patch = (from, to) => { if (!seq.includes(from)) throw new Error("reference changed: " + from); seq = seq.replace(from, () => to); };
patch("add(0, EV.DYN, piece.start ?? 1, 0);\n  for (const tok of piece.score.split(/\\s+/)) {",
  "add(0, EV.DYN, piece.start ?? 1, 0);\n  const src = piece.score.split(/\\s+/).filter(Boolean); for (let x = 0; x < src.length; x++) { const tok = src[x];");
patch("([~'>*^]*)(?:\\/(\\d))?$", "([~'>*^]*)(?:\\/(\\d))?(?:\\{([a-g][#b]?\\d)\\})?$");
patch("const string = m[4] !== undefined ? +m[4] : notes.length > 1 ? placeChord(notes) : -1;",
  "const upper = m[5] ? midiOf(m[5]) : 0, trill = upper !== 0 && T > .1; let string = m[4] !== undefined ? +m[4] : notes.length > 1 ? placeChord(notes) : -1; if (trill && string < 0) string = top < 62 ? 0 : top < 69 ? 1 : top < 76 ? 2 : 3;");
patch("add(on, EV.VIB, Math.max(0, depth), ", "add(on, EV.VIB, trill ? 0 : Math.max(0, depth), ");
patch("vibrato: stacc ? 0 : vib", "vibrato: stacc || trill ? 0 : vib");
patch("} else add(on, EV.NOTE, tune(notes[0]), slur ? 1 : 0, slur ? glide : attack, string, notes[1] ? tune(notes[1]) : 0);",
  `} else {
      const n0 = tune(notes[0]), n1 = notes[1] ? tune(notes[1]) : 0;
      add(on, EV.NOTE, n0, slur ? 1 : 0, slur ? glide : attack, string, n1);
      if (trill) {
        const rest = src.slice(x + 1).find((w) => !/^[!=&|]/.test(w)) || "";
        const next = rest.match(/^([a-g][#b]?\\d(?:\\+[a-g][#b]?\\d)*)[^{]*\\{([a-g][#b]?\\d)\\}$/);
        const goesOn = !!next && midiOf(next[2]) === upper && Math.max(...next[1].split("+").map(midiOf)) === top;
        let c = Math.floor(T / .072); if (goesOn) c = Math.max(2, Math.round(T / .072 / 2) * 2); else { if (c % 2 === 0) c--; c = Math.max(3, c); }
        for (let k = 1; k < c; k++) { const moving = k % 2 ? upper : top, at = on + k * T / c;
          if (notes.length > 1) add(at, EV.NOTE, n0, 1, .008, string, moving); else add(at, EV.NOTE, moving, 1, .008, string, 0); }
      }
    }`);
// the swell, which the original does not have either: "%where:how much" after a note
patch("src.length; x++) { const tok = src[x];", `src.length; x++) { const tok = src[x];
    if (tok[0] === "%") { const [where, much] = tok.slice(1).split(":").map(Number), from = Math.max(noted.reached * noted.T, 0.015);
      add(noted.on + from, EV.DYN, noted.level * much, Math.max(0.01, where * noted.T - from)); noted.reached = where; continue; }`);
patch("const slur = ", "Object.assign(noted, { on, T, level, reached: 0 }); const slur = ");
patch("'|!=&'.includes(tok[0])", "'|!=&%'.includes(tok[0])"); // the phrasing passes it over
seq = "const noted = {};\n" + seq;
const ref = new Function(model + seq + "\nreturn { Violin, perform };")();

// the pieces, read from score.ts
const scoreTs = readFileSync(join(here, "assembly.ts"), "utf8"); // the score as built, repeats written out
const texts = Object.fromEntries([...scoreTs.matchAll(/const (SCORE_\w+): string = `([^`]*)`/g)].map((m) => [m[1], m[2]]));
const pieces = [...scoreTs.matchAll(/new Piece\("(\w+)", ([\d.]+), ([\d.]+), ([\d.]+), ([\d.]+), ([\d.]+), ([\d.]+), ([\d.]+), (SCORE_\w+)\)/g)]
  .map((m) => ({ id: m[1], bpm: +m[2], lead: +m[3], start: +m[4], vib: +m[5], human: +m[6], phrase: +m[7], release: +m[8], score: texts[m[9]] }));
if (pieces.length !== 3) throw new Error("expected three pieces in score.ts, found " + pieces.length);

const SR = 48000, N = 128, DEFAULTS = [50, 55, 11, 5.6, 20, 85, 25, 30, 0, 82, 100];
const module = await WebAssembly.compile(readFileSync(wasmPath));
async function plugin() {
  const e = (await WebAssembly.instantiate(module, { env: { abort() {} } })).exports;
  e.init(SR, N, 2);
  const f32 = () => new Float32Array(e.memory.buffer);
  return { e, param: (i, v) => { f32()[(e.getParamsPtr() >> 2) + i] = v; },
    block: () => { e.process(N); const o = e.getOutputPtr() >> 2, m = f32(); return [m.slice(o, o + N), m.slice(o + 8192, o + 8192 + N)]; },
    display: () => f32().slice(e.getDisplayPtr() >> 2, (e.getDisplayPtr() >> 2) + 16) };
}

let failed = 0;
function compare(name, seconds, setup, step) {
  return (async () => {
    const a = await plugin(); a.param(13, 1); // one voice: the solo violin alone, as in the original
    const b = new ref.Violin(SR); b.setParams(DEFAULTS.map(Math.fround), true); setup(a, b); // the plugin's knobs are 32-bit floats
    let diff = 0, peak = 0, energy = 0, count = 0, at = -1;
    const t0 = process.hrtime.bigint(); let spent = 0n;
    for (let k = 0; k < Math.floor(seconds * SR / N); k++) {
      step(k, a, b);
      const s = process.hrtime.bigint(); const [l, r] = a.block(); spent += process.hrtime.bigint() - s;
      const L = new Float32Array(N), R = new Float32Array(N); b.render(L, R, N);
      for (let i = 0; i < N; i++) {
        const d = Math.max(Math.abs(L[i] - l[i]), Math.abs(R[i] - r[i]));
        if (d > diff) diff = d; if (d > 1e-3 && at < 0) at = (k * N + i) / SR;
        peak = Math.max(peak, Math.abs(l[i]), Math.abs(r[i])); energy += l[i] * l[i]; count++;
        if (!Number.isFinite(l[i])) throw new Error(name + ": not finite");
      }
    }
    const ok = diff < 1e-3 && peak > 0.05;
    if (!ok) failed++;
    console.log(`${ok ? "ok  " : "FAIL"} ${name.padEnd(24)} max diff ${diff.toExponential(1)}  peak ${peak.toFixed(2)}  rms ${Math.sqrt(energy / count).toFixed(3)}  cpu ${(Number(spent) / 1e9 / seconds * 100).toFixed(0)}%` + (at >= 0 ? `  first differs at ${at.toFixed(3)} s` : ""));
  })();
}

// keys: a note, a slur to another, back, release, then an open string
const hz = (m) => Math.fround(440 * 2 ** ((m - 69) / 12));
const on = (a, b, m, prev) => {
  a.e.noteOn(m, hz(m), 0.9);
  b.fire(2, 0.15 + Math.fround(0.9) * 1.35, 0.02, 0, -1, 0); b.fire(6, 0, 0, 0, -1, 0);
  if (prev) b.fire(0, m, 1, 0.025 + 0.004 * Math.abs(m - prev), -1, 0); else b.fire(0, m, 0, 0.04, -1, 0);
};
const sec = (s) => Math.round(s * SR / N);
await compare("keys", 6, () => {}, (k, a, b) => {
  if (k === sec(0.1)) on(a, b, 72);
  if (k === sec(1.2)) on(a, b, 76, 72);
  if (k === sec(2.2)) { a.e.noteOff(76); b.fire(0, 72, 1, 0.035, -1, 0); }
  if (k === sec(3.0)) { a.e.noteOff(72); b.fire(1, 0.07, 0, 0, -1, 0); }
  if (k === sec(3.6)) on(a, b, 55);
  if (k === sec(5.0)) { a.e.noteOff(55); b.fire(1, 0.07, 0, 0, -1, 0); }
});
for (let m = 0; m < 3; m++) {
  const perf = ref.perform(pieces[m]);
  await compare(`movement ${m + 1} (${Math.round(perf.seconds)} s)`, perf.seconds,
    (a, b) => { a.param(12, m + 2); b.load(perf.events, 0.06, perf.track); }, () => {});
}
process.exit(failed ? 1 : 0);
