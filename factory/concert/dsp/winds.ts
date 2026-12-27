// ---- woodwinds -------------------------------------------------------
// StkClarinet, StkBlowHole, StkSaxofony, StkFlute: after the STK classes of those names,
//   (c) Perry R. Cook and Gary P. Scavone 1995-2023 (STK licence).
// FaustFlute: after fluteModel in faustlibraries/physmodels.lib (GRAME, LGPL-2.1-or-later).
// BraidsBlown, BraidsFluted: after Braids, (c) Emilie Gillet (MIT).
// Tone controls: ca = reed stiffness / jet, cb = blowing position, breath = breath noise.

@inline function reed(pd: f64, slope: f64): f64 { return clip(0.7 + slope * pd, -1.0, 1.0); }
class StkClarinet extends Voice {
  line: Delay; x1: f64 = 0.0; nz: f64 = 0.0;
  constructor() { super(); this.line = new Delay(<i32>(SR / 36.0)); }
  start(f: f64): void { this.line.clear(); this.x1 = 0.0; this.env = 0.0; this.tune(f); this.blow(1.0); }
  tune(f: f64): void { this.line.set(SR / f * 0.5 - 1.5); }
  run(out: StaticArray<f64>, n: i32): void {
    const slope = -0.36 + 0.1 * this.ca;
    const target = 0.55 + 0.3 * this.loud();
    const noisy = this.breath * 0.3;
    for (let i = 0; i < n; i++) {
      let b = this.step() * target;
      b += b * noisy * noise();
      const x = this.line.last;
      const pd = -0.95 * 0.5 * (x + this.x1) - b;
      this.x1 = x;
      unchecked(out[i] = this.line.tick(b + pd * reed(pd, slope)));
    }
  }
}

class StkBlowHole extends Voice {
  d0: Delay; d1: Delay; d2: Delay; x1: f64 = 0.0; th: f64 = 0.0; thX: f64 = 0.0; nz: f64 = 0.0;
  thc: f64 = 0.0; scatter: f64 = 0.0;
  constructor() {
    super();
    this.d0 = new Delay(<i32>(SR / 1000.0)); this.d1 = new Delay(<i32>(SR / 36.0)); this.d2 = new Delay(<i32>(SR / 1000.0));
    const rb = 0.0075, rth = 0.003, te = 1.4 * rth;
    this.scatter = -rth * rth / (rth * rth + 2.0 * rb * rb);
    this.thc = (te * 2.0 * SR - 347.23) / (te * 2.0 * SR + 347.23);
  }
  start(f: f64): void {
    this.d0.clear(); this.d1.clear(); this.d2.clear();
    this.x1 = 0.0; this.th = 0.0; this.thX = 0.0; this.env = 0.0; this.tune(f); this.blow(1.0);
  }
  tune(f: f64): void {
    const half = SR / f * 0.5 - 3.5;
    // short bores (high notes) shrink the two fixed sections
    const k = Math.min(1.0, half / (18.0 * SR / 22050.0));
    const a = 5.0 * SR / 22050.0 * k, c = 4.0 * SR / 22050.0 * k;
    this.d0.set(a); this.d2.set(c); this.d1.set(Math.max(0.5, half - a - c));
  }
  run(out: StaticArray<f64>, n: i32): void {
    const slope = -0.36 + 0.1 * this.ca;
    const target = 0.55 + 0.3 * this.loud();
    const noisy = this.breath * 0.3;
    const c = this.thc;
    for (let i = 0; i < n; i++) {
      let b = this.step() * target;
      b += b * noisy * noise();
      const pd = this.d0.last - b;
      let pa = b + pd * reed(pd, slope);
      let pb = this.d1.last;
      unchecked(out[i] = this.d0.tick(pb));
      pb = this.d2.last;
      const temp = this.scatter * (pa + pb - 2.0 * this.th);
      const x = pa + temp;
      this.d2.tick(-0.95 * 0.5 * (x + this.x1));
      this.x1 = x;
      this.d1.tick(pb + temp);
      const hole = pa + pb - this.th + temp;
      let y = c * hole - this.thX + c * this.th;
      if (Math.abs(y) < 1e-18) y = 0.0;
      this.thX = hole; this.th = y;
    }
  }
}

class StkSaxofony extends Voice {
  d0: Delay; d1: Delay; x1: f64 = 0.0;
  constructor() { super(); const n = <i32>(SR / 18.0); this.d0 = new Delay(n); this.d1 = new Delay(n); }
  start(f: f64): void { this.d0.clear(); this.d1.clear(); this.x1 = 0.0; this.env = 0.0; this.tune(f); this.blow(1.0); }
  tune(f: f64): void {
    const d = Math.max(2.0, SR / f - 1.5);
    const pos = 0.36 + this.cb * 0.18;
    this.d0.set((1.0 - pos) * d); this.d1.set(pos * d);
  }
  run(out: StaticArray<f64>, n: i32): void {
    const slope = 0.27 + 0.1 * this.ca;
    const target = 0.55 + 0.3 * this.loud();
    const noisy = this.breath * 0.3;
    for (let i = 0; i < n; i++) {
      let b = this.step() * target;
      b += b * noisy * noise();
      const x = this.d0.last;
      const temp = -0.95 * 0.5 * (x + this.x1);
      this.x1 = x;
      const y = temp - this.d1.last;
      const pd = b - y;
      this.d1.tick(temp);
      this.d0.tick(b - pd * reed(pd, slope) - temp);
      unchecked(out[i] = 0.3 * y);
    }
  }
}

class StkFlute extends Voice {
  bore: Delay; jet: Delay; flt: Pole = new Pole(); dc: Blocker = new Blocker();
  constructor() { super(); const n = <i32>(SR / 36.0 * 1.6); this.bore = new Delay(n); this.jet = new Delay(n); }
  start(f: f64): void {
    this.bore.clear(); this.jet.clear(); this.flt.clear(); this.dc.clear();
    this.flt.set(0.7 - 0.1 * 22050.0 / SR);
    this.env = 0.0; this.tune(f); this.blow(1.0);
  }
  tune(f: f64): void {
    const lf = f * 0.66666;
    const d = Math.max(2.0, SR / lf - polePhase(0.7 - 0.1 * 22050.0 / SR, lf) - 1.0);
    this.bore.set(d); this.jet.set(d * (0.295 + 0.05 * this.ca));
  }
  run(out: StaticArray<f64>, n: i32): void {
    const target = 1.05 + 0.2 * this.loud();
    const noisy = this.breath * 0.25;
    for (let i = 0; i < n; i++) {
      let b = this.step() * target;
      b += b * noisy * noise();
      const temp = -this.flt.tick(this.bore.last);
      const pd = this.jet.tick(b - 0.5 * temp);
      const j = clip(pd * (pd * pd - 1.0), -1.0, 1.0);
      unchecked(out[i] = 0.3 * this.bore.tick(this.dc.tick(j) + 0.5 * temp));
    }
  }
}

class FaustFlute extends Voice {
  head: Delay; foot: Delay; flt: Pole = new Pole(); dc: Blocker = new Blocker();
  private pole(f: f64): f64 { return Math.pow(0.7, 44100.0 / SR) * clip(800.0 / f, 0.25, 1.0); }
  constructor() { super(); const n = <i32>(SR / 36.0 * 1.6); this.head = new Delay(n); this.foot = new Delay(n); }
  start(f: f64): void {
    this.head.clear(); this.foot.clear(); this.flt.clear(); this.dc.clear();
    this.flt.set(this.pole(f));
    this.env = 0.0; this.tune(f); this.blow(1.0);
  }
  tune(f: f64): void {
    const w = TWO_PI * f / SR;
    const emb = 0.27 + (this.ca - 0.5) * 0.05;
    const d = polePhase(this.pole(f), f);
    const n = Math.max(8.0, (TWO_PI / w - 2.0 - 1.381 * d) / (0.7952 * (1.0 - emb / 2.0)));
    this.head.set(Math.max(1.0, n * emb - 1.0)); this.foot.set(Math.max(1.0, n * (1.0 - emb) - 1.0));
  }
  run(out: StaticArray<f64>, n: i32): void {
    const target = 0.82 + 0.08 * this.loud();
    const noisy = this.breath * 0.06;
    for (let i = 0; i < n; i++) {
      let b = this.step() * target;
      b += b * noisy * noise();
      const h = 0.95 * this.head.last;
      const ft = 0.95 * this.flt.tick(this.foot.last);
      const x = b - 0.5 * h;
      const toFoot = clip(x * (x * x - 1.0), -1.0, 1.0) + 0.5 * ft;
      this.foot.tick(toFoot);
      this.head.tick(ft);
      unchecked(out[i] = 0.3 * this.dc.tick(toFoot + ft));
    }
  }
}

class BraidsBlown extends Voice {
  line: Delay; prev: f64 = 0.0; y: f64 = 0.0; c: f64 = 0.4;
  constructor() { super(); this.line = new Delay(<i32>(SR / 36.0)); }
  start(f: f64): void {
    this.line.clear(); this.prev = 0.0; this.y = 0.0;
    this.c = 1.0 - Math.pow(1.0 - Math.min(0.7, 0.4 * f / 440.0), 96000.0 / SR);
    this.env = 0.0; this.tune(f); this.blow(1.0);
  }
  tune(f: f64): void { this.line.set(Math.max(1.0, SR / f * 0.5 - 1.5)); }
  run(out: StaticArray<f64>, n: i32): void {
    const slope = -0.34 + 0.08 * this.ca;
    const target = 0.68 + 0.16 * this.loud();
    const noisy = this.breath * 0.3;
    for (let i = 0; i < n; i++) {
      const b = this.step() * target * (1.0 + noisy * noise());
      const v = this.line.last;
      const pd = -0.95 * 0.5 * (v + this.prev) - b;
      this.prev = v;
      const o = clip(pd * reed(pd, slope) + b, -1.0, 1.0);
      this.line.tick(o);
      this.y += this.c * (o - this.y);
      unchecked(out[i] = this.y);
    }
  }
}

class BraidsFluted extends Voice {
  bore: Delay; jet: Delay; lp: f64 = 0.0; x0: f64 = 0.0; y0: f64 = 0.0; age: f64 = 0.0; c: f64 = 0.4; pole: f64 = 0.99;
  constructor() { super(); this.bore = new Delay(<i32>(SR / 36.0 * 2.0)); this.jet = new Delay(<i32>(SR / 36.0)); }
  start(f: f64): void {
    this.bore.clear(); this.jet.clear(); this.lp = 0.0; this.x0 = 0.0; this.y0 = 0.0; this.age = 0.0;
    this.c = 1.0 - Math.pow(1.0 - Math.min(0.7, 0.4 * f / 440.0), 96000.0 / SR);
    this.pole = Math.pow(0.99, 96000.0 / SR);
    this.env = 0.0; this.tune(f); this.blow(1.0);
  }
  tune(f: f64): void {
    const total = Math.max(4.0, SR / f * 2.0 - 2.0);
    const j = total * (60.0 + this.ca * 6.0) / 256.0;
    this.jet.set(j); this.bore.set(total - j);
  }
  run(out: StaticArray<f64>, n: i32): void {
    const target = 0.95 + 0.2 * this.loud();
    const noisy = this.breath * 0.2;
    const up = 1.0 / (0.005 * SR);
    for (let i = 0; i < n; i++) {
      if (this.age < 20.0) this.age += up;
      const puff = this.age < 1.0 ? 1.0 : Math.max(1.0, 1.25 - (this.age - 1.0) * 0.05);
      let b = this.step() * target * puff;
      b += b * noisy * noise();
      const bv = this.bore.last, jv = this.jet.last;
      this.lp = -this.c * bv + (1.0 - this.c) * this.lp;
      this.y0 = this.pole * this.y0 + this.lp - this.x0;
      this.x0 = this.lp;
      const r = this.y0;
      this.jet.tick(b - 0.5 * r);
      const x = clip(jv, 0.0, 2.0);
      this.bore.tick(clip(Math.min(1.0, x * x * x - x) + 0.5 * r, -2.0, 2.0));
      unchecked(out[i] = 0.5 * bv);
    }
  }
}
