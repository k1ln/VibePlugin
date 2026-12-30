// human.js — a human touch for any MIDI file: only when the notes come and how loud they are.
//
// This is not noise laid over the notes. Violinists who play the same Bach allemande bend time in
// nearly the same places (two different players' tempo curves correlate by about 0.4: factory/human/agree.py), because the
// music asks for it. So the melody is read first, and rules follow it:
//   phrases  cut where the melody rests, holds or leaps, about one breath long
//   climax   the high, long notes of a phrase: loudness grows towards them and falls away after, time presses on, then yields
//   ending   a section broadens over its last bar like someone coming to a stop
//   leaning  the first note of a bar, a peak and the note before a leap get a little more time
//   trills   set off slowly, gather speed, ease off, and swell
// What is left to chance is small and slow (pink), and goes on when a section is repeated, so no two times are alike.
// `amount` 0 = the file as written, 0.5 = held back, 1 = as freely as the players measured.

//
// With a Soloist (soloist.js, a network that learnt from real players) tempo and loudness come from it instead of from the
// rules for phrases, climax, endings and leaning; trills and held notes are shaped the same way.

import { features } from "./soloist.js";

const STEP = 0.01;      // seconds
const BREATH = 7;       // seconds of a phrase
const VELOCITY = 0.037; // a decibel, in velocity 0..1
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const smooth = (x) => { const y = clamp(x, 0, 1); return y * y * (3 - 2 * y); };

function dice(seed) {
  let s = seed >>> 0 || 1;
  const roll = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
  return { roll, gauss: () => (roll() + roll() + roll() + roll() - 2) * 1.732 };
}
function pink(d, n, step, size) {
  const x = new Float64Array(n);
  for (const [tau, g] of [[0.8, 0.5], [2.4, 0.6], [8, 0.6]]) {
    let y = d.gauss() * 0.7;
    for (let i = 0; i < n; i++) { y += -y * step / tau + Math.sqrt(2 * step / tau) * d.gauss(); x[i] += g * y * size; }
  }
  return x;
}

// quick to and fro between two neighbouring keys: [first, last] note of every trill
function trills(notes) {
  const out = [];
  for (let i = 0; i + 4 < notes.length;) {
    let j = i + 1;
    while (j < notes.length && Math.abs(notes[j].note - notes[j - 1].note) <= 2 && notes[j].note !== notes[j - 1].note
      && (j < i + 2 || notes[j].note === notes[j - 2].note) && notes[j].on - notes[j - 1].on < 0.14 && notes[j].on > notes[j - 1].on + 0.01) j++;
    if (j - i >= 6) { out.push([i, j - 1]); i = j; } else i++;
  }
  return out;
}

// the upper line of some notes, a trill counted as the one note it is
function melody(notes) {
  const skip = new Set(), line = [];
  for (const [a, b] of trills(notes)) { for (let i = a; i <= b; i++) skip.add(i); line.push([notes[a].on, notes[b].off, notes[a].note]); }
  notes.forEach((n, i) => { if (!skip.has(i)) line.push([n.on, n.off, n.note]); });
  line.sort((a, b) => a[0] - b[0] || b[2] - a[2]);
  const top = [];
  for (const x of line) {
    const last = top[top.length - 1];
    if (last && x[0] - last[0] < 0.045) { if (x[2] > last[2]) { last[2] = x[2]; last[1] = Math.max(last[1], x[1]); } }   // a chord, a broken one or a grace note
    else if (!last || x[1] > last[1] || x[2] >= last[2]) top.push([...x]);
  }
  return top;
}

// Cuts a..b where the melody breathes: the cheapest of all ways to cut it.
function phrases(line, a, b, beat, bars) {
  const n = line.filter((x) => x[0] >= a - 1e-6 && x[0] < b - 1e-6);
  if (n.length < 4) return [[a, b]];
  const cut = [[a, 0]]; let bar = 0;
  for (let i = 2; i < n.length - 1; i++) {
    const t = n[i][0], before = t - n[i - 1][0]; let sum = 0, many = 0;
    for (let j = Math.max(0, i - 6); j < Math.min(n.length - 1, i + 6); j++) if (j !== i - 1) { sum += n[j + 1][0] - n[j][0]; many++; }
    const s = Math.max(0, Math.log2(Math.max(before, 0.02) / Math.max(0.02, sum / many))) + 1.5 * clamp((t - n[i - 1][1]) / beat, 0, 1) + 0.4 * Math.min(1, Math.abs(n[i][2] - n[i - 1][2]) / 12);
    while (bar + 1 < bars.length && bars[bar + 1].t <= t + 0.02) bar++;
    const on = Math.abs(t - bars[bar].t) < 0.02;
    if (on || s > 0.5) cut.push([t, s + (on ? 0.45 : 0)]);
  }
  cut.push([b, 0]);
  const best = [[0, 0]];
  for (let j = 1; j < cut.length; j++) {
    let low = [Infinity, 0];
    for (let i = j - 1; i >= 0; i--) {
      const d = cut[j][0] - cut[i][0], cost = best[i][0] + 1.6 * Math.log(Math.max(0.05, d / BREATH)) ** 2 - cut[j][1];
      if (cost < low[0]) low = [cost, i];
      if (d > 4 * BREATH) break;
    }
    best.push(low);
  }
  const out = [];
  for (let j = cut.length - 1; j > 0; j = best[j][1]) out.push([cut[best[j][1]][0], cut[j][0]]);
  return out.reverse();
}

// Writes what the network would do into T (log of how much longer) and L (dB), section by section.
function learnt(net, who, sorted, lead, bars, amount, d, T, L, at) {
  // what it reads: the leading part, a trill as the one note it is; where that part is silent, the others
  const plain = (notes) => { const gone = new Set(), out = []; for (const [a, b] of trills(notes)) { for (let i = a; i <= b; i++) gone.add(i); out.push({ on: notes[a].on, off: notes[b].off, note: notes[a].note }); } return out.concat(notes.filter((_, i) => !gone.has(i))).sort((a, b) => a.on - b.on); };
  const own = plain(sorted[lead]), rest = sorted.flatMap((n, i) => (i === lead ? [] : plain(n))).sort((a, b) => a.on - b.on), quiet = [];
  let till = 0; for (const n of own) { if (n.on - till > 1.5) quiet.push([till, n.on]); till = Math.max(till, n.off); } quiet.push([till, Infinity]);
  const read = own.concat(rest.filter((n) => quiet.some(([a, b]) => n.on >= a - 0.02 && n.on < b - 0.02))).sort((a, b) => a.on - b.on);
  // sections: up to a marker or where metre or tempo change for good; short ones go with the next
  const cuts = [0];
  bars.forEach((b, i) => { if (!i) return; const p = bars[i - 1], q = b.length / b.quarters / (p.length / p.quarters); if (p.end || (Math.abs(Math.log(q)) > 0.18 || (b.quarters !== p.quarters && i > 1)) && bars.slice(i, i + 3).every((x) => Math.abs(x.length / b.length - 1) < 0.12)) cuts.push(i); });
  for (let c = 0; c < cuts.length;) {
    const from = cuts[c]; let e = c + 1;
    while (e < cuts.length && bars[cuts[e]].t - bars[from].t < 18) e++;
    if (e < cuts.length && e === cuts.length - 1 && bars[bars.length - 1].t + bars[bars.length - 1].length - bars[cuts[e]].t < 18) e++;
    const s = bars.slice(from, e < cuts.length ? cuts[e] : bars.length); c = e;
    section(net, who, read, s, amount, d, T, L, at);
  }
}
function section(net, who, read, s, amount, d, T, L, at) {
  const speed = s.map((b) => b.length / b.quarters).sort((a, b) => a - b), q = speed[speed.length >> 1], size = s.map((b) => b.quarters).sort((a, b) => a - b)[s.length >> 1];
  const three = [1.5, 3, 4.5, 6].includes(size), step = (size === 1.5 ? [1.5, 0.5] : size === 3 ? [1, 1.5, 0.5, 3] : three ? [1.5, 0.5, 3] : [1, 0.5, 2, 0.25, 4]).reduce((a, u) => (Math.abs(Math.log(u * q / 0.6)) < Math.abs(Math.log(a * q / 0.6)) ? u : a));
  // beats in quarters from the start of the section; an incomplete bar counts back from its end
  const G = [], phase = [], bar = [], when = []; let o = 0; const start = [];
  for (const b of s) {
    start.push(o); const whole = b.quarters >= size - 0.01, off = whole ? 0 : size - b.quarters, first = Math.ceil(off / step - 1e-6) * step;
    for (let u = first; u < off + b.quarters - 0.01; u += step) { G.push(o + u - off); phase.push((u % size) / size); bar.push(size); when.push(b.t + (u - off) / b.quarters * b.length); }
    o += b.quarters;
  }
  if (G.length < 8) return;
  const t0 = s[0].t, end = s[s.length - 1].t + s[s.length - 1].length; let k = 0;
  const beat = (t) => { while (k + 1 < s.length && t >= s[k + 1].t - 1e-4) k++; while (k && t < s[k].t - 1e-4) k--; return start[k] + (t - s[k].t) / s[k].length * s[k].quarters; };
  const notes = read.filter((n) => n.on >= t0 - 0.01 && n.on < end - 0.01).map((n) => { const a = beat(n.on); return [a, Math.max(0.03, beat(Math.min(n.off, end - 0.001)) - a), n.note]; }).sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  if (notes.length < 6) return;
  const N = G.length, X = features({ G: [...G, o], step, usual: step * q, phase, bar, notes }), style = who ? net.players[who - 1].style : net.head.usual;
  const shared = net.common(X), takes = net.play(X, style, who, { roll: d.roll, takes: 6 });
  const flat = (v) => { const m = v.reduce((a, b) => a + b, 0) / N, r = Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / N) || 1; return v.map((x) => (x - m) / r); };
  const free = who ? Math.exp(style[0] - net.head.usual[0]) : 1, wide = who ? Math.exp(style[2] - net.head.usual[2]) : 1;
  [[T, 0.2 * free, 0.85, 0.75], [L, 5.5 * wide, 5, 11]].forEach(([out, much, least, most], j) => {
    const mean = takes[0].map((_, i) => takes.reduce((m, y) => m + y[i][j], 0) / takes.length), a = flat(mean), c = flat(shared.map((y) => y[j])), all = flat(a.map((v, i) => v + c[i]));
    // this one take's own will, without what is only unrest from beat to beat
    const own = takes[0].map((y, i) => y[j] - mean[i]), will = flat(own.map((v, i) => (own[Math.max(0, i - 1)] + 2 * v + own[Math.min(N - 1, i + 1)]) / 4));
    const y = all.map((v, i) => much * amount * clamp(0.92 * v + 0.38 * will[i], -2.6, 3.2));
    let i = 0; const centre = (n) => (when[n] + (n + 1 < N ? when[n + 1] : end)) / 2;
    for (let p = at(t0); p < at(end); p++) {
      const t = p * STEP; while (i + 1 < N && centre(i + 1) <= t) i++;
      if (i + 1 >= N || t < centre(0)) out[p] = clamp(y[i], -least, most);
      else { const f = (t - centre(i)) / (centre(i + 1) - centre(i)); out[p] = clamp(y[i] + (y[i + 1] - y[i]) * f, -least, most); }
    }
  });
}

// parts: as parseMidi gives them; bars: [{ t, quarters, end }] in seconds. Returns new parts; the old ones are left alone.
export function humanize(parts, bars, amount, seed = 1713, soloist = null, who = 0) {
  if (!(amount > 0) || !parts.length) return parts;
  const time = 1.5 * amount, force = 2 * amount, d = dice(seed);
  const sorted = parts.map((p) => [...p.notes].sort((a, b) => a.on - b.on || a.note - b.note));
  const end = Math.max(...sorted.flat().map((n) => n.off)) + 1, size = Math.ceil(end / STEP) + 2;
  // the leading part: the highest of those with much to play
  const most = Math.max(...sorted.map((n) => n.length)), mean = (n) => n.reduce((s, x) => s + x.note, 0) / n.length;
  let lead = -1;
  parts.forEach((p, i) => { if (p.channel !== 9 && sorted[i].length > most * 0.25 && (lead < 0 || /solo/i.test(p.name) > /solo/i.test(parts[lead].name) || /solo/i.test(p.name) === /solo/i.test(parts[lead].name) && mean(sorted[i]) > mean(sorted[lead]))) lead = i; });
  if (lead < 0) return parts;
  const kin = (i) => sorted.filter((_, j) => parts[j].name === parts[i].name).flat().sort((a, b) => a.on - b.on || a.note - b.note);
  const line = melody(sorted[lead]), T = new Float64Array(size), L = new Float64Array(size), at = (t) => clamp(Math.round(t / STEP), 0, size);
  if (!bars || !bars.length) bars = [{ t: 0, quarters: 4, end: true, length: 2 }];
  bars = bars.map((b, i) => ({ ...b, length: b.length || (i + 1 < bars.length ? bars[i + 1].t : end) - b.t }));

  if (soloist) learnt(soloist, who, sorted, lead, bars, amount, d, T, L, at);
  let from = 0;
  if (!soloist) bars.forEach((bar, k) => {
    if (!bar.end && k < bars.length - 1) return;
    const s = bars.slice(from, k + 1); from = k + 1;
    const a = s[0].t, b = bar.t + bar.length, beat = s[0].length / s[0].quarters, fast = beat < 0.8;
    for (const [p, q] of phrases(line, a, b, beat, s)) {
      const n = line.filter((x) => x[0] >= p - 1e-6 && x[0] < q - 1e-6), len = q - p;
      if (!n.length) continue;
      const mid = n.reduce((m, x) => m + x[2], 0) / n.length;
      let top = -Infinity, c = 0.6;
      for (const x of n) { const w = (x[2] - mid) / 5 + 0.7 * Math.log2(Math.max(0.1, (x[1] - x[0]) / beat) + 1) - 3 * Math.abs((x[0] - p) / len - 0.6) ** 1.5; if (w > top) { top = w; c = (x[0] - p) / len; } }
      c = clamp(c, 0.25, 0.82);
      const own = 0.8 + 0.4 * d.roll(), grow = (fast ? 3.6 : 6) * own * force, slow = (fast ? 0.24 : 0.6) * own * time;
      for (let i = at(p); i < at(q); i++) {
        const x = (i * STEP - p) / len, y = x < c ? smooth(x / c) : smooth((1 - x) / (1 - c)) ** 0.8;
        L[i] += grow * (y - 0.55);
        T[i] += slow * (0.45 * Math.max(0, 1 - x / 0.25) ** 2 + Math.max(0, (x - 0.6) / 0.4) ** 2 - 0.12 - 0.22 * Math.sin(Math.PI * Math.min(1, x / 0.7)));
      }
    }
    const last = Math.min(b - a, bar.length < 4 ? 1.6 * bar.length : bar.length), much = (fast ? 0.14 : 0.2) * time;
    for (let i = at(b - last); i < at(b); i++) T[i] += much * Math.max(0, (i * STEP - b + last) / last) ** 1.7;
    for (const x of s) {
      const k1 = fast ? beat * 0.5 : beat;
      for (let i = at(x.t); i < at(x.t + x.length); i++) {
        const u = i * STEP - x.t;
        T[i] += time * ((fast ? 0.06 : 0.16) * Math.max(0, 1 - u / k1) + (fast ? 0 : u / beat % 1 < 0.5 ? 0.07 : -0.07));
      }
    }
  });
  for (let j = 1; !soloist && j + 1 < line.length; j++) {
    const [a, b, k] = line[j], before = line[j - 1][2], after = line[j + 1][2];
    const e = time * ((k > before && k > after ? 0.06 : 0) + 0.06 * Math.min(1, Math.abs(after - k) / 12));
    for (let i = at(a); i < at(Math.min(b, a + 1.2)); i++) T[i] += e;
  }
  if (!soloist) for (const [x, much] of [[T, 0.05 * time], [L, 0.7 * force]]) {
    const z = pink(d, Math.ceil(size / 5) + 2, STEP * 5, much);
    for (let i = 0; i < size; i++) { const f = i / 5, q = Math.floor(f); x[i] += z[q] * (1 - f + q) + z[q + 1] * (f - q); }
  }
  // no jumps, and as long as before on the whole
  const sum = [0], K = soloist ? 15 : 6;
  for (const v of T) sum.push(sum[sum.length - 1] + v);
  const S = T.map((_, i) => { const p = Math.max(0, i - K), q = Math.min(size, i + K + 1); return (sum[q] - sum[p]) / (q - p); });
  const usual = Math.log(S.reduce((m, v) => m + Math.exp(v), 0) / size), map = new Float64Array(size + 1);
  for (let i = 0; i < size; i++) map[i + 1] = map[i] + STEP * Math.exp(clamp(S[i] - usual, -0.7, 0.9));
  const value = (x, t) => { const f = clamp(t / STEP, 0, x.length - 1.001), i = Math.floor(f); return x[i] + (f - i) * (x[i + 1] - x[i]); };
  const when = (t) => value(map, t), loud = (t) => value(L, t);

  return parts.map((part, i) => {
    const share = i === lead || part.name === parts[lead].name ? 1 : 0.7, notes = sorted[i].map((n) => ({ ...n, db: share * loud(n.on) }));
    for (const [a, b] of trills(notes)) {
      const n = b - a + 1, t0 = notes[a].on, t1 = notes[b].on, w = []; let e = 0;
      for (let k = 0; k < n - 1; k++) {
        const x = k / (n - 1); e = 0.7 * e + d.gauss() * 0.07 * amount;       // one beat resembles the last
        w.push((notes[a + k + 1].on - notes[a + k].on) * Math.exp(2 * amount * (0.45 * Math.exp(-x * n / 7) + 0.2 * smooth((x - 0.8) / 0.2)) + e));
      }
      // gathering speed must not run away: no finger falls more than some 15 times a second, unless it is written so
      const least = Math.min(0.066, 0.97 * (t1 - t0) / Math.max(1, n - 1)); let scale = (t1 - t0) / w.reduce((s, v) => s + v, 0), t = t0;
      for (let pass = 0; pass < 6; pass++) {
        let slow = 0, short = 0; for (const v of w) if (v * scale <= least * 1.0001) short += least; else slow += v;
        for (let k = 0; k < w.length; k++) if (w[k] * scale < least) w[k] = 0; // marked: as short as can be
        scale = slow > 0 ? (t1 - t0 - short) / slow : scale;
        for (let k = 0; k < w.length; k++) if (w[k] === 0) w[k] = least / scale;
      }
      for (let k = 0; k < n; k++) {
        const x = k / (n - 1), m = notes[a + k], held = m.off - m.on; m.on = t; m.db += force * (3 * smooth(x / 0.75) - 1.6 - 1.4 * smooth((x - 0.75) / 0.25));
        if (k < n - 1) { t += w[k] * scale; m.off = t + (held - (sorted[i][a + k + 1].on - sorted[i][a + k].on)); }
      }
    }
    const out = notes.map((n) => {
      const v = n.vel + n.db * VELOCITY, on = when(n.on);
      return { on, off: Math.max(on + 0.02, when(n.off)), note: n.note, vel: clamp(v > 0.85 ? 0.85 + 0.15 * Math.tanh((v - 0.85) / 0.15) : v, Math.min(n.vel, 0.16), 1) };
    });
    // a held note goes on growing or fading with the phrase
    const swell = [], own = melody(kin(i)), base = [...part.expression].sort((a, b) => a[0] - b[0]); let q = 0, now = 127;
    const gain = new Map();
    own.forEach(([a, b], j) => {
      const stop = Math.min(b, j + 1 < own.length ? own[j + 1][0] : b);
      if (stop - a < 0.35) return;
      for (let t = a; t < stop; t += 0.05) gain.set(Math.round(t / 0.05), clamp(share * (loud(t) - loud(a)), -6, 4));
    });
    const times = [...base.map(([t, v]) => [t, v]), ...[...gain.keys()].flatMap((k) => gain.has(k + 1) ? [[k * 0.05]] : [[k * 0.05], [k * 0.05 + 0.05]])].sort((a, b) => a[0] - b[0]);
    for (const [t, v] of times) { if (v !== undefined) now = v; swell.push([when(t), now * 10 ** ((gain.get(Math.round(t / 0.05)) || 0) / 20)]); }
    return { ...part, notes: out, expression: swell };
  });
}
