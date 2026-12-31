// ---- Rosewood: a physically modelled violin ---------------------------------
//
// String   : modal (stiff, lossy), one set of transverse and one of torsional modes.
//            Every mode is an exactly solved damped oscillator, so pitch and decay
//            are exact at any sample rate.
// Bow      : point contact with temperature-dependent rosin friction (after Smith &
//            Woodhouse 2000). The force follows from the string state in closed form:
//            no iteration, cannot blow up.
// Player   : bow speed, contact point and force per playing style; force is given
//            relative to the playable (Schelleng) range of the string being bowed.
// Body     : a cascade of resonances fitted to recordings (tables.ts).

const MAX_FRAMES: i32 = 8192;
const MAXM: i32 = 110;      // transverse modes per string
const MAXT: i32 = 8;        // torsional modes per string
const CTRL: i32 = 64;       // string steps between control updates
const NG: i32 = 36;         // gesture values per style

// gesture value indices (see fit/space.py)
const G_V0 = 0, G_V1 = 1, G_B0 = 2, G_B1 = 3, G_P0 = 4, G_P1 = 5, G_A0 = 6, G_A1 = 7;
const G_ACC = 8, G_REL = 9, G_N0 = 10, G_N1 = 11, G_D0 = 12, G_D2 = 13, G_CONTACT = 14, G_RATE = 15;
const G_MU = 16, G_TAU = 17, G_VDEPTH = 18, G_VRATE = 19, G_VDELAY = 20;
const G_PPOS = 21, G_PDUR = 22, G_CLICK = 23, G_L0 = 24, G_L1 = 25, G_NOISEF = 26, G_JIT = 27, G_MUTE = 28, G_D1 = 29, G_THUMP = 30, G_DPITCH = 31;
const G_FAST = 32, G_SLOWW = 33, G_SPLIT = 34, G_HARD = 35;

// styles
const S_SUS = 0, S_NONVIB = 1, S_MOLTO = 2, S_TREM = 3, S_SPIC = 4, S_STAC = 5, S_MART = 6, S_PIZZ = 7;
const S_SNAP = 8, S_BATT = 9, S_TRATTO = 10, S_PONT = 11, S_TASTO = 12, S_SORD = 13, S_NHARM = 14, S_AHARM = 15, S_TRILL = 16;

// open strings G3 D4 A4 E5: frequency, mass per length (kg/m), tension (N), stiffness coefficient
const OPEN_HZ: StaticArray<f64> = [195.998, 293.665, 440.0, 659.255];
const RHO: StaticArray<f64> = [2.6e-3, 1.35e-3, 0.72e-3, 0.39e-3];
const TENSION: StaticArray<f64> = [44.0, 49.0, 55.0, 72.0];
const STIFF: StaticArray<f64> = [3.0e-5, 2.2e-5, 1.5e-5, 2.0e-5];
const SCALE_M: f64 = 0.328;

let seed: u32 = 0x2545f491;
function rnd(): f64 {
  seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
  return <f64>seed * 4.656612873077393e-10 - 1.0;
}

@inline function clamp(x: f64, lo: f64, hi: f64): f64 { return x < lo ? lo : x > hi ? hi : x; }
@inline function lerp(a: f64, b: f64, t: f64): f64 { return a + (b - a) * t; }

class Str {
  // modal state: a = omega*q, v = dq/dt
  a: StaticArray<f64> = new StaticArray<f64>(MAXM);
  v: StaticArray<f64> = new StaticArray<f64>(MAXM);
  c: StaticArray<f64> = new StaticArray<f64>(MAXM);
  s: StaticArray<f64> = new StaticArray<f64>(MAXM);
  ph: StaticArray<f64> = new StaticArray<f64>(MAXM); // mode shape at the bow
  ta: StaticArray<f64> = new StaticArray<f64>(MAXT);
  tv: StaticArray<f64> = new StaticArray<f64>(MAXT);
  tc: StaticArray<f64> = new StaticArray<f64>(MAXT);
  ts: StaticArray<f64> = new StaticArray<f64>(MAXT);
  tph: StaticArray<f64> = new StaticArray<f64>(MAXT);
  // the string's other plane of motion, used by plucked and struck notes: it drives the bridge hard and dies fast
  a2: StaticArray<f64> = new StaticArray<f64>(MAXM);
  v2: StaticArray<f64> = new StaticArray<f64>(MAXM);
  c2: StaticArray<f64> = new StaticArray<f64>(MAXM);
  s2: StaticArray<f64> = new StaticArray<f64>(MAXM);
  two: bool = false;
  both: f64 = 0;       // how far the bow is on a second string as well
  // what the string was still doing when a new stroke began: it fades out in the second plane, so nothing jumps
  tail: i32 = 0; tn: i32 = 0;
  // this one note, as this hand played it: no two are alike
  qk: f64 = 0; qkOn: f64 = 0; qkOff: f64 = 0; qkC: f64 = 0.5; qkTilt: f64 = 0; // a quick stroke: how much it is one, how far below its crest it begins and ends (dB), where the crest is, its tone (dB an octave)
  sw: f64 = 1.0; swA: f64 = 0; swC: f64 = 0.45; swL: f64 = 0.3; swT: f64 = 0; // the stroke's arc: gain now, depth (dB), where its crest is, how long it is meant to last, time in it
  env: f64 = 1.0;      // how far the bow is on its way to full speed
  tauB: f64 = 0.03;    // and how fast it gets there
  grow: f64 = 1.0;     // the swing of the string grows by this per step as the bow speeds up
  bite: f64 = 0; biteLp: f64 = 0.02;  // bow sound at the start, and how long it lasts
  scr: f64 = 1.0;      // loudness of the bow's scratch
  colour: f64 = 1.0;   // and how bright it is
  lean: f64 = 1.0; offset: f64 = 0; scoop: f64 = 0; push: f64 = 1.0; // contact point, pitch (semitones), bow speed
  // every overtone's own swelling with the vibrato: gain now, where it sits on the resonances (sine and cosine)
  w: StaticArray<f64> = new StaticArray<f64>(MAXM); ws: StaticArray<f64> = new StaticArray<f64>(MAXM); wc: StaticArray<f64> = new StaticArray<f64>(MAXM);
  // this stroke's own colour: a gain for every overtone, drifting to a second one while the note lasts
  hue: StaticArray<f64> = new StaticArray<f64>(MAXM); hueT: StaticArray<f64> = new StaticArray<f64>(MAXM);
  hue0: StaticArray<f64> = new StaticArray<f64>(MAXM); turn: f64 = 0; slide: f64 = 0; arc: f64 = 0; // when it turns next; where the pitch leans to
  ease: f64 = 0; easeT: f64 = 0.3; // how much the stroke gives way after its crest, and how soon
  bend: f64 = 0; // how far vibrato has the pitch from the middle of the note, in semitones
  passing: f64 = 0; ampNow: f64 = 0; trebleNow: f64 = 1.0; pressNow: f64 = 1.0; // gain and colour as they are, on the way from one note to the next
  come: f64 = 1.0; comes: f64 = 0.045; toTurn: f64 = 0; give: f64 = 1.0; // the bow is about to turn on this held note: in how many seconds, how much of the tone is left meanwhile
  arm: f64 = 0; armQ: f64 = 0;   // slow and quicker drift of the stroke
  wanA: f64 = 0; wanB: f64 = 0;  // slow and quick unsteadiness of the scratch
  grain: f64 = 1.0;    // the same for the grain of the friction itself
  hair: f64 = 0;       // level of the hair's hiss right now
  p0: f64 = 0; p1: f64 = 0; p2: f64 = 0; pl: f64 = 0; // pink noise
  crumb: f64 = 0; cling: f64 = 1.0; shelf: f64 = 0; top1: f64 = 0; top2: f64 = 0; oct1: f64 = 0; oct2: f64 = 0;
  rise: f64 = 1.0; riseK: f64 = 1.0;
  n: i32 = 0;
  nt: i32 = 0;
  idx: i32 = 0;
  be: f64 = 0.1;       // contact point as a share of the sounding string

  active: bool = false;
  id: i32 = -1;
  held: bool = false;
  age: f64 = 0;
  quiet: i32 = 0;

  style: i32 = 0;
  dyn: f64 = 0.6;
  midi: f64 = 69;      // sounding target
  cur: f64 = 69;       // glided pitch
  glide: f64 = 0.0;    // semitones per control step
  tunedHz: f64 = 0;
  tunedRel: bool = false;
  tunedBeta: f64 = 0;
  dynNow: f64 = 0.6;   // the dynamic the bow is at; follows dyn smoothly
  // the player's ear: the time between slips tells what pitch the string is really giving
  fix: f64 = 1.0;
  lastSlip: f64 = -1;
  clock: f64 = 0;
  slipping: bool = false;
  slips: i32 = 0;      // times the hair has let go: once per period is the bowed tone proper
  stuck: f64 = 0;
  target: f64 = 440;
  bent: f64 = 0;
  harmonic: i32 = 1;   // >1: light finger at 1/harmonic of the sounding string
  t: f64 = 0;          // seconds since note start
  tRel: f64 = -1;      // seconds since release began, -1 while playing
  wish: i32 = 0;       // the string this note belongs on
  damp: bool = false;  // the next note needs this very string: the finger moves and the old note stops
  pace: f64 = 1.0;     // 1: slow notes; quick ones are bowed lighter
  force: f64 = 1.0;    // weight on the bow against the recorded player's
  press: f64 = 0;      // state of the filter that softens the tone of a light bow
  lasted: f64 = 0;     // how long the note was held
  hurry: bool = false; // another note has taken over: the bow has left this string for good
  vibPhase: f64 = 0;
  vibDrift: f64 = 0;
  trillPhase: f64 = 0;

  // bow
  vb: f64 = 0; vbT: f64 = 0;       // speed
  fn_: f64 = 0; fnT: f64 = 0;      // normal force
  dir: f64 = 1;
  temp: f64 = 0; bent_: f64 = 0; began: f64 = -1; light: f64 = 1; slid: bool = false; // (temp: how warm the rosin is; how far it is bent, m; whether it slipped last)
  noise: f64 = 0;
  noiseAmp: f64 = 0;
  rough: f64 = 0;      // unevenness of the friction itself (moves the string, adds no sound of its own)
  bitten: f64 = 0;     // the bow's weight bends the string: how far from the note this stroke begins (semitones)
  own: f64 = 0; land: f64 = 1; catchUp: f64 = 0.03; waver: f64 = 0; hold: f64 = 1; fray: f64 = 0; frayAt: f64 = 0.3; frayW: f64 = 0.2; frayT: f64 = 0; tip: f64 = 0; // the hand's hold on the bow, never quite the same
  heavy: f64 = 0;      // how much too hard the hand presses at the start
  jit: f64 = 0;
  slipNoise: f64 = 0;
  beta: f64 = 0.1;
  gsum: f64 = 1;       // sum of phi^2 / mode mass * dt
  gt: f64 = 0;
  k: f64 = 0;          // dt / modal mass
  kt: f64 = 0;
  z: f64 = 0.2;        // wave impedance
  tau: f64 = 0.001;
  muD: f64 = 0.3;
  muS: f64 = 1.0;

  hillA: f64 = 0; hillB: f64 = 0; hillK: f64 = 0; hillT: f64 = 0; airy: f64 = 0; // the overtones that open up (hill)
  soft: f64 = 0;  // 1: a note of moderate pace joined to the one before (0: quick, or after a rest): it takes over, it does not strike
  vibA: f64 = 0; vibOn: f64 = 0; vibR: f64 = 1; vibT: f64 = 0; vibG: f64 = 0; bare: bool = false; // the left hand (hand()): full swing in cents, how much of it is there from the start, speed, how far it has got into the swing; an open string
  // the bridge under this string (uAnswer) and the outer hairs of the bow (uWide)
  bx: StaticArray<f64> = new StaticArray<f64>(NBR); bu: StaticArray<f64> = new StaticArray<f64>(NBR); vB: f64 = 0; pull: f64 = 0; tunedKnob: f64 = 0; tamed: f64 = 1; coupled: bool = false; zk: f64 = 0;
  phA: StaticArray<f64> = new StaticArray<f64>(MAXM); phB: StaticArray<f64> = new StaticArray<f64>(MAXM); tempA: f64 = 0; tempB: f64 = 0; wide: bool = false; pullE: f64 = 0; gA: f64 = 0; gB: f64 = 0; gAM: f64 = 0; gBM: f64 = 0; gAB: f64 = 0; fA: f64 = 0; fB: f64 = 0; fM: f64 = 0;
  // the other strings on the same bridge (uBond), and the string's swing towards and away from the bow (uPlane)
  pre: StaticArray<f64> = new StaticArray<f64>(18); vR: f64 = 0; other: f64 = 0; plane: bool = false; a3: StaticArray<f64> = new StaticArray<f64>(MAXM); v3: StaticArray<f64> = new StaticArray<f64>(MAXM); d3: StaticArray<f64> = new StaticArray<f64>(MAXM);
  sOff: f64 = 0; sLen: f64 = 0; sT: f64 = 0; // a slide of the finger: from how far off (semitones), how long, time in it
  chord: Str | null = null; // the first string of the chord this note belongs to: one hand and one bow move them all
  // pluck / strike
  pLeft: i32 = 0; pLen: i32 = 1; pAmp: f64 = 0; click: f64 = 0;
  thLeft: i32 = 0; thLen: i32 = 1; thAmp: f64 = 0;
  bounce: i32 = 0; bounceAt: f64 = -1; gap: f64 = 0.08;

  reset(): void {
    this.a3.fill(0); this.v3.fill(0); this.vR = 0; this.other = 0; this.sLen = 0;
    this.a.fill(0); this.v.fill(0); this.ta.fill(0); this.tv.fill(0); this.a2.fill(0); this.v2.fill(0);
    this.bx.fill(0); this.bu.fill(0); this.vB = 0; this.pull = 0; this.tempA = 0; this.tempB = 0; this.hillA = 0; this.hillB = 0; this.airy = 0; this.tail = 0; this.shelf = 0; this.top1 = 0; this.top2 = 0; this.oct1 = 0; this.oct2 = 0; this.press = 0; this.hair = 0; this.grow = 1.0; this.temp = 0; this.noise = 0; this.jit = 0; this.vb = 0; this.fn_ = 0;
  }
}

// the bow hair's hiss against the tone, steady and at the start (fit/noise.py, fit/phrases.py)
const HAIR: StaticArray<f64> = [0.034, 0.02];
const BITE: f64 = 0.04; // a trained player's start: hardly any (0.15 sounded like a beginner's)
// the bow noise of a played note at Scratch 0 dB, per violin: brought down to a real violin playing alone (cremona.py, fit/noise.py)
const TAME: StaticArray<f64> = [0.2, 0.2];
export function labTame(a: f64, b: f64): void { TAME[0] = a; TAME[1] = b; }
// how much of the treble above 3 kHz each string gives (strings G D A E of violin A, then B; fit/strings.py)
const TREBLE: StaticArray<f64> = [0.25, 0.5, 0.35, 1.15, 0.55, 0.7, 1.15, 1.3];
// The recorded players press hard. By default the bow is lighter than theirs, lighter still in quick notes, and
// a light bow rounds the corner that runs round the string: a softer tone, most on the thick strings (G D A E).
const LIGHT: StaticArray<f64> = [0.9, 0.15]; // weight against the recorded one; share of it that quick notes give up
export function labLight(a: f64, b: f64): void { LIGHT[0] = a; LIGHT[1] = b; }
const ROUND: StaticArray<f64> = [1.1, 1.1, 0.35, -0.9, 0.5, 0.4, 0.15, -0.1]; // violin A, then B
let DRIFT: f64 = 1.8, DRIFTQ: f64 = 0.9; export function labDrift(v: f64): void { DRIFT = 1.8 * v; DRIFTQ = 0.9 * v; } // unevenness of the stroke (fit/alive.py)

// Vibrato sweeps every overtone over the wood's hundreds of narrow resonances, so each swells and fades by
// itself; without vibrato they stand nearly still (both measured, fit/alive.py). The modelled resonances
// (Wood) give about half of it, this the rest: a random slope for each overtone, nothing added at the middle
// of the note, so its colour stays as fitted. Depth in dB per violin; cycles of the slope per unit of ln f.
// No violinist plays a note the same way twice. The same note, repeated: overtones differ by 4 dB in solo playing
// and by 2 to 3 dB between the takes of the samples, the pitch by 7 cents (fit/lifelike.py).
// Within a note the colour shifts by 2.5 to 5.8 dB from its first half to its second with every player (fit/many.py).
// Here: colour (dB), its drift within a note (dB), pitch (semitones), how far quick strokes ease off after the crest, pitch drift,
// how much a stroke swells or dies away as it is drawn (neper).
const LIFE: StaticArray<f64> = [2.2, 3.5, 0.09, 0.12, 0.05, 0.1];
export function labLife(i: i32, v: f64): void { LIFE[i] = v; }
const HUEMAX: f64 = 0.75; // no overtone louder than 6.5 dB above its place: about one note in a hundred used to jump out
let hueDepth: f64 = 1.0;
// The bridge of a violin favours the overtones around 2 to 3 kHz. Played louder they grow faster than the tone itself (8 dB from
// pianissimo to fortissimo at 1.2 to 3.5 kHz, 12 dB above), through a long note they open up, and they shimmer with the vibrato: that is
// what sings, or cries (fit/bright.py, fit/many.py). Gain at the top of the hill: middle, by loudness, by vibrato; air above 7 kHz.
const HILL: StaticArray<f64> = [0.62, 1.0, 0.35, 1.2];
const HILL_BY: StaticArray<f64> = [0.6, 0.65, 0.65, 0.35];
const HILL_HZ: StaticArray<f64> = [2300.0, 2300.0, 2300.0, 2000.0];
let cry: f64 = 1.0; // 0: none (a section, another instrument); set by the Brilliance knob
export function labHill(i: i32, v: f64): void { HILL[i] = v; }
// an instrument whose low strings are too bright there: taken away instead (strings C G D A of the cello alone)
let hillCut: bool = false;
const CUT: StaticArray<f64> = [-0.5, -0.4, -0.35, -0.5];
// how a soloist rises above the orchestra (the real one of the Summer, bars 40 to 55, note by note): dB every four semitones from 15 above
// the lowest string; and what is taken from the brilliance at the very top, where theirs lies in the first three overtones
const SOAR: StaticArray<f64> = [0.0, 1.5, 2.5, 6.0, 4.0, 3.0, 4.0, 4.0];
const TOP: StaticArray<f64> = [6.0, 24.0, 7.0, 2.6, 0.2, 1.6, 1.4]; // dB above 3 kHz, from where (semitones above the lowest string), over how many: their 4th to 6th overtones are 6 to 10 dB weaker than ours were
export function labTop(i: i32, v: f64): void { if (i == 0) TOP[0] = v; else if (i > 9) TOP[i - 9] = v; else SOAR[i] = v; }
// ... so what is taken away there begins above the third overtone and moves with the note: corner (times the note), what is left far above it, per step (two steps)
@inline function topmost(st: Str): f64 { return smooth((st.cur - lowest - TOP[1]) / TOP[2]); }
@inline function soar(st: Str): f64 {
  if (labRecorded || crowd > 0.0 || evenOwn || st.two) return 0.0;
  const x = clamp((st.cur - lowest - 15.0) / 4.0, 0.0, 6.999), i = <i32>x;
  return lerp(unchecked(SOAR[i]), unchecked(SOAR[i + 1]), x - <f64>i);
}
function hill(st: Str): void {
  // quick notes have it at once, and it grows towards the end of the stroke: a tone that only darkens sounds struck (fit/shape.py)
  const open = lerp(1.5, 1.0, st.pace) + lerp(0.4, 0.12, st.pace) * smooth((st.t - 0.05) / lerp(0.2, 0.6, st.pace));
  const k = (HILL[0] + HILL[1] * (st.dynNow - 0.6)) * open + HILL[2] * clamp(st.bend * 5.0, -1.0, 1.0);
  if (hillCut) { st.hillT = st.two ? 0.0 : unchecked(CUT[st.idx]); return; }
  st.hillT = labRecorded || st.two ? 0.0 : cry * unchecked(HILL_BY[st.idx]) * clamp(k, -0.2, 1.6) - DUO[1] * st.both;
}
function newHue(st: Str): void {
  const on = labRecorded || st.two ? 0.0 : 0.1151 * Math.min(1.6, uVary) * hueDepth;
  // nor far below it: in a quick note it would be lost, and in a long one the tone turns hollow, like a clarinet's
  const low = lerp(-0.25, -0.5, st.pace);
  const c = on * LIFE[0], d = on * LIFE[1], e0 = c * c, e1 = c * c + d * d;
  for (let m = 0; m < MAXM; m++) {
    const g = m == 0 ? 0.5 : m < 6 && hueDepth < 1.0 ? 0.5 : 1.0, x = 1.67 * g * chance() * c, y = x + 1.67 * g * chance() * d;
    st.hue[m] = Math.exp(clamp(x - g * g * e0, low, HUEMAX * hueDepth)); st.hue0[m] = st.hue[m]; st.hueT[m] = Math.exp(clamp(y - g * g * e1, low, HUEMAX * hueDepth)); // as loud on average as without
  }
}
// in a long note the colour goes on wandering, around the note's own
function turnHue(st: Str): void {
  const c = 0.1151 * Math.min(1.6, uVary) * 0.35 * LIFE[1] * hueDepth;
  for (let m = 0; m < MAXM; m++) { const g = m == 0 ? 0.5 : m < 6 && hueDepth < 1.0 ? 0.5 : 1.0; st.hueT[m] = Math.max(0.6, Math.min(Math.exp(HUEMAX * hueDepth), st.hue0[m] * Math.exp(1.67 * g * chance() * c - g * g * c * c))); }
}
// One bow on two strings shares its weight between them: each gives less treble than alone. The solo of the Summer, a held note over quick ones, had
// 3 dB more than the real one from 1.6 to 6 kHz: squeaky and metallic. Above 3 kHz (dB), and off the hill.
// a section against a real orchestra (the Summer, four passages): dB above 3 kHz
let BLAZE: f64 = 4.5; export function labBlaze(v: f64): void { BLAZE = v; }
const DUO: StaticArray<f64> = [6.0, 0.5];
export function labDuo(i: i32, v: f64): void { DUO[i] = v; }
const SWAY: StaticArray<f64> = [6.5, 3.6];
let swayQ: f64 = 50.0;
// the higher a note, the more its overtones shimmer (held notes: 4 dB of swing in the middle, 6 to 9 at the top, spark: fit/lifelike.py) and
// the more brilliant it is: how much more swing; dB above some 3 kHz, one player and a section; and dB for every note
const SPARK: StaticArray<f64> = [1.7, 2.0, 10.0, 1.5];
export function labSpark(i: i32, v: f64): void { SPARK[i] = v; }
let swayAll: f64 = 1.0; // by kind of instrument
export function labSway(a: f64, b: f64, q: f64): void { SWAY[0] = a; SWAY[1] = b; swayQ = q; }
function sway(st: Str, fresh: bool): void {
  if (fresh) {
    st.bend = 0;
    for (let m = 0; m < MAXM; m++) {
      const x = Math.PI * rnd(), g = m == 0 ? 0.4 : 1.0;
      st.ws[m] = g * Math.sin(x); st.wc[m] = g * Math.cos(x);
    }
    newHue(st); st.turn = 0.35;
    for (let m = 0; m < MAXM; m++) st.w[m] = st.hue[m] * st.sw;
    return;
  }
  const x = 2.0 * Math.PI * swayQ * 0.05776 * st.bend, depth = labRecorded ? 0.0 : 0.1151 * SWAY[player] * swayAll * (1.0 + SPARK[0] * smooth((st.cur - lowest - 14.0) / 26.0));
  const hueK = clamp(<f64>CTRL * dt / (0.05 + 0.15 * st.pace), 0.0, 1.0);
  if (!labRecorded && st.t > st.turn) { st.turn = st.t + 0.35 + 0.15 * chance(); turnHue(st); }
  const co = depth * (Math.cos(x) - 1.0), si = depth * Math.sin(x);
  // they trade energy, they do not add any: divided by the mean square over all slopes
  const q = co * co + si * si, even = 1.0 / Math.sqrt(1.0 + q + 0.09375 * q * q), q0 = 0.16 * q;
  for (let m = 0, n = st.n; m < n; m++) {
    const u = unchecked(st.ws[m]) * co + unchecked(st.wc[m]) * si;
    const h = unchecked(st.hue[m]) + (unchecked(st.hueT[m]) - unchecked(st.hue[m])) * hueK;
    unchecked(st.hue[m] = h);
    unchecked(st.w[m] = (1.0 + u + 0.5 * u * u) * even * h * st.sw);
  }
  st.w[0] = st.w[0] / even / Math.sqrt(1.0 + q0 + 0.09375 * q0 * q0);
}

// the four strings of the instrument being played, its lowest note, and how much smaller a violin of the same shape is
// (semitones): the ensemble (strings.ts) puts another player's here before each turn
let strings: Str[] = [];
let lowest: f64 = 55.0, evenShift: f64 = 0.0;
// one of many in a section: overtones up to here, a string too soft to be heard among them (against its level) sleeps, the ring is shorter
let roundHz: f64 = 1500.0; // a light bow softens the tone from here on up
let topHz: f64 = 17500.0, sleepAt: f64 = 2e-5, ringLoss: f64 = 1.0;
// one set of gestures per violin (each recorded player) and style
const gest: StaticArray<f64> = new StaticArray<f64>(2 * NSTYLE * NG);
let player: i32 = 0;
@inline function G(style: i32, i: i32): f64 { return unchecked(gest[(player * NSTYLE + style) * NG + i]); }

let sr: f64 = 44100;
let over: i32 = 2;
let dt: f64 = 1.0 / 88200.0;

// user controls, already turned into factors by the plugin part
let uPress: f64 = 1.0, uPos: f64 = 1.0, uSpeed: f64 = 1.0, uNoise: f64 = 1.0, uRelease: f64 = 1.0;
let uVibDepth: f64 = 1.0, uVibRate: f64 = 1.0, uBright: f64 = 0.0;
// the Warmth knob, as it is applied (it glides): 0 lean and brilliant, 1 dark. The body's air rings louder (AIR in ensemble.ts and plugin.ts) and
// everything above 3 kHz steps back, except that very high notes keep most of their shine
let uWarm: f64 = 0.5;
const WARM: StaticArray<f64> = [10.0, 6.0, 5.0]; // dB at full warmth: air in a section, air of one player, treble taken away
export function labWarm(i: i32, v: f64): void { WARM[i] = v; }
// how a bow stroke starts: time constant of the arm getting up to speed; bow sound at the start, and how
// much of it notes get that follow straight on; how unlike each other the notes are; the bow's scratch
let uStart: f64 = 0.035, uBite: f64 = 1.0, uLater: f64 = 0.35, uVary: f64 = 1.0, uScratch: f64 = 1.0;
let uBody: f64 = 1.0;
let uRing: f64 = 0.5;  // how long a string rings on once the bow has left it
// what was played just before: notes that follow on start differently from the first one
let now: f64 = 0, lastOn: f64 = -10.0, lastOff: f64 = -10.0, lastRest: f64 = 1.0, lastPace: f64 = 1.0, lastOthers = false;
// for the fitter: start each stroke the way the recorded player did (the style's own slow swell)
let labRecorded: bool = false;
// performance data for the fitter: replaces the style's own vibrato when >= 0
let labDepth: f64 = -1.0, labRate: f64 = 0.0, labDelay: f64 = -1.0;

// Bowed strings swing in two directions (uPlane): along the bow, and towards and away from it. The second is a hair (3 cents) apart in pitch, driven by the bridge,
// which stands askew, and by the tilt of the bow (letting it press on the hair as well made loud low notes rough).
const SPLIT: f64 = 0.0018;
const TWIST: StaticArray<f64> = [0.4, 0.18]; // how askew the bridge is, the tilt of the bow
export function labTwist(a: f64, b: f64): void { TWIST[0] = a; TWIST[1] = b; }
// Recompute the modes of a string for its current pitch and damping.
const TORS: StaticArray<f64> = [5.2, 40.0, 2.2]; // twisting: first resonance against the pitch, its Q, its inertia against the string's mass
export function labTors(i: i32, v: f64): void { TORS[i] = v; }
// The rosin under a viola, a cello or a bass, after van Walstijn and others 2026 (their set without a dependence on speed, fig. 13): it warms while it slips and
// holds less for it, and gives a little like rubber before it lets go. With it, and a lighter bow, the thick strings find their tone in a fraction of the time.
let uLaw: bool = false, lawTop: i32 = 3, lawLight: f64 = 1.0, lawTrim: f64 = 0.0, lawShine: f64 = 1.0; // (set for each player: ensemble.ts; up to which string: the thin ones speak at once without it; loudness, dB, and treble given back)
@inline function ruled(st: Str): bool { return uLaw && st.idx <= lawTop; }
const LAW: StaticArray<f64> = [1.05, 0.3, 35.0, 2.0, 1.0e-6, 0.2, 1.0e-4, 1.0e6, 0.01, 2.2, 0.25, 0.35]; // grip cold, share left when hot, temperature between (K above the room), steepness; heat kept, carried off with speed, always; stiffness (1/m); width of hair (m); weight of the bow in a soft note, which would not speak under a light one, up to which loudness, and over how much it lightens
@inline function soft(t: f64): f64 { const x = Math.pow(Math.max(0.0, t) / LAW[2], LAW[3]); return LAW[0] * (1.0 + LAW[1] * x) / (1.0 + x); }
@inline function warmth(t: f64, mu: f64, slip: f64, n: f64): f64 { return (t + dt / LAW[4] * mu * slip) / (1.0 + dt / LAW[4] * (LAW[5] * Math.sqrt(slip * LAW[8] / Math.max(1e-4, n)) + LAW[6])); }
function tune(st: Str, f0: f64): void {
  st.tunedHz = f0; st.tunedRel = st.tRel > 0.0; st.tunedBeta = st.beta; st.tunedKnob = uAnswer * 1000.0 + uWide + uPlane * 1e5 + (ruled(st) ? 0.5 : 0.0);
  const i = st.idx;
  const open = unchecked(OPEN_HZ[i]);
  const rho = unchecked(RHO[i]);
  const cw = Math.sqrt(unchecked(TENSION[i]) / rho);
  const L = cw / (2.0 * f0);
  st.z = Math.sqrt(unchecked(TENSION[i]) * rho);
  const mass = rho * L * 0.5;
  st.k = dt / mass;
  // the bow sits a fixed distance from the bridge: its share of the string grows as the string is stopped.
  // A lightly touched harmonic keeps only every k-th mode: those behave as a string of 1/k the period,
  // and the player bows nearer the bridge for it.
  const k = <f64>st.harmonic;
  const beta = k > 1.0 ? clamp(st.beta * f0 / open * k, 0.03, 0.2) : clamp(st.beta * f0 / open, 0.02, 0.45);
  const Bc = unchecked(STIFF[i]) * (f0 / open) * (f0 / open);
  const style = st.style;
  const fingered = st.midi > 12.0 * Math.log2(open / 440.0) + 69.5 ? 1.0 : 0.0;
  // a hard pluck loses energy faster than a gentle one
  const byPitch = Math.pow(f0 / 440.0, G(style, G_DPITCH)) * (st.two ? Math.pow(2.0, G(style, G_HARD) * (st.dynNow - 0.5) * 2.0) : 1.0);
  let d0 = G(style, G_D0) * (1.0 + 0.6 * fingered) * byPitch;
  const d1 = G(style, G_D1) * byPitch;
  let d2 = G(style, G_D2) * (1.0 + 0.3 * fingered) * Math.pow(2.0, -uBright);
  // what the bridge takes by itself is no longer the string's own loss: the average of the two stays what it was, but each overtone gets its own share
  st.coupled = uAnswer > 0.0 && !labRecorded; st.tamed = st.coupled && !st.two ? tame(st, f0) * (st.tRel > 0.0 ? WOLF[3] : 1.0) : 1.0; /* how long a left string rings is fitted to a violin alone (fit/ringing.py) */ const own0 = d0, took = st.coupled ? st.tamed * st.tamed * uAnswer * brY * st.z * st.z / (2.0 * mass) : 0.0; st.zk = st.z * st.k * st.tamed;
  // after release the finger lifts: the ring dies quickly, unless it is an open plucked string
  if (st.tRel > 0.0) {
    if (labRecorded) d0 += 9.0 / Math.max(0.05, leaving(st) * 6.0);
    else {
      // Another string has taken over: this one rings on, an open one longest. If the next note needs this string, it stops.
      // (measured on a violin alone, fit/ringing.py: 150 ms on, a crossed string is 4 to 7 dB louder than a refingered one)
      const free = rings(st);
      // nothing follows: finger and hand stay where they are and the string swings on by itself (fit/resonance.py)
      const extra = st.hurry ? (free ? CROSS[0] : CROSS[1]) : (free ? FREE[0] : FREE[1]);
      d0 += st.damp ? 50.0 : Math.min(50.0, ringLoss * extra * Math.pow(4.0, 1.0 - 2.0 * uRing));
    }
  }
  const nyq = Math.min(topHz, sr * 0.45);
  let n = 0, gsum = 0.0;
  st.be = beta;
  for (let m = 1; m <= MAXM; m++) {
    const h = <f64>(m * st.harmonic);
    const fm = h * f0 * Math.sqrt((1.0 + Bc * h * h) / (1.0 + Bc));
    if (fm > nyq) break;
    const khz = fm * 0.001;
    let sigma = d0 + d1 * khz + d2 * khz * khz;
    if (took > 0.0) { const own = own0 + d1 * khz + d2 * khz * khz; sigma += Math.max(st.two ? PLUCK * own : 0.6 + 0.8 * khz, own - took * gives(fm * brSize)) - own; }
    const r = Math.exp(-sigma * dt);
    const w = 2.0 * Math.PI * fm * dt;
    unchecked(st.c[n] = r * Math.cos(w));
    unchecked(st.s[n] = r * Math.sin(w)); unchecked(st.d3[n] = w * SPLIT);
    if (st.two) {
      const r2 = Math.exp(-sigma * (st.coupled ? 1.0 : G(style, G_FAST)) * dt);
      const w2 = w * (1.0 + G(style, G_SPLIT) * 0.0005776);
      unchecked(st.c2[n] = r2 * Math.cos(w2));
      unchecked(st.s2[n] = r2 * Math.sin(w2));
    }
    const ph = Math.sin(Math.PI * <f64>m * beta);
    unchecked(st.ph[n] = ph);
    gsum += ph * ph;
    n++;
  }
  for (let m = n; m < st.n; m++) { unchecked(st.a[m] = 0); unchecked(st.v[m] = 0); }
  const flat = uPlane > 0.0 && !labRecorded && crowd == 0.0 && !st.two; if (st.plane && !flat) { st.a3.fill(0); st.v3.fill(0); } st.plane = flat;
  if (flat) for (let m = n; m < st.n; m++) { unchecked(st.a3[m] = 0); unchecked(st.v3[m] = 0); }
  st.wide = uWide > 0.0 && !ruled(st) && !labRecorded && crowd == 0.0 && !st.two && k == 1.0;
  if (st.wide) {
    const half = Math.min(0.45 * beta, 0.0005 * uWide / L); let ga = 0.0, gb = 0.0, gam = 0.0, gbm = 0.0, gab = 0.0;
    for (let m = 0; m < n; m++) { const p = Math.sin(Math.PI * <f64>(m + 1) * (beta - half)), q = Math.sin(Math.PI * <f64>(m + 1) * (beta + half)); unchecked(st.phA[m] = p); unchecked(st.phB[m] = q); ga += p * p; gb += q * q; gab += p * q; const c = unchecked(st.ph[m]); gam += p * c; gbm += q * c; }
    st.gAM = gam * st.k; st.gBM = gbm * st.k; st.gAB = gab * st.k;
    st.gA = ga * st.k; st.gB = gb * st.k;
  }
  if (st.tail == 0) for (let m = n; m < st.n; m++) { unchecked(st.a2[m] = 0); unchecked(st.v2[m] = 0); }
  st.n = n;
  st.gsum = gsum * st.k;
  // torsion: multiples of about 5 times the string's pitch, heavily damped
  let nt = 0, gt = 0.0;
  st.kt = dt / (mass * TORS[2]);
  for (let m = 1; m <= MAXT; m++) {
    const fm = <f64>m * f0 * TORS[0];
    if (fm > nyq) break;
    const r = Math.exp(-(Math.PI * fm / TORS[1]) * dt);
    const w = 2.0 * Math.PI * fm * dt;
    unchecked(st.tc[nt] = r * Math.cos(w));
    unchecked(st.ts[nt] = r * Math.sin(w));
    const ph = Math.sin(Math.PI * <f64>m * beta);
    unchecked(st.tph[nt] = ph);
    gt += ph * ph;
    nt++;
  }
  st.nt = nt;
  st.gt = gt * st.kt;
  st.tau = G(style, G_TAU) / f0;
}

// The last thing before the output: what would go over the top turns everything down for a moment, 1.5 ms ahead, so the wave keeps its shape
// (bending the wave over 0.8, as it was before, sounded harsh in loud chords).
const TOP_AT: f64 = 0.95, LOOK_MAX: i32 = 1024;
class Limiter {
  l: StaticArray<f64> = new StaticArray<f64>(LOOK_MAX); r: StaticArray<f64> = new StaticArray<f64>(LOOK_MAX); g: StaticArray<f64> = new StaticArray<f64>(LOOK_MAX);
  n: i32 = 66; at: i32 = 0; low: f64 = 1; hold: i32 = 0; sum: f64 = 66; back: f64 = 0; outL: f64 = 0; outR: f64 = 0;
  clear(): void { this.n = min(LOOK_MAX, max(16, <i32>(0.0015 * sr))); this.l.fill(0); this.r.fill(0); this.g.fill(1); this.at = 0; this.low = 1; this.hold = 0; this.sum = <f64>this.n; this.back = 1.0 - Math.exp(-1.0 / (0.25 * sr)); }
  run(x: f64, y: f64): void {
    const i = this.at, need = TOP_AT / Math.max(TOP_AT, Math.max(Math.abs(x), Math.abs(y)));
    if (need <= this.low) { this.low = need; this.hold = this.n; }
    else if (this.hold > 0) this.hold--;
    else this.low = Math.min(need, this.low + (1.0 - this.low) * this.back);
    this.sum += this.low - unchecked(this.g[i]); unchecked(this.g[i] = this.low);
    const g = Math.min(1.0, this.sum / <f64>this.n);
    this.outL = clamp(g * unchecked(this.l[i]), -1.0, 1.0); this.outR = clamp(g * unchecked(this.r[i]), -1.0, 1.0);
    unchecked(this.l[i] = x); unchecked(this.r[i] = y);
    this.at = i + 1 == this.n ? 0 : i + 1; if (this.at == 0) { let s = 0.0; for (let k = 0; k < this.n; k++) s += unchecked(this.g[k]); this.sum = s; }
  }
}
const limiter: Limiter = new Limiter();

// evens out the notes the body makes much louder or softer than the rest (dB, bowed notes)
let evenOwn: bool = false; // an instrument with a table of its own, from its lowest note up (ensemble.ts)
const EVEN_OWN: StaticArray<f64> = new StaticArray<f64>(50);
const EVEN_MORE: StaticArray<f64> = new StaticArray<f64>(50); let evenMore: bool = false; // a player who sits alone in the orchestra has a correction of their own on top (fit/chairs.py)
function evenDb(sounding: f64): f64 {
  if (evenMore) { const x = clamp(sounding - lowest, 0.0, 48.9), i = <i32>x; return evenBody(sounding) + lerp(unchecked(EVEN_MORE[i]), unchecked(EVEN_MORE[i + 1]), x - <f64>i); }
  return evenBody(sounding);
}
function evenBody(sounding: f64): f64 {
  if (evenOwn) {
    const x = clamp(sounding - lowest, 0.0, 48.0), i = <i32>x;
    return lerp(unchecked(EVEN_OWN[i]), unchecked(EVEN_OWN[i + 1]), x - <f64>i);
  }
  const x = clamp(sounding + evenShift - 55.0, 0.0, 45.0);
  const i = min(44, <i32>x);
  return lerp(unchecked(EVEN[player * 46 + i]), unchecked(EVEN[player * 46 + i + 1]), x - <f64>i);
}

// a section grows louder as it climbs: dB every six semitones from its lowest string, against the evened-out violin (fit/climb.py)
const NCLIMB: i32 = 8;
const CLIMB: StaticArray<f64> = [
  -4.1, -2.7, -1.0, 0.8, 2.9, 5.1, 5.5, 5.5,
  -3.0, -3.1, -2.6, -1.4, 0.4, 2.8, 5.9, 7.0,
  -2.5, -1.7, -1.0, -0.2, 0.4, 1.1, 1.7, 2.2,
  -1.7, -1.9, -1.1, 0.9, 3.0, 4.0, 4.0, 4.0];
let climb = -1; // which section, or none
export function labClimb(i: i32, v: f64): void { CLIMB[i] = v; }

function midiHz(m: f64): f64 { return 440.0 * Math.pow(2.0, (m - 69.0) / 12.0); }

// how fast the old note dies when the next is played on the same string (per second): quick notes, slow ones
const FLOW: StaticArray<f64> = [-220.0, -185.0];
export function labFlow(i: i32, v: f64): void { FLOW[i] = v; }
const JOIN: StaticArray<f64> = [0.3, 0.6, 0.5, 2.0]; // quick and slow notes: where the new tone begins, and how much of the usual rise it takes
export function labJoin(i: i32, v: f64): void { JOIN[i] = v; }
// unevenness of the grip: low notes, high notes; how much more while the bow takes the string, and how much more when it moves slower than it wants to;
// how far the hold itself wavers, some twenty times a second
const WEAVE: StaticArray<f64> = [0.05, 0.008, 3.0, 1.0, 1.0];
export function labWeave(i: i32, v: f64): void { WEAVE[i] = v; }
let weaveAll: f64 = 1.0; // by kind of instrument
const LETGO: StaticArray<f64> = [0.85, 0.003]; // how far, and in what time (s)
export function labLetgo(i: i32, v: f64): void { LETGO[i] = v; }
// A long stroke frays at its end: the bow has run out to its light tip and slows down, the hair catches and lets go unevenly. A little, never twice the same,
// and often nothing. No noise is added: it is the grip that gets uneven, so the string itself scratches. How much at the end; how much as the stroke grows
// long; how much heavier the bow gets against its speed
const FRAY: StaticArray<f64> = [4.0, 0.6, 0.3];
export function labFray(i: i32, v: f64): void { FRAY[i] = v; }
const BITTEN: f64 = 0.045; // the time it takes to settle on the note (s)
let uBitten: f64 = 0.17;
let uStray: f64 = 1.0; // how far from the true pitch single notes land, against a soloist
let ROUGH: f64 = 0.5;
export function labRough(a: f64): void { ROUGH = a; }
// Speed, force, contact point and noise from the style and the dynamic (0..1).
// ---- five things a player does that can be turned on (all 0: off) -------------------------------------------------
let uArm: f64 = 0.0, uSlide: f64 = 0.0, uStage: f64 = 0.0, uBond: f64 = 0.0, uPlane: f64 = 0.0;
// Bow catch: how heavily the bow lands on the string and how much that differs from stroke to stroke, most on the first note of a phrase (0: as before)
let uCatch: f64 = 0.0;
// Rosin: each time the string breaks loose from the hair, the rosin between them breaks a little differently, so the next hold is a little stronger or weaker.
// Now and then a larger grain gives way. It lives in the string's own motion, follows the pitch and the bow, and is not there when the bow rests: no noise is added.
// How far (share of the grip); how much one hold is like the last; how often a larger grain; how much larger
let uRosin: f64 = 0.0;
const ROSIN: StaticArray<f64> = [0.1, 0.5, 0.03, 2.0];
// its own random numbers, so that turning the knob changes the friction and nothing else the player does
let crumbs: u32 = 0x9E3779B9;
function rndRosin(): f64 { crumbs ^= crumbs << 13; crumbs ^= crumbs >>> 17; crumbs ^= crumbs << 5; return <f64>crumbs * 4.656612873077393e-10 - 1.0; }
export function labRosin(i: i32, v: f64): void { ROSIN[i] = v; }
let armSeed: u32 = 0x7f4a7c15; // their own luck: nothing else in the playing changes
function fate(): f64 { armSeed ^= armSeed << 13; armSeed ^= armSeed >>> 17; armSeed ^= armSeed << 5; return <f64>armSeed * 4.656612873077393e-10 - 1.0; }
function lot(key: i32, n: i32): f64 { let q: u32 = <u32>(key * 7919 + n + 1) * 0x9e3779b1; q ^= q >>> 15; q *= 0x85ebca6b; q ^= q >>> 13; q *= 0xc2b2ae35; q ^= q >>> 16; return <f64>q * 4.656612873077393e-10 - 1.0; }

// The bow arm. 23 soloists, 177,000 notes (human/phrase_loudness.py): a phrase begins 3 dB softer, loudness moves in waves over several notes, long notes
// are 1 dB fuller. The rest is the bow itself: down-bows are heavier than up-bows, the frog heavier than the tip, and whoever runs out of bow
// draws it slower and nearer the bridge, which keeps the loudness and makes the tone more intense. A section shares its waves (the same lot for all).
const ARMS: StaticArray<f64> = [1.7, 3.4, 0.55, 0.5, 1.4, 20.0]; // wave (dB), start of a phrase (dB), how much of it carries on, down against up (dB), swell of a long note (dB), dB from the softest to the loudest dynamic
export function labArms(i: i32, v: f64): void { ARMS[i] = v; }
class Arm {
  m1: f64 = 0; m2: f64 = 0; // the two notes before
  drawn: f64 = 0; due: f64 = 0; // how long the bow has gone one way, and when it will be out
  key: i32 = 0; n: i32 = 0; wave: f64 = 0; down: bool = false; at: f64 = 0.1; used: f64 = 0; room: f64 = 0.5; midi: f64 = 69; speed: f64 = 1.0; weight: f64 = 1.0; since: f64 = 0;
  reset(): void { this.drawn = 0; this.due = 0; this.n = 0; this.wave = 0; this.down = false; this.at = 0.1; this.used = 0; this.speed = 1.0; this.weight = 1.0; this.since = 0; }
  stroke(turned: bool): void { // a new note; turned: with the bow going the other way
    this.n++; this.since = 0;
    this.wave = ARMS[2] * this.wave + ARMS[0] * 1.3 * lot(this.key, this.n);
    if (lastRest > 0.5) { this.wave = -ARMS[1]; this.down = false; this.at = 0.1; } // lifted, and put down again near the frog
    if (turned) { this.drawn = 0; this.due = 0; this.turnBow(); }
  }
  turnBow(): void { this.down = !this.down; this.used = 0; this.room = Math.max(0.15, this.down ? 0.95 - this.at : this.at - 0.05) * 0.62; this.speed = 1.0; }
  run(h: f64, speed: f64): void {
    this.since += h; const d = Math.abs(speed) * h; this.used += d;
    this.at = clamp(this.at + (this.down ? d : -d) / 0.62, 0.02, 0.98);
    this.speed = 1.0 - 0.45 * uArm * smooth((this.used / this.room - 0.35) / 0.9);
    this.weight = 1.0 + 0.3 * uArm * (0.5 - this.at);
  }
  db(): f64 { // against the note as written
    const long = this.since, swell = ARMS[4] * (smooth((long - 0.3) / 0.8) - 1.3 * smooth((long - 1.3) / 1.8));
    return 2.0 * uArm * (this.wave + (this.down ? ARMS[3] : -ARMS[3]) + swell) * (crowd > 0.0 ? 0.85 : 1.0);
  }
}
let arm: Arm = new Arm();
function leaned(st: Str): f64 { return uArm > 0.0 && !labRecorded && !isPlucked(st.style) && st.style != S_BATT ? clamp(st.dyn + arm.db() / ARMS[5], 0.02, 1.0) : st.dyn; }

// The first echoes of a room, for one player at one place: walls, back of the stage and ceiling as mirrors (a hall 18 m wide, 10 m high, the listener 9 m
// away). They reach the two ears at different times, before the hall itself begins.
const ECHO_N: i32 = 8, ECHO_LEN: i32 = 16384;
// Walls, floor and people swallow the treble. With 6000 here the echoes made the solo squeak: half as much harsh time again in the Devil's Trill.
const ECHO_HZ = 1500.0;
class Echoes {
  buf: StaticArray<f32> = new StaticArray<f32>(ECHO_LEN); pos: i32 = 0; left: i32 = 0; lp: f64 = 0; lq: f64 = 0; x: f64 = 0; y: f64 = 0; even: f64 = 0; count: f64 = 0.4;
  tl: StaticArray<i32> = new StaticArray<i32>(ECHO_N); tr: StaticArray<i32> = new StaticArray<i32>(ECHO_N); g: StaticArray<f64> = new StaticArray<f64>(ECHO_N * 2);
  place(x: f64, y: f64, wide: f64): void {
    this.x = x; this.y = y; const d0 = Math.sqrt(x * x + (9.0 - y) * (9.0 - y)); let e = 0.0;
    for (let i = 0; i < ECHO_N; i++) {
      const sx = i == 0 || i == 4 || i == 6 ? -18.0 - x : i == 1 || i == 5 || i == 7 ? 18.0 - x : x, back = i == 2 || i == 4 || i == 5, up = i == 3 || i >= 6;
      const sy = back ? -12.0 - y : y, sz = up ? 17.3 : 0.0, n = i < 2 ? 1.0 : i < 4 ? 1.0 : 2.0;
      const far = (9.0 - sy) * (9.0 - sy) + sz * sz, dl = Math.sqrt((sx + 0.3) * (sx + 0.3) + far), dr = Math.sqrt((sx - 0.3) * (sx - 0.3) + far), d = 0.5 * (dl + dr);
      this.tl[i] = min(ECHO_LEN - 1, max(1, <i32>((dl - d0) / 343.0 * sr))); this.tr[i] = min(ECHO_LEN - 1, max(1, <i32>((dr - d0) / 343.0 * sr)));
      const a = (clamp(wide * 1.2 * sx / d, -1.0, 1.0) + 1.0) * Math.PI * 0.25, g = d0 / d * Math.pow(0.8, n) * (i & 1 ? -1.0 : 1.0);
      this.g[i] = g * Math.cos(a); this.g[ECHO_N + i] = g * Math.sin(a); e += g * g;
    }
    this.even = e;
  }
  clear(): void { this.buf.fill(0); this.left = 0; this.lp = 0; this.lq = 0; }
  // adds the echoes of x to l and r, scaled like the direct sound; returns how much the whole must be turned down to stay as loud
  share(): f64 { return 1.0 / Math.sqrt(1.0 + 4.0 * uStage * uStage * this.even * this.count); }
  run(x: StaticArray<f64>, l: StaticArray<f64>, r: StaticArray<f64>, n: i32, gain: f64, sounding: bool): void {
    if (sounding) this.left = <i32>(0.08 * sr); else this.left -= n;
    const k = 1.0 - Math.exp(-2.0 * Math.PI * ECHO_HZ / sr), all = 2.0 * uStage * gain, b = this.buf, g = this.g, tl = this.tl, tr = this.tr;
    for (let i = 0; i < n; i++) {
      this.lq += ((sounding ? unchecked(x[i]) : 0.0) - this.lq) * k; this.lp += (this.lq - this.lp) * k; const p = this.pos = (this.pos + 1) & (ECHO_LEN - 1); unchecked(b[p] = <f32>this.lp);
      let a = 0.0, c = 0.0;
      for (let q = 0; q < ECHO_N; q++) { a += unchecked(g[q]) * <f64>unchecked(b[(p - tl[q]) & (ECHO_LEN - 1)]); c += unchecked(g[ECHO_N + q]) * <f64>unchecked(b[(p - tr[q]) & (ECHO_LEN - 1)]); }
      unchecked(l[i] += all * a); unchecked(r[i] += all * c);
    }
  }
}

// All strings of one player for n frames. With uBond they stand on one bridge: what each does to it, the others feel at the very next step.
// (Not in a section: nobody hears it there, and it kept every player's left strings swinging, half as much work again.)
function runStrings(ss: Str[], out: StaticArray<f64>, n: i32): void {
  let on = 0, bowed = 0; for (let i = 0; i < 4; i++) if (ss[i].active) { on++; if (ss[i].held && !ss[i].two) bowed++; }
  const share = 1.0 - Math.exp(-<f64>n / (0.06 * sr)), duo = bowed > 1 && crowd <= 0.0 && !labRecorded ? 1.0 : 0.0;
  for (let i = 0; i < 4; i++) { const st = ss[i]; if (!st.active) st.both = duo; else if (st.held || duo > 0.0) st.both += (duo - st.both) * share; }
  if (uBond <= 0.0 || uAnswer <= 0.0 || on < 2 || crowd > 0.0 || labRecorded) { for (let i = 0; i < 4; i++) if (ss[i].active) { ss[i].other = 0.0; runString(ss[i], out, n, 0, n * over); } return; }
  const total = n * over, s0 = ss[0], s1 = ss[1], s2 = ss[2], s3 = ss[3], a0 = s0.active, a1 = s1.active, a2 = s2.active, a3 = s3.active;
  if (!a0) s0.vR = 0; if (!a1) s1.vR = 0; if (!a2) s2.vR = 0; if (!a3) s3.vR = 0;
  for (let i = 0; i < total; i++) {
    if (a0) { s0.other = uBond * (s1.vR + s2.vR + s3.vR); runString(s0, out, n, i, i + 1); }
    if (a1) { s1.other = uBond * (s0.vR + s2.vR + s3.vR); runString(s1, out, n, i, i + 1); }
    if (a2) { s2.other = uBond * (s0.vR + s1.vR + s3.vR); runString(s2, out, n, i, i + 1); }
    if (a3) { s3.other = uBond * (s0.vR + s1.vR + s2.vR); runString(s3, out, n, i, i + 1); }
  }
}

function setBow(st: Str): void {
  const s = st.style, d = st.dynNow;
  const v = Math.exp(lerp(Math.log(G(s, G_V0)), Math.log(G(s, G_V1)), d)) * uSpeed * st.push * arm.speed;
  const beta = clamp(Math.exp(lerp(Math.log(G(s, G_B0)), Math.log(G(s, G_B1)), d)) * uPos * st.lean * arm.speed, 0.02, 0.3);
  const p = lerp(G(s, G_P0), G(s, G_P1), d);
  st.beta = beta;
  const dmu = G(s, G_MU);
  st.muD = 0.35;
  st.muS = 0.35 + dmu;
  // Schelleng: the largest force that still gives one slip per period is 2 Z v / (beta dmu)
  const open = unchecked(OPEN_HZ[st.idx]);
  const kh = <f64>st.harmonic;
  const b = kh > 1.0 ? clamp(beta * midiHz(st.midi) / open * kh, 0.03, 0.2) : clamp(beta * midiHz(st.midi) / open, 0.02, 0.45);
  const z = Math.sqrt(unchecked(TENSION[st.idx]) * unchecked(RHO[st.idx]));
  const fmax = 2.0 * z * v / (b * dmu);
  st.vbT = v;
  const soft = !labRecorded && s != S_PONT && s != S_STAC && s != S_MART && s != S_SPIC && s != S_TRATTO;
  st.force = soft ? uPress * (evenOwn ? 0.65 : LIGHT[0]) * (1.0 - (evenOwn ? 0.35 : LIGHT[1]) * (1.0 - st.pace)) : uPress;
  if (ruled(st)) st.light = lerp(LAW[9], lawLight, smooth((d - LAW[10]) / LAW[11]));
  st.fnT = fmax * clamp(p * st.force * arm.weight, 0.02, 2.5);
  st.noiseAmp = lerp(G(s, G_N0), G(s, G_N1), d) * uNoise * (labRecorded || s == S_PONT ? 1.0 : TAME[player]);
  // The bow is heard inside the tone, never on top of it: no noise is added (unless Scratch is turned up), but the hair's grip on the string is a little
  // uneven, so the string itself moves unevenly and the overtones have a grain. More of it high up, where the string is short and light
  // (fit/weave.py). Close to the bridge, or with a finger only resting on the string, an even grip would not set the string going at all.
  const grip = s == S_PONT || s == S_NHARM || s == S_AHARM ? ROUGH * lerp(G(s, G_N0), G(s, G_N1), d) : labRecorded ? 0.0 : weaveAll * lerp(WEAVE[0], WEAVE[1], smooth((st.midi - lowest - 7.0) / 24.0));
  st.rough = Math.max(st.noiseAmp, grip);
}

// The momentum of a stroke. A violinist leans into a note, lets it swell and gives way before the next: 5 to 6 dB up and down again in notes
// of an eighth to half a second, more in long ones, where a level held by a machine moves by 1 or 2 (fit/swing.py). Colour does not follow it.
// How long the note will be nobody has told us: like the one before. If it goes on longer the tone recovers.
let uSwing: f64 = 1.0;
// How much of a player goes into the hall. In a trill or a run each note would drown in the tail of those before it (a low trill stood out from
// its own echo by 6 dB with the hall and by 10 without, a violin's lowest notes most of all), so quick notes send less; the hall opens again as they slow.
const CLEAR: StaticArray<f64> = [0.25, 0.06, 0.15]; // what is left at the quickest; seconds a note where it begins, and how far it reaches
function intoHall(gap: f64, since: f64): f64 { return lerp(CLEAR[0], 1.0, smooth((Math.max(gap, since) - CLEAR[1]) / CLEAR[2])); }
let lastGap: f64 = 0.3, lastMidi: f64 = 69.0;
// Quick strokes. The arc below leaves notes of a tenth of a second alone, so each was as flat and as like the last as a piano's; a soloist's differ by
// 6 dB in shape, crest early or late, and give way before the next one grows in. All of it is the bow's: how it is drawn, and how near the bridge.
let uStroke: f64 = 0.0;
const STROKE: StaticArray<f64> = [9.0, 7.0, 0.42, 0.22, 2.5, 2.0, -45.0, 1.0]; // dB below the crest at the start and at the end; where the crest is and how far that strays; made up for (dB); tone (dB an octave); how the old note dies (1/s); up-bow against down-bow
export function labStroke(i: i32, v: f64): void { STROKE[i] = v; }
// Only where the bow turns: in a trill or a slur one stroke goes on under the moving fingers, and at the very quickest the arm has no room for it either.
let turned: bool = true;
const TURN: StaticArray<f64> = [0.055, 0.035, 0.0]; // seconds a note where it begins, over how much it grows; share left under a slur
export function labTurn(i: i32, v: f64): void { TURN[i] = v; }
function strokes(gap: f64): f64 { return uStroke * (1.0 - lastRest) * (1.0 - smooth((gap - 0.14) / 0.16)) * smooth((gap - TURN[0]) / TURN[1]) * (turned ? 1.0 : TURN[2]); }
function newStroke(st: Str): void {
  st.qk = labRecorded || st.two ? 0.0 : strokes(st.swL);
  if (st.qk <= 0.0) { st.qk = 0.0; return; } // (nothing drawn by lot: without the knob every note is as it was)
  const up = st.dir > 0.0 ? STROKE[7] : -STROKE[7]; // an up-bow swells, a down-bow begins with the weight of the arm
  st.qkOn = STROKE[0] * clamp(1.0 + 0.9 * chance() + 0.2 * up, 0.15, 2.0);
  st.qkOff = STROKE[1] * clamp(1.0 + 0.9 * chance() - 0.25 * up, 0.1, 2.2);
  st.qkC = clamp(STROKE[2] + STROKE[3] * 1.67 * chance() + 0.06 * up, 0.2, 0.85);
  st.qkTilt = STROKE[5] * clamp(1.67 * chance() - 0.15 * up, -1.8, 1.5);
}
const ARC_ON: f64 = 0.15;
const ARC: StaticArray<f64> = [2.6, 0.44]; // depth in dB, place of the crest
export function labArc(a: f64, c: f64): void { ARC[0] = a; ARC[1] = c; }
function newArc(st: Str): void {
  st.swL = clamp(lastGap, 0.08, 0.9); st.swT = 0;
  st.swA = labRecorded || st.two ? 0.0 : uSwing * ARC[0] * clamp(1.0 + 0.5 * chance(), 0.4, 1.4) * smooth((st.swL - 0.08) / 0.2) * (1.0 + 0.35 * smooth((st.swL - 0.3) / 0.4));
  st.swC = clamp(ARC[1] + 0.2 * chance(), 0.25, 0.75);
  newStroke(st);
  if (st.qk > 0.0) for (let m = 1; m < MAXM; m++) { const t = Math.exp(0.1151 * st.qk * clamp(st.qkTilt * Math.log2(<f64>(m + 1)), -6.0, 5.0)); st.hue[m] *= t; st.hue0[m] *= t; st.hueT[m] *= t; }
}
function swing(st: Str, h: f64): void {
  st.swT += h;
  let g = 0.0;
  if (st.swA > 0.0) {
    const u = st.swT / st.swL; // it starts firmly (the bow getting up to speed is soft enough), crests and gives way
    g = u < st.swC ? lerp(-ARC_ON * st.swA, st.swA, smooth(u / st.swC)) : lerp(st.swA, -st.swA, smooth((u - st.swC) / (1.0 - st.swC)));
    if (u > 1.0) g += st.swA * smooth((u - 1.0) / 1.2);
  }
  if (st.qk > 0.0) {
    const u = st.swT / st.swL, on = smooth(u / st.qkC), off = smooth((u - st.qkC) / (1.05 - st.qkC));
    // held longer than the last one was: it was no quick note after all, the bow goes on
    g += st.qk * (STROKE[4] - st.qkOn * (1.0 - on) - st.qkOff * off * (1.0 - smooth((u - 1.3) / 1.0)) - STROKE[4] * smooth((u - 1.3) / 1.0));
  }
  st.sw += (Math.pow(10.0, g / 20.0) - st.sw) * clamp(h / 0.012, 0.0, 1.0);
}

// a number around 0, seldom beyond +-1
function chance(): f64 { return (rnd() + rnd() + rnd()) * 0.6; }

@inline function smooth(x: f64): f64 { const u = clamp(x, 0.0, 1.0); return u * u * (3.0 - 2.0 * u); }

// the lowest note can only be the open G string: no finger on it, so no vibrato, and it rings on when the bow leaves
function isOpen(st: Str, midi: f64): bool { return st.idx == 0 && st.harmonic == 1 && midi < lowest + 0.4; }

// loss of a string the bow has left, per second: open, stopped; when the bow plays on elsewhere, and when nothing follows
const CROSS: StaticArray<f64> = [5.0, 17.0];
const FREE: StaticArray<f64> = [0.5, 3.0];
export function labFree(a: f64, b: f64, c: f64, d: f64): void { CROSS[0] = a; CROSS[1] = b; FREE[0] = c; FREE[1] = d; }

// played without a finger: hand() decides whether a note at the pitch of the D, A or E string is
function rings(st: Str): bool {
  if (st.harmonic != 1 || Math.abs(st.midi - 12.0 * Math.log2(unchecked(OPEN_HZ[st.idx]) / 440.0) - 69.0) > 0.4) return false;
  return st.idx == 0 || st.bare || labRecorded || G(st.style, G_VDEPTH) * uVibDepth < 1.0;
}

// When a violinist vibrates (fit/vibrato.py: ten soloists playing alone, some 3000 notes). On nearly every stopped note longer than 0.3 s, with
// the full swing from its first moment, cresting before the middle; here it starts at half and opens within a third of a second, which sounds calmer. Notes shorter than 0.2 s go by without. Between the two
// it is there more often than not, and narrower. An open string has none, and notes that can be played on one often are. The swing is wider high up,
// in loud notes and at the top of a line, and never twice the same.
// notes of a chord: what is left of each finger's own error; on a long note the player hears where it lies and corrects it: what is left then, from when, within (s)
const TOGETHER: StaticArray<f64> = [0.3, 0.05, 0.05, 0.3, 0.45]; // last: how uneven the arm still is on a long note (soloists: human/steady_check.py)
export function labTogether(i: i32, v: f64): void { TOGETHER[i] = v; }
const HAND: StaticArray<f64> = [11.5, 5.2, 0.24, 0.4]; // cents to either side (the string follows about two thirds of it). The soloists have 15 and 6.6 a second: too much to the user's ear, per second, spread from note to note, how often a long note at an open string's pitch is played open
export function labHand(a: f64, r: f64, s: f64, o: f64): void { HAND[0] = a; HAND[1] = r; HAND[2] = s; HAND[3] = o; }
let handDepth: f64 = 1.0, handRate: f64 = 1.0; // of the family: a cellist's is narrower and slower
let uOften: f64 = 0.5; // the knob: 0 never, 0.5 as above, 1 on every note
function hand(st: Str, midi: f64, dyn: f64, up: f64, long: f64, first: bool): void {
  st.vibT = 0; st.bare = false; st.vibA = 0; st.vibOn = 0; st.vibR = 1;
  if (labRecorded) return;
  const style = st.style, s0 = Math.max(0.1, G(S_SUS, G_VDEPTH));
  const settled = smooth((long - 0.15) / 0.17); // how long the notes are just now: nobody knows yet how long this one will be
  let open = false;
  for (let i = 0; i < 4; i++) if (Math.abs(12.0 * Math.log2(unchecked(OPEN_HZ[i]) / 440.0) + 69.0 - midi) < 0.3) open = true;
  if (open && st.harmonic == 1 && (midi < lowest + 0.4 || 0.5 + 0.5 * rnd() < lerp(0.85, HAND[3], settled))) { st.bare = true; return; }
  let a = HAND[0] * handDepth * clamp(G(style, G_VDEPTH) / s0, 0.0, style == S_MOLTO ? 1.5 : 1.0) * Math.exp(HAND[2] * uVary * chance());
  a *= clamp(1.0 + 0.013 * (midi - lowest - 14.0), 0.8, 1.25) * lerp(0.9, 1.1, dyn) * (up > 0.5 ? 1.05 : up < -0.5 ? 0.97 : 1.0);
  const some = uVary * lerp(0.24, 0.05, settled), plain = uOften > 0.5 ? some * 2.0 * (1.0 - uOften) : 1.0 - (1.0 - some) * 2.0 * uOften;
  if (0.5 + 0.5 * rnd() < plain) a *= 0.2 * Math.min(1.0, 2.0 * uOften); // left plain
  st.vibA = a; st.vibOn = settled * (first ? 0.3 : 0.5);
  st.vibR = Math.exp(0.09 * uVary * chance()) * clamp(G(style, G_VRATE) / Math.max(0.1, G(S_SUS, G_VRATE)), 0.9, 1.1);
}

const STAY: f64 = 0.024;
let slideTime: f64 = 0.035; // the finger's way to the next note under one bow, seconds
function isPlucked(s: i32): bool { return s == S_PIZZ || s == S_SNAP; }

// Start (or slur into) a note on a string.
// Seconds the bow takes to leave the string. The last note of a phrase may take its time (0.29 s in the recordings
// of violin A), but when the bow goes on to another note it cannot stay on the old string (fit/clear.py).
const HURRY: f64 = 0.03;
function leaving(st: Str): f64 {
  let r = G(st.style, G_REL);
  // the bow is lifted off the moving string, at once after a short note, more slowly at the end of a long one
  if (!labRecorded) r = lerp(0.045, 0.2, smooth((st.lasted - 0.35) / 0.8));
  return (st.hurry && !labRecorded ? Math.min(r, HURRY) : r) * uRelease;
}
function moveOn(st: Str, next: Str): void {
  if (next.wish == st.idx && !st.damp) { st.damp = true; st.tunedHz = 0.0; }
  if (st.hurry || isPlucked(st.style) || st.style == S_BATT) return;
  st.hurry = true; st.tunedHz = 0.0; // its damping is set again at the next control step
}

// A slide of the finger that can be heard: into a note a third or more away, when there is time for it, and not every time. Under one bow it may go
// the whole way from the note before; else only the last bit of it, from the side the hand comes from.
let slid = 0; export function labSlid(): i32 { return slid; }
function slideIn(st: Str, dist: f64, whole: f64, gap: f64, often: f64): void {
  const far = Math.abs(dist), u = 0.5 + 0.5 * fate(), v = 0.5 + 0.5 * fate(), x = 0.5 + 0.5 * fate();
  if (far > 14.0 || u > often * uSlide * (crowd > 0.0 ? 0.6 : 1.0) * (lowest < 40.0 ? 0.6 : 1.0) * smooth((far - 1.5) / 2.0) * smooth((gap - 0.16) / 0.25)) return;
  st.sOff = whole != 0.0 && far < 8.0 && v < 0.5 ? whole : (dist > 0.0 ? -1.0 : 1.0) * Math.min(far, 1.2 + 1.8 * v);
  slid++; st.sT = 0; st.sLen = Math.min(0.4 * gap, 0.05 + 0.07 * x + 0.008 * Math.abs(st.sOff)); st.cur = st.midi + st.sOff; st.glide = 0;
}

// A quick note that comes while the one before is still down, or just as it goes up, is the next one under the same bow, not a second tone of a chord: the
// files of trills and runs let their notes overlap by some hundredths of a second, and each trill sounded as two strings at once (or as a stroke for every note).
const UNDER: StaticArray<f64> = [0.025, 0.16, 2.6, 0.03, 1.0]; // seconds between two notes: less is a chord, more may be one; furthest step of a finger; how long after the key went up; on
export function labUnder(i: i32, v: f64): void { UNDER[i] = v; }
// the string whose finger moves (near), or the one the bow leaves for another (not near)
function under(midi: f64, near: bool): Str | null {
  const gap = now - lastOn; if (UNDER[4] < 0.5 || gap <= UNDER[0] || gap >= UNDER[1]) return null;
  let f: Str | null = null, down = 0;
  for (let i = 0; i < 4; i++) { const o = strings[i]; if (!o.active || isPlucked(o.style) || o.style == S_BATT || o.style == S_TREM || o.style == S_SPIC || o.harmonic != 1) continue;
    if (o.held) down++;
    if (o.began == lastOn && (o.held || (o.tRel >= 0.0 && o.tRel < UNDER[3] && near && Math.abs(midi - arm.m2) < 0.5))) f = o; }
  if (!f) return null;
  const o = f!, step = Math.abs(midi - o.midi);
  if (near) return step > 0.5 && step < UNDER[2] && midi > 12.0 * Math.log2(unchecked(OPEN_HZ[o.idx]) / 440.0) + 68.6 ? f : null;
  return down == 1 && o.held && step > 0.5 && lastGap > UNDER[0] && lastGap < UNDER[1] ? f : null; // (the second note of a broken chord comes after a rest or a long note)
}
function startNote(st: Str, id: i32, midi: f64, dyn: f64, style: i32, harmonic: i32, slur: bool): void {
  const wasStyle = st.style;
  // the key before is still down on this string and the finger moves: the same bow stroke goes on. If it was let go,
  // or the same note comes again, that is a new stroke: the bow turns round and the tone dips between the two.
  const ringing = st.active && st.held && !isPlucked(wasStyle) && wasStyle != S_BATT && Math.abs(midi - st.midi) > 0.5;
  // two neighbours in turn, quicker than a bow could: a trill, on one bow, even where the file has a gap between its notes
  const step = Math.abs(midi - arm.m1), trilling = Math.abs(midi - arm.m2) < 0.5 && step > 0.5 && step < 2.5 && now - lastOn < 0.095;
  let slurred = ringing || trilling; // or the note just before is still held on the next string: a run under one bow
  if (!slurred && now - lastOn > 0.03) for (let i = 0; i < 4; i++) { const o = strings[i]; if (o != st && o.held && o.active && Math.abs(o.t - (now - lastOn)) < 0.006) slurred = true; }
  turned = !slurred; arm.m2 = arm.m1; arm.m1 = midi;
  st.id = id; st.held = true; st.style = style; st.dyn = dyn; st.harmonic = harmonic;
  st.fray = slur || st.tRel < 0.0 || st.tRel > 0.06 ? 0.0 : 0.5 * st.fray; // the same string goes on with the bow turned: what is left of the scratch falls into the turn
  st.tip = Math.abs(luck()); st.began = now - lastOn > 0.03 || slur ? now : lastOn;
  st.quiet = 0; st.tRel = -1.0; st.lasted = 0; st.hurry = false; st.damp = false; st.wish = natural(midi);
  for (let i = 0; i < 4; i++) { const o = strings[i]; if (o != st && o.active && o.tRel >= 0.0 && o.tRel < 0.15) moveOn(o, st); }
  if (slur && st.active && wasStyle == style && !isPlucked(style)) {
    if (now - lastOn > 0.03 && now - lastOn < 1.2) lastGap = now - lastOn;
    hand(st, midi, dyn, midi - st.midi, lastGap, false);
    st.midi = midi;
    const dist = midi - st.cur;
    st.passing = 0.04;
    st.env = Math.min(st.env, 0.62); // the finger comes down: the tone gives way for a moment
    st.tauB = 0.025;
    if (now - lastOn > 0.03) arm.stroke(false); arm.midi = midi; st.sLen = 0;
    lastPace = clamp((now - lastOn) / 0.3, 0.2, 1.0); lastOn = now; lastRest = 0.0;
    st.glide = Math.abs(dist) / Math.max(1.0, slideTime * sr * <f64>over / <f64>CTRL);
    if (uSlide > 0.0) {
      st.env = Math.min(st.env, 0.62 + uSlide * 0.32 * fate()); st.tauB *= Math.exp(0.8 * uSlide * fate()); st.glide *= Math.exp(-0.7 * uSlide * Math.abs(fate())); // the finger falls hard or soft
      slideIn(st, dist, st.cur - midi, lastGap, 1.6);
    }
    setBow(st);
    return;
  }
  // the first note after a rest starts from a bow at rest; one that follows on, from a bow already moving
  let others = lastOthers;
  if (now - lastOn > 0.03) { // the notes of a chord are one stroke
    others = false;
    for (let i = 0; i < 4; i++) if (strings[i] != st && strings[i].held) others = true;
    lastOthers = others;
    lastRest = others || ringing ? 0.0 : clamp((now - lastOff - 0.1) / 0.4, 0.0, 1.0);
    if (now - lastOn < 1.2) lastGap = now - lastOn;
    lastPace = clamp((now - lastOn) / 0.3, 0.2, 1.0); // quick notes are played with quick strokes
    lastOn = now; arm.stroke(!ringing);
  }
  const human = labRecorded ? 0.0 : uVary, calm = Math.min(1.0, human); // more variety is more variety of pitch and tone, never a rougher bow
  st.pace = clamp((lastPace - 0.2) / 0.6, 0.0, 1.0);
  st.push = Math.exp(0.07 * human * chance());
  st.lean = Math.exp(0.12 * human * chance());
  const bare = isOpen(st, midi) ? uStray - 1.0 > 0.0 ? 0.5 : 0.0 : 1.0; // an open string is where it was tuned, but for the weight of a section's quick strokes
  st.offset = 1.67 * LIFE[2] * human * uStray * chance() * bare;
  st.slide = 1.67 * LIFE[4] * human * uStray * chance() * bare;
  st.slide = clamp(st.offset + st.slide, -0.08 * uStray, 0.08 * uStray) - st.offset;
  // (what comes and goes is on average quieter: the first factor makes up for it)
  st.scoop = 0.2 * human * Math.abs(chance()) * lerp(0.4, 1.0, lastRest) * lastPace;
  // recorded short strokes begin 14 cents low, 22 cents this way or that, and are on the note after 50 ms; long ones half as far
  st.bitten = labRecorded ? 0.0 : style == S_PONT ? 0.0 : uBitten * human * (2.0 * chance() - 0.6) * (1.0 - 0.6 * st.pace);
  st.scr = (1.0 + 0.2 * calm) * Math.exp(0.6 * calm * chance());
  st.colour = Math.exp(0.6 * human * chance());
  // a quick stroke crests and gives way before the next; a long one is carried on
  st.ease = human * LIFE[3] * clamp(1.0 + chance(), 0.2, 2.0) * clamp(1.6 - lastPace, 0.6, 1.0);
  st.easeT = 0.3 * lastPace;
  st.arc = human * LIFE[5] * clamp(1.67 * chance() - 0.25, -1.7, 0.7) * lerp(0.4, 1.0, st.pace); // quick notes have no time for it
  st.heavy = labRecorded ? 0.0 : lerp(uLater, 1.0, lastRest) * Math.exp(1.0 * calm * chance());
  st.bite = uBite * st.heavy;
  st.biteLp = 0.022 * Math.exp(0.4 * human * chance()) * (0.5 + 0.5 * lastPace);
  st.tail = 0;
  if (st.active && !isPlucked(style) && style != S_BATT && !labRecorded) {
    carry(st, ringing ? -40.0 : lerp(lerp(FLOW[0], FLOW[1], (1.0 - lastRest) * smooth((lastPace - 0.3) / 0.25)), STROKE[6], strokes(lastGap)));
  }
  st.active = true; st.toTurn = 0.0; st.come = 1.0;
  st.dynNow = leaned(st);
  const fresh = st.tail == 0;
  st.midi = midi; st.cur = midi; st.glide = 0; st.bent = 0; st.sLen = 0;
  sway(st, true);
  st.soft = labRecorded ? 0.0 : (1.0 - lastRest) * smooth((lastPace - 0.3) / 0.25);
  hand(st, midi, dyn, midi - lastMidi, lastRest > 0.5 ? Math.max(0.4, lastGap) : lastGap, lastRest > 0.5); lastMidi = midi;
  if (uSlide > 0.0 && !st.bare && (!others || crowd > 0.0) && lastRest < 0.4 && !isPlucked(style) && style != S_BATT) slideIn(st, midi - arm.midi, 0.0, lastGap, 1.1);
  arm.midi = midi;
  // the notes of a chord are played with one hand and one bow: they swing, swell and stray together (each by itself, they beat against one another)
  st.chord = null;
  if (!labRecorded && !isPlucked(style)) for (let i = 0; i < 4; i++) { const o = strings[i]; if (o != st && o.held && o.chord == null && o.t < 0.05 && o.style == style && o.active) { st.chord = o; st.offset = o.offset + TOGETHER[0] * st.offset; st.slide = o.slide + TOGETHER[0] * st.slide; break; } }
  st.t = 0; st.vibPhase = labRecorded ? 0.0 : 2.0 * Math.PI * rnd(); st.trillPhase = 0; st.vibDrift = 0; st.temp = 0; st.bent_ = 0; st.slid = false;
  st.pLeft = 0; st.bounce = 0; st.bounceAt = -1.0; st.click = 0;
  // the knock that goes into the wood itself when a string is plucked, struck or bitten by the bow
  st.thLen = <i32>(0.005 * sr) + 1; st.thLeft = st.thLen;
  st.thAmp = G(style, G_THUMP) * (0.15 + 1.6 * dyn * dyn);
  st.two = isPlucked(style) || style == S_BATT;
  if (!st.two && !labRecorded) st.thAmp *= 0.12 * st.bite; // a bow laid on softly hardly knocks
  newArc(st); if (fresh) st.sw = Math.pow(10.0, -ARC_ON * st.swA / 20.0);
  if (st.tail == 0) { st.a2.fill(0); st.v2.fill(0); }
  st.rise = 1.0;
  if (st.two) { st.rise = 0.0; st.riseK = 1.0 - Math.exp(-1.0 / (Math.max(0.0003, G(style, G_A0) * 0.1) * sr)); }
  setBow(st);
  // a player leans slightly sharp into the bow, knowing the string will sag
  const sag = 28.0 * clamp(lerp(G(style, G_P0), G(style, G_P1), dyn) * st.force / 0.5, 0.0, 1.5) * Math.pow(G(style, G_TAU) / 0.2, 0.3);
  st.fix = isPlucked(style) || style == S_BATT ? 1.0 : Math.pow(2.0, sag / 1200.0);
  st.lastSlip = -1.0; st.clock = 0; st.slipping = false; st.stuck = 0;
  st.target = midiHz(midi);
  tune(st, st.target * st.fix);
  if (isPlucked(style)) {
    st.fn_ = 0; st.vb = 0; st.fnT = 0; st.vbT = 0;
    // a finger pulls the string aside and lets go: a short force pulse at the plucking point
    st.beta = G(style, G_PPOS);
    tune(st, midiHz(midi));
    st.v.fill(0);
    const amp = 0.15 + 1.6 * dyn * dyn;
    // a soft fingertip rounds the corner of the triangle: fewer high modes
    const soft = G(style, G_PDUR) * (1.3 - 0.6 * dyn) * 0.02;
    const ws = G(style, G_SLOWW);
    for (let m = 0; m < MAXM; m++) {
      const x = <f64>(m + 1) * soft;
      const q = m < st.n ? -amp * st.ph[m] / (<f64>(m + 1) * (1.0 + x * x)) : 0.0;
      st.a[m] = q * ws;
      st.a2[m] = q * (1.0 - ws);
    }
    // the click of the finger leaving the string
    st.pLen = <i32>(0.004 * sr * <f64>over);
    st.pLeft = st.pLen;
    st.pAmp = 0;
    st.click = amp;
  } else if (style == S_BATT) {
    st.fnT = 0; st.vbT = 0; st.fn_ = 0; st.vb = 0;
    st.beta = G(style, G_PPOS);
    tune(st, midiHz(midi));
    st.pLen = <i32>(Math.max(0.15, G(style, G_PDUR)) * 0.001 * sr * <f64>over) + 2;
    st.pLeft = st.pLen;
    st.pAmp = (0.3 + 1.2 * dyn);
    st.bounce = max(0, <i32>((G(style, G_RATE) - 3.0) / 2.6));
  } else if (labRecorded) {
    // bow lands: speed starts from nothing, force from the accent
    st.vb = 0;
    st.fn_ = st.fnT * G(style, G_ACC) * 0.5;
    st.dir = -st.dir;
  } else {
    if (!ringing) st.dir = -st.dir;
    if (style == S_TREM) st.trillPhase = 0.5; // begin in the middle of a to-and-fro
    const arm = player == 0 ? 1.25 : 0.65; // the two recorded players
    const quick = style == S_SPIC ? 0.35 : style == S_MART ? 0.7 : style == S_TREM ? 0.5 : 1.0;
    // turning the bow round takes longer than setting it down moving, unless the notes are quick
    const turn = ringing || others ? 1.0 : lerp(1.0, 1.7, (1.0 - lastRest) * (lastPace - 0.2) / 0.8);
    st.tauB = uStart * arm * turn * quick * lastPace * Math.exp(0.4 * human * chance());
    // the string turns in its bowed motion from the first cycle, but only as far as the slow bow carries it
    st.env = ringing || others ? 0.6 : lerp(lerp(0.2, 0.08, lastPace), 0.12, lastRest);
    if (!labRecorded && !others && lastRest < 1.0 && style != S_SPIC && style != S_TREM) {
      // A note that follows straight on does not fade in: the tone gives way at the change itself and is back within hundredths of a second
      // (fit/changes.py: two violinists, 645 changes). Quick notes at once, slower ones over a tenth of a second.
      const near = 1.0 - lastRest;
      st.env = lerp(st.env, Math.min(1.0, lerp(JOIN[0] * (1.0 - 0.6 * uCatch), JOIN[1], st.pace) * Math.exp(0.3 * human * chance() - 0.05)), near); st.tauB *= lerp(1.0, lerp(JOIN[2], JOIN[3], st.pace), near);
      if (uSlide > 0.0) { st.env = Math.min(1.0, st.env * Math.exp(0.7 * uSlide * fate())); st.tauB *= Math.exp(0.6 * uSlide * fate()); } // some bows are turned unheard, others set anew
    }
    st.own = style == S_PONT || style == S_NHARM || style == S_AHARM || style == S_TREM || ringing || others ? 0.0 : lerp(labOwn >= 0.0 ? labOwn : uOwn * (1.0 - 0.7 * smooth((midi - lowest - 14.0) / 8.0)), CATCH[0], lastRest); // a high note that follows straight on starts nearly clean: there the catch is a scratch (fit/highscratch.py)
    st.catchUp = lerp(crowd > 0.0 ? 0.009 : CATCH[6], CATCH[7], lastRest);
    st.land = CATCH[1] * (1.0 + 0.33 * crowd) * Math.pow(2.0, clamp((midi - lowest) / 24.0, 0.0, 1.5) * CATCH[3]) * Math.max(0.65, Math.exp(CATCH[2] * (1.0 + uCatch * (1.0 + lastRest)) * Math.min(1.0, uVary) * chance())) * (1.0 + uCatch * lerp(1.2, 1.8, lastRest)); // no two strokes land with the same weight
    st.vb = st.vbT * st.env * st.dir;
    st.fn_ = st.fnT * st.env;
    // these two settle below the ideal motion (measured, alike at every pitch): start them where they will be
    const settled = style == S_PONT ? 0.1 : style == S_TREM ? 0.65 : 1.0;
    const given = settled * (1.0 - st.own);
    helmholtz(st, st.vb * given);
    const soft = lerp(ONSET[0], ONSET[1], lastRest); if (soft > 0.0) { st.come = 0.0; st.comes = soft; }
  }
}
// A stroke must not begin from one sample to the next, or it clicks, most on high notes: it fades in over this time (s) while the one before dies; following on, after a rest
const ONSET: StaticArray<f64> = [0.008, 0.012];
export function labOnset(a: f64, b: f64): void { ONSET[0] = a; ONSET[1] = b; }

// hand the old vibration over to the second plane, where it dies in some 25 ms
function carry(st: Str, rate: f64): void {
  const r = Math.exp(rate * dt);
  for (let m = 0; m < st.n; m++) {
    const g = st.w[m]; // as loud as it was sounding
    st.a2[m] = g * st.a[m] + (st.two ? st.a2[m] : 0.0); st.v2[m] = g * st.v[m] + (st.two ? st.v2[m] : 0.0);
    st.c2[m] = st.c[m] * r; st.s2[m] = st.s[m] * r;
    if (st.plane) { st.a2[m] += TWIST[0] * uPlane * g * st.a3[m]; st.v2[m] += TWIST[0] * uPlane * g * st.v3[m]; st.a3[m] = 0; st.v3[m] = 0; }
    st.a[m] = 0; st.v[m] = 0;
  }
  st.tn = st.n;
  st.tail = <i32>(0.2 / dt);
}

// ---- the bow runs out -----------------------------------------------------------
// No bow is endless: on a held note it has to turn, the louder the sooner. Violinists playing alone (fit/bowturn.py, the same key twice without a rest): the tone
// gives way by some 5 dB for 65 ms, a quarter of the changes by less than 2.5 dB, the high overtones a little more, and hardly any scratch. The bow slows down,
// turns, and the string takes up the motion the other way round while the old one dies. In a section everybody turns when their own bow is out.
let uTurn: f64 = 0.0; // 0: a bow without end; 1: as measured
const BOWS: StaticArray<f64> = [6.0, 2.6, 0.2, 6.5, 0.5, 0.05, 0.06, 0.025, 0.018]; // seconds a bow lasts, very soft and very loud, how much that differs; how far the tone gives way (dB) and how much that differs; how long before and after the turn (s); how fast the old motion dies and the new one comes (s)
export function labBows(i: i32, v: f64): void { BOWS[i] = v; }
let bowSeed: u32 = 0x51ed270b; // its own luck, so that nothing else in the playing changes
function bowLuck(): f64 { let q: f64 = 0; for (let i = 0; i < 3; i++) { bowSeed ^= bowSeed << 13; bowSeed ^= bowSeed >>> 17; bowSeed ^= bowSeed << 5; q += <f64><i32>bowSeed * 4.656612873077393e-10; } return q; } // about -2..2, mostly within 1
function endless(s: i32): bool { return s == S_TREM || s == S_SPIC || s == S_STAC || s == S_MART || s == S_BATT || isPlucked(s); }
function runOut(st: Str, h: f64): void { // the string that leads: is the bow at its end?
  arm.drawn += h;
  if (arm.due <= 0.0) arm.due = lerp(BOWS[0], BOWS[1], st.dynNow) * (lowest < 40.0 ? 0.75 : 1.0) * Math.exp(BOWS[2] * (1.0 + crowd) * bowLuck());
  if (arm.drawn < arm.due || st.t < 0.5 || st.sLen > 0.0 || st.glide > 0.0) return;
  arm.drawn = 0.0; arm.due = 0.0;
  const give = Math.pow(10.0, -Math.min(12.0, uTurn * BOWS[3] * Math.exp(BOWS[4] * bowLuck())) / 20.0);
  for (let i = 0; i < 4; i++) { const o = strings[i]; if (o.active && o.held && !endless(o.style)) { o.give = give; o.toTurn = BOWS[5]; } } // both notes of a chord hang on one bow
}
function turnRound(st: Str): void {
  carry(st, -1.0 / BOWS[7]); st.come = 0.0; st.comes = 2.5 * BOWS[8]; // one motion fades into the other; both at full level or a cut would click
  st.dir = -st.dir; st.vb = -st.vb; st.tauB = BOWS[6];
  st.lastSlip = -1.0; st.clock = 0; st.slipping = false; st.stuck = 0;
  if (st.chord == null) arm.turnBow(); // (once for both notes of a chord; not before, or speed and weight would jump while the old stroke still sounds)
  st.bent_ = -st.bent_; st.fA = 0.0; st.fB = 0.0; st.fM = 0.0; st.pull = 0.0; // the hair leans the other way
  helmholtz(st, st.vb);
}

// Put the string into the motion it settles to under the bow (Helmholtz: one corner running round it,
// the bow holding it for most of each period), so that the tone is there at once, without the run-up.
// Taken at the middle of the sticking phase, where displacement is zero and nothing jumps.
// How a stroke catches the string (fit/birth.py, 1059 recorded notes). The bow lands on a string that is still and has to win it by friction
// alone: for some 50 ms it slips at the wrong moments, the high overtones come first, and no two starts are alike. (Before, the string was
// put into its finished motion and turned up like a synthesizer's tone.) Share of a start that is the bow's own work, after a rest; weight
// of the landing, how much it varies, how much more it is on high notes; how bright the start is; how long it takes (s).
const CATCH: StaticArray<f64> = [1.0, 1.05, 0.4, 0.1, 1.0, 0.09, 0.004, 0.015];
export function labCatch(i: i32, v: f64): void { if (i == 9) labOwn = v; else CATCH[i] = v; }
let labOwn: f64 = -1.0;
let crowd: f64 = 0.0; // 1 in a section: the bow lands heavier, and nobody hurries the string along
let uOwn: f64 = 0.9; // the same share when a note follows straight on; less in a section, where the desks carry each other
function helmholtz(st: Str, vb: f64): void {
  const k = -2.0 * vb / (Math.PI * st.be);
  for (let m = 0; m < st.n; m++) {
    st.a[m] = 0.0;
    st.v[m] = k / <f64>(m + 1) * (m & 1 ? 1.0 : -1.0);
  }
}

// ---- the bridge gives way -----------------------------------------------------
// String and wood act on each other: the string's force moves the bridge, the bridge's speed goes back into the string. Both are kicks of the same size, so energy
// only wanders between them and what is lost is lost in the wood. How much the bridge gives way comes from real plucks (fit/admittance.py): 0.03 m/s per N at
// 300 Hz, 0.1 at 1 kHz, 0.15 above 3 kHz. The first four are the known low resonances of a violin, the rest lie at their usual density.
const NBR: i32 = 28;
const NBK: i32 = 5; // violin, viola, cello, bass, cello alone
const BR_C: StaticArray<f64> = new StaticArray<f64>(NBR * NBK), BR_S: StaticArray<f64> = new StaticArray<f64>(NBR * NBK), BR_M: StaticArray<f64> = new StaticArray<f64>(NBR * NBK);
let uAnswer: f64 = 0.0, uWide: f64 = 0.0; // the knobs: 0 off, 1 as measured; width of the ribbon of hair (mm)
const brKey: StaticArray<f64> = new StaticArray<f64>(NBK); let brAt: i32 = 0, brSize: f64 = 1.0, brY: f64 = 1.0; // which body, its size, how much more than a violin's it gives way
let PLUCK: f64 = 1.0; export function labPluck(v: f64): void { PLUCK = v; } // a plucked string under a soft finger loses at least this share by itself
const FIRM: StaticArray<f64> = [0.0, 0.0]; export function labFirm(a: f64, b: f64): void { FIRM[0] = a; FIRM[1] = b; } // a bow that has more to move presses harder
export function labAnswer(k: f64): void { uAnswer = k; }
export function labWide(mm: f64): void { uWide = mm; }
@inline function gives(f: f64): f64 { return 0.15 / (1.0 + Math.pow(1000.0 / f, 1.3) * 0.75); } // m/s per N, the average over the resonances
function bridge(kind: i32, size: f64, tension: f64, len: f64): void {
  brAt = kind * NBR; brSize = size; brY = 168.0 * len / (tension * size); // so that a cello loses as much per cycle as a violin
  const key = uAnswer * 1e6 + dt * 1e9 + 1.0; if (key == brKey[kind]) return; brKey[kind] = key;
  let q: u32 = 0x2c9277b5;
  for (let k = 0; k < NBR; k++) {
    let f: f64, m: f64, Q: f64;
    q ^= q << 13; q ^= q >>> 17; q ^= q << 5; const u = <f64>q * 2.3283064365386963e-10;
    if (k == 0) { f = 278.0; m = 0.45; Q = 14.0; } else if (k == 1) { f = 402.0; m = 0.5; Q = 28.0; } else if (k == 2) { f = 452.0; m = 0.17; Q = 30.0; } else if (k == 3) { f = 538.0; m = 0.14; Q = 30.0; }
    else { const step = Math.pow(8500.0 / 640.0, 1.0 / <f64>(NBR - 4)); f = 640.0 * Math.pow(step, <f64>(k - 4) + 0.15 + 0.7 * u); m = 1.0 / (4.0 * f * (step - 1.0) * gives(f)) * Math.exp(0.9 * (u - 0.5)); Q = 22.0; }
    const w = 2.0 * Math.PI * f / size * dt, r = Math.exp(-0.5 * w / Q), at = brAt + k;
    BR_C[at] = r * Math.cos(w); BR_S[at] = r * Math.sin(w); BR_M[at] = uAnswer * dt * brY / (m * size);
  }
}
// A note that sits right on a strong resonance is swallowed by it (the wolf). Players tame it with a damper on the string and with the bow: here the bridge gives way
// no more than this to such a note (times the string's own resistance), judged by its three lowest overtones.
const WOLF: StaticArray<f64> = [0.008, 0.7, 0.5, 0.35]; export function labWolf(i: i32, v: f64): void { WOLF[i] = v; }
function takes(f: f64): f64 { // the real part of what the bridge gives way with, at this frequency
  let y = 0.0; const w = 2.0 * Math.PI * f * dt;
  for (let k = 0; k < NBR; k++) { const c = unchecked(BR_C[brAt + k]), q = unchecked(BR_S[brAt + k]), r2 = c * c + q * q, w0 = Math.atan2(q, c), g = -Math.log(r2), d = w0 * w0 - w * w, e = w * g; y += unchecked(BR_M[brAt + k]) * w * e / (d * d + e * e); }
  return y;
}
function tame(st: Str, f0: f64): f64 { const worst = st.z * Math.max(takes(f0), Math.max(WOLF[1] * takes(2.0 * f0), WOLF[2] * takes(3.0 * f0))); return worst > WOLF[0] ? Math.sqrt(WOLF[0] / worst) : 1.0; }
let uFrom: f64 = 0.4; // the knob: how long a note must last (s) before its end can scratch; from there it grows to its full strength
let fraySeed: u32 = 0x1b873593; // its own luck, so that nothing else in the playing changes
function luck(): f64 { fraySeed ^= fraySeed << 13; fraySeed ^= fraySeed >>> 17; fraySeed ^= fraySeed << 5; return <f64>fraySeed * 4.656612873077393e-10 - 1.0; }
function fray(st: Str): void {
  const long = labRecorded || isPlucked(st.style) || st.style == S_BATT || st.style == S_TREM ? 0.0 : smooth((st.t - uFrom) / clamp(2.25 * uFrom, 0.2, 0.9)), u = 0.5 + 0.5 * luck();
  st.fray = Math.min(1.0, uVary) * long * 1.7 * u * Math.sqrt(u); st.frayT = 0.0; st.frayAt = 0.35 + 0.3 * luck(); st.frayW = 0.25 + 0.12 * luck();
}
function release(st: Str): void {
  if (!st.held) return;
  st.held = false;
  lastOff = now;
  if (st.tRel < 0.0) {
    st.tRel = 0.0; st.lasted = st.t; fray(st);
    for (let i = 0; i < 4; i++) if (strings[i] != st && strings[i].held && strings[i].t < st.t - 0.04) moveOn(st, strings[i]); // (the other note of a chord is no next note)
  }
}

// One control step: envelopes, vibrato, pitch.
function control(st: Str): void {
  const s = st.style;
  const h = <f64>CTRL * dt;
  st.t += h;
  if (st.chord && (!st.chord!.held || st.chord!.t > st.t + 0.06 || st.chord!.t < st.t - 0.06)) st.chord = null; // the chord is over
  const one = st.chord;
  const releasing = st.tRel >= 0.0;
  if (releasing) st.tRel += h; else swing(st, h);

  // seamless dynamics: the bow moves to a new dynamic in about a twentieth of a second
  if (uArm > 0.0 && st.held && !one) arm.run(h, st.vb);
  if (uTurn > 0.0 && st.held && !one && !labRecorded && !endless(s)) runOut(st, h);
  if (st.toTurn > 0.0) { st.toTurn -= h; if (releasing || st.toTurn <= 0.0) { st.toTurn = 0.0; if (!releasing) turnRound(st); } }
  const wish = leaned(st);
  if (Math.abs(wish - st.dynNow) > 1e-4) {
    st.dynNow += (wish - st.dynNow) * clamp(h / 0.05, 0.0, 1.0);
    if (!isPlucked(s) && s != S_BATT) setBow(st);
  }

  let sliding = 0.0;
  if (st.sLen > 0.0) {
    st.sT += h; const x = st.sT / st.sLen; st.cur = st.midi + st.sOff * (1.0 - smooth(x)); st.glide = 0; sliding = Math.sin(Math.PI * clamp(x, 0.0, 1.0));
    if (x >= 1.0) { st.cur = st.midi; st.sLen = 0; }
  } else if (st.glide > 0.0) {
    const d = st.midi - st.cur;
    if (Math.abs(d) <= st.glide) { st.cur = st.midi; st.glide = 0; }
    else st.cur += d > 0 ? st.glide : -st.glide;
  }

  const contact = s == S_SPIC || s == S_STAC || s == S_MART ? G(s, G_CONTACT) : 0.0;
  const attack = labRecorded ? Math.max(0.002, lerp(G(s, G_A0), G(s, G_A1), st.dynNow)) : 2.5 * st.tauB;
  let vT = st.vbT, fT = st.fnT;
  const bowed = !isPlucked(s) && s != S_BATT;
  if (bowed) {
    if (labRecorded) {
      const ramp = clamp(st.t / attack, 0.0, 1.0);
      st.env = ramp * ramp * (3.0 - 2.0 * ramp);
      fT *= 0.35 + 0.65 * st.env;
    } else {
      const was = st.env;
      // a quick stroke is let go before the next one: the tone sinks by some 5 dB while the bow turns (fit/changes.py, the soloist of the Summer)
      const lets = releasing && s != S_TREM ? LETGO[0] * (1.0 - st.pace) : 0.0;
      if (lets > 0.0) st.env += (1.0 - lets - st.env) * (1.0 - Math.exp(-h / LETGO[1]));
      else if (st.toTurn > 0.0) st.env += (st.give - st.env) * (1.0 - Math.exp(-h * 7.0 * smooth(1.0 - st.toTurn / BOWS[5]) / BOWS[5]));
      else st.env += (1.0 - st.env) * (1.0 - Math.exp(-h / Math.max(0.0015, st.tauB)));
      // a low string would lag many periods behind the bow and quick notes be over before they are heard
      st.grow = Math.pow(st.env / was, (1.0 - (st.t < CATCH[5] ? st.own : 0.0)) / <f64>CTRL);
      if (st.own > 0.0 && !releasing && st.t < 0.15) { // what the bow has made so far catches up with it: soon when notes follow fast, slowly after a rest
        const lack = Math.abs(2.0 * st.vb / (Math.PI * st.be)) / Math.max(1e-9, Math.sqrt(st.a[0] * st.a[0] + st.v[0] * st.v[0]));
        if (lack > 1.0) st.grow *= Math.pow(Math.min(lack, 4.0), st.own * h / st.catchUp / <f64>CTRL);
      }
      // the hand presses a little too much for the slow bow at first: that is the scratch in the start
      if (st.own > 0.0) fT *= lerp(1.0, st.land, st.own * Math.exp(-st.t / 0.04));
      fT *= st.env * (1.0 + (lowest < 40.0 ? 0.1 : 0.2) * st.heavy * Math.exp(-st.t / st.biteLp));
    }
    vT *= st.env;
    if (sliding > 0.0) { const e = 1.0 - 0.3 * sliding; vT *= e; fT *= e; } // the hand travels, the bow goes easy
    if (!labRecorded) {
      // no arm draws a perfectly even stroke: speed and weight wander together
      st.arm += (rnd() * 6.0 - st.arm) * clamp(h * 2.0, 0.0, 1.0);
      st.armQ += (rnd() * 3.0 - st.armQ) * clamp(h * 12.0, 0.0, 1.0);
      if (one) { st.arm = one!.arm; st.armQ = one!.armQ; }
      const w = Math.exp(uVary * lerp(1.0, TOGETHER[4], smooth((st.t - 0.7) / 1.2)) * clamp(DRIFT * st.arm + DRIFTQ * st.armQ, -0.55, 0.4));
      const eased = 1.0 - Math.min(0.6, st.ease) * smooth((st.t / st.easeT - 0.25) / 1.0) * (1.0 - smooth((st.t - 0.35) / 0.4));
      // (a long note is the player's own to shape: there it settles back)
      const drawn = Math.exp(st.arc * (smooth(st.t / (0.12 + 0.5 * st.pace)) - 0.4) * (1.0 - smooth((st.t - 0.6) / 0.5)));
      vT *= w * eased * drawn; fT *= w * eased * drawn;
    }
    // the accent belongs to the separate strokes
    if (labRecorded || contact > 0.0) fT *= 1.0 + (G(s, G_ACC) - 1.0) * Math.exp(-st.t / (attack * 0.8 + 0.01));
    if (contact > 0.0 && st.t > contact) {
      // short strokes: the bow stops; spiccato leaves the string, martele and staccato stay on it
      const u = (st.t - contact) / 0.02;
      vT *= Math.exp(-u * u);
      if (s == S_SPIC) fT *= Math.exp(-u * 2.0);
      else fT *= Math.exp(-u * 0.25);
    }
    if (s == S_TREM) {
      // to and fro: the bow changes direction, smoothly but fast
      st.trillPhase += h * G(s, G_RATE) * (1.0 + 0.08 * st.jit);
      const x = Math.sin(Math.PI * st.trillPhase);
      vT *= Math.tanh(3.0 * x) * 1.005;
    }
    if (releasing) {
      const rel = Math.max(0.01, leaving(st));
      // between two separate strokes the bow stays on the string and only turns round: it is lifted when nothing has followed at once
      const stays = labRecorded || st.damp || st.hurry || contact > 0.0 ? 0.0 : STAY;
      const u = Math.max(0.0, st.tRel - stays) / rel;
      if (labRecorded || st.damp) { vT *= Math.max(0.0, 1.0 - u); fT *= Math.max(0.0, 1.0 - 0.8 * u); }
      else { vT *= Math.max(0.0, 1.0 - 0.5 * u); fT *= Math.max(0.0, 1.0 - u); } // it keeps moving: braking would kill the string
      if (u > 1.0) fT = 0;
    }
    let frayed = 0.0;
    if (st.fray > 0.0) {
      st.frayT += h;
      const x = (st.frayT / Math.max(0.06, leaving(st)) - st.frayAt) / st.frayW;
      frayed = st.fray * Math.exp(-x * x);
      if (x > 3.0) st.fray = 0.0;
      fT *= 1.0 + FRAY[2] * frayed; vT *= 1.0 - 0.15 * Math.min(1.5, frayed);
    }
    // smooth what the arm does
    st.jit += (rnd() * 6.0 - st.jit) * clamp(h * 14.0, 0.0, 1.0);
    const j = G(s, G_JIT) * st.jit;
    const slew = clamp(h / 0.004, 0.0, 1.0);
    st.vb += (vT * st.dir * (1.0 + j) - st.vb) * slew;
    st.fn_ += (fT * (1.0 + 0.6 * j) - st.fn_) * slew;
    // the scratch comes and goes: grains of rosin, a hand that is never quite still
    st.wanA += (rnd() * 2.2 - st.wanA) * clamp(h * 5.0, 0.0, 1.0);
    st.wanB += (rnd() * 1.6 - st.wanB) * clamp(h * 40.0, 0.0, 1.0);
    const loose = labRecorded ? 1.0 : Math.exp(Math.min(1.0, uVary) * clamp(4.0 * st.wanA + 2.0 * st.wanB, -2.2, 0.7));
    st.grain = labRecorded ? 1.0 : Math.min(3.0, st.scr * loose);
    if (!labRecorded && s != S_PONT && s != S_NHARM && s != S_AHARM) {
      // it is there when the bow takes the string and when the tone thins out, and goes under when the string sings (fit/weave.py)
      const thin = Math.pow(clamp(st.vbT / Math.max(1e-4, Math.abs(st.vb)), 0.5, 4.0), WEAVE[3]);
      st.grain = Math.min(1.0 + 3.0 * st.pace, st.grain * thin * (1.0 + WEAVE[2] * st.pace * Math.exp(-st.t / 0.07)));
      st.grain = st.grain * (1.0 + FRAY[1] * Math.min(1.0, uVary) * st.tip * smooth((st.t - uFrom - 0.5) / 2.0)) + FRAY[0] * frayed;
      st.waver += (rnd() * 4.0 - st.waver) * clamp(h * 120.0, 0.0, 1.0);
      st.hold = 1.0 + clamp(WEAVE[4] * st.rough * st.grain * st.waver, -0.5, 0.5);
    } else st.hold = 1.0;
    const moving = Math.abs(st.vb) / st.be;
    st.hair = st.sw * uScratch * (labRecorded ? 1.0 : TAME[player] * TAME[player]) * unchecked(HAIR[player]) * st.scr * loose * moving
      + BITE * st.bite * st.vbT / st.be * Math.exp(-st.t / st.biteLp) * Math.min(1.0, st.t / 0.004);
  } else {
    st.vb = 0; st.fn_ = 0; st.hair = 0; st.grow = 1.0;
    if (s == S_BATT && st.bounce > 0) {
      // the stick falls back again and again, each time sooner and weaker
      if (st.bounceAt < 0.0) { st.gap = G(s, G_CONTACT); st.bounceAt = st.t + st.gap; }
      else if (st.t >= st.bounceAt) {
        st.pLeft = st.pLen; st.pAmp *= clamp(G(s, G_ACC) * 0.3, 0.05, 0.95); st.bounce--;
        st.gap *= 0.72; st.bounceAt = st.t + st.gap;
      }
    }
  }

  // pitch: vibrato grows in after the start of the note, with its own slow unsteadiness
  if (one && !one!.bare && !st.bare) st.vibA = one!.vibA;
  const heard = labRecorded || crowd > 0.0 ? 1.0 : lerp(1.0, TOGETHER[1], smooth((st.t - TOGETHER[2]) / TOGETHER[3]));
  let depth = labDepth >= 0.0 ? labDepth : labRecorded ? G(s, G_VDEPTH) * (player == 0 ? 1.7 : 1.0) : st.vibA * uVibDepth;
  if (labDepth < 0.0 && !labRecorded) {
    if (strings[0].held && strings[0] != st && isOpen(strings[0], strings[0].midi)) depth *= 0.5; // a chord over the open string
  }
  const free = labDepth < 0.0 && !labRecorded;
  const rate = labDepth >= 0.0 ? labRate : labRecorded ? G(s, G_VRATE) * uVibRate : HAND[1] * handRate * uVibRate * st.vibR;
  const delay = labDelay >= 0.0 ? labDelay : G(s, G_VDELAY);
  st.vibDrift += (rnd() - st.vibDrift * 0.5) * clamp(h * 6.0, 0.0, 1.0);
  st.vibT += h; // (runs on from the finger's change under one bow, where the stroke's own time does not start again)
  let grow = free ? lerp(st.vibOn, 1.0, smooth((st.vibT - 0.08) / 0.35)) : clamp((st.t - delay) / 0.35, 0.0, 1.0);
  if (free) grow *= 1.0 - 0.12 * smooth((st.vibT - 0.4) / 0.6); // it crests and eases off
  st.vibG = grow; if (free && one && !one!.bare) grow = one!.vibG;
  st.vibPhase += h * rate * (1.0 + 0.12 * st.vibDrift) * 2.0 * Math.PI;
  if (one && !one!.bare && !st.bare) st.vibPhase = one!.vibPhase;
  // the finger lands a little under the note and slides into it, most on a first note
  const scoop = labRecorded ? 0.0 : st.scoop * Math.exp(-st.t / 0.035);
  st.bend = 0.01 * depth * grow * (1.0 + 0.2 * st.vibDrift) * Math.sin(st.vibPhase);
  let pitch = st.cur + st.offset * heard - scoop + st.bend;
  if (st.bitten != 0.0) pitch += st.bitten * Math.exp(-st.t / BITTEN);
  if (!labRecorded) pitch += heard * st.slide * (1.0 - Math.exp(-st.t / (0.05 + 0.15 * st.pace)));
  pitch += 0.015 * G(s, G_JIT) * 4.0 * st.jit;
  if (s == S_TRILL) {
    st.trillPhase += h * G(s, G_RATE);
    pitch += 1.0 + Math.tanh(6.0 * Math.sin(2.0 * Math.PI * st.trillPhase)); // up to a whole tone above
  }
  st.target = midiHz(pitch);
  const hz = st.target * st.fix;
  if (Math.abs(hz - st.tunedHz) > st.tunedHz * 1e-4 || (st.tRel > 0.0) != st.tunedRel || Math.abs(st.beta - st.tunedBeta) > 0.002 || st.tunedKnob != uAnswer * 1000.0 + uWide + uPlane * 1e5 + (ruled(st) ? 0.5 : 0.0)) tune(st, hz);
}

// what stays the same for one block of samples
function prepare(st: Str): void {
  const noiseF = G(st.style, G_NOISEF);
  let trimDb = lerp(G(st.style, G_L0), G(st.style, G_L1), st.dynNow);
  if (!isPlucked(st.style) && st.style != S_BATT) trimDb += evenDb(st.cur + 12.0 * Math.log2(<f64>st.harmonic));
  if (climb >= 0) { const x = clamp((st.cur - lowest) / 6.0, 0.0, <f64>(NCLIMB - 1) - 1e-6), i = <i32>x, o = climb * NCLIMB + i; trimDb += lerp(unchecked(CLIMB[o]), unchecked(CLIMB[o + 1]), x - <f64>i); }
  trimDb += soar(st);
  if (!st.two) { if (st.coupled) trimDb += 1.8 * uAnswer; if (st.wide) trimDb += 3.0 * (1.0 - Math.exp(-uWide / 6.0)); } // what the wood and the edges of the bow take: the knobs change the sound, not the loudness
  if (ruled(st) && !isPlucked(st.style) && st.style != S_BATT) trimDb += lawTrim;
  const amp = Math.pow(10.0, trimDb / 20.0) * st.z;
  const lp = clamp(2.0 * Math.PI * noiseF * dt, 0.001, 1.0);
  const hairLp = 1.0 - Math.exp(-2.0 * Math.PI * clamp(6500.0 * st.colour, 1500.0, 16000.0) / sr);
  const high = labRecorded || crowd > 0.0 || evenOwn || st.two ? 0.0 : topmost(st), f0 = 440.0 * Math.pow(2.0, (st.cur - 69.0) / 12.0);
  const shelfK = 1.0 - Math.exp(-2.0 * Math.PI * lerp(3000.0, Math.min(3000.0, TOP[5] * f0), high) / sr), treble = (ruled(st) ? lawShine : 1.0) * unchecked(TREBLE[player * 4 + st.idx]) * (labRecorded ? 1.0 : Math.pow(10.0, ((evenOwn ? 0.0 : SPARK[3]) - WARM[2] * uWarm * (1.0 - 0.7 * smooth((st.cur - lowest - 21.0) / 16.0)) + SPARK[crowd > 0.0 ? 2 : 1] * smooth((st.cur - lowest - 21.0) / 16.0) + (crowd > 0.0 ? BLAZE : (high > 0.0 ? TOP[0] * high : -8.0 * smooth((st.cur - lowest - 22.0) / 8.0)) - DUO[0] * st.both)) / 20.0));
  const pressK = 1.0 - Math.exp(-2.0 * Math.PI * roundHz / sr);
  const round = labRecorded || st.two ? 1.0 : clamp(Math.pow(st.force, unchecked(ROUND[player * 4 + st.idx])), evenOwn ? 0.12 : 0.3, 1.7);
  let peak = 0.0, bright = round;
  const quiet = 0.68 * Math.min(2.0, cry);
  const hg = Math.tan(Math.PI * unchecked(HILL_HZ[st.idx]) / sr), hq = 1.5, ha = 1.0 / (1.0 + hg * (hg + hq)), airK = 1.0 - Math.exp(-2.0 * Math.PI * 7000.0 / sr);
  const pre = st.pre; pre[0] = amp; pre[1] = lp; pre[2] = hairLp; pre[3] = shelfK; pre[4] = treble; pre[5] = pressK; pre[6] = round; pre[7] = quiet; pre[8] = hg; pre[9] = ha; pre[10] = airK; pre[11] = bright; pre[12] = peak;
  pre[13] = 1.0 - Math.exp(-2.0 * Math.PI * Math.min(0.3 * sr, TOP[3] * f0) / sr); pre[14] = lerp(1.0, TOP[4], high);
  pre[15] = Math.tan(Math.PI * Math.min(0.4 * sr, 2.0 * f0) / sr); pre[16] = 1.0 / (1.0 + pre[15] * (pre[15] + 0.5)); pre[17] = TOP[6] * high; // the second overtone, that carries the real ones up there
}

// Run one string for n steps of dt, adding the force on the bridge to out (every over-th step).
function runString(st: Str, out: StaticArray<f64>, frames: i32, from: i32, to: i32): void {
  let phase = from % over, frame = from / over;
  const a = st.a, v = st.v, c = st.c, s = st.s, ph = st.ph;
  const a2 = st.a2, v2 = st.v2, c2 = st.c2, s2 = st.s2;
  const ta = st.ta, tv = st.tv, tc = st.tc, ts = st.ts, tph = st.tph;
  const w = st.w, pre = st.pre;
  if (from == 0) prepare(st);
  const hq = 1.5, ampTo = unchecked(pre[0]), lp = unchecked(pre[1]), hairLp = unchecked(pre[2]), shelfK = unchecked(pre[3]), trebleTo = unchecked(pre[4]), pressTo = unchecked(pre[5]), round = unchecked(pre[6]), quiet = unchecked(pre[7]), hg = unchecked(pre[8]), ha = unchecked(pre[9]), airK = unchecked(pre[10]), topK = unchecked(pre[13]), topG = unchecked(pre[14]), og = unchecked(pre[15]), oa = unchecked(pre[16]), ok = unchecked(pre[17]);
  // loudness and colour belong to the note: while the one before is still dying away on this string they go over to the new ones, or it would jump and click
  const soften = ONSET[0] > 0.0 && (st.tail > 0 || st.passing > 0.0) && !st.two && st.ampNow > 0.0;
  const softK = 1.0 - Math.exp(-1.0 / (0.004 * sr));
  if (!soften) { st.ampNow = ampTo; st.trebleNow = trebleTo; st.pressNow = pressTo; }
  let amp = st.ampNow, treble = st.trebleNow, pressK = st.pressNow;
  let bright = unchecked(pre[11]), peak = unchecked(pre[12]), kicked = 0.0;
  for (let i = from; i < to; i++) {
    if ((i & (CTRL - 1)) == 0) {
      if (kicked != 0.0) { for (let m = 0; m < st.n; m++) unchecked(a[m] -= kicked); kicked = 0.0; }
      control(st);
      // the overtones come with the bow's speed, they are not there before the tone (thirteen players, fit/starts.py)
      if (!labRecorded && !st.two) bright = round * lerp(CATCH[4] - 0.04 * st.soft, 1.0, smooth(st.t / (0.045 + 0.01 * st.soft)));
      if (!st.two) sway(st, false);
      hill(st);
    }
    const n = st.n, nt = st.nt, grow = labRecorded ? 1.0 : st.grow, comeK = dt / st.comes;
    // free motion of all modes, and the string speed under the bow
    let vh = 0.0, br = 0.0, pulls = 0.0;
    { // two overtones at a time, with sums of their own: a processor adds the pairs side by side
      let vh1 = 0.0, br1 = 0.0, pulls1 = 0.0, m = 0;
      for (const e = n - 1; m < e; m += 2) {
        const k = m + 1;
        const a0 = unchecked(a[m]) - kicked, v0 = unchecked(v[m]), c0 = unchecked(c[m]), s0 = unchecked(s[m]);
        const a1 = unchecked(a[k]) - kicked, v1 = unchecked(v[k]), c1 = unchecked(c[k]), s1 = unchecked(s[k]);
        const p0 = (c0 * a0 + s0 * v0) * grow, q0 = (c0 * v0 - s0 * a0) * grow, p1 = (c1 * a1 + s1 * v1) * grow, q1 = (c1 * v1 - s1 * a1) * grow;
        unchecked(a[m] = p0); unchecked(v[m] = q0); unchecked(a[k] = p1); unchecked(v[k] = q1);
        vh += unchecked(ph[m]) * q0; vh1 += unchecked(ph[k]) * q1; br += p0 * unchecked(w[m]); br1 += p1 * unchecked(w[k]); pulls += p0; pulls1 += p1;
      }
      if (m < n) {
        const a0 = unchecked(a[m]) - kicked, v0 = unchecked(v[m]), c0 = unchecked(c[m]), s0 = unchecked(s[m]), p0 = (c0 * a0 + s0 * v0) * grow, q0 = (c0 * v0 - s0 * a0) * grow;
        unchecked(a[m] = p0); unchecked(v[m] = q0); vh += unchecked(ph[m]) * q0; br += p0 * unchecked(w[m]); pulls += p0;
      }
      vh += vh1; br += br1; pulls += pulls1; kicked = 0.0;
    }
    if (st.come < 1.0) { st.come = Math.min(1.0, st.come + comeK); br *= smooth(st.come); } // only the new stroke fades in, the old one is still sounding
    if (st.two) {
      for (let m = 0; m < n; m++) {
        const am = unchecked(a2[m]), vm = unchecked(v2[m]), cm = unchecked(c2[m]), sm = unchecked(s2[m]);
        const an = cm * am + sm * vm;
        unchecked(a2[m] = an);
        unchecked(v2[m] = cm * vm - sm * am);
        br += an;
      }
    }
    if (st.tail > 0) {
      for (let m = 0, tn = st.tn; m < tn; m++) {
        const am = unchecked(a2[m]), vm = unchecked(v2[m]), cm = unchecked(c2[m]), sm = unchecked(s2[m]);
        const an = cm * am + sm * vm;
        unchecked(a2[m] = an);
        unchecked(v2[m] = cm * vm - sm * am);
        br += an;
      }
      if (--st.tail == 0) { a2.fill(0); v2.fill(0); }
    }
    const plane = st.plane, askew = TWIST[0] * uPlane, tilt = TWIST[1] * uPlane; let F3 = 0.0, v3h = 0.0;
    if (plane) {
      const a3 = st.a3, v3 = st.v3, d3 = st.d3; let b3 = 0.0;
      for (let m = 0; m < n; m++) {
        const am = unchecked(a3[m]), vm = unchecked(v3[m]), d = unchecked(d3[m]), c0 = unchecked(c[m]), s0 = unchecked(s[m]), cm = c0 - s0 * d, sm = s0 + c0 * d, an = cm * am + sm * vm, vn = cm * vm - sm * am;
        unchecked(a3[m] = an); unchecked(v3[m] = vn); F3 += an; v3h += unchecked(ph[m]) * vn; b3 += an * unchecked(w[m]);
      }
      br += askew * b3; vh += tilt * v3h;
    }
    if (st.coupled) {
      let F = pulls, vb = 0.0;
      if (st.two) { for (let m = 0; m < n; m++) F += unchecked(a2[m]); F *= 0.7071; } // both ways a plucked string swings pull at the bridge
      F += askew * F3;
      F = (F * st.z + st.pull * (1.0 - st.be)) * st.tamed; const bx = st.bx, bu = st.bu;
      let vb1 = 0.0;
      for (let q = 0; q < NBR; q += 2) { // (an even number of them)
        const g = brAt + q, x = unchecked(bx[q]), u = unchecked(bu[q]), cq = unchecked(BR_C[g]), sq = unchecked(BR_S[g]), un = cq * u - sq * x + unchecked(BR_M[g]) * F;
        const y = unchecked(bx[q + 1]), t = unchecked(bu[q + 1]), cy = unchecked(BR_C[g + 1]), sy = unchecked(BR_S[g + 1]), tn = cy * t - sy * y + unchecked(BR_M[g + 1]) * F;
        unchecked(bx[q] = cq * x + sq * u); unchecked(bu[q] = un); vb += un; unchecked(bx[q + 1] = cy * y + sy * t); unchecked(bu[q + 1] = tn); vb1 += tn;
      }
      vb += vb1;
      st.vR = vb; vb += st.other;
      if (plane) { const k3 = askew * st.zk * vb, a3 = st.a3; for (let m = 0; m < n; m++) unchecked(a3[m] -= k3); }
      const kick = st.zk * vb * (st.two ? 0.7071 : 1.0); kicked = kick; // taken off on the way through the next step
      if (st.two) for (let m = 0; m < n; m++) unchecked(a2[m] -= kick);
      vb *= st.tamed; st.vB = vb; vh += vb;
    }
    let tvh = 0.0;
    for (let m = 0; m < nt; m++) {
      const am = unchecked(ta[m]), vm = unchecked(tv[m]), cm = unchecked(tc[m]), sm = unchecked(ts[m]);
      const an = cm * am + sm * vm;
      const vn = cm * vm - sm * am;
      unchecked(ta[m] = an);
      unchecked(tv[m] = vn);
      tvh += unchecked(tph[m]) * vn;
    }

    let f = 0.0;
    const fn = st.fn_ * (1.0 + (st.coupled ? FIRM[0] * Math.min(1.5, uAnswer) : 0.0) + (st.wide ? FIRM[1] * uWide : 0.0));
    if (fn > 1e-6) {
      st.noise += (rnd() - st.noise) * lp;
      const vb = st.vb;
      // the speed that counts is the mean of before and after this step's force
      const gg = 0.5 * (st.gsum + st.gt);
      // rosin: friction coefficient falls as the contact warms up from slipping
      const mu = (st.muD + (st.muS - st.muD) / (1.0 + st.temp)) * (1.0 + st.rough * st.grain * st.noise * 2.0) * st.hold * st.cling;
      const lim = Math.max(0.0, mu) * (st.wide ? 0.4 * fn : fn), edge = 0.75 * lim;
      const rel = vh + tvh - vb;
      let slip = 0.0;
      if (ruled(st) && !st.wide && !labRecorded) {
        const n0 = fn * st.light, grip = n0 * soft(st.temp) * (1.0 + st.rough * st.grain * st.noise * 2.0) * st.hold * st.cling, K = n0 * LAW[7] * dt;
        f = (st.bent_ * n0 * LAW[7] - K * rel) / (1.0 + K * gg);
        f = clamp(f, -grip, grip);
        const was = st.bent_; st.bent_ = f / Math.max(1e-9, n0 * LAW[7]);
        slip = Math.abs(rel + gg * f + (st.bent_ - was) / dt); if (slip < 1e-7) slip = 0.0;
        st.temp = warmth(st.temp, Math.abs(f) / Math.max(1e-9, n0), slip, n0);
      } else if (!st.wide) {
        f = -rel / gg;
        if (f > lim) { f = lim; slip = Math.abs(rel + gg * f); }
        else if (f < -lim) { f = -lim; slip = Math.abs(rel + gg * f); }
      } else {
        // a ribbon of hair: its two edges and its middle hold and let go each by itself, but pull at the same string, so all three are solved together
        let ra = tvh + (st.coupled ? st.vB : 0.0) - vb, rb = ra; const pa = st.phA, pb = st.phB;
        for (let m = 0; m < n; m++) { const vm = unchecked(v[m]); ra += unchecked(pa[m]) * vm; rb += unchecked(pb[m]) * vm; }
        const heatA = (st.muD + (st.muS - st.muD) / (1.0 + st.tempA)) / Math.max(1e-6, st.muD + (st.muS - st.muD) / (1.0 + st.temp)), heatB = (st.muD + (st.muS - st.muD) / (1.0 + st.tempB)) / Math.max(1e-6, st.muD + (st.muS - st.muD) / (1.0 + st.temp));
        const la = edge * heatA, lb = edge * heatB, t2 = 0.5 * st.gt, gm = gg * 1.03, ga = (0.5 * st.gA + t2) * 1.03, gb = (0.5 * st.gB + t2) * 1.03, gam = 0.5 * st.gAM + t2, gbm = 0.5 * st.gBM + t2, gab = 0.5 * st.gAB + t2;
        let fa = st.fA, fb = st.fB; f = st.fM;
        for (let it = 0; it < 6; it++) {
          fa = clamp(-(ra + gam * f + gab * fb) / ga, -la, la);
          fb = clamp(-(rb + gbm * f + gab * fa) / gb, -lb, lb);
          f = clamp(-(rel + gam * fa + gbm * fb) / gm, -lim, lim);
        }
        st.fA = fa; st.fB = fb; st.fM = f;
        const sa = Math.abs(f) >= lim ? Math.abs(rel + gg * f + gam * fa + gbm * fb) : 0.0; slip = sa;
        const cool = clamp(dt / st.tau, 0.0, 1.0), per = 6.0 / (Math.abs(vb) + 0.02);
        st.tempA += ((Math.abs(fa) >= la ? Math.abs(ra + ga * fa + gam * f + gab * fb) : 0.0) * per - st.tempA) * cool;
        st.tempB += ((Math.abs(fb) >= lb ? Math.abs(rb + gb * fb + gbm * f + gab * fa) : 0.0) * per - st.tempB) * cool;
        const ka = st.k * fa, kb = st.k * fb; for (let m = 0; m < n; m++) unchecked(v[m] += ka * pa[m] + kb * pb[m]);
        const kt = st.kt * (fa + fb); for (let m = 0; m < nt; m++) unchecked(tv[m] += kt * tph[m]);
        st.pullE = fa + fb;
      }
      const heat = slip / (Math.abs(vb) + 0.02) * 6.0;
      if (!ruled(st) || st.wide || labRecorded) st.temp += (heat - st.temp) * clamp(dt / st.tau, 0.0, 1.0);
      st.clock += dt;
      // in a clean cycle the hair holds the string for most of the period, then lets go once
      const f1 = st.target * <f64>st.harmonic;
      // only a slip faster than the bow is the string letting go; smaller creep is part of sticking
      const gone = slip > 1.5 * Math.abs(vb);
      if (gone && !st.slipping) {
        st.slips++;
        if (uRosin > 0.0 && !st.two && !labRecorded) {
          st.crumb = ROSIN[1] * st.crumb + (rndRosin() + rndRosin()) * (Math.abs(rndRosin()) < ROSIN[2] ? ROSIN[3] : 1.0);
          st.cling = 1.0 + clamp(2.0 * uRosin * ROSIN[0] * weaveAll * clamp(st.grain, 0.3, 2.0) * st.crumb, -0.45, 0.6);
        } else st.cling = 1.0;
      }
      if (gone && !st.slipping) {
        if (st.stuck * f1 > 0.55) {
          if (st.lastSlip >= 0.0) {
            const ratio = (st.clock - st.lastSlip) * f1;
            if (ratio > 0.93 && ratio < 1.07) st.fix = clamp(st.fix * (1.0 + 0.05 * (ratio - 1.0)), 0.95, 1.10);
          }
          st.lastSlip = st.clock;
        }
        st.stuck = 0;
      } else if (!gone) st.stuck += dt;
      st.slipping = gone;
      // the hiss of hair sliding over the string
      st.slipNoise = slip > 0.0 ? st.noiseAmp * st.grain * rnd() * fn * (st.style == S_PONT && !labRecorded ? TAME[player] : 1.0) : 0.0;
    } else {
      st.slipNoise = 0;
      st.temp = 0;
    }

    if (st.pLeft > 0) {
      // raised-cosine pulse whose impulse does not depend on its length
      const x = <f64>(st.pLen - st.pLeft) / <f64>st.pLen;
      f += st.pAmp * (1.0 - Math.cos(2.0 * Math.PI * x)) / (<f64>st.pLen * dt) * 0.0012;
      st.slipNoise = G(st.style, G_CLICK) * rnd() * (st.pAmp + st.click * (1.0 - x)) * 3.0;
      st.pLeft--;
      if (st.pLeft == 0) { st.click = 0; st.slipNoise = 0; }
    }

    st.pull = f + st.pullE; st.pullE = 0;
    if (f != 0.0) {
      const kf = st.k * f;
      for (let m = 0; m < n; m++) unchecked(v[m] += kf * ph[m]);
      if (plane) { const k3 = tilt * kf, v3 = st.v3; for (let m = 0; m < n; m++) unchecked(v3[m] += k3 * ph[m]); }
      if (st.two) { for (let m = 0; m < n; m++) unchecked(v2[m] += kf * ph[m]); } // the stick's blow moves both planes
      const kt = st.kt * f;
      for (let m = 0; m < nt; m++) unchecked(tv[m] += kt * tph[m]);
    }

    if (++phase == over) {
      phase = 0;
      let knock = 0.0;
      if (st.thLeft > 0) {
        const x = <f64>(st.thLen - st.thLeft) / <f64>st.thLen;
        knock = st.thAmp * Math.sin(2.0 * Math.PI * x) * (1.0 - x);
        st.thLeft--;
      }
      if (st.hair > 0.0) {
        // pink noise, darker or brighter from note to note, louder while the string slides under the hair
        const w = rnd();
        st.p0 = 0.99765 * st.p0 + w * 0.0990460;
        st.p1 = 0.96300 * st.p1 + w * 0.2965164;
        st.p2 = 0.57000 * st.p2 + w * 1.0526913;
        const pink = (st.p0 + st.p1 + st.p2 + w * 0.1848) * 0.25;
        st.pl += (pink - st.pl) * hairLp;
        knock += st.pl * st.hair * (st.slipping ? 1.6 : 0.8);
      }
      st.rise += (1.0 - st.rise) * st.riseK;
      const raw = br + knock + st.slipNoise * 0.12 / st.z;
      if (soften) { amp += (ampTo - amp) * softK; treble += (trebleTo - treble) * softK; pressK += (pressTo - pressK) * softK; }
      st.shelf += (raw - st.shelf) * shelfK;
      let z = st.shelf + (raw - st.shelf) * treble;
      st.top1 += (z - st.top1) * topK;
      if (topG < 1.0) z = st.top1 + (z - st.top1) * topG;
      st.top2 += (z - st.top2) * topK;
      if (topG < 1.0) z = st.top2 + (z - st.top2) * topG;
      if (ok > 0.0) {
        const o1 = oa * (st.oct1 + og * (z - st.oct2)), o2 = st.oct2 + og * o1;
        st.oct1 = 2.0 * o1 - st.oct1; st.oct2 = 2.0 * o2 - st.oct2;
        z += ok * 0.5 * o1;
      }
      st.press += (z - st.press) * pressK;
      let y = amp * st.rise * (st.press + (z - st.press) * bright);
      st.hillK += (st.hillT - st.hillK) * 0.002;
      if (st.hillK != 0.0) {
        const v1 = ha * (st.hillA + hg * (y - st.hillB)), v2 = st.hillB + hg * v1;
        st.hillA = 2.0 * v1 - st.hillA; st.hillB = 2.0 * v2 - st.hillB;
        st.airy += (y - st.airy) * airK;
        y = (y + st.hillK * (hq * v1 + HILL[3] * (y - st.airy))) / (1.0 + 0.487 * clamp(st.hillK, 0.0, quiet)); // richer, not louder
      }
      unchecked(out[frame] += y);
      const ay = Math.abs(y);
      if (ay > peak) peak = ay;
      frame++;
    }
  }
  if (st.passing > 0.0) st.passing -= <f64>(to - from) / <f64>over / sr;
  if (soften) { st.ampNow = amp; st.trebleNow = treble; st.pressNow = pressK; }
  if (kicked != 0.0) for (let m = 0; m < st.n; m++) unchecked(a[m] -= kicked);
  unchecked(pre[11] = bright); unchecked(pre[12] = peak);
  if (to < frames * over) return;
  if (!st.held && peak < sleepAt * amp / st.z) {
    st.quiet += frames;
    if (<f64>st.quiet > 0.1 * sr) { st.active = false; st.reset(); }
  } else st.quiet = 0;
  st.age += <f64>frames;
}

// ---- width: two microphones hear a violin at different moments ---------------
// The difference between the sides is made from a time-shifted (all-pass) copy, added on the left and
// taken off on the right: the two together stay exactly what they were, so nothing is lost in mono.
class AllPass {
  buf: StaticArray<f64> = new StaticArray<f64>(4096);
  at: i32 = 0; len: i32 = 1; g: f64 = -0.5;
  set(seconds: f64): void { this.len = max(1, min(4095, <i32>(seconds * sr))); this.buf.fill(0); this.at = 0; }
  run(x: StaticArray<f64>, n: i32): void {
    const g = this.g, len = this.len;
    let at = this.at;
    for (let i = 0; i < n; i++) {
      const v = unchecked(x[i]);
      const d = unchecked(this.buf[(at - len) & 4095]);
      const w = v + g * d;
      unchecked(this.buf[at] = w);
      unchecked(x[i] = d - g * w);
      at = (at + 1) & 4095;
    }
    this.at = at;
  }
}

// ---- body: a cascade of second-order sections --------------------------
// How openly the violin speaks from 2 kHz up. In quick notes five violinists playing Bach alone have 4 to 10 dB more there than this violin had, in every
// register (fit/fast_solo.py). A broad shelf on what the wood radiates, so the hall hears it too; nothing is added that the string does not play.
let uShine: f64 = 0.0;
const SHINE: StaticArray<f64> = [10.0, 1900.0, 0.6, 0.12]; // dB with the knob full up, where, how steep, how much quieter the whole for every dB
export function labShine(i: i32, v: f64): void { SHINE[i] = v; for (let k = 0; k < 4; k++) shine[k].was = -1.0; }
class Shine {
  f: Biquad = new Biquad(); was: f64 = 0.0; g: f64 = 1.0;
  run(x: StaticArray<f64>, n: i32): void {
    if (uShine != this.was) { this.was = uShine; const d = SHINE[0] * uShine; this.f.highshelf(SHINE[1], d, SHINE[2]); this.g = Math.pow(10.0, -SHINE[3] * d / 20.0); }
    if (this.was <= 0.0) return;
    this.f.run(x, n); const g = this.g; for (let i = 0; i < n; i++) unchecked(x[i] *= g);
  }
}
const shine: StaticArray<Shine> = [new Shine(), new Shine(), new Shine(), new Shine()];
class Biquad {
  b0: f64 = 1; b1: f64 = 0; b2: f64 = 0; a1: f64 = 0; a2: f64 = 0;
  z1: f64 = 0; z2: f64 = 0;
  peak(f: f64, gainDb: f64, q: f64): void {
    const fc = Math.min(f, sr * 0.45);
    const A = Math.pow(10.0, gainDb / 40.0);
    const w = 2.0 * Math.PI * fc / sr;
    const al = Math.sin(w) / (2.0 * q);
    const a0 = 1.0 + al / A;
    this.b0 = (1.0 + al * A) / a0;
    this.b1 = -2.0 * Math.cos(w) / a0;
    this.b2 = (1.0 - al * A) / a0;
    this.a1 = this.b1;
    this.a2 = (1.0 - al / A) / a0;
  }
  highshelf(f: f64, gainDb: f64, q: f64): void {
    const A = Math.pow(10.0, gainDb / 40.0), w = 2.0 * Math.PI * Math.min(f, sr * 0.45) / sr, c = Math.cos(w), al = Math.sin(w) / (2.0 * q), k = 2.0 * Math.sqrt(A) * al;
    const a0 = (A + 1.0) - (A - 1.0) * c + k;
    this.b0 = A * ((A + 1.0) + (A - 1.0) * c + k) / a0; this.b1 = -2.0 * A * ((A - 1.0) + (A + 1.0) * c) / a0; this.b2 = A * ((A + 1.0) + (A - 1.0) * c - k) / a0;
    this.a1 = 2.0 * ((A - 1.0) - (A + 1.0) * c) / a0; this.a2 = ((A + 1.0) - (A - 1.0) * c - k) / a0;
  }
  highpass(f: f64, q: f64): void {
    const w = 2.0 * Math.PI * Math.min(f, sr * 0.45) / sr;
    const al = Math.sin(w) / (2.0 * q), cw = Math.cos(w), a0 = 1.0 + al;
    this.b0 = (1.0 + cw) * 0.5 / a0; this.b1 = -(1.0 + cw) / a0; this.b2 = this.b0;
    this.a1 = -2.0 * cw / a0; this.a2 = (1.0 - al) / a0;
  }
  lowpass(f: f64, q: f64): void {
    const w = 2.0 * Math.PI * Math.min(f, sr * 0.45) / sr;
    const al = Math.sin(w) / (2.0 * q), cw = Math.cos(w), a0 = 1.0 + al;
    this.b0 = (1.0 - cw) * 0.5 / a0; this.b1 = (1.0 - cw) / a0; this.b2 = this.b0;
    this.a1 = -2.0 * cw / a0; this.a2 = (1.0 - al) / a0;
  }
  run(buf: StaticArray<f64>, n: i32): void {
    const b0 = this.b0, b1 = this.b1, b2 = this.b2, a1 = this.a1, a2 = this.a2;
    let z1 = this.z1, z2 = this.z2;
    for (let i = 0; i < n; i++) {
      const x = unchecked(buf[i]);
      const y = b0 * x + z1;
      z1 = b1 * x - a1 * y + z2;
      z2 = b2 * x - a2 * y;
      unchecked(buf[i] = y);
    }
    if (Math.abs(z1) < 1e-25) z1 = 0;
    if (Math.abs(z2) < 1e-25) z2 = 0;
    this.z1 = z1; this.z2 = z2;
  }
  clear(): void { this.z1 = 0; this.z2 = 0; }
}

// ---- the grain of the wood ---------------------------------------------------
// Beyond the few broad resonances of the body filter a real violin has hundreds of narrow ones. Vibrato sweeps
// every harmonic across them, each swelling and fading by itself: without them a note stands still and sounds
// synthetic. Places and strengths are fitted per violin and side (fit/wood.py).
// the body of the violin alone, fitted to real ones (fit/lone.py: two sets of single notes, twelve solo recordings), overtone by overtone, in thirds of an
// octave. (590 Hz by the notes of a whole piece: D5 was all ground tone.)
// Without it E5 squeaked at 3 kHz, G5 was nasal at 1.6 kHz and F sharp 5 hollow like a clarinet at 2 kHz.
const NLONE: i32 = 20;
const LONE_HZ: StaticArray<f64> = [349.0, 440.0, 590.0, 698.0, 879.0, 1108.0, 1396.0, 1759.0, 2216.0, 2792.0, 3518.0, 4432.0, 5584.0, 7035.0, 1250.0, 2490.0, 3735.0, 2352.0, 3136.0, 4704.0];
const LONE: StaticArray<f64> = [-0.9, 12.0, -9.0, 2.3, 1.9, -3.6, 0.9, -2.3, -2.9, -3.6, -0.5, -6.7, -1.0, -1.2, 7.0, 4.0, -7.0, -6.0, -11.0, -4.0]; // the last two: a peak at 3136 Hz made G5 sharp on its 4th overtone (13 dB over its neighbours'); the four before: E flat 6 fell into two holes of the wood with its first two overtones and whistled on the third, 13 dB above the note
const LONE_Q: StaticArray<f64> = [4.3, 4.3, 4.3, 4.3, 4.3, 4.3, 4.3, 4.3, 4.3, 4.3, 4.3, 4.3, 4.3, 4.3, 9.0, 9.0, 9.0, 9.0, 20.0, 20.0];

class Wood {
  b: StaticArray<f64> = new StaticArray<f64>(NWOOD); c: StaticArray<f64> = new StaticArray<f64>(NWOOD); d: StaticArray<f64> = new StaticArray<f64>(NWOOD);
  y1: StaticArray<f64> = new StaticArray<f64>(NWOOD); y2: StaticArray<f64> = new StaticArray<f64>(NWOOD);
  x1: f64 = 0; x2: f64 = 0; n: i32 = 0;
  // side: 0 left, 1 right of violin A; 2, 3 of violin B
  // band: no resonance narrower than this many Hz (a low note would come and go with the smallest change of pitch)
  design(side: i32, shift: f64, q0: f64, band: f64 = 0.0): void {
    this.n = 0;
    const step = Math.log(9500.0 / 330.0) / <f64>NWOOD;
    // so many of them overlap at any one frequency: together they shall be as strong as the straight path
    for (let i = 0; i < NWOOD; i++) {
      const fc = 330.0 * Math.exp(step * (<f64>i + unchecked(WOOD_U[side * NWOOD + i]))) * shift;
      if (fc > sr * 0.45) break;
      const q = band > 0.0 ? Math.min(q0, Math.max(4.0, fc / band)) : q0, even = Math.sqrt(q * step / 1.5708);
      const w = 2.0 * Math.PI * fc / sr, al = Math.sin(w) / (2.0 * q), a0 = 1.0 + al;
      this.b[i] = unchecked(WOOD_G[side * NWOOD + i]) * al / a0 * even;
      this.c[i] = 2.0 * Math.cos(w) / a0; this.d[i] = -(1.0 - al) / a0;
      this.n = i + 1;
    }
    this.y1.fill(0); this.y2.fill(0); this.x1 = 0; this.x2 = 0;
  }
  run(buf: StaticArray<f64>, frames: i32, direct: f64, grain: f64): void {
    const b = this.b, c = this.c, d = this.d, y1 = this.y1, y2 = this.y2, n = this.n;
    let x1 = this.x1, x2 = this.x2;
    for (let i = 0; i < frames; i++) {
      const x = unchecked(buf[i]), dx = x - x2 + 1e-20;
      let s = 0.0;
      for (let k = 0; k < n; k++) {
        const p = unchecked(y1[k]);
        const y = unchecked(b[k]) * dx + unchecked(c[k]) * p + unchecked(d[k]) * unchecked(y2[k]);
        unchecked(y2[k] = p); unchecked(y1[k] = y);
        s += y;
      }
      x2 = x1; x1 = x;
      unchecked(buf[i] = direct * x + grain * s);
    }
    this.x1 = x1; this.x2 = x2;
  }
}
const woodL = new Wood(), woodR = new Wood();
// 0.9 left deep gaps between the narrow resonances: an overtone that stood in one was gone (F sharp 5 without its third: a clarinet)
let woodQ: f64 = 60.0, woodMix: f64 = 0.3;

// layout of one body in BODY: highpass Hz, highpass Q, lowpass Hz, lowpass Q, then NPEAK x (Hz, dB, Q)
const bodyNow: StaticArray<f64> = new StaticArray<f64>(4 + NPEAK * 3);
const bodyEq: Biquad[] = [];
const bodyNowR: StaticArray<f64> = new StaticArray<f64>(4 + NPEAK * 3);
const bodyEqR: Biquad[] = [];
let twoSided = false; // the right side differs from the left (the violin was recorded in stereo)

function designSide(eq: Biquad[], p: StaticArray<f64>, shift: f64): void {
  eq[0].highpass(unchecked(p[0]) * shift, unchecked(p[1]));
  eq[1].lowpass(unchecked(p[2]), unchecked(p[3]));
  for (let i = 0; i < NPEAK; i++) {
    eq[2 + i].peak(unchecked(p[4 + i * 3]) * shift, unchecked(p[5 + i * 3]) * uBody, unchecked(p[6 + i * 3]));
  }
}
function designBody(shift: f64): void {
  twoSided = false;
  for (let i = 0; i < bodyNow.length; i++) if (unchecked(bodyNow[i]) != unchecked(bodyNowR[i])) { twoSided = true; break; }
  designSide(bodyEq, bodyNow, shift);
  designSide(bodyEqR, bodyNowR, shift);
}


// ---- what rings when the bow is off --------------------------------------------
// The open strings nobody plays answer through the bridge (most to notes that share an overtone with them), and the
// wood takes up energy and gives it back. Both are banks of resonances with the decay times of the real thing;
// levels from recorded short strokes and plucks (fit/resonance.py).
const NSYM: i32 = 10, NRES: i32 = 48;
let uRes: f64 = 1.0;
const RES: StaticArray<f64> = [0.35, 1.5]; // peak gain: strings, wood
export function labRes(a: f64, b: f64): void { RES[0] = a; RES[1] = b; }

class Sympathy {
  b: StaticArray<f64> = new StaticArray<f64>(4 * NSYM); c: StaticArray<f64> = new StaticArray<f64>(4 * NSYM); d: StaticArray<f64> = new StaticArray<f64>(4 * NSYM);
  y1: StaticArray<f64> = new StaticArray<f64>(4 * NSYM); y2: StaticArray<f64> = new StaticArray<f64>(4 * NSYM);
  x1: f64 = 0; x2: f64 = 0;
  design(): void {
    for (let i = 0; i < 4; i++) for (let k = 0; k < NSYM; k++) {
      const h = <f64>(k + 1), f = unchecked(OPEN_HZ[i]) * h * Math.sqrt(1.0 + unchecked(STIFF[i]) * h * h), khz = f * 0.001;
      const w = 2.0 * Math.PI * f / sr, r = Math.exp(-(3.2 + 2.0 * khz + 1.2 * khz * khz) / sr), n = i * NSYM + k;
      this.c[n] = 2.0 * r * Math.cos(w); this.d[n] = -r * r; this.b[n] = 0.5 * (1.0 - r * r) / Math.sqrt(h);
    }
    this.y1.fill(0); this.y2.fill(0); this.x1 = 0; this.x2 = 0;
  }
  run(buf: StaticArray<f64>, frames: i32, gain: f64): void {
    const x1 = this.x1, x2 = this.x2;
    const a1 = frames > 0 ? unchecked(buf[frames - 1]) : x1, a2 = frames > 1 ? unchecked(buf[frames - 2]) : x1;
    symOut.fill(0, 0, frames);
    for (let i = 0; i < 4; i++) {
      // a string that is being played, or still swings from it, is not free; a finger or bow on it stills it in some 20 ms
      const busy = strings[i].active, still = busy ? Math.exp(-50.0 / sr) : 1.0, in_ = busy ? 0.0 : 1.0;
      for (let k = i * NSYM, e = k + NSYM; k < e; k++) {
        const b = unchecked(this.b[k]) * in_, c = unchecked(this.c[k]) * still, d = unchecked(this.d[k]) * still * still;
        let p = unchecked(this.y1[k]), q = unchecked(this.y2[k]), u = x1, v = x2;
        for (let j = 0; j < frames; j++) {
          const x = unchecked(buf[j]), y = b * (x - v) + c * p + d * q + 1e-22;
          v = u; u = x; q = p; p = y;
          unchecked(symOut[j] += y);
        }
        unchecked(this.y1[k] = p); unchecked(this.y2[k] = q);
      }
    }
    this.x2 = a2; this.x1 = a1;
    for (let j = 0; j < frames; j++) unchecked(buf[j] += gain * symOut[j]);
  }
}
const symOut: StaticArray<f64> = new StaticArray<f64>(MAX_FRAMES);

class Resonance {
  b: StaticArray<f64> = new StaticArray<f64>(NRES); c: StaticArray<f64> = new StaticArray<f64>(NRES); d: StaticArray<f64> = new StaticArray<f64>(NRES);
  l: StaticArray<f64> = new StaticArray<f64>(NRES); r: StaticArray<f64> = new StaticArray<f64>(NRES);
  y1: StaticArray<f64> = new StaticArray<f64>(NRES); y2: StaticArray<f64> = new StaticArray<f64>(NRES);
  x1: f64 = 0; x2: f64 = 0;
  design(shift: f64): void {
    let q: u32 = 0x1d872b41;
    for (let i = 0; i < NRES; i++) {
      q ^= q << 13; q ^= q >>> 17; q ^= q << 5; const u = <f64>q * 2.3283064365386963e-10;
      q ^= q << 13; q ^= q >>> 17; q ^= q << 5; const g = <f64>q * 2.3283064365386963e-10;
      // the best known: air 275, then 405, 455 and 545 Hz; above, some twelve to the octave
      const f = (i == 0 ? 275.0 : i == 1 ? 405.0 : i == 2 ? 455.0 : i == 3 ? 545.0 : 600.0 * Math.pow(9.0, (<f64>(i - 4) + u) / <f64>(NRES - 4))) * shift;
      const t60 = 0.55 * Math.pow(f / 400.0, -0.35), rr = Math.exp(-6.91 / (t60 * sr)), w = 2.0 * Math.PI * f / sr;
      this.c[i] = 2.0 * rr * Math.cos(w); this.d[i] = -rr * rr; this.b[i] = 0.5 * (1.0 - rr * rr) * (0.6 + 0.8 * g) * (i & 1 ? -1.0 : 1.0);
      this.l[i] = Math.cos((u - 0.5) * 1.6 + 0.785) * 1.414; this.r[i] = Math.sin((u - 0.5) * 1.6 + 0.785) * 1.414; // each radiates its own way
    }
    this.y1.fill(0); this.y2.fill(0); this.x1 = 0; this.x2 = 0;
  }
  run(a: StaticArray<f64>, z: StaticArray<f64>, frames: i32, gain: f64, wide: bool): void {
    let x1 = this.x1, x2 = this.x2;
    for (let j = 0; j < frames; j++) {
      const x = 0.5 * (unchecked(a[j]) + unchecked(z[j])), dx = x - x2 + 1e-22;
      let l = 0.0, r = 0.0;
      for (let i = 0; i < NRES; i++) {
        const p = unchecked(this.y1[i]), y = unchecked(this.b[i]) * dx + unchecked(this.c[i]) * p + unchecked(this.d[i]) * unchecked(this.y2[i]);
        unchecked(this.y2[i] = p); unchecked(this.y1[i] = y);
        l += y * unchecked(this.l[i]); r += y * unchecked(this.r[i]);
      }
      x2 = x1; x1 = x;
      if (!wide) { l = 0.5 * (l + r); r = l; }
      unchecked(a[j] += gain * l); unchecked(z[j] += gain * r);
    }
    this.x1 = x1; this.x2 = x2;
  }
}

// Radiation: what is heard of a violin is never the string, only the wood it shakes, and above some 1000 Hz the wood sends every overtone another way
// (Weinreich, "Directional tone color", 1997). So: one set of modes, shaken by all strings, and for every direction its own strength and sign of each.
// Two directions go to the ears, five to the floor and the walls, which send them back a little later, two into the hall. Below 450 Hz a violin radiates
// all round: there the sound passes as it is. The strengths are drawn by lot, and of 260 bodies the most balanced was kept (fit/choose.mjs).
const RAYN: i32 = 236, RAYD: i32 = 9, RAY_LEN: i32 = 4096;
const RAY: StaticArray<f64> = [35.0, 32.0, 1.0, 5000.0, 450.0]; // Hz from mode to mode, how sharp (Q), floor and walls, their treble (Hz), from where
export function labRay(i: i32, v: f64): void { RAY[i] = v; }
let uRays: f64 = 0.0;
class Rays {
  b: StaticArray<f64> = new StaticArray<f64>(RAYN); c: StaticArray<f64> = new StaticArray<f64>(RAYN); d: StaticArray<f64> = new StaticArray<f64>(RAYN);
  y1: StaticArray<f64> = new StaticArray<f64>(RAYN); y2: StaticArray<f64> = new StaticArray<f64>(RAYN); g: StaticArray<f64> = new StaticArray<f64>(RAYN * RAYD); o: StaticArray<f64> = new StaticArray<f64>(RAYD);
  n: i32 = 0; x1: f64 = 0; x2: f64 = 0; la: f64 = 0; lb: f64 = 0; pos: i32 = 0; k: f64 = 0; wk: f64 = 0;
  wall: StaticArray<f64> = new StaticArray<f64>(RAY_LEN * 5); w1: StaticArray<f64> = new StaticArray<f64>(5); w2: StaticArray<f64> = new StaticArray<f64>(5); lot: u32 = 1;
  draw(): f64 { let s = 0.0; for (let i = 0; i < 6; i++) { this.lot ^= this.lot << 13; this.lot ^= this.lot >>> 17; this.lot ^= this.lot << 5; s += <f64>this.lot * 2.3283064365386963e-10 - 0.5; } return s * 1.41421356; }
  design(seed: u32): void {
    this.lot = seed; let f = RAY[4] * 0.8; this.n = 0;
    for (let i = 0; i < RAYN; i++) {
      const step = RAY[0] * (1.0 + 0.6 * clamp(this.draw(), -1.0, 1.0)) * (f > 4000.0 ? f / 4000.0 : 1.0); f += step; if (f > Math.min(11500.0, 0.44 * sr)) break;
      const q = RAY[1] * (1.0 + 0.2 * this.draw()), w = 2.0 * Math.PI * f / sr, al = Math.sin(w) / (2.0 * q), a0 = 1.0 + al, mean = RAY[0] * (f > 4000.0 ? f / 4000.0 : 1.0);
      this.b[i] = al / a0 * Math.sqrt(2.0 * q * mean / (Math.PI * f)); this.c[i] = 2.0 * Math.cos(w) / a0; this.d[i] = -(1.0 - al) / a0;
      const near = this.draw(); for (let k = 0; k < RAYD; k++) this.g[i * RAYD + k] = k < 2 ? 0.857 * near + 0.515 * this.draw() : this.draw(); // the two ears hear nearly the same side
      this.n = i + 1;
    }
    this.k = 1.0 - Math.exp(-2.0 * Math.PI * RAY[4] * 1.3 / sr); this.wk = 1.0 - Math.exp(-2.0 * Math.PI * RAY[3] / sr); this.clear();
  }
  clear(): void { this.y1.fill(0); this.y2.fill(0); this.x1 = 0; this.x2 = 0; this.la = 0; this.lb = 0; this.wall.fill(0); this.w1.fill(0); this.w2.fill(0); }
  // l, r: the sound at the bridge, after the body's low modes; becomes what is heard. hl, hr: into the hall
  run(l: StaticArray<f64>, r: StaticArray<f64>, hl: StaticArray<f64>, hr: StaticArray<f64>, frames: i32, much: f64): void {
    const n = this.n, b = this.b, c = this.c, d = this.d, y1 = this.y1, y2 = this.y2, g = this.g, o = this.o, old = Math.sqrt(1.0 - much * much), early = RAY[2] * much * 2.0 * uStage;
    for (let i = 0; i < frames; i++) {
      const L = unchecked(l[i]), R = unchecked(r[i]), x = 0.5 * (L + R);
      this.la += (x - this.la) * this.k; this.lb += (this.la - this.lb) * this.k; const low = this.lb, top = x - (2.0 * this.la - this.lb), dx = top - this.x2 + 1e-20; this.x2 = this.x1; this.x1 = top;
      let o0 = 0.0, o1 = 0.0, o2 = 0.0, o3 = 0.0, o4 = 0.0, o5 = 0.0, o6 = 0.0, o7 = 0.0, o8 = 0.0;
      for (let m = 0, j = 0; m < n; m++, j += RAYD) {
        const p = unchecked(y1[m]), y = unchecked(b[m]) * dx + unchecked(c[m]) * p + unchecked(d[m]) * unchecked(y2[m]); unchecked(y2[m] = p); unchecked(y1[m] = y);
        o0 += y * unchecked(g[j]); o1 += y * unchecked(g[j + 1]); o2 += y * unchecked(g[j + 2]); o3 += y * unchecked(g[j + 3]); o4 += y * unchecked(g[j + 4]);
        o5 += y * unchecked(g[j + 5]); o6 += y * unchecked(g[j + 6]); o7 += y * unchecked(g[j + 7]); o8 += y * unchecked(g[j + 8]);
      }
      const p = this.pos = (this.pos + 1) & (RAY_LEN - 1); unchecked(o[2] = o2); unchecked(o[3] = o3); unchecked(o[4] = o4); unchecked(o[5] = o5); unchecked(o[6] = o6);
      let a = 0.0, e = 0.0;
      for (let q = 0; q < 5; q++) {
        const s1 = unchecked(this.w1[q]) + (low + unchecked(o[q + 2]) - unchecked(this.w1[q])) * this.wk, s2 = unchecked(this.w2[q]) + (s1 - unchecked(this.w2[q])) * this.wk; unchecked(this.w1[q] = s1); unchecked(this.w2[q] = s2);
        unchecked(this.wall[q * RAY_LEN + p] = s2);
        const far = <i32>(unchecked(WALLS[q * 3]) * 0.001 * sr); a += unchecked(WALLS[q * 3 + 1]) * unchecked(this.wall[q * RAY_LEN + ((p - far) & (RAY_LEN - 1))]); e += unchecked(WALLS[q * 3 + 2]) * unchecked(this.wall[q * RAY_LEN + ((p - far - 12) & (RAY_LEN - 1))]);
      }
      unchecked(l[i] = old * L + much * (low + o0) + early * a); unchecked(r[i] = old * R + much * (low + o1) + early * e);
      unchecked(hl[i] = old * L + much * (low + o7)); unchecked(hr[i] = old * R + much * (low + o8));
    }
  }
}
// floor, left wall, right wall, back, ceiling: ms later, how strong at the left and the right ear
const WALLS: StaticArray<f64> = [3.5, 0.63, 0.63, 11.0, 0.7, 0.11, 16.0, 0.11, 0.7, 25.0, 0.42, 0.27, 31.0, 0.24, 0.43];
