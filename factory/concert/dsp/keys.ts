// ---- organ -----------------------------------------------------------
// BeeThree: after the STK class BeeThree, (c) Perry R. Cook and Gary P. Scavone 1995-2023 (STK licence).
// PipeOrgan: original additive ranks (MIT). Tone controls: ca = registration.

class BeeThree extends Voice {
  p0: f64 = 0.0; p1: f64 = 0.0; p2: f64 = 0.0; p3: f64 = 0.0; z1: f64 = 0.0; z2: f64 = 0.0; fb: f64 = 0.0;
  f: f64 = 440.0; age: f64 = 0.0;
  start(f: f64): void {
    this.p0 = 0.0; this.p1 = 0.0; this.p2 = 0.0; this.p3 = 0.0; this.z1 = 0.0; this.z2 = 0.0; this.fb = 0.0;
    this.age = 0.0; this.env = 0.0; this.tune(f); this.blow(1.0);
  }
  tune(f: f64): void { this.f = f; }
  run(out: StaticArray<f64>, n: i32): void {
    const k = this.f / SR;
    const nyq = SR * 0.45;
    const g0 = 0.758, g1 = 0.758 * (0.4 + 1.2 * this.ca);
    const g2 = this.f * 3.006 < nyq ? 1.0 * (0.4 + 1.2 * this.ca) : 0.0;
    const g3 = this.f * 6.009 < nyq ? 0.758 * (0.2 + 1.6 * this.ca) : 0.0;
    for (let i = 0; i < n; i++) {
      const e = this.step();
      this.age += 1.0 / SR;
      this.p0 += k * 0.999; this.p1 += k * 1.997; this.p2 += k * 3.006; this.p3 += k * 6.009;
      this.p0 -= Math.floor(this.p0); this.p1 -= Math.floor(this.p1); this.p2 -= Math.floor(this.p2); this.p3 -= Math.floor(this.p3);
      // the percussive fourth operator settles to 0.4
      const e3 = 0.4 + 0.6 * Math.max(0.0, 1.0 - this.age * 1000.0);
      let t = 2.0 * g3 * e3 * Math.sin(TWO_PI * (this.p3 + this.fb));
      this.fb = 0.1 * (t - this.z2); this.z2 = this.z1; this.z1 = t;
      t += 2.0 * g2 * Math.sin(TWO_PI * this.p2) + g1 * Math.sin(TWO_PI * this.p1) + g0 * Math.sin(TWO_PI * this.p0);
      unchecked(out[i] = t * 0.125 * e);
    }
  }
}

// feet of the ranks as frequency ratios to 8', and their level in a full registration
const RANKS: StaticArray<f64> = [0.5, 1.0, 2.0, 3.0, 4.0, 5.04, 6.0, 8.0, 12.0, 16.0];
const RANKGAIN: StaticArray<f64> = [0.35, 1.0, 0.75, 0.4, 0.5, 0.14, 0.2, 0.28, 0.12, 0.1];

class PipeOrgan extends Voice {
  ph: StaticArray<f64> = new StaticArray<f64>(30); inc: StaticArray<f64> = new StaticArray<f64>(30);
  amp: StaticArray<f64> = new StaticArray<f64>(30); count: i32 = 0; chiff: Biquad = new Biquad(); age: f64 = 0.0;
  start(f: f64): void {
    for (let i = 0; i < 30; i++) this.ph[i] = 0.5 * noise();
    this.env = 0.0; this.age = 0.0; this.chiff.clear(); this.tune(f); this.blow(1.0);
  }
  tune(f: f64): void {
    let n = 0;
    const full = this.ca;
    for (let r = 0; r < 10; r++) {
      const fr = f * RANKS[r] * (1.0 + 0.0008 * <f64>((r * 7) % 5 - 2));
      // higher ranks join as the registration fills
      // the 16' rank only in a full registration
      const open = r == 0 ? clip((full - 0.65) * 5.0, 0.0, 1.0) : clip(full * 10.0 + 2.0 - <f64>(r < 2 ? 0 : r), 0.0, 1.0);
      if (open <= 0.0) continue;
      // each pipe: fundamental and two soft harmonics
      for (let h = 1; h <= 3; h++) {
        const fh = fr * <f64>h;
        if (fh > SR * 0.45 || n >= 30) break;
        this.inc[n] = fh / SR;
        this.amp[n] = RANKGAIN[r] * open * (h == 1 ? 1.0 : h == 2 ? 0.3 : 0.14) * 0.22;
        n++;
      }
    }
    this.count = n;
    this.chiff.resonance(Math.min(f * 4.0, SR * 0.4), 0.995);
  }
  run(out: StaticArray<f64>, n: i32): void {
    const count = this.count;
    const air = this.breath * 0.02;
    for (let i = 0; i < n; i++) {
      const e = this.step();
      let y = 0.0;
      for (let k = 0; k < count; k++) {
        let p = unchecked(this.ph[k]) + unchecked(this.inc[k]);
        if (p >= 1.0) p -= 1.0;
        unchecked(this.ph[k] = p);
        y += unchecked(this.amp[k]) * Math.sin(TWO_PI * p);
      }
      this.age += 1.0 / SR;
      const puff = this.age < 0.08 ? 0.25 * (1.0 - this.age / 0.08) : 0.0;
      y += this.chiff.tick(noise()) * (puff + air);
      unchecked(out[i] = y * e);
    }
  }
}
