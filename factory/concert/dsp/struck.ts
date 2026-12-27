// ---- struck bars and bells -------------------------------------------
// ModalBar, BandedBar, TubeBell, Tambourine: after the STK classes ModalBar, BandedWG, TubeBell and Shakers,
//   (c) Perry R. Cook and Gary P. Scavone 1995-2023 (STK licence).
// RingsModal: after the modal resonator of Rings, (c) Emilie Gillet, as in DaisySP (c) Electrosmith (MIT).
// BraidsStruck: after the struck bell and struck drum of Braids, (c) Emilie Gillet (MIT).
// Djembe: after djembeModel in faustlibraries/physmodels.lib (GRAME, LGPL-2.1-or-later).
// voice.shape = how long it rings. Tone controls: ca = mallet hardness, cb = strike position.

// A mallet blow: a raised-cosine pulse, shorter for a harder mallet.
class Mallet {
  i: i32 = 0; n: i32 = 1; amp: f64 = 0.0;
  strike(seconds: f64, amp: f64): void { this.n = max(2, <i32>(seconds * SR)); this.i = 0; this.amp = amp * 2.0 / <f64>this.n; }
  @inline next(): f64 {
    if (this.i >= this.n) return 0.0;
    const v = 0.5 - 0.5 * Math.cos(TWO_PI * (<f64>this.i + 0.5) / <f64>this.n);
    this.i++;
    return v * this.amp;
  }
}
@inline function malletSeconds(hard: f64, vel: f64): f64 { return 0.00025 * Math.pow(16.0, clip(1.0 - hard * 0.8 - vel * 0.2, 0.0, 1.0)); }

// preset: 4 ratios (negative = fixed frequency), 4 radii, 4 gains, hardness, position, direct
const MODALBAR: StaticArray<f64> = [
  1.0, 3.99, 10.65, -2443,   0.9996, 0.9994, 0.9994, 0.999,      0.04, 0.01, 0.01, 0.008,     0.429688, 0.445312, 0.09375,
  1.0, 2.01, 3.9, 14.37,     0.99995, 0.99991, 0.99992, 0.9999,  0.025, 0.015, 0.015, 0.015,  0.390625, 0.570312, 0.078125,
  1.0, 2.777, 7.378, 15.377, 0.996, 0.994, 0.994, 0.99,          0.04, 0.01, 0.01, 0.008,     0.460938, 0.375, 0.046875,
  1.0, 2.777, 7.378, 15.377, 0.99996, 0.99994, 0.99994, 0.9999,  0.02, 0.005, 0.005, 0.004,   0.453125, 0.25, 0.101562,
];
// variant -> preset: 0 marimba, 1 vibraphone, 2 xylophone, 3 glockenspiel and celesta

class ModalBar extends Voice {
  m0: Biquad = new Biquad(); m1: Biquad = new Biquad(); m2: Biquad = new Biquad(); m3: Biquad = new Biquad();
  mallet: Mallet = new Mallet(); soft: Pole = new Pole(); direct: f64 = 0.0; am: f64 = 0.0; amp: f64 = 0.0;
  master: f64 = 1.0; fade: f64 = 1.0; fadeK: f64 = 1.0;
  start(f: f64): void {
    const o = min(this.variant, 3) * 15;
    this.m0.clear(); this.m1.clear(); this.m2.clear(); this.m3.clear(); this.soft.clear();
    const vel = this.loud();
    const hard = clip(MODALBAR[o + 12] + (this.ca - 0.5), 0.0, 1.0);
    this.direct = MODALBAR[o + 14];
    this.master = 0.1 + 1.8 * hard;
    this.soft.set(1.0 - clip(vel, 0.1, 1.0));
    // never longer than about a period, or a high bar hardly sounds
    this.mallet.strike(Math.min(malletSeconds(hard, vel) * 2.0, 1.1 / f), vel);
    this.am = this.variant == 1 ? 0.2 : 0.0;
    this.amp = 0.0; this.fade = 1.0; this.fadeK = 1.0;
    this.tune(f);
  }
  private mode(q: Biquad, o: i32, i: i32, f: f64, gain: f64): void {
    let ratio = MODALBAR[o + i];
    let fr: f64;
    if (ratio < 0.0) fr = -ratio;
    else { while (ratio * f > SR * 0.48) ratio *= 0.5; fr = ratio * f; }
    const r = Math.pow(MODALBAR[o + 4 + i], 44100.0 / SR / this.shape);
    q.a1 = -2.0 * r * Math.cos(TWO_PI * fr / SR); q.a2 = r * r;
    q.b0 = gain; q.b1 = 0.0; q.b2 = -gain;
  }
  tune(f: f64): void {
    const o = min(this.variant, 3) * 15;
    const pos = clip(MODALBAR[o + 13] + (this.cb - 0.5) * 0.6, 0.02, 0.98) * Math.PI;
    this.mode(this.m0, o, 0, f, 0.12 * Math.sin(pos));
    this.mode(this.m1, o, 1, f, -0.03 * Math.sin(0.05 + 3.9 * pos));
    this.mode(this.m2, o, 2, f, 0.11 * Math.sin(-0.05 + 11.0 * pos));
    this.mode(this.m3, o, 3, f, MODALBAR[o + 11]);
  }
  release(): void { if (this.variant == 1 || this.variant == 3) this.fadeK = t60(Math.max(0.08, this.releaseTime)); }
  run(out: StaticArray<f64>, n: i32): void {
    const am = this.am, direct = this.direct, master = this.master, k = TWO_PI * 6.0 / SR;
    for (let i = 0; i < n; i++) {
      const x = master * this.soft.tick(this.mallet.next() * 4.0);
      let y = this.m0.tick(x) + this.m1.tick(x) + this.m2.tick(x) + this.m3.tick(x);
      y = y * (1.0 - direct) + direct * x;
      if (am > 0.0) { this.amp += k; if (this.amp > TWO_PI) this.amp -= TWO_PI; y *= 1.0 + am * Math.sin(this.amp); }
      this.fade *= this.fadeK;
      unchecked(out[i] = y * this.fade * 2.0);
    }
  }
}

class BandedBar extends Voice {
  d: StaticArray<Delay> = new StaticArray<Delay>(4); b: StaticArray<Biquad> = new StaticArray<Biquad>(4);
  g: StaticArray<f64> = new StaticArray<f64>(4); modes: i32 = 4; fade: f64 = 1.0; fadeK: f64 = 1.0;
  constructor() {
    super();
    for (let i = 0; i < 4; i++) { this.d[i] = new Delay(<i32>(SR / 27.0)); this.b[i] = new Biquad(); }
  }
  // variant 0 marimba, 1 vibraphone, 2 xylophone: tuned bar. 3 glockenspiel, celesta: uniform bar
  private ratio(i: i32): f64 {
    if (this.variant == 3) return i == 0 ? 1.0 : i == 1 ? 2.756 : i == 2 ? 5.404 : 8.933;
    return i == 0 ? 1.0 : i == 1 ? 4.0198391420 : i == 2 ? 10.7184986595 : 18.0697050938;
  }
  start(f: f64): void {
    this.fade = 1.0; this.fadeK = 1.0;
    for (let i = 0; i < 4; i++) { this.d[i].clear(); this.b[i].clear(); }
    this.tune(f);
    const amp = this.loud() * (0.4 + 0.6 * this.ca);
    const shortest = this.d[this.modes - 1].d;
    for (let i = 0; i < this.modes; i++) {
      const line = this.d[i];
      const count = <i32>(line.d / shortest);
      const e = amp / <f64>this.modes * (i == 0 ? 1.0 : 0.3 + 0.7 * this.cb);
      for (let j = 0; j < max(1, count); j++) line.tick(e);
    }
  }
  tune(f: f64): void {
    let m = 0;
    const r = 1.0 - Math.PI * 32.0 / SR;
    for (let i = 0; i < 4; i++) {
      const fr = f * this.ratio(i);
      const len = SR / fr;
      if (len <= 2.5) break;
      this.d[i].set(len - 1.0);
      this.b[i].resonance(fr, r);
      // loss per period, made longer by the instrument's ring factor
      const base = this.variant == 3 ? 0.999 : 0.9985;
      this.g[i] = Math.pow(Math.pow(base, <f64>(i + 1) * (i == 0 ? 1.0 : 2.0)), 1.0 / this.shape);
      m++;
    }
    this.modes = max(1, m);
  }
  release(): void { if (this.variant == 1 || this.variant == 3) this.fadeK = t60(Math.max(0.08, this.releaseTime)); }
  run(out: StaticArray<f64>, n: i32): void {
    const m = this.modes;
    for (let i = 0; i < n; i++) {
      let sum = 0.0;
      for (let k = 0; k < m; k++) {
        const line = unchecked(this.d[k]), q = unchecked(this.b[k]);
        const y = q.tick(unchecked(this.g[k]) * line.last);
        line.tick(y); sum += y;
      }
      this.fade *= this.fadeK;
      unchecked(out[i] = sum * 4.0 * this.fade);
    }
  }
}

const RMODES: i32 = 24;
// Decaying sine modes excited by one pulse: rotation form, stable at any frequency.
class Modes extends Voice {
  re: StaticArray<f64> = new StaticArray<f64>(RMODES); im: StaticArray<f64> = new StaticArray<f64>(RMODES);
  c: StaticArray<f64> = new StaticArray<f64>(RMODES); s: StaticArray<f64> = new StaticArray<f64>(RMODES);
  amp: StaticArray<f64> = new StaticArray<f64>(RMODES);
  count: i32 = 0; mallet: Mallet = new Mallet(); fade: f64 = 1.0; fadeK: f64 = 1.0; hiss: f64 = 0.0; hissK: f64 = 0.0;
  hissF: Biquad = new Biquad();
  reset(): void {
    memory.fill(changetype<usize>(this.re), 0, RMODES * 8); memory.fill(changetype<usize>(this.im), 0, RMODES * 8);
    this.count = 0; this.fade = 1.0; this.fadeK = 1.0; this.hiss = 0.0; this.hissF.clear();
  }
  mode(f: f64, amp: f64, seconds: f64): void {
    const i = this.count;
    if (i >= RMODES || f > SR * 0.46 || f < 10.0) return;
    const r = t60(Math.max(0.01, seconds));
    this.c[i] = r * Math.cos(TWO_PI * f / SR); this.s[i] = r * Math.sin(TWO_PI * f / SR);
    this.amp[i] = amp;
    this.count = i + 1;
  }
  run(out: StaticArray<f64>, n: i32): void {
    const count = this.count;
    for (let i = 0; i < n; i++) {
      const x = this.mallet.next();
      let y = 0.0;
      for (let k = 0; k < count; k++) {
        const a = unchecked(this.re[k]), b = unchecked(this.im[k]), c = unchecked(this.c[k]), s = unchecked(this.s[k]);
        const na = c * a - s * b + x * unchecked(this.amp[k]), nb = s * a + c * b;
        unchecked(this.re[k] = na); unchecked(this.im[k] = nb);
        y += nb;
      }
      if (this.hiss > 1e-5) { y += this.hissF.tick(noise()) * this.hiss; this.hiss *= this.hissK; }
      this.fade *= this.fadeK;
      unchecked(out[i] = y * this.fade);
    }
  }
}

class RingsModal extends Modes {
  // variant: 0 marimba, 1 vibraphone, 2 xylophone, 3 glockenspiel, 4 celesta, 5 tubular bell
  start(f: f64): void {
    this.reset();
    const vel = this.loud();
    this.mallet.strike(Math.min(malletSeconds(this.ca, vel), 0.9 / f), vel);
    const structure = this.variant == 5 ? 0.9 : this.variant == 3 ? 0.72 : this.variant == 2 ? 0.62 : this.variant == 4 ? 0.45 : 0.55;
    let stiff = structure < 0.25 ? -(0.25 - structure) * 0.25 : structure < 0.3 ? 0.0 : (structure - 0.3) * 1.4;
    let st = stiff, comp = 1.0;
    for (let i = 0; i < 2; i++) { comp += st; st *= st < 0.0 ? 0.93 : 0.98; }
    const f0 = this.variant == 5 ? f / comp : f;
    let harmonic = f0, stretch = 1.0;
    const bright = 0.45 + 0.4 * this.ca;
    let loss = 1.0;
    const pos = 0.05 + 0.4 * this.cb;
    const base = this.shape * clip(2.2 * Math.pow(440.0 / f, 0.35), 0.3, 6.0);
    for (let i = 0; i < 16; i++) {
      const fr = harmonic * stretch;
      const a = Math.cos(pos * Math.PI * <f64>i) / (1.0 + 0.35 * <f64>i);
      this.mode(fr, a * 0.3 * (1.0 - Math.min(0.9, fr / SR * 2.0)), base * loss);
      stretch += stiff;
      stiff *= stiff < 0.0 ? 0.93 : 0.98;
      harmonic += f0;
      loss *= bright;
    }
  }
  release(): void { if (this.variant == 1 || this.variant >= 3) this.fadeK = t60(Math.max(0.1, this.releaseTime)); }
}

// Braids: partials in 1/128 semitone, levels, short and long decay (per 1/4000 s, /65536)
const BELL: StaticArray<f64> = [
  -1284, 8192, 65308, 65533,  -1283, 5488, 65283, 65533,  -184, 8192, 65186, 65533,  -183, 14745, 65123, 65532,
  385, 21872, 64839, 65531,   1175, 13680, 64889, 65531,  1536, 11960, 64632, 65530,  2233, 10895, 64409, 65529,
  2434, 10895, 64038, 65527,  2934, 6144, 63302, 65523,   3110, 10895, 62575, 65519,
];
const DRUM: StaticArray<f64> = [
  0, 16986, 65083, 65533,  0, 2654, 64715, 65531,  1041, 3981, 64715, 65531,
  1747, 5308, 64715, 65531,  1846, 3981, 64715, 65531,  3072, 2985, 62312, 65516,
];

class BraidsStruck extends Modes {
  // variant 1: the drum, otherwise the bell
  start(f: f64): void {
    this.reset();
    const vel = this.loud();
    const drum = this.variant == 1;
    this.mallet.strike(malletSeconds(this.ca, vel) * 0.6, vel);
    const t = drum ? DRUM : BELL;
    const long = drum ? 0.4 + 0.55 * this.cb : 0.55 + 0.44 * this.cb;
    for (let i = 0; i < t.length; i += 4) {
      const d = t[i + 2] + (t[i + 3] - t[i + 2]) * long;
      const perSecond = -Math.log(d / 65536.0) * 4000.0;
      const seconds = 6.9 / perSecond * this.shape;
      this.mode(f * Math.pow(2.0, t[i] / 128.0 / 12.0), t[i + 1] / 32768.0 * 0.6, seconds);
    }
    if (drum) {
      this.hissF.lowpass(Math.min(f * 14.0, SR * 0.4), 0.7);
      this.hiss = vel * 0.25; this.hissK = t60(0.12);
    }
  }
  release(): void { this.fadeK = t60(Math.max(0.15, this.releaseTime * 2.0)); }
}

class Djembe extends Modes {
  start(f: f64): void {
    this.reset();
    const vel = this.loud();
    this.mallet.strike(malletSeconds(this.ca, vel), vel);
    for (let i = 0; i < 20; i++) {
      const g = 1.0 / <f64>((i + 1) * (i + 1));
      this.mode(f + 200.0 * <f64>i * (0.5 + this.cb), g * 1.2, <f64>(20 - i) * 0.03 * this.shape);
    }
    this.hissF.lowpass(500.0 + 6000.0 * this.ca, 0.7);
    this.hiss = vel * 0.2; this.hissK = t60(0.03);
  }
}

// A kettledrum: the air under the head pulls its main modes near 1 : 1.5 : 2 : 2.44 : 2.9. Original (MIT).
class Kettle extends Modes {
  start(f: f64): void {
    this.reset();
    const vel = this.loud();
    this.mallet.strike(0.0012 + 0.006 * (1.0 - this.ca) * (1.0 - 0.5 * vel), vel);
    const pos = 0.3 + 1.4 * this.cb;
    const ring = this.shape * clip(2.8 * Math.pow(110.0 / f, 0.3), 1.0, 4.0);
    this.mode(f * 0.85, 0.35 * (2.0 - pos), 0.25);
    this.mode(f, 1.0, ring);
    this.mode(f * 1.004, 0.3, ring * 0.9);
    this.mode(f * 1.50, 0.65 * pos, ring * 0.7);
    this.mode(f * 1.99, 0.45 * pos, ring * 0.55);
    this.mode(f * 2.44, 0.28 * pos, ring * 0.4);
    this.mode(f * 2.89, 0.18 * pos, ring * 0.3);
    this.mode(f * 3.36, 0.10 * pos, ring * 0.22);
    this.mode(f * 3.91, 0.07 * pos, ring * 0.15);
    this.hissF.lowpass(500.0 + 2500.0 * this.ca, 0.7);
    this.hiss = vel * vel * 0.18; this.hissK = t60(0.05);
  }
  release(): void { this.fadeK = t60(Math.max(0.3, this.releaseTime * 6.0)); }
}

class TubeBell extends Voice {
  p0: f64 = 0.0; p1: f64 = 0.0; p2: f64 = 0.0; p3: f64 = 0.0; z1: f64 = 0.0; z2: f64 = 0.0; fb: f64 = 0.0;
  age: f64 = 0.0; fade: f64 = 1.0; fadeK: f64 = 1.0; f: f64 = 440.0;
  start(f: f64): void {
    this.p0 = 0.0; this.p1 = 0.0; this.p2 = 0.0; this.p3 = 0.0; this.z1 = 0.0; this.z2 = 0.0; this.fb = 0.0;
    this.age = 0.0; this.fade = 1.0; this.fadeK = 1.0; this.f = f;
  }
  tune(f: f64): void { this.f = f; }
  release(): void { this.fadeK = t60(Math.max(0.3, this.releaseTime * 4.0)); }
  @inline ramp(attack: f64, decay: f64): f64 { return this.age < attack ? this.age / attack : Math.max(0.0, 1.0 - (this.age - attack) / decay); }
  run(out: StaticArray<f64>, n: i32): void {
    const k = this.f / SR, vel = this.loud(), dt = 1.0 / SR;
    const g1 = 0.203 * (0.5 + this.ca), decay = 4.0 * this.shape;
    for (let i = 0; i < n; i++) {
      this.age += dt;
      this.p0 += k * 0.995; this.p1 += k * 1.414 * 0.995; this.p2 += k * 1.005; this.p3 += k * 1.414;
      this.p0 -= Math.floor(this.p0); this.p1 -= Math.floor(this.p1); this.p2 -= Math.floor(this.p2); this.p3 -= Math.floor(this.p3);
      const e0 = this.ramp(0.005, decay), e2 = this.ramp(0.001, decay * 0.5);
      const m1 = vel * g1 * e0 * Math.sin(TWO_PI * this.p1);
      const m3 = vel * 0.144 * e0 * Math.sin(TWO_PI * (this.p3 + this.fb));
      this.fb = 0.5 * (m3 - this.z2); this.z2 = this.z1; this.z1 = m3;
      const a = 0.5 * vel * 0.707 * e0 * Math.sin(TWO_PI * (this.p0 + m1));
      const b = 0.5 * vel * e2 * Math.sin(TWO_PI * (this.p2 + m3));
      this.fade *= this.fadeK;
      unchecked(out[i] = (a + b) * 0.5 * this.fade);
    }
  }
}
