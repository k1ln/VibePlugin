// The score's notes bar by bar, for measure.py: [start and length in sixteenths, MIDI note, part],
// part 4 being the upper note of a trill, with the tempo marked for each bar.
import { MOVEMENTS, arrange, pitch } from "./arrange.mjs";

console.log(JSON.stringify(MOVEMENTS.map((movement) => {
  const m = arrange(movement, { plain: true });
  let bpm = movement.tempo;
  const seen = new Set();
  const bars = [];
  m.order.forEach((source, k) => {
    for (const w of m.parts[0][k]) if (w[0] === "=") { bpm = +w.slice(1); break; }
    if (seen.has(source)) return; // the written bars, once each, in the order first played
    seen.add(source);
    const notes = [];
    let length = 0;
    m.parts.forEach((part, p) => {
      let at = 0;
      for (const w of part[k]) {
        if (/^[!=&]/.test(w)) continue;
        const [, what, len] = w.match(/^([^:~'>^/{]+):([\d.]+)/);
        if (what !== "r" && what !== "-") for (const n of what.split("+")) notes.push([at, +len, pitch(n), p]);
        const upper = w.match(/\{([^}]+)\}/);
        if (upper) notes.push([at, +len, pitch(upper[1]), 4]);
        at += +len;
      }
      length = Math.max(length, at);
    });
    bars.push({ source, length, notes, bpm });
  });
  return { number: m.number, bars };
})));
