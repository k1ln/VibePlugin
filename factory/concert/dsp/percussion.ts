// ---- orchestral percussion, one instrument per key (General MIDI drum map) ----
// Drums and metals: original modal and noise models (MIT). Tambourine, maracas, sleigh bells:
// after the STK class Shakers, (c) Perry R. Cook and Gary P. Scavone 1995-2023 (STK licence).

class Kit extends Modes {
  // noise part
  n1: Biquad = new Biquad(); n2: Biquad = new Biquad();
  lvl: f64 = 0.0; lvlK: f64 = 0.0; wire: f64 = 0.0;
  // shaker part
  energy: f64 = 0.0; sound: f64 = 0.0; sysK: f64 = 0.0; soundK: f64 = 0.0; objects: f64 = 0.0;
  r1: Biquad = new Biquad(); r2: Biquad = new Biquad(); r3: Biquad = new Biquad();

  private burst(seconds: f64, level: f64, low: f64, high: f64): void {
    this.n1.highpass(low, 0.7); this.n2.lowpass(high, 0.7); this.lvl = level; this.lvlK = t60(seconds);
  }
  private metal(f: f64, partials: i32, seconds: f64, amp: f64): void {
    let fr = f;
    for (let i = 0; i < partials; i++) {
      this.mode(fr * (1.0 + 0.11 * noise()), amp * (0.5 + 0.5 * Math.abs(noise())), seconds * (0.5 + 0.5 * Math.abs(noise())));
      fr *= 1.19;
    }
  }
  private drum(f: f64, seconds: f64, amp: f64): void {
    this.mode(f, amp, seconds); this.mode(f * 1.59, amp * 0.5, seconds * 0.6);
    this.mode(f * 2.14, amp * 0.3, seconds * 0.45); this.mode(f * 2.30, amp * 0.2, seconds * 0.4); this.mode(f * 2.92, amp * 0.1, seconds * 0.3);
  }
  private shaker(f1: f64, r1: f64, g1: f64, f2: f64, f3: f64, objects: f64, system: f64, sound: f64, energy: f64): void {
    const k = 44100.0 / SR;
    this.pole(this.r1, f1, Math.pow(r1, k), g1); this.pole(this.r2, f2, Math.pow(0.99, k), 0.8); this.pole(this.r3, f3, Math.pow(0.99, k), 1.0);
    this.sysK = Math.pow(system, k); this.soundK = Math.pow(sound, k); this.objects = objects / 1024.0 * k;
    this.energy = energy;
  }
  private pole(q: Biquad, f: f64, r: f64, g: f64): void { q.clear(); q.set(g * (1.0 - r), 0.0, 0.0, -2.0 * r * Math.cos(TWO_PI * Math.min(f, SR * 0.45) / SR), r * r); }

  start(f: f64): void {
    this.reset();
    this.n1.clear(); this.n2.clear();
    this.lvl = 0.0; this.wire = 0.0; this.energy = 0.0; this.sound = 0.0; this.objects = 0.0;
    const k = <i32>Math.round(this.key);
    const v = this.loud();
    this.mallet.strike(malletSeconds(this.ca, v), v);
    if (k == 35 || k == 36) {                       // bass drum
      this.mallet.strike(0.006, v); this.drum(k == 35 ? 46.0 : 55.0, 1.3, 1.1); this.burst(0.06, v * 0.25, 30.0, 700.0);
    } else if (k == 38 || k == 40) {                // snare drum
      this.drum(185.0, 0.14, 0.45); this.burst(0.22, v * 0.6, 900.0, 9000.0);
    } else if (k == 37 || k == 75 || k == 76 || k == 77) { // side stick, claves, wood blocks
      const b = k == 37 ? 820.0 : k == 75 ? 2500.0 : k == 76 ? 1050.0 : 780.0;
      this.mode(b, 0.8, 0.06); this.mode(b * 2.71, 0.3, 0.03);
    } else if (k == 42 || k == 44) {                // closed hi-hat
      this.burst(0.07, v * 0.4, 7000.0, 16000.0); this.metal(3300.0, 8, 0.07, 0.05);
    } else if (k == 46) {                           // open hi-hat
      this.burst(0.5, v * 0.35, 6500.0, 16000.0); this.metal(3300.0, 8, 0.5, 0.05);
    } else if (k == 49 || k == 57 || k == 52 || k == 55) { // cymbals
      const s = k == 55 ? 1.0 : k == 52 ? 1.8 : 3.6;
      this.burst(s * 0.8, v * 0.45, k == 52 ? 1500.0 : 3000.0, 15000.0); this.metal(k == 57 ? 330.0 : 390.0, 20, s, 0.07);
    } else if (k == 51 || k == 59 || k == 53) {     // ride
      this.metal(k == 53 ? 900.0 : 520.0, 14, 2.5, 0.09); this.burst(0.4, v * 0.08, 5000.0, 14000.0);
    } else if (k == 80 || k == 81) {                // triangle
      const s = k == 80 ? 0.15 : 3.2;
      this.mode(4150.0, 0.25, s); this.mode(5930.0, 0.2, s * 0.8); this.mode(7810.0, 0.18, s * 0.7); this.mode(10350.0, 0.12, s * 0.6); this.mode(12600.0, 0.08, s * 0.4);
    } else if (k == 56) {                           // cowbell
      this.mode(560.0, 0.5, 0.35); this.mode(845.0, 0.4, 0.3); this.mode(1685.0, 0.15, 0.2);
    } else if (k == 54) {                           // tambourine
      this.shaker(2300.0, 0.96, 0.1, 5600.0, 8100.0, 32.0, 0.9985, 0.95, v); this.burst(0.02, v * 0.15, 4000.0, 14000.0);
    } else if (k == 70 || k == 69) {                // maracas, cabasa
      this.shaker(3200.0, 0.96, 1.0, 6400.0, 9000.0, 25.0, 0.999, 0.95, v);
    } else if (k == 83 || k == 82) {                // sleigh bells, shaker
      this.shaker(2500.0, 0.99, 1.0, 5300.0, 6500.0, 32.0, 0.9994, 0.97, v);
    } else if (k >= 41 && k <= 50) {                // toms
      this.drum(80.0 * Math.pow(2.0, <f64>(k - 41) / 12.0), 0.6, 0.8); this.burst(0.05, v * 0.15, 100.0, 4000.0);
    } else if (k >= 60 && k <= 66) {                // bongos, congas, timbales
      this.drum(k == 60 ? 392.0 : k == 61 ? 294.0 : k == 62 || k == 63 ? 262.0 : k == 64 ? 196.0 : k == 65 ? 330.0 : 247.0, k == 62 ? 0.08 : 0.3, 0.7);
      this.burst(0.03, v * 0.2, 800.0, 7000.0);
    } else {
      this.drum(f, 0.3, 0.6); this.burst(0.05, v * 0.15, 500.0, 8000.0);
    }
  }

  run(out: StaticArray<f64>, n: i32): void {
    super.run(out, n);
    for (let i = 0; i < n; i++) {
      let y = 0.0;
      if (this.lvl > 1e-5) { y = this.n2.tick(this.n1.tick(noise())) * this.lvl; this.lvl *= this.lvlK; }
      if (this.energy > 0.001 || this.sound > 1e-5) {
        this.energy *= this.sysK;
        if (Math.abs(noise()) < this.objects) this.sound += this.energy * 0.6;
        this.sound *= this.soundK;
        const x = this.sound * noise();
        y += this.r1.tick(x) + this.r2.tick(x) + this.r3.tick(x);
      }
      unchecked(out[i] += y);
    }
  }
}
