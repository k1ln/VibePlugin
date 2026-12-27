// The instruments of the concert, their algorithms, and where they sit.
// build.mjs turns this into one plugin per instrument and one orchestra.

// classes: source file, voices at most, slow to build (made before the first note)
export const CLASSES = {
  Cremona0: { file: "cremona", cap: 4, heavy: 1, ownvib: 1, make: "new CremonaVoice(0)" },
  Cremona1: { file: "cremona", cap: 3, heavy: 1, ownvib: 1, make: "new CremonaVoice(1)" },
  Cremona2: { file: "cremona", cap: 3, heavy: 1, ownvib: 1, make: "new CremonaVoice(2)" },
  StkBowed: { file: "bowed", cap: 24 },
  FaustViolin: { file: "bowed", cap: 24 },
  BraidsBowed: { file: "bowed", cap: 24 },
  StkClarinet: { file: "winds", cap: 12 },
  StkBlowHole: { file: "winds", cap: 12 },
  StkSaxofony: { file: "winds", cap: 12 },
  StkFlute: { file: "winds", cap: 16 },
  FaustFlute: { file: "winds", cap: 12 },
  BraidsBlown: { file: "winds", cap: 12 },
  BraidsFluted: { file: "winds", cap: 12 },
  StkBrass: { file: "brass", cap: 16 },
  FaustBrass: { file: "brass", cap: 16 },
  Formant: { file: "brass", cap: 24 },
  StkPluck: { file: "plucked", cap: 32 },
  StifKarp: { file: "plucked", cap: 24 },
  NylonString: { file: "plucked", cap: 24 },
  RingsString: { file: "plucked", cap: 16 },
  Harpsichord: { file: "plucked", cap: 32 },
  CommutedPiano: { file: "piano", cap: 40 },
  HammerPiano: { file: "piano", cap: 16 },
  ModalBar: { file: "struck", cap: 24 },
  BandedBar: { file: "struck", cap: 16 },
  RingsModal: { file: "struck", cap: 16 },
  BraidsStruck: { file: "struck", cap: 12 },
  Djembe: { file: "struck", cap: 8 },
  Kettle: { file: "struck", cap: 8 },
  TubeBell: { file: "struck", cap: 12 },
  Kit: { file: "percussion", cap: 24 },
  BeeThree: { file: "keys", cap: 32 },
  PipeOrgan: { file: "keys", cap: 24 },
  VoicForm: { file: "choir", cap: 16 },
  FormantChoir: { file: "choir", cap: 16 },
};
// a file needs these others in front of it
export const NEEDS = { piano: ["piano_tables"], percussion: ["struck"], cremona: ["model"] };
export const FILE_ORDER = ["model", "cremona", "bowed", "winds", "brass", "plucked", "piano_tables", "piano", "struck", "percussion", "keys", "choir"];

export const CREDIT = {
  cremona: "Cremona violin model: a port of georgi/violin (AGPL-3.0-only), found through sletz/faust-violin",
  bowed: "STK Bowed (Perry R. Cook, Gary P. Scavone; STK licence), Faust physmodels violin (GRAME; LGPL-2.1-or-later), Braids bowed (Emilie Gillet; MIT)",
  winds: "STK Clarinet, BlowHole, Saxofony, Flute (Cook, Scavone; STK licence), Faust physmodels flute (GRAME; LGPL-2.1-or-later), Braids blown and fluted (Emilie Gillet; MIT)",
  brass: "STK Brass (Cook, Scavone; STK licence), Faust physmodels brass (GRAME; LGPL-2.1-or-later), formant model (original; MIT)",
  plucked: "STK Plucked and StifKarp (Cook, Scavone; STK licence), Faust nylon guitar (GRAME; LGPL-2.1-or-later), Rings string as in DaisySP (Emilie Gillet, Electrosmith; MIT), FAUST-STK harpsichord (Romain Michon; MIT style)",
  piano: "FAUST-STK commuted piano (Romain Michon; MIT style, STK-4.3), hammer and string model after mathsound (Albos Inc.; MIT or Apache-2.0)",
  struck: "STK ModalBar, BandedWG, TubeBell (Cook, Scavone; STK licence), Rings modal resonator (Emilie Gillet, Electrosmith; MIT), Braids struck bell and drum (MIT), Faust djembe (GRAME; LGPL-2.1-or-later), modal kettledrum (original; MIT)",
  percussion: "Modal and noise percussion (original; MIT), STK Shakers (Cook, Scavone; STK licence)",
  keys: "STK BeeThree (Cook, Scavone; STK licence), additive pipe ranks (original; MIT)",
  choir: "STK VoicForm (Cook, Scavone; STK licence), formant choir (original; MIT)",
};

const A = (cls, label, variant = 0, shape = 1) => ({ cls, label, variant, shape });

const bowedAlgos = (cre, shape) => [
  ...(cre === null ? [] : [A("Cremona" + cre, "Cremona", cre)]),
  A("StkBowed", "STK Bowed", 0, shape),
  A("FaustViolin", "Faust violin", 0, shape),
  A("BraidsBowed", "Braids bowed", 0, shape),
];
const fluteAlgos = [A("StkFlute", "STK Flute"), A("FaustFlute", "Faust flute"), A("BraidsFluted", "Braids fluted"), A("Formant", "Formant", 11)];
const clarinetAlgos = [A("StkClarinet", "STK Clarinet"), A("StkBlowHole", "STK BlowHole"), A("BraidsBlown", "Braids blown"), A("Formant", "Formant", 4)];
const reedAlgos = (v) => [A("Formant", "Formant reed", v), A("StkSaxofony", "STK Saxofony"), A("StkBlowHole", "STK BlowHole")];
const bassoonAlgos = (v) => [A("Formant", "Formant reed", v), A("StkSaxofony", "STK Saxofony"), A("BraidsBlown", "Braids blown")];
const brassAlgos = (v) => [A("StkBrass", "STK Brass"), A("FaustBrass", "Faust brass"), A("Formant", "Formant", v)];
const malletAlgos = (v, shape) => [A("ModalBar", "STK ModalBar", v, shape), A("BandedBar", "STK BandedWG", v, shape), A("RingsModal", "Rings modal", v)];
const stringPluck = (order, shape, variant = 0) => order.map((c) => A(c,
  { StkPluck: "STK Plucked", StifKarp: "STK StifKarp", NylonString: "Faust nylon", RingsString: "Rings string" }[c], variant, shape));

const WW = 0, BRASS = 1, STRINGS = 2, PERC = 3, KEYS = 4, CHOIR = 5;
const bowNames = ["Bow pressure", "Bow position"], reedNames = ["Reed", "Tone"], jetNames = ["Jet", "Tone"];
const lipNames = ["Lip tension", "Tone"], pluckNames = ["Pluck position", "Stiffness"], malletNames = ["Mallet", "Strike point"];

// lo..hi: playing range (MIDI), gm: General MIDI program, pan: seat, kp: spread by key
function I(name, gm, section, lo, hi, algos, o = {}) {
  return {
    name, gm, section, lo, hi, algos,
    id: "concert-" + name.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
    pan: 0, kp: 0, level: 0.6, attack: 0.04, release: 0.15, vib: 0, vibDelay: 0.25, vibRate: 5.4,
    sustain: true, sectional: false, drums: false, players: 1,
    noise: 0.2, a: 0.5, b: 0.5, bright: 0.75, hall: 1, names: ["Character A", "Character B"],
    ...o,
  };
}
const struck = { sustain: false, noise: 0.1, names: malletNames, attack: 0.005, release: 0.4 };
const pluck = { sustain: false, noise: 0, attack: 0.005, release: 0.25, names: pluckNames };

export const INSTRUMENTS = [
  I("Piccolo", 72, WW, 74, 105, fluteAlgos, { pan: -0.2, level: 0.4, vib: 12, noise: 0.25, names: jetNames, attack: 0.04, release: 0.08 }),
  I("Flute", 73, WW, 60, 98, fluteAlgos, { pan: -0.15, vib: 14, noise: 0.3, names: jetNames, attack: 0.05, release: 0.1 }),
  I("Oboe", 68, WW, 58, 93, reedAlgos(0), { pan: 0.1, vib: 12, noise: 0.15, names: reedNames }),
  I("English horn", 69, WW, 52, 84, reedAlgos(1), { pan: 0.18, vib: 11, noise: 0.15, names: reedNames }),
  I("Clarinet", 71, WW, 50, 94, clarinetAlgos, { pan: -0.08, vib: 4, noise: 0.2, names: reedNames }),
  I("Bass clarinet", 71, WW, 34, 77, clarinetAlgos, { pan: -0.02, vib: 4, noise: 0.2, names: reedNames, a: 0.6 }),
  I("Bassoon", 70, WW, 34, 76, bassoonAlgos(2), { pan: 0.15, vib: 8, noise: 0.15, names: reedNames }),
  I("Contrabassoon", 70, WW, 22, 58, bassoonAlgos(3), { pan: 0.25, vib: 3, noise: 0.15, names: reedNames }),
  I("Saxophone", 66, WW, 44, 88, [A("StkSaxofony", "STK Saxofony"), A("Formant", "Formant", 5)], { pan: 0.05, vib: 16, names: reedNames }),
  I("French horn", 60, BRASS, 35, 77, brassAlgos(6), { pan: -0.45, vib: 4, noise: 0.1, names: lipNames, attack: 0.07, release: 0.2, level: 0.65 }),
  I("Trumpet", 56, BRASS, 54, 86, brassAlgos(7), { pan: 0.3, vib: 9, noise: 0.1, names: lipNames, attack: 0.025, release: 0.1, level: 0.6 }),
  I("Trombone", 57, BRASS, 40, 77, brassAlgos(8), { pan: 0.45, vib: 6, noise: 0.1, names: lipNames, attack: 0.04, release: 0.12, level: 0.65 }),
  I("Bass trombone", 57, BRASS, 34, 70, brassAlgos(9), { pan: 0.55, vib: 3, noise: 0.1, names: lipNames, attack: 0.05, release: 0.14, level: 0.65 }),
  I("Tuba", 58, BRASS, 26, 65, brassAlgos(10), { pan: 0.62, noise: 0.1, names: lipNames, attack: 0.06, release: 0.16, level: 0.7 }),
  I("Violin", 40, STRINGS, 55, 100, bowedAlgos(0, 1), { pan: -0.62, vib: 18, vibRate: 5.6, sectional: true, names: bowNames, attack: 0.06, release: 0.14, level: 0.55 }),
  I("Viola", 41, STRINGS, 48, 88, bowedAlgos(1, 0.67), { pan: 0.28, vib: 16, sectional: true, names: bowNames, attack: 0.07, release: 0.16, level: 0.55 }),
  I("Cello", 42, STRINGS, 36, 81, bowedAlgos(2, 0.37), { pan: 0.55, vib: 16, vibRate: 5.2, sectional: true, names: bowNames, attack: 0.08, release: 0.2, level: 0.65 }),
  I("Double bass", 43, STRINGS, 28, 67, bowedAlgos(null, 0.22), { pan: 0.76, vib: 8, vibRate: 4.8, sectional: true, names: bowNames, attack: 0.09, release: 0.22, level: 0.7 }),
  I("Pizzicato strings", 45, STRINGS, 28, 84, stringPluck(["StkPluck", "StifKarp", "RingsString", "NylonString"], 0.22), { ...pluck, pan: -0.2, kp: 0.6, sectional: true, level: 0.65 }),
  I("Harp", 46, KEYS, 23, 104, stringPluck(["StkPluck", "StifKarp", "RingsString"], 1.1), { ...pluck, pan: -0.75, release: 1.2, level: 0.65, b: 0.35 }),
  I("Timpani", 47, PERC, 38, 60, [A("Kettle", "Modal kettledrum"), A("BraidsStruck", "Braids drum", 1, 2.5), A("Djembe", "Faust djembe", 0, 2), A("RingsModal", "Rings modal", 0, 1.5)], { ...struck, pan: -0.22, level: 0.8, release: 0.5 }),
  I("Glockenspiel", 9, PERC, 79, 108, malletAlgos(3, 1), { ...struck, pan: -0.5, level: 0.35, release: 1.5, a: 0.65 }),
  I("Xylophone", 13, PERC, 65, 108, malletAlgos(2, 8), { ...struck, pan: -0.55, level: 0.45, a: 0.7 }),
  I("Marimba", 12, PERC, 36, 96, malletAlgos(0, 1.3), { ...struck, pan: -0.45, kp: 0.3, level: 0.55 }),
  I("Vibraphone", 11, PERC, 53, 89, malletAlgos(1, 1), { ...struck, pan: -0.4, kp: 0.3, level: 0.5, release: 0.3 }),
  I("Tubular bells", 14, PERC, 60, 79, [A("TubeBell", "STK TubeBell FM"), A("BraidsStruck", "Braids bell", 0, 1), A("RingsModal", "Rings modal", 5, 2)], { ...struck, pan: -0.35, level: 0.5, release: 1.0 }),
  I("Celesta", 8, KEYS, 60, 108, [A("ModalBar", "STK ModalBar", 3, 0.6), A("RingsModal", "Rings modal", 4, 0.8), A("BandedBar", "STK BandedWG", 3, 1)], { ...struck, pan: -0.3, level: 0.45, a: 0.3, release: 0.5 }),
  I("Percussion", 0, PERC, 27, 87, [A("Kit", "Modal and noise kit")], { ...struck, drums: true, pan: -0.3, level: 0.55 }),
  I("Piano", 0, KEYS, 21, 108, [A("CommutedPiano", "Commuted (STK)"), A("HammerPiano", "Hammer and string")], { sustain: false, pan: 0, kp: 0.6, level: 0.75, attack: 0.005, release: 0.25, noise: 0, hall: 0.6, names: ["Hammer", "Detuning"] }),
  I("Harpsichord", 6, KEYS, 29, 89, [A("Harpsichord", "FAUST-STK harpsichord"), A("StifKarp", "STK StifKarp", 0, 0.8), A("StkPluck", "STK Plucked", 0, 0.8)], { ...pluck, pan: 0, kp: 0.4, release: 0.08, level: 0.55, a: 0.15, b: 0.6, bright: 0.95, names: ["Pluck", "4' stop"] }),
  I("Organ", 19, KEYS, 36, 96, [A("PipeOrgan", "Pipe ranks"), A("BeeThree", "STK BeeThree"), A("StkFlute", "STK flue pipes")], { pan: 0, kp: 0.6, level: 0.45, attack: 0.06, release: 0.12, noise: 0.1, a: 0.55, names: ["Registration", "Tone"] }),
  I("Guitar", 24, KEYS, 40, 83, stringPluck(["NylonString", "StkPluck", "StifKarp", "RingsString"], 0.9), { ...pluck, pan: 0.05, level: 0.65 }),
  I("Mandolin", 25, KEYS, 55, 93, [A("StkPluck", "STK paired courses", 1, 0.5), A("StifKarp", "STK StifKarp", 0, 0.45), A("RingsString", "Rings string", 0, 0.45)], { ...pluck, pan: -0.2, level: 0.55, a: 0.25 }),
  I("Choir", 52, CHOIR, 40, 84, [A("FormantChoir", "Formant choir"), A("VoicForm", "STK VoicForm")], { pan: 0, kp: 0.5, vib: 14, sectional: true, attack: 0.18, release: 0.35, noise: 0.2, a: 0, b: 0.4, level: 0.55, names: ["Vowel", "Spread"] }),
];

export const SECTIONS = ["Woodwinds", "Brass", "Strings", "Percussion", "Keys and plucked", "Choir"];
