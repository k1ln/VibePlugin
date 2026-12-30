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
  // what the string was still doing when a new stroke began: it fades out in the second plane, so nothing jumps
  tail: i32 = 0; tn: i32 = 0;
  // this one note, as this hand played it: no two are alike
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
  arm: f64 = 0; armQ: f64 = 0;   // slow and quicker drift of the stroke
  wanA: f64 = 0; wanB: f64 = 0;  // slow and quick unsteadiness of the scratch
  grain: f64 = 1.0;    // the same for the grain of the friction itself
  hair: f64 = 0;       // level of the hair's hiss right now
  p0: f64 = 0; p1: f64 = 0; p2: f64 = 0; pl: f64 = 0; // pink noise
  shelf: f64 = 0;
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
  temp: f64 = 0;
  noise: f64 = 0;
  noiseAmp: f64 = 0;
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
  vibA: f64 = 0; vibOn: f64 = 0; vibR: f64 = 1; vibT: f64 = 0; bare: bool = false; // the left hand (hand()): full swing in cents, how much of it is there from the start, speed; an open string
  // pluck / strike
  pLeft: i32 = 0; pLen: i32 = 1; pAmp: f64 = 0; click: f64 = 0;
  thLeft: i32 = 0; thLen: i32 = 1; thAmp: f64 = 0;
  bounce: i32 = 0; bounceAt: f64 = -1; gap: f64 = 0.08;

  reset(): void {
    this.a.fill(0); this.v.fill(0); this.ta.fill(0); this.tv.fill(0); this.a2.fill(0); this.v2.fill(0);
    this.hillA = 0; this.hillB = 0; this.airy = 0; this.tail = 0; this.shelf = 0; this.press = 0; this.hair = 0; this.grow = 1.0; this.temp = 0; this.noise = 0; this.jit = 0; this.vb = 0; this.fn_ = 0;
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
const LIGHT: StaticArray<f64> = [0.65, 0.35]; // weight against the recorded one; share of it that quick notes give up
export function labLight(a: f64, b: f64): void { LIGHT[0] = a; LIGHT[1] = b; }
const ROUND: StaticArray<f64> = [1.1, 1.1, 0.35, -0.9, 0.5, 0.4, 0.15, -0.1]; // violin A, then B
const DRIFT: f64 = 1.8, DRIFTQ: f64 = 0.9; // unevenness of the stroke (fit/alive.py)

// Vibrato sweeps every overtone over the wood's hundreds of narrow resonances, so each swells and fades by
// itself; without vibrato they stand nearly still (both measured, fit/alive.py). The modelled resonances
// (Wood) give about half of it, this the rest: a random slope for each overtone, nothing added at the middle
// of the note, so its colour stays as fitted. Depth in dB per violin; cycles of the slope per unit of ln f.
// No violinist plays a note the same way twice. The same note, repeated: overtones differ by 4 dB in solo playing
// and by 2 to 3 dB between the takes of the samples, the pitch by 7 cents (fit/lifelike.py).
// Within a note the colour shifts by 2.5 to 5.8 dB from its first half to its second with every player (fit/many.py).
// Here: colour (dB), its drift within a note (dB), pitch (semitones), how far quick strokes ease off after the crest, pitch drift,
// how much a stroke swells or dies away as it is drawn (neper).
const LIFE: StaticArray<f64> = [3.0, 7.0, 0.055, 0.25, 0.05, 0.24];
export function labLife(i: i32, v: f64): void { LIFE[i] = v; }
const HUEMAX: f64 = 0.75; // no overtone louder than 6.5 dB above its place: about one note in a hundred used to jump out
let hueDepth: f64 = 1.0;
// The bridge of a violin favours the overtones around 2 to 3 kHz. Played louder they grow faster than the tone itself (8 dB from
// pianissimo to fortissimo at 1.2 to 3.5 kHz, 12 dB above), through a long note they open up, and they shimmer with the vibrato: that is
// what sings, or cries (fit/bright.py, fit/many.py). Gain at the top of the hill: middle, by loudness, by vibrato; air above 7 kHz.
const HILL: StaticArray<f64> = [0.62, 1.0, 0.35, 1.2];
const HILL_BY: StaticArray<f64> = [0.75, 0.85, 1.0, 1.05];
const HILL_HZ: StaticArray<f64> = [2300.0, 2300.0, 2300.0, 2000.0];
let cry: f64 = 1.0; // 0: none (a section, another instrument); set by the Brilliance knob
export function labHill(i: i32, v: f64): void { HILL[i] = v; }
// an instrument whose low strings are too bright there: taken away instead (strings C G D A of the cello alone)
let hillCut: bool = false;
const CUT: StaticArray<f64> = [-0.5, -0.4, -0.35, -0.5];
function hill(st: Str): void {
  // quick notes have it at once, and it grows towards the end of the stroke: a tone that only darkens sounds struck (fit/shape.py)
  const open = lerp(1.5, 1.0, st.pace) + lerp(0.4, 0.12, st.pace) * smooth((st.t - 0.05) / lerp(0.2, 0.6, st.pace));
  const k = (HILL[0] + HILL[1] * (st.dynNow - 0.6)) * open + HILL[2] * clamp(st.bend * 5.0, -1.0, 1.0);
  if (hillCut) { st.hillT = st.two ? 0.0 : unchecked(CUT[st.idx]); return; }
  st.hillT = labRecorded || st.two ? 0.0 : cry * unchecked(HILL_BY[st.idx]) * clamp(k, -0.2, 1.6);
}
function newHue(st: Str): void {
  const on = labRecorded || st.two ? 0.0 : 0.1151 * Math.min(1.6, uVary) * hueDepth;
  const low = lerp(-0.25, -1.4, st.pace); // nor far below it in a quick note, which would be lost
  const c = on * LIFE[0], d = on * LIFE[1], e0 = c * c, e1 = c * c + d * d;
  for (let m = 0; m < MAXM; m++) {
    const g = m == 0 ? 0.5 : m < 6 && hueDepth < 1.0 ? 0.5 : 1.0, x = 1.67 * g * chance() * c, y = x + 1.67 * g * chance() * d;
    st.hue[m] = Math.exp(clamp(x - g * g * e0, low, HUEMAX * hueDepth)); st.hue0[m] = st.hue[m]; st.hueT[m] = Math.exp(clamp(y - g * g * e1, low, HUEMAX * hueDepth)); // as loud on average as without
  }
}
// in a long note the colour goes on wandering, around the note's own
function turnHue(st: Str): void {
  const c = 0.1151 * Math.min(1.6, uVary) * 0.35 * LIFE[1] * hueDepth;
  for (let m = 0; m < MAXM; m++) { const g = m == 0 ? 0.5 : m < 6 && hueDepth < 1.0 ? 0.5 : 1.0; st.hueT[m] = Math.min(Math.exp(HUEMAX * hueDepth), st.hue0[m] * Math.exp(1.67 * g * chance() * c - g * g * c * c)); }
}
const SWAY: StaticArray<f64> = [6.5, 3.6];
let swayQ: f64 = 50.0;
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
  const x = 2.0 * Math.PI * swayQ * 0.05776 * st.bend, depth = labRecorded ? 0.0 : 0.1151 * SWAY[player];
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

// Recompute the modes of a string for its current pitch and damping.
function tune(st: Str, f0: f64): void {
  st.tunedHz = f0; st.tunedRel = st.tRel > 0.0; st.tunedBeta = st.beta;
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
    const sigma = d0 + d1 * khz + d2 * khz * khz;
    const r = Math.exp(-sigma * dt);
    const w = 2.0 * Math.PI * fm * dt;
    unchecked(st.c[n] = r * Math.cos(w));
    unchecked(st.s[n] = r * Math.sin(w));
    if (st.two) {
      const r2 = Math.exp(-sigma * G(style, G_FAST) * dt);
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
  if (st.tail == 0) for (let m = n; m < st.n; m++) { unchecked(st.a2[m] = 0); unchecked(st.v2[m] = 0); }
  st.n = n;
  st.gsum = gsum * st.k;
  // torsion: multiples of about 5 times the string's pitch, heavily damped
  let nt = 0, gt = 0.0;
  st.kt = dt / (mass * 2.2);
  for (let m = 1; m <= MAXT; m++) {
    const fm = <f64>m * f0 * 5.2;
    if (fm > nyq) break;
    const r = Math.exp(-(Math.PI * fm / 40.0) * dt);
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

// evens out the notes the body makes much louder or softer than the rest (dB, bowed notes)
let evenOwn: bool = false; // an instrument with a table of its own, from its lowest note up (ensemble.ts)
const EVEN_OWN: StaticArray<f64> = new StaticArray<f64>(50);
function evenDb(sounding: f64): f64 {
  if (evenOwn) {
    const x = clamp(sounding - lowest, 0.0, 48.0), i = <i32>x;
    return lerp(unchecked(EVEN_OWN[i]), unchecked(EVEN_OWN[i + 1]), x - <f64>i);
  }
  const x = clamp(sounding + evenShift - 55.0, 0.0, 45.0);
  const i = min(44, <i32>x);
  return lerp(unchecked(EVEN[player * 46 + i]), unchecked(EVEN[player * 46 + i + 1]), x - <f64>i);
}

function midiHz(m: f64): f64 { return 440.0 * Math.pow(2.0, (m - 69.0) / 12.0); }

// Speed, force, contact point and noise from the style and the dynamic (0..1).
function setBow(st: Str): void {
  const s = st.style, d = st.dynNow;
  const v = Math.exp(lerp(Math.log(G(s, G_V0)), Math.log(G(s, G_V1)), d)) * uSpeed * st.push;
  const beta = clamp(Math.exp(lerp(Math.log(G(s, G_B0)), Math.log(G(s, G_B1)), d)) * uPos * st.lean, 0.02, 0.3);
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
  st.force = soft ? uPress * LIGHT[0] * (1.0 - LIGHT[1] * (1.0 - st.pace)) : uPress;
  st.fnT = fmax * clamp(p * st.force, 0.02, 2.5);
  st.noiseAmp = lerp(G(s, G_N0), G(s, G_N1), d) * uNoise * (labRecorded || s == S_PONT ? 1.0 : TAME[player]); // ponticello lives on its friction noise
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
const ARC_ON: f64 = 0.15;
const ARC: StaticArray<f64> = [2.6, 0.44]; // depth in dB, place of the crest
export function labArc(a: f64, c: f64): void { ARC[0] = a; ARC[1] = c; }
function newArc(st: Str): void {
  st.swL = clamp(lastGap, 0.08, 0.9); st.swT = 0;
  st.swA = labRecorded || st.two ? 0.0 : uSwing * ARC[0] * clamp(1.0 + 0.5 * chance(), 0.4, 1.4) * smooth((st.swL - 0.08) / 0.2) * (1.0 + 0.35 * smooth((st.swL - 0.3) / 0.4));
  st.swC = clamp(ARC[1] + 0.2 * chance(), 0.25, 0.75);
}
function swing(st: Str, h: f64): void {
  st.swT += h;
  let g = 0.0;
  if (st.swA > 0.0) {
    const u = st.swT / st.swL; // it starts firmly (the bow getting up to speed is soft enough), crests and gives way
    g = u < st.swC ? lerp(-ARC_ON * st.swA, st.swA, smooth(u / st.swC)) : lerp(st.swA, -st.swA, smooth((u - st.swC) / (1.0 - st.swC)));
    if (u > 1.0) g += st.swA * smooth((u - 1.0) / 1.2);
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
let handDepth: f64 = 1.0, handRate: f64 = 1.0; // of the family: a cellist's is narrower and slower
const HAND: StaticArray<f64> = [11.5, 5.2, 0.24, 0.4]; // cents to either side (the string follows about two thirds of it). The soloists have 15 and 6.6 a second: too much to the user's ear, per second, spread from note to note, how often a long note at an open string's pitch is played open
export function labHand(a: f64, r: f64, s: f64, o: f64): void { HAND[0] = a; HAND[1] = r; HAND[2] = s; HAND[3] = o; }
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
  if (0.5 + 0.5 * rnd() < uVary * lerp(0.24, 0.05, settled)) a *= 0.2; // left plain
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

function startNote(st: Str, id: i32, midi: f64, dyn: f64, style: i32, harmonic: i32, slur: bool): void {
  const wasStyle = st.style;
  // the key before is still down on this string and the finger moves: the same bow stroke goes on. If it was let go,
  // or the same note comes again, that is a new stroke: the bow turns round and the tone dips between the two.
  const ringing = st.active && st.held && !isPlucked(wasStyle) && wasStyle != S_BATT && Math.abs(midi - st.midi) > 0.5;
  st.id = id; st.held = true; st.style = style; st.dyn = dyn; st.harmonic = harmonic;
  st.quiet = 0; st.tRel = -1.0; st.lasted = 0; st.hurry = false; st.damp = false; st.wish = natural(midi);
  for (let i = 0; i < 4; i++) { const o = strings[i]; if (o != st && o.active && o.tRel >= 0.0 && o.tRel < 0.15) moveOn(o, st); }
  if (slur && st.active && wasStyle == style && !isPlucked(style)) {
    if (now - lastOn > 0.03 && now - lastOn < 1.2) lastGap = now - lastOn;
    hand(st, midi, dyn, midi - st.midi, lastGap, false);
    st.midi = midi;
    const dist = midi - st.cur;
    st.env = Math.min(st.env, 0.62); // the finger comes down: the tone gives way for a moment
    st.tauB = 0.025;
    lastPace = clamp((now - lastOn) / 0.3, 0.2, 1.0); lastOn = now; lastRest = 0.0;
    st.glide = Math.abs(dist) / Math.max(1.0, slideTime * sr * <f64>over / <f64>CTRL);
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
    lastOn = now;
  }
  const human = labRecorded ? 0.0 : uVary;
  st.pace = clamp((lastPace - 0.2) / 0.6, 0.0, 1.0);
  st.push = Math.exp(0.07 * human * chance());
  st.lean = Math.exp(0.12 * human * chance());
  st.offset = 1.67 * LIFE[2] * human * chance() * (isOpen(st, midi) ? 0.0 : 1.0); // an open string is where it was tuned
  st.slide = 1.67 * LIFE[4] * human * chance() * (isOpen(st, midi) ? 0.0 : 1.0);
  st.slide = clamp(st.offset + st.slide, -0.08, 0.08) - st.offset;
  // (what comes and goes is on average quieter: the first factor makes up for it)
  st.scoop = 0.2 * human * Math.abs(chance()) * lerp(0.4, 1.0, lastRest) * lastPace;
  st.scr = (1.0 + 0.2 * Math.min(1.0, human)) * Math.exp(0.6 * human * chance());
  st.colour = Math.exp(0.6 * human * chance());
  // a quick stroke crests and gives way before the next; a long one is carried on
  st.ease = human * LIFE[3] * clamp(1.0 + chance(), 0.2, 2.0) * clamp(1.6 - lastPace, 0.6, 1.0);
  st.easeT = 0.3 * lastPace;
  st.arc = human * LIFE[5] * clamp(1.67 * chance() - 0.25, -1.7, 0.7) * lerp(0.4, 1.0, st.pace); // quick notes have no time for it
  st.bite = labRecorded ? 0.0 : uBite * lerp(uLater, 1.0, lastRest) * Math.exp(1.0 * human * chance());
  st.biteLp = 0.022 * Math.exp(0.4 * human * chance()) * (0.5 + 0.5 * lastPace);
  st.tail = 0;
  if (st.active && !isPlucked(style) && style != S_BATT && !labRecorded) {
    // hand the old vibration over to the second plane, where it dies in some 25 ms
    const r = Math.exp((ringing ? -40.0 : lerp(-220.0, -185.0, (1.0 - lastRest) * smooth((lastPace - 0.3) / 0.25))) * dt);
    for (let m = 0; m < st.n; m++) {
      const g = st.w[m]; // as loud as it was sounding
      st.a2[m] = g * st.a[m] + (st.two ? st.a2[m] : 0.0); st.v2[m] = g * st.v[m] + (st.two ? st.v2[m] : 0.0);
      st.c2[m] = st.c[m] * r; st.s2[m] = st.s[m] * r;
      st.a[m] = 0; st.v[m] = 0;
    }
    st.tn = st.n;
    st.tail = <i32>(0.2 / dt);
  }
  st.active = true;
  st.dynNow = dyn;
  const fresh = st.tail == 0;
  st.midi = midi; st.cur = midi; st.glide = 0; st.bent = 0;
  sway(st, true);
  st.soft = labRecorded ? 0.0 : (1.0 - lastRest) * smooth((lastPace - 0.3) / 0.25);
  hand(st, midi, dyn, midi - lastMidi, lastRest > 0.5 ? Math.max(0.4, lastGap) : lastGap, lastRest > 0.5); lastMidi = midi;
  st.t = 0; st.vibPhase = labRecorded ? 0.0 : 2.0 * Math.PI * rnd(); st.trillPhase = 0; st.vibDrift = 0; st.temp = 0;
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
    st.vb = st.vbT * st.env * st.dir;
    st.fn_ = st.fnT * st.env;
    // these two settle below the ideal motion (measured, alike at every pitch): start them where they will be
    const settled = style == S_PONT ? 0.1 : style == S_TREM ? 0.65 : 1.0;
    helmholtz(st, st.vb * settled);
  }
}

// Put the string into the motion it settles to under the bow (Helmholtz: one corner running round it,
// the bow holding it for most of each period), so that the tone is there at once, without the run-up.
// Taken at the middle of the sticking phase, where displacement is zero and nothing jumps.
function helmholtz(st: Str, vb: f64): void {
  const k = -2.0 * vb / (Math.PI * st.be);
  for (let m = 0; m < st.n; m++) {
    st.a[m] = 0.0;
    st.v[m] = k / <f64>(m + 1) * (m & 1 ? 1.0 : -1.0);
  }
}

function release(st: Str): void {
  if (!st.held) return;
  st.held = false;
  lastOff = now;
  if (st.tRel < 0.0) {
    st.tRel = 0.0; st.lasted = st.t;
    for (let i = 0; i < 4; i++) if (strings[i] != st && strings[i].held && strings[i].t < st.t - 0.04) moveOn(st, strings[i]); // (the other note of a chord is no next note)
  }
}

// One control step: envelopes, vibrato, pitch.
function control(st: Str): void {
  const s = st.style;
  const h = <f64>CTRL * dt;
  st.t += h;
  const releasing = st.tRel >= 0.0;
  if (releasing) st.tRel += h; else swing(st, h);

  // seamless dynamics: the bow moves to a new dynamic in about a twentieth of a second
  if (Math.abs(st.dyn - st.dynNow) > 1e-4) {
    st.dynNow += (st.dyn - st.dynNow) * clamp(h / 0.05, 0.0, 1.0);
    if (!isPlucked(s) && s != S_BATT) setBow(st);
  }

  if (st.glide > 0.0) {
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
      st.env += (1.0 - st.env) * (1.0 - Math.exp(-h / Math.max(0.0015, st.tauB)));
      // a low string would lag many periods behind the bow and quick notes be over before they are heard
      st.grow = Math.pow(st.env / was, 1.0 / <f64>CTRL);
      // the hand presses a little too much for the slow bow at first: that is the scratch in the start
      fT *= st.env * (1.0 + 0.1 * st.bite * Math.exp(-st.t / st.biteLp));
    }
    vT *= st.env;
    if (!labRecorded) {
      // no arm draws a perfectly even stroke: speed and weight wander together
      st.arm += (rnd() * 6.0 - st.arm) * clamp(h * 2.0, 0.0, 1.0);
      st.armQ += (rnd() * 3.0 - st.armQ) * clamp(h * 12.0, 0.0, 1.0);
      const w = Math.exp(uVary * clamp(DRIFT * st.arm + DRIFTQ * st.armQ, -0.55, 0.4));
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
    // smooth what the arm does
    st.jit += (rnd() * 6.0 - st.jit) * clamp(h * 14.0, 0.0, 1.0);
    const j = G(s, G_JIT) * st.jit;
    const slew = clamp(h / 0.004, 0.0, 1.0);
    st.vb += (vT * st.dir * (1.0 + j) - st.vb) * slew;
    st.fn_ += (fT * (1.0 + 0.6 * j) - st.fn_) * slew;
    // the scratch comes and goes: grains of rosin, a hand that is never quite still
    st.wanA += (rnd() * 2.2 - st.wanA) * clamp(h * 5.0, 0.0, 1.0);
    st.wanB += (rnd() * 1.6 - st.wanB) * clamp(h * 40.0, 0.0, 1.0);
    const loose = labRecorded ? 1.0 : Math.exp(uVary * clamp(4.0 * st.wanA + 2.0 * st.wanB, -2.2, 0.7));
    st.grain = labRecorded ? 1.0 : Math.min(3.0, st.scr * loose);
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
  st.vibPhase += h * rate * (1.0 + 0.12 * st.vibDrift) * 2.0 * Math.PI;
  // the finger lands a little under the note and slides into it, most on a first note
  const scoop = labRecorded ? 0.0 : st.scoop * Math.exp(-st.t / 0.035);
  st.bend = 0.01 * depth * grow * (1.0 + 0.2 * st.vibDrift) * Math.sin(st.vibPhase);
  let pitch = st.cur + st.offset - scoop + st.bend;
  if (!labRecorded) pitch += st.slide * (1.0 - Math.exp(-st.t / (0.05 + 0.15 * st.pace)));
  pitch += 0.015 * G(s, G_JIT) * 4.0 * st.jit;
  if (s == S_TRILL) {
    st.trillPhase += h * G(s, G_RATE);
    pitch += 1.0 + Math.tanh(6.0 * Math.sin(2.0 * Math.PI * st.trillPhase)); // up to a whole tone above
  }
  st.target = midiHz(pitch);
  const hz = st.target * st.fix;
  if (Math.abs(hz - st.tunedHz) > st.tunedHz * 1e-4 || (st.tRel > 0.0) != st.tunedRel || Math.abs(st.beta - st.tunedBeta) > 0.002) tune(st, hz);
}

// Run one string for n steps of dt, adding the force on the bridge to out (every over-th step).
function runString(st: Str, out: StaticArray<f64>, frames: i32): void {
  let phase = 0, frame = 0;
  const total = frames * over;
  const a = st.a, v = st.v, c = st.c, s = st.s, ph = st.ph;
  const a2 = st.a2, v2 = st.v2, c2 = st.c2, s2 = st.s2;
  const ta = st.ta, tv = st.tv, tc = st.tc, ts = st.ts, tph = st.tph;
  const w = st.w;
  const noiseF = G(st.style, G_NOISEF);
  let trimDb = lerp(G(st.style, G_L0), G(st.style, G_L1), st.dynNow);
  if (!isPlucked(st.style) && st.style != S_BATT) trimDb += evenDb(st.cur + 12.0 * Math.log2(<f64>st.harmonic));
  const amp = Math.pow(10.0, trimDb / 20.0) * st.z;
  const lp = clamp(2.0 * Math.PI * noiseF * dt, 0.001, 1.0);
  const hairLp = 1.0 - Math.exp(-2.0 * Math.PI * clamp(6500.0 * st.colour, 1500.0, 16000.0) / sr);
  const shelfK = 1.0 - Math.exp(-2.0 * Math.PI * 3000.0 / sr), treble = unchecked(TREBLE[player * 4 + st.idx]);
  const pressK = 1.0 - Math.exp(-2.0 * Math.PI * roundHz / sr);
  const round = labRecorded || st.two ? 1.0 : clamp(Math.pow(st.force, unchecked(ROUND[player * 4 + st.idx])), evenOwn ? 0.12 : 0.3, 1.7);
  let peak = 0.0, bright = round;
  const quiet = 0.68 * Math.min(2.0, cry);
  const hg = Math.tan(Math.PI * unchecked(HILL_HZ[st.idx]) / sr), hq = 1.5, ha = 1.0 / (1.0 + hg * (hg + hq)), airK = 1.0 - Math.exp(-2.0 * Math.PI * 7000.0 / sr);
  for (let i = 0; i < total; i++) {
    if ((i & (CTRL - 1)) == 0) {
      control(st);
      // the overtones come with the bow's speed, they are not there before the tone (thirteen players, fit/starts.py)
      if (!labRecorded && !st.two) bright = round * lerp(0.4 - 0.04 * st.soft, 1.0, smooth(st.t / (0.045 + 0.01 * st.soft)));
      if (!st.two) sway(st, false);
      hill(st);
    }
    const n = st.n, nt = st.nt, grow = labRecorded ? 1.0 : st.grow;
    // free motion of all modes, and the string speed under the bow
    let vh = 0.0, br = 0.0;
    for (let m = 0; m < n; m++) {
      const am = unchecked(a[m]), vm = unchecked(v[m]), cm = unchecked(c[m]), sm = unchecked(s[m]);
      const an = (cm * am + sm * vm) * grow;
      const vn = (cm * vm - sm * am) * grow;
      unchecked(a[m] = an);
      unchecked(v[m] = vn);
      vh += unchecked(ph[m]) * vn;
      br += an * unchecked(w[m]);
    }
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
    const fn = st.fn_;
    if (fn > 1e-6) {
      st.noise += (rnd() - st.noise) * lp;
      const vb = st.vb;
      // the speed that counts is the mean of before and after this step's force
      const gg = 0.5 * (st.gsum + st.gt);
      const rel = vh + tvh - vb;
      // rosin: friction coefficient falls as the contact warms up from slipping
      const mu = (st.muD + (st.muS - st.muD) / (1.0 + st.temp)) * (1.0 + st.noiseAmp * st.grain * st.noise * 2.0);
      const lim = Math.max(0.0, mu) * fn;
      f = -rel / gg;
      let slip = 0.0;
      if (f > lim) { f = lim; slip = Math.abs(rel + gg * f); }
      else if (f < -lim) { f = -lim; slip = Math.abs(rel + gg * f); }
      const heat = slip / (Math.abs(vb) + 0.02) * 6.0;
      st.temp += (heat - st.temp) * clamp(dt / st.tau, 0.0, 1.0);
      st.clock += dt;
      // in a clean cycle the hair holds the string for most of the period, then lets go once
      const f1 = st.target * <f64>st.harmonic;
      // only a slip faster than the bow is the string letting go; smaller creep is part of sticking
      const gone = slip > 1.5 * Math.abs(vb);
      if (gone && !st.slipping) st.slips++;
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

    if (f != 0.0) {
      const kf = st.k * f;
      for (let m = 0; m < n; m++) unchecked(v[m] += kf * ph[m]);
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
      st.shelf += (raw - st.shelf) * shelfK;
      const z = st.shelf + (raw - st.shelf) * treble;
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
let woodQ: f64 = 60.0, woodMix: f64 = 0.9;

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
