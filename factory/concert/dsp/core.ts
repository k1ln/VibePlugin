// ---- shared by every instrument ---------------------------------------
const TWO_PI: f64 = 6.283185307179586;
let SR: f64 = 48000.0;

@inline function clip(x: f64, a: f64, b: f64): f64 { return x < a ? a : x > b ? b : x; }
@inline function midiHz(m: f64): f64 { return 440.0 * Math.pow(2.0, (m - 69.0) / 12.0); }
@inline function hzMidi(f: f64): f64 { return 69.0 + 12.0 * Math.log2(f / 440.0); }
/** A per-sample factor given at 44.1 kHz, for the rate in use. */
@inline function at44(r: f64): f64 { return Math.pow(r, 44100.0 / SR); }
/** The factor that lets a signal fall by 60 dB in `seconds`. */
@inline function t60(seconds: f64): f64 { return Math.pow(0.001, 1.0 / (seconds * SR)); }

let noiseSeed: u32 = 0x1234567;
@inline function noise(): f64 {
  noiseSeed ^= noiseSeed << 13; noiseSeed ^= noiseSeed >> 17; noiseSeed ^= noiseSeed << 5;
  return <f64><i32>noiseSeed * 4.656612873e-10;
}

// note number / value pairs, interpolated
function lookup(t: StaticArray<f64>, x: f64): f64 {
  const n = t.length >> 1;
  if (x <= t[0]) return t[1];
  for (let i = 1; i < n; i++) {
    if (x <= t[i * 2]) return t[i * 2 - 1] + (t[i * 2 + 1] - t[i * 2 - 1]) * (x - t[i * 2 - 2]) / (t[i * 2] - t[i * 2 - 2]);
  }
  return t[n * 2 - 1];
}
/** polyBLEP correction for a saw of phase t and step dt */
@inline function blep(t: f64, dt: f64): f64 {
  if (t < dt) { const x = t / dt; return x + x - x * x - 1.0; }
  if (t > 1.0 - dt) { const x = (t - 1.0) / dt; return x * x + x + x + 1.0; }
  return 0.0;
}

/** phase delay, in samples, of a one-pole low pass with pole p at f */
@inline function polePhase(p: f64, f: f64): f64 {
  const w = TWO_PI * f / SR;
  return Math.atan2(p * Math.sin(w), 1.0 - p * Math.cos(w)) / w;
}

// A delay line that behaves as STK's DelayL: tick() writes, then returns the sample `d` samples old.
class Delay {
  buf: StaticArray<f64>; mask: i32; w: i32 = 0; d: f64 = 1.0; last: f64 = 0.0;
  constructor(size: i32) {
    let n = 16;
    while (n < size) n <<= 1;
    this.buf = new StaticArray<f64>(n); this.mask = n - 1;
  }
  set(d: f64): void { this.d = clip(d, 0.0, <f64>(this.mask - 2)); }
  @inline tick(x: f64): f64 {
    const w = this.w, m = this.mask;
    unchecked(this.buf[w] = x);
    const i = <i32>this.d;
    const f = this.d - <f64>i;
    const a = unchecked(this.buf[(w - i) & m]), b = unchecked(this.buf[(w - i - 1) & m]);
    this.w = (w + 1) & m;
    return this.last = a + (b - a) * f;
  }
  /** The sample `d` samples old, without writing (d >= 1). */
  @inline read(): f64 {
    const i = <i32>this.d;
    const f = this.d - <f64>i;
    const a = unchecked(this.buf[(this.w - i) & this.mask]), b = unchecked(this.buf[(this.w - i - 1) & this.mask]);
    return a + (b - a) * f;
  }
  /** The sample `k` samples before the newest one. */
  @inline tap(k: i32): f64 { return unchecked(this.buf[(this.w - 1 - k) & this.mask]); }
  clear(): void { memory.fill(changetype<usize>(this.buf), 0, <usize>this.buf.length << 3); this.w = 0; this.last = 0.0; }
}

// y = b0 x + b1 x1 + b2 x2 - a1 y1 - a2 y2
class Biquad {
  b0: f64 = 1.0; b1: f64 = 0.0; b2: f64 = 0.0; a1: f64 = 0.0; a2: f64 = 0.0;
  x1: f64 = 0.0; x2: f64 = 0.0; y1: f64 = 0.0; y2: f64 = 0.0;
  set(b0: f64, b1: f64, b2: f64, a1: f64, a2: f64): void { this.b0 = b0; this.b1 = b1; this.b2 = b2; this.a1 = a1; this.a2 = a2; }
  @inline tick(x: f64): f64 {
    let y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    if (Math.abs(y) < 1e-18) y = 0.0;
    this.x2 = this.x1; this.x1 = x; this.y2 = this.y1; this.y1 = y;
    return y;
  }
  /** STK setResonance(f, r, true): a band pass with unity peak gain. */
  resonance(f: f64, r: f64): void {
    this.a2 = r * r; this.a1 = -2.0 * r * Math.cos(TWO_PI * f / SR);
    this.b0 = 0.5 - 0.5 * this.a2; this.b1 = 0.0; this.b2 = -this.b0;
  }
  /** RBJ low pass */
  lowpass(f: f64, q: f64): void {
    const w = TWO_PI * clip(f, 20.0, SR * 0.45) / SR, c = Math.cos(w), al = Math.sin(w) / (2.0 * q), a0 = 1.0 + al;
    this.set((1.0 - c) / 2.0 / a0, (1.0 - c) / a0, (1.0 - c) / 2.0 / a0, -2.0 * c / a0, (1.0 - al) / a0);
  }
  highpass(f: f64, q: f64): void {
    const w = TWO_PI * clip(f, 20.0, SR * 0.45) / SR, c = Math.cos(w), al = Math.sin(w) / (2.0 * q), a0 = 1.0 + al;
    this.set((1.0 + c) / 2.0 / a0, -(1.0 + c) / a0, (1.0 + c) / 2.0 / a0, -2.0 * c / a0, (1.0 - al) / a0);
  }
  clear(): void { this.x1 = 0.0; this.x2 = 0.0; this.y1 = 0.0; this.y2 = 0.0; }
}

// One pole low pass, STK OnePole: y = b0 x - a1 y1
class Pole {
  b0: f64 = 1.0; a1: f64 = 0.0; y: f64 = 0.0;
  set(p: f64): void { this.b0 = p > 0.0 ? 1.0 - p : 1.0 + p; this.a1 = -p; }
  @inline tick(x: f64): f64 { let y = this.b0 * x - this.a1 * this.y; if (Math.abs(y) < 1e-18) y = 0.0; return this.y = y; }
  clear(): void { this.y = 0.0; }
}

// DC blocker (STK setBlockZero)
class Blocker {
  x1: f64 = 0.0; y1: f64 = 0.0; r: f64 = 0.995;
  @inline tick(x: f64): f64 {
    let y = x - this.x1 + this.r * this.y1;
    if (Math.abs(y) < 1e-18) y = 0.0;
    this.x1 = x; this.y1 = y; return y;
  }
  clear(): void { this.x1 = 0.0; this.y1 = 0.0; }
}

// ---- a sounding note -----------------------------------------------
// Every algorithm extends this. The engine sets the fields, then calls start(); run() writes mono.
class Voice {
  used: bool = false; held: bool = false;
  cls: i32 = 0;                 // which algorithm, index of its pool
  shape: f64 = 1.0; variant: i32 = 0;   // set by the instrument: body size, ring time, preset
  id: i32 = -1; inst: i32 = 0; key: f64 = 69.0;
  freq: f64 = 440.0;            // what the note should sound (before calibration)
  vel: f64 = 0.8; dyn: f64 = 1.0;
  born: f64 = 0.0; quiet: i32 = 0; delaySamples: i32 = 0;
  // tone controls 0..1
  ca: f64 = 0.5; cb: f64 = 0.5; bright: f64 = 0.5; breath: f64 = 0.5;
  // mix
  gain: f64 = 1.0; panL: f64 = 0.7; panR: f64 = 0.7;
  cents: f64 = 0.0; detune: f64 = 0.0; vibPhase: f64 = 0.0; vibIn: f64 = 0.0; lastTuned: f64 = 0.0;
  // breath / bow envelope
  env: f64 = 0.0; envTo: f64 = 0.0; envUp: f64 = 0.001; envDown: f64 = 0.001;
  attack: f64 = 0.02; releaseTime: f64 = 0.1;

  /** reset, tune to f and begin to sound */
  start(f: f64): void {}
  tune(f: f64): void {}
  run(out: StaticArray<f64>, n: i32): void {}
  /** for models that play their own vibrato: depth in cents, rate in Hz */
  vibrato(cents: f64, rate: f64): void {}
  /** dynamics changed while the note sounds */
  level(): void {}
  release(): void { this.envTo = 0.0; this.envDown = 1.0 / (this.releaseTime * SR); }

  blow(target: f64): void {
    this.envTo = target;
    this.envUp = Math.abs(target - this.env) / (this.attack * SR) + 1e-9;
    this.envDown = this.envUp;
  }
  @inline step(): f64 {
    if (this.env < this.envTo) { this.env += this.envUp; if (this.env > this.envTo) this.env = this.envTo; }
    else if (this.env > this.envTo) { this.env -= this.envDown; if (this.env < this.envTo) this.env = this.envTo; }
    return this.env;
  }
  /** loudness of playing, 0..1 */
  @inline loud(): f64 { return clip(this.vel * this.dyn, 0.0, 1.0); }
}
