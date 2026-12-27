// ---- bowed strings ---------------------------------------------------
// StkBowed: after the STK class Bowed, (c) Perry R. Cook and Gary P. Scavone 1995-2023 (STK licence).
// FaustViolin: after violinModel in faustlibraries/physmodels.lib (GRAME, LGPL-2.1-or-later).
// BraidsBowed: after Braids RenderBowed, (c) Emilie Gillet (MIT).
// Tone controls: ca = bow pressure, cb = bow position, breath = bow noise.
// voice.shape = size of the body: 1 violin, lower for viola, cello and bass.

/** Move one body resonance (z^2 + c1 z + c2) to another size: every pole and zero w becomes w^s. */
function scaleQuad(c1: f64, c2: f64, s: f64, out: StaticArray<f64>): void {
  const disc = c1 * c1 - 4.0 * c2;
  if (disc < 0.0) {
    const r = Math.sqrt(c2), th = Math.acos(clip(-c1 / (2.0 * r), -1.0, 1.0));
    const r2 = Math.pow(r, s), th2 = Math.min(th * s, 3.1);
    out[0] = -2.0 * r2 * Math.cos(th2); out[1] = r2 * r2;
  } else {
    const q = Math.sqrt(disc);
    let a = (-c1 + q) * 0.5, b = (-c1 - q) * 0.5;
    a = a < 0.0 ? -Math.pow(-a, s) : Math.pow(a, s); b = b < 0.0 ? -Math.pow(-b, s) : Math.pow(b, s);
    out[0] = -(a + b); out[1] = a * b;
  }
}
const quadZ = new StaticArray<f64>(2);
const quadP = new StaticArray<f64>(2);
function scaledBody(q: Biquad, b0: f64, b1: f64, b2: f64, a1: f64, a2: f64, s: f64): void {
  scaleQuad(b1 / b0, b2 / b0, s, quadZ);
  scaleQuad(a1, a2, s, quadP);
  q.set(b0, b0 * quadZ[0], b0 * quadZ[1], quadP[0], quadP[1]);
}

class StkBowed extends Voice {
  neck: Delay; bridge: Delay; flt: Pole = new Pole();
  b0: Biquad = new Biquad(); b1: Biquad = new Biquad(); b2: Biquad = new Biquad();
  b3: Biquad = new Biquad(); b4: Biquad = new Biquad(); b5: Biquad = new Biquad();
  bodyFor: f64 = 0.0; nz: f64 = 0.0;
  constructor() {
    super();
    const n = <i32>(SR / 18.0);
    this.neck = new Delay(n); this.bridge = new Delay(n);
  }
  body(): void {
    if (this.bodyFor == this.shape) return;
    this.bodyFor = this.shape;
    const s = this.shape * 44100.0 / SR;
    scaledBody(this.b0, 1.0, 1.5667, 0.3133, -0.5509, -0.3925, s);
    scaledBody(this.b1, 1.0, -1.9537, 0.9542, -1.6357, 0.8697, s);
    scaledBody(this.b2, 1.0, -1.6683, 0.8852, -1.7674, 0.8735, s);
    scaledBody(this.b3, 1.0, -1.8585, 0.9653, -1.8498, 0.9516, s);
    scaledBody(this.b4, 1.0, -1.9299, 0.9621, -1.9354, 0.9590, s);
    scaledBody(this.b5, 1.0, -1.98, 0.9888, -1.9867, 0.9923, s);
  }
  start(f: f64): void {
    this.body();
    this.neck.clear(); this.bridge.clear(); this.flt.clear();
    this.b0.clear(); this.b1.clear(); this.b2.clear(); this.b3.clear(); this.b4.clear(); this.b5.clear();
    this.flt.set(0.75 - 0.2 * 22050.0 / SR);
    this.nz = 0.0;
    this.tune(f);
    this.env = 0.0; this.blow(1.0);
  }
  tune(f: f64): void {
    const base = Math.max(1.0, SR / f - 4.0);
    const beta = 0.07 + this.cb * 0.114; // 0.127 at the middle
    this.bridge.set(base * beta); this.neck.set(base * (1.0 - beta));
  }
  run(out: StaticArray<f64>, n: i32): void {
    // high notes need a firmer bow, or the string breaks into its octave
    const slope = 5.0 - 4.0 * Math.min(0.95, 0.38 + 0.55 * this.ca + clip((this.freq - 550.0) / 900.0, 0.0, 0.35));
    const vmax = 0.03 + 0.2 * this.loud();
    const noisy = this.breath * 0.5;
    for (let i = 0; i < n; i++) {
      const e = this.step();
      this.nz += 0.3 * (noise() - this.nz);
      const bow = vmax * e * (1.0 + noisy * this.nz);
      const br = -0.95 * this.flt.tick(this.bridge.last);
      const nut = -this.neck.last;
      const dv = bow - br - nut;
      let t = Math.abs((dv + 0.001) * slope) + 0.75;
      t *= t; t = clip(1.0 / (t * t), 0.01, 0.98);
      const v = e > 0.001 ? dv * t : 0.0;
      this.neck.tick(br + v); this.bridge.tick(nut + v);
      const y = this.b5.tick(this.b4.tick(this.b3.tick(this.b2.tick(this.b1.tick(this.b0.tick(this.bridge.last))))));
      unchecked(out[i] = 0.1248 * y);
    }
  }
}

class FaustViolin extends Voice {
  neck: Delay; bridge: Delay; res: Biquad = new Biquad(); dc: Blocker = new Blocker();
  n1: f64 = 0.0; n2: f64 = 0.0; r1: f64 = 0.0; r2: f64 = 0.0; nz: f64 = 0.0;
  rhoN: f64 = 0.0; rhoB: f64 = 0.0;
  constructor() {
    super();
    const n = <i32>(SR / 18.0);
    this.neck = new Delay(n); this.bridge = new Delay(n);
  }
  start(f: f64): void {
    this.neck.clear(); this.bridge.clear(); this.res.clear(); this.dc.clear();
    this.n1 = 0.0; this.n2 = 0.0; this.r1 = 0.0; this.r2 = 0.0; this.nz = 0.0;
    this.rhoN = Math.pow(0.001, 1.0 / (320.0 * 18.0));
    this.rhoB = Math.pow(0.001, 1.0 / (320.0 * 2.0));
    this.res.resonance(500.0 * this.shape, Math.exp(-Math.PI * 250.0 * this.shape / SR));
    this.tune(f);
    this.env = 0.0; this.blow(1.0);
  }
  tune(f: f64): void {
    const base = Math.max(2.0, SR / f - 4.0);
    const beta = 0.09 + this.cb * 0.12;
    this.bridge.set(base * beta); this.neck.set(base * (1.0 - beta));
  }
  run(out: StaticArray<f64>, n: i32): void {
    const slope = 5.0 - 4.0 * Math.min(0.95, 0.3 + 0.55 * this.ca + clip((this.freq - 550.0) / 900.0, 0.0, 0.3));
    const vmax = 0.05 + 0.3 * this.loud();
    const noisy = this.breath * 0.5;
    for (let i = 0; i < n; i++) {
      const e = this.step();
      this.nz += 0.3 * (noise() - this.nz);
      const bow = vmax * e * (1.0 + noisy * this.nz);
      // reflections: the STK two-zero string filter, sharper at the nut than at the bridge
      const xb = this.bridge.last, xn = this.neck.last;
      const br = -this.rhoB * (0.6 * this.r1 + 0.2 * (xb + this.r2));
      const nut = -this.rhoN * (0.8 * this.n1 + 0.1 * (xn + this.n2));
      this.r2 = this.r1; this.r1 = xb; this.n2 = this.n1; this.n1 = xn;
      const dv = bow - br - nut;
      let t = Math.abs(dv * slope) + 0.75;
      t *= t; t = Math.min(1.0, 1.0 / (t * t));
      const v = e > 0.001 ? dv * t : 0.0;
      this.neck.tick(br + v); this.bridge.tick(nut + v);
      const y = this.res.tick(this.bridge.last);
      unchecked(out[i] = this.dc.tick(y * 0.7 + this.bridge.last * 0.15));
    }
  }
}

class BraidsBowed extends Voice {
  neck: Delay; bridge: Delay; body: Biquad = new Biquad();
  lp: f64 = 0.0; a: f64 = 0.0; age: f64 = 0.0; nz: f64 = 0.0;
  constructor() {
    super();
    const n = <i32>(SR / 18.0);
    this.neck = new Delay(n); this.bridge = new Delay(n);
  }
  start(f: f64): void {
    this.neck.clear(); this.bridge.clear(); this.body.clear();
    this.lp = 0.0; this.age = 0.0;
    this.a = Math.pow(18022.0 / 32768.0, 48000.0 / SR);
    scaleQuad(-1.6963, 0.7224, this.shape * 48000.0 / SR, quadP);
    this.body.set(0.2, 0.0, -0.2, quadP[0], quadP[1]);
    this.tune(f);
    this.env = 0.0; this.blow(1.0);
  }
  tune(f: f64): void {
    const d = Math.max(4.0, SR / f - 3.0);
    const br = d * (18.0 + this.cb * 39.0) / 256.0;
    this.bridge.set(br); this.neck.set(d - br);
  }
  run(out: StaticArray<f64>, n: i32): void {
    const k = Math.max(32.0, 140.0 - this.ca * 80.0 - clip((this.freq - 550.0) / 12.0, 0.0, 50.0)) / 32.0;
    const vmax = 0.08 + 0.14 * this.loud();
    const a = this.a, noisy = this.breath * 0.4;
    const bite = 1.0 / (0.025 * SR);
    for (let i = 0; i < n; i++) {
      const e = this.step();
      if (this.age < 2.0) this.age += bite;
      // the bow bites a little harder in the first 25 ms
      const acc = this.age < 1.0 ? this.age * 1.25 : Math.max(1.0, 1.5 - this.age * 0.25);
      this.nz += 0.3 * (noise() - this.nz);
      const bv = this.bridge.last, nv = this.neck.last;
      this.lp = bv * (1.0 - a) * 0.9765 + this.lp * a;
      const br = -this.lp, nut = -nv;
      const dv = vmax * e * acc * (1.0 + noisy * this.nz) - br - nut;
      let t = Math.min(4.0, Math.abs(dv) * k) + 0.75;
      t *= t; t = Math.min(1.0, 1.0 / (t * t));
      const v = e > 0.001 ? t * dv : 0.0;
      this.neck.tick(br + v); this.bridge.tick(nut + v);
      unchecked(out[i] = this.body.tick(bv));
    }
  }
}
