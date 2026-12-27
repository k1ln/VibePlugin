// ---- the engine: notes to voices, voices to the hall -----------------------
// Uses the tables build.mjs generates: N_INST, ORCHESTRA, I_* (per instrument), A_* (per algorithm),
// C_* (per algorithm class), CAL_* (measured tuning and level), P_* (parameter slots), makeVoice().

const MAX_FRAMES: i32 = 8192;
const BLOCK: i32 = 32;
const MAX_ACTIVE: i32 = 64;

const inBuf = new StaticArray<f32>(MAX_FRAMES * 2);
const outBuf = new StaticArray<f32>(MAX_FRAMES * 2);
const params = new StaticArray<f32>(64);
const display = new StaticArray<f32>(16);
const mono = new StaticArray<f64>(BLOCK);
const mixL = new StaticArray<f64>(BLOCK);
const mixR = new StaticArray<f64>(BLOCK);
const send = new StaticArray<f64>(BLOCK);

// per voice state the models do not need to know about
class Slot {
  voice: Voice; lp: f64 = 0.0; lpK: f64 = 1.0; off: f64 = 0.0; fade: f64 = 1.0; note: f64 = 60.0;
  cal: f64 = 0.0; amp: f64 = 1.0; algo: i32 = 0; lag: i32 = 0;
  constructor(v: Voice) { this.voice = v; }
}
const pools: Array<Array<Slot>> = new Array<Array<Slot>>(N_CLASS);
const active: Array<Slot> = new Array<Slot>(0);
let clock: f64 = 0.0;
let bend: f64 = 0.0, modWheel: f64 = 0.0, expression: f64 = 1.0, pressure: f64 = 0.0;

// ---- hall: STK FreeVerb (Jezar's Freeverb), (c) 1995-2023 Cook and Scavone (STK licence) ----
class Comb {
  buf: StaticArray<f64>; i: i32 = 0; lp: f64 = 0.0;
  constructor(n: i32) { this.buf = new StaticArray<f64>(max(1, n)); }
  @inline tick(x: f64): f64 {
    const y = unchecked(this.buf[this.i]);
    this.lp = y * 0.75 + this.lp * 0.25;
    if (Math.abs(this.lp) < 1e-18) this.lp = 0.0;
    unchecked(this.buf[this.i] = x + this.lp * 0.86);
    if (++this.i >= this.buf.length) this.i = 0;
    return y;
  }
}
class AllPass {
  buf: StaticArray<f64>; i: i32 = 0;
  constructor(n: i32) { this.buf = new StaticArray<f64>(max(1, n)); }
  @inline tick(x: f64): f64 {
    const y = unchecked(this.buf[this.i]);
    unchecked(this.buf[this.i] = x + y * 0.5);
    if (++this.i >= this.buf.length) this.i = 0;
    return y - x;
  }
}
const COMB: StaticArray<i32> = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
const PASS: StaticArray<i32> = [556, 441, 341, 225];
class Side {
  c: StaticArray<Comb> = new StaticArray<Comb>(8); a: StaticArray<AllPass> = new StaticArray<AllPass>(4);
  constructor(spread: i32) {
    for (let i = 0; i < 8; i++) this.c[i] = new Comb(<i32>(<f64>(COMB[i] + spread) * SR / 44100.0));
    for (let i = 0; i < 4; i++) this.a[i] = new AllPass(<i32>(<f64>(PASS[i] + spread) * SR / 44100.0));
  }
  tick(x: f64): f64 {
    let y = 0.0;
    for (let i = 0; i < 8; i++) y += unchecked(this.c[i]).tick(x);
    for (let i = 0; i < 4; i++) y = unchecked(this.a[i]).tick(y);
    return y;
  }
}
let hallL: Side | null = null;
let hallR: Side | null = null;
let pre: Delay | null = null;
let tail: i32 = 0;

// ---- parameters ------------------------------------------------------------
@inline function par(i: i32): f64 { return <f64>unchecked(params[i]); }
@inline function parOr(i: i32, v: f64): f64 { return i < 0 ? v : par(i); }

export function init(sr: f32, maxFrames: i32, channels: i32): void {
  SR = <f64>sr;
  noiseSeed = 0x1234567;
  clock = 0.0; bend = 0.0; modWheel = 0.0; expression = 1.0; pressure = 0.0; tail = 0;
  for (let i = 0; i < N_CLASS; i++) pools[i] = new Array<Slot>(0);
  active.length = 0;
  hallL = new Side(0); hallR = new Side(23);
  pre = new Delay(<i32>(SR * 0.05)); pre!.set(SR * 0.022);
  setDefaults();
}
export function getInputPtr(): usize { return changetype<usize>(inBuf); }
export function getOutputPtr(): usize { return changetype<usize>(outBuf); }
export function getParamsPtr(): usize { return changetype<usize>(params); }
export function getDisplayPtr(): usize { return changetype<usize>(display); }
export function getNumParams(): i32 { return N_PARAMS; }

// ---- voices ------------------------------------------------------------------
function algoOf(inst: i32): i32 {
  const count = I_ALGOS[inst];
  const chosen = P_ALGO[inst] < 0 ? 0 : <i32>(par(P_ALGO[inst]) + 0.5);
  return I_ALGO[inst] + max(0, min(count - 1, chosen));
}

// make sure the voices of a slow-to-build algorithm exist before the first note
function prepare(): void {
  if (ORCHESTRA) {
    for (let i = 0; i < N_INST; i++) {
      const cls = A_CLS[algoOf(i)];
      if (C_HEAVY[cls] != 0) while (pools[cls].length < C_CAP[cls]) pools[cls].push(new Slot(makeVoice(cls)));
    }
  } else {
    const cls = A_CLS[algoOf(0)];
    if (C_HEAVY[cls] != 0) while (pools[cls].length < C_CAP[cls]) pools[cls].push(new Slot(makeVoice(cls)));
  }
}

function drop(at: i32): void {
  const s = active[at];
  s.voice.used = false; s.voice.held = false;
  for (let k = at + 1; k < active.length; k++) active[k - 1] = active[k];
  active.length = active.length - 1;
}

// the released and oldest voice first
function victim(cls: i32): i32 {
  let best = -1, score = -1e300;
  for (let i = 0; i < active.length; i++) {
    const v = active[i].voice;
    if (cls >= 0 && v.cls != cls) continue;
    const s = (v.held ? 0.0 : 1e12) - v.born;
    if (s > score) { score = s; best = i; }
  }
  return best;
}

function take(cls: i32): Slot {
  const pool = pools[cls];
  for (let i = 0; i < pool.length; i++) if (!pool[i].voice.used) return pool[i];
  if (pool.length < C_CAP[cls]) {
    const s = new Slot(makeVoice(cls));
    s.voice.cls = cls;
    pool.push(s);
    return s;
  }
  const at = victim(cls);
  const s = active[at];
  drop(at);
  return s;
}

function calibration(algo: i32, note: f64, table: StaticArray<f32>): f64 {
  const at = CAL_AT[algo], n = CAL_N[algo];
  if (n == 0) return table == CAL_GAIN ? 1.0 : 0.0;
  const x = clip(note - CAL_LO[algo], 0.0, <f64>(n - 1));
  const i = min(<i32>x, n - 2 < 0 ? 0 : n - 2);
  const a = <f64>table[at + i], b = n > 1 ? <f64>table[at + i + 1] : a;
  return a + (b - a) * (x - <f64>i);
}

function sound(inst: i32, id: i32, key: f64, freq: f64, vel: f64, player: i32, players: i32): void {
  const algo = algoOf(inst);
  const cls = A_CLS[algo];
  while (active.length >= MAX_ACTIVE) { const at = victim(-1); if (at < 0) break; drop(at); }
  const slot = take(cls);
  const v = slot.voice;
  v.cls = cls; v.used = true; v.held = true; v.id = id; v.inst = inst; v.key = key; v.freq = freq;
  v.vel = vel; v.dyn = dynamics(); v.born = clock; v.quiet = 0;
  v.shape = A_SHAPE[algo]; v.variant = A_VARIANT[algo];
  v.ca = parOr(P_CHAR_A, I_CA[inst]); v.cb = parOr(P_CHAR_B, I_CB[inst]);
  v.bright = ORCHESTRA ? clip(par(P_BRIGHT) + I_BRIGHT[inst] - 0.75, 0.0, 1.0) : par(P_BRIGHT);
  v.breath = ORCHESTRA ? clip(par(P_NOISE) * I_NOISE[inst], 0.0, 1.0) : par(P_NOISE);
  v.attack = ORCHESTRA ? I_ATTACK[inst] * par(P_ATTACK) : par(P_ATTACK);
  v.releaseTime = ORCHESTRA ? I_RELEASE[inst] * par(P_RELEASE) : par(P_RELEASE);
  // several players: a little apart in pitch, in time and in place
  const spread = players > 1 ? <f64>player / <f64>(players - 1) * 2.0 - 1.0 : 0.0;
  v.detune = players > 1 ? spread * 7.0 + 2.0 * noise() : 0.0;
  slot.lag = player == 0 ? 0 : <i32>((0.004 + 0.022 * Math.abs(noise())) * SR);
  const width = par(P_WIDTH);
  const pan = clip(I_PAN[inst] * width + spread * 0.25 * width + (I_KEYPAN[inst] * (key - 66.0) / 44.0) * width, -1.0, 1.0);
  v.panL = Math.cos((pan + 1.0) * Math.PI * 0.25); v.panR = Math.sin((pan + 1.0) * Math.PI * 0.25);
  v.vibPhase = noise() * 3.14; v.vibIn = 0.0;
  slot.algo = algo; slot.note = hzMidi(freq);
  slot.cal = calibration(algo, slot.note, CAL_CENTS);
  slot.amp = calibration(algo, slot.note, CAL_GAIN) / Math.sqrt(<f64>players);
  slot.lp = 0.0; slot.off = 0.0; slot.fade = 1.0;
  const cut = 350.0 * Math.pow(2.0, v.bright * 7.0) + freq * 2.0;
  slot.lpK = v.bright > 0.92 ? 1.0 : 1.0 - Math.exp(-TWO_PI * cut / SR);
  const f = freq * Math.pow(2.0, (slot.cal + v.detune) / 1200.0);
  v.lastTuned = f;
  v.start(f);
  active.push(slot);
}

@inline function dynamics(): f64 { return clip(par(P_DYN) * expression + pressure * 0.3, 0.0, 1.25); }

/** Without a part name: the strings, by range. */
function byRange(key: f64): i32 {
  return key < 36.0 ? AUTO_BASS : key < 48.0 ? AUTO_CELLO : key < 55.0 ? AUTO_VIOLA : AUTO_VIOLIN;
}

export function noteOn(id: i32, freq: f32, velocity: f32): void {
  if (velocity <= 0.0) { noteOff(id); return; }
  let inst = 0;
  // the gallery's player names the part: id = key | part << 7 | (instrument + 1) << 11
  const coded = id >>> 11;
  let key = Math.round(hzMidi(<f64>freq));
  if (ORCHESTRA) {
    if (coded > 0) key = <f64>(id & 127);
    if (coded > 0 && coded <= N_INST) inst = coded - 1;
    else {
      const chosen = <i32>(par(P_INSTRUMENT) + 0.5);
      inst = chosen > 0 ? min(N_INST, chosen) - 1 : byRange(key);
    }
  }
  const drums = I_DRUMS[inst] != 0;
  let played = key;
  if (!drums) {
    while (played < I_LO[inst]) played += 12.0;
    while (played > I_HI[inst]) played -= 12.0;
  }
  const exact = coded > 0 ? midiHz(key) : <f64>freq;
  const f = exact * Math.pow(2.0, (played - key) / 12.0) * par(P_TUNE) / 440.0;
  const vel = clip(<f64>velocity, 0.01, 1.0);
  noteOff(id);

  // legato: a sustaining instrument keeps its voices and moves to the new note
  if (P_MODE >= 0 && par(P_MODE) >= 0.5 && I_SUSTAIN[inst] != 0) {
    let moved = false;
    for (let i = 0; i < active.length; i++) {
      const s = active[i], v = s.voice;
      if (v.inst != inst || s.fade < 1.0 || s.algo != algoOf(inst)) continue;
      v.id = id; v.held = true; v.freq = f; v.key = played; v.vel = vel; s.note = hzMidi(f);
      s.cal = calibration(s.algo, s.note, CAL_CENTS);
      s.amp = calibration(s.algo, s.note, CAL_GAIN);
      v.blow(1.0); s.off = 0.0; v.lastTuned = 0.0;
      moved = true;
    }
    if (moved) return;
  }

  let players = 1;
  if (I_SECTIONAL[inst] != 0 && P_PLAYERS >= 0) players = max(1, min(6, <i32>(par(P_PLAYERS) + 0.5)));
  for (let k = 0; k < players; k++) sound(inst, id, drums ? key : played, f, vel, k, players);
}

export function noteOff(id: i32): void {
  for (let i = 0; i < active.length; i++) {
    const v = active[i].voice;
    if (v.id == id && v.held) {
      v.held = false;
      if (I_DRUMS[v.inst] == 0) v.release();
    }
  }
}

export function controlChange(num: i32, value: f32): void {
  const x = <f64>value;
  if (num == 1) modWheel = x;
  else if (num == 2 || num == 11) expression = x;
  else if (num == 128) bend = x;
  else if (num == 129) pressure = x;
  else if (num == 120) active.length = 0;
  else if (num == 123) for (let i = 0; i < active.length; i++) { const v = active[i].voice; if (v.held) { v.held = false; v.release(); } }
}

// ---- rendering -----------------------------------------------------------------
function control(s: Slot, n: i32): void {
  const v = s.voice, inst = v.inst;
  const dt = <f64>n / SR;
  v.dyn = dynamics();
  v.level();
  if (I_SUSTAIN[inst] == 0) {
    if (bend != 0.0 || v.lastTuned == 0.0) {
      const f = v.freq * Math.pow(2.0, (s.cal + v.detune + bend * 200.0) / 1200.0);
      if (Math.abs(f - v.lastTuned) > f * 0.0003) { v.lastTuned = f; v.tune(f); }
    }
    return;
  }
  const age = (clock - v.born) / SR;
  const delay = par(P_VIBDELAY);
  const want = v.held && age > delay ? 1.0 : 0.0;
  v.vibIn += (want - v.vibIn) * Math.min(1.0, dt / 0.25);
  const depth = (ORCHESTRA ? I_VIB[inst] * par(P_VIBDEPTH) : par(P_VIBDEPTH)) + modWheel * 40.0;
  const rate = par(P_VIBRATE);
  let cents = s.cal + v.detune + bend * 200.0;
  if (C_OWNVIB[v.cls] != 0) {
    // Cremona vibrates its own finger
    v.vibrato(depth, rate);
  } else {
    v.vibPhase += TWO_PI * rate * (1.0 + 0.04 * Math.sin(<f64>v.born * 0.013)) * dt;
    if (v.vibPhase > TWO_PI) v.vibPhase -= TWO_PI;
    cents += Math.sin(v.vibPhase) * depth * v.vibIn;
  }
  const f = v.freq * Math.pow(2.0, cents / 1200.0);
  if (Math.abs(f - v.lastTuned) > f * 0.00025) { v.lastTuned = f; v.tune(f); }
}

function renderBlock(at: i32, n: i32): void {
  for (let i = 0; i < n; i++) { mixL[i] = 0.0; mixR[i] = 0.0; send[i] = 0.0; }
  for (let a = active.length - 1; a >= 0; a--) {
    const s = active[a], v = s.voice;
    if (s.lag > 0) { s.lag -= n; continue; }
    control(s, n);
    v.run(mono, n);
    const section = I_SECTION[v.inst];
    const level = s.amp * I_LEVEL[v.inst] * (P_SECTION >= 0 ? par(P_SECTION + section) : 1.0)
      * Math.pow(clip(v.vel * (0.35 + 0.65 * v.dyn / 0.8), 0.0, 1.3) / 0.8, 1.1);
    let fade = s.fade;
    const k = s.lpK;
    let fadeK = 1.0;
    if (!v.held) {
      s.off += <f64>n / SR;
      // whatever a model does after its release, it ends
      if (I_SUSTAIN[v.inst] != 0 && s.off > v.releaseTime * 2.0 + 0.3) fadeK = 0.9996;
      else if (s.off > 14.0) fadeK = 0.9996;
    } else if (clock - v.born > SR * 40.0 && I_SUSTAIN[v.inst] == 0) fadeK = 0.9999;
    let peak = 0.0, lp = s.lp;
    for (let i = 0; i < n; i++) {
      lp += k * (unchecked(mono[i]) - lp);
      fade *= fadeK;
      const y = lp * level * fade;
      peak = Math.max(peak, Math.abs(y));
      unchecked(mixL[i] += y * v.panL);
      unchecked(mixR[i] += y * v.panR);
      unchecked(send[i] += y * I_HALL[v.inst]);
    }
    if (Math.abs(lp) < 1e-18) lp = 0.0;
    s.lp = lp; s.fade = fade;
    if (!(peak < 60.0)) {
      // a model that runs away is silenced at once
      for (let i = 0; i < n; i++) { mixL[i] = 0.0; mixR[i] = 0.0; send[i] = 0.0; }
      drop(a);
      continue;
    }
    if (peak < 0.00012 && (clock - v.born) > SR * 0.3 && (!v.held || I_SUSTAIN[v.inst] == 0)) v.quiet += n;
    else v.quiet = 0;
    if (v.quiet > <i32>(SR * 0.08) || fade < 0.001) drop(a);
  }

  const amount = par(P_HALL), volume = par(P_VOLUME);
  if (active.length > 0) tail = <i32>(SR * 4.0);
  const ringing = tail > 0 && amount > 0.0;
  tail -= n;
  const hl = hallL!, hr = hallR!, pd = pre!;
  for (let i = 0; i < n; i++) {
    let l = mixL[i], r = mixR[i];
    if (ringing) {
      const x = pd.tick(send[i]) * 0.015 * 3.0;
      const a = hl.tick(x), b = hr.tick(x);
      const wet = amount * 1.4;
      l += (a * 0.9 + b * 0.1) * wet; r += (b * 0.9 + a * 0.1) * wet;
    }
    l *= volume * volume * 2.0; r *= volume * volume * 2.0;
    // soft knee above 0.8
    const al = Math.abs(l), ar = Math.abs(r);
    if (al > 0.8) { const y = 0.8 + 0.19 * Math.tanh((al - 0.8) / 0.19); l = l < 0.0 ? -y : y; }
    if (ar > 0.8) { const y = 0.8 + 0.19 * Math.tanh((ar - 0.8) / 0.19); r = r < 0.0 ? -y : y; }
    unchecked(outBuf[at + i] = <f32>l);
    unchecked(outBuf[MAX_FRAMES + at + i] = <f32>r);
  }
}

export function process(n: i32): void {
  prepare();
  let peak: f32 = 0.0;
  let at = 0;
  while (at < n) {
    const len = min(BLOCK, n - at);
    renderBlock(at, len);
    clock += <f64>len;
    at += len;
  }
  for (let i = 0; i < n; i++) peak = <f32>Math.max(peak, Math.abs(outBuf[i]));
  display[0] = peak;
  display[1] = <f32>active.length;
  display[2] = active.length > 0 ? <f32>active[active.length - 1].voice.inst : -1.0;
}
