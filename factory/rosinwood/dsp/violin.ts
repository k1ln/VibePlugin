// ---- Rosinwood: a physically modelled violin ---------------------------------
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
  rise: f64 = 1.0; riseK: f64 = 1.0;
  n: i32 = 0;
  nt: i32 = 0;
  idx: i32 = 0;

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
  stuck: f64 = 0;
  target: f64 = 440;
  bent: f64 = 0;
  harmonic: i32 = 1;   // >1: light finger at 1/harmonic of the sounding string
  t: f64 = 0;          // seconds since note start
  tRel: f64 = -1;      // seconds since release began, -1 while playing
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

  // pluck / strike
  pLeft: i32 = 0; pLen: i32 = 1; pAmp: f64 = 0; click: f64 = 0;
  thLeft: i32 = 0; thLen: i32 = 1; thAmp: f64 = 0;
  bounce: i32 = 0; bounceAt: f64 = -1; gap: f64 = 0.08;

  reset(): void {
    this.a.fill(0); this.v.fill(0); this.ta.fill(0); this.tv.fill(0); this.a2.fill(0); this.v2.fill(0);
    this.temp = 0; this.noise = 0; this.jit = 0; this.vb = 0; this.fn_ = 0;
  }
}

const strings: Str[] = [];
// one set of gestures per violin (each recorded player) and style
const gest: StaticArray<f64> = new StaticArray<f64>(2 * NSTYLE * NG);
let player: i32 = 0;
@inline function G(style: i32, i: i32): f64 { return unchecked(gest[(player * NSTYLE + style) * NG + i]); }

let sr: f64 = 44100;
let over: i32 = 2;
let dt: f64 = 1.0 / 88200.0;

// user controls, already turned into factors by the plugin part
let uPress: f64 = 1.0, uPos: f64 = 1.0, uSpeed: f64 = 1.0, uNoise: f64 = 1.0, uAttack: f64 = 1.0, uRelease: f64 = 1.0;
let uVibDepth: f64 = 1.0, uVibRate: f64 = 1.0, uBright: f64 = 0.0;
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
  if (st.tRel > 0.0) d0 += 9.0 / Math.max(0.05, G(style, G_REL) * uRelease * 6.0);
  const nyq = Math.min(17500.0, sr * 0.45);
  let n = 0, gsum = 0.0;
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
  for (let m = n; m < st.n; m++) { unchecked(st.a[m] = 0); unchecked(st.v[m] = 0); unchecked(st.a2[m] = 0); unchecked(st.v2[m] = 0); }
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

function midiHz(m: f64): f64 { return 440.0 * Math.pow(2.0, (m - 69.0) / 12.0); }

// Speed, force, contact point and noise from the style and the dynamic (0..1).
function setBow(st: Str): void {
  const s = st.style, d = st.dynNow;
  const v = Math.exp(lerp(Math.log(G(s, G_V0)), Math.log(G(s, G_V1)), d)) * uSpeed;
  const beta = clamp(Math.exp(lerp(Math.log(G(s, G_B0)), Math.log(G(s, G_B1)), d)) * uPos, 0.02, 0.3);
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
  st.fnT = fmax * clamp(p * uPress, 0.02, 2.5);
  st.noiseAmp = lerp(G(s, G_N0), G(s, G_N1), d) * uNoise;
}

function isPlucked(s: i32): bool { return s == S_PIZZ || s == S_SNAP; }

// Start (or slur into) a note on a string.
function startNote(st: Str, id: i32, midi: f64, dyn: f64, style: i32, harmonic: i32, slur: bool): void {
  const wasStyle = st.style;
  st.id = id; st.held = true; st.style = style; st.dyn = dyn; st.harmonic = harmonic;
  st.quiet = 0; st.tRel = -1.0;
  if (slur && st.active && wasStyle == style && !isPlucked(style)) {
    st.midi = midi;
    const dist = midi - st.cur;
    st.glide = Math.abs(dist) / Math.max(1.0, 0.035 * sr * <f64>over / <f64>CTRL);
    setBow(st);
    return;
  }
  st.active = true;
  st.dynNow = dyn;
  st.midi = midi; st.cur = midi; st.glide = 0; st.bent = 0;
  st.t = 0; st.vibPhase = 0; st.trillPhase = 0; st.vibDrift = 0; st.temp = 0;
  st.pLeft = 0; st.bounce = 0; st.bounceAt = -1.0; st.click = 0;
  // the knock that goes into the wood itself when a string is plucked, struck or bitten by the bow
  st.thLen = <i32>(0.005 * sr) + 1; st.thLeft = st.thLen;
  st.thAmp = G(style, G_THUMP) * (0.15 + 1.6 * dyn * dyn);
  st.two = isPlucked(style) || style == S_BATT;
  st.a2.fill(0); st.v2.fill(0);
  st.rise = 1.0;
  if (st.two) { st.rise = 0.0; st.riseK = 1.0 - Math.exp(-1.0 / (Math.max(0.0003, G(style, G_A0) * 0.1) * sr)); }
  setBow(st);
  // a player leans slightly sharp into the bow, knowing the string will sag
  const sag = 28.0 * clamp(lerp(G(style, G_P0), G(style, G_P1), dyn) * uPress / 0.5, 0.0, 1.5) * Math.pow(G(style, G_TAU) / 0.2, 0.3);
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
  } else {
    // bow lands: speed starts from nothing, force from the accent
    st.vb = 0;
    st.fn_ = st.fnT * G(style, G_ACC) * 0.5;
    st.dir = -st.dir;
  }
}

function release(st: Str): void {
  if (!st.held) return;
  st.held = false;
  if (st.tRel < 0.0) {
    st.tRel = 0.0;
  }
}

// One control step: envelopes, vibrato, pitch.
function control(st: Str): void {
  const s = st.style;
  const h = <f64>CTRL * dt;
  st.t += h;
  const releasing = st.tRel >= 0.0;
  if (releasing) st.tRel += h;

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
  const attack = Math.max(0.002, lerp(G(s, G_A0), G(s, G_A1), st.dynNow) * uAttack);
  let vT = st.vbT, fT = st.fnT;
  const bowed = !isPlucked(s) && s != S_BATT;
  if (bowed) {
    const ramp = clamp(st.t / attack, 0.0, 1.0);
    const env = ramp * ramp * (3.0 - 2.0 * ramp);
    const acc = 1.0 + (G(s, G_ACC) - 1.0) * Math.exp(-st.t / (attack * 0.8 + 0.01));
    vT *= env;
    fT *= acc * (0.35 + 0.65 * env);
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
      const rel = Math.max(0.01, G(s, G_REL) * uRelease);
      const u = st.tRel / rel;
      vT *= Math.max(0.0, 1.0 - u);
      fT *= Math.max(0.0, 1.0 - 0.8 * u);
      if (u > 1.0) fT = 0;
    }
    // smooth what the arm does
    st.jit += (rnd() * 6.0 - st.jit) * clamp(h * 14.0, 0.0, 1.0);
    const j = G(s, G_JIT) * st.jit;
    const slew = clamp(h / 0.004, 0.0, 1.0);
    st.vb += (vT * st.dir * (1.0 + j) - st.vb) * slew;
    st.fn_ += (fT * (1.0 + 0.6 * j) - st.fn_) * slew;
  } else {
    st.vb = 0; st.fn_ = 0;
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
  let depth = labDepth >= 0.0 ? labDepth : G(s, G_VDEPTH) * uVibDepth;
  const rate = labDepth >= 0.0 ? labRate : G(s, G_VRATE) * uVibRate;
  const delay = labDelay >= 0.0 ? labDelay : G(s, G_VDELAY);
  st.vibDrift += (rnd() - st.vibDrift * 0.5) * clamp(h * 6.0, 0.0, 1.0);
  const grow = clamp((st.t - delay) / 0.35, 0.0, 1.0);
  st.vibPhase += h * rate * (1.0 + 0.12 * st.vibDrift) * 2.0 * Math.PI;
  let pitch = st.cur + 0.01 * depth * grow * (1.0 + 0.2 * st.vibDrift) * Math.sin(st.vibPhase);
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
  const noiseF = G(st.style, G_NOISEF);
  const trimDb = lerp(G(st.style, G_L0), G(st.style, G_L1), st.dynNow);
  const amp = Math.pow(10.0, trimDb / 20.0) * st.z;
  const lp = clamp(2.0 * Math.PI * noiseF * dt, 0.001, 1.0);
  let peak = 0.0;
  for (let i = 0; i < total; i++) {
    if ((i & (CTRL - 1)) == 0) control(st);
    const n = st.n, nt = st.nt;
    // free motion of all modes, and the string speed under the bow
    let vh = 0.0, br = 0.0;
    for (let m = 0; m < n; m++) {
      const am = unchecked(a[m]), vm = unchecked(v[m]), cm = unchecked(c[m]), sm = unchecked(s[m]);
      const an = cm * am + sm * vm;
      const vn = cm * vm - sm * am;
      unchecked(a[m] = an);
      unchecked(v[m] = vn);
      vh += unchecked(ph[m]) * vn;
      br += an;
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
      const mu = (st.muD + (st.muS - st.muD) / (1.0 + st.temp)) * (1.0 + st.noiseAmp * st.noise * 2.0);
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
      st.slipNoise = slip > 0.0 ? st.noiseAmp * rnd() * fn : 0.0;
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
      st.rise += (1.0 - st.rise) * st.riseK;
      const y = amp * st.rise * (br + knock + st.slipNoise * 0.12 / st.z);
      unchecked(out[frame] += y);
      const ay = Math.abs(y);
      if (ay > peak) peak = ay;
      frame++;
    }
  }
  if (!st.held && peak < 2e-5 * amp / st.z) {
    st.quiet += frames;
    if (<f64>st.quiet > 0.1 * sr) { st.active = false; st.reset(); }
  } else st.quiet = 0;
  st.age += <f64>frames;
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

// layout of one body in BODY: highpass Hz, highpass Q, lowpass Hz, lowpass Q, then NPEAK x (Hz, dB, Q)
const bodyNow: StaticArray<f64> = new StaticArray<f64>(4 + NPEAK * 3);
const bodyEq: Biquad[] = [];

function designBody(shift: f64): void {
  bodyEq[0].highpass(unchecked(bodyNow[0]) * shift, unchecked(bodyNow[1]));
  bodyEq[1].lowpass(unchecked(bodyNow[2]), unchecked(bodyNow[3]));
  for (let i = 0; i < NPEAK; i++) {
    bodyEq[2 + i].peak(unchecked(bodyNow[4 + i * 3]) * shift, unchecked(bodyNow[5 + i * 3]), unchecked(bodyNow[6 + i * 3]));
  }
}
