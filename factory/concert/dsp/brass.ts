// ---- brass, and the formant models ----------------------------------
// StkBrass: after the STK class Brass, (c) Perry R. Cook and Gary P. Scavone 1995-2023 (STK licence).
// FaustBrass: after brassModel in faustlibraries/physmodels.lib (GRAME, LGPL-2.1-or-later).
// Formant: original for this concert (MIT): a band-limited pulse through the resonances of the instrument.

class StkBrass extends Voice {
  line: Delay; lips: Biquad = new Biquad(); dc: Blocker = new Blocker();
  constructor() { super(); this.line = new Delay(<i32>(SR / 12.0) + 16); }
  start(f: f64): void {
    this.line.clear(); this.lips.clear(); this.dc.clear(); this.dc.r = 1.0 - Math.min(0.005, f / SR * 0.5);
    this.env = 0.0; this.tune(f); this.blow(1.0);
  }
  tune(f: f64): void {
    this.line.set(SR / f * 2.0 + 3.0);
    const lf = f * Math.pow(4.0, (this.ca - 0.5) * 0.05);
    // STK's fixed gain of 0.03 pins the lips open below about 500 Hz: the gain falls with the square of the frequency
    const r = Math.pow(0.997, 44100.0 / SR);
    this.lips.set(4.0 * (TWO_PI * lf / SR) * (TWO_PI * lf / SR), 0.0, 0.0, -2.0 * r * Math.cos(TWO_PI * lf / SR), r * r);
  }
  run(out: StaticArray<f64>, n: i32): void {
    const target = 0.45 + 0.55 * this.loud();
    const noisy = this.breath * 0.06;
    for (let i = 0; i < n; i++) {
      let b = this.step() * target;
      b += b * noisy * noise();
      const mouth = 0.3 * b, bore = 0.85 * this.line.last;
      let dp = this.lips.tick(mouth - bore);
      dp = Math.min(dp * dp, 1.0);
      unchecked(out[i] = 0.6 * this.line.tick(this.dc.tick(dp * mouth + (1.0 - dp) * bore)));
    }
  }
}

class FaustBrass extends Voice {
  line: Delay; dc: Blocker = new Blocker();
  bell: f64 = 0.0; y1: f64 = 0.0; y2: f64 = 0.0; z: f64 = 0.0;
  g: f64 = 0.0; a1: f64 = 0.0; a2: f64 = 0.0; pb: f64 = 0.5;
  constructor() { super(); this.line = new Delay(<i32>(SR / 20.0) + 16); }
  start(f: f64): void {
    this.line.clear(); this.dc.clear(); this.dc.r = Math.pow(0.995, 44100.0 / SR);
    this.bell = 0.0; this.y1 = 0.0; this.y2 = 0.0; this.z = 0.0;
    this.pb = Math.pow(0.5, 44100.0 / SR);
    this.env = 0.0; this.tune(f); this.blow(1.0);
  }
  tune(f: f64): void {
    const ratio = 1.2081 - 1.2447 * Math.pow(f, -0.9191);
    this.line.set(Math.max(2.0, ratio * SR / f - 3.0));
    const lf = f * Math.pow(4.0, (this.ca - 0.5) * 0.05);
    const r = 1.0 - 0.003 * (lf / 440.0) * 44100.0 / SR;
    const k = (lf / 440.0) * 44100.0 / SR;
    this.g = 0.012 * k * k;
    this.a1 = -2.0 * r * Math.cos(TWO_PI * lf / SR); this.a2 = r * r;
  }
  run(out: StaticArray<f64>, n: i32): void {
    const target = 0.25 + 0.4 * this.loud();
    const noisy = this.breath * 0.05;
    for (let i = 0; i < n; i++) {
      let b = this.step() * target;
      b += b * noisy * noise();
      const p = 0.3 * b;
      this.bell = (1.0 - this.pb) * this.line.last + this.pb * this.bell;
      const a = 0.85 * this.bell;
      let y = this.g * (p - a) - this.a1 * this.y1 - this.a2 * this.y2;
      if (Math.abs(y) < 1e-18) y = 0.0;
      this.y2 = this.y1; this.y1 = y;
      const area = Math.min(1.0, this.z * this.z);
      this.z = y;
      const s = this.dc.tick(area * p + (1.0 - area) * a);
      this.line.tick(s);
      unchecked(out[i] = 1.5 * s);
    }
  }
}

// formant tables: f1, q1, g1, f2, q2, g2, f3, q3, g3, pulse width, brightness rise with loudness
// variants: 0 oboe, 1 english horn, 2 bassoon, 3 contrabassoon, 4 clarinet, 5 saxophone,
//           6 french horn, 7 trumpet, 8 trombone, 9 bass trombone, 10 tuba, 11 flute
const FORMANTS: StaticArray<f64> = [
  1050, 4.0, 1.0,  2900, 5.0, 0.55,  4200, 6.0, 0.2,   0.12, 1.2,
  920, 4.5, 1.0,   2200, 5.0, 0.4,   3400, 6.0, 0.14,  0.13, 1.1,
  460, 3.5, 1.0,   1220, 4.0, 0.35,  2500, 5.0, 0.12,  0.12, 1.3,
  230, 3.0, 1.0,   620, 3.0, 0.4,    1400, 4.0, 0.12,  0.14, 1.2,
  450, 1.2, 0.8,   1600, 3.0, 0.35,  3200, 4.0, 0.18,  0.50, 1.4,
  620, 2.0, 1.0,   1500, 2.5, 0.6,   2700, 4.0, 0.3,   0.22, 1.5,
  420, 2.0, 1.0,   900, 3.0, 0.35,   2100, 4.0, 0.08,  0.20, 1.8,
  1250, 2.0, 1.0,  2400, 2.5, 0.6,   4200, 4.0, 0.25,  0.18, 2.2,
  520, 2.0, 1.0,   1200, 2.5, 0.5,   2600, 4.0, 0.18,  0.18, 2.2,
  380, 2.0, 1.0,   820, 2.5, 0.5,    2000, 4.0, 0.14,  0.20, 2.1,
  230, 2.0, 1.0,   520, 2.5, 0.45,   1200, 4.0, 0.12,  0.25, 1.8,
  600, 1.0, 0.7,   1500, 3.0, 0.15,  3000, 4.0, 0.05,  0.50, 0.8,
];

class Formant extends Voice {
  f1: Biquad = new Biquad(); f2: Biquad = new Biquad(); f3: Biquad = new Biquad(); air: Biquad = new Biquad();
  phase: f64 = 0.0; dt: f64 = 0.01; lp: f64 = 0.0; lp2: f64 = 0.0; age: f64 = 0.0;
  g1: f64 = 1.0; g2: f64 = 0.5; g3: f64 = 0.2; pw: f64 = 0.2; rise: f64 = 1.5; target: f64 = 440.0;
  start(f: f64): void {
    const o = this.variant * 11;
    const tone = Math.pow(2.0, (this.cb - 0.5) * 0.8);
    this.f1.resonance(FORMANTS[o] * tone, Math.exp(-Math.PI * FORMANTS[o] / FORMANTS[o + 1] / SR));
    this.f2.resonance(FORMANTS[o + 3] * tone, Math.exp(-Math.PI * FORMANTS[o + 3] / FORMANTS[o + 4] / SR));
    this.f3.resonance(FORMANTS[o + 6] * tone, Math.exp(-Math.PI * FORMANTS[o + 6] / FORMANTS[o + 7] / SR));
    this.g1 = FORMANTS[o + 2]; this.g2 = FORMANTS[o + 5]; this.g3 = FORMANTS[o + 8];
    this.pw = FORMANTS[o + 9]; this.rise = FORMANTS[o + 10];
    this.f1.clear(); this.f2.clear(); this.f3.clear(); this.air.clear();
    this.air.resonance(Math.min(SR * 0.4, FORMANTS[o + 3] * 1.3), 0.9);
    this.phase = 0.0; this.lp = 0.0; this.lp2 = 0.0; this.age = 0.0;
    this.env = 0.0; this.tune(f); this.blow(1.0);
  }
  tune(f: f64): void { this.target = f; this.dt = Math.min(0.45, f / SR); }
  run(out: StaticArray<f64>, n: i32): void {
    const loud = this.loud();
    const brass = this.variant >= 6 && this.variant <= 10;
    // brass grows brighter as it grows louder, and each note starts from a little below
    const scoop = brass ? Math.max(0.0, 1.0 - this.age * 25.0) * 0.012 : 0.0;
    const dt = this.dt * (1.0 - scoop);
    this.age += <f64>n / SR;
    const open = Math.min(0.9, TWO_PI * (600.0 + this.target * 3.0 + 6000.0 * Math.pow(loud, this.rise) * (0.4 + this.ca)) / SR);
    const noisy = this.breath * 0.25;
    const pw = this.pw;
    for (let i = 0; i < n; i++) {
      const e = this.step();
      let t = this.phase + dt; if (t >= 1.0) t -= 1.0;
      this.phase = t;
      let t2 = t + pw; if (t2 >= 1.0) t2 -= 1.0;
      const pulse = (2.0 * t - 1.0 - blep(t, dt)) - (2.0 * t2 - 1.0 - blep(t2, dt));
      const env = brass ? e * e : e;
      this.lp += open * (pulse * env - this.lp);
      this.lp2 += open * (this.lp - this.lp2);
      const x = this.lp2;
      const y = this.g1 * this.f1.tick(x) + this.g2 * this.f2.tick(x) + this.g3 * this.f3.tick(x);
      unchecked(out[i] = y * 1.6 + x * 0.12 + this.air.tick(noise()) * noisy * e);
    }
  }
}
