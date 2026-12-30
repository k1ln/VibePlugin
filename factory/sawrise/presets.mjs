import { C, I, SIDES, encode, packSetup } from "./params.mjs";
// A sound is written with the keys of params.mjs; sw = switches, side = [[semitones, level, wave], ...]
const S = (name, category, tags, v) => {
  const values = C.map((c) => c.default);
  const { sw, side, wave = 0, ...rest } = v;
  for (let i = 0; i <= SIDES; i++) values[I.wave0 + i] = wave;
  if (side) {
    if (sw?.mode === undefined || sw.mode === 1) throw new Error(name + ": places its supersaws itself, so it cannot be Gradual");
    values[I.count] = side.length + 1;
    side.forEach(([pos, lvl, w], i) => { values[I.pos1 + i] = pos; values[I.lvl1 + i] = lvl; if (w !== undefined) values[I.wave1 + i] = w; });
  }
  for (const k in rest) { if (!(k in I)) throw new Error(name + ": " + k); values[I[k]] = rest[k]; }
  values[I.setup] = packSetup(sw);
  const slots = encode(values);
  // c: the controls, for the tests and the panel; values: what the host keeps
  return { name, category, tags, values: Object.fromEntries(slots.map((x, i) => [i, x])), c: values };
};
const IND = { mode: 0 }, NOTE = { mode: 2 };
// what the dubstep basses share: one note at a time, an octave down, heavy sub, a dry and dense finish, the growl
const GR = { sw: { play: 1, oct: 1, dtype: 0 }, width: 0.5, sub: 0.7, punch: 0.6, f1type: 1, f1cut: 0.6, f1res: 0.25, f1env: 0, f1key: 0, ldest: 4, glue: 0.6, mono: 0.65, a: 0, s: 1, r: 0.16, chorus: 0, dmix: 0, rmix: 0.07 };
export const presets = [
  S("Seven Saws", "Lead", ["classic", "supersaw"], {}),
  S("State of the Art", "Lead", ["modern", "wide", "41 saws"], { count: 41, saws: 3, inner: 0.3, spread: 0.52, curve: 0.45, fall: 0.62, width: 1, punch: 0.25, sub: 0.2, f1cut: 0.95, f1res: 0.05, f1env: 0.05, f2type: 5, f2cut: 0.27, f2res: 0, drift: 0.35, duck: 0.55, glue: 0.35, mono: 0.55, laylvl: 0.4, layoct: 3, laycut: 0.75, laydet: 0.5, laydec: 0.42, over: 0.22, tone: 0.9, pump: 0.35, chorus: 0.12, dmix: 0.24, dfb: 0.35, rsize: 0.6, rmix: 0.32, r: 0.4 }),
  S("Wall of 41", "Pad", ["huge", "41 saws", "breakdown"], { drift: 0.5, duck: 0.3, glue: 0.3, mono: 0.5, count: 41, saws: 5, inner: 0.35, spread: 0.6, fall: 0.45, width: 1, a: 0.4, d: 0.6, s: 0.95, r: 0.6, f1cut: 0.62, f1env: 0.2, fa: 0.62, fs: 0.8, chorus: 0.3, dmix: 0.2, rsize: 0.85, rmix: 0.5 }),
  S("Wobble Monster", "Dubstep", ["bass", "wobble", "sync"], { glue: 0.5, mono: 0.6, sw: { play: 1, oct: 1, dtype: 0 }, count: 7, saws: 1, spread: 0.36, width: 0.4, sub: 0.42, f1type: 1, f1cut: 0.52, f1res: 0.4, f1env: 0, f1key: 0, lsync: 10, lshape: 0, ldest: 5, ldepth: 0.85, over: 0.55, dist: 0.5, a: 0, s: 1, r: 0.16, chorus: 0, dmix: 0, rmix: 0.08, punch: 0.6, tone: 0.95 }),
  S("Talking Growl", "Dubstep", ["bass", "growl", "vowel"], { glue: 0.6, mono: 0.6, sw: { play: 1, oct: 1, dtype: 1 }, count: 5, spread: 0.3, wave: 1, width: 0.4, sub: 0.7, f1type: 9, f1cut: 0.45, f1res: 0.6, f1env: 0, f1key: 0, lsync: 6, lshape: 1, ldest: 0, ldepth: 0.9, over: 0.45, dist: 0.35, a: 0, s: 1, r: 0.16, chorus: 0, dmix: 0, rmix: 0.06, punch: 0.6 }),
  S("Laser Dive", "Dubstep", ["bass", "dive", "impact"], { sw: { play: 1 }, count: 11, spread: 0.45, width: 0.8, sub: 0.6, dive: 36, divet: 3, f1cut: 0.75, f1res: 0.3, over: 0.4, a: 0, s: 1, r: 0.3, chorus: 0, dmix: 0.2, rmix: 0.25 }),
  S("Yoi Yoi", "Dubstep", ["growl", "talking", "bass"], { ...GR, dropk: 0, count: 5, spread: 0.3, lsync: 5, lshape: 1, ldepth: 1, over: 0.35, laylvl: 0.45, layoct: 3, laycut: 0.85, tone: 0.9 }),
  S("Robot Argument", "Dubstep", ["growl", "stagger", "bass"], { ...GR, sw: { play: 1, oct: 1, dtype: 1 }, wave: 1, count: 3, spread: 0.2, lsync: 12, lshape: 0, ldepth: 0.95, over: 0.3, dist: 0.5, laylvl: 0.45, layoct: 3, laycut: 0.85, tone: 0.9 }),
  S("Riddim Chainsaw", "Dubstep", ["riddim", "comb", "bass"], { ...GR, dropk: 5, sw: { play: 1, oct: 1, dtype: 0 }, count: 9, spread: 0.4, lsync: 11, lshape: 6, ldest: 5, ldepth: 0.9, f1cut: 0.78, f2type: 8, f2cut: 0.45, f2res: 0.6, over: 0.55, dist: 0.5, sub: 0.42, tone: 0.95 }),
  S("Machine Gun", "Dubstep", ["fast", "chopped", "bass"], { ...GR, dropk: 2, count: 7, wave: 2, spread: 0.35, lsync: 14, lshape: 4, ldest: 2, ldepth: 1, f1cut: 0.8, f1res: 0.3, over: 0.55, dist: 0.5, sub: 0.42, tone: 0.95 }),
  S("Triplet Titan", "Dubstep", ["triplets", "wobble", "bass"], { ...GR, dropk: 3, count: 7, spread: 0.36, lsync: 13, lshape: 2, ldest: 5, ldepth: 0.95, f1cut: 0.62, f1res: 0.55, over: 0.55, dist: 0.5, sub: 0.42, tone: 0.95 }),
  S("Tearout", "Dubstep", ["growl", "hard", "bass"], { ...GR, dropk: 4, sw: { play: 1, oct: 1, dtype: 3 }, count: 9, spread: 0.42, lsync: 15, lshape: 6, ldepth: 1, over: 0.55, dist: 0.55, punch: 1, f1cut: 0.72, laylvl: 0.45, layoct: 3, laycut: 0.85, tone: 0.9 }),
  S("Dial-up Demon", "Dubstep", ["glitch", "random", "bass"], { ...GR, dropk: 4, sw: { play: 1, oct: 1, dtype: 2 }, wave: 5, count: 5, spread: 0.28, lsync: 7, lshape: 5, ldepth: 0.9, over: 0.3, dist: 0.55, laylvl: 0.45, layoct: 3, laycut: 0.85, tone: 0.9 }),
  S("Reese in the Fog", "Dubstep", ["reese", "deep", "bass"], { ...GR, count: 5, saws: 3, inner: 0.4, spread: 0.38, drift: 0.6, lsync: 1, lshape: 1, ldest: 0, ldepth: 0.45, f1cut: 0.42, f1res: 0.15, over: 0.4, dist: 0, rmix: 0.18, chorus: 0.2 }),
  S("Cold Sub", "Dubstep", ["sub", "deep", "bass"], { ...GR, dropk: 3, count: 1, wave: 4, sub: 1, lsync: 5, lshape: 0, ldest: 1, ldepth: 0.7, f1cut: 0.55, over: 0.25, dist: 0, glue: 0.2 }),
  S("Screech Owl", "Dubstep", ["screech", "dive", "lead"], { ...GR, dropk: 6, sw: { play: 1, oct: 3, dtype: 1 }, count: 5, spread: 0.32, sub: 0, dive: 12, divet: 2, f1type: 3, f1cut: 0.62, f1res: 0.85, lsync: 8, lshape: 3, ldepth: 0.7, over: 0.5, dist: 0.3, dmix: 0.22, rmix: 0.2 }),
  S("Skyline Drop", "Dubstep", ["melodic", "chords", "41 saws"], { dropk: 1, count: 41, saws: 3, inner: 0.3, spread: 0.54, fall: 0.5, width: 1, sub: 0.35, punch: 0.4, f1cut: 0.92, f2type: 0, pump: 0.6, prate: 1, lsync: 6, lshape: 6, ldest: 1, ldepth: 0.5, over: 0.3, glue: 0.55, mono: 0.55, duck: 0.6, drift: 0.3, laylvl: 0.45, layoct: 3, laycut: 0.85, a: 0, s: 1, r: 0.4, dmix: 0.2, rsize: 0.7, rmix: 0.36 }),
  S("Wave After Wave", "Dubstep", ["boom", "wobble", "bass"], { ...GR, dropk: 7, count: 9, saws: 1, spread: 0.4, lsync: 11, lshape: 1, ldest: 5, ldepth: 0.9, f1cut: 0.6, over: 0.5, dist: 0.45, tone: 0.95, sub: 0.45, laylvl: 0.35, layoct: 3 }),
  S("Banshee", "Dubstep", ["scream", "growl", "chords"], { dropk: 6, count: 11, saws: 3, spread: 0.45, wave: 0, width: 0.8, sub: 0.3, f1cut: 0.85, f1res: 0.3, lsync: 3, lshape: 6, ldest: 4, ldepth: 0.55, over: 0.4, glue: 0.5, mono: 0.5, duck: 0.5, a: 0, s: 1, r: 0.35, chorus: 0.2, dmix: 0.2, rsize: 0.65, rmix: 0.25 }),
  S("Sunrise Eater", "Dubstep", ["dubstep mode", "growl", "bass"], { sw: { play: 1, oct: 1 }, dubon: 1, dub: 0.85, chorus: 0, dmix: 0, a: 0, s: 1, r: 0.2, master: 0.88 }),
  S("Raw 1997", "Lead", ["classic", "digital", "raw"], { wave: 5, spread: 0.459, fall: 0.35, f1cut: 0.95, f1env: 0, f2type: 5, f2cut: 0.27, chorus: 0, dmix: 0.2, rmix: 0.22, sub: 0 }),
  S("Uplifting Anthem", "Lead", ["uplifting", "wide", "138"], { count: 9, saws: 3, inner: 0.3, spread: 0.486, width: 1, f1cut: 0.9, sub: 0.25, dmix: 0.32, rsize: 0.72, rmix: 0.42, over: 0.15, r: 0.42 }),
  S("Hands in the Air", "Lead", ["bright", "octaves"], { sw: NOTE, side: [[-12, 0.45], [12, 0.6], [7, 0.25], [-7, 0]], saws: 7, inner: 0.42, width: 1, f1cut: 0.93, dmix: 0.3, rmix: 0.35, over: 0.2 }),
  S("Fifth Gear", "Lead", ["fifth", "hard"], { sw: { ...NOTE, dtype: 0 }, side: [[7, 0.7], [-12, 0.6], [12, 0.4]], saws: 5, inner: 0.35, over: 0.5, dist: 0.2, f1cut: 0.88, rmix: 0.22 }),
  S("Midnight Pluck", "Pluck", ["pluck", "arp"], { count: 7, spread: 0.357, f1cut: 0.34, f1env: 0.62, f1res: 0.25, fd: 0.27, fs: 0, a: 0, d: 0.42, s: 0, r: 0.34, punch: 0.6, dmix: 0.4, dfb: 0.5, rmix: 0.38 }),
  S("Glass Pluck", "Pluck", ["pluck", "soft"], { master: 0.77, sw: IND, side: [[-0.08, 0.6, 1], [0.08, 0.6, 1], [12, 0.35, 4], [19, 0.15, 4]], wave: 2, f1cut: 0.4, f1env: 0.45, fd: 0.22, fs: 0, a: 0, d: 0.36, s: 0, r: 0.38, dmix: 0.45, dfb: 0.55, rmix: 0.45, rsize: 0.7 }),
  S("Trance Gate", "Gate", ["gated", "pad", "sync"], { count: 9, saws: 3, spread: 0.486, a: 0.15, s: 1, r: 0.4, gate: 1, sw: { gpat: 3 }, f1cut: 0.78, width: 1, dmix: 0.35, rmix: 0.35 }),
  S("Galloping Gate", "Gate", ["gated", "sync", "comb"], { count: 7, spread: 0.459, s: 1, gate: 0.95, sw: { gpat: 4 }, f2type: 8, f2cut: 0.42, f2res: 0.55, dmix: 0.3, rmix: 0.3 }),
  S("Sunrise Pad", "Pad", ["soft", "breakdown"], { count: 11, saws: 3, spread: 0.433, fall: 0.3, width: 1, a: 0.52, d: 0.6, s: 0.9, r: 0.62, f1cut: 0.6, f1env: 0.12, fa: 0.6, fs: 0.7, lrate: 0.12, ldepth: 0.12, chorus: 0.5, dmix: 0.2, rsize: 0.85, rmix: 0.55 }),
  S("Vowel Choir", "Pad", ["vowel", "choir"], { count: 9, spread: 0.407, a: 0.4, s: 1, r: 0.55, f1type: 9, f1cut: 0.2, f1res: 0.45, f1env: 0, f1key: 0, lrate: 0.18, ldepth: 0.25, chorus: 0.5, rsize: 0.8, rmix: 0.5 }),
  S("Offbeat Bass", "Bass", ["bass", "rolling"], { sw: { oct: 1 }, count: 3, spread: 0.162, mid: 1, width: 0.2, sub: 0.7, f1cut: 0.38, f1env: 0.35, fd: 0.25, fs: 0.1, a: 0, d: 0.36, s: 0.35, r: 0.16, punch: 1, over: 0.4, chorus: 0, dmix: 0, rmix: 0.05 }),
  S("Acid Cathedral", "Bass", ["acid", "mono"], { sw: { play: 2, dtype: 0 }, count: 3, spread: 0.11, width: 0.3, sub: 0.2, f1type: 3, f1cut: 0.36, f1res: 0.86, f1env: 0.5, fd: 0.3, fs: 0, s: 0.8, r: 0.15, glide: 0.25, over: 0.45, dist: 0.25, chorus: 0, dmix: 0.3, rmix: 0.25 }),
  S("Hoover Storm", "Lead", ["hard", "rave"], { sw: { mode: 0, play: 2, oct: 1 }, side: [[-12, 0.8, 1], [-0.22, 0.8], [0.22, 0.8], [12, 0.3, 2]], saws: 3, inner: 0.5, glide: 0.45, f1cut: 0.86, f1res: 0.2, over: 0.4, dist: 0.3, chorus: 0.8, rmix: 0.25, sub: 0.3 }),
  S("Crushed Stadium", "Lead", ["hard", "distorted"], { master: 0.58, count: 7, saws: 3, spread: 0.513, over: 0.55, dist: 0.4, sw: { dtype: 2 }, tone: 0.65, f1cut: 0.95, dmix: 0.22, rmix: 0.25 }),
  S("Pumping Chords", "Chords", ["sidechain", "sync"], { count: 9, saws: 3, spread: 0.459, width: 1, a: 0.05, s: 1, r: 0.4, pump: 0.85, f1cut: 0.86, sub: 0.3, rmix: 0.35 }),
  S("Minor Drift", "Chords", ["by note", "one finger"], { sw: NOTE, side: [[3, 0.7], [7, 0.7], [12, 0.45], [-12, 0.5]], saws: 5, inner: 0.35, width: 1, a: 0.1, s: 0.9, r: 0.48, f1cut: 0.72, dmix: 0.3, rmix: 0.42 }),
  S("Major Lift", "Chords", ["by note", "one finger"], { sw: NOTE, side: [[4, 0.7], [7, 0.7], [12, 0.45], [-12, 0.5]], saws: 5, inner: 0.35, width: 1, a: 0.1, s: 0.9, r: 0.48, f1cut: 0.78, dmix: 0.3, rmix: 0.42 }),
];
