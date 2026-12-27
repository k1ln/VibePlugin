// ---- plucked strings -------------------------------------------------
// StkPluck, StifKarp: after the STK classes Plucked and StifKarp,
//   (c) Perry R. Cook and Gary P. Scavone 1995-2023 (STK licence).
// NylonString: after nylonGuitarModel in faustlibraries/physmodels.lib (GRAME, LGPL-2.1-or-later).
// RingsString: after the string model of Rings, (c) Emilie Gillet, as in DaisySP (c) Electrosmith (MIT).
// Harpsichord: after the FAUST-STK harpsichord, (c) Romain Michon (MIT style, STK-4.3).
// voice.shape = how long the string rings (1 = guitar). voice.variant = 1: a second course (mandolin).
// Tone controls: ca = pluck position, cb = string stiffness or pick hardness.

/** amplitude factor per period that reaches -60 dB after `seconds` */
@inline function ringGain(f: f64, seconds: f64): f64 { return Math.pow(0.001, 1.0 / Math.max(1.0, f * seconds)); }
@inline function ringSeconds(f: f64, shape: f64): f64 { return shape * clip(5.0 * Math.pow(110.0 / f, 0.6), 0.25, 9.0); }

// One period of filtered noise, combed by the pluck position, written into a delay line.
function pluckInto(line: Delay, len: f64, pos: f64, hard: f64, amp: f64, tmp: StaticArray<f64>): void {
  const n = min(<i32>len + 1, tmp.length - 1);
  const pole = 0.95 - hard * 0.9;
  let y = 0.0, mean = 0.0;
  for (let i = 0; i < n; i++) { y = (1.0 - pole) * noise() + pole * y; unchecked(tmp[i] = y); mean += y; }
  mean /= <f64>n;
  const d = max(1, <i32>(<f64>n * pos));
  let peak = 1e-9;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(unchecked(tmp[i]) - mean));
  const g = amp / peak * 0.6;
  line.clear();
  for (let i = 0; i < n; i++) {
    const a = unchecked(tmp[i]) - mean, b = unchecked(tmp[(i + n - d) % n]) - mean;
    line.tick((a - 0.9 * b) * g);
  }
}
const pluckBuf = new StaticArray<f64>(8192);

class StkPluck extends Voice {
  line: Delay; pair: Delay; z: f64 = 0.0; z2: f64 = 0.0; g: f64 = 0.995; g2: f64 = 0.995; dc: Blocker = new Blocker();
  constructor() { super(); const n = <i32>(SR / 18.0); this.line = new Delay(n); this.pair = new Delay(n); }
  start(f: f64): void {
    this.z = 0.0; this.z2 = 0.0; this.dc.clear();
    const hard = clip(this.cb * 0.7 + this.loud() * 0.35, 0.0, 1.0);
    this.tune(f);
    pluckInto(this.line, this.line.d, 0.08 + this.ca * 0.4, hard, 1.0, pluckBuf);
    if (this.variant == 1) pluckInto(this.pair, this.pair.d, 0.1 + this.ca * 0.4, hard, 1.0, pluckBuf);
  }
  tune(f: f64): void {
    this.line.set(Math.max(2.0, SR / f - 1.5));
    this.g = ringGain(f, ringSeconds(f, this.shape));
    if (this.variant == 1) { this.pair.set(Math.max(2.0, SR / (f * 1.0029) - 1.5)); this.g2 = this.g; }
  }
  release(): void { this.g = Math.pow(0.001, 1.0 / Math.max(1.0, this.freq * this.releaseTime)); this.g2 = this.g; }
  run(out: StaticArray<f64>, n: i32): void {
    const two = this.variant == 1;
    for (let i = 0; i < n; i++) {
      const x = this.line.last;
      let y = this.line.tick(0.5 * (x + this.z) * this.g);
      this.z = x;
      if (two) {
        const x2 = this.pair.last;
        y += this.pair.tick(0.5 * (x2 + this.z2) * this.g2);
        this.z2 = x2;
      }
      unchecked(out[i] = this.dc.tick(y));
    }
  }
}

class StifKarp extends Voice {
  line: Delay; comb: Delay; z: f64 = 0.0; g: f64 = 0.995;
  a: Biquad = new Biquad(); b: Biquad = new Biquad(); c: Biquad = new Biquad(); d: Biquad = new Biquad();
  constructor() { super(); const n = <i32>(SR / 18.0); this.line = new Delay(n); this.comb = new Delay(n); }
  start(f: f64): void {
    this.line.clear(); this.comb.clear(); this.a.clear(); this.b.clear(); this.c.clear(); this.d.clear(); this.z = 0.0;
    // the four stretching all-passes of the STK string
    const r = 0.5 + 0.5 * (0.72 + 0.12 * this.cb);
    let fr = f * 2.0;
    const df = (0.5 * SR - fr) * 0.25;
    for (let i = 0; i < 4; i++) {
      const q = i == 0 ? this.a : i == 1 ? this.b : i == 2 ? this.c : this.d;
      const c = -2.0 * r * Math.cos(TWO_PI * fr / SR);
      q.set(r * r, c, 1.0, c, r * r);
      fr += df;
    }
    this.tune(f);
    const len = this.line.d;
    const n = <i32>len + 1;
    let last = 0.0;
    const soft = 0.75 - 0.5 * this.loud();
    for (let i = 0; i < n; i++) { last = soft * last + (1.0 - soft) * noise(); this.line.tick(last * 1.6); }
  }
  tune(f: f64): void {
    // the all-passes delay the loop: measure their phase at f and shorten the line by it
    const w = TWO_PI * f / SR;
    let phase = 0.0;
    for (let i = 0; i < 4; i++) {
      const q = i == 0 ? this.a : i == 1 ? this.b : i == 2 ? this.c : this.d;
      const nr = q.b0 + q.b1 * Math.cos(w) + Math.cos(2.0 * w), ni = -q.b1 * Math.sin(w) - Math.sin(2.0 * w);
      const dr = 1.0 + q.a1 * Math.cos(w) + q.a2 * Math.cos(2.0 * w), di = -q.a1 * Math.sin(w) - q.a2 * Math.sin(2.0 * w);
      let p = Math.atan2(ni, nr) - Math.atan2(di, dr);
      while (p > 0.0) p -= TWO_PI;
      while (p <= -TWO_PI) p += TWO_PI;
      phase += p;
    }
    const delay = Math.max(2.0, SR / f - 1.5 + phase / w);
    this.line.set(delay);
    this.comb.set(0.5 * (0.1 + 0.8 * this.ca) * SR / f);
    this.g = ringGain(f, ringSeconds(f, this.shape));
  }
  release(): void { this.g = Math.pow(0.001, 1.0 / Math.max(1.0, this.freq * this.releaseTime)); }
  run(out: StaticArray<f64>, n: i32): void {
    for (let i = 0; i < n; i++) {
      let t = this.line.last * this.g;
      t = this.d.tick(this.c.tick(this.b.tick(this.a.tick(t))));
      const x = 0.5 * (t + this.z); this.z = t;
      const y = this.line.tick(x);
      unchecked(out[i] = y - this.comb.tick(y));
    }
  }
}

class NylonString extends Voice {
  nut: Delay; bridge: Delay; n1: f64 = 0.0; n2: f64 = 0.0; r1: f64 = 0.0; r2: f64 = 0.0;
  s1: f64 = 0.0; s2: f64 = 0.0; rho: f64 = 0.99; pole: f64 = 0.3;
  air: Biquad = new Biquad(); top: Biquad = new Biquad(); dc: Blocker = new Blocker();
  constructor() { super(); const n = <i32>(SR / 36.0); this.nut = new Delay(n); this.bridge = new Delay(n); }
  start(f: f64): void {
    this.n1 = 0.0; this.n2 = 0.0; this.r1 = 0.0; this.r2 = 0.0; this.s1 = 0.0; this.s2 = 0.0;
    this.dc.clear(); this.air.clear(); this.top.clear();
    this.air.resonance(100.0, Math.exp(-Math.PI * 30.0 / SR));
    this.top.resonance(205.0, Math.exp(-Math.PI * 60.0 / SR));
    this.pole = clip(0.55 - this.cb * 0.4 - this.loud() * 0.2, 0.02, 0.8);
    this.tune(f);
    // both directions start with half of a triangle: the string pulled aside at the pluck point
    const total = this.nut.d + this.bridge.d;
    const pos = 0.08 + 0.4 * this.ca;
    this.fill(this.nut, total, pos);
    this.fill(this.bridge, total, pos);
  }
  fill(line: Delay, total: f64, pos: f64): void {
    line.clear();
    const n = <i32>line.d + 1;
    for (let i = 0; i < n; i++) {
      const x = <f64>i / <f64>n;
      const tri = x < pos ? x / pos : (1.0 - x) / (1.0 - pos);
      line.tick((tri - 0.5) * 0.7 + 0.06 * noise());
    }
  }
  tune(f: f64): void {
    const smooth = 2.0 * polePhase(this.pole, f);
    const d = Math.max(4.0, SR / f - 4.0 - smooth);
    this.nut.set(d * 0.5); this.bridge.set(d * 0.5);
    this.rho = ringGain(f, ringSeconds(f, this.shape));
  }
  release(): void { this.rho = Math.pow(0.001, 1.0 / Math.max(1.0, this.freq * this.releaseTime)); }
  run(out: StaticArray<f64>, n: i32): void {
    const h0 = 0.7, h1 = 0.15, p = this.pole, loss = Math.sqrt(this.rho);
    for (let i = 0; i < n; i++) {
      const xb = this.bridge.last, xn = this.nut.last;
      let br = -loss * (h0 * this.r1 + h1 * (xb + this.r2));
      let nt = -loss * (h0 * this.n1 + h1 * (xn + this.n2));
      this.r2 = this.r1; this.r1 = xb; this.n2 = this.n1; this.n1 = xn;
      this.s1 = (1.0 - p) * br + p * this.s1; br = this.s1;
      this.s2 = (1.0 - p) * nt + p * this.s2; nt = this.s2;
      this.nut.tick(br); this.bridge.tick(nt);
      const y = this.dc.tick(xb);
      unchecked(out[i] = y + 0.9 * this.air.tick(y) + 0.7 * this.top.tick(y));
    }
  }
}

class RingsString extends Voice {
  line: Delay; ap: Delay; lp: Biquad = new Biquad(); dc: Blocker = new Blocker();
  curved: f64 = 0.0; disp: f64 = 0.0; amount: f64 = 0.0; delay: f64 = 100.0; g: f64 = 0.999; apD: f64 = 0.0; main: f64 = 100.0;
  exc: i32 = 0; excN: i32 = 0; excLp: f64 = 0.0;
  constructor() { super(); const n = <i32>(SR / 18.0); this.line = new Delay(n); this.ap = new Delay(n >> 1); }
  start(f: f64): void {
    this.line.clear(); this.ap.clear(); this.lp.clear(); this.dc.clear(); this.curved = 0.0; this.disp = 0.0; this.excLp = 0.0;
    this.tune(f);
    this.excN = <i32>(SR / f) + 1; this.exc = 0;
  }
  tune(f: f64): void {
    this.amount = (this.cb - 0.5) * 0.5;
    const brightness = 0.45 + 0.4 * this.loud();
    const cutoff = Math.min(12.0 + 0.49 * 60.0 + brightness * 24.0, 84.0);
    const ratio = Math.pow(2.0, cutoff / 12.0);
    this.lp.lowpass(Math.min(f * ratio, SR * 0.45), 0.5);
    const comp = 1.0 - 2.0 * Math.atan(1.0 / ratio) / TWO_PI;
    this.delay = Math.max(4.0, SR / f * comp - 1.0);
    this.g = ringGain(f, ringSeconds(f, this.shape));
    this.main = this.delay; this.apD = 0.0;
    if (this.amount > 0.0) {
      const nl = this.amount;
      const stretch = nl * (2.0 - nl) * 0.225;
      const corr = clip(160.0 / SR * this.delay, 1.0, 2.1);
      const a = this.delay * stretch;
      const m = this.delay - a * (0.408 - stretch * 0.308) * corr;
      if (a >= 4.0 && m >= 4.0) { this.apD = a; this.main = m; this.ap.set(a - 1.0); }
    }
  }
  release(): void { this.g = Math.pow(0.001, 1.0 / Math.max(1.0, this.freq * this.releaseTime)); }
  run(out: StaticArray<f64>, n: i32): void {
    const bridge = this.amount < 0.0 ? this.amount * this.amount * 0.01 : 0.0;
    const apg = this.amount > 0.0 ? -0.618 * this.amount / (0.15 + this.amount) : 0.0;
    const hiss = this.amount > 0.75 ? (this.amount - 0.75) * (this.amount - 0.75) * 1.6 : 0.0;
    const pos = 0.08 + 0.4 * this.ca;
    const comb = max(1, <i32>(<f64>this.excN * pos));
    const pole = 0.6 - 0.45 * this.loud();
    for (let i = 0; i < n; i++) {
      let d = this.main;
      if (bridge > 0.0) d *= 1.0 - this.curved * bridge;
      else if (hiss > 0.0) { this.disp += 0.3 * (noise() * 0.5 - this.disp); d *= 1.0 + this.disp * hiss; }
      this.line.d = d;
      let s = this.line.read();
      if (this.apD > 0.0) {
        const delayed = this.ap.last;
        const v = s + apg * delayed;
        this.ap.tick(v);
        s = -apg * v + delayed;
      }
      if (bridge > 0.0) {
        const value = Math.abs(s) - 0.025, sign = s > 0.0 ? 1.0 : -1.5;
        this.curved = (Math.abs(value) + value) * sign;
      }
      if (this.exc < this.excN + comb) {
        const fresh = this.exc < this.excN ? noise() : 0.0;
        this.excLp = (1.0 - pole) * fresh + pole * this.excLp;
        // the pluck position as a comb on the burst
        s += this.excLp * 0.5;
        if (this.exc >= comb) s -= this.excLp * 0.25;
        this.exc++;
      }
      s = clip(s, -20.0, 20.0);
      s = this.lp.tick(this.dc.tick(s)) * this.g;
      this.line.tick(s);
      unchecked(out[i] = s);
    }
  }
}

const HPS_TAP: StaticArray<f64> = [21, 0.491, 26.6, 0.498, 34.2, 0.47, 40.8, 0.441, 48, 0.392, 55, 0.37, 78, 0.37, 84, 0.39, 88.6, 0.387, 92.9, 0.4, 97.3, 0.469, 102.4, 0.5];
const HPS_RELEASE: StaticArray<f64> = [21, 0.865, 24, 0.88, 29, 0.896, 36, 0.91, 48, 0.92, 60, 0.95, 72, 0.965, 84, 0.988, 88, 0.997, 99, 0.988];
// loop filter per region: highest note, b0, b1, b2, a1, a2
const HPS_FILTER: StaticArray<f64> = [
  35, 0.94373, 0.60010, -0.00360, 0.5941, -0.02641,
  46, 0.94731, -0.59124, -0.12249, -0.65928, -0.10275,
  52, 0.96202, -0.21243, -0.16044, -0.24222, -0.15842,
  58, 0.97477, -0.39280, -0.21680, -0.41402, -0.21653,
  64, 0.97733, -0.48307, -0.16346, -0.50837, -0.15833,
  76, 0.97971, 0.51965, 0.22162, 0.51263, 0.22025,
  82, 0.98698, -0.42463, -0.14973, -0.43976, -0.14583,
  86, 0.98462, 0.85655, 0.24937, 0.85396, 0.24405,
  200, 0.98611, 0.68851, 0.14838, 0.68332, 0.14370,
];

class Harpsichord extends Voice {
  line: Delay; four: Delay; flt: Biquad = new Biquad(); flt4: Biquad = new Biquad();
  g: f64 = 0.9996; off: f64 = 0.9; amp: f64 = 0.0; decay: f64 = 0.999; k: i32 = 0; dc: Blocker = new Blocker();
  constructor() { super(); const n = <i32>(SR / 20.0); this.line = new Delay(n); this.four = new Delay(n); }
  start(f: f64): void {
    this.line.clear(); this.four.clear(); this.flt.clear(); this.flt4.clear(); this.dc.clear();
    const note = Math.round(hzMidi(f));
    let o = 0;
    while (o < HPS_FILTER.length - 6 && note > HPS_FILTER[o]) o += 6;
    // a harpsichord string's loop filter has unity gain below 1: normalise it at DC so no table row can blow up
    const b0 = HPS_FILTER[o + 1], b1 = HPS_FILTER[o + 2], b2 = HPS_FILTER[o + 3], a1 = HPS_FILTER[o + 4], a2 = HPS_FILTER[o + 5];
    let peak = 0.0;
    for (let i = 0; i <= 32; i++) {
      const w = Math.PI * <f64>i / 32.0;
      const nr = b0 + b1 * Math.cos(w) + b2 * Math.cos(2.0 * w), ni = b1 * Math.sin(w) + b2 * Math.sin(2.0 * w);
      const dr = 1.0 + a1 * Math.cos(w) + a2 * Math.cos(2.0 * w), di = a1 * Math.sin(w) + a2 * Math.sin(2.0 * w);
      peak = Math.max(peak, Math.sqrt((nr * nr + ni * ni) / (dr * dr + di * di)));
    }
    const norm = Math.min(1.0, 0.9999 / peak);
    this.flt.set(b0 * norm, b1 * norm, b2 * norm, a1, a2);
    this.flt4.set(b0 * norm, b1 * norm, b2 * norm, a1, a2);
    this.g = 0.9996; this.off = lookup(HPS_RELEASE, note) * 0.9;
    this.amp = 0.3 + 0.2 * this.loud();
    this.decay = Math.exp(-7.0 / (lookup(HPS_TAP, note) * 0.15 * SR));
    this.k = 0;
    this.tune(f);
  }
  tune(f: f64): void {
    this.line.set(Math.max(2.0, SR / f - 1.0));
    this.four.set(Math.max(2.0, SR / (f * 2.001) - 1.0));
  }
  release(): void { this.g = this.off; }
  run(out: StaticArray<f64>, n: i32): void {
    const stop = this.cb * 0.6;
    const period = SR / this.freq;
    for (let i = 0; i < n; i++) {
      let e = 0.0;
      // the plectrum: one period of noise, then a quick fall
      if (this.amp > 1e-5) {
        e = noise() * this.amp * 0.5;
        if (<f64>this.k > period * (0.6 + this.ca)) this.amp *= this.decay; else this.k++;
      }
      let y = this.flt.tick(this.line.last);
      this.line.tick(e + this.g * y);
      if (stop > 0.0) {
        const y4 = this.flt4.tick(this.four.last);
        this.four.tick(e * 0.7 + this.g * y4);
        y += stop * y4;
      }
      unchecked(out[i] = this.dc.tick(y));
    }
  }
}
