// Play note lists through "Cremona in Faust" (sletz/faust-violin, AGPL-3.0; not part of this repository) for cremona.py.
// Usage: cremona.mjs DIR, with cremona-engine.js, faust-wasm-dsp.js, dsp/violin.wasm and dsp/violin.json of its web page in DIR.
// stdin: JSON [{notes:[[start,end,midi,velocity 0-1]], dur, reverb}], stdout: float32 L then R per job.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
const dir = process.argv[2], { CremonaEngine, EV } = await import(pathToFileURL(dir + "/cremona-engine.js"));
const module = new WebAssembly.Module(readFileSync(dir + "/dsp/violin.wasm")), json = JSON.parse(readFileSync(dir + "/dsp/violin.json")), SR = 44100, out = [];
for (const job of JSON.parse(readFileSync(0, "utf8"))) {
  const e = new CremonaEngine({ module, json }, SR, 128), ev = [], n = Math.ceil(job.dur * SR), x = new Float32Array(2 * n);
  e.setParams([50, 55, 11, 5.6, 20, 85, 25, 30, job.reverb ?? 12, 75, 100]); // the page's own defaults, its player's human touch in full
  // one event list as its page makes it: loudness as for MIDI notes, the bow a little ahead of the note, lifted where the line rests
  const ns = job.notes.filter((q) => q[2] >= 55 && q[2] <= 100);
  for (let i = 0; i < ns.length; i++) {
    const [a, b, m, v] = ns[i]; let two = 0;
    if (ns[i + 1] && ns[i + 1][0] - a < 0.01) two = ns[++i][2];
    const next = ns[i + 1]?.[0] ?? Infinity;
    ev.push(Math.max(0, a - 0.012), EV.DYN, 0.35 + v * 1.1, 0.02, 0, -1, 0);
    ev.push(Math.max(0, a - 0.012), EV.NOTE, m, 0, b - a > 0.45 ? 0.03 : 0.018, -1, two);
    if (next - b > 0.06) ev.push(b, EV.LIFT, 0.07, 0, 0, -1, 0);
  }
  ev.push(job.dur + 1, EV.END, 0, 0, 0, -1, 0);
  e.load(Float64Array.from(ev), 0);
  for (let i = 0; i < n; i += 128) { const k = Math.min(128, n - i); e.render(x.subarray(i, i + k), x.subarray(n + i, n + i + k), k); }
  out.push(Buffer.from(x.buffer));
}
process.stdout.write(Buffer.concat(out));
