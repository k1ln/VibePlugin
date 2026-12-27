// ---- choir -----------------------------------------------------------
// VoicForm: after the STK class VoicForm and its phoneme table, (c) Perry R. Cook and Gary P. Scavone
//   1995-2023 (STK licence); the recorded glottal pulse is replaced by its band-limited equivalent.
// FormantChoir: original (MIT): three detuned singers through five vowel formants.
// Tone controls: ca = vowel (aah, oh, oo, ee, mm), cb = how far apart the singers are.

// per vowel four formants: frequency, radius, dB
const PHONEMES: StaticArray<f64> = [
  770, 0.95, 0,   1153, 0.97, -9,    2450, 0.78, -29,  3140, 0.8, -39,
  637, 0.91, 0,   895, 0.9, -3,      2556, 0.95, -17,  3070, 0.91, -20,
  349, 0.986, -10, 918, 0.94, -20,   2350, 0.96, -27,  2731, 0.95, -33,
  273, 0.996, 10, 2086, 0.945, -16,  2754, 0.979, -12, 3270, 0.44, -17,
  265, 0.987, -10, 1176, 0.94, -22,  2352, 0.97, -20,  3277, 0.94, -31,
];
@inline function vowelOf(x: f64): i32 { return min(4, <i32>(clip(x, 0.0, 1.0) * 5.0)); }

class VoicForm extends Voice {
  q0: Biquad = new Biquad(); q1: Biquad = new Biquad(); q2: Biquad = new Biquad(); q3: Biquad = new Biquad();
  ph: f64 = 0.0; inc: f64 = 0.0; z: f64 = 0.0; pole: Pole = new Pole(); vowel: i32 = -1;
  g0: f64 = 1.0; g1: f64 = 1.0; g2: f64 = 1.0; g3: f64 = 1.0; drift: f64 = 0.0;
  private formant(q: Biquad, o: i32): f64 {
    const r = Math.pow(PHONEMES[o + 1], 44100.0 / SR);
    q.resonance(PHONEMES[o], r);
    return Math.pow(10.0, PHONEMES[o + 2] / 20.0);
  }
  start(f: f64): void {
    this.q0.clear(); this.q1.clear(); this.q2.clear(); this.q3.clear(); this.pole.clear();
    this.ph = 0.5 * noise() + 0.5; this.z = 0.0; this.drift = 0.0;
    const o = vowelOf(this.ca) * 12;
    this.g0 = this.formant(this.q0, o); this.g1 = this.formant(this.q1, o + 3);
    this.g2 = this.formant(this.q2, o + 6); this.g3 = this.formant(this.q3, o + 9);
    this.pole.set(0.97 - this.loud() * 0.2);
    this.env = 0.0; this.tune(f); this.blow(1.0);
  }
  tune(f: f64): void { this.inc = f / SR; }
  run(out: StaticArray<f64>, n: i32): void {
    const harmonics = <f64>max(1, min(40, <i32>(0.45 / this.inc)));
    const hiss = this.breath * 0.012;
    for (let i = 0; i < n; i++) {
      const e = this.step();
      this.drift = 0.9995 * this.drift + 0.0005 * noise();
      let p = this.ph + this.inc * (1.0 + this.drift * 0.25);
      if (p >= 1.0) p -= 1.0;
      this.ph = p;
      // all harmonics up to the limit, each equally strong: the recorded impulse of the STK
      const half = Math.sin(Math.PI * p);
      const pulse = Math.abs(half) < 1e-6 ? 1.0 : (Math.sin((2.0 * harmonics + 1.0) * Math.PI * p) / half - 1.0) / (2.0 * harmonics);
      const y0 = pulse * e;
      const diff = (y0 - (-0.9) * this.z) / 1.9; this.z = y0;
      const x = this.pole.tick(diff) * 4.0 + hiss * e * noise();
      const y = this.g0 * this.q0.tick(x) + this.g1 * this.q1.tick(x) + this.g2 * this.q2.tick(x) + this.g3 * this.q3.tick(x);
      unchecked(out[i] = y);
    }
  }
}

// five formants per vowel: frequency, bandwidth, level
const VOWELS: StaticArray<f64> = [
  700, 90, 1.0,  1150, 110, 0.5,  2700, 140, 0.09, 3400, 180, 0.07, 4500, 220, 0.02,
  450, 80, 1.0,  800, 90, 0.35,   2650, 130, 0.07, 3300, 160, 0.05, 4400, 200, 0.01,
  330, 60, 1.0,  750, 90, 0.14,   2400, 130, 0.02, 3100, 160, 0.01, 4300, 200, 0.005,
  300, 60, 1.0,  2100, 120, 0.2,  2800, 140, 0.16, 3500, 180, 0.07, 4600, 220, 0.03,
  250, 60, 1.0,  1000, 100, 0.05, 2200, 150, 0.02, 3200, 200, 0.008, 4400, 250, 0.003,
];

class FormantChoir extends Voice {
  q: StaticArray<Biquad> = new StaticArray<Biquad>(5); g: StaticArray<f64> = new StaticArray<f64>(5);
  p: StaticArray<f64> = new StaticArray<f64>(3); inc: StaticArray<f64> = new StaticArray<f64>(3);
  lfo: StaticArray<f64> = new StaticArray<f64>(3); tilt: f64 = 0.0;
  constructor() { super(); for (let i = 0; i < 5; i++) this.q[i] = new Biquad(); }
  start(f: f64): void {
    const o = vowelOf(this.ca) * 15;
    // low notes are sung by men: shorter formants
    const size = f < 180.0 ? 0.86 : f < 260.0 ? 0.93 : 1.0;
    for (let i = 0; i < 5; i++) {
      const q = this.q[i];
      q.clear();
      q.resonance(VOWELS[o + i * 3] * size, Math.exp(-Math.PI * VOWELS[o + i * 3 + 1] / SR));
      this.g[i] = VOWELS[o + i * 3 + 2];
    }
    for (let k = 0; k < 3; k++) { this.p[k] = 0.5 * noise() + 0.5; this.lfo[k] = 3.0 * noise(); }
    this.tilt = 0.0; this.env = 0.0; this.tune(f); this.blow(1.0);
  }
  tune(f: f64): void {
    for (let k = 0; k < 3; k++) this.inc[k] = f * Math.pow(2.0, <f64>(k - 1) * this.cb * 24.0 / 1200.0) / SR;
  }
  run(out: StaticArray<f64>, n: i32): void {
    const hiss = this.breath * 0.05;
    const open = Math.min(0.9, TWO_PI * (700.0 + 2200.0 * this.loud()) / SR);
    let w0 = 0.0, w1 = 0.0, w2 = 0.0;
    // each singer's own slow vibrato, updated per block
    for (let k = 0; k < 3; k++) {
      let l = this.lfo[k] + TWO_PI * (4.8 + 0.6 * <f64>k) * <f64>n / SR;
      if (l > TWO_PI) l -= TWO_PI;
      this.lfo[k] = l;
      const v = this.inc[k] * (1.0 + 0.006 * Math.sin(l));
      if (k == 0) w0 = v; else if (k == 1) w1 = v; else w2 = v;
    }
    for (let i = 0; i < n; i++) {
      const e = this.step();
      let a = this.p[0] + w0; if (a >= 1.0) a -= 1.0;
      let b = this.p[1] + w1; if (b >= 1.0) b -= 1.0;
      let c = this.p[2] + w2; if (c >= 1.0) c -= 1.0;
      this.p[0] = a; this.p[1] = b; this.p[2] = c;
      const saw = (2.0 * a - 1.0 - blep(a, w0)) + (2.0 * b - 1.0 - blep(b, w1)) + (2.0 * c - 1.0 - blep(c, w2));
      this.tilt += open * (saw * 0.33 + hiss * noise() - this.tilt);
      const x = this.tilt * e;
      let y = 0.0;
      for (let k = 0; k < 5; k++) y += unchecked(this.g[k]) * unchecked(this.q[k]).tick(x);
      unchecked(out[i] = y * 3.0);
    }
  }
}
