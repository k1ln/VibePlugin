// ---- piano -----------------------------------------------------------
// CommutedPiano: after the FAUST-STK commuted piano, (c) Romain Michon (MIT style, STK-4.3).
// HammerPiano: after the hammer and string model of mathsound, https://github.com/albos-inc/mathsound,
//   (c) 2026 Albos Inc. (MIT or Apache-2.0): felt hammer on coupled waveguide strings.
// Tone controls: ca = hammer hardness, cb = detuning of the strings.

@inline function db(x: f64): f64 { return Math.pow(10.0, 0.05 * x); }

class CommutedPiano extends Voice {
  a: Delay; b: Delay;
  k: i32 = 0; high: bool = false; dry: f64 = 0.0; drySlow: f64 = 0.0; pedal: f64 = 0.0;
  fUp: f64 = 0.0; fDry: f64 = 0.0; pedUp: f64 = 0.0; dryValue: f64 = 0.15; pedValue: f64 = 0.0; makeup: f64 = 1.0;
  h1: f64 = 0.0; h2: f64 = 0.0; h3: f64 = 0.0; h4: f64 = 0.0; hp: f64 = 0.0; hg: f64 = 0.0;
  dcb0: f64 = 1.0; dca1: f64 = -0.99; dcx: f64 = 0.0; dcy: f64 = 0.0; hx: f64 = 0.0; ox: f64 = 0.0; oy: f64 = 0.0;
  // coupled strings
  fa: f64 = 0.0; fb: f64 = 0.0; st: f64 = 0.0; g: f64 = 0.9996;
  p1x: f64 = 0.0; p1y: f64 = 0.0; p2x: f64 = 0.0; p2y: f64 = 0.0; p3x: f64 = 0.0; p3y: f64 = 0.0;
  q1x: f64 = 0.0; q1y: f64 = 0.0; q2x: f64 = 0.0; q2y: f64 = 0.0; q3x: f64 = 0.0; q3y: f64 = 0.0;
  cb0: f64 = 0.0; cb1: f64 = 0.0; ca1: f64 = 0.0; cx: f64 = 0.0; cy: f64 = 0.0;
  eqg: f64 = 1.0; eq: Biquad = new Biquad();
  q1: Biquad = new Biquad(); q2: Biquad = new Biquad(); q3: Biquad = new Biquad(); q4: Biquad = new Biquad();
  note: f64 = 60.0; released: bool = false;

  constructor() { super(); const n = <i32>(SR / 25.0); this.a = new Delay(n); this.b = new Delay(n); }

  start(f: f64): void {
    const note = Math.round(hzMidi(f));
    this.note = note; this.released = false;
    this.high = note >= 88.0;
    this.a.clear(); this.b.clear(); this.eq.clear(); this.q1.clear(); this.q2.clear(); this.q3.clear(); this.q4.clear();
    this.k = 0; this.dry = 0.0; this.pedal = 0.0;
    this.h1 = 0.0; this.h2 = 0.0; this.h3 = 0.0; this.h4 = 0.0; this.dcx = 0.0; this.dcy = 0.0; this.hx = 0.0; this.ox = 0.0; this.oy = 0.0;
    this.fa = 0.0; this.fb = 0.0; this.p1x = 0.0; this.p1y = 0.0; this.p2x = 0.0; this.p2y = 0.0; this.p3x = 0.0; this.p3y = 0.0;
    this.q1x = 0.0; this.q1y = 0.0; this.q2x = 0.0; this.q2y = 0.0; this.q3x = 0.0; this.q3y = 0.0; this.cx = 0.0; this.cy = 0.0;
    const vel = this.loud();
    // The tables fall by 40 to 70 dB from the hardest blow to a soft one, far more than the other
    // instruments here, most at the top. This brings the span to about 25 dB; 0.8 is unchanged.
    const top = clip((Math.round(hzMidi(f)) - 60.0) / 30.0, 0.0, 1.0);
    this.makeup = Math.pow(0.8 / Math.max(0.15, vel), 1.5 + 2.5 * top * top);
    this.g = 0.9996;
    // soundboard excitation envelopes
    const cut = Math.max(0.05, lookup(P_DryTapAmpT60, note) * (0.4 + 0.6 * vel));
    this.fDry = Math.exp(-7.0 / (cut * SR));
    this.pedValue = lookup(P_SustainPedalLevel, note) * 0.2;
    this.pedUp = Math.exp(-1.0 / (0.01 * SR));
    // hammer: four one-pole filters, opening up with the velocity
    const bright = (this.ca - 0.5) * 0.5;
    const loudPole = lookup(P_LoudPole, note) - bright * 0.25 + 0.02;
    const softPole = lookup(P_PoleValue, note);
    this.hp = clip(softPole + (loudPole - softPole) * vel, 0.0, 0.999);
    const softGain = lookup(P_SoftGain, note);
    this.hg = softGain + (lookup(P_LoudGain, note) - softGain) * vel;
    this.dca1 = lookup(P_DCBa1, note); this.dcb0 = 1.0 - this.dca1;
    this.st = 0.28 * 3.7 * lookup(P_StiffnessCoefficient, note);
    const eqb = lookup(P_EQBandWidthFactor, note) * f, eqt = f / lookup(P_StrikePosition, note);
    const r = Math.min(0.999, eqb / SR);
    this.eqg = lookup(P_EQGain, note);
    this.eq.set(0.5 - 0.5 * r * r, 0.0, -(0.5 - 0.5 * r * r), -2.0 * r * Math.cos(TWO_PI * eqt / SR), r * r);
    if (this.high) {
      const r11 = db(lookup(P_r1_1db, note) / SR), r12 = db(lookup(P_r1_2db, note) / SR);
      const r2 = db(lookup(P_r2db, note) / SR), r3 = db(lookup(P_r3db, note) / SR);
      const e = db(lookup(P_SecondStageAmpRatio, note));
      const g4 = lookup(P_Bq4_gEarBalled, note) / 0.5;
      const w = TWO_PI * f / SR;
      this.q1.set(g4, 0.0, 0.0, -2.0 * r3 * Math.cos(w * lookup(P_ThirdPartialFactor, note)), r3 * r3);
      this.q2.set(g4, 0.0, 0.0, -2.0 * r2 * Math.cos(w * lookup(P_SecondPartialFactor, note)), r2 * r2);
      this.q3.set(1.0, -2.0 * (e * r11 + (1.0 - e) * r12) * Math.cos(w), e * r11 * r11 + (1.0 - e) * r12 * r12, -2.0 * r11 * Math.cos(w), r11 * r11);
      this.q4.set(1.0, 0.0, 0.0, -2.0 * r12 * Math.cos(w), r12 * r12);
    }
    this.tune(f);
  }

  private stringDelay(f: f64): f64 {
    const wt = f * TWO_PI / SR, s = this.st;
    const ap = Math.atan2((s * s - 1.0) * Math.sin(wt), 2.0 * s + (s * s + 1.0) * Math.cos(wt));
    const b0 = 1.0 + 2.0 * this.cb0, b1 = this.ca1 + 2.0 * this.cb1, a1 = this.ca1;
    const pz = Math.atan2(-b1 * Math.sin(wt) * (1.0 + a1 * Math.cos(wt)) + a1 * Math.sin(wt) * (b0 + b1 * Math.cos(wt)),
      (b0 + b1 * Math.cos(wt)) * (1.0 + a1 * Math.cos(wt)) + b1 * Math.sin(wt) * a1 * Math.sin(wt));
    return Math.max(1.0, (TWO_PI + 3.0 * ap + pz) / wt - 1.0);
  }

  tune(f: f64): void {
    if (this.high) return;
    const note = this.note;
    const g = Math.pow(10.0, lookup(P_SingleStringDecayRate, note) / f / 20.0);
    const b = lookup(P_SingleStringZero, note), a = lookup(P_SingleStringPole, note);
    const d = 3.0 * (1.0 - b) - g * (1.0 - a);
    this.cb0 = 2.0 * (g * (1.0 - a) - (1.0 - b)) / d;
    this.cb1 = 2.0 * (a * (1.0 - b) - g * (1.0 - a) * b) / d;
    this.ca1 = (g * (1.0 - a) * b - 3.0 * a * (1.0 - b)) / d;
    const hz = lookup(P_DetuningHz, note) * this.cb * 2.0;
    this.a.set(this.stringDelay(f + 0.5 * hz));
    this.b.set(this.stringDelay(f - 0.5 * hz));
  }

  release(): void { this.released = true; this.g = lookup(P_ReleaseLoopGain, this.note) * 0.9; }

  run(out: StaticArray<f64>, n: i32): void {
    const attack = <i32>(0.01 * SR);
    const fAtt = Math.exp(-3.5), slow = Math.exp(-1.0 / (2.0 * SR)), rel = Math.exp(-7.0 / (1.4 * SR));
    const s = this.st, hp = this.hp, hb = (1.0 - hp) * this.hg;
    for (let i = 0; i < n; i++) {
      const k = this.k;
      if (k < 2) this.dry = fAtt * this.dry + (1.0 - fAtt) * this.dryValue;
      else this.dry *= this.fDry;
      if (this.released) this.pedal *= rel;
      else if (k < attack) this.pedal = this.pedUp * this.pedal + (1.0 - this.pedUp) * this.pedValue;
      else this.pedal *= slow;
      if (k < 1000000) this.k = k + 1;
      let x = (this.dry + this.pedal) > 1e-7 ? (this.dry * noise() + this.pedal * noise()) * 0.5 : 0.0;
      if (this.high) {
        const h = -0.5 * x - 0.5 * this.hx; this.hx = x; x = h;
      } else x *= 6.0;
      this.h1 = hb * x + hp * this.h1; this.h2 = hb * this.h1 + hp * this.h2;
      this.h3 = hb * this.h2 + hp * this.h3; this.h4 = hb * this.h3 + hp * this.h4;
      const half = this.dcb0 * 0.5;
      let y = half * this.h4 - half * this.dcx - this.dca1 * this.dcy;
      if (Math.abs(y) < 1e-18) y = 0.0;
      this.dcx = this.h4; this.dcy = y;
      let o: f64;
      if (this.high) {
        const z = 0.5 * y - 0.5 * this.ox; this.ox = y;
        const q = this.q4.tick(this.q3.tick(this.q2.tick(this.q1.tick(z))));
        this.oy = this.dcb0 * q - this.dca1 * this.oy;
        o = this.oy;
      } else {
        // two strings, each with three stiffness all-passes, joined by the coupling filter
        let u = (y + this.fa) * this.g;
        let v = s * u + this.p1x - s * this.p1y; this.p1x = u; this.p1y = v;
        u = v; v = s * u + this.p2x - s * this.p2y; this.p2x = u; this.p2y = v;
        u = v; v = s * u + this.p3x - s * this.p3y; this.p3x = u; this.p3y = v;
        const s1 = this.a.tick(v);
        u = y + this.fb * this.g;
        v = s * u + this.q1x - s * this.q1y; this.q1x = u; this.q1y = v;
        u = v; v = s * u + this.q2x - s * this.q2y; this.q2x = u; this.q2y = v;
        u = v; v = s * u + this.q3x - s * this.q3y; this.q3x = u; this.q3y = v;
        const s2 = this.b.tick(v);
        const sum = s1 + s2;
        let c = this.cb0 * sum + this.cb1 * this.cx - this.ca1 * this.cy;
        if (Math.abs(c) < 1e-18) c = 0.0;
        this.cx = sum; this.cy = c;
        this.fa = s1 + c; this.fb = s2 + c;
        o = sum + this.eq.tick(y * this.eqg);
      }
      unchecked(out[i] = o * 4.0 * this.makeup);
    }
  }
}

// One string of the hammer model: velocity waves on both sides of the strike point.
class HString {
  ar: Delay; al: Delay; br: Delay; bl: Delay;
  y: f64 = 0.0; lp: f64 = 0.0; th: f64 = 0.0; thx: f64 = 0.0; thA: f64 = 0.0;
  x1: f64 = 0.0; z1: f64 = 0.0; x2: f64 = 0.0; z2: f64 = 0.0; x3: f64 = 0.0; z3: f64 = 0.0; x4: f64 = 0.0; z4: f64 = 0.0;
  constructor(n: i32) { this.ar = new Delay(n); this.al = new Delay(n); this.br = new Delay(n); this.bl = new Delay(n); }
  clear(): void {
    this.ar.clear(); this.al.clear(); this.br.clear(); this.bl.clear();
    this.y = 0.0; this.lp = 0.0; this.th = 0.0; this.thx = 0.0;
    this.x1 = 0.0; this.z1 = 0.0; this.x2 = 0.0; this.z2 = 0.0; this.x3 = 0.0; this.z3 = 0.0; this.x4 = 0.0; this.z4 = 0.0;
  }
}

class HammerPiano extends Voice {
  s0: HString; s1: HString; s2: HString;
  count: i32 = 3; yh: f64 = 0.0; vh: f64 = 0.0; hammer: bool = false;
  mass: f64 = 0.006; kf: f64 = 2e9; p: f64 = 2.5;
  apA: f64 = 0.0; lossG: f64 = 0.99; lossC: f64 = 0.2; yz: f64 = 0.002; damp: f64 = 1.0;
  dc: Blocker = new Blocker();
  constructor() {
    super();
    const n = <i32>(SR / 50.0);
    this.s0 = new HString(n); this.s1 = new HString(n); this.s2 = new HString(n);
  }
  @inline str(i: i32): HString { return i == 0 ? this.s0 : i == 1 ? this.s1 : this.s2; }

  start(f: f64): void {
    const note = Math.round(hzMidi(f));
    const x = clip((note - 21.0) / 87.0, 0.0, 1.0);
    this.s0.clear(); this.s1.clear(); this.s2.clear(); this.dc.clear();
    this.count = note < 34.0 ? 1 : note < 46.0 ? 2 : 3;
    this.mass = 0.001 * (10.0 - 6.5 * x);
    this.kf = Math.pow(10.0, 8.6 + 2.2 * x + (this.ca - 0.5) * 1.2);
    this.p = 2.3 + 0.7 * x;
    this.apA = note < 48.0 ? -0.55 : note < 72.0 ? -0.35 : note < 96.0 ? -0.12 : 0.0;
    this.lossC = 0.32 - 0.24 * x;
    this.damp = 1.0;
    this.yz = 0.0016;
    this.yh = 0.0; this.vh = 0.5 + 4.0 * Math.pow(this.loud(), 1.35); this.hammer = true;
    this.tune(f);
  }

  private place(s: HString, f: f64): void {
    const w = TWO_PI * f / SR, a = this.apA, c = this.lossC;
    // phase delay of the loop filters at the fundamental
    const hr = a + Math.cos(w), hi = -Math.sin(w), dr = 1.0 + a * Math.cos(w), di = -a * Math.sin(w);
    const lag = -Math.atan2(hi * dr - hr * di, hr * dr + hi * di);
    const filt = ((a == 0.0 ? 0.0 : 4.0) * lag + Math.atan2(c * Math.sin(w), 1.0 - c * Math.cos(w))) / w;
    const req = Math.max(8.0, SR / f - filt);
    const half = <i32>Math.floor((req - 0.3) / 2.0);
    const frac = req - 2.0 * <f64>half;
    s.thA = (1.0 - frac) / (1.0 + frac);
    const na = max(1, min(half - 2, <i32>Math.round(<f64>half * 0.12)));
    s.ar.set(<f64>na); s.al.set(<f64>na); s.br.set(<f64>(half - na)); s.bl.set(<f64>(half - na));
  }

  tune(f: f64): void {
    const t60s = clip(7.0 * Math.pow(261.6 / f, 0.6), 0.6, 16.0);
    this.lossG = Math.pow(0.001, 1.0 / (f * t60s));
    const spread = this.cb * 2.0;
    this.place(this.s0, f);
    this.place(this.s1, f * Math.pow(2.0, 0.3 * spread / 1200.0));
    this.place(this.s2, f * Math.pow(2.0, 1.2 * spread / 1200.0));
  }

  release(): void { this.damp = Math.pow(0.001, 1.0 / Math.max(1.0, this.freq * this.releaseTime * 1.5)); }

  run(out: StaticArray<f64>, n: i32): void {
    const z = 2.0, dt = 1.0 / SR, c1 = dt / (2.0 * z);
    const count = this.count, a = this.apA, lc = this.lossC, g = this.lossG * this.damp;
    const yz = this.yz, kv = 2.0 * yz / (1.0 + yz * <f64>count);
    for (let i = 0; i < n; i++) {
      let force = 0.0, sum = 0.0;
      let v0 = 0.0, v1 = 0.0, v2 = 0.0;
      for (let k = 0; k < count; k++) {
        const s = this.str(k);
        const fromNut = s.ar.read(), fromBridge = s.bl.read(), toNut = s.al.read();
        // loop filter on the wave that reaches the bridge
        const u = s.br.read();
        let v = s.thA * u + s.thx - s.thA * s.th; s.thx = u; s.th = v;
        if (a != 0.0) {
          let q = a * v + s.x1 - a * s.z1; s.x1 = v; s.z1 = q; v = q;
          q = a * v + s.x2 - a * s.z2; s.x2 = v; s.z2 = q; v = q;
          q = a * v + s.x3 - a * s.z3; s.x3 = v; s.z3 = q; v = q;
          q = a * v + s.x4 - a * s.z4; s.x4 = v; s.z4 = q; v = q;
        }
        s.lp = g * (1.0 - lc) * v + lc * s.lp;
        if (Math.abs(s.lp) < 1e-18) s.lp = 0.0;
        v = s.lp;
        // the hammer: F = K (compression)^p, solved for this sample
        let inject = 0.0;
        if (this.hammer) {
          const c0 = (this.yh - s.y) + dt * (this.vh - fromNut - fromBridge);
          if (c0 > 0.0) {
            let lo = 0.0, hi = c0 / c1;
            for (let it = 0; it < 24; it++) {
              const mid = 0.5 * (lo + hi);
              if (mid - this.kf * Math.pow(Math.max(0.0, c0 - c1 * mid), this.p) < 0.0) lo = mid; else hi = mid;
            }
            const fh = 0.5 * (lo + hi);
            force += fh; inject = fh * c1 / dt;
          }
        }
        s.y += dt * (fromNut + fromBridge + inject);
        s.br.tick(fromNut + inject);
        s.al.tick(fromBridge + inject);
        s.ar.tick(-toNut);
        if (k == 0) v0 = v; else if (k == 1) v1 = v; else v2 = v;
        sum += v;
      }
      const vb = kv * sum;
      let bridge = 0.0;
      for (let k = 0; k < count; k++) {
        const vin = k == 0 ? v0 : k == 1 ? v1 : v2;
        this.str(k).bl.tick(vb - vin);
        bridge += z * (2.0 * vin - vb);
      }
      if (this.hammer) {
        this.vh -= dt * force / this.mass;
        this.yh += dt * this.vh;
        if (force == 0.0 && this.vh < 0.0) this.hammer = false;
      }
      unchecked(out[i] = this.dc.tick(bridge) * 0.12);
    }
  }
}
