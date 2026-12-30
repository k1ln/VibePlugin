import { writeSlot } from "./pack.js";
// The controls of Sawrise and the 63 host parameters they share. key, label, min, max, default, step.
export const WAVES = ["Saw", "Square", "Pulse", "Triangle", "Sine", "Raw saw"];
export const FILTERS = ["Off", "Low-pass 24", "Low-pass 12", "Acid", "High-pass 24", "High-pass 12", "Band-pass", "Notch", "Comb", "Vowel"];
export const SIDES = 40, MAXOSC = 205;
// wobbles in each beat of two bars
export const PATTERNS = [["Dubstep", 1, 3, 2, 4, 1, 1, 3, 6], ["Riddim", 3, 3, 3, 6, 3, 3, 4, 2], ["Stagger", 1, 4, 1, 3, 1, 6, 2, 8], ["Triplets", 3, 6, 3, 12, 3, 6, 4, 8], ["Machine gun", 4, 4, 8, 8, 4, 4, 8, 12], ["Slow to fast", 1, 1, 2, 2, 3, 4, 6, 8]];
export const OWN = [0, 1, 2, 3, 4, 6, 8];      // what a beat of "Your own" can be: held open, or so many wobbles
// what the build-up is made of: key, label, choices, default
export const BUILD = [
  ["bpitch", "Pitch", ["Down an octave", "Stays", "+2 notes", "+5 notes", "+7 notes", "+1 octave", "+19 notes", "+2 octaves"], 5], ["bcurve", "Rises", ["Evenly", "Late", "Early"], 0],
  ["broll", "Snares", ["Light speed", "Speeding up", "Steady 1/8", "Triplets", "Kicks, then snares", "Off"], 0], ["bstut", "Stutter", ["Off", "Speeding up", "1/8", "1/16", "Triplets", "Only at the end"], 1],
  ["bsweep", "Filter", ["Bass leaves", "Opens", "Closes", "Nothing"], 0], ["bnoise", "Noise", ["Off", "Soft", "Normal", "Loud"], 2], ["bsiren", "Siren", ["Off", "Whistle", "Police", "Air raid"], 0],
  ["bwash", "Reverb", ["As it is", "Grows", "Huge"], 1], ["bgrow", "Distortion", ["As it is", "Grows"], 0], ["bnarrow", "Width", ["As it is", "Narrows"], 0], ["bgap", "Silence before", ["None", "1/2 beat", "1 beat", "2 beats", "1 bar"], 1],
];
// the eight steps of the "Waves" drop
export const STEPS = ["Wobble", "Boom", "Growl", "Scream", "Stutter", "Dive", "Silence"];
export const LISTS = {
  stepf: ["1 beat", "1/2 beat"], dropl: ["4 bars", "8 bars", "16 bars", "32 bars", "Until stopped"],
  booml: ["Short", "Tight", "Medium", "Long", "Endless"], boomk: ["Note played", "C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"],
  drumv: ["Quiet", "Softer", "Normal", "Loud"], screamh: ["+7 notes", "+1 octave", "+19 notes", "+2 octaves"],
  prate: ["1 bar", "1/2", "1/4", "1/8", "1/8 triplet", "1/16"],
  lsync: ["Free", "1 bar", "1/2", "1/4", "1/4 triplet", "1/8", "1/8 triplet", "1/16", "1/16 triplet", "1/32", ...PATTERNS.map((p) => p[0]), "Your own"],
  lshape: ["Sine", "Triangle", "Fall", "Rise", "Square", "Random", "Snap"],
  ldest: ["Cutoff", "Volume", "Cutoff + volume", "Cutoff + drive", "Growl", "Hardcore"],
  dropk: ["Dubstep", "Trance", "Drum & bass", "Trap", "Tape stop", "Fake-out", "Scream", "Waves"],
  divet: ["50 ms", "100 ms", "200 ms", "400 ms", "0.8 s", "1.6 s"],
};
// switches that share the slot SETUP, least significant first
export const SETUP = [
  { key: "mode", options: ["Individual", "Gradual", "By note"], def: 1 },
  { key: "play", options: ["Poly", "Mono", "Legato"], def: 0 },
  { key: "dtime", options: ["1/16", "1/8", "1/8 dotted", "1/4", "1/4 dotted", "1/8 triplet"], def: 2 },
  { key: "gpat", options: ["Straight 8ths", "Offbeat", "Rolling", "Anthem", "Gallop", "Dotted", "Stutter", "Broken"], def: 3 },
  { key: "dtype", options: ["Hard clip", "Fold", "Crush", "Fuzz"], def: 0 },
  { key: "oct", options: ["-2", "-1", "0", "+1", "+2"], def: 2 },
];
export const packSetup = (o = {}) => { let v = 0, m = 1; for (const s of SETUP) { v += (o[s.key] ?? s.def) * m; m *= s.options.length; } return v; };
const setupMax = SETUP.reduce((m, s) => m * s.options.length, 1) - 1;

// the JP-8000's own spacing (Adam Szabo, "How to Emulate the Super Saw"), carried on evenly
const FAN = [-0.0585, 0.0597, -0.1887, 0.1866, -0.33, 0.3225];
const fan = (i) => FAN[i] ?? (i & 1 ? 1 : -1) * 0.33 * ((i >> 1) + 1) / 3;
const list = [["count", "Supersaws", 1, SIDES + 1, 7, 1]];
for (let i = 0; i < SIDES; i++) list.push(["pos" + (i + 1), "Detune " + (i + 1), -24, 24, +fan(i).toFixed(4)]);
for (let i = 0; i < SIDES; i++) list.push(["lvl" + (i + 1), "Level " + (i + 1), 0, 1, 0.5]);
for (let i = 0; i <= SIDES; i++) list.push(["wave" + i, i ? "Oscillator " + i : "Middle oscillator", 0, 5, 0, 1]);
list.push(
  ["mid", "Middle level", 0, 1, 1], ["saws", "Saws in each", 1, 9, 1, 1], ["inner", "Detune in each", 0, 1, 0.35],
  ["setup", "Switches", 0, setupMax, packSetup(), 1],
  ["spread", "Spread", 0, 1, 0.46], ["curve", "Curve", 0, 1, 0.535], ["fall", "Falloff", 0, 1, 0.5],
  ["width", "Stereo width", 0, 1, 0.8], ["sub", "Sub", 0, 1, 0.15], ["noise", "Noise", 0, 1, 0],
  ["f1type", "Filter 1 type", 0, 9, 1, 1], ["f1cut", "Filter 1 cutoff", 0, 1, 0.82], ["f1res", "Filter 1 resonance", 0, 1, 0.15],
  ["f1env", "Filter 1 envelope", -1, 1, 0.15], ["f1key", "Filter 1 key follow", 0, 1, 0.4],
  ["f2type", "Filter 2 type", 0, 9, 0, 1], ["f2cut", "Filter 2 cutoff", 0, 1, 0.3], ["f2res", "Filter 2 resonance", 0, 1, 0.1],
  ["fa", "Filter attack", 0, 1, 0], ["fd", "Filter decay", 0, 1, 0.4], ["fs", "Filter sustain", 0, 1, 0.3],
  ["a", "Attack", 0, 1, 0.05], ["d", "Decay", 0, 1, 0.5], ["s", "Sustain", 0, 1, 0.8], ["r", "Release", 0, 1, 0.36],
  ["over", "Overdrive", 0, 1, 0], ["tone", "Drive tone", 0, 1, 0.75], ["dist", "Distortion", 0, 1, 0],
  ["punch", "Punch", 0, 1, 0], ["gate", "Trance gate", 0, 1, 0], ["pump", "Pump", 0, 1, 0],
  ["chorus", "Chorus", 0, 1, 0.2], ["dfb", "Delay feedback", 0, 1, 0.4], ["dmix", "Delay mix", 0, 1, 0.25],
  ["rsize", "Reverb size", 0, 1, 0.55], ["rmix", "Reverb mix", 0, 1, 0.3],
  ["glide", "Glide", 0, 1, 0], ["lrate", "LFO rate", 0, 1, 0.3], ["ldepth", "LFO depth", 0, 1, 0],
  ["master", "Volume", 0, 1, 0.7], ["build", "Build-up", 0, 1, 0],
  ["drift", "Drift", 0, 1, 0], ["duck", "Duck delay and reverb", 0, 1, 0], ["glue", "Glue", 0, 1, 0], ["mono", "Mono bass", 0, 1, 0],
  ["laylvl", "Layer level", 0, 1, 0], ["laycut", "Layer cutoff", 0, 1, 0.8], ["laydet", "Layer detune", 0, 1, 0.4], ["laydec", "Layer decay", 0, 1, 1],
  ["layoct", "Layer octave", 0, 4, 3, 1], ["laywave", "Layer oscillator", 0, 5, 0, 1],
  ["prate", "Pump rate", 0, 5, 2, 1], ["lsync", "LFO sync", 0, 16, 0, 1], ["lshape", "LFO shape", 0, 6, 0, 1], ["ldest", "LFO target", 0, 5, 0, 1],
  ["dropk", "Kind of drop", 0, 7, 0, 1], ["dub", "Dubstep", 0, 1, 0.6], ["dubon", "Dubstep mode", 0, 1, 0, 1],
  ...[1, 2, 3, 4, 2, 3, 4, 5].map((d, i) => ["beat" + (i + 1), "Wobbles in beat " + (i + 1), 0, 6, d, 1]),
  ...[1, 0, 0, 1, 2, 4, 1, 3].map((d, i) => ["step" + (i + 1), "Drop step " + (i + 1), 0, 6, d, 1]),
  ["stepf", "Drop step length", 0, 1, 0, 1], ["dropl", "Drop length", 0, 4, 1, 1], ["booml", "Boom length", 0, 4, 2, 1], ["boomk", "Boom pitch", 0, 12, 0, 1],
  ["drumv", "Drum volume", 0, 3, 2, 1], ["screamh", "Scream height", 0, 3, 1, 1],
  ...BUILD.map(([k, name, o, d]) => [k, "Build-up: " + name.toLowerCase(), 0, o.length - 1, d, 1]),
  ["dive", "Dive", 0, 48, 0, 1], ["divet", "Dive time", 0, 5, 2, 1],
);
export const C = list.map(([key, name, min, max, def, step], index) => ({ key, name, index, min, max, default: def, ...(step ? { step } : {}) }));
export const I = Object.fromEntries(C.map((c) => [c.key, c.index]));

// ---- host parameters: a control alone in its slot can be automated by the DAW; the rest share ----
const four = (...k) => k.map((x) => [x, 45, 0]), three = (...k) => k.map((x) => [x, 161, 0]), int = (k) => [k, C[I[k]].max - C[I[k]].min + 1, 0], shared = [
  ["Supersaws and switches", [int("count"), int("saws"), int("setup")]],
  ["Filter types, glide, pump rate, kind of drop", [int("f1type"), int("f2type"), int("wave0"), ["glide", 101, 0], int("prate"), int("dropk")]],
  ["Curve, punch, noise, duck", [["curve", 101, 0], ["punch", 34, 0], ["noise", 34, 0], ["duck", 34, 0]]], ["Falloff, chorus, sub, drift", four("fall", "chorus", "sub", "drift")],
  ["Reverb size, delay feedback, drive tone, glue", four("rsize", "dfb", "tone", "glue")], ["Key follow, filter 2 resonance, LFO rate, wobbles in beat 8", [["f1key", 84, 0], ["f2res", 84, 0], ["lrate", 84, 0], int("beat8")]],
  ["Wobbles in beats 1 to 7, boom length", [...[1, 2, 3, 4, 5, 6, 7].map((i) => int("beat" + i)), int("booml")]],
  ["Build-up options", BUILD.map((b) => int(b[0]))], ["Delay mix and reverb mix", [["dmix", 2047, 0], ["rmix", 2047, 0]]],
  ["Drop steps 1 to 7, drop length", [...[1, 2, 3, 4, 5, 6, 7].map((i) => int("step" + i)), int("dropl")]],
  ["Stereo width, distortion, drop step 8, boom pitch", [["width", 161, 0], ["dist", 161, 0], int("step8"), int("boomk")]],
  ["Filter attack, decay, sustain, scream height", [["fa", 101, 0], ["fd", 101, 0], ["fs", 101, 0], int("screamh")]], ["Attack, decay, sustain", three("a", "d", "s")], ["Release, inner detune, filter 2 cutoff", [["r", 107, 0], ["inner", 107, 0], ["f2cut", 361, 0]]],
   ["Layer level, cutoff, decay, drum volume", [["laylvl", 101, 0], ["laycut", 101, 0], ["laydec", 101, 0], int("drumv")]],
  ["Mono bass, layer detune, octave, oscillator, LFO target", [["mono", 101, 0], ["laydet", 101, 0], int("layoct"), int("laywave"), int("ldest")]],
];
for (let i = 1; i <= SIDES; i += 2) shared.push([`Detune of ${i + 1} and ${i + 2}`, [["pos" + i, 2047, 1], ["pos" + (i + 1), 2047, 1]]]);
for (let i = 1; i <= SIDES; i += 8) shared.push([`Oscillators ${i + 1} to ${i + 8}`, [...Array.from({ length: 8 }, (_, k) => int("wave" + (i + k))), ...(i === 1 ? [int("stepf")] : [])]]);
const levels = ["mid", ...Array.from({ length: SIDES }, (_, i) => "lvl" + (i + 1))];
for (let i = 0; i < levels.length; i += 4) shared.push([`Volumes ${i + 1} to ${Math.min(levels.length, i + 4)}`, levels.slice(i, i + 4).map((k) => [k, 45, 0])]);
shared.at(-1)[0] = "Volume 41, LFO switches, dive"; shared.at(-1)[1].push(int("lsync"), int("lshape"), int("dubon"), int("dive"), int("divet"));
const taken = new Set(shared.flatMap(([, f]) => f.map(([k]) => k)));
const slots = [...C.filter((c) => !taken.has(c.key)).map((c) => [c.name, [[c.key, 0, 0]]]), ...shared];
export const SLOTS = slots.map(([, f]) => f.map(([k, n, kind]) => [I[k], n, kind]));
export const encode = (vals) => SLOTS.map((s) => writeSlot(C, s, vals));
export const defaults = () => C.map((c) => c.default);
export const P = slots.map(([name], index) => { const s = SLOTS[index], c = C[s[0][0]]; return s.length === 1 ? { name, index, min: c.min, max: c.max, default: c.default } : { name, index, min: 0, max: s.reduce((m, f) => m * f[1], 1) - 1, default: writeSlot(C, s, defaults()) }; });
if (P.length > 63) throw new Error("too many parameters: " + P.length);
if (P.some((p) => p.max > 2 ** 22)) throw new Error("a slot holds too much");
