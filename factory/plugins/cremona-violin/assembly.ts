// =====================================================================
//  CREMONA VIOLIN — a physically modelled solo violin
//
//  SPDX-License-Identifier: AGPL-3.0-only
//  AssemblyScript port (2026-12-27) of Cremona, https://github.com/georgi/violin,
//  Copyright (c) 2026 the author of georgi/violin. Found through its Faust port,
//  https://github.com/sletz/faust-violin, Copyright (c) 2026 Stéphane Letz (GRAME).
//  This program is free software under the GNU Affero General Public License,
//  version 3, without any warranty: https://www.gnu.org/licenses/agpl-3.0.html
//  The source of this plugin is this file (also stored inside the .vstai).
//
//    bow --stick-slip--> 4 strings (transverse + torsional waveguides, 4x oversampled)
//                          |  ^ bridge motion couples all strings
//                          v  |
//                        bridge --> body (about 200 modes, stereo) --> hall
//
//  Speeds are in m/s. Forces are normalised by twice the string impedance.
// =====================================================================

const TAU: f64 = 6.283185307179586;
const CTL: i32 = 16, SIZE: i32 = 2048, MASK: i32 = SIZE - 1;
const MU_S: f64 = 0.8, MU_D: f64 = 0.3, V0: f64 = 0.1; // rosin friction: static, dynamic, Stribeck speed
const TORS: f64 = 0.3, TSPEED: f64 = 5.2;              // torsional admittance ratio and wave speed

// open strings G3 D4 A4 E5
@inline function OPEN(i: i32): f64 { return i == 0 ? 55.0 : i == 1 ? 62.0 : i == 2 ? 69.0 : 76.0; }
@inline function clampf(x: f64, a: f64, b: f64): f64 { return x < a ? a : x > b ? b : x; }
@inline function hz(m: f64): f64 { return 440.0 * Math.pow(2.0, (m - 69.0) / 12.0); }
@inline function rd(b: StaticArray<f64>, i: i32): f64 { return unchecked(b[i & MASK]); }

// Third-order Lagrange fractional delay. Passive for d >= 2.
@inline function tap(b: StaticArray<f64>, w: i32, d: f64): f64 {
  const i = <i32>d;
  const f = d - <f64>i, p = f + 1.0, q = f - 1.0, r = f - 2.0;
  return -f * q * r / 6.0 * rd(b, w - i + 1) + p * q * r / 2.0 * rd(b, w - i)
    - p * f * r / 2.0 * rd(b, w - i - 1) + p * f * q / 6.0 * rd(b, w - i - 2);
}
@inline function tapLin(b: StaticArray<f64>, w: i32, d: f64): f64 {
  const i = <i32>d;
  const f = d - <f64>i;
  return rd(b, w - i) * (1.0 - f) + rd(b, w - i - 1) * f;
}

// ---- One string ------------------------------------------------------
// Travelling velocity waves on the nut side and on the bridge side of the bow.
class BowedString {
  fs: f64; index: i32; steps: f64; pB: f64; seed: i32;
  nut: StaticArray<f64> = new StaticArray<f64>(SIZE);
  bri: StaticArray<f64> = new StaticArray<f64>(SIZE);
  tn: StaticArray<f64> = new StaticArray<f64>(SIZE);
  tb: StaticArray<f64> = new StaticArray<f64>(SIZE);
  dn: f64 = 200; db: f64 = 200; g: f64 = 0.99; p: f64 = 0.7; ap: f64 = -0.7; noise: f64 = 0; tuned: bool = false;
  // left hand
  from: f64; to: f64; gl: f64 = 1; gi: f64 = 1; held: bool = false; pitch: f64; f0: f64;
  // bow contact
  want: bool = false; wt: f64 = 0; cat: f64 = 0; acc: f64 = 0; age: f64 = 0; beta: f64 = 0.11; pluck: bool = false;
  gain: f64 = 1; energy: f64 = 0;
  // state
  w: i32 = 0; lb: f64 = 0; ln: f64 = 0; x1: f64 = 0; y1: f64 = 0; y2: f64 = 0; nz: f64 = 0; f: f64 = 0;
  stick: bool = true; vb: f64 = 0; N: f64 = 0; ivb: f64 = 0; iN: f64 = 0; idn: f64 = 0; idb: f64 = 0;
  ext: f64 = 0; iext: f64 = 0; extN: i32 = 0;
  idb_: f64 = 0;

  constructor(fs: f64, os: i32, index: i32) {
    this.fs = fs; this.index = index; this.steps = <f64>(CTL * os);
    this.pB = Math.exp(-TAU * 13000.0 / fs);
    this.seed = 48271 + index * 7919;
    this.from = OPEN(index); this.to = OPEN(index); this.pitch = OPEN(index); this.f0 = hz(OPEN(index));
  }
  reset(): void {
    memory.fill(changetype<usize>(this.nut), 0, SIZE * 8); memory.fill(changetype<usize>(this.bri), 0, SIZE * 8);
    memory.fill(changetype<usize>(this.tn), 0, SIZE * 8); memory.fill(changetype<usize>(this.tb), 0, SIZE * 8);
    this.w = 0; this.lb = 0; this.ln = 0; this.x1 = 0; this.y1 = 0; this.y2 = 0; this.nz = 0; this.f = 0;
    this.stick = true; this.vb = 0; this.N = 0; this.ivb = 0; this.iN = 0; this.idn = 0; this.idb = 0;
    this.ext = 0; this.iext = 0; this.extN = 0;
  }
  rnd(): f64 {
    let s = this.seed;
    s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
    this.seed = s;
    return <f64>s * 4.656612873e-10;
  }

  // Loop losses, stiffness and delay ramps. Phase delays of the loop filters are removed from the delay lines.
  tune(f0: f64, beta: f64, T60: f64, fc: f64, ap: f64): void {
    const w = TAU * f0 / this.fs, P = this.fs / f0, s = Math.sin(w), c = Math.cos(w), q = this.pB;
    const p = Math.exp(-TAU * fc / this.fs);
    this.p = p;
    this.ap = ap; this.g = Math.pow(10.0, -3.0 / (f0 * T60));
    const tb = Math.atan(q * s / (1.0 - q * c)) / w;
    const tn = Math.atan(p * s / (1.0 - p * c)) / w + 2.0 - 4.0 * Math.atan(ap * s / (1.0 + ap * c)) / w;
    const db = Math.max(2.0, beta * P - tb), dn = clampf(P - db - tb - tn, 2.0, <f64>(SIZE - 8));
    if (!this.tuned) { this.db = db; this.dn = dn; this.tuned = true; }
    this.idb = (db - this.db) / this.steps; this.idn = (dn - this.dn) / this.steps;
  }
  bow(v: f64, N: f64): void { this.ivb = (v - this.vb) / this.steps; this.iN = (N - this.N) / this.steps; }

  // Wave that arrives at the bridge. It is proportional to the bridge force.
  @inline incoming(): f64 {
    this.dn += this.idn; this.db += this.idb;
    const f = tap(this.bri, this.w, this.db);
    this.f = f;
    return f;
  }

  // Advance one step. vBridge is the bridge velocity that all strings share.
  advance(vBridge: f64): void {
    const w = this.w, ap = this.ap;
    this.vb += this.ivb; this.N += this.iN;
    this.lb += (1.0 - this.pB) * (this.f - this.lb);
    const vB = vBridge - 0.9985 * this.lb;
    // finger or nut: frequency-dependent damping, then an all-pass pair for string stiffness
    this.ln += (1.0 - this.p) * (tap(this.nut, w, this.dn) - this.ln);
    const x = this.ln;
    const a = ap * x + this.x1 - ap * this.y1; this.x1 = x;
    const b = ap * a + this.y1 - ap * this.y2; this.y1 = a; this.y2 = b;
    const vN = -this.g * b;
    let u: f64 = 0, tB: f64 = 0, tN: f64 = 0;
    if (this.N > 1e-7) {
      tB = -0.65 * tapLin(this.tb, w, Math.max(1.0, this.db / TSPEED));
      tN = -0.8 * tapLin(this.tn, w, Math.max(1.0, this.dn / TSPEED));
      // bow-hair junction. e: bow speed minus the surface speed that would exist without friction
      this.nz += 0.35 * (this.rnd() - this.nz);
      const nz = this.nz * this.noise;
      const e = this.vb * (1.0 + 0.05 * nz) - (vB + vN + tB + tN), m = Math.abs(e);
      const N = Math.max(0.0, this.N * (this.stick ? 1.0 : 1.0 + nz)), NT = N * (1.0 + TORS);
      let slip: f64 = 0;
      if (!this.stick || m > NT * MU_S) { // Friedlander intersection. The outer root gives the hysteresis.
        const c = m - NT * MU_D, D = (V0 + c) * (V0 + c) - 4.0 * V0 * NT * (MU_S - MU_D);
        slip = D < 0.0 ? 0.0 : (c - V0 + Math.sqrt(D)) / 2.0;
      }
      const stick = slip <= 0.0;
      this.stick = stick;
      if (stick) u = e / (1.0 + TORS);
      else { u = N * (MU_D + (MU_S - MU_D) * V0 / (V0 + slip)); if (e < 0.0) u = -u; }
    } else this.stick = true;
    if (this.extN > 0) { // finger pluck: slow pull, sudden release
      this.extN--; this.ext += this.iext; u += this.ext; if (this.extN == 0) this.ext = 0;
    }
    unchecked(this.bri[w] = vN + u); unchecked(this.nut[w] = vB + u);
    unchecked(this.tb[w] = tN + TORS * u); unchecked(this.tn[w] = tB + TORS * u);
    this.w = (w + 1) & MASK;
  }
}

// ---- Violin body -----------------------------------------------------
// Signature modes A0, CBR, B1- and B1+, then a dense field of plate modes. The two outputs hear each
// mode with a different strength, because above 1 kHz a violin radiates a different pattern per mode.
const RADIATION: StaticArray<f64> = [-18.9, -17.7, 2.4, 2.7, -5.0, -1.0, -1.3, -1.3, -3.9, -7.5, -6.0, -10.1, -15.3, -16.5, -17.1, -17.2, -19.4];
const MAXMODES: i32 = 600;

class Body {
  n: i32 = 0;
  b: StaticArray<f64> = new StaticArray<f64>(MAXMODES);
  a1: StaticArray<f64> = new StaticArray<f64>(MAXMODES);
  a2: StaticArray<f64> = new StaticArray<f64>(MAXMODES);
  gl: StaticArray<f64> = new StaticArray<f64>(MAXMODES);
  gr: StaticArray<f64> = new StaticArray<f64>(MAXMODES);
  y1: StaticArray<f64> = new StaticArray<f64>(MAXMODES);
  y2: StaticArray<f64> = new StaticArray<f64>(MAXMODES);
  s: f64 = 55544;
  fs: f64;
  hb: f64; h1: f64; h2: f64; k: f64;
  hl1: f64 = 0; hl2: f64 = 0; hr1: f64 = 0; hr2: f64 = 0;
  x1: f64 = 0; x2: f64 = 0; lp: f64 = 0; l: f64 = 0; r: f64 = 0; v: f64 = 0;

  constructor(fs: f64) {
    this.fs = fs;
    this.mode(274, 16, 0.5, 1, 0.95);
    this.mode(402, 30, 0.35, -1, 0.8);
    this.mode(452, 42, 1.25, 1, 0.9);
    this.mode(538, 40, 1.6, -1, 0.9);
    const top = Math.min(12500.0, fs * 0.45);
    let f: f64 = 612;
    while (f < top) {
      const x = clampf(3.0 * Math.log2(f / 317.5), 0.0, <f64>RADIATION.length - 1.001);
      const i = <i32>x;
      const dB = RADIATION[i] + (RADIATION[i + 1] - RADIATION[i]) * (x - <f64>i);
      const q = (38.0 + 34.0 * this.uni()) / (1.0 + f / 16000.0);
      const c = f < 1000.0 ? 0.9 : 0.78;
      const g = this.normal();
      this.mode(f, q, Math.pow(10.0, dB / 20.0) * 0.5, g, c * g + Math.sqrt(1.0 - c * c) * this.normal());
      f += (16.0 + 48.0 * this.uni()) * Math.max(1.0, f / 4200.0);
    }
    // below the air mode the radiation falls steeply
    const w = TAU * 330.0 / fs, al = Math.sin(w) / 1.9, a0 = 1.0 + al;
    this.hb = (1.0 + Math.cos(w)) / 2.0 / a0; this.h1 = 2.0 * Math.cos(w) / a0; this.h2 = (al - 1.0) / a0;
    this.k = 1.0 - Math.exp(-TAU * 2600.0 / fs);
  }
  private uni(): f64 { this.s = (this.s * 16807.0) % 2147483647.0; return this.s / 2147483647.0; }
  private normal(): f64 {
    const u = this.uni();
    const v = this.uni();
    return Math.sqrt(-2.0 * Math.log(u + 1e-9)) * Math.cos(TAU * v);
  }
  private mode(f: f64, q: f64, g: f64, left: f64, right: f64): void {
    const i = this.n++;
    const w = TAU * f / this.fs, al = Math.sin(w) / 2.0 / q, a0 = 1.0 + al;
    this.b[i] = al / a0; this.a1[i] = 2.0 * Math.cos(w) / a0; this.a2[i] = (al - 1.0) / a0;
    this.gl[i] = g * left; this.gr[i] = g * (i < 4 ? left * right : right);
  }
  reset(): void {
    memory.fill(changetype<usize>(this.y1), 0, MAXMODES * 8); memory.fill(changetype<usize>(this.y2), 0, MAXMODES * 8);
    this.hl1 = 0; this.hl2 = 0; this.hr1 = 0; this.hr2 = 0; this.x1 = 0; this.x2 = 0; this.lp = 0; this.l = 0; this.r = 0; this.v = 0;
  }
  // Loudness of each semitone through this body. The player evens out most of the differences with the bow.
  evenness(out: StaticArray<f64>): void {
    const fs = this.fs, n = this.n, hb = this.hb, h1 = this.h1, h2 = this.h2;
    let mean: f64 = 0;
    for (let m = 0; m < 47; m++) {
      const f0 = hz(55.0 + <f64>m);
      let e: f64 = 0;
      for (let k = 1; k < 24 && <f64>k * f0 < 9000.0; k++) {
        for (let bi = 0; bi < 3; bi++) {
          const bend: f64 = bi == 0 ? 0.991 : bi == 1 ? 1.0 : 1.009;
          const w = TAU * <f64>k * f0 * bend / fs, c1 = Math.cos(w), s1 = Math.sin(w), c2 = Math.cos(2.0 * w), s2 = Math.sin(2.0 * w);
          let lr: f64 = 0, li: f64 = 0, rr: f64 = 0, ri: f64 = 0;
          for (let i = 0; i < n; i++) {
            const bb = unchecked(this.b[i]), aa1 = unchecked(this.a1[i]), aa2 = unchecked(this.a2[i]);
            const p = bb * (1.0 - c2), q = bb * s2, u = 1.0 - aa1 * c1 - aa2 * c2, v = aa1 * s1 + aa2 * s2, d = u * u + v * v;
            const x = (p * u + q * v) / d, y = (q * u - p * v) / d;
            lr += unchecked(this.gl[i]) * x; li += unchecked(this.gl[i]) * y; rr += unchecked(this.gr[i]) * x; ri += unchecked(this.gr[i]) * y;
          }
          const a = 1.0 - 2.0 * c1 + c2, bbq = 2.0 * s1 - s2, cc = 1.0 - h1 * c1 - h2 * c2, dd = h1 * s1 + h2 * s2;
          const hp = hb * hb * (a * a + bbq * bbq) / (cc * cc + dd * dd), ear = <f64>k * f0 / (<f64>k * f0 + 500.0);
          e += (lr * lr + li * li + rr * rr + ri * ri) * hp * ear * ear / <f64>(k * k);
        }
      }
      out[m] = Math.log(e); mean += out[m] / 47.0;
    }
    for (let m = 0; m < 47; m++) out[m] = Math.exp(-0.5 * 0.8 * (out[m] - mean));
  }
  run(x: f64, amount: f64): void {
    const d = x - this.x2; this.x2 = this.x1; this.x1 = x;
    let l: f64 = 0, r: f64 = 0, v: f64 = 0;
    const n = this.n;
    for (let i = 0; i < n; i++) {
      const y = unchecked(this.b[i]) * d + unchecked(this.a1[i]) * unchecked(this.y1[i]) + unchecked(this.a2[i]) * unchecked(this.y2[i]);
      unchecked(this.y2[i] = this.y1[i]); unchecked(this.y1[i] = y);
      l += unchecked(this.gl[i]) * y; r += unchecked(this.gr[i]) * y;
      if (i < 4) v += y;
    }
    this.v = v; // low-mode bridge mobility, returned to the strings
    this.lp += this.k * (x - this.lp);
    const dry = this.lp * 0.4 * (1.0 - amount);
    l = l * amount + dry; r = r * amount + dry;
    const hb = this.hb, h1 = this.h1, h2 = this.h2;
    const p = hb * l + this.hl1, q = hb * r + this.hr1;
    this.hl1 = -2.0 * hb * l + h1 * p + this.hl2; this.hl2 = hb * l + h2 * p;
    this.hr1 = -2.0 * hb * r + h1 * q + this.hr2; this.hr2 = hb * r + h2 * q;
    this.l = p; this.r = q;
  }
}

// ---- Hall ------------------------------------------------------------
// Early reflections and an eight-line feedback delay network with a Householder matrix.
class Hall {
  pre: StaticArray<f64> = new StaticArray<f64>(1 << 14);
  w: i32 = 0;
  erD: StaticArray<i32> = new StaticArray<i32>(6);
  erL: StaticArray<f64> = [0.5, 0.0, 0.36, 0.1, 0.26, 0.06];
  erR: StaticArray<f64> = [0.0, 0.46, 0.1, 0.34, 0.08, 0.25];
  len: StaticArray<i32> = new StaticArray<i32>(8);
  buf: Array<StaticArray<f64>> = new Array<StaticArray<f64>>(8);
  i: StaticArray<i32> = new StaticArray<i32>(8);
  lp: StaticArray<f64> = new StaticArray<f64>(8);
  o: StaticArray<f64> = new StaticArray<f64>(8);
  g: StaticArray<f64> = new StaticArray<f64>(8);
  lfo: f64 = 0; dl: f64; l: f64 = 0; r: f64 = 0; hp: f64 = 0;

  constructor(fs: f64) {
    const k = fs / 48000.0;
    const er: StaticArray<i32> = [521, 877, 1307, 1733, 2311, 2903];
    const ln: StaticArray<i32> = [1559, 1867, 2131, 2477, 2791, 3109, 3491, 3917];
    for (let j = 0; j < 6; j++) this.erD[j] = <i32>(<f64>er[j] * k);
    for (let j = 0; j < 8; j++) {
      this.len[j] = <i32>(<f64>ln[j] * k);
      this.buf[j] = new StaticArray<f64>(this.len[j] + 64);
      this.g[j] = Math.pow(10.0, -3.0 * <f64>this.len[j] / fs / 2.1);
    }
    this.dl = TAU * 0.37 / fs;
  }
  reset(): void {
    memory.fill(changetype<usize>(this.pre), 0, (1 << 14) * 8);
    for (let j = 0; j < 8; j++) { const b = this.buf[j]; memory.fill(changetype<usize>(b), 0, b.length * 8); this.i[j] = 0; this.lp[j] = 0; this.o[j] = 0; }
    this.w = 0; this.lfo = 0; this.l = 0; this.r = 0; this.hp = 0;
  }
  run(l: f64, r: f64): void {
    const m = (l + r) * 0.5;
    let el: f64 = 0, rr: f64 = 0, sum: f64 = 0;
    this.hp += 0.012 * (m - this.hp); this.pre[this.w] = m - this.hp;
    for (let k = 0; k < 6; k++) { const y = this.pre[(this.w - this.erD[k]) & 16383]; el += y * this.erL[k]; rr += y * this.erR[k]; }
    const x = this.pre[(this.w - 960) & 16383]; this.w = (this.w + 1) & 16383;
    this.lfo += this.dl; if (this.lfo > TAU) this.lfo -= TAU;
    const mod = 14.0 + 12.0 * Math.sin(this.lfo);
    for (let k = 0; k < 8; k++) {
      const L = this.len[k] + 64;
      const b = this.buf[k];
      let y: f64;
      if (k < 2) {
        const d = <f64>this.len[k] + (k != 0 ? 28.0 - mod : mod);
        const q = <i32>d;
        const f = d - <f64>q;
        let a = this.i[k] - q; if (a < 0) a += L;
        let c = a - 1; if (c < 0) c += L;
        y = b[a] * (1.0 - f) + b[c] * f;
      } else {
        let a = this.i[k] - this.len[k]; if (a < 0) a += L;
        y = b[a];
      }
      this.lp[k] += 0.52 * (y - this.lp[k]); this.o[k] = this.lp[k] * this.g[k]; sum += this.o[k];
    }
    sum *= 0.25;
    for (let k = 0; k < 8; k++) {
      const b = this.buf[k];
      b[this.i[k]] = x * ((k & 1) != 0 ? -0.5 : 0.5) + this.o[k] - sum;
      if (++this.i[k] >= this.len[k] + 64) this.i[k] = 0;
    }
    this.l = el + (this.o[0] - this.o[2] + this.o[4] - this.o[6]) * 0.8;
    this.r = rr + (this.o[1] - this.o[3] + this.o[5] - this.o[7]) * 0.8;
  }
}

@inline function limit(x: f64): f64 {
  const a = Math.abs(x);
  return a < 0.7 ? x : (x < 0.0 ? -1.0 : 1.0) * (0.7 + 0.28 * Math.tanh((a - 0.7) / 0.28));
}

// ---- Player and instrument ------------------------------------------
// Event: [seconds, type, a, b, c, d, e]
//   NOTE   a midi, b mode (0 new bow, 1 slur, 2 chord roll), c time, d string (-1 auto), e second midi note on string d+1
//   LIFT   a release time          DYN  a level, b ramp time      VIB  a depth scale, b rate scale
//   PLUCK  a midi, b strength, d string                           TREM a strokes per second, 0 = off
const EV_NOTE: i32 = 0, EV_LIFT: i32 = 1, EV_DYN: i32 = 2, EV_VIB: i32 = 3, EV_END: i32 = 4, EV_PLUCK: i32 = 5, EV_TREM: i32 = 6;
const STRIDE: i32 = 7, TRACK: i32 = 6;

// One performance: events (stride 7) and the gestures of a human player, 100 frames per second.
class Performance {
  events: Float64Array = new Float64Array(0);
  track: Float32Array = new Float32Array(0);
  seconds: f64 = 0;
}

class Violin {
  fs: f64; os: i32;
  s0: BowedString; s1: BowedString; s2: BowedString; s3: BowedString;
  strings!: StaticArray<BowedString>;
  body!: Body; hall!: Hall;
  even: StaticArray<f64> = new StaticArray<f64>(47);
  target: StaticArray<f64> = new StaticArray<f64>(11);
  p: StaticArray<f64> = new StaticArray<f64>(11);
  cr: f64 = 0; crG: f64 = 1; crK: f64 = 0;
  perf: Performance | null = null;
  even0: f64 = 1; tp: f64 = 0; next: i32 = 0; start: f64 = 0; clock: f64 = 0; ctl: i32 = 0;
  // fourth-order decimation filter
  zb: f64; za1: f64; za2: f64; zz1: f64 = 0; zz2: f64 = 0;
  yb: f64; ya1: f64; ya2: f64; yz1: f64 = 0; yz2: f64 = 0;
  lead: i32 = 2; gate: bool = false; dir: f64 = -1; atk: f64 = 0.04; rel: f64 = 0.08;
  v1: f64 = 0; v2: f64 = 0; fe: f64 = 0; amp: f64 = 0; dyn: f64 = 1; dynT: f64 = 1; dynI: f64 = 0;
  soft: f64 = 0; sway: f64 = 0; swayS: f64 = 0; sws: f64 = 0; swc: f64 = 1; vs: f64 = 1; vr: f64 = 1;
  ve: f64 = 0; vp: f64 = 0; age: f64 = 0; d1: f64 = 0; d2: f64 = 0; d3: f64 = 0; d4: f64 = 0; d5: f64 = 0;
  trem: f64 = 0; tremT: f64 = 0; bowPos: f64 = 0.3;
  knock: f64 = 0; slide: f64 = 0; thud: f64 = 0; kd: f64; sd: f64; level: f64 = 0; idle: bool = true; out: f64 = 0; vol: f64 = 0; color: f64 = 1;

  constructor(fs: f64) {
    this.fs = fs;
    const os = max(1, <i32>Math.round(180000.0 / fs));
    this.os = os;
    this.s0 = new BowedString(fs * <f64>os, os, 0);
    this.s1 = new BowedString(fs * <f64>os, os, 1);
    this.s2 = new BowedString(fs * <f64>os, os, 2);
    this.s3 = new BowedString(fs * <f64>os, os, 3);
    const st = new StaticArray<BowedString>(4);
    st[0] = this.s0; st[1] = this.s1; st[2] = this.s2; st[3] = this.s3;
    this.strings = st;
    this.body = new Body(fs);
    this.body.evenness(this.even);
    this.hall = new Hall(fs);
    this.crK = 1.0 - Math.exp(-TAU * 2000.0 / fs);
    const w = TAU * 0.39 / <f64>os, c = Math.cos(w);
    let al = Math.sin(w) / 2.0 / 0.5412, a0 = 1.0 + al;
    this.zb = (1.0 - c) / 2.0 / a0; this.za1 = 2.0 * c / a0; this.za2 = (al - 1.0) / a0;
    al = Math.sin(w) / 2.0 / 1.3066; a0 = 1.0 + al;
    this.yb = (1.0 - c) / 2.0 / a0; this.ya1 = 2.0 * c / a0; this.ya2 = (al - 1.0) / a0;
    this.kd = Math.exp(-1.0 / (0.0022 * fs)); this.sd = Math.exp(-1.0 / (0.05 * fs));
  }

  // knob i (0..10) in the units of the controls
  setParam(i: i32, v: f64, now: bool): void {
    this.target[i] = v * (i == 3 || i == 4 ? 1.0 : 0.01);
    if (now) this.p[i] = this.target[i];
  }

  load(perf: Performance, delay: f64): void {
    this.fire(EV_END, 0, 0, 0, 0, 0);
    this.dyn = this.dynT;
    this.perf = perf;
    let sum: f64 = 0, n = 0;
    const track = perf.track;
    for (let k = 3; k < track.length; k += TRACK) { sum += <f64>track[k]; n++; }
    this.even0 = n != 0 ? sum / <f64>n : 1.0;
    this.next = 0; this.start = this.clock + delay * this.fs;
  }
  stop(): void {
    const perf = this.perf;
    if (perf) this.next = perf.events.length;
    this.fire(EV_END, 0, 0, 0, 0, 0);
  }
  get playing(): bool { const perf = this.perf; return perf != null && this.next < perf.events.length; }
  get time(): f64 { return this.playing ? Math.max(0.0, (this.clock - this.start) / this.fs) : -1.0; }

  // Keep a slurred melody on one string when the hand can reach it. Otherwise the highest possible open string.
  chooseString(m: f64, slur: bool): i32 {
    const s = this.strings[this.lead];
    const up = m - OPEN(this.lead);
    if (slur && up >= 0.0 && up < 13.0 && Math.abs(m - s.to) < 6.0 && !(up > 6.0 && this.lead < 3)) return this.lead;
    return m < 62.0 ? 0 : m < 69.0 ? 1 : m < 76.0 ? 2 : 3;
  }
  finger(s: BowedString, m: f64, glide: f64): void {
    const quiet = s.energy < 1e-5 && s.wt < 0.01;
    if (m != OPEN(s.index)) this.knock = Math.max(this.knock, 0.012);
    if (!quiet && glide > 0.02) this.slide = Math.min(0.004, 0.0011 * Math.abs(m - s.pitch) * <f64>(4 - s.index) / 4.0 / Math.max(0.03, glide) * 0.1);
    s.from = quiet ? m : s.pitch; s.gl = quiet ? 1.0 : 0.0; s.gi = <f64>CTL / this.fs / Math.max(0.008, glide); s.to = m; s.held = true;
  }
  flip(attack: f64): void {
    this.dir = -this.dir;
    this.soft = clampf((attack - 0.05) / 0.05, 0.0, 1.0); // a slow stroke starts with a light bow
    if (this.time < 0.0) { if (this.bowPos > 0.85) this.dir = -1; else if (this.bowPos < 0.15) this.dir = 1; }
    this.atk = attack;
    for (let i = 0; i < 4; i++) { const s = this.strings[i]; if (s.want) { s.acc = 1; s.cat = 1; s.age = 0; } }
  }
  fire(type: i32, a: f64, b: f64, c: f64, d: i32, e: f64): void {
    if (type == EV_NOTE) {
      a = clampf(a, 55.0, 100.0);
      const slur = b > 0.0 && this.gate;
      const si = d >= 0 ? d : this.chooseString(a, slur);
      for (let i = 0; i < 4; i++) {
        const s = this.strings[i];
        const on = i == si || (e > 0.0 && i == si + 1);
        const was = s.want;
        if (on) {
          this.finger(s, i == si ? a : e, slur && was ? c : 0.012);
          if (!was) { s.acc = 1; s.cat = 1; s.age = 0; s.pluck = false; }
        } else if (b != 2.0) s.held = false;
        s.want = on;
      }
      this.lead = e > 0.0 ? si + 1 : si;
      if (e > 0.0 && b == 0.0) this.lead = si;
      if (slur) { this.ve *= 0.7; this.age = 0.08; }
      else {
        this.ve *= 0.3; this.age = 0;
        const on = this.gate;
        this.gate = true;
        this.flip(Math.max(0.004, on ? c * 0.5 : c));
      }
      this.gate = true;
    } else if (type == EV_LIFT) { this.gate = false; this.rel = Math.max(0.01, a); }
    else if (type == EV_DYN) { this.dynT = a; this.dynI = (a - this.dyn) * <f64>CTL / this.fs / Math.max(0.004, b); }
    else if (type == EV_VIB) { this.vs = a; this.vr = b != 0.0 ? b : 1.0; }
    else if (type == EV_PLUCK) {
      const si = d >= 0 ? d : this.chooseString(a, false);
      const s = this.strings[si];
      this.lead = si; this.gate = false; this.rel = 0.02;
      for (let i = 0; i < 4; i++) this.strings[i].want = false;
      this.finger(s, a, 0.008);
      s.pluck = true; s.extN = <i32>(0.007 * s.fs); s.ext = 0; s.iext = 1.25 * b / <f64>s.extN; this.age = 0; this.ve *= 0.3;
    } else if (type == EV_TREM) this.trem = a;
    else { this.gate = false; this.rel = 0.09; this.dynT = 1; this.dynI = (1.0 - this.dyn) * 0.002; this.vs = 1; this.vr = 1; this.trem = 0; }
  }

  private rnd(): f64 { return this.s0.rnd(); }

  control(): void {
    const h = <f64>CTL / this.fs;
    for (let i = 0; i < 10; i++) this.p[i] += (this.target[i] - this.p[i]) * Math.min(1.0, h / 0.02);
    // human variation: slow random walks d1..d4, a faster one d5
    const k = h * 9.0, A = Math.sqrt(6.0 / k), k5 = h * 60.0;
    this.d1 += k * (this.rnd() * A - this.d1); this.d2 += k * (this.rnd() * A - this.d2);
    this.d3 += k * (this.rnd() * A - this.d3); this.d4 += k * (this.rnd() * A - this.d4);
    this.sway += h * 2.0 * (this.rnd() * Math.sqrt(3.0 / h) - this.sway); this.swayS += h * 3.0 * (this.sway - this.swayS);
    this.swc = Math.cos(0.24 * this.swayS); this.sws = Math.sin(0.24 * this.swayS);
    this.d5 += k5 * (this.rnd() * Math.sqrt(6.0 / k5) - this.d5);
    if (Math.abs(this.dynT - this.dyn) <= Math.abs(this.dynI)) this.dyn = this.dynT; else this.dyn += this.dynI;
    if (this.gate && this.trem > 0.0) {
      this.tremT -= h;
      if (this.tremT <= 0.0) { this.tremT = (1.0 + 0.09 * this.d1) / this.trem; this.flip(0.012); }
    }
    if (this.gate && this.time < 0.0 && this.trem == 0.0 && ((this.bowPos > 0.97 && this.dir > 0.0) || (this.bowPos < 0.03 && this.dir < 0.0))) this.flip(0.03);
    // vibrato: late onset, uneven rate and depth, centre slightly below the note
    this.age += h; this.ve += h / 0.34 * ((this.gate && this.age > 0.1 ? 1.0 : 0.0) - this.ve);
    this.vp += TAU * this.p[3] * this.vr * (1.0 + 0.035 * this.d3) * h; if (this.vp > TAU) this.vp -= TAU;
    const wave = (Math.sin(this.vp) - 0.2 + 0.08 * Math.sin(2.0 * this.vp)) * this.ve * this.vs * (1.0 + 0.1 * this.d4);
    const cents = wave * this.p[4] + 1.6 * this.d3;
    // gestures of a human player replace the synthetic vibrato and shape the bow
    const now = this.time;
    const perf = this.perf;
    const tr = now >= 0.0 && perf != null && perf!.track.length > 0;
    const human = tr ? this.p[10] : 0.0;
    let flow = this.dyn, force: f64 = 0, contact: f64 = 1, sway = cents;
    if (tr) {
      const t = perf!.track;
      const q = clampf(now * 100.0, 1.0, <f64>(t.length / TRACK - 4));
      const i = <i32>q;
      const f = q - <f64>i;
      const o = i * TRACK;
      const a = <f64>t[o - 5], b = <f64>t[o + 1], c = <f64>t[o + 7], d = <f64>t[o + 13];
      const own = Math.min(1.0, Math.abs(this.p[3] - 5.6)); // another vibrato rate keeps the measured extent
      this.tp = Math.abs(<f64>t[o + TRACK] - <f64>t[o]) > 0.8 ? <f64>t[f < 0.5 ? o : o + TRACK] : mix(t, o, 0, f); // a finger change stays a step
      const v = b + 0.5 * f * (c - a + f * (2.0 * a - 5.0 * b + 4.0 * c - d + f * (3.0 * (b - c) + d - a)));
      sway = cents + human * ((v + own * (mix(t, o, 2, f) * Math.min(1.0, this.p[3]) * Math.sin(this.vp) - v)) * this.p[4] / 20.0 - cents);
      flow *= this.even0 + human * (mix(t, o, 3, f) - this.even0);
      contact = 1.0 + human * (mix(t, o, 4, f) - 1.0);
      force = human * mix(t, o, 5, f);
    }
    // bow arm: the speed passes through zero at each bow change while the hair keeps contact
    const on = this.gate;
    const vmax = 0.85 * Math.pow(Math.max(0.0, this.p[1]), 1.4) * flow * (1.0 + 0.09 * this.d1 + 0.04 * this.d5);
    const press = this.p[0] + 0.16 * (flow - 1.0) + force, place = this.p[2] * contact;
    const kv = Math.min(1.0, h / ((on ? this.atk : this.rel) * 0.5));
    this.v1 += kv * ((on ? this.dir * vmax : 0.0) - this.v1); this.v2 += kv * (this.v1 - this.v2);
    this.fe += Math.min(1.0, h / (on ? this.atk * 0.3 : this.rel)) * ((on ? 1.0 : 0.0) - this.fe);
    this.amp += Math.min(1.0, h / 0.02) * (vmax - this.amp);
    // corner rounding (Cremer)
    const crT = Math.pow(10.0, clampf(22.0 * (press - 0.5) - 7.0 * Math.log(Math.max(0.02, place) / 0.11), -10.0, 8.0) / 20.0);
    this.crG += Math.min(1.0, h / 0.015) * (crT - this.crG);
    this.bowPos = clampf(this.bowPos + this.v2 * h / 1.7, 0.01, 0.99);
    const dm = this.p[7], pr = clampf(press, 0.0, 1.0);
    for (let i = 0; i < 4; i++) {
      const s = this.strings[i];
      const lead = i == this.lead;
      s.gl = Math.min(1.0, s.gl + s.gi); s.pitch = s.from + (s.to - s.from) * s.gl * s.gl * (3.0 - 2.0 * s.gl);
      if (tr && s.held && (lead || s.want)) {
        if (this.tp > 12.0) {
          const lo = s.gl < 1.0 ? Math.min(s.from, s.to) - 0.6 : s.to - 0.6;
          const hi = s.gl < 1.0 ? Math.max(s.from, s.to) + 0.6 : s.to + 0.6;
          s.pitch += human * (clampf(this.tp, lo, hi) - s.pitch);
        } else if (s.to != OPEN(i)) s.pitch += human * this.tp;
      }
      const isOpen = s.to == OPEN(i);
      const vib = isOpen && (tr ? this.tp <= 12.0 : this.p[4] * this.vs < 1.0) ? 0.0 : s.held ? sway : 0.0;
      s.f0 = hz(s.pitch + (vib + (s.held && !tr ? 1.2 * this.d3 : 0.0) + 9.0 * s.acc) / 100.0);
      s.wt += Math.min(1.0, h / 0.007) * ((s.want && (on || this.fe > 0.02) ? 1.0 : 0.0) - s.wt);
      s.age += h; s.acc *= 1.0 - Math.min(1.0, h / 0.035);
      // at a note start the bow catches the string nearer the bridge, then drifts to the contact point
      if (s.age > 0.06) s.cat *= 1.0 - h / 0.05;
      const calm = 1.0 - 0.8 * s.acc;
      let beta = clampf(place * (1.0 + (0.09 * this.d4 + 0.02 * this.d5) * calm), 0.02, 0.25);
      if (beta > 0.07) beta += (0.07 - beta) * s.cat;
      if (s.pluck) beta = 0.23;
      s.beta += Math.min(1.0, h / 0.004) * (beta - s.beta); beta = s.beta;
      // pressure selects a point between the Schelleng minimum and maximum bow force
      const hi = 0.72 * Math.pow(Math.min(1.0, beta / 0.08), 0.7), lo = Math.min(0.26, hi * 0.75);
      let N = s.wt * lo * Math.pow(hi / lo, pr) * (this.amp * (1.0 - this.soft) + this.soft * Math.min(this.amp, Math.abs(this.v2) + 0.15 * this.amp) + 0.004)
        / ((MU_S - MU_D) * beta) * this.fe * Math.max(0.4, 1.0 + 0.8 * s.acc + 0.13 * this.d2 * calm + 0.07 * this.d5 * calm + 0.08 * wave);
      if (N < 1e-6) N = 0;
      // ringing time: open strings ring long, a held finger absorbs more, a finger that leaves absorbs most
      const T60 = (isOpen ? 1.9 : s.held ? 0.8 : 0.3) * Math.pow(2.0, 1.6 - 5.0 * dm) * Math.pow(440.0 / s.f0, 0.4);
      const fc = (6200.0 + 2300.0 * <f64>i) * Math.pow(2.0, 0.6 - 2.0 * dm);
      s.noise = 0.5 * this.p[6]; s.tune(s.f0, beta, T60, fc, -0.8 + 0.09 * <f64>i); s.bow(this.v2, N);
      s.gain = 0.2 * Math.pow(beta / 0.1, 0.5) * (s.pluck ? 1.5 : 1.0) * this.evened(s.pitch, this.p[5]);
      s.energy += Math.min(1.0, h / 0.03) * (s.f * s.f - s.energy);
      if (!s.want && !s.held && s.energy < 2e-5 && !isOpen) { s.from = OPEN(i); s.to = OPEN(i); s.gl = 1; s.pluck = false; }
    }
    this.vol = this.p[9] * this.p[9] * 2.0; this.color = 1.0 + 0.35 * this.p[5];
    this.idle = !on && this.level < 2e-6 && !(this.s0.extN > 0 || this.s1.extN > 0 || this.s2.extN > 0 || this.s3.extN > 0);
    if (!(Math.abs(this.out) < 50.0)) this.recover();
  }
  evened(pitch: f64, amount: f64): f64 {
    const x = clampf(pitch - 55.0, 0.0, 45.99);
    const i = <i32>x;
    return 1.0 + amount * (this.even[i] + (this.even[i + 1] - this.even[i]) * (x - <f64>i) - 1.0);
  }
  // last line of defence: a non-finite or huge state restarts the resonators
  recover(): void {
    for (let i = 0; i < 4; i++) { const s = this.strings[i]; s.reset(); s.tuned = false; s.energy = 0; }
    this.body.reset(); this.hall.reset(); this.zz1 = 0; this.zz2 = 0; this.yz1 = 0; this.yz2 = 0;
    this.out = 0; this.level = 0; this.cr = 0;
  }

  render(L: usize, R: usize, n: i32): void {
    const s0 = this.s0, s1 = this.s1, s2 = this.s2, s3 = this.s3, hall = this.hall, body = this.body;
    const os = this.os;
    for (let i = 0; i < n; i++, this.clock += 1.0) {
      const perf = this.perf;
      if (perf) {
        const ev = perf.events;
        while (this.next < ev.length && this.clock >= this.start + ev[this.next] * this.fs) {
          const q = this.next; this.next += STRIDE;
          this.fire(<i32>ev[q + 1], ev[q + 2], ev[q + 3], ev[q + 4], <i32>ev[q + 5], ev[q + 6]);
        }
      }
      if (--this.ctl < 0) { this.control(); this.ctl = CTL - 1; }
      const at = <usize>(i << 2);
      if (this.idle) { store<f32>(L + at, 0); store<f32>(R + at, 0); continue; }
      let x: f64 = 0;
      const mob = 0.0022 * body.v;
      for (let k = 0; k < os; k++) {
        const f0 = s0.incoming(), f1 = s1.incoming(), f2 = s2.incoming(), f3 = s3.incoming();
        const vb = 0.0021 * (f0 + f1 + f2 + f3) + mob;
        s0.advance(vb); s1.advance(vb); s2.advance(vb); s3.advance(vb);
        const f = f0 * s0.gain + f1 * s1.gain + f2 * s2.gain + f3 * s3.gain + 1e-15;
        const a = this.zb * f + this.zz1;
        this.zz1 = 2.0 * this.zb * f + this.za1 * a + this.zz2; this.zz2 = this.zb * f + this.za2 * a;
        x = this.yb * a + this.yz1;
        this.yz1 = 2.0 * this.yb * a + this.ya1 * x + this.yz2; this.yz2 = this.yb * a + this.ya2 * x;
      }
      this.cr += this.crK * (x - this.cr); x = this.cr + (x - this.cr) * this.crG;
      if (this.knock + this.slide > 1e-5) {
        const q = this.rnd();
        this.thud += 0.12 * (q - this.thud);
        x += (this.thud * 2.5 * this.knock + (q - this.thud) * this.slide) * this.p[6] * 4.0;
        this.knock *= this.kd; this.slide *= this.sd;
      }
      body.run(x * this.color, this.p[5]);
      let l = body.l * this.swc - body.r * this.sws, r = body.r * this.swc + body.l * this.sws;
      if (this.p[8] > 1e-4) { hall.run(l, r); l += hall.l * this.p[8] * 1.6; r += hall.r * this.p[8] * 1.6; }
      this.out = l + r;
      const m = Math.abs(l);
      this.level = m > this.level ? m : this.level * 0.9997;
      store<f32>(L + at, <f32>limit(l * this.vol)); store<f32>(R + at, <f32>limit(r * this.vol));
    }
  }
}

// column c of the track at frame offset o, between this frame and the next
@inline function mix(t: Float32Array, o: i32, c: i32, f: f64): f64 {
  return <f64>t[o + c] + (<f64>t[o + c + TRACK] - <f64>t[o + c]) * f;
}

// ---- Performance sequencer -------------------------------------------
// Turns a compact text score into timed events for the model (port of perform() of Cremona).
//
//   a4:2      note and length in sixteenths      ~  slur from the previous note     '  staccato
//   d4+f4+a4  double stop or rolled chord        >  accent                          ^  slide into the note
//   r:4       rest                               /2 play on string 2 (0 = G)        |  bar line (ignored)
//   !1.2      dynamic level                      =96 tempo in quarter notes         &.5 vibrato amount
//   -:8       hold and change only the dynamic
//   %.5:1.2   after a note: grow or fade to 1.2 times its level, reached half way through it (added)
//   c4_       a note of a chord held over from the chord before (accompaniment only)
//   e4:8{f4}  trill on the top note with the upper note in braces (added for Tartini; not in Cremona)

const TRILL: f64 = 0.072; // seconds per note of a trill

class Tok {
  kind: i32 = 0; // 0 note, 1 rest, 2 hold, 3 dynamic, 4 tempo, 5 vibrato, 6 swell
  value: f64 = 0;
  notes: Array<i32> = new Array<i32>();
  dur: f64 = 1;
  slur: bool = false; stacc: bool = false; accent: bool = false; slide: bool = false; tied: bool = false;
  str: i32 = -1;
  upper: i32 = 0;
  time: f64 = 0; level: f64 = 0; // phrasing
}

class Piece {
  constructor(
    public id: string, public bpm: f64, public lead: f64, public start: f64, public vib: f64,
    public human: f64, public span: f64, public release: f64, public score: string) {}
}

function midiOf(s: string, at: i32): i32 {
  const c = s.charCodeAt(at);
  const step = c == 99 ? 0 : c == 100 ? 2 : c == 101 ? 4 : c == 102 ? 5 : c == 103 ? 7 : c == 97 ? 9 : 11;
  let i = at + 1, acc = 0;
  const a = s.charCodeAt(i);
  if (a == 35) { acc = 1; i++; } else if (a == 98) { acc = -1; i++; }
  return 12 * (s.charCodeAt(i) - 48 + 1) + step + acc;
}

function parseScore(score: string): Array<Tok> {
  const out = new Array<Tok>();
  const n = score.length;
  let i = 0, dur: f64 = 1;
  while (i < n) {
    while (i < n && score.charCodeAt(i) <= 32) i++;
    let e = i;
    while (e < n && score.charCodeAt(e) > 32) e++;
    if (e == i) break;
    const w = score.substring(i, e);
    i = e;
    const c = w.charCodeAt(0);
    if (c == 124) continue; // |
    const t = new Tok();
    if (c == 33 || c == 61 || c == 38) { // ! = &
      t.kind = c == 33 ? 3 : c == 61 ? 4 : 5;
      t.value = F64.parseFloat(w.substring(1));
      out.push(t);
      continue;
    }
    if (c == 37) { // %where:how much
      t.kind = 6;
      t.value = F64.parseFloat(w.substring(w.indexOf(":") + 1));
      t.level = F64.parseFloat(w.substring(1, w.indexOf(":")));
      out.push(t);
      continue;
    }
    let j = 0;
    if (c == 114) { t.kind = 1; j = 1; }
    else if (c == 45) { t.kind = 2; j = 1; }
    else {
      while (j < w.length) {
        const at = j;
        j++;
        const a = w.charCodeAt(j);
        if (a == 35 || a == 98) j++;
        j++; // octave
        t.notes.push(midiOf(w, at));
        if (j < w.length && w.charCodeAt(j) == 95) { t.tied = true; j++; } // "_": held over (accompaniment)
        if (j < w.length && w.charCodeAt(j) == 43) j++; else break;
      }
    }
    if (j < w.length && w.charCodeAt(j) == 58) { // :length
      let k = ++j;
      while (k < w.length && (w.charCodeAt(k) == 46 || (w.charCodeAt(k) >= 48 && w.charCodeAt(k) <= 57))) k++;
      dur = F64.parseFloat(w.substring(j, k));
      j = k;
    }
    t.dur = dur;
    while (j < w.length) {
      const f = w.charCodeAt(j);
      if (f == 126) t.slur = true; else if (f == 39) t.stacc = true; else if (f == 62) t.accent = true; else if (f == 94) t.slide = true;
      else break;
      j++;
    }
    if (j < w.length && w.charCodeAt(j) == 47) { t.str = w.charCodeAt(j + 1) - 48; j += 2; }
    if (j < w.length && w.charCodeAt(j) == 123) t.upper = midiOf(w, j + 1);
    out.push(t);
  }
  return out;
}

function topNote(t: Tok): i32 {
  let m = 0;
  for (let i = 0; i < t.notes.length; i++) if (t.notes[i] > m) m = t.notes[i];
  return m;
}
function hasPitch(t: Tok): bool { return t.kind == 0; }
function isTimed(t: Tok): bool { return t.kind <= 2; }

// Phrasing: how much longer and louder a player makes each note.
function phrasing(toks: Array<Tok>, span: f64): Array<Tok> {
  const N = new Array<Tok>();
  for (let i = 0; i < toks.length; i++) if (isTimed(toks[i])) N.push(toks[i]);
  let a = 0, at: f64 = 0;
  for (let i = 0; i < N.length; i++) {
    at += N[i].dur;
    const last = i == N.length - 1;
    if (!last && at < span && !(N[i].kind == 1 && N[i].dur >= 4.0)) continue;
    let x: f64 = 0, sum: f64 = 0;
    let count = 0;
    for (let j = a; j <= i; j++) if (hasPitch(N[j])) { sum += <f64>topNote(N[j]); count++; }
    const mean = sum / <f64>(count != 0 ? count : 1);
    for (let j = a; j <= i; j++) {
      const n = N[j];
      const u = (x + n.dur / 2.0) / at;
      x += n.dur;
      n.time = -0.035 + 0.10 * Math.pow(Math.abs(2.0 * u - 0.9), 3.0) + (last ? 0.10 * Math.max(0.0, u - 0.7) / 0.3 : 0.0);
      if (hasPitch(n)) n.level = 0.09 * Math.sin(Math.PI * Math.min(1.0, u * 1.1)) - 0.05 + 0.007 * clampf(<f64>topNote(n) - mean, -12.0, 12.0);
      if (hasPitch(n) && j > 0 && j + 1 < N.length) {
        const prev = <f64>topNote(N[j - 1]), next = <f64>topNote(N[j + 1]);
        if (<f64>topNote(n) - prev > 2.0 && <f64>topNote(n) > next && n.dur >= 1.0) n.time += 0.05;
      }
    }
    a = i + 1; at = 0;
  }
  return N;
}

// ---- the gestures of the human player (take.ts) ----------------------
class Note {
  at: i32 = 0; midi: f64 = 0; slur: i32 = 0; stretch: f64 = 0; len: i32 = 0;
  vibrato: f64 = 0; level: f64 = 0; tune: f64 = 0; accent: f64 = 0;
}

function base64(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  let n = 0, acc: u32 = 0, bits = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    let v: i32 = -1;
    if (c >= 65 && c <= 90) v = c - 65; else if (c >= 97 && c <= 122) v = c - 71; else if (c >= 48 && c <= 57) v = c + 4;
    else if (c == 43) v = 62; else if (c == 47) v = 63;
    if (v < 0) continue;
    acc = (acc << 6) | <u32>v; bits += 6;
    if (bits >= 8) { bits -= 8; out[n++] = <u8>(acc >> bits); }
  }
  return out;
}

function smooth(x: Float32Array, s: i32, e: i32, w: i32, out: Float32Array): void {
  for (let k = s; k < e; k++) {
    let a: f64 = 0, b: f64 = 0;
    for (let j = -2 * w; j <= 2 * w; j++) {
      const m = k + j;
      const r: f64 = m < s ? 2.0 * <f64>x[s] - <f64>x[min(e - 1, 2 * s - m)] : m >= e ? 2.0 * <f64>x[e - 1] - <f64>x[max(s, 2 * e - 2 - m)] : <f64>x[m];
      const q = <f64>j / <f64>w;
      const g = Math.exp(-0.5 * q * q);
      a += g * r; b += g;
    }
    out[k] = <f32>(a / b);
  }
}

class Player {
  n: i32 = TAKE_FRAMES;
  notes: Array<Note> = new Array<Note>();
  centre: Float32Array = new Float32Array(TAKE_FRAMES);
  vibrato: Float32Array = new Float32Array(TAKE_FRAMES);
  extent: Float32Array = new Float32Array(TAKE_FRAMES);
  speed: Float32Array = new Float32Array(TAKE_FRAMES);
  contact: Float32Array = new Float32Array(TAKE_FRAMES);
  force: Float32Array = new Float32Array(TAKE_FRAMES);

  constructor() {
    const raw = base64(TAKE_DATA);
    const n = TAKE_FRAMES, slow = (n + 3) / 4;
    const parts = TAKE_NOTES.split(" ");
    for (let i = 0; i < parts.length; i++) {
      const f = parts[i].split(",");
      const q = new Note();
      q.at = <i32>F64.parseFloat(f[0]); q.midi = F64.parseFloat(f[1]); q.slur = <i32>F64.parseFloat(f[2]); q.stretch = F64.parseFloat(f[4]) / 100.0;
      this.notes.push(q);
    }
    for (let i = 0; i < this.notes.length; i++) {
      const q = this.notes[i];
      const end = i + 1 < this.notes.length ? this.notes[i + 1].at : <i32>Math.round(TAKE_STOP * 100.0);
      q.len = end - q.at;
    }
    const cents = new Float32Array(n), size = new Float32Array(n);
    for (let k = 0; k < n; k++) cents[k] = <f32>(<f64>raw[k] / 255.0 * 180.0 - 90.0);
    for (let k = 0; k < n; k++) {
      const u = <f64>k / 4.0;
      const i = min(slow - 2, <i32>u);
      const f = u - <f64>i;
      this.speed[k] = <f32>Math.pow(10.0, (<f64>raw[n + k] / 255.0 * 36.0 - 30.0) / 20.0);
      const c = 2 * n, g = 2 * n + slow;
      this.contact[k] = <f32>Math.exp((<f64>raw[c + i] + (<f64>raw[c + i + 1] - <f64>raw[c + i]) * f) / 255.0 * 1.5 - 0.9);
      this.force[k] = <f32>((<f64>raw[g + i] + (<f64>raw[g + i + 1] - <f64>raw[g + i]) * f) / 255.0 * 0.75 - 0.25);
    }
    // split the pitch curve into a slow centre and the vibrato
    const count = this.notes.length;
    for (let i = 0; i < count; i++) {
      const q = this.notes[i];
      const s = i != 0 ? q.at : 0, e = i < count - 1 ? q.at + q.len : n;
      smooth(cents, s, e, 9, this.centre);
      for (let k = s; k < e; k++) {
        this.vibrato[k] = <f32>(<f64>cents[k] - <f64>this.centre[k]);
        size[k] = <f32>(Math.abs(<f64>this.vibrato[k]) * 1.57);
        this.centre[k] = <f32>(<f64>this.centre[k] / 100.0);
      }
      smooth(size, s, e, 9, this.extent);
      let v: f64 = 0, a: f64 = 0, t: f64 = 0, c = 0;
      for (let k = s + 8; k < e - 6; k++) { v += <f64>this.extent[k]; a += Math.log(<f64>this.speed[k]); t += <f64>this.centre[k]; c++; }
      q.vibrato = v / <f64>c; q.level = a / <f64>c; q.tune = t / <f64>c;
    }
    for (let i = 0; i < count; i++) {
      let a: f64 = 0, c = 0;
      for (let j = max(0, i - 4); j < min(count, i + 5); j++) { a += this.notes[j].level; c++; }
      this.notes[i].accent = this.notes[i].level - a / <f64>c;
    }
  }
}

// a played note that borrows a gesture
class Line {
  constructor(public at: f64, public len: f64, public midi: f64, public slur: i32, public vibrato: f64) {}
}

// Each note borrows the gesture of the most similar recorded note. Vibrato and intonation keep their
// real speed, the bow stroke stretches to the new length.
function borrow(player: Player, track: Float32Array, line: Array<Line>, amount: f64): void {
  const count = player.notes.length;
  const used = new Int32Array(count);
  used.fill(-99);
  const frames = track.length / TRACK;
  for (let i = 0; i < line.length; i++) {
    const q = line[i];
    const s = <i32>Math.round(q.at * 100.0), len = <i32>Math.round(q.len * 100.0), e = min(frames, s + len);
    if (len < 3) continue;
    let best = 0;
    let low: f64 = 1e9;
    for (let n = 0; n < count; n++) {
      const d = player.notes[n];
      const c = Math.abs(Math.log(<f64>len / <f64>d.len)) + (d.slur != q.slur ? 0.35 : 0.0) + 0.02 * Math.abs(d.midi - q.midi)
        + 1.2 * Math.pow(Math.exp(<f64>(used[n] - i)), 0.3) - (len > 45 ? 0.035 * Math.min(18.0, d.vibrato) : 0.0);
      if (c < low) { low = c; best = n; }
    }
    used[best] = i;
    const d = player.notes[best];
    const last = d.len - 5, turn = <i32>(<f64>d.len * 0.35), span = last - turn;
    const quick = clampf(<f64>(len - 12) / 25.0, 0.0, 1.0);
    let mean: f64 = 0;
    for (let k = 9; k < d.len - 8; k++) mean += Math.log(<f64>player.speed[d.at + k]);
    mean /= <f64>max(1, d.len - 17);
    for (let k = s; k < e; k++) {
      let u = k - s;
      if (u > last) { u = (u - last) % (2 * span); u = u < span ? last - u : turn + u - span; } // read the vibrato back and forth
      const j = d.at + u;
      const w = <i32>(<f64>(d.at + 9) + <f64>(k - s) / <f64>len * <f64>(d.len - 18));
      const o = k * TRACK;
      const open: f64 = q.slur != 0 && k - s < 6 ? <f64>(k - s) / 6.0 : 1.0;
      track[o] = <f32>(clampf(<f64>player.centre[j] - 0.7 * d.tune, -0.22, 0.16) * amount * open * (0.4 + 0.6 * quick));
      track[o + 1] = <f32>(<f64>player.vibrato[j] * q.vibrato * (0.35 + 0.65 * quick));
      track[o + 2] = <f32>(<f64>player.extent[j] * q.vibrato * (0.35 + 0.65 * quick));
      track[o + 3] = <f32>Math.exp(clampf((Math.log(<f64>player.speed[w]) - mean) * quick, -0.5, 0.4) * amount);
      track[o + 4] = <f32>Math.pow(clampf(<f64>player.contact[w], 0.7, 1.35), 0.7 * amount * quick);
    }
  }
  for (let pass = 0; pass < 2; pass++) {
    for (let c = 3; c <= 4; c++) {
      let a = <f64>track[c];
      for (let o = TRACK + c; o < track.length - TRACK; o += TRACK) {
        const b = <f64>track[o];
        track[o] = <f32>((a + 2.0 * b + <f64>track[o + TRACK]) / 4.0);
        a = b;
      }
    }
  }
}

class Ev {
  constructor(public t: f64, public type: i32, public a: f64, public b: f64, public c: f64, public d: i32, public e: f64) {}
  @inline rank(): i32 { return this.type == EV_DYN || this.type == EV_VIB ? -1 : 1; }
}

// The pseudo random walk of the sequencer
class Rnd {
  seed: f64 = 7;
  next(): f64 { this.seed = (this.seed * 16807.0) % 2147483647.0; return this.seed / 2147483647.0 - 0.5; }
}

function placeChord(notes: Array<i32>): i32 { // lowest-to-highest notes on neighbouring strings
  for (let s = 4 - notes.length; s >= 0; s--) {
    let fits = true;
    for (let i = 0; i < notes.length; i++) if (<f64>notes[i] < OPEN(s + i)) fits = false;
    if (fits) return s;
  }
  return 0;
}

function isOpenString(n: i32): bool { return n == 55 || n == 62 || n == 69 || n == 76; }

function tune(n: i32, human: f64, T: f64, rnd: Rnd): f64 { // stopped notes are never perfectly in tune
  return isOpenString(n) ? <f64>n : <f64>n + human * rnd.next() * (T < 0.16 ? 0.10 : 0.06);
}

// marks, when given, gets [position in sixteenths, seconds, dynamic] for every step of the score,
// so that the accompaniment can follow the player's time.
function perform(piece: Piece, player: Player, marks: Array<f64> | null = null): Performance {
  const toks = parseScore(piece.score);
  phrasing(toks, piece.span);
  const ev = new Array<Ev>();
  const line = new Array<Line>();
  const human = piece.human;
  let h = 0;
  for (let i = 0; i < piece.id.length; i++) h = (h * 3 + piece.id.charCodeAt(i)) % 60;
  const rnd = new Rnd();
  let t = piece.lead, bpm = piece.bpm, dyn: f64 = 1, vib = piece.vib;
  let sounding = false;
  let position: f64 = 0;
  let noteOn: f64 = 0, noteT: f64 = 0, noteLevel: f64 = 0, reached: f64 = 0; // the note a swell shapes
  ev.push(new Ev(0, EV_VIB, vib, 1, 0, -1, 0));
  ev.push(new Ev(0, EV_DYN, piece.start, 0, 0, -1, 0));
  for (let x = 0; x < toks.length; x++) {
    const tok = toks[x];
    if (tok.kind == 3) { dyn = tok.value; continue; }
    if (tok.kind == 4) { bpm = tok.value; continue; }
    if (tok.kind == 5) { vib = tok.value; ev.push(new Ev(t, EV_VIB, vib, 1, 0, -1, 0)); continue; }
    if (tok.kind == 6) {
      const from = Math.max(reached * noteT, 0.015); // the note's own level is set first
      ev.push(new Ev(noteOn + from, EV_DYN, noteLevel * tok.value, Math.max(0.01, tok.level * noteT - from), 0, -1, 0));
      reached = tok.level;
      continue;
    }
    const real = player.notes[4 + h++ % 84];
    const plain = tok.dur * 15.0 / bpm;
    const T = plain * (1.0 + human * (tok.time + real.stretch * (plain < 0.2 ? 0.2 : 0.5)));
    const on = t + (T > 0.16 && sounding ? rnd.next() * 0.012 : rnd.next() * 0.003);
    if (marks) { marks.push(position); marks.push(t); marks.push(dyn); }
    position += tok.dur;
    if (tok.kind == 1) { if (sounding) ev.push(new Ev(t, EV_LIFT, 0.06, 0, 0, -1, 0)); sounding = false; t += T; continue; }
    if (tok.kind == 2) { ev.push(new Ev(t, EV_DYN, dyn, T, 0, -1, 0)); t += T; continue; }
    const notes = tok.notes.slice(0);
    for (let i = 1; i < notes.length; i++) { // ascending
      const v = notes[i];
      let j = i - 1;
      while (j >= 0 && notes[j] > v) { notes[j + 1] = notes[j]; j--; }
      notes[j + 1] = v;
    }
    const count = notes.length, top = notes[count - 1];
    const full = dyn * (tok.accent ? 1.3 : 1.0) * (1.0 + human * (tok.level + (tok.dur * 15.0 / bpm < 0.2 ? 0.08 : 0.4) * real.accent));
    const share: f64 = count == 1 ? 1.0 : count == 2 ? 0.94 : 0.8; // two strings are louder than one
    const level = (full > 1.0 ? 1.0 + 0.65 * (full - 1.0) : full) * share;
    const trill = tok.upper != 0 && T > 0.1;
    let str = tok.str >= 0 ? tok.str : count > 1 ? placeChord(notes) : -1;
    if (trill && str < 0) str = top < 62 ? 0 : top < 69 ? 1 : top < 76 ? 2 : 3; // a trill stays on one string
    // left hand: wider and faster vibrato on long and strong notes, almost none on fast ones
    const depth = vib * (T < 0.16 ? 0.15 : T < 0.34 ? 0.55 : 0.85 + 0.3 * Math.min(1.0, T / 1.5)) * (1.0 + human * (0.5 * rnd.next() + 0.25 * (level - 1.0)));
    if (vib != 0.0) {
      const rate = 1.0 + human * (0.14 * rnd.next() + 0.05 * (level - 1.0));
      ev.push(new Ev(on, EV_VIB, trill ? 0.0 : Math.max(0.0, depth), rate, 0, -1, 0));
    }
    noteOn = on; noteT = T; noteLevel = level; reached = 0;
    const slur = tok.slur && sounding, stacc = tok.stacc;
    line.push(new Line(on, T, <f64>top, slur ? 1 : 0, stacc || trill ? 0.0 : vib));
    ev.push(new Ev(on, EV_DYN, level * (1.0 + rnd.next() * 0.08), slur ? T * 0.6 : 0.006, 0, -1, 0));
    const attack: f64 = stacc ? 0.011 : T < 0.16 ? 0.014 : T < 0.35 ? 0.028 : tok.accent ? 0.03 : T < 0.8 ? 0.06 : 0.11;
    const glide = tok.slide ? Math.min(0.2, T * 0.35) : Math.min(0.045, 0.012 + T * 0.06);
    if (count > 2) { // roll the chord: lower pair before the beat, upper notes on the beat
      const low0 = tune(notes[0], human, T, rnd), low1 = tune(notes[1], human, T, rnd);
      ev.push(new Ev(on - 0.085, EV_NOTE, low0, 0, 0.022, str, low1));
      const up = count == 4 ? 2 : 1;
      const up0 = tune(notes[up], human, T, rnd), up1 = tune(notes[up + 1], human, T, rnd);
      ev.push(new Ev(on + 0.015, EV_NOTE, up0, 2, 0.012, str + up, up1));
    } else {
      const n0 = tune(notes[0], human, T, rnd);
      const n1 = count > 1 ? tune(notes[1], human, T, rnd) : 0.0;
      ev.push(new Ev(on, EV_NOTE, n0, slur ? 1.0 : 0.0, slur ? glide : attack, str, n1));
      if (trill) {
        // A trill that runs on into the next note (the Devil's Trill over a moving lower voice) ends
        // on the upper note, so that the alternation goes on. Otherwise it ends on the main note.
        let next = x + 1;
        while (next < toks.length && toks[next].kind > 2) next++;
        const goesOn = next < toks.length && toks[next].kind == 0 && toks[next].upper == tok.upper && topNote(toks[next]) == top;
        let m = <i32>(T / TRILL);
        if (goesOn) m = max(2, <i32>Math.round(T / TRILL / 2.0) * 2);
        else {
          if ((m & 1) == 0) m--;
          m = max(3, m); // main, upper, ..., main
        }
        for (let k = 1; k < m; k++) {
          const moving: f64 = (k & 1) != 0 ? <f64>tok.upper : <f64>top;
          const at = on + <f64>k * T / <f64>m;
          if (count > 1) ev.push(new Ev(at, EV_NOTE, n0, 1, 0.008, str, moving));
          else ev.push(new Ev(at, EV_NOTE, moving, 1, 0.008, str, 0));
        }
      }
    }
    sounding = true;
    if (stacc) { ev.push(new Ev(on + Math.min(T * 0.52, 0.16), EV_LIFT, 0.018, 0, 0, -1, 0)); sounding = false; }
    t += T;
  }
  const end = t + 1.6;
  if (marks) { marks.push(position); marks.push(t); marks.push(dyn); }
  ev.push(new Ev(Math.min(t, end - 0.3), EV_LIFT, piece.release, 0, 0, -1, 0));
  ev.push(new Ev(end, EV_END, 0, 0, 0, -1, 0));
  for (let i = 0; i < ev.length; i++) if (ev[i].t < 0.0) ev[i].t = 0;
  for (let i = 1; i < ev.length; i++) { // stable insertion sort: by time, dynamics and vibrato first
    const v = ev[i];
    let j = i - 1;
    while (j >= 0 && (ev[j].t > v.t || (ev[j].t == v.t && ev[j].rank() > v.rank()))) { ev[j + 1] = ev[j]; j--; }
    ev[j + 1] = v;
  }
  const out = new Performance();
  out.seconds = end;
  const events = new Float64Array(ev.length * STRIDE);
  for (let i = 0; i < ev.length; i++) {
    const o = i * STRIDE, e = ev[i];
    events[o] = e.t; events[o + 1] = <f64>e.type; events[o + 2] = e.a; events[o + 3] = e.b; events[o + 4] = e.c; events[o + 5] = <f64>e.d; events[o + 6] = e.e;
  }
  out.events = events;
  const track = new Float32Array((<i32>Math.ceil(end * 100.0) + 8) * TRACK);
  for (let o = 0; o < track.length; o += TRACK) { track[o + 3] = 1; track[o + 4] = 1; }
  borrow(player, track, line, Math.min(1.0, human));
  out.track = track;
  return out;
}

// ---- the accompaniment: violin II, violin III and cello ---------------
// No recorded gestures here: each part is a plain list of bow strokes, placed on the solo's time.
class Cue {
  constructor(public t: f64, public part: i32, public type: i32, public a: f64, public b: f64, public c: f64, public d: i32, public e: f64) {}
}

// Where the solo player is at a position of the score. `marks` comes from perform().
class TimeMap {
  k: i32 = 0;
  constructor(public marks: Array<f64>) {}
  at(position: f64): f64 {
    const m = this.marks, count = m.length / 3;
    while (this.k > 0 && m[this.k * 3] > position) this.k--;
    while (this.k + 2 < count && m[(this.k + 1) * 3] <= position) this.k++;
    const o = this.k * 3, p0 = m[o], p1 = m[o + 3];
    return m[o + 1] + (p1 > p0 ? (position - p0) / (p1 - p0) : 0.0) * (m[o + 4] - m[o + 1]);
  }
  get dynamic(): f64 { return this.marks[this.k * 3 + 2]; } // at the position asked for last
}

// Appends the cues of one part (0 violin II, 1 violin III, 2 cello).
function accompany(part: i32, text: string, marks: Array<f64>, cues: Array<Cue>): void {
  const toks = parseScore(text);
  const rnd = new Rnd();
  rnd.seed = <f64>(11 + part * 6);
  const map = new TimeMap(marks);
  let position: f64 = 0;
  let sounding = false;
  let previous = new Array<i32>();
  let own: f64 = 0; // the part's own level, when its text gives one
  let noteOn: f64 = 0, noteT: f64 = 0, noteLevel: f64 = 0, reached: f64 = 0;
  for (let x = 0; x < toks.length; x++) {
    const tok = toks[x];
    if (tok.kind == 3) { own = tok.value; continue; }
    if (tok.kind == 6) {
      const from = Math.max(reached * noteT, 0.02);
      cues.push(new Cue(noteOn + from, part, EV_DYN, noteLevel * tok.value, Math.max(0.01, tok.level * noteT - from), 0, -1, 0));
      reached = tok.level;
      continue;
    }
    if (!isTimed(tok)) continue;
    const t0 = map.at(position), dynamic = map.dynamic;
    position += tok.dur;
    const t1 = map.at(position);
    if (tok.kind != 0) {
      if (sounding) cues.push(new Cue(t0, part, EV_LIFT, 0.08, 0, 0, -1, 0));
      sounding = false;
      continue;
    }
    const notes = tok.notes.slice(0);
    for (let i = 1; i < notes.length; i++) {
      const v = notes[i];
      let j = i - 1;
      while (j >= 0 && notes[j] > v) { notes[j + 1] = notes[j]; j--; }
      notes[j + 1] = v;
    }
    const n = notes.length;
    let same = sounding && tok.tied && n == previous.length;
    for (let i = 0; i < n && same; i++) if (notes[i] != previous[i]) same = false;
    previous = notes;
    const level = (own > 0.0 ? own : (0.35 + 0.5 * dynamic) * (part == 2 ? 0.9 : 0.75)) * (tok.accent ? 1.2 : 1.0);
    noteOn = t0; noteT = t1 - t0; noteLevel = level; reached = 0;
    cues.push(new Cue(t0, part, EV_DYN, level * (1.0 + rnd.next() * 0.1), 0.01, 0, -1, 0));
    // long notes get more vibrato than passing ones
    if (own > 0.0) cues.push(new Cue(t0, part, EV_VIB, t1 - t0 < 0.3 ? 0.3 : t1 - t0 < 0.8 ? 0.6 : 0.9, 1, 0, -1, 0));
    if (!same) { // else the bow just goes on
      const on = t0 + rnd.next() * 0.012;
      const slur = tok.tied && sounding;
      const attack: f64 = t1 - t0 < 0.4 ? 0.022 : 0.05;
      if (n > 2) {
        const str = placeChord(notes), up = n == 4 ? 2 : 1;
        cues.push(new Cue(on - 0.06, part, EV_NOTE, <f64>notes[0], 0, 0.022, str, <f64>notes[1]));
        cues.push(new Cue(on + 0.01, part, EV_NOTE, <f64>notes[up], 2, 0.012, str + up, <f64>notes[up + 1]));
      } else {
        cues.push(new Cue(on, part, EV_NOTE, <f64>notes[0], slur ? 1 : 0, slur ? 0.02 : attack,
          n > 1 ? placeChord(notes) : -1, n > 1 ? <f64>notes[1] : 0.0));
      }
    }
    sounding = true;
    // short notes are played with separate, lifted strokes, unless the next one holds them
    let next = x + 1;
    while (next < toks.length && !isTimed(toks[next])) next++;
    if (tok.dur <= 2.0 && !(next < toks.length && toks[next].tied)) {
      cues.push(new Cue(t0 + 0.72 * (t1 - t0), part, EV_LIFT, 0.05, 0, 0, -1, 0));
      sounding = false;
    }
  }
  if (sounding) cues.push(new Cue(map.at(position), part, EV_LIFT, 0.6, 0, 0, -1, 0));
}

function byTime(cues: Array<Cue>): Array<Cue> {
  for (let i = 1; i < cues.length; i++) { // stable insertion sort, the lists are nearly in order
    const v = cues[i];
    let j = i - 1;
    while (j >= 0 && cues[j].t > v.t) { cues[j + 1] = cues[j]; j--; }
    cues[j + 1] = v;
  }
  return cues;
}

// ---- Giuseppe Tartini, Sonata in G minor, "Devil's Trill" (B.g5) ------
// Transcribed for this plugin from the violin part of the edition by Delphin Alard
// (Mainz, B. Schott's Soehne, about 1863, plate 17184; public domain). The repeats of the
// edition are written out by arrange.mjs (build.mjs puts them in); pencil fingerings are ignored, and grace-note groups are played as short trills.
// The notation is explained in sequencer.ts. Bar lines ("|") are ignored by the player.

const SCORE_I: string = `
=28.8 !0.478 g4+d5:3 %0.45:1.25 %1:0.92 !0.513 eb5:1 !0.498 d5:2 %0.45:1.22 %1:0.95 =39.6 !0.607 c5+eb5:1 !0.663 f5:1 !0.602 g5:2 %0.45:1.2 %1:0.93 !0.598 eb5:2~ %0.45:1.21 %1:0.93 =47.7 !0.625 g4+eb5:10 %0.22:1.2 %0.45:1.27 %0.72:1.24 %1:1 =48.1 !0.683 g4+d5:2 %0.45:1.2 %1:0.93 |
=48.6 !0.729 c4+c5:4 %0.45:1.23 %1:0.93 !0.711 c4+c5:2~ %0.45:1.2 %1:0.92 =48.3 !0.695 c#4+bb4:3 %0.45:1.22 %1:0.92 !0.803 a4:1~ !0.673 bb4:2~ %0.45:1.2 %1:0.9 =46.6 !0.71 d4+bb4:2 %0.45:1.2 %1:0.9 =46.4 !0.625 d4+a4:10 %0.22:1.2 %0.45:1.27 %0.72:1.2 %1:1 |
=46.9 !0.748 bb4:3 %0.45:1.22 %1:0.95 !0.83 c5:1 !0.787 bb4:2 %0.45:1.2 %1:0.94 =46.8 !0.933 g4+b4:6 %0.22:1.17 %0.45:1.27 %0.72:1.24 %1:1.01 =46.5 !0.986 g4+c5:3 %0.45:1.22 %1:0.95 !1.089 b4:1~ !1.013 c5:2~ %0.45:1.2 %1:0.92 =45 !1.009 g4+c5:4 %0.45:1.24 %1:0.89 !1.04 c#5:2~ %0.45:1.21 %1:0.89 |
=42.9 !0.933 d5:2 %0.45:1.21 %1:0.89 !1.033 c5:1~ !0.852 bb4:1~ !0.929 a4:1~ !0.762 g4:1~ !0.666 bb4:3 %0.45:1.23 %1:0.86 !0.735 c5:1 !0.664 a4:1.5 !0.611 a4:0.5 =44.9 !0.515 g3+g4:6 %0.22:1.22 %0.45:1.24 %0.72:1.12 %1:0.87 =45.9 !0.477 g4:6~ %0.22:1.2 %0.45:1.27 %0.72:1.18 %1:0.94 |
=45.2 !0.566 bb4+f5:3 %0.45:1.22 %1:0.93 !0.607 g5:1 !0.555 f5:2 %0.45:1.2 %1:0.92 =43.9 !0.648 eb5+g5:1 !0.686 a5:1~ !0.588 bb5:2~ %0.45:1.2 %1:0.93 !0.589 g5:2~ %0.45:1.2 %1:0.93 =44.2 !0.601 bb4+g5:2 %0.45:1.2 %1:0.93 =45.4 !0.623 bb4+f5:8~ %0.22:1.18 %0.45:1.27 %0.72:1.27 %1:1.12 =46.6 !0.777 d4+f5:2 %0.45:1.2 %1:0.95 |
=48.7 !0.87 eb4+eb5:4 %0.45:1.23 %1:0.95 !0.951 eb4+eb5:2~ %0.45:1.2 %1:0.93 =49.2 !0.872 e4+db5:3 %0.45:1.22 %1:0.93 !1.028 c5:1~ !0.879 db5:2~ %0.45:1.2 %1:0.92 =48.4 !0.87 f4+db5:2 %0.45:1.2 %1:0.92 =47.4 !0.847 f4+c5:10~ %0.22:1.19 %0.45:1.26 %0.72:1.14 %1:0.87 |
=45.4 !0.818 d4+bb4:3 %0.45:1.22 %1:0.91 !0.854 c5:1 !0.771 bb4:2 %0.45:1.2 %1:0.92 =44.4 !0.818 d4+f5:2 %0.45:1.2 %1:0.92 !0.788 d5:2~ %0.45:1.2 %1:0.9 !0.729 bb4:2~ %0.45:1.21 %1:0.9 !0.682 eb4+bb4:4 %0.45:1.25 %1:0.86 !0.655 a4:2~ %0.45:1.21 %1:0.88 =45.4 !0.522 bb4:6 %0.22:1.23 %0.45:1.23 %0.72:1.08 %1:0.82 |
=46.5 !0.467 f4+bb4:3 %0.45:1.22 %1:0.89 !0.526 c5:1 !0.451 bb4:2 %0.45:1.2 %1:0.94 =47 !0.5 f4+f5:2 %0.45:1.2 %1:0.94 !0.502 d5:2~ %0.45:1.2 %1:0.93 !0.493 bb4:2~ %0.45:1.2 %1:0.93 =46.5 !0.51 g4+bb4:4 %0.45:1.23 %1:0.95 !0.58 a4:2~ %0.45:1.2 %1:0.94 =46.1 !0.571 bb4:6 %0.22:1.17 %0.45:1.27 %0.72:1.25 %1:1.04 |
=46.7 !0.775 e4+g5:4 %0.45:1.23 %1:0.97 !0.802 e4+g5:2 %0.45:1.2 %1:0.94 =48.1 !0.781 e4+c5:2 %0.45:1.2 %1:0.94 !0.906 e4+d5:2~ %0.45:1.2 %1:0.93 !0.881 bb4:2~ %0.45:1.2 %1:0.93 =47.4 !0.821 f4+a4:4 %0.45:1.23 %1:0.93 !0.853 g4+c5:2~ %0.45:1.2 %1:0.92 =42.9 !0.854 f4+c5:4 %0.45:1.24 %1:0.92 !0.951 eb5:2~ %0.45:1.21 %1:0.92 |
=38.5 !0.89 f4+d5:3 %0.45:1.23 %1:0.92 !0.98 c5:1~ !0.824 bb4:2~ %0.45:1.21 %1:0.92 =37.1 !0.851 f4+c5:5{d5} %0.22:1.19 %0.45:1.27 %0.72:1.19 %1:0.95 !0.931 bb4:0.5~ !0.956 c5:0.5~ !0.882 bb4:2 %0.45:1.21 %1:0.93 !0.985 e5+g5:4 %0.45:1.26 %1:0.91 =37.3 !0.83 e5+g5:4 %0.45:1.25 %1:0.58 r:2 |
=37.9 !0.883 f5:3 %0.45:1.24 %1:0.89 !0.943 eb5:1~ !0.911 d5:1~ !0.926 c5:0.5~ !0.833 bb4:0.5~ !0.792 f4+c5:5{d5} %0.22:1.19 %0.45:1.27 %0.72:1.2 %1:0.98 !0.894 bb4:0.5~ !0.925 c5:0.5~ =37.1 !0.867 bb4:2 %0.45:1.21 %1:0.94 !0.994 e5+g5:4 %0.45:1.25 %1:0.92 =35.6 !0.846 e5+g5:4 %0.45:1.26 %1:0.58 r:2 |
=33.9 !0.838 f5:3 %0.45:1.25 %1:0.86 !0.854 eb5:1~ !0.78 d5:1~ !0.765 c5:0.5~ !0.671 bb4:0.5~ !0.567 f4+c5:6{d5} %0.22:1.24 %0.45:1.23 %0.72:1.07 %1:0.8 =38.3 !0.454 bb3+f4+bb4:12 %0.22:1.17 %0.45:1.27 %0.72:1.23 %1:0.86 |
=28.8 !0.436 g4+d5:3 %0.45:1.26 %1:0.86 !0.439 eb5:1 !0.426 d5:2 %0.45:1.22 %1:0.95 =39.6 !0.518 c5+eb5:1 !0.565 f5:1 !0.513 g5:2 %0.45:1.2 %1:0.93 !0.51 eb5:2~ %0.45:1.21 %1:0.93 =47.7 !0.534 g4+eb5:10 %0.22:1.2 %0.45:1.27 %0.72:1.24 %1:1 =48.1 !0.581 g4+d5:2 %0.45:1.2 %1:0.93 |
=48.6 !0.62 c4+c5:4 %0.45:1.23 %1:0.93 !0.604 c4+c5:2~ %0.45:1.2 %1:0.92 =48.3 !0.591 c#4+bb4:3 %0.45:1.22 %1:0.92 !0.683 a4:1~ !0.572 bb4:2~ %0.45:1.2 %1:0.9 =46.6 !0.604 d4+bb4:2 %0.45:1.2 %1:0.9 =46.4 !0.531 d4+a4:10 %0.22:1.2 %0.45:1.27 %0.72:1.2 %1:1 |
=46.9 !0.636 bb4:3 %0.45:1.22 %1:0.95 !0.706 c5:1 !0.669 bb4:2 %0.45:1.2 %1:0.94 =46.8 !0.793 g4+b4:6 %0.22:1.17 %0.45:1.27 %0.72:1.24 %1:1.01 =46.5 !0.838 g4+c5:3 %0.45:1.22 %1:0.95 !0.925 b4:1~ !0.861 c5:2~ %0.45:1.2 %1:0.92 =45 !0.858 g4+c5:4 %0.45:1.24 %1:0.89 !0.884 c#5:2~ %0.45:1.21 %1:0.89 |
=42.9 !0.793 d5:2 %0.45:1.21 %1:0.89 !0.878 c5:1~ !0.724 bb4:1~ !0.79 a4:1~ !0.648 g4:1~ !0.566 bb4:3 %0.45:1.23 %1:0.86 !0.625 c5:1 !0.564 a4:1.5 !0.519 a4:0.5 =44.9 !0.438 g3+g4:6 %0.22:1.22 %0.45:1.24 %0.72:1.12 %1:0.87 =45.9 !0.405 g4:6~ %0.22:1.2 %0.45:1.27 %0.72:1.18 %1:0.94 |
=45.2 !0.481 bb4+f5:3 %0.45:1.22 %1:0.93 !0.516 g5:1 !0.472 f5:2 %0.45:1.2 %1:0.92 =43.9 !0.551 eb5+g5:1 !0.583 a5:1~ !0.5 bb5:2~ %0.45:1.2 %1:0.93 !0.5 g5:2~ %0.45:1.2 %1:0.93 =44.2 !0.511 bb4+g5:2 %0.45:1.2 %1:0.93 =45.4 !0.53 bb4+f5:8~ %0.22:1.18 %0.45:1.27 %0.72:1.27 %1:1.12 =46.6 !0.661 d4+f5:2 %0.45:1.2 %1:0.95 |
=48.7 !0.739 eb4+eb5:4 %0.45:1.23 %1:0.95 !0.808 eb4+eb5:2~ %0.45:1.2 %1:0.93 =49.2 !0.741 e4+db5:3 %0.45:1.22 %1:0.93 !0.874 c5:1~ !0.747 db5:2~ %0.45:1.2 %1:0.92 =48.4 !0.739 f4+db5:2 %0.45:1.2 %1:0.92 =47.4 !0.72 f4+c5:10~ %0.22:1.19 %0.45:1.26 %0.72:1.14 %1:0.87 |
=45.4 !0.695 d4+bb4:3 %0.45:1.22 %1:0.91 !0.726 c5:1 !0.655 bb4:2 %0.45:1.2 %1:0.92 =44.4 !0.695 d4+f5:2 %0.45:1.2 %1:0.92 !0.67 d5:2~ %0.45:1.2 %1:0.9 !0.619 bb4:2~ %0.45:1.21 %1:0.9 !0.58 eb4+bb4:4 %0.45:1.25 %1:0.86 !0.557 a4:2~ %0.45:1.21 %1:0.88 =45.4 !0.444 bb4:6 %0.22:1.23 %0.45:1.23 %0.72:1.08 %1:0.82 |
=46.5 !0.397 f4+bb4:3 %0.45:1.22 %1:0.89 !0.447 c5:1 !0.383 bb4:2 %0.45:1.2 %1:0.94 =47 !0.425 f4+f5:2 %0.45:1.2 %1:0.94 !0.426 d5:2~ %0.45:1.2 %1:0.93 !0.419 bb4:2~ %0.45:1.2 %1:0.93 =46.5 !0.434 g4+bb4:4 %0.45:1.23 %1:0.95 !0.493 a4:2~ %0.45:1.2 %1:0.94 =46.1 !0.485 bb4:6 %0.22:1.17 %0.45:1.27 %0.72:1.25 %1:1.04 |
=46.7 !0.659 e4+g5:4 %0.45:1.23 %1:0.97 !0.682 e4+g5:2 %0.45:1.2 %1:0.94 =48.1 !0.664 e4+c5:2 %0.45:1.2 %1:0.94 !0.77 e4+d5:2~ %0.45:1.2 %1:0.93 !0.749 bb4:2~ %0.45:1.2 %1:0.93 =47.4 !0.698 f4+a4:4 %0.45:1.23 %1:0.93 !0.725 g4+c5:2~ %0.45:1.2 %1:0.92 =42.9 !0.726 f4+c5:4 %0.45:1.24 %1:0.92 !0.808 eb5:2~ %0.45:1.21 %1:0.92 |
=38.5 !0.757 f4+d5:3 %0.45:1.23 %1:0.92 !0.833 c5:1~ !0.7 bb4:2~ %0.45:1.21 %1:0.92 =37.1 !0.723 f4+c5:5{d5} %0.22:1.19 %0.45:1.27 %0.72:1.19 %1:0.95 !0.791 bb4:0.5~ !0.813 c5:0.5~ !0.749 bb4:2 %0.45:1.21 %1:0.93 !0.837 e5+g5:4 %0.45:1.26 %1:0.91 =37.3 !0.706 e5+g5:4 %0.45:1.25 %1:0.58 r:2 |
=37.9 !0.751 f5:3 %0.45:1.24 %1:0.89 !0.802 eb5:1~ !0.774 d5:1~ !0.787 c5:0.5~ !0.708 bb4:0.5~ !0.673 f4+c5:5{d5} %0.22:1.19 %0.45:1.27 %0.72:1.2 %1:0.98 !0.76 bb4:0.5~ !0.786 c5:0.5~ =37.1 !0.737 bb4:2 %0.45:1.21 %1:0.94 !0.845 e5+g5:4 %0.45:1.25 %1:0.92 =35.6 !0.72 e5+g5:4 %0.45:1.26 %1:0.58 r:2 |
=33.9 !0.715 f5:3 %0.45:1.25 %1:0.86 !0.73 eb5:1~ !0.668 d5:1~ !0.655 c5:0.5~ !0.575 bb4:0.5~ !0.485 f4+c5:6{d5} %0.22:1.24 %0.45:1.23 %0.72:1.07 %1:0.8 =38.3 !0.389 bb3+f4+bb4:12 %0.22:1.17 %0.45:1.27 %0.72:1.23 %1:1.23 |
=42.2 !0.664 d4+b4:3 %0.45:1.21 %1:1.01 !0.718 c5:1 !0.761 b4:2 %0.45:1.2 %1:0.96 =43.2 !0.828 d4+f5:4 %0.45:1.23 %1:0.98 !0.93 b4:2~ %0.45:1.2 %1:0.94 =43.8 !0.92 eb4+c5:3 %0.45:1.22 %1:0.95 !1.028 b4:1~ !0.986 c5:2~ %0.45:1.2 %1:0.94 =45 !1.035 c5:6 %0.22:1.18 %0.45:1.27 %0.72:1.17 %1:0.9 |
=45.9 !1.127 e4+c#5:3 %0.45:1.22 %1:0.9 !1.039 d5:1 !0.968 c#5:2 %0.45:1.21 %1:0.88 =44.9 !0.828 e4+c#5:4 %0.45:1.25 %1:0.83 !0.756 g5:2~ %0.45:1.21 %1:0.88 =45.5 !0.608 d4+f#5:3 %0.45:1.23 %1:0.85 !0.648 e5:1 !0.592 d5:2 %0.45:1.2 %1:0.92 =46.8 !0.548 d5:6 %0.22:1.19 %0.45:1.27 %0.72:1.22 %1:1.01 |
=46.4 !0.648 bb4+d5:3 %0.45:1.21 %1:0.96 !0.703 c5+d5:1~ !0.666 bb4+d5:2 %0.45:1.2 %1:0.93 =45.7 !0.695 bb4+d5:4 %0.45:1.23 %1:0.94 !0.718 a4+d5:2~ %0.45:1.2 %1:0.93 =44.1 !0.742 g4+eb5:3 %0.45:1.22 %1:0.93 !0.906 g4+f5:1~ !0.764 g4+eb5:2 %0.45:1.2 %1:0.93 =44 !0.778 g4+eb5:4 %0.45:1.24 %1:0.92 !0.776 g4+d5:2~ %0.45:1.2 %1:0.92 |
=46.6 !0.785 a4+c5:3 %0.45:1.22 %1:0.92 !0.815 bb4+c5:1~ !0.762 a4+c5:2 %0.45:1.2 %1:0.92 =47 !0.774 a4+c5:4 %0.45:1.23 %1:0.93 !0.79 g4+c5:2~ %0.45:1.2 %1:0.93 =45.9 !0.821 f4+d5:3 %0.45:1.22 %1:0.93 !0.988 f4+eb5:1~ !0.833 f4+d5:2 %0.45:1.2 %1:0.92 !0.834 f4+d5:4 %0.45:1.24 %1:0.92 !0.822 f4+c5:2~ %0.45:1.2 %1:0.92 |
=45.2 !0.839 g4+bb4:3 %0.45:1.22 %1:0.92 !0.878 a4+bb4:1~ !0.824 g4+bb4:2 %0.45:1.2 %1:0.93 =43.9 !0.846 g4+bb4:4 %0.45:1.24 %1:0.94 !0.889 f4+bb4:2~ %0.45:1.2 %1:0.94 =43.4 !0.945 eb4+c5:3 %0.45:1.22 %1:0.94 !1.169 eb4+d5:1~ !0.987 eb4+c5:2 %0.45:1.2 %1:0.93 =43.9 !1.012 eb4+c5:4 %0.45:1.24 %1:0.93 !1.011 eb4+bb4:2~ %0.45:1.2 %1:0.92 |
=44.3 !1.042 f#4+a4:3 %0.45:1.22 %1:0.92 !1.184 g4+a4:1~ !1.005 f#4+a4:2 %0.45:1.2 %1:0.92 !1.005 f#4+a4:4 %0.45:1.24 %1:0.92 !1.123 d4+c5:2~ %0.45:1.2 %1:0.92 =46 !1.029 g4+c5:2 %0.45:1.2 %1:0.92 !1.143 bb4:1~ !1.166 a4:1~ !0.95 g4:2~ %0.45:1.2 %1:0.91 =49.8 !0.924 g4:4 %0.45:1.23 %1:0.9 !0.906 c#4+bb4:2 %0.45:1.2 %1:0.9 |
=52 !1.023 d4+a4:2 !0.937 g4:1~ !0.872 f#4:1~ !0.967 eb4:1~ !0.84 d4:1~ =50.2 !0.77 d4:4 %0.45:1.23 %1:0.93 !1.051 c5:2~ =47.5 !0.858 bb4:4 %0.45:1.23 %1:0.92 !0.895 eb5:2~ %0.45:1.2 %1:0.91 !0.866 d5:4 %0.45:1.24 %1:0.88 !0.84 f#5:2~ %0.45:1.21 %1:0.89 |
=49.6 !0.79 g5:6 %0.22:1.21 %0.45:1.23 %0.72:1.07 %1:0.78 =50 !0.59 g5:6~ %0.22:1.22 %0.45:1.22 %0.72:1.07 %1:0.8 =45.7 !0.48 g5:6 %0.22:1.22 %0.45:1.24 %0.72:1.12 %1:0.86 =39.2 !0.432 g5:4~ %0.45:1.25 %1:0.91 !0.447 eb5:2~ %0.45:1.21 %1:0.92 |
=36.1 !0.422 d5:3 %0.45:1.23 %1:0.92 !0.481 c5:1~ !0.481 bb4:1~ !0.512 a4:0.5~ !0.471 g4:0.5~ =35.7 !0.494 a4:5{bb4} %0.22:1.15 %0.45:1.27 %0.72:1.27 %1:1.12 !0.649 g4:0.5~ !0.686 a4:0.5~ =35.4 !0.675 g4:2 %0.45:1.21 %1:0.98 !0.835 c#5+e5:4 %0.45:1.26 %1:0.93 =35.1 !0.731 c#5+e5:4 %0.45:1.26 %1:0.57 r:2 |
!0.689 d5:3 %0.45:1.25 %1:0.84 !0.703 c5:1~ !0.679 bb4:1~ !0.703 a4:0.5~ !0.635 g4:0.5~ !0.62 bb4:3 %0.45:1.23 %1:0.94 !0.792 c5:1~ !0.734 a4:2 %0.45:1.2 %1:0.99 =34.8 !0.824 g4:2 %0.45:1.21 %1:0.98 !1.026 c#5+e5:4 %0.45:1.26 %1:0.94 =32.1 !0.917 c#5+e5:4 %0.22:1.17 %0.45:1.27 %0.72:1.09 %1:0.58 r:2 |
=28.3 !0.86 d5:3 %0.45:1.26 %1:0.84 !0.842 c5:1~ !0.744 bb4:1~ !0.722 a4:0.5~ !0.625 g4:0.5~ =28.1 !0.516 bb4:3 %0.45:1.27 %1:0.8 !0.525 c5:1~ !0.404 a4:2{bb4} %0.45:1.23 %1:0.88 =35 !0.338 g3+g4:12 %0.22:1.15 %0.45:1.14 %0.72:0.96 %1:1.1 |
=42.2 !0.551 d4+b4:3 %0.45:1.21 %1:1.05 !0.617 c5:1 !0.654 b4:2 %0.45:1.2 %1:0.96 =43.2 !0.711 d4+f5:4 %0.45:1.23 %1:0.98 !0.798 b4:2~ %0.45:1.2 %1:0.94 =43.8 !0.788 eb4+c5:3 %0.45:1.22 %1:0.95 !0.88 b4:1~ !0.844 c5:2~ %0.45:1.2 %1:0.94 =45 !0.886 c5:6 %0.22:1.18 %0.45:1.27 %0.72:1.17 %1:0.9 |
=45.9 !0.958 e4+c#5:3 %0.45:1.22 %1:0.9 !0.883 d5:1 !0.822 c#5:2 %0.45:1.21 %1:0.88 =44.9 !0.703 e4+c#5:4 %0.45:1.25 %1:0.83 !0.643 g5:2~ %0.45:1.21 %1:0.88 =45.5 !0.516 d4+f#5:3 %0.45:1.23 %1:0.85 !0.551 e5:1 !0.503 d5:2 %0.45:1.2 %1:0.92 =46.8 !0.466 d5:6 %0.22:1.19 %0.45:1.27 %0.72:1.22 %1:1.01 |
=46.4 !0.551 bb4+d5:3 %0.45:1.21 %1:0.96 !0.598 c5+d5:1~ !0.566 bb4+d5:2 %0.45:1.2 %1:0.93 =45.7 !0.591 bb4+d5:4 %0.45:1.23 %1:0.94 !0.61 a4+d5:2~ %0.45:1.2 %1:0.93 =44.1 !0.631 g4+eb5:3 %0.45:1.22 %1:0.93 !0.77 g4+f5:1~ !0.649 g4+eb5:2 %0.45:1.2 %1:0.93 =44 !0.661 g4+eb5:4 %0.45:1.24 %1:0.92 !0.659 g4+d5:2~ %0.45:1.2 %1:0.92 |
=46.6 !0.667 a4+c5:3 %0.45:1.22 %1:0.92 !0.693 bb4+c5:1~ !0.647 a4+c5:2 %0.45:1.2 %1:0.92 =47 !0.658 a4+c5:4 %0.45:1.23 %1:0.93 !0.672 g4+c5:2~ %0.45:1.2 %1:0.93 =45.9 !0.698 f4+d5:3 %0.45:1.22 %1:0.93 !0.84 f4+eb5:1~ !0.708 f4+d5:2 %0.45:1.2 %1:0.92 !0.709 f4+d5:4 %0.45:1.24 %1:0.92 !0.699 f4+c5:2~ %0.45:1.2 %1:0.92 |
=45.2 !0.713 g4+bb4:3 %0.45:1.22 %1:0.92 !0.746 a4+bb4:1~ !0.701 g4+bb4:2 %0.45:1.2 %1:0.93 =43.9 !0.72 g4+bb4:4 %0.45:1.24 %1:0.94 !0.755 f4+bb4:2~ %0.45:1.2 %1:0.94 =43.4 !0.804 eb4+c5:3 %0.45:1.22 %1:0.94 !0.993 eb4+d5:1~ !0.839 eb4+c5:2 %0.45:1.2 %1:0.93 =43.9 !0.86 eb4+c5:4 %0.45:1.24 %1:0.93 !0.859 eb4+bb4:2~ %0.45:1.2 %1:0.92 |
=44.3 !0.886 f#4+a4:3 %0.45:1.22 %1:0.92 !1.006 g4+a4:1~ !0.854 f#4+a4:2 %0.45:1.2 %1:0.92 !0.854 f#4+a4:4 %0.45:1.24 %1:0.92 !0.955 d4+c5:2~ %0.45:1.2 %1:0.92 =46 !0.875 g4+c5:2 %0.45:1.2 %1:0.92 !0.971 bb4:1~ !0.991 a4:1~ !0.808 g4:2~ %0.45:1.2 %1:0.91 =49.8 !0.786 g4:4 %0.45:1.23 %1:0.9 !0.77 c#4+bb4:2 %0.45:1.2 %1:0.9 |
=52 !0.869 d4+a4:2 !0.797 g4:1~ !0.741 f#4:1~ !0.822 eb4:1~ !0.714 d4:1~ =50.2 !0.655 d4:4 %0.45:1.23 %1:0.93 !0.893 c5:2~ =47.5 !0.73 bb4:4 %0.45:1.23 %1:0.92 !0.76 eb5:2~ %0.45:1.2 %1:0.91 !0.736 d5:4 %0.45:1.24 %1:0.88 !0.714 f#5:2~ %0.45:1.21 %1:0.89 |
=49.6 !0.672 g5:6 %0.22:1.21 %0.45:1.23 %0.72:1.07 %1:0.78 =50 !0.502 g5:6~ %0.22:1.22 %0.45:1.22 %0.72:1.07 %1:0.8 =45.7 !0.408 g5:6 %0.22:1.22 %0.45:1.24 %0.72:1.12 %1:0.86 =39.2 !0.367 g5:4~ %0.45:1.25 %1:0.91 !0.38 eb5:2~ %0.45:1.21 %1:0.92 |
=36.1 !0.359 d5:3 %0.45:1.23 %1:0.92 !0.409 c5:1~ !0.409 bb4:1~ !0.435 a4:0.5~ !0.401 g4:0.5~ =35.7 !0.42 a4:5{bb4} %0.22:1.15 %0.45:1.27 %0.72:1.27 %1:1.12 !0.552 g4:0.5~ !0.583 a4:0.5~ =35.4 !0.573 g4:2 %0.45:1.21 %1:0.98 !0.71 c#5+e5:4 %0.45:1.26 %1:0.93 =35.1 !0.622 c#5+e5:4 %0.45:1.26 %1:0.57 r:2 |
!0.586 d5:3 %0.45:1.25 %1:0.84 !0.597 c5:1~ !0.577 bb4:1~ !0.597 a4:0.5~ !0.54 g4:0.5~ !0.527 bb4:3 %0.45:1.23 %1:0.94 !0.673 c5:1~ !0.624 a4:2 %0.45:1.2 %1:0.99 =34.8 !0.7 g4:2 %0.45:1.21 %1:0.98 !0.872 c#5+e5:4 %0.45:1.26 %1:0.94 =32.1 !0.78 c#5+e5:4 %0.22:1.17 %0.45:1.27 %0.72:1.09 %1:0.58 r:2 |
=28.3 !0.734 d5:3 %0.45:1.26 %1:0.84 !0.719 c5:1~ !0.636 bb4:1~ !0.618 a4:0.5~ !0.534 g4:0.5~ =28.1 !0.441 bb4:3 %0.45:1.27 %1:0.8 !0.449 c5:1~ !0.346 a4:2{bb4} %0.45:1.23 %1:0.88 =35 !0.249 g3+g4:12 %0.22:1.15 %0.45:1.14 %0.72:0.89 %1:0.48
`;

const SCORE_II: string = `
=59.3 !0.438 d5:2 |
=67.4 !0.535 g5:4 %0.45:1.19 %1:1.09 !0.636 d5:4 %0.45:1.21 %1:0.99 |
=85.9 !0.711 g4:6 %0.45:1.25 %1:1 !0.831 f4:1 !0.781 eb4:1 |
=98 !0.938 eb4:0.5 !0.786 d4:1.5~ !0.906 c4:1' !0.797 bb3:1' !0.851 d4:0.5 !0.873 c4:1.5~ !0.844 bb3:1 !0.802 a3:1 |
=101.5 !0.879 bb3:0.67 !0.875 a3:0.67~ !0.803 g3:0.66~ !0.691 g3:2 r:2 !0.992 f5:2 |
=104.7 !1.029 bb5:4 !0.984 f5:4 |
=105.7 !0.837 bb4:6 %0.45:1.21 %1:0.9 !0.871 a4:1 !0.802 g4:1 |
=103.1 !0.87 g4:0.5 !0.77 f4:1.5~ !0.85 eb4:1' !0.733 d4:1' !0.775 f4:0.5 !0.773 eb4:1.5~ !0.725 d4:1 !0.673 c4:1 |
=102.4 !0.722 d4:0.67 !0.707 c4:0.67~ !0.638 bb3:0.66~ !0.558 bb3:2 r:4 |
=109.5 !0.713 bb5:1{c6} !0.637 a5:1~ !0.661 bb5:1{c6} !0.613 a5:1 !0.644 bb5:1 !0.616 d6:1 !0.652 c6:1 !0.679 bb5:1 |
=115.7 !0.682 a5:1 !0.668 g5:1~ !0.637 f5:1 !0.657 e5:1~ !0.696 e5:0.5 !0.63 f5:3.5~ |
=114.4 !0.725 g5:1{a5} !0.663 f#5:1~ !0.715 g5:1{a5} !0.68 f#5:1 !0.73 g5:1 !0.716 bb5:1~ !0.753 a5:1 !0.77 g5:1 |
=110.4 !0.763 f5:1 !0.757 e5:1~ !0.722 d5:1 !0.742 c#5:1~ !0.784 c#5:0.5 !0.681 d5:3.5~ |
=108.4 !0.743 eb5:1{f5} !0.668 d5:1~ !0.707 eb5:1{f5} !0.661 d5:1 !0.699 eb5:1 !0.686 g5:1~ !0.705 f5:1 !0.712 eb5:1 |
=107.5 !0.704 d5:1{eb5} !0.684 c5:1~ !0.643 bb4:1{c5} !0.656 a4:1~ !0.638 bb4:1 !0.632 d5:1 !0.619 g4:1 !0.631 d5:1 |
=105.6 !0.683 e4:1 !0.631 d5:1 !0.606 f4:1 !0.631 d5:1 !0.656 e4:1 !0.634 d5:1 !0.656 c5:1{d5} !0.667 bb4:1 |
=104.1 !0.665 a4:1 !0.65 g4:1~ !0.616 f4:1{g4} !0.58 e4:1~ !0.62 f4:1 !0.714 eb5:1 !0.639 g4:1 !0.661 eb5:1 |
=105.7 !0.724 f#4:1 !0.668 eb5:1 !0.652 g4:1 !0.676 eb5:1 !0.714 f#4:1 !0.688 eb5:1 !0.725 d5:1{eb5} !0.745 c5:1 |
=110.9 !0.741 bb4:1 !0.738 a4:1~ !0.705 g4:1{a4} !0.67 f#4:1~ !0.721 g4:1 !0.783 g5:1 !0.767 bb4:1 !0.807 g5:1 |
=113.9 !0.886 a4:1 !0.831 g5:1 !0.814 bb4:1 !0.856 g5:1 !0.902 a4:1 !0.873 g5:1 !0.91 f5:1{g5} !0.932 eb5:1 |
!0.936 d5:1 !0.921 c5:1~ !0.878 bb4:1{c5} !0.831 a4:1~ !0.887 bb4:1 !1.008 ab5:1 !1.056 g5:1 !0.929 b4:1 |
=113.8 !0.944 c5:1{d5} !0.854 b4:1~ !0.909 c5:1{d5} !0.931 b4:1 !0.906 c5:1 !1 bb5:1 !1.046 a5:1 !0.933 c#5:1 |
=113.7 !0.942 d5:1{eb5} !0.848 c#5:1~ !0.896 d5:1{eb5} !0.912 c#5:1 !0.874 d5:2 !0.839 c5:1 !0.77 bb4:1 |
=112.9 !0.823 a4:1 !0.726 g4:1 !0.813 f#4:1 !0.705 g4:1 !0.791 g4:3{a4} !0.669 f#4:0.5~ !0.704 eb4:0.5~ |
=111.3 !0.701 d4:1 !0.653 f#4:1 !0.701 a4:1 !0.691 d5:1 !0.696 bb4:1~ !0.642 g4:0.4~ !0.717 a4:0.2~ !0.644 g4:0.2~ !0.625 e4:0.2~ !0.697 f#4:1~ !0.707 g4:1 |
=111 !0.686 d4:1 !0.644 f#4:1 !0.701 a4:1 !0.703 d5:1 !0.716 bb4:1~ !0.665 g4:0.4~ !0.743 a4:0.2~ !0.67 g4:0.2~ !0.65 e4:0.2~ !0.729 f#4:1~ !0.747 g4:1 |
=112.2 !0.733 d4:1 !0.694 f#4:1 !0.763 a4:1 !0.77 d5:1 !0.806 c5:1{d5} !0.772 b4:1~ !0.902 ab5:1 !0.925 f5:1 |
=112.8 !0.928 eb5:1{f5} !0.93 d5:1~ !0.894 c5:1 !0.888 eb5:1 !0.939 d5:1{eb5} !0.894 c#5:1~ !1.03 a5:1 !1.064 g5:1 |
=110.3 !1.063 f5:1{g5} !1.062 e5:1~ !1.018 d5:1 !1.057 c#5:1 !1.04 d5:1 !1.102 e5:1 !1.076 f5:1 !1.045 g5:1 |
=105.5 !1.174 a5:2 !1.213 g5:1 !1.042 f5:1 !1.079 e5:1 !0.983 d5:1~ !1.092 c#5:1 !0.939 d5:1 |
=103.2 !0.955 a4:1 !0.887 c#5:1 !0.939 e5:1 !0.912 a5:1 !0.889 f5:1{g5} !0.778 d5:1~ !0.767 c#5:1 !0.757 d5:1 |
=105 !0.679 a4:1 !0.606 c#5:1 !0.614 e5:1 !0.567 a5:1 !0.546 f5:1{g5} !0.491 d5:1~ !0.499 c#5:1 !0.509 d5:1 |
=108.7 !0.473 a4:1 !0.438 c#5:1 !0.461 e5:1 !0.445 a5:1> !0.504 g5:1{a5} !0.452 f#5:1~ !0.544 g5:1 !0.502 a5:1> |
=110.6 !0.568 c5:1{d5} !0.489 b4:1~ !0.538 c5:1 !0.528 c5:1> !0.531 eb4:1' !0.556 c5:1' !0.555 d4:1' !0.634 c5:1' |
!0.618 g4:1 !0.606 c5:1~ !0.638 bb4:1 !0.676 g5:1> !0.77 f5:1{g5} !0.666 e5:1~ !0.773 f5:1 !0.688 g5:1> |
!0.753 bb4:1{c5} !0.625 a4:1~ !0.666 bb4:1 !0.635 bb4:1> !0.627 d4:1' !0.635 bb4:1' !0.623 c4:1' !0.689 bb4:1' |
=111.6 !0.656 f4:1 !0.629 bb4:1~ !0.654 a4:1 !0.652 d5:1' !0.74 c#5:1 !0.652 d5:1~ !0.716 a5:1 !0.652 d5:1 |
=113.7 !0.794 e5:1{f5} !0.652 d5:1~ !0.686 d5:1 !0.621 a4:1 !0.648 g#4:1' !0.624 a4:1' !0.613 d4:1' !0.628 a4:1' |
=114.8 !0.656 e4:1 !0.633 a4:1~ !0.655 g4:1 !0.656 c5:1 !0.686 b4:1 !0.66 c5:1~ !0.733 g5:1 !0.665 c5:1 |
=115 !0.811 d5:1{e5} !0.669 c5:1~ !0.705 c5:1 !0.638 g4:1~ !0.666 f#4:1' !0.639 g4:1' !0.636 c4:1' !0.641 g4:1' |
=114.6 !0.668 d4:1 !0.644 g4:1~ !0.665 f4:1~ !0.665 bb4:1' !0.694 a4:1 !0.666 bb4:1~ !0.751 f5:1 !0.668 bb4:1~ |
=113 !0.76 d5:1{eb5} !0.669 bb4:1~ !0.705 bb4:1' !0.636 f4:1~ !0.72 e4:1' !0.634 f4:1' !0.647 bb3:1' !0.633 f4:1' |
=111.3 !0.673 c4:1 !0.631 f4:1~ !0.657 e4:1~ !0.676 c5:1' !0.767 b4:1> !0.673 c5:1~ !0.761 b4:1> !0.669 c5:1~ |
=109.8 !0.717 bb4:1{c5} !0.647 a4:1~ !0.686 bb4:1~ !0.709 g5:1' !0.719 e5:1' !0.648 c5:1' !0.717 bb4:1' !0.578 c4:1' |
=110.2 !0.631 f4:1 !0.598 bb4:1~ !0.614 a4:1~ !0.622 f5:1 !0.694 e5:1> !0.598 f5:1~ !0.663 e5:1> !0.571 f5:1~ |
=112.4 !0.6 eb5:1{f5} !0.53 d5:1~ !0.55 eb5:1~ !0.539 c6:1' !0.561 a5:1' !0.515 f5:1' !0.582 eb5:1' !0.46 f4:1' |
=113.5 !0.53 bb4:1 !0.511 eb5:1~ !0.534 d5:1 !0.534 g5:1~ !0.635 a5:1{bb5} !0.558 g5:1~ !0.675 c6:1 !0.59 g5:1~ |
=111 !0.6 a4:1 !0.58 c5:1~ !0.73 g5:1' !0.64 f5:1' !0.762 g5:1{a5} !0.658 f5:1~ !0.727 c6:1' !0.67 f5:1' |
=106.1 !0.667 g4:1 !0.634 bb4:1~ !0.787 f5:1' !0.678 eb5:1' !0.795 f5:1{g5} !0.676 eb5:1~ !0.755 bb5:1' !0.669 eb5:1' |
=103.7 !0.663 f4:1 !0.643 a4+c5:1~ !0.756 eb5:1~ !0.65 d5:1 !0.674 c5:1{d5} !0.693 bb4:1~ !0.646 e4:1' !0.71 bb4:1~ |
=105.1 !0.736 c5:1{d5} !0.666 bb4:1~ !0.676 f4:1' !0.681 bb4:1~ !0.748 c5:1{d5} !0.783 bb4:1~ !0.74 e4:1' !0.831 bb4:1~ |
=108.1 !0.878 c5:1{d5} !0.808 bb4:1~ !0.828 f4:1' !0.899 g4:1' !0.906 a4:1' !0.886 bb4:1' !0.968 c5:1' !0.955 d5:1' |
=109.7 !1.074 eb5:1' !1.043 b4:1~ !1.033 c5:1' !1.11 d5:1' !1.092 eb5:1' !1.062 f5:1' !1.144 g5:1' !1.099 a5:1' |
=108.4 !1.207 bb5:1 !1.189 f#5:1~ !1.163 g5:1 !1.058 d5:1~ !1.124 eb5:1 !1.025 b4:1~ !1.086 c5:1 !0.976 g4:1~ |
=101.3 !1.042 f4:1 !1.146 eb5:1~ !1.092 d5:1 !1.105 c5:1 !1.056 c5:3{d5} !0.972 bb4:1 |
=93.3 !0.992 bb3:1 !0.913 f4:1~ !1.007 bb4:1~ !1.056 c5:1' !1.035 d5:1' !0.942 bb4:1~ !1.038 eb5:1 !0.955 c5:1~ |
=89.5 !1.09 f5:1 !0.965 d5:1 !0.993 c5:1{d5} !0.921 bb4:1 !1.017 eb5:1 !0.938 c5:1 !0.968 bb4:1{c5} !0.911 a4:1 |
=84.1 !0.948 bb3:1 !0.879 f4:1~ !0.976 bb4:1~ !1.032 c5:1' !1.014 d5:1' !0.923 bb4:1~ !1.019 eb5:1 !0.938 c5:1~ |
=75 !1.073 f5:1 !0.95 d5:1 !0.98 c5:1{d5} !0.911 bb4:1 !1.003 eb5:1 !0.923 c5:1 !0.949 bb4:1{c5} !0.889 a4:1 |
=67.8 !0.853 bb3+bb4:6 %0.45:1.23 %1:0.82 !0.816 d5:2 |
=67.4 !0.629 g5:4 %0.45:1.23 %1:0.79 !0.538 d5:4 %0.45:1.21 %1:0.99 |
=85.9 !0.602 g4:6 %0.45:1.25 %1:1 !0.703 f4:1 !0.661 eb4:1 |
=98 !0.794 eb4:0.5 !0.666 d4:1.5~ !0.77 c4:1' !0.677 bb3:1' !0.722 d4:0.5 !0.742 c4:1.5~ !0.717 bb3:1 !0.682 a3:1 |
=101.5 !0.747 bb3:0.67 !0.744 a3:0.67~ !0.683 g3:0.66~ !0.587 g3:2 r:2 !0.801 f5:2 |
=104.7 !0.875 bb5:4 !0.837 f5:4 |
=105.7 !0.711 bb4:6 %0.45:1.21 %1:0.9 !0.74 a4:1 !0.682 g4:1 |
=103.1 !0.739 g4:0.5 !0.655 f4:1.5~ !0.723 eb4:1' !0.623 d4:1' !0.659 f4:0.5 !0.657 eb4:1.5~ !0.616 d4:1 !0.572 c4:1 |
=102.4 !0.613 d4:0.67 !0.601 c4:0.67~ !0.542 bb3:0.66~ !0.451 bb3:2 r:4 |
=109.5 !0.606 bb5:1{c6} !0.541 a5:1~ !0.562 bb5:1{c6} !0.521 a5:1 !0.548 bb5:1 !0.523 d6:1 !0.554 c6:1 !0.577 bb5:1 |
=115.7 !0.58 a5:1 !0.568 g5:1~ !0.541 f5:1 !0.558 e5:1~ !0.592 e5:0.5 !0.535 f5:3.5~ |
=114.4 !0.616 g5:1{a5} !0.563 f#5:1~ !0.607 g5:1{a5} !0.578 f#5:1 !0.62 g5:1 !0.609 bb5:1~ !0.64 a5:1 !0.654 g5:1 |
=110.4 !0.649 f5:1 !0.643 e5:1~ !0.61 d5:1 !0.631 c#5:1~ !0.667 c#5:0.5 !0.579 d5:3.5~ |
=108.4 !0.632 eb5:1{f5} !0.568 d5:1~ !0.601 eb5:1{f5} !0.562 d5:1 !0.594 eb5:1 !0.584 g5:1~ !0.599 f5:1 !0.605 eb5:1 |
=107.5 !0.599 d5:1{eb5} !0.581 c5:1~ !0.547 bb4:1{c5} !0.557 a4:1~ !0.542 bb4:1 !0.537 d5:1 !0.527 g4:1 !0.536 d5:1 |
=105.6 !0.581 e4:1 !0.536 d5:1 !0.515 f4:1 !0.537 d5:1 !0.558 e4:1 !0.539 d5:1 !0.557 c5:1{d5} !0.567 bb4:1 |
=104.1 !0.565 a4:1 !0.552 g4:1~ !0.524 f4:1{g4} !0.493 e4:1~ !0.527 f4:1 !0.607 eb5:1 !0.543 g4:1 !0.562 eb5:1 |
=105.7 !0.615 f#4:1 !0.568 eb5:1 !0.555 g4:1 !0.574 eb5:1 !0.607 f#4:1 !0.585 eb5:1 !0.616 d5:1{eb5} !0.633 c5:1 |
=110.9 !0.63 bb4:1 !0.627 a4:1~ !0.6 g4:1{a4} !0.569 f#4:1~ !0.613 g4:1 !0.666 g5:1 !0.652 bb4:1 !0.686 g5:1 |
=113.9 !0.753 a4:1 !0.706 g5:1 !0.692 bb4:1 !0.727 g5:1 !0.767 a4:1 !0.742 g5:1 !0.773 f5:1{g5} !0.792 eb5:1 |
!0.795 d5:1 !0.783 c5:1~ !0.747 bb4:1{c5} !0.707 a4:1~ !0.754 bb4:1 !0.857 ab5:1 !0.897 g5:1 !0.789 b4:1 |
=113.8 !0.803 c5:1{d5} !0.726 b4:1~ !0.773 c5:1{d5} !0.791 b4:1 !0.77 c5:1 !0.85 bb5:1 !0.889 a5:1 !0.793 c#5:1 |
=113.7 !0.801 d5:1{eb5} !0.721 c#5:1~ !0.761 d5:1{eb5} !0.775 c#5:1 !0.743 d5:2 !0.713 c5:1 !0.655 bb4:1 |
=112.9 !0.7 a4:1 !0.617 g4:1 !0.691 f#4:1 !0.6 g4:1 !0.673 g4:3{a4} !0.569 f#4:0.5~ !0.598 eb4:0.5~ |
=111.3 !0.596 d4:1 !0.555 f#4:1 !0.595 a4:1 !0.588 d5:1 !0.592 bb4:1~ !0.546 g4:0.4~ !0.609 a4:0.2~ !0.548 g4:0.2~ !0.531 e4:0.2~ !0.544 f#4:1~ !0.601 g4:1 |
=111 !0.583 d4:1 !0.548 f#4:1 !0.596 a4:1 !0.597 d5:1 !0.608 bb4:1~ !0.565 g4:0.4~ !0.632 a4:0.2~ !0.569 g4:0.2~ !0.553 e4:0.2~ !0.569 f#4:1~ !0.635 g4:1 |
=112.2 !0.623 d4:1 !0.59 f#4:1 !0.648 a4:1 !0.654 d5:1 !0.685 c5:1{d5} !0.656 b4:1~ !0.767 ab5:1 !0.786 f5:1 |
=112.8 !0.788 eb5:1{f5} !0.79 d5:1~ !0.76 c5:1 !0.754 eb5:1 !0.798 d5:1{eb5} !0.76 c#5:1~ !0.875 a5:1 !0.904 g5:1 |
=110.3 !0.904 f5:1{g5} !0.903 e5:1~ !0.866 d5:1 !0.898 c#5:1 !0.884 d5:1 !0.937 e5:1 !0.916 f5:1 !0.889 g5:1 |
=105.5 !0.998 a5:2 !1.031 g5:1 !0.885 f5:1 !0.917 e5:1 !0.835 d5:1~ !0.929 c#5:1 !0.799 d5:1 |
=103.2 !0.812 a4:1 !0.754 c#5:1 !0.798 e5:1 !0.775 a5:1 !0.756 f5:1{g5} !0.661 d5:1~ !0.652 c#5:1 !0.643 d5:1 |
=105 !0.578 a4:1 !0.516 c#5:1 !0.522 e5:1 !0.482 a5:1 !0.464 f5:1{g5} !0.417 d5:1~ !0.424 c#5:1 !0.432 d5:1 |
=108.7 !0.402 a4:1 !0.372 c#5:1 !0.392 e5:1 !0.378 a5:1> !0.428 g5:1{a5} !0.385 f#5:1~ !0.462 g5:1 !0.426 a5:1> |
=110.6 !0.483 c5:1{d5} !0.416 b4:1~ !0.457 c5:1 !0.449 c5:1> !0.452 eb4:1' !0.472 c5:1' !0.471 d4:1' !0.539 c5:1' |
!0.525 g4:1 !0.515 c5:1~ !0.543 bb4:1 !0.574 g5:1> !0.654 f5:1{g5} !0.566 e5:1~ !0.657 f5:1 !0.585 g5:1> |
!0.64 bb4:1{c5} !0.532 a4:1~ !0.566 bb4:1 !0.54 bb4:1> !0.533 d4:1' !0.54 bb4:1' !0.529 c4:1' !0.586 bb4:1' |
=111.6 !0.558 f4:1 !0.535 bb4:1~ !0.556 a4:1 !0.554 d5:1' !0.629 c#5:1 !0.554 d5:1~ !0.609 a5:1 !0.554 d5:1 |
=113.7 !0.675 e5:1{f5} !0.554 d5:1~ !0.583 d5:1 !0.528 a4:1 !0.551 g#4:1' !0.53 a4:1' !0.521 d4:1' !0.534 a4:1' |
=114.8 !0.558 e4:1 !0.538 a4:1~ !0.557 g4:1 !0.558 c5:1 !0.583 b4:1 !0.561 c5:1~ !0.623 g5:1 !0.565 c5:1 |
=115 !0.69 d5:1{e5} !0.568 c5:1~ !0.6 c5:1 !0.543 g4:1~ !0.566 f#4:1' !0.543 g4:1' !0.54 c4:1' !0.545 g4:1' |
=114.6 !0.568 d4:1 !0.547 g4:1~ !0.565 f4:1~ !0.565 bb4:1' !0.59 a4:1 !0.566 bb4:1~ !0.638 f5:1 !0.567 bb4:1~ |
=113 !0.646 d5:1{eb5} !0.569 bb4:1~ !0.599 bb4:1' !0.54 f4:1~ !0.612 e4:1' !0.539 f4:1' !0.55 bb3:1' !0.538 f4:1' |
=111.3 !0.572 c4:1 !0.537 f4:1~ !0.559 e4:1~ !0.575 c5:1' !0.652 b4:1> !0.572 c5:1~ !0.647 b4:1> !0.569 c5:1~ |
=109.8 !0.609 bb4:1{c5} !0.55 a4:1~ !0.583 bb4:1~ !0.603 g5:1' !0.611 e5:1' !0.55 c5:1' !0.61 bb4:1' !0.492 c4:1' |
=110.2 !0.536 f4:1 !0.509 bb4:1~ !0.522 a4:1~ !0.529 f5:1 !0.59 e5:1> !0.508 f5:1~ !0.564 e5:1> !0.485 f5:1~ |
=112.4 !0.51 eb5:1{f5} !0.451 d5:1~ !0.467 eb5:1~ !0.458 c6:1' !0.477 a5:1' !0.438 f5:1' !0.495 eb5:1' !0.391 f4:1' |
=113.5 !0.451 bb4:1 !0.434 eb5:1~ !0.454 d5:1 !0.454 g5:1~ !0.54 a5:1{bb5} !0.475 g5:1~ !0.574 c6:1 !0.502 g5:1~ |
=111 !0.51 a4:1 !0.493 c5:1~ !0.621 g5:1' !0.544 f5:1' !0.648 g5:1{a5} !0.559 f5:1~ !0.618 c6:1' !0.569 f5:1' |
=106.1 !0.567 g4:1 !0.539 bb4:1~ !0.669 f5:1' !0.576 eb5:1' !0.676 f5:1{g5} !0.575 eb5:1~ !0.642 bb5:1' !0.569 eb5:1' |
=103.7 !0.564 f4:1 !0.547 a4+c5:1~ !0.643 eb5:1~ !0.552 d5:1 !0.573 c5:1{d5} !0.589 bb4:1~ !0.549 e4:1' !0.604 bb4:1~ |
=105.1 !0.626 c5:1{d5} !0.566 bb4:1~ !0.575 f4:1' !0.579 bb4:1~ !0.636 c5:1{d5} !0.665 bb4:1~ !0.629 e4:1' !0.706 bb4:1~ |
=108.1 !0.746 c5:1{d5} !0.686 bb4:1~ !0.704 f4:1' !0.764 g4:1' !0.77 a4:1' !0.753 bb4:1' !0.823 c5:1' !0.812 d5:1' |
=109.7 !0.913 eb5:1' !0.887 b4:1~ !0.878 c5:1' !0.943 d5:1' !0.928 eb5:1' !0.903 f5:1' !0.972 g5:1' !0.934 a5:1' |
=108.4 !1.026 bb5:1 !1.011 f#5:1~ !0.989 g5:1 !0.899 d5:1~ !0.956 eb5:1 !0.871 b4:1~ !0.923 c5:1 !0.83 g4:1~ |
=101.3 !0.886 f4:1 !0.974 eb5:1~ !0.928 d5:1 !0.939 c5:1 !0.898 c5:3{d5} !0.826 bb4:1 |
=93.3 !0.843 bb3:1 !0.776 f4:1~ !0.856 bb4:1~ !0.898 c5:1' !0.88 d5:1' !0.801 bb4:1~ !0.882 eb5:1 !0.811 c5:1~ |
=89.5 !0.925 f5:1 !0.818 d5:1 !0.842 c5:1{d5} !0.781 bb4:1 !0.861 eb5:1 !0.794 c5:1 !0.819 bb4:1{c5} !0.77 a4:1 |
=84.1 !0.806 bb3:1 !0.742 f4:1~ !0.823 bb4:1~ !0.871 c5:1' !0.856 d5:1' !0.779 bb4:1~ !0.859 eb5:1 !0.79 c5:1~ |
=75 !0.905 f5:1 !0.8 d5:1 !0.824 c5:1{d5} !0.766 bb4:1 !0.844 eb5:1 !0.776 c5:1 !0.797 bb4:1{c5} !0.746 a4:1 |
=67.8 !0.715 bb3+bb4:6 %0.45:1.23 %1:0.96 !0.898 f5:2 |
!0.897 bb5:4 %0.45:1.21 %1:0.96 !0.913 f5:4 %0.45:1.21 %1:0.95 |
=70.5 !0.942 bb4:6 %0.45:1.25 %1:0.96 !1.158 a4:1 !0.997 g4:1 |
=79 !1.098 g4:0.5 !0.992 f4:1.5~ !1.126 eb4:1 !0.979 d4:1 !1.068 f4:0.5 !1.085 eb4:1.5~ !1.038 d4:1 !0.976 c4:1 |
=96.6 !1.081 d4:0.67 !1.063 c4:0.67~ !0.974 bb3:0.66~ !0.837 bb3:2 r:2 !1.113 d5:2 |
=105.9 !1.233 g5:4 !1.158 d5:4 |
=105.1 !0.98 g4:6 %0.45:1.21 %1:0.91 !1.028 f4:1 !0.952 eb4:1 |
!1.13 eb4:0.5 !0.933 d4:1.5~ !1.047 c4:1 !0.908 bb3:1 !0.959 d4:0.5 !0.975 c4:1.5~ !0.93 bb3:1 !0.874 a3:1 |
=105.8 !0.949 bb3:0.67 !0.938 a3:0.67~ !0.854 g3:0.66~ !0.724 g3:2 r:4 |
=106.2 !1.126 g5:1{a5} !0.933 f#5:1~ !1.07 g5:1{a5} !0.918 f#5:1 !1.058 g5:1 !0.923 bb5:1~ !0.972 a5:1 !1.005 g5:1 |
=106.9 !0.991 f5:1 !0.973 e5:1~ !0.923 d5:1 !0.869 c#5:1~ !0.997 c#5:0.5 !0.873 d5:3.5 |
=108.4 !1.063 f5:1{g5} !0.876 e5:1~ !1.013 f5:1{g5} !0.869 e5:1 !1.001 f5:1 !0.892 ab5:1~ !0.927 g5:1 !0.937 f5:1 |
=109.1 !0.928 e5:1 !0.9 d5:1~ !0.842 c5:1 !0.79 b4:1~ !0.904 b4:0.5 !0.79 c5:3.5 |
=107.6 !0.892 e5:1{f5} !0.796 d5:1~ !0.851 e5:1{f5} !0.789 d5:1 !0.843 e5:1 !0.893 g5:1~ !0.841 f5:1 !0.787 e5:1 |
=104.7 !0.84 d5:1{eb5} !0.814 c5:1~ !0.765 bb4:1{c5} !0.714 a4:1~ !0.76 bb4:1 !0.756 d5:1 !0.785 c5:1 !0.843 eb5:1 |
=103.2 !0.843 d5:1 !0.798 f5:1 !0.828 eb5:1 !0.823 g5:1 !0.859 f5:1 !0.806 d5:1 !0.847 c5:1{d5} !0.874 bb4:1 |
=103.1 !0.884 a4:1 !0.847 c5:1 !0.887 bb4:1 !0.892 d5:1 !0.93 c5:1 !0.999 eb5:1 !0.963 d5:1 !1.035 f5:1 |
=103.9 !1.027 eb5:1 !0.984 g5:1 !1.025 f5:1 !1.102 ab5:1 !1.058 g5:1 !1.054 eb5:1 !1.009 d5:1{eb5} !1.025 c5:1 |
=105.8 !1.009 bb4:1 !0.963 d5:1 !0.995 c5:1 !1.063 eb5:1 !1.012 d5:1 !0.982 f5:1 !1.015 e5:1 !1.074 g5:1 |
=107.4 !1.05 f5:1 !0.989 a5:1 !1.015 g5:1 !1.074 bb5:1 !1.014 a5:1 !0.908 f5:1 !0.927 e5:1{f5} !0.844 d5:1 |
=108.5 !0.895 c#5:1 !0.825 e5:1 !0.833 d5:1 !0.87 f5:1 !0.815 e5:1 !0.855 g5:1 !0.796 f5:1 !0.773 a5:1 |
=108 !0.89 g5:1 !0.712 e5:1 !0.684 a4:1 !0.686 e5:1 !0.803 g5:1 !0.781 bb5:1~ !0.743 a5:1>{bb5} !0.75 g5:1 |
=105.8 !0.736 f5:1 !0.648 d5:1 !0.644 a4:1 !0.641 d5:1 !0.695 f5:1 !0.689 a5:1~ !0.777 g5:1>{a5} !0.666 f5:1 |
=104.5 !0.726 e5:1 !0.646 c#5:1 !0.655 a4:1 !0.65 c#5:1 !0.711 e5:1 !0.768 g5:1~ !0.737 f5:1>{g5} !0.701 e5:1 |
=105.2 !0.764 d5:1 !0.671 a4:1 !0.694 f4:1 !0.686 a4:1 !0.771 d5:1 !0.767 f5:1~ !0.886 e5:1>{f5} !0.77 d5:1 |
=106.1 !0.799 g4:1 !0.896 f5:1~ !0.918 bb5:1 !0.864 g5:1~ !0.805 f4:1 !0.872 f5:1~ !0.968 a5:1 !0.898 f5:1~ |
=105.1 !0.882 e4:1 !0.916 e5:1~ !1.005 g5:1 !0.94 e5:1~ !0.886 d4:1 !0.93 d5:1~ !1.01 f5:1 !0.933 d5:1~ |
=104.2 !0.921 a3:1/0 !0.89 a4:1~/1 !0.938 a4:1~/2 !0.987 a5:1'/3 !1.009 f5:1 !0.925 d5:0.4~ !0.996 c#5:0.2~ !0.921 d5:0.2~ !0.892 b4:0.2~ !0.905 c#5:1~ !0.987 d5:1 |
=105.1 !0.877 a3:1/0 !0.845 a4:1~/1 !0.88 a4:1~/2 !0.909 a5:1'/3 !0.933 f5:1 !0.859 d5:0.4~ !0.926 c#5:0.2~ !0.857 d5:0.2~ !0.831 b4:0.2~ !0.846 c#5:1~ !0.926 d5:1 |
=108.7 !0.82 a3:1/0 !0.8 a4:1~/1 !0.838 a4:1~/2 !0.916 eb5:1'/2 !0.877 d5:1~ !0.895 c5:1~ !0.853 bb4:1~ !0.808 a4:1 |
=111.5 !0.873 g4:1{a4} !0.865 f#4:1~ !0.85 g4:1~ !0.838 bb4:1' !0.82 d4:1 !0.851 bb4:1~ !0.898 c#4:1 !0.866 bb4:1~ |
!0.882 d4:1 !0.879 bb4:1~ !0.923 a4:1~ !0.926 d5:1' !0.961 c5:1' !0.896 bb4:1' !0.935 a4:1' !0.95 g4:1' |
=110.1 !0.936 f4:1{g4} !0.921 e4:1~ !0.899 f4:1~ !0.889 a4:1' !0.856 c4:1 !0.892 a4:1~ !0.924 b3:1 !0.891 a4:1~ |
=108 !0.891 c4:1 !0.969 a4:1~ !0.917 g4:1~ !0.912 c5:1' !0.941 bb4:1' !0.966 a4:1' !0.914 g4:1' !0.928 f4:1' |
=109.4 !0.915 eb4:1{f4} !0.903 d4:1~ !0.881 eb4:1~ !0.871 g4:1' !0.837 bb3:1 !0.876 g4:1~ !0.918 a3:1 !0.884 g4:1~ |
=110.9 !0.888 bb3:1 !0.895 g4:1~ !0.929 f4:1~ !0.931 bb4:1' !0.978 a4:1' !0.92 g4:1' !0.958 f4:1' !0.992 e4:1' |
=110 !0.987 d4:1 !0.982 c#4:1~ !0.967 d4:1~ !0.955 f4:1' !0.937 a3:1 !0.967 f4:1~ !1.035 g#3:1 !0.978 f4:1~ |
=109.4 !1 a3:1 !0.992 f4:1~ !1.042 e4:1~ !1.046 a4:1' !1.148 e5:1> !1.034 a4:1~ !1.124 e5:1> !1.081 g4:1~ |
=109.1 !0.974 a3:1 !0.92 d4:1~ !0.986 f4:1~ !0.963 a4:1' !1.042 d5:1> !0.917 a4:1~ !0.983 d5:1> !0.829 f4:1~ |
!0.822 a3:1 !0.745 c#4:1~ !0.783 e4:1~ !0.756 a4:1' !0.828 e5:1> !0.746 a4:1~ !0.833 e5:1> !0.802 g4:1~ |
!0.743 a3:1 !0.701 d4:1~ !0.762 f4:1~ !0.754 a4:1' !0.847 d5:1> !0.797 a4:1~ !0.915 d5:1> !0.824 f4:1~ |
!0.893 a3:1 !0.845 c#4:1~ !0.947 e4:1~ !0.975 a4:1' !1.133 g#4:1 !1.014 a4:1~ !1.169 g#4:1 !1.048 a4:1~ |
=107 !1.223 d5:1 !1.088 bb4:1~ !1.149 a4:1~ !1.094 g#4:1' !1.261 g#4:1 !1.107 a4:1~ !1.253 g#4:1 !1.103 a4:1~ |
=103 !1.29 e5:1 !1.106 bb4:1~ !1.147 a4:1~ !1.073 g#4:1' !1.224 g#4:1 !1.07 a4:1~ !1.206 g#4:1 !1.056 a4:1~ |
=101.8 !1.242 f5:1 !1.091 d5:1~ !1.194 g5:1 !1.19 e5:1~ !1.119 e5:4{f5} |
=104.9 !1.101 d5:3 !1.044 d6:1' !1.086 b5:1~ !1.005 g5:1~ !1.117 f5:1~ !0.869 g4:1 |
=108.7 !0.99 c5:1 !0.938 f5:1~ !0.965 e5:1 !0.942 c6:1' !0.985 a5:1~ !0.907 f5:1~ !1.02 eb5:1~ !0.802 f4:1 |
=109.7 !0.927 bb4:1 !0.891 eb5:1~ !0.928 d5:1 !0.939 bb5:1' !0.978 g5:1~ !0.914 e5:1~ !0.956 d5:1~ !0.838 e4:1 |
=107.6 !0.971 a4:1 !0.947 d5:1~ !1 c#5:1 !1.035 a5:1' !1.076 f#5:1~ !0.999 d5:1~ !1.139 c5:1~ !0.931 d4:1 |
=106.1 !1.033 g3:1 !0.986 g4:1~ !1.085 bb4:1 !1.011 g4:1~ !1.045 a3:1 !1.061 a4:1~ !1.167 c5:1 !1.09 a4:1~ |
=107.3 !1.142 bb3:1 !1.13 bb4:1~ !1.254 d5:1 !1.157 bb4:1~ !1.145 c#4:1 !1.207 c#5:1~ !1.313 e5:1 !1.217 c#5:1~ |
=108.8 !1.207 d4:1 !1.238 d5:1~ !1.359 f#5:1~ !1.306 a5:1' !1.365 g5:1 !1.219 d5:1 !1.213 bb4:1 !1.098 g4:1 |
=109.1 !1.123 c#4:1 !1.057 g4:1~ !1.124 bb4:1~ !1.135 bb5:1' !1.267 g5:1 !1.041 e5:1 !0.997 bb4:1 !0.963 g4:1 |
!0.889 d4:1 !0.802 f#4:1~ !0.833 a4:1~ !0.841 a5:1' !0.854 g5:1 !0.764 d5:1 !0.765 bb4:1 !0.697 g4:1 |
!0.73 c#4:1 !0.682 g4:1~ !0.732 bb4:1~ !0.757 bb5:1' !0.864 g5:1 !0.746 e5:1 !0.757 bb4:1 !0.775 g4:1 |
=110.6 !0.775 d4:1 !0.731 f#4:1~ !0.81 a4:1~ !0.826 d5:1 !0.948 c5:1 !0.832 b4:1~ !0.873 a4:1{b4} !0.825 g4:1 |
=113.5 !0.917 g4:1/0 !0.85 g4:1~/1 !0.975 d5:1~ !0.998 d6:1' !1.119 f5:1 !1.013 d6:1' !1.056 bb4:1 !1.024 d6:1' |
!1.067 eb5:1 !1.127 d6:1~ !1.094 c6:1 !0.956 c5:1' !1.081 bb4:1 !0.938 a4:1~ !0.973 g4:1{a4} !1.002 f#4:1 |
=109.4 !1 f4:1/0 !0.917 f4:1~/1 !1.042 c5:1~ !1.078 c6:1' !1.18 eb5:1 !1.089 c6:1' !1.063 c5:1 !1.101 c6:1' |
=106.9 !1.137 d5:1 !1.213 c6:1~ !1.178 bb5:1 !1.008 bb4:1 !1.146 a4:1~ !0.974 g4:1~ !1.002 f4:1{g4} !0.948 eb4:1 |
=108 !1.034 eb4:1/0 !0.941 eb4:1~/1 !1.032 bb4:1~ !1.096 bb5:1' !1.068 d5:1 !1.087 bb5:1' !1.019 bb4:1 !1.078 bb5:1' |
=109.1 !1.075 c5:1 !1.166 bb5:1~ !1.12 a5:1 !0.942 a4:1' !1.055 g4:1 !0.909 f#4:1~ !1.039 eb4:1{f4} !0.907 d4:1 |
!0.995 d4:1/0 !0.91 d4:1~/1 !0.989 a4:1~ !1.058 a5:1' !1.117 c5:1 !1.07 a5:1' !1.007 a4:1 !1.085 a5:1' |
!1.076 bb4:1 !1.203 a5:1~ !1.149 g5:1 !1.046 d5:1' !1.087 c5:1{d5} !1.034 b4:1~ !1.193 g5:1' !1.101 eb5:1' |
!1.313 d5:1{eb5} !1.09 c5:1~ !1.244 g5:1' !1.16 e5:1' !1.208 d5:1{eb5} !1.246 c#5:1~ !1.324 bb5:1' !1.229 g5:1' |
!1.205 d4:1 !1.186 d5:1~ !1.309 f#5:1~ !1.315 d6:1' !1.45 c6:1 !1.292 a5:1 !1.371 bb5:1 !1.264 g5:1 |
=111.5 !1.229 d4:1 !1.199 d5:1~ !1.349 a5:1~ !1.317 d6:1' !1.45 c6:1 !1.281 a5:1 !1.362 bb5:1 !1.256 g5:1 |
=112.9 !1.229 d4:1 !1.194 d5:1~ !1.347 a5:1~ !1.436 eb6:1> !1.387 d6:1 !1.357 f#5:1~ !1.323 g5:1> !1.297 bb5:1 |
=109.3 !1.409 a5:1 !1.19 c#5:1~ !1.267 d5:1 !1.291 a5:1> !1.336 g5:1 !1.167 b4:1~ !1.237 c5:1 !1.198 d5:1 |
=106.9 !1.325 eb5:1 !1.205 f#4:1~ !1.167 g4:1~ !1.13 a4:1~ !1.198 bb4:1 !1.245 b4:1~ !1.206 c5:1~ !1.252 c#5:1 |
=105.8 !1.26 d5:1 !1.128 c#5:1~ !1.189 d5:1 !1.121 d5:1 !1.185 eb5:1 !1.132 e5:1~ !1.198 f5:1 !1.247 f#5:1 |
=104.7 !1.26 g5:1>{a5} !1.132 f#5:1~ !1.196 g5:1 !1.163 c#5:1 !1.132 d5:1>{eb5} !1.15 c5:1~ !1.233 d5:1 !0.969 e4:1 |
=100.2 !1.047 d4:1 !1.145 c5:1~ !1.082 bb4:1 !1.108 a4:1 !1.069 a4:3{bb4} !0.996 g4:0.5~ !1.017 a4:0.5~ |
=92.7 !1.035 g3:1 !0.947 d4:1~ !1.049 g4:1~ !1.016 a4:1~ !1.082 bb4:1{c5} !1.112 a4:0.5~ !1.032 bb4:0.5~ !1.109 c5:1{d5} !1.129 bb4:0.5~ !1.059 c5:0.5~ |
=89.6 !1.177 d5:1 !1.037 bb4:1~ !1.183 a4:1{bb4} !1.014 g4:1~ !1.123 c5:1 !1.041 a4:1~ !1.079 g4:1{a4} !1.02 f#4:1~ |
=80.4 !1.082 g3:1 !0.993 d4:1~ !1.105 g4:1~ !1.077 a4:1~ !1.139 bb4:1{c5} !1.154 a4:0.5~ !1.061 bb4:0.5~ !1.125 c5:1{d5} !1.129 bb4:0.5~ !1.047 c5:0.5~ |
=65.3 !1.154 d5:1 !0.996 bb4:1~ !1.113 a4:1{bb4} !0.934 g4:1~ !1.004 c5:1 !0.889 a4:1~ !0.879 g4:1{a4} !0.791 f#4:1~ |
=59.1 !0.681 g3+g4:6 %0.45:1.2 %1:0.86 !0.857 f5:2 |
=67.8 !0.767 bb5:4 %0.45:1.21 %1:0.96 !0.785 f5:4 %0.45:1.21 %1:0.95 |
=70.5 !0.808 bb4:6 %0.45:1.25 %1:0.96 !0.992 a4:1 !0.854 g4:1 |
=79 !0.94 g4:0.5 !0.849 f4:1.5~ !0.963 eb4:1 !0.837 d4:1 !0.912 f4:0.5 !0.927 eb4:1.5~ !0.886 d4:1 !0.83 c4:1 |
=96.6 !0.922 d4:0.67 !0.903 c4:0.67~ !0.828 bb3:0.66~ !0.711 bb3:2 r:2 !0.949 d5:2 |
=105.9 !1.048 g5:4 !0.984 d5:4 |
=105.1 !0.833 g4:6 %0.45:1.21 %1:0.91 !0.874 f4:1 !0.809 eb4:1 |
!0.961 eb4:0.5 !0.793 d4:1.5~ !0.89 c4:1 !0.772 bb3:1 !0.815 d4:0.5 !0.829 c4:1.5~ !0.79 bb3:1 !0.743 a3:1 |
=105.8 !0.806 bb3:0.67 !0.797 a3:0.67~ !0.726 g3:0.66~ !0.616 g3:2 r:4 |
=106.2 !0.957 g5:1{a5} !0.793 f#5:1~ !0.91 g5:1{a5} !0.78 f#5:1 !0.899 g5:1 !0.785 bb5:1~ !0.826 a5:1 !0.855 g5:1 |
=106.9 !0.842 f5:1 !0.827 e5:1~ !0.784 d5:1 !0.738 c#5:1~ !0.847 c#5:0.5 !0.742 d5:3.5 |
=108.4 !0.903 f5:1{g5} !0.745 e5:1~ !0.861 f5:1{g5} !0.739 e5:1 !0.851 f5:1 !0.758 ab5:1~ !0.788 g5:1 !0.797 f5:1 |
=109.1 !0.789 e5:1 !0.765 d5:1~ !0.721 c5:1 !0.671 b4:1~ !0.769 b4:0.5 !0.671 c5:3.5 |
=107.6 !0.758 e5:1{f5} !0.676 d5:1~ !0.724 e5:1{f5} !0.671 d5:1 !0.717 e5:1 !0.759 g5:1~ !0.715 f5:1 !0.669 e5:1 |
=104.7 !0.714 d5:1{eb5} !0.692 c5:1~ !0.651 bb4:1{c5} !0.607 a4:1~ !0.646 bb4:1 !0.643 d5:1 !0.667 c5:1 !0.716 eb5:1 |
=103.2 !0.717 d5:1 !0.678 f5:1 !0.704 eb5:1 !0.7 g5:1 !0.73 f5:1 !0.685 d5:1 !0.72 c5:1{d5} !0.743 bb4:1 |
=103.1 !0.751 a4:1 !0.72 c5:1 !0.754 bb4:1 !0.758 d5:1 !0.791 c5:1 !0.849 eb5:1 !0.818 d5:1 !0.88 f5:1 |
=103.9 !0.873 eb5:1 !0.836 g5:1 !0.871 f5:1 !0.936 ab5:1 !0.899 g5:1 !0.896 eb5:1 !0.858 d5:1{eb5} !0.871 c5:1 |
=105.8 !0.858 bb4:1 !0.818 d5:1 !0.846 c5:1 !0.904 eb5:1 !0.86 d5:1 !0.835 f5:1 !0.863 e5:1 !0.913 g5:1 |
=107.4 !0.892 f5:1 !0.841 a5:1 !0.863 g5:1 !0.913 bb5:1 !0.862 a5:1 !0.772 f5:1 !0.788 e5:1{f5} !0.718 d5:1 |
=108.5 !0.761 c#5:1 !0.701 e5:1 !0.708 d5:1 !0.739 f5:1 !0.693 e5:1 !0.726 g5:1 !0.676 f5:1 !0.657 a5:1 |
=108 !0.757 g5:1 !0.605 e5:1 !0.581 a4:1 !0.583 e5:1 !0.682 g5:1 !0.664 bb5:1~ !0.631 a5:1>{bb5} !0.638 g5:1 |
=105.8 !0.626 f5:1 !0.551 d5:1 !0.547 a4:1 !0.545 d5:1 !0.591 f5:1 !0.585 a5:1~ !0.66 g5:1>{a5} !0.566 f5:1 |
=104.5 !0.617 e5:1 !0.549 c#5:1 !0.557 a4:1 !0.553 c#5:1 !0.604 e5:1 !0.653 g5:1~ !0.626 f5:1>{g5} !0.596 e5:1 |
=105.2 !0.649 d5:1 !0.57 a4:1 !0.59 f4:1 !0.583 a4:1 !0.655 d5:1 !0.652 f5:1~ !0.753 e5:1>{f5} !0.654 d5:1 |
=106.1 !0.679 g4:1 !0.762 f5:1~ !0.78 bb5:1 !0.734 g5:1~ !0.684 f4:1 !0.741 f5:1~ !0.822 a5:1 !0.763 f5:1~ |
=105.1 !0.75 e4:1 !0.778 e5:1~ !0.855 g5:1 !0.799 e5:1~ !0.753 d4:1 !0.79 d5:1~ !0.859 f5:1 !0.793 d5:1~ |
=104.2 !0.783 a3:1/0 !0.757 a4:1~/1 !0.797 a4:1~/2 !0.839 a5:1'/3 !0.857 f5:1 !0.786 d5:0.4~ !0.847 c#5:0.2~ !0.783 d5:0.2~ !0.758 b4:0.2~ !0.769 c#5:1~ !0.839 d5:1 |
=105.1 !0.745 a3:1/0 !0.718 a4:1~/1 !0.748 a4:1~/2 !0.773 a5:1'/3 !0.793 f5:1 !0.73 d5:0.4~ !0.787 c#5:0.2~ !0.728 d5:0.2~ !0.706 b4:0.2~ !0.719 c#5:1~ !0.788 d5:1 |
=108.7 !0.697 a3:1/0 !0.68 a4:1~/1 !0.712 a4:1~/2 !0.778 eb5:1'/2 !0.745 d5:1~ !0.76 c5:1~ !0.725 bb4:1~ !0.687 a4:1 |
=111.5 !0.742 g4:1{a4} !0.735 f#4:1~ !0.723 g4:1~ !0.712 bb4:1' !0.697 d4:1 !0.723 bb4:1~ !0.764 c#4:1 !0.736 bb4:1~ |
!0.75 d4:1 !0.747 bb4:1~ !0.784 a4:1~ !0.787 d5:1' !0.817 c5:1' !0.762 bb4:1' !0.795 a4:1' !0.807 g4:1' |
=110.1 !0.796 f4:1{g4} !0.783 e4:1~ !0.765 f4:1~ !0.756 a4:1' !0.728 c4:1 !0.758 a4:1~ !0.785 b3:1 !0.758 a4:1~ |
=108 !0.758 c4:1 !0.824 a4:1~ !0.779 g4:1~ !0.775 c5:1' !0.8 bb4:1' !0.821 a4:1' !0.777 g4:1' !0.789 f4:1' |
=109.4 !0.778 eb4:1{f4} !0.767 d4:1~ !0.749 eb4:1~ !0.74 g4:1' !0.711 bb3:1 !0.745 g4:1~ !0.78 a3:1 !0.751 g4:1~ |
=110.9 !0.755 bb3:1 !0.761 g4:1~ !0.789 f4:1~ !0.792 bb4:1' !0.831 a4:1' !0.782 g4:1' !0.814 f4:1' !0.843 e4:1' |
=110 !0.839 d4:1 !0.834 c#4:1~ !0.822 d4:1~ !0.812 f4:1' !0.796 a3:1 !0.822 f4:1~ !0.88 g#3:1 !0.831 f4:1~ |
=109.4 !0.85 a3:1 !0.844 f4:1~ !0.885 e4:1~ !0.889 a4:1' !0.976 e5:1> !0.879 a4:1~ !0.956 e5:1> !0.919 g4:1~ |
=109.1 !0.828 a3:1 !0.782 d4:1~ !0.838 f4:1~ !0.819 a4:1' !0.886 d5:1> !0.779 a4:1~ !0.836 d5:1> !0.705 f4:1~ |
!0.698 a3:1 !0.633 c#4:1~ !0.665 e4:1~ !0.642 a4:1' !0.703 e5:1> !0.635 a4:1~ !0.708 e5:1> !0.682 g4:1~ |
!0.631 a3:1 !0.596 d4:1~ !0.647 f4:1~ !0.641 a4:1' !0.72 d5:1> !0.678 a4:1~ !0.778 d5:1> !0.7 f4:1~ |
!0.759 a3:1 !0.718 c#4:1~ !0.805 e4:1~ !0.829 a4:1' !0.963 g#4:1 !0.862 a4:1~ !0.994 g#4:1 !0.89 a4:1~ |
=107 !1.04 d5:1 !0.925 bb4:1~ !0.977 a4:1~ !0.93 g#4:1' !1.071 g#4:1 !0.941 a4:1~ !1.065 g#4:1 !0.938 a4:1~ |
=103 !1.096 e5:1 !0.94 bb4:1~ !0.975 a4:1~ !0.912 g#4:1' !1.04 g#4:1 !0.91 a4:1~ !1.025 g#4:1 !0.898 a4:1~ |
=101.8 !1.056 f5:1 !0.928 d5:1~ !1.015 g5:1 !1.012 e5:1~ !0.951 e5:4{f5} |
=104.9 !0.936 d5:3 !0.888 d6:1' !0.923 b5:1~ !0.854 g5:1~ !0.949 f5:1~ !0.739 g4:1 |
=108.7 !0.842 c5:1 !0.797 f5:1~ !0.82 e5:1 !0.801 c6:1' !0.837 a5:1~ !0.771 f5:1~ !0.867 eb5:1~ !0.682 f4:1 |
=109.7 !0.788 bb4:1 !0.757 eb5:1~ !0.789 d5:1 !0.798 bb5:1' !0.831 g5:1~ !0.777 e5:1~ !0.812 d5:1~ !0.712 e4:1 |
=107.6 !0.826 a4:1 !0.805 d5:1~ !0.85 c#5:1 !0.88 a5:1' !0.915 f#5:1~ !0.849 d5:1~ !0.968 c5:1~ !0.791 d4:1 |
=106.1 !0.878 g3:1 !0.838 g4:1~ !0.922 bb4:1 !0.859 g4:1~ !0.888 a3:1 !0.902 a4:1~ !0.992 c5:1 !0.927 a4:1~ |
=107.3 !0.97 bb3:1 !0.961 bb4:1~ !1.066 d5:1 !0.983 bb4:1~ !0.974 c#4:1 !1.026 c#5:1~ !1.116 e5:1 !1.035 c#5:1~ |
=108.8 !1.026 d4:1 !1.052 d5:1~ !1.155 f#5:1~ !1.11 a5:1' !1.16 g5:1 !1.036 d5:1 !1.031 bb4:1 !0.933 g4:1 |
=109.1 !0.955 c#4:1 !0.898 g4:1~ !0.956 bb4:1~ !0.965 bb5:1' !1.077 g5:1 !0.885 e5:1 !0.848 bb4:1 !0.818 g4:1 |
!0.756 d4:1 !0.681 f#4:1~ !0.708 a4:1~ !0.715 a5:1' !0.726 g5:1 !0.649 d5:1 !0.65 bb4:1 !0.593 g4:1 |
!0.621 c#4:1 !0.58 g4:1~ !0.622 bb4:1~ !0.644 bb5:1' !0.735 g5:1 !0.634 e5:1 !0.643 bb4:1 !0.659 g4:1 |
=110.6 !0.659 d4:1 !0.621 f#4:1~ !0.688 a4:1~ !0.703 d5:1 !0.806 c5:1 !0.707 b4:1~ !0.742 a4:1{b4} !0.701 g4:1 |
=113.5 !0.78 g4:1/0 !0.723 g4:1~/1 !0.828 d5:1~ !0.849 d6:1' !0.952 f5:1 !0.861 d6:1' !0.897 bb4:1 !0.87 d6:1' |
!0.907 eb5:1 !0.958 d6:1~ !0.93 c6:1 !0.812 c5:1' !0.919 bb4:1 !0.798 a4:1~ !0.827 g4:1{a4} !0.852 f#4:1 |
=109.4 !0.85 f4:1/0 !0.779 f4:1~/1 !0.886 c5:1~ !0.917 c6:1' !1.003 eb5:1 !0.926 c6:1' !0.903 c5:1 !0.936 c6:1' |
=106.9 !0.967 d5:1 !1.031 c6:1~ !1.001 bb5:1 !0.857 bb4:1 !0.974 a4:1~ !0.828 g4:1~ !0.851 f4:1{g4} !0.806 eb4:1 |
=108 !0.879 eb4:1/0 !0.8 eb4:1~/1 !0.877 bb4:1~ !0.931 bb5:1' !0.908 d5:1 !0.924 bb5:1' !0.866 bb4:1 !0.917 bb5:1' |
=109.1 !0.914 c5:1 !0.991 bb5:1~ !0.952 a5:1 !0.8 a4:1' !0.896 g4:1 !0.773 f#4:1~ !0.883 eb4:1{f4} !0.771 d4:1 |
!0.846 d4:1/0 !0.774 d4:1~/1 !0.841 a4:1~ !0.9 a5:1' !0.949 c5:1 !0.909 a5:1' !0.856 a4:1 !0.922 a5:1' |
!0.915 bb4:1 !1.023 a5:1~ !0.977 g5:1 !0.889 d5:1' !0.924 c5:1{d5} !0.879 b4:1~ !1.014 g5:1' !0.936 eb5:1' |
!1.116 d5:1{eb5} !0.927 c5:1~ !1.058 g5:1' !0.986 e5:1' !1.027 d5:1{eb5} !1.059 c#5:1~ !1.126 bb5:1' !1.045 g5:1' |
!1.024 d4:1 !1.008 d5:1~ !1.113 f#5:1~ !1.117 d6:1' !1.286 c6:1 !1.098 a5:1 !1.166 bb5:1 !1.075 g5:1 |
=111.5 !1.045 d4:1 !1.019 d5:1~ !1.147 a5:1~ !1.12 d6:1' !1.285 c6:1 !1.089 a5:1 !1.158 bb5:1 !1.067 g5:1 |
=112.9 !1.044 d4:1 !1.014 d5:1~ !1.145 a5:1~ !1.221 eb6:1> !1.179 d6:1 !1.153 f#5:1~ !1.124 g5:1> !1.102 bb5:1 |
=109.3 !1.198 a5:1 !1.012 c#5:1~ !1.077 d5:1 !1.098 a5:1> !1.135 g5:1 !0.992 b4:1~ !1.051 c5:1 !1.018 d5:1 |
=106.9 !1.127 eb5:1 !1.025 f#4:1~ !0.992 g4:1~ !0.961 a4:1~ !1.018 bb4:1 !1.058 b4:1~ !1.025 c5:1~ !1.064 c#5:1 |
=105.8 !1.071 d5:1 !0.959 c#5:1~ !1.011 d5:1 !0.953 d5:1 !1.007 eb5:1 !0.962 e5:1~ !1.018 f5:1 !1.06 f#5:1 |
=104.7 !1.071 g5:1>{a5} !0.963 f#5:1~ !1.017 g5:1 !0.989 c#5:1 !0.963 d5:1>{eb5} !0.977 c5:1~ !1.048 d5:1 !0.824 e4:1 |
=100.2 !0.89 d4:1 !0.973 c5:1~ !0.92 bb4:1 !0.942 a4:1 !0.909 a4:3{bb4} !0.847 g4:0.5~ !0.865 a4:0.5~ |
=92.7 !0.88 g3:1 !0.806 d4:1~ !0.893 g4:1~ !0.864 a4:1~ !0.92 bb4:1{c5} !0.946 a4:0.5~ !0.878 bb4:0.5~ !0.945 c5:1{d5} !0.963 bb4:0.5~ !0.903 c5:0.5~ |
=89.6 !1.01 d5:1 !0.891 bb4:1~ !1.016 a4:1{bb4} !0.871 g4:1~ !0.969 c5:1 !0.898 a4:1~ !0.932 g4:1{a4} !0.882 f#4:1~ |
=80.4 !0.92 g3:1 !0.856 d4:1~ !0.956 g4:1~ !0.932 a4:1~ !0.986 bb4:1{c5} !1 a4:0.5~ !0.92 bb4:0.5~ !0.975 c5:1{d5} !0.979 bb4:0.5~ !0.907 c5:0.5~ |
=65.3 !0.999 d5:1 !0.862 bb4:1~ !0.962 a4:1{bb4} !0.808 g4:1~ !0.868 c5:1 !0.768 a4:1~ !0.759 g4:1{a4} !0.682 f#4:1~ |
=59.1 !0.504 g3+g4:8 %0.22:1.21 %0.45:1.17 %0.72:0.97 %1:0.54
`;

const SCORE_III: string = `
=18.8 !0.969 g5:2 %0.45:1.25 %1:0.92 !1.057 g5:1' !1.003 g5:1' !0.929 g5:3{a5} %0.22:1.19 %0.45:1.27 %0.72:1.18 %1:0.92 !0.995 f#5:0.5~ !1.005 g5:0.5~ =22.6 !0.952 a5:4 %0.22:1.19 %0.45:1.27 %0.72:1.18 %1:0.92 !0.89 d5:4 %0.22:1.19 %0.45:1.27 %0.72:1.18 %1:0.92 |
=24.8 !0.934 eb5:2 %0.45:1.23 %1:0.92 !0.969 d5:1 %0.45:1.2 %1:0.92 !0.828 c5:1 %0.45:1.2 %1:0.92 !1.078 c5:0.5 !0.806 bb4:2.5~ %0.45:1.25 %1:0.92 !0.793 a4:1~ %0.45:1.2 %1:0.92 =25 !0.84 bb4:1 %0.45:1.2 %1:0.92 !0.859 a4:1~ %0.45:1.2 %1:0.92 !0.813 g4:6 %0.22:1.2 %0.45:1.27 %0.72:1.16 %1:0.9 |
=25.4 !0.95 bb5:2 %0.45:1.23 %1:0.92 !1.113 a5:1 !0.947 g5:1~ !0.853 f5:2~ %0.45:1.23 %1:0.91 !0.902 eb5:2 %0.45:1.23 %1:0.91 =25.9 !0.806 d5:3 %0.45:1.26 %1:0.91 !0.872 eb5:1~ !0.787 f5:4 %0.22:1.22 %0.45:1.27 %0.72:1.16 %1:0.88 |
=24.3 !0.76 g5:4 %0.22:1.23 %0.45:1.27 %0.72:1.15 %1:0.88 !0.665 g5:2~ %0.45:1.24 %1:0.88 !0.795 a5:0.5~ !0.684 bb5:0.5~ !0.722 a5:0.5~ !0.634 g5:0.5~ =23.8 !0.515 f5:4{g5} %0.22:1.26 %0.45:1.27 %0.72:1.13 %1:0.83 !0.45 eb5:4 %0.22:1.19 %0.45:1.27 %0.72:1.18 %1:0.93 |
=28.1 !0.496 g5:4 %0.22:1.19 %0.45:1.27 %0.72:1.18 %1:0.93 !0.511 g5:2~ %0.45:1.22 %1:0.97 !0.688 a5:0.5~ !0.62 bb5:0.5~ !0.686 a5:0.5~ !0.632 g5:0.5~ =31.2 !0.639 f5:4{g5} %0.22:1.13 %0.45:1.26 %0.72:1.22 %1:1 !0.694 eb5:4 %0.22:1.17 %0.45:1.27 %0.72:1.18 %1:0.94 |
=30.7 !0.798 bb5:2 %0.45:1.22 %1:0.93 !0.887 bb5:1' !0.852 bb5:1' !0.85 bb5:2~ %0.45:1.22 %1:0.9 !0.886 c6:0.5~ !0.915 d6:0.5~ !0.827 c6:0.5~ !0.877 bb5:0.5~ =37.3 !0.722 bb5:3{c6} %0.45:1.24 %1:0.89 !0.749 a5:0.5~ !0.793 g5:0.5~ !0.637 f5:2.5{g5} %0.45:1.23 %1:0.89 !0.734 g5:0.5~ !0.651 f5:0.5~ !0.686 eb5:0.5~ |
=55 !0.574 d5:2.5{eb5} %0.45:1.21 %1:0.88 !0.577 eb5:0.5~ !0.613 d5:0.5~ !0.542 c5:0.5~ !0.461 c5:4{d5} %0.45:1.24 %1:0.84 =66.7 !0.38 bb4:6 %0.45:1.2 %1:0.78 !0.392 g5:2' |
!0.382 g5:2' !0.327 d5:2' !0.322 d5:2' !0.322 bb4:2' |
=76.7 !0.35 bb4:2' !0.339 g4:2' !0.357 g4:2' !0.395 g4+bb4:2' |
=103.1 !0.439 g4+bb4:2' !0.436 d4+g4:2' !0.459 d4+g4:2' !0.456 bb3+d4:2' |
=124.3 !0.494 bb3+d4:2' !0.494 g3+d4:2' !0.517 g3+d4:2' !0.566 g4:1 !0.597 f#4:1~ |
=131.4 !0.627 g4:2 !0.596 g3+d4:1 !0.581 a3+d4:1~ !0.629 bb3+d4:1 !0.619 g3+d4:1~ !0.673 bb3+d4:1 !0.66 c4+d4:1~ |
=135.6 !0.684 d4+d4:6> %0.45:1.23 %1:1.01 !0.892 bb4:1 !0.854 a4:1~ |
=136.4 !0.965 bb4:2 !0.904 bb3+f4:1 !0.871 c4+f4:1~ !0.943 d4+g4:1 !0.899 bb3+g4:1~ !0.93 d4+f4:1 !0.885 e4+f4:1~ |
=135.8 !0.858 f4+f4:6> %0.45:1.21 %1:0.92 !0.987 c5:1 !0.923 b4:1~ |
=133.2 !1.011 c5:2 !0.916 c4+g4:1 !0.863 d4+g4:1~ !0.901 e4+g4:1 !0.846 c4+g4:1~ !0.88 e4+g4:1 !0.826 f#4+g4:1~ |
=135.5 !0.774 g4+g4:6> %0.45:1.19 %1:0.89 !0.867 d5:2 |
=145.4 !0.877 c5:1 !0.813 d5:1~ !0.819 bb4:1 !0.804 d5:1~ !0.809 a4:1 !0.821 d5:1~ !0.818 g4:1 !0.847 d5:1~ |
=148.6 !0.949 f4+a4+d5:2' !0.935 f4+a4+d5:2' !0.964 f4+a4+d5:2' !0.991 d5:2' |
=142 !1.032 c5:1 !0.975 d5:1~ !0.999 bb4:1 !1 d5:1~ !1.004 a4:1 !0.998 d5:1~ !0.972 g4:1 !0.986 d5:1~ |
=128.8 !1.071 d4+a4+d5:2' !1.015 d4+a4+d5:2' !1.008 d4+a4+d5:2' !1.001 d5:2' |
=120.5 !1.046 eb5:1 !1.028 d5:1~ !0.999 eb5:1 !1.02 d5:1~ !0.992 eb5:2 !0.99 g4+eb5:2 |
=127.9 !0.998 c5+a4:1 !0.913 c5+g4:1~ !0.96 c5+a4:1 !0.913 c5+g4:1~ !0.96 c5+a4:2 !0.969 c#5:2~ |
=139 !1.018 d5:1 !0.92 c#5:1~ !0.977 d5:1 !0.919 c#5:1~ !0.97 d5:2 !0.959 f#4+d5:2 |
=141.8 !0.95 bb4+g4:1 !0.864 bb4+f#4:1~ !0.902 bb4+g4:1 !0.852 bb4+f#4:1~ !0.889 bb4+g4:2 !0.892 b4:2~ |
=138.5 !0.932 c5:1 !0.915 b4:1~ !0.89 c5:1 !0.911 b4:1~ !0.89 c5:2 !0.898 e4+c5:2 |
=134.1 !0.914 f#4+a4:1 !0.781 d4:1~ !0.894 g4+bb4:1 !0.784 d4:1~ !0.997 a4+c5:1 !0.786 d4:1~ !0.899 g4+bb4:1 !0.789 d4:1~ |
=130.9 !0.93 f#4+a4:1 !0.792 d4:1~ !0.907 g4+bb4:1 !0.797 d4:1~ !1.012 a4+c5:1 !0.798 d4:1~ !0.908 g4+bb4:1 !0.796 d4:1~ |
=132.7 !0.933 f#4+a4:1 !0.793 d4:1~ !0.936 d5:1 !0.869 c5:1~ !0.893 bb4:1~ !0.837 a4:1~ !0.86 g4:1~ !0.807 f#4:1~ |
=139.5 !0.958 f#4:1 !0.808 g4:1~ !0.805 b3+d4:1 !0.742 g3:1~ !0.82 c4+e4:1 !0.748 g3:1~ !0.916 d4+f4:1 !0.759 g3:1~ |
=142.3 !0.879 c4+e4:1 !0.77 g3:1~ !0.953 eb5:1> !0.903 d5:1~ !0.948 c#5:1~ !0.892 b4:1~ !0.928 a4:1~ !0.881 g#4:1~ |
=140.4 !1.06 g#4:1 !0.905 a4:1~ !0.912 c#4+e4:1 !0.837 a3:1~ !0.936 d4+f4:1 !0.848 a3:1~ !1.053 e4+g4:1 !0.857 a3:1~ |
=136.5 !0.997 d4+f4:1 !0.866 a3:1~ !1.076 a5:1> !1.027 g5:1~ !1.084 f5:1~ !1.029 e5:1~ !1.075 d5:1~ !1.011 c#5:1~ |
=127.2 !1.107 c#5:1 !1.019 d5:1~ !1.079 f5:1> !1.117 e5:1~ !1.067 d5:1~ !0.987 c5:1~ !1.011 bb4:1~ !0.944 a4:1~ |
=108 !1.117 a4:1 !0.938 bb4:1~ !1.018 d5:1~ !0.943 c5:1~ !0.97 bb4:1~ !0.991 a4:1~ !0.935 g4:1~ !0.955 f#4:1~ |
=89.1 !1.041 f#4:1 !0.878 g4:1~ !0.948 bb4:1~ !0.968 a4:1~ !0.916 g4:1~ !0.934 f4:1~ !0.896 e4:1~ !0.838 d4:1~ |
=83.3 !0.911 c#4:1 !0.892 b3:1~ !0.766 a3:4~ %0.45:1.21 %1:0.94 !0.952 a3+e4:2{f4} |
=88.9 !1.011 a3+e4:2~{f4} !0.992 c#4+e4:2{f4} !1.008 c#4+e4:2{f4} !1.018 e4+e4:2{f4} |
=98.4 !1.068 e4+e4:2~{f4} !1.036 a3+e4:2{f4} !1.042 a3+e4:2{f4} !1.073 a3+g4:2{a4} |
=106.3 !1.092 a3+f4:2~{g4} !1.049 d4+f4:2{g4} !1.049 d4+f4:2{g4} !1.05 f4+f4:2{g4} |
=113.1 !1.091 f4+f4:2~{g4} !1.048 a3+f4:2{g4} !1.043 a3+f4:2{g4} !1.089 d4+a4:2{bb4} |
=116.7 !1.135 d4+a4:2~{bb4} !1.093 f#4+a4:2{bb4} !1.094 f#4+a4:2{bb4} !1.094 a4+a4:2{bb4} |
=113.7 !1.137 a4+a4:2~{bb4} !1.093 d4+a4:2{bb4} !1.092 d4+a4:2{bb4} !1.099 d4+bb4:2{c5} |
=108.1 !1.141 d4+bb4:2~{c5} !1.095 g4+bb4:2{c5} !1.094 g4+bb4:2{c5} !1.096 bb4+bb4:2{c5} |
!1.141 bb4+bb4:2~{c5} !1.098 d4+bb4:2{c5} !1.101 d4+bb4:2{c5} !1.116 e4+b4:2{c#5} |
=113.7 !1.165 e4+b4:2~{c#5} !1.125 g#4+b4:2{c#5} !1.128 g#4+b4:2{c#5} !1.127 b4+b4:2{c#5} |
=116.7 !1.172 b4+b4:2~{c#5} !1.126 e4+b4:2{c#5} !1.122 e4+b4:2{c#5} !1.123 e4+c5:2{d5} |
!1.159 e4+c5:2~{d5} !1.105 a4+c5:2{d5} !1.095 a4+c5:2{d5} !1.083 c5+c5:2{d5} |
=113.2 !1.114 c5+c5:2~{d5} !1.059 e4+c5:2{d5} !1.05 e4+c5:2{d5} !1.085 a4+e5:2{f5} |
=106.5 !1.121 a4+e5:2~{f5} !1.071 c#5+e5:2{f5} !1.064 c#5+e5:2{f5} !1.058 e5+e5:2{f5} |
=103.3 !1.092 e5+e5:2~{f5} !1.045 a4+e5:2{f5} !1.035 a4+e5:2{f5} !1.03 a4+f5:2{g5} |
=98.6 !1.053 a4+f5:2~{g5} !0.997 d5+f5:2{g5} !0.978 d5+f5:2{g5} !0.953 f5+f5:2{g5} |
=84.4 !0.968 f5+f5:2~{g5} !0.907 a4+f5:2{g5} !0.888 a4+f5:2{g5} !0.889 a4+g5:2{a5} |
=71.1 !0.907 a4+g5:2~{a5} !0.856 e5+g5:2{a5} !0.922 e5+g5:2{a5} !0.916 g5+g5:2{a5} |
=50.9 !0.834 g5+g5:7~{a5} %0.22:1.19 %0.45:1.27 %0.72:1.16 %1:0.9 !0.786 a5:1~ |
=28.4 !0.747 a5:2 %0.45:1.23 %1:0.91 !0.862 g5:1~ !0.73 f5:1~ !0.75 e5:0.5 !0.774 f5:0.5~ !0.611 g5:2.5~ %0.45:1.24 %1:0.89 !0.632 d5:0.5~ =19.9 !0.548 c#5:3{d5} %0.22:1.23 %0.45:1.27 %0.72:1.15 %1:0.88 !0.565 d5:0.5~ !0.567 e5:0.5~ !0.471 d5:4 %0.22:1.25 %0.45:1.27 %0.72:1.14 %1:0.84 |
=19.4 !0.461 a5:2 %0.45:1.26 %1:0.88 !0.44 g5:1~ %0.45:1.21 %1:0.9 !0.357 f5:1~ %0.45:1.21 %1:0.9 !0.412 e5:0.5 !0.432 f5:0.5~ !0.358 g5:2.5~ %0.22:1.19 %0.45:1.27 %0.72:1.17 %1:0.92 !0.389 d5:0.5~ =21 !0.36 c#5:3{d5} %0.22:1.19 %0.45:1.27 %0.72:1.18 %1:0.92 !0.396 d5:0.5~ !0.405 e5:0.5~ !0.405 d5:4 %0.22:1.13 %0.45:1.27 %0.72:1.23 %1:1 |
=23.3 !0.537 d6:2 %0.45:1.23 %1:0.96 !0.622 d6:1' !0.614 d6:1' !0.598 d6:3 %0.22:1.17 %0.45:1.27 %0.72:1.19 %1:0.95 !0.664 c6:0.5~ !0.659 bb5:0.5~ =24.3 !0.691 bb5:3{c6} %0.22:1.17 %0.45:1.26 %0.72:1.18 %1:0.95 !0.7 a5:0.5~ !0.778 bb5:0.5~ !0.657 a5:2~ %0.45:1.23 %1:0.92 !0.694 g5:2~ %0.45:1.23 %1:0.92 |
=23.6 !0.647 f5:1 %0.45:1.2 %1:0.92 !0.723 e5:0.5~ !0.669 f5:0.5~ !0.631 g5:1~ %0.45:1.2 %1:0.92 !0.568 d5:1~ %0.45:1.2 %1:0.92 !0.585 e5:4{f5} %0.22:1.23 %0.45:1.27 %0.72:1.15 %1:0.87 =21.9 !0.523 d5:8~ %0.22:1.2 %0.45:1.22 %0.72:1.06 %1:0.77 |
=20.5 !0.466 c5:2 %0.45:1.25 %1:0.89 !0.483 c5:1' !0.443 c5:1' !0.395 c5:3 %0.22:1.21 %0.45:1.27 %0.72:1.17 %1:0.9 !0.327 a4:1~ %0.45:1.21 %1:0.91 =27.2 !0.339 bb4:3{c5} %0.45:1.26 %1:0.9 !0.388 a4:0.5~ !0.357 bb4:0.5~ !0.323 a4:3 %0.45:1.26 %1:0.91 !0.336 g4:1~ |
=49.5 !0.364 g4:1.5 !0.367 a4:0.5~ !0.336 d4:1.5~ !0.325 g4:0.5~ !0.284 e4:4{f4} %0.45:1.24 %1:0.89 =66.7 !0.267 d4:6 %0.45:1.23 %1:0.88 !0.337 d6:2' |
!0.345 d6:2' !0.327 a5:2' !0.324 a5:2' !0.316 f5:2' |
!0.33 f5:2' !0.308 d5:2' !0.317 d5:2' !0.346 d5+f5:2' |
!0.379 d5+f5:2' !0.373 a4+d5:2' !0.407 a4+d5:2' !0.433 f4+a4:2' |
!0.501 f4+a4:2' !0.525 d4+a4:2' !0.578 d4+a4:2' !0.654 d5:1 !0.704 c#5:1~ |
=70.9 !0.761 d5:2 !0.742 d4+a4:1 !0.735 e4+a4:1~ !0.799 f4+a4:1 !0.782 d4+a4:1~ !0.845 f4+a4:1 !0.825 g4+a4:1~ |
=89.8 !0.845 a4+a4:6> %0.45:1.24 %1:0.98 !1.078 f5:1 !1.026 e5:1~ |
=123.9 !1.151 f5:2 !1.07 f4+c5:1 !1.027 g4+c5:1~ !1.108 a4+d5:1 !1.055 f4+d5:1~ !1.112 a4+d5:1 !1.057 b4+d5:1~ |
=148.2 !1.002 c5+c5:6> %0.45:1.2 %1:0.92 !1.17 g5:1 !1.1 f#5:1~ |
=154.4 !1.216 g5:2 !1.113 g4+d5:1 !1.057 a4+d5:1~ !1.114 bb4+d5:1 !1.062 g4+d5:1~ !1.122 bb4+d5:1 !1.07 c#5+d5:1~ |
=156.9 !1.184 d5+d5:6 !1.167 d5+d5:2 |
=156.8 !1.242 d5+eb5:2 !1.208 c5+eb5:1~ !1.156 b4+eb5:1~ !1.333 c5+eb5:2~ !1.341 c5+eb5:2 |
=152.2 !1.276 c5+d5:2 !1.231 bb4+d5:1~ !1.172 a4+d5:1~ !1.236 bb4+d5:2~ !1.236 bb4+d5:2 |
=144.4 !1.263 bb4+c5:2 !1.219 a4+c5:1~ !1.159 g4+c5:1~ !1.323 a4+c5:2~ !1.312 a4+c5:2 |
=135.2 !1.217 a4+bb4:2 !1.165 g4+bb4:1~ !1.101 f#4+bb4:1~ !1.138 g4+bb4:2~ !1.097 g4+bb4:2 |
=129.3 !1.099 f#4+a4:1 !0.917 d4:1~ !1.028 g4+bb4:1 !0.881 d4:1~ !1.096 a4+c5:1 !0.842 d4:1~ !0.939 g4+bb4:1 !0.803 d4:1~ |
=135.2 !0.908 f#4+a4:2 !0.84 e4+a4:1~ !0.777 f#4+a4:1~ !0.798 d4+a4:2 !0.79 g4+bb4:2 |
=143 !0.801 f#4+a4:1 !0.672 d4:1~ !0.76 g4+bb4:1 !0.657 d4:1~ !0.829 a4+c5:1 !0.654 d4:1~ !0.743 g4+bb4:1 !0.653 d4:1~ |
=141.4 !0.764 f#4+a4:2 !0.735 e4+a4:1~ !0.698 f#4+a4:1~ !0.693 d4:2~ !0.788 d5:1 !0.74 c5:1~ |
=141.7 !0.809 b4:1 !0.752 c5:1~ !0.813 d5:1~ !0.785 eb5:1~ !0.927 f5:1~ !0.914 ab5:1~ !0.891 g5:1~ !0.919 f5:1~ |
=137.9 !0.917 eb5:1 !0.917 d5:1~ !0.882 c5:1~ !0.917 b4:1~ !0.905 c5:1~ !0.893 eb5:1~ !0.985 bb4:1~ !0.91 eb5:1~ |
=132.3 !0.947 a4:1 !0.9 c5:1~ !1.072 eb5:1~ !1.066 g5:1~ !1.015 f5:1~ !0.998 a5:1~ !1.055 c6:1~ !1.039 eb5:1~ |
!1.037 d5:1 !1.015 c5:1~ !0.966 bb4:1~ !0.994 a4:1~ !0.974 bb4:1~ !0.961 d5:1~ !1.054 a4:1~/2 !0.968 d5:1~ |
=129.7 !0.991 g4:1 !0.936 bb4:1~ !1.123 d5:1~ !1.1 f5:1~ !1.043 eb5:1~ !1.023 g5:1~ !1.075 bb5:1~ !1.055 d5:1~ |
=123.5 !1.036 c5:1 !1.005 bb4:1~ !0.957 a4:1~ !0.964 g4:1~ !0.943 a4:1~ !0.911 c5:1~ !0.983 g4:1~ !0.888 c5:1~ |
=111.8 !0.905 f#4:1 !0.839 a4:1~ !0.98 c5:1~ !0.944 eb5:1~ !0.898 d5:1~ !0.873 f#5:1~ !0.917 a5:1~ !0.913 c5:1~ |
=97.9 !0.9 bb4:1 !0.886 a4:1~ !0.838 g4:1~ !0.858 f#4:1~ !0.855 g4:2~ !0.849 g3+d4:2{eb4} |
=91.8 !0.92 g3+d4:2~{eb4} !0.921 bb3+d4:2{eb4} !0.964 bb3+d4:2{eb4} !1.014 d4+d4:2{eb4} |
=92.5 !1.108 d4+d4:2~{eb4} !1.114 g3+d4:2{eb4} !1.153 g3+d4:2{eb4} !1.195 g3+eb4:2{f4} |
=101.6 !1.274 g3+eb4:2~{f4} !1.254 c4+eb4:2{f4} !1.278 c4+eb4:2{f4} !1.293 eb4+eb4:2{f4} |
=114.1 !1.361 eb4+eb4:2~{f4} !1.322 g3+eb4:2{f4} !1.33 g3+eb4:2{f4} !1.346 a3+e4:2{f4} |
=117.4 !1.4 a3+e4:2~{f4} !1.347 c#4+e4:2{f4} !1.344 c#4+e4:2{f4} !1.337 e4+e4:2{f4} |
!1.383 e4+e4:2~{f4} !1.323 a3+e4:2{f4} !1.312 a3+e4:2{f4} !1.31 a3+f4:2{g4} |
=115 !1.346 a3+f4:2~{g4} !1.279 d4+f4:2{g4} !1.263 d4+f4:2{g4} !1.248 f4+f4:2{g4} |
=112 !1.282 f4+f4:2~{g4} !1.218 a3+f4:2{g4} !1.208 a3+f4:2{g4} !1.252 d4+a4:2{bb4} |
=111.4 !1.297 d4+a4:2~{bb4} !1.243 f#4+a4:2{bb4} !1.24 f#4+a4:2{bb4} !1.239 a4+a4:2{bb4} |
!1.283 a4+a4:2~{bb4} !1.234 d4+a4:2{bb4} !1.234 d4+a4:2{bb4} !1.245 d4+bb4:2{c5} |
=98.5 !1.292 d4+bb4:2~{c5} !1.241 g4+bb4:2{c5} !1.238 g4+bb4:2{c5} !1.23 bb4+bb4:2{c5} |
=78.1 !1.275 bb4+bb4:2~{c5} !1.22 d4+bb4:2{c5} !1.214 d4+bb4:2{c5} !1.226 d4+c5:2{d5} |
=68.4 !1.262 d4+c5:2~{d5} !1.203 a4+c5:2{d5} !1.299 a4+c5:2{d5} !1.286 c5+c5:2{d5} |
=50.8 !1.162 c5+c5:8~{d5} %0.22:1.2 %0.45:1.27 %0.72:1.13 %1:0.85 |
=28.9 !0.982 d5:2 %0.45:1.23 %1:0.9 !1.113 c5:1~ !0.931 bb4:1~ !0.949 a4:0.5 !0.976 bb4:0.5~ !0.764 c5:2.5~ %0.45:1.24 %1:0.88 !0.782 g4:0.5~ =20.6 !0.669 f#4:3{g4} %0.22:1.23 %0.45:1.27 %0.72:1.15 %1:0.87 !0.68 g4:0.5~ !0.679 a4:0.5~ !0.59 g4:4 %0.22:1.22 %0.45:1.27 %0.72:1.16 %1:0.89 |
=19 !0.626 d5:2 %0.45:1.25 %1:0.9 !0.627 c5:1~ %0.45:1.21 %1:0.91 !0.526 bb4:1~ %0.45:1.21 %1:0.91 !0.621 a4:0.5 !0.655 bb4:0.5~ !0.554 c5:2.5~ %0.22:1.18 %0.45:1.27 %0.72:1.18 %1:0.94 !0.613 g4:0.5~ =20.7 !0.581 f#4:3{g4} %0.22:1.18 %0.45:1.27 %0.72:1.19 %1:0.94 !0.652 g4:0.5~ !0.671 a4:0.5~ !0.634 g4:4 %0.22:1.17 %0.45:1.27 %0.72:1.2 %1:0.95 |
=26.4 !0.781 g5:2 %0.45:1.23 %1:0.94 !0.875 g5:1' !0.846 g5:1' !0.872 g5:3 %0.45:1.26 %1:0.93 !0.868 f5:0.5~ !0.864 e5:0.5~ =28.8 !0.887 e5:3{f5} %0.45:1.25 %1:0.93 !0.873 d5:0.5~ !0.973 e5:0.5~ !0.818 d5:3 %0.45:1.25 %1:0.92 !0.948 c5:1~ |
=26 !0.937 bb4:1 !0.926 a4:0.5~ !0.86 bb4:0.5~ !0.927 c5:1~ !0.84 g4:1~ !0.874 a4:4{bb4} %0.22:1.19 %0.45:1.27 %0.72:1.18 %1:0.92 =23.2 !0.798 g4:8~ %0.22:1.19 %0.45:1.27 %0.72:1.18 %1:0.93 |
=21.9 !0.813 f4:2 %0.45:1.24 %1:0.92 !0.891 f4:1' !0.849 f4:1' !0.86 f4:3 %0.22:1.19 %0.45:1.27 %0.72:1.18 %1:0.92 !0.732 d4:1~ %0.45:1.2 %1:0.92 =28.6 !0.781 eb4:3{f4} %0.45:1.25 %1:0.92 !0.917 d4:0.5~ !0.852 eb4:0.5~ !0.759 d4:3 %0.45:1.26 %1:0.89 !0.771 c4:1~ |
=50.3 !0.821 c4:1.5 !0.818 d4:0.5~ !0.751 g3:1.5~ !0.702 c4:0.5~ !0.58 a3:4{bb3} %0.45:1.25 %1:0.82 =66.7 !0.453 g3:6 %0.45:1.18 %1:0.72 !0.463 g5:1 !0.417 f#5:1~ |
!0.421 g5:2' !0.358 d5+g5:2' !0.333 d5+g5:2' !0.331 bb4+g5:2' |
!0.341 bb4+g5:2' !0.298 g4+bb4:2' !0.302 g4+bb4:2' !0.337 g5:1 !0.353 f#5:1~ |
!0.367 g5:2' !0.365 eb5+g5:2' !0.388 eb5+g5:2' !0.42 c5+g5:2' |
=67 !0.477 c5+g5:2' !0.431 g4:2' !0.467 g4:2' !0.562 g5:1 !0.601 f#5:1~ |
=75.2 !0.647 g5:2' !0.67 d5+g5:2' !0.722 d5+g5:2' !0.779 bb4+g5:2' |
=98.6 !0.869 bb4+g5:2' !0.817 g4+bb4:2' !0.864 g4+bb4:2' !0.843 d4:1 !0.82 c4:1~ |
=126.2 !0.919 bb3+d4:1 !0.859 a3+d4:1~ !0.925 g3+d4:1~ !0.898 a3+d4:1~ !0.957 bb3+eb4:1 !0.911 a3+eb4:1~ !0.962 bb3+eb4:1~ !0.916 c4+eb4:1~ |
=139.7 !0.887 d4+d4:6 %0.45:1.2 %1:0.91 !1.05 d5:2{eb5} |
=140.7 !1.07 d5:2~{eb5} !1.008 a4+d5:2{eb5} !0.994 a4+d5:2~{eb5} !0.984 f#4+d5:2{eb5} |
=140.9 !1.014 f#4+d5:2~{eb5} !0.965 d4+d5:2{eb5} !0.961 d4+d5:2~{eb5} !0.963 d5:2{eb5} |
=142.4 !1.002 d5:2~{eb5} !0.963 bb4+d5:2{eb5} !0.965 bb4+d5:2~{eb5} !0.968 g4+d5:2{eb5} |
=149.2 !1.011 g4+d5:2~{eb5} !0.968 d4+d5:2{eb5} !0.972 d4+d5:2~{eb5} !0.975 d5:2{eb5} |
=163.7 !1.017 d5:2~{eb5} !0.98 a4+d5:2{eb5} !0.981 a4+d5:2~{eb5} !0.981 f#4+d5:2{eb5} |
=166.2 !1.021 f#4+d5:2~{eb5} !0.983 d4+d5:2{eb5} !0.983 d4+d5:2~{eb5} !0.979 d5:2{eb5} |
=149.4 !1.013 d5:2~{eb5} !0.969 bb4+d5:2{eb5} !0.957 bb4+d5:2~{eb5} !0.94 g4+d5:2{eb5} |
=138.5 !0.961 g4+d5:2~{eb5} !0.909 d4+d5:2{eb5} !0.891 d4+d5:2~{eb5} !0.871 d5:2{eb5} |
=148.2 !0.897 eb5:1 !0.874 d5:1~ !0.841 eb5:1 !0.851 d5:1~ !0.823 eb5:1 !0.843 d5:1~ !0.796 c5:1~ !0.807 bb4:1~ |
=162.5 !0.8 a4:1 !0.78 g4:1~ !0.736 f4:1~ !0.754 e4:1~ !0.739 f4:1~ !0.739 a4:1~ !0.792 bb4:1~ !0.783 c#5:1~ |
=155.1 !0.872 d5:1 !0.797 c#5:1~ !0.855 d5:1 !0.812 c#5:1~ !0.872 d5:1 !0.896 c5:1~ !0.856 bb4:1~ !0.887 a4:1~ |
=134.9 !0.882 g4:1 !0.869 f4:1~ !0.915 e4:1~ !0.866 d4:1~ !0.933 e4:1~ !0.844 g4:1~ !0.992 a4:1~ !0.887 b4:1~ |
=130.9 !0.984 c5:1 !0.975 b4:1~ !0.957 c5:1 !0.986 b4:1~ !0.966 c5:1 !0.982 bb4:1~ !0.941 a4:1~ !0.956 g4:1~ |
=141.7 !0.953 f#4:1 !0.929 e4:1~ !0.878 d4:1~ !0.927 e4:1~ !0.877 d4:1 !0.957 a5:1> !1.008 g5:1~ !0.958 f#5:1~ |
!1.049 g5:1 !0.94 d5:1~ !0.953 bb4:1~ !0.941 d5:1~ !0.929 g4:1 !0.96 eb5:1> !1.007 d5:1~ !1.04 c#5:1~ |
=126.6 !1.062 d5:1 !0.93 a4:1~ !0.957 f#4:1~ !0.942 a4:1~ !0.931 d4:1 !0.959 a4:1> !1 g4:1~ !0.95 f#4:1~ |
=113.7 !1.061 g4:1 !0.93 d4:1~ !0.964 bb3:1~ !0.95 d4:1~ !0.983 g3:1 !1.025 a3:1~ !0.997 bb3:1~ !0.958 c4:1~ |
=100.2 !1.098 d4:4 !1.07 d4:1~ !1.104 g4+bb4:1' !1.156 f#4+a4:1' !1.114 g4+bb4:1' |
=83.1 !1.246 a4+c5:1' !1.121 g4+bb4:1' !1.172 f#4+a4:1' !1.126 g4+bb4:1' !1.209 a4+c5:1' !1.126 g4+bb4:1' !1.17 f#4+a4:1' !1.122 g4+bb4:1' |
=74.6 !1.126 d4:2 !1.082 d4:2 !1.074 d4:1' !1.105 g4+bb4:1' !1.152 f#4+a4:1' !1.104 g4+bb4:1' |
=71.2 !1.225 a4+c5:1' !1.096 g4+bb4:1' !1.141 f#4+a4:1' !1.092 g4+bb4:1' !1.164 a4+c5:1' !1.076 g4+bb4:1' !1.114 f#4+a4:1' !1.062 g4+bb4:1' |
=61 !0.927 d4+d4:8 %0.22:1.19 %0.45:1.26 %0.72:1.13 %1:0.86 |
&.8 =48.4 !0.941 eb4+c5:2 %0.45:1.2 %1:0.91 !1.006 eb4+c5:1 !0.941 eb4+c5:1 !0.854 eb4+c5:2 %0.45:1.2 %1:0.91 !0.89 g5:2~ %0.45:1.2 %1:0.91 =41 !0.846 g4+f#5:4 %0.45:1.25 %1:0.89 !0.876 g4+f5:4~ %0.45:1.25 %1:0.91 |
=36.3 !0.813 c5+e5:4 %0.45:1.26 %1:0.91 !0.767 c5+eb5:4 %0.45:1.26 %1:0.92 =34 !0.748 c5+d5:8 %0.22:1.19 %0.45:1.27 %0.72:1.16 %1:0.9 |
=32.8 !0.746 bb4+d5:2 %0.45:1.22 %1:0.91 !0.808 bb4+d5:1 !0.763 bb4+d5:1 !0.673 a4+c5:2 %0.45:1.22 %1:0.9 !0.681 g4+bb4:2~ %0.45:1.22 %1:0.89 =31.8 !0.568 f#4+a4:4{bb4} %0.22:1.23 %0.45:1.27 %0.72:1.14 %1:0.87 !0.504 g4+bb4:3 %0.45:1.25 %1:0.85 !0.468 g3:1> |
=33.4 !0.46 c4+g4+bb4:3 %0.45:1.25 %1:0.84 !0.366 a3:1> !0.324 d4+f#4+a4:3 %0.45:1.25 %1:0.87 !0.313 d4:1> =36.3 !0.262 g3+d4+bb4+g5:14 %0.22:1.14 %0.45:1.18 %0.72:1 %1:0.55
`;

function sonata(): Array<Piece> {
  // id, quarter notes per minute, lead-in (s), first dynamic, vibrato, human player, phrase (sixteenths), release (s), score
  return [
    new Piece("trill1", 46, 0.3, 0.75, 0.8, 0.6, 48, 0.5, SCORE_I),
    new Piece("trill2", 88, 0.2, 1.1, 0.45, 0.55, 32, 0.3, SCORE_II),
    new Piece("trill3", 72, 0.2, 0.75, 0.6, 0.55, 32, 0.8, SCORE_III),
  ];
}

const ACC_I_1: string = `
!0.444 d4:4 %0.22:1.19 %0.45:1.27 %0.72:1.18 %1:0.96 !0.289 d4:2 %0.45:1.22 %1:0.95 !0.416 eb4:4 %0.45:1.24 %1:0.96 !0.339 eb4:2 %0.45:1.21 %1:0.93 !0.476 eb4:2 %0.45:1.2 %1:0.93 !0.519 d4:2 %0.45:1.2 %1:0.93 !0.48 d4:2 %0.45:1.2 %1:0.93 !0.49 d4:4 %0.45:1.23 %1:0.94 !0.366 d4:2 %0.45:1.2 %1:0.93 |
!0.595 c4:4 %0.45:1.23 %1:0.93 !0.424 eb4:2 %0.45:1.2 %1:0.92 !0.471 c4:4 %0.45:1.23 %1:0.9 !0.425 c#4:2 %0.45:1.2 %1:0.9 !0.496 d4:6 %0.22:1.2 %0.45:1.26 %0.72:1.16 %1:0.91 !0.471 d4:6 %0.22:1.19 %0.45:1.27 %0.72:1.21 %1:0.99 |
!0.601 g4:4 %0.45:1.23 %1:0.97 !0.446 g4:2 %0.45:1.2 %1:0.94 !0.709 g4:4 %0.45:1.23 %1:0.96 !0.639 g4:2 %0.45:1.2 %1:0.94 !0.643 g4:4 %0.45:1.23 %1:0.94 !0.544 g4:2 %0.45:1.2 %1:0.92 !0.743 g4:4 %0.45:1.24 %1:0.89 !0.509 g4:2 %0.45:1.21 %1:0.89 |
!0.71 bb4:6 %0.22:1.22 %0.45:1.25 %0.72:1.08 %1:0.79 !0.493 g4:4 %0.45:1.25 %1:0.85 !0.371 f#4:2 %0.45:1.21 %1:0.89 !0.485 g4:3 %0.45:1.23 %1:0.87 !0.376 d4:1 !0.374 bb3:2 %0.45:1.2 %1:0.91 !0.31 g3:4 %0.45:1.24 %1:0.6 r:2 |
!0.431 f4:4 %0.45:1.24 %1:0.93 !0.308 f4:2 %0.45:1.2 %1:0.92 !0.421 g4:4 %0.45:1.24 %1:0.93 !0.336 g4:2 %0.45:1.2 %1:0.93 !0.408 g4:2 %0.45:1.2 %1:0.93 !0.512 f4:4 %0.45:1.23 %1:0.98 !0.531 f4_:4 %0.45:1.23 %1:0.98 !0.424 f4:2 %0.45:1.2 %1:0.95 |
!0.719 eb4:4 %0.45:1.23 %1:0.95 !0.491 eb4:2 %0.45:1.2 %1:0.93 !0.662 e4:6 %0.22:1.18 %0.45:1.27 %0.72:1.17 %1:0.91 !0.518 f4:2 %0.45:1.2 %1:0.92 !0.647 f4:2 %0.45:1.2 %1:0.91 !0.637 f4:2 %0.45:1.2 %1:0.91 !0.626 f4:4 %0.45:1.24 %1:0.91 !0.512 f4:2 %0.45:1.2 %1:0.91 |
!0.581 d4:4 %0.45:1.24 %1:0.91 !0.398 d4:2 %0.45:1.2 %1:0.92 !0.467 d4:4 %0.45:1.24 %1:0.9 !0.371 d4:2 %0.45:1.21 %1:0.9 !0.534 eb4:4 %0.45:1.25 %1:0.86 !0.322 eb4:2 %0.45:1.21 %1:0.88 !0.388 eb4:4 %0.45:1.25 %1:0.85 !0.297 eb4:2 %0.45:1.21 %1:0.9 |
!0.406 bb4:4 %0.45:1.24 %1:0.92 !0.286 bb4:2 %0.45:1.2 %1:0.94 !0.356 bb4:4 %0.45:1.23 %1:0.95 !0.304 bb4:2 %0.45:1.2 %1:0.93 !0.429 bb4:4 %0.45:1.23 %1:0.95 !0.371 a4:2 %0.45:1.2 %1:0.94 !0.5 bb4:6 %0.22:1.17 %0.45:1.27 %0.72:1.25 %1:1.04 |
!0.634 bb4:4 %0.45:1.23 %1:0.97 !0.443 bb4:2 %0.45:1.2 %1:0.94 !0.581 c5:4 %0.45:1.23 %1:0.95 !0.524 bb4:2 %0.45:1.2 %1:0.93 !0.657 a4:4 %0.45:1.23 %1:0.93 !0.493 bb4:2 %0.45:1.2 %1:0.92 !0.705 c5:4 %0.45:1.24 %1:0.92 !0.594 eb5:2 %0.45:1.21 %1:0.92 |
!0.693 d5:4 %0.45:1.25 %1:0.92 !0.488 bb4:2 %0.45:1.21 %1:0.92 !0.624 bb4:4 %0.45:1.25 %1:0.94 !0.571 a4:2 %0.45:1.21 %1:0.93 !0.618 bb4:2 %0.45:1.21 %1:0.93 !0.666 bb4:2 %0.45:1.21 %1:0.92 !0.721 bb4:2 %0.45:1.21 %1:0.92 !0.715 bb4:2 %0.45:1.21 %1:0.92 !0.739 c5:2 %0.45:1.21 %1:0.9 !0.713 c5:2 %0.45:1.21 %1:0.9 |
!0.59 c5:4 %0.45:1.26 %1:0.9 !0.463 bb4:2 %0.45:1.21 %1:0.92 !0.586 bb4:4 %0.45:1.25 %1:0.95 !0.554 a4:2 %0.45:1.21 %1:0.95 !0.613 bb4:2 %0.45:1.21 %1:0.94 !0.677 bb4:2 %0.45:1.21 %1:0.92 !0.743 bb4:2 %0.45:1.21 %1:0.92 !0.741 bb4:2 %0.45:1.21 %1:0.92 !0.772 c5:2 %0.45:1.21 %1:0.89 !0.732 c5:2 %0.45:1.22 %1:0.88 |
!0.665 c5:4 %0.45:1.27 %1:0.84 !0.415 bb4:2 %0.45:1.22 %1:0.88 !0.463 bb4:4 %0.45:1.27 %1:0.85 !0.384 a4:2 %0.45:1.22 %1:0.89 !0.432 bb4:12 %0.22:1.17 %0.45:1.27 %0.72:1.23 %1:0.86 |
!0.306 d4:4 %0.22:1.25 %0.45:1.27 %0.72:1.13 %1:0.91 !0.232 d4:2 %0.45:1.22 %1:0.95 !0.337 eb4:4 %0.45:1.24 %1:0.96 !0.28 eb4:2 %0.45:1.21 %1:0.93 !0.394 eb4:2 %0.45:1.2 %1:0.93 !0.431 d4:2 %0.45:1.2 %1:0.93 !0.403 d4:2 %0.45:1.2 %1:0.93 !0.412 d4:4 %0.45:1.23 %1:0.94 !0.319 d4:2 %0.45:1.2 %1:0.93 |
!0.519 c4:4 %0.45:1.23 %1:0.93 !0.369 eb4:2 %0.45:1.2 %1:0.92 !0.41 c4:4 %0.45:1.23 %1:0.9 !0.37 c#4:2 %0.45:1.2 %1:0.9 !0.432 d4:6 %0.22:1.2 %0.45:1.26 %0.72:1.16 %1:0.91 !0.41 d4:6 %0.22:1.19 %0.45:1.27 %0.72:1.21 %1:0.99 |
!0.524 g4:4 %0.45:1.23 %1:0.97 !0.389 g4:2 %0.45:1.2 %1:0.94 !0.618 g4:4 %0.45:1.23 %1:0.96 !0.557 g4:2 %0.45:1.2 %1:0.94 !0.56 g4:4 %0.45:1.23 %1:0.94 !0.474 g4:2 %0.45:1.2 %1:0.92 !0.647 g4:4 %0.45:1.24 %1:0.89 !0.444 g4:2 %0.45:1.21 %1:0.89 |
!0.619 bb4:6 %0.22:1.22 %0.45:1.25 %0.72:1.08 %1:0.79 !0.429 g4:4 %0.45:1.25 %1:0.85 !0.323 f#4:2 %0.45:1.21 %1:0.89 !0.423 g4:3 %0.45:1.23 %1:0.87 !0.328 d4:1 !0.325 bb3:2 %0.45:1.2 %1:0.91 !0.27 g3:4 %0.45:1.24 %1:0.6 r:2 |
!0.375 f4:4 %0.45:1.24 %1:0.93 !0.269 f4:2 %0.45:1.2 %1:0.92 !0.367 g4:4 %0.45:1.24 %1:0.93 !0.293 g4:2 %0.45:1.2 %1:0.93 !0.355 g4:2 %0.45:1.2 %1:0.93 !0.446 f4:4 %0.45:1.23 %1:0.98 !0.462 f4_:4 %0.45:1.23 %1:0.98 !0.37 f4:2 %0.45:1.2 %1:0.95 |
!0.626 eb4:4 %0.45:1.23 %1:0.95 !0.427 eb4:2 %0.45:1.2 %1:0.93 !0.577 e4:6 %0.22:1.18 %0.45:1.27 %0.72:1.17 %1:0.91 !0.451 f4:2 %0.45:1.2 %1:0.92 !0.563 f4:2 %0.45:1.2 %1:0.91 !0.555 f4:2 %0.45:1.2 %1:0.91 !0.545 f4:4 %0.45:1.24 %1:0.91 !0.446 f4:2 %0.45:1.2 %1:0.91 |
!0.506 d4:4 %0.45:1.24 %1:0.91 !0.346 d4:2 %0.45:1.2 %1:0.92 !0.407 d4:4 %0.45:1.24 %1:0.9 !0.323 d4:2 %0.45:1.21 %1:0.9 !0.465 eb4:4 %0.45:1.25 %1:0.86 !0.281 eb4:2 %0.45:1.21 %1:0.88 !0.338 eb4:4 %0.45:1.25 %1:0.85 !0.259 eb4:2 %0.45:1.21 %1:0.9 |
!0.354 bb4:4 %0.45:1.24 %1:0.92 !0.249 bb4:2 %0.45:1.2 %1:0.94 !0.31 bb4:4 %0.45:1.23 %1:0.95 !0.265 bb4:2 %0.45:1.2 %1:0.93 !0.373 bb4:4 %0.45:1.23 %1:0.95 !0.323 a4:2 %0.45:1.2 %1:0.94 !0.436 bb4:6 %0.22:1.17 %0.45:1.27 %0.72:1.25 %1:1.04 |
!0.552 bb4:4 %0.45:1.23 %1:0.97 !0.386 bb4:2 %0.45:1.2 %1:0.94 !0.506 c5:4 %0.45:1.23 %1:0.95 !0.456 bb4:2 %0.45:1.2 %1:0.93 !0.572 a4:4 %0.45:1.23 %1:0.93 !0.429 bb4:2 %0.45:1.2 %1:0.92 !0.614 c5:4 %0.45:1.24 %1:0.92 !0.518 eb5:2 %0.45:1.21 %1:0.92 |
!0.604 d5:4 %0.45:1.25 %1:0.92 !0.425 bb4:2 %0.45:1.21 %1:0.92 !0.543 bb4:4 %0.45:1.25 %1:0.94 !0.498 a4:2 %0.45:1.21 %1:0.93 !0.538 bb4:2 %0.45:1.21 %1:0.93 !0.58 bb4:2 %0.45:1.21 %1:0.92 !0.628 bb4:2 %0.45:1.21 %1:0.92 !0.623 bb4:2 %0.45:1.21 %1:0.92 !0.644 c5:2 %0.45:1.21 %1:0.9 !0.621 c5:2 %0.45:1.21 %1:0.9 |
!0.513 c5:4 %0.45:1.26 %1:0.9 !0.403 bb4:2 %0.45:1.21 %1:0.92 !0.511 bb4:4 %0.45:1.25 %1:0.95 !0.482 a4:2 %0.45:1.21 %1:0.95 !0.534 bb4:2 %0.45:1.21 %1:0.94 !0.59 bb4:2 %0.45:1.21 %1:0.92 !0.64 bb4:2 %0.45:1.21 %1:0.92 !0.637 bb4:2 %0.45:1.21 %1:0.92 !0.661 c5:2 %0.45:1.21 %1:0.89 !0.621 c5:2 %0.45:1.22 %1:0.88 |
!0.564 c5:4 %0.45:1.27 %1:0.84 !0.347 bb4:2 %0.45:1.22 %1:0.88 !0.385 bb4:4 %0.45:1.27 %1:0.85 !0.312 a4:2 %0.45:1.22 %1:0.89 !0.352 bb4:12 %0.22:1.17 %0.45:1.27 %0.72:1.23 %1:1.23 |
!0.449 b4:4 %0.45:1.23 %1:1.02 !0.421 b4:2 %0.45:1.2 %1:0.96 !0.634 b4:4 %0.45:1.23 %1:0.98 !0.504 b4:2 %0.45:1.2 %1:0.94 !0.652 c5:6 %0.22:1.17 %0.45:1.27 %0.72:1.23 %1:0.99 !0.758 c5:6 %0.22:1.18 %0.45:1.27 %0.72:1.17 %1:0.9 |
!0.837 c#5:4 %0.45:1.24 %1:0.87 !0.538 c#5:2 %0.45:1.21 %1:0.88 !0.645 c#5:4 %0.45:1.25 %1:0.83 !0.381 c#5:2 %0.45:1.21 %1:0.88 !0.443 d5:4 %0.45:1.25 %1:0.87 !0.306 g4:2 %0.45:1.2 %1:0.92 !0.443 a4:4 %0.45:1.24 %1:0.95 !0.367 f#4:2 %0.45:1.2 %1:0.95 |
!0.487 bb4:3 %0.45:1.21 %1:0.96 !0.438 c5:1 !0.472 bb4:2 %0.45:1.2 %1:0.93 !0.518 bb4:4 %0.45:1.23 %1:0.94 !0.415 a4:2 %0.45:1.2 %1:0.93 !0.538 c5:3 %0.45:1.22 %1:0.93 !0.566 d5:1 !0.556 c5:2 %0.45:1.2 %1:0.93 !0.597 c5:4 %0.45:1.24 %1:0.92 !0.46 bb4:2 %0.45:1.2 %1:0.92 |
!0.586 a4:3 %0.45:1.22 %1:0.92 !0.493 bb4:1 !0.536 a4:2 %0.45:1.2 %1:0.92 !0.575 a4:4 %0.45:1.23 %1:0.93 !0.443 g4:2 %0.45:1.2 %1:0.93 !0.573 bb4:3 %0.45:1.22 %1:0.93 !0.599 c5:1 !0.583 bb4:2 %0.45:1.2 %1:0.92 !0.617 bb4:4 %0.45:1.24 %1:0.92 !0.484 a4:2 %0.45:1.2 %1:0.92 |
!0.608 g4:3 %0.45:1.22 %1:0.92 !0.53 a4:1 !0.566 g4:2 %0.45:1.2 %1:0.93 !0.613 g4:4 %0.45:1.24 %1:0.94 !0.484 f4:2 %0.45:1.2 %1:0.94 !0.654 a4:3 %0.45:1.22 %1:0.94 !0.677 bb4:1 !0.676 a4:2 %0.45:1.2 %1:0.93 !0.731 a4:4 %0.45:1.24 %1:0.93 !0.559 g4:2 %0.45:1.2 %1:0.92 |
!0.717 f#4:3 %0.45:1.22 %1:0.92 !0.61 g4:1 !0.662 f#4:2 %0.45:1.2 %1:0.92 !0.701 f#4:4 %0.45:1.24 %1:0.92 !0.599 a4:2 %0.45:1.2 %1:0.92 !0.683 g4:4 %0.45:1.24 %1:0.91 !0.52 g4:2 %0.45:1.2 %1:0.91 !0.695 g4:4 %0.45:1.23 %1:0.9 !0.556 bb4:2 %0.45:1.2 %1:0.9 |
!0.682 a4:4 %0.45:1.23 %1:0.9 !0.525 a4:2 !0.545 a4:4 %0.45:1.23 %1:0.93 !0.478 d4:2 !0.545 d4:4 %0.45:1.23 %1:0.92 !0.434 eb4:2 %0.45:1.2 %1:0.91 !0.568 d4:4 %0.45:1.24 %1:0.88 !0.423 f#4:2 %0.45:1.21 %1:0.89 |
!0.596 g4:4 %0.45:1.24 %1:0.85 !0.476 d5:2 %0.45:1.21 %1:0.88 !0.557 g5:4 %0.45:1.24 %1:0.85 !0.455 f5:2 %0.45:1.2 %1:0.89 !0.441 eb5:4 %0.45:1.25 %1:0.88 !0.322 eb5:2 %0.45:1.2 %1:0.91 !0.371 eb5:4 %0.45:1.25 %1:0.91 !0.288 eb5:2 %0.45:1.21 %1:0.92 |
!0.423 d5:4 %0.45:1.26 %1:0.97 !0.279 d5:2 %0.45:1.21 %1:0.97 !0.433 d5:6 %0.22:1.16 %0.45:1.27 %0.72:1.27 %1:1.2 !0.455 d5:2 %0.45:1.21 %1:0.98 !0.539 c#4:2 %0.45:1.21 %1:0.92 !0.551 e4:2 %0.45:1.21 %1:0.92 !0.598 g4:2 %0.45:1.21 %1:0.92 !0.648 bb4:2 %0.45:1.21 %1:0.88 !0.697 c#5:2 %0.45:1.22 %1:0.87 |
!0.62 d5:4 %0.45:1.27 %1:0.87 !0.373 bb4:2 %0.45:1.21 %1:0.93 !0.485 bb4:4 %0.45:1.26 %1:1.01 !0.439 a4:2 %0.45:1.2 %1:0.99 !0.561 g4:2 %0.45:1.21 %1:0.98 !0.623 c#4:2 %0.45:1.21 %1:0.93 !0.684 e4:2 %0.45:1.21 %1:0.93 !0.748 g4:2 %0.45:1.22 %1:0.93 !0.812 bb4:2 %0.45:1.22 %1:0.88 !0.865 c#5:2 %0.45:1.22 %1:0.87 |
!0.766 d5:4 %0.22:1.27 %0.45:1.27 %0.72:1.11 %1:0.81 !0.39 bb4:2 %0.45:1.23 %1:0.85 !0.398 bb4:4 %0.22:1.27 %0.45:1.27 %0.72:1.08 %1:0.8 !0.264 a4:2 %0.45:1.23 %1:0.88 !0.302 g4:12 %0.22:1.15 %0.45:1.14 %0.72:0.96 %1:1.1 |
!0.389 b4:4 %0.45:1.22 %1:1.04 !0.371 b4:2 %0.45:1.2 %1:0.96 !0.557 b4:4 %0.45:1.23 %1:0.98 !0.444 b4:2 %0.45:1.2 %1:0.94 !0.575 c5:6 %0.22:1.17 %0.45:1.27 %0.72:1.23 %1:0.99 !0.668 c5:6 %0.22:1.18 %0.45:1.27 %0.72:1.17 %1:0.9 |
!0.729 c#5:4 %0.45:1.24 %1:0.87 !0.469 c#5:2 %0.45:1.21 %1:0.88 !0.562 c#5:4 %0.45:1.25 %1:0.83 !0.332 c#5:2 %0.45:1.21 %1:0.88 !0.386 d5:4 %0.45:1.25 %1:0.87 !0.267 g4:2 %0.45:1.2 %1:0.92 !0.386 a4:4 %0.45:1.24 %1:0.95 !0.32 f#4:2 %0.45:1.2 %1:0.95 |
!0.424 bb4:3 %0.45:1.21 %1:0.96 !0.382 c5:1 !0.411 bb4:2 %0.45:1.2 %1:0.93 !0.451 bb4:4 %0.45:1.23 %1:0.94 !0.361 a4:2 %0.45:1.2 %1:0.93 !0.469 c5:3 %0.45:1.22 %1:0.93 !0.493 d5:1 !0.484 c5:2 %0.45:1.2 %1:0.93 !0.52 c5:4 %0.45:1.24 %1:0.92 !0.401 bb4:2 %0.45:1.2 %1:0.92 |
!0.51 a4:3 %0.45:1.22 %1:0.92 !0.43 bb4:1 !0.467 a4:2 %0.45:1.2 %1:0.92 !0.501 a4:4 %0.45:1.23 %1:0.93 !0.386 g4:2 %0.45:1.2 %1:0.93 !0.499 bb4:3 %0.45:1.22 %1:0.93 !0.521 c5:1 !0.507 bb4:2 %0.45:1.2 %1:0.92 !0.537 bb4:4 %0.45:1.24 %1:0.92 !0.422 a4:2 %0.45:1.2 %1:0.92 |
!0.529 g4:3 %0.45:1.22 %1:0.92 !0.461 a4:1 !0.493 g4:2 %0.45:1.2 %1:0.93 !0.534 g4:4 %0.45:1.24 %1:0.94 !0.422 f4:2 %0.45:1.2 %1:0.94 !0.569 a4:3 %0.45:1.22 %1:0.94 !0.589 bb4:1 !0.589 a4:2 %0.45:1.2 %1:0.93 !0.636 a4:4 %0.45:1.24 %1:0.93 !0.487 g4:2 %0.45:1.2 %1:0.92 |
!0.624 f#4:3 %0.45:1.22 %1:0.92 !0.531 g4:1 !0.577 f#4:2 %0.45:1.2 %1:0.92 !0.61 f#4:4 %0.45:1.24 %1:0.92 !0.522 a4:2 %0.45:1.2 %1:0.92 !0.595 g4:4 %0.45:1.24 %1:0.91 !0.453 g4:2 %0.45:1.2 %1:0.91 !0.606 g4:4 %0.45:1.23 %1:0.9 !0.485 bb4:2 %0.45:1.2 %1:0.9 |
!0.594 a4:4 %0.45:1.23 %1:0.9 !0.458 a4:2 !0.475 a4:4 %0.45:1.23 %1:0.93 !0.417 d4:2 !0.474 d4:4 %0.45:1.23 %1:0.92 !0.378 eb4:2 %0.45:1.2 %1:0.91 !0.494 d4:4 %0.45:1.24 %1:0.88 !0.369 f#4:2 %0.45:1.21 %1:0.89 |
!0.519 g4:4 %0.45:1.24 %1:0.85 !0.415 d5:2 %0.45:1.21 %1:0.88 !0.485 g5:4 %0.45:1.24 %1:0.85 !0.396 f5:2 %0.45:1.2 %1:0.89 !0.384 eb5:4 %0.45:1.25 %1:0.88 !0.28 eb5:2 %0.45:1.2 %1:0.91 !0.323 eb5:4 %0.45:1.25 %1:0.91 !0.251 eb5:2 %0.45:1.21 %1:0.92 |
!0.368 d5:4 %0.45:1.26 %1:0.97 !0.243 d5:2 %0.45:1.21 %1:0.97 !0.377 d5:6 %0.22:1.16 %0.45:1.27 %0.72:1.27 %1:1.2 !0.397 d5:2 %0.45:1.21 %1:0.98 !0.47 c#4:2 %0.45:1.21 %1:0.92 !0.48 e4:2 %0.45:1.21 %1:0.92 !0.52 g4:2 %0.45:1.21 %1:0.92 !0.564 bb4:2 %0.45:1.21 %1:0.88 !0.607 c#5:2 %0.45:1.22 %1:0.87 |
!0.54 d5:4 %0.45:1.27 %1:0.87 !0.325 bb4:2 %0.45:1.21 %1:0.93 !0.422 bb4:4 %0.45:1.26 %1:1.01 !0.382 a4:2 %0.45:1.2 %1:0.99 !0.489 g4:2 %0.45:1.21 %1:0.98 !0.543 c#4:2 %0.45:1.21 %1:0.93 !0.598 e4:2 %0.45:1.21 %1:0.93 !0.653 g4:2 %0.45:1.22 %1:0.93 !0.71 bb4:2 %0.45:1.22 %1:0.88 !0.759 c#5:2 %0.45:1.22 %1:0.87 |
!0.671 d5:4 %0.22:1.27 %0.45:1.27 %0.72:1.11 %1:0.81 !0.344 bb4:2 %0.45:1.23 %1:0.85 !0.351 bb4:4 %0.22:1.27 %0.45:1.27 %0.72:1.08 %1:0.8 !0.235 a4:2 %0.45:1.23 %1:0.88 !0.231 g4:12 %0.22:1.15 %0.45:1.14 %0.72:0.89 %1:0.48
`;
const ACC_I_2: string = `
!0.38 bb3:4 %0.22:1.19 %0.45:1.27 %0.72:1.18 %1:0.96 !0.247 bb3:2 %0.45:1.22 %1:0.95 !0.364 c4:4 %0.45:1.24 %1:0.96 !0.297 c4:2 %0.45:1.21 %1:0.93 !0.416 c4:2 %0.45:1.2 %1:0.93 !0.445 bb3:2 %0.45:1.2 %1:0.93 !0.476 a3:2 %0.45:1.2 %1:0.93 !0.456 bb3:4 %0.45:1.23 %1:0.94 !0.314 bb3:2 %0.45:1.2 %1:0.93 |
!0.498 g3:4 %0.45:1.23 %1:0.93 !0.306 g3:2 %0.45:1.2 %1:0.92 !0.424 bb3:4 %0.45:1.23 %1:0.9 !0.272 bb3:2 %0.45:1.2 %1:0.59 r:12 |
!0.507 bb3+d4:4 %0.45:1.23 %1:0.97 !0.375 bb3+d4:2 %0.45:1.2 %1:0.94 !0.595 b3+d4:4 %0.45:1.23 %1:0.96 !0.482 b3+d4:2 %0.45:1.2 %1:0.94 !0.549 c4:4 %0.45:1.23 %1:0.94 !0.426 c4:2 %0.45:1.2 %1:0.92 !0.704 c#4:4 %0.45:1.24 %1:0.89 !0.447 c#4:2 %0.45:1.21 %1:0.89 |
!0.611 d4+g4:6 %0.22:1.22 %0.45:1.25 %0.72:1.08 %1:0.79 !0.409 bb3+d4:4 %0.45:1.25 %1:0.85 !0.314 c4+d4:2 %0.45:1.21 %1:0.89 !0.34 bb3+d4:6 %0.22:1.22 %0.45:1.24 %0.72:1.04 %1:0.57 r:6 |
!0.369 d4:4 %0.45:1.24 %1:0.93 !0.262 d4:2 %0.45:1.2 %1:0.92 !0.351 eb4:4 %0.45:1.24 %1:0.93 !0.281 eb4:2 %0.45:1.2 %1:0.93 !0.341 eb4:2 %0.45:1.2 %1:0.93 !0.438 d4:4 %0.45:1.23 %1:0.98 !0.454 d4_:4 %0.45:1.23 %1:0.98 !0.363 d4:2 %0.45:1.2 %1:0.95 |
!0.589 bb3:4 %0.45:1.23 %1:0.95 !0.427 c4:2 %0.45:1.2 %1:0.93 !0.542 d4:6 %0.22:1.18 %0.45:1.27 %0.72:1.17 %1:0.91 !0.453 bb3+d4:2 %0.45:1.2 %1:0.92 !0.591 a3+c4:2 %0.45:1.2 %1:0.91 !0.557 g3+bb3:2 %0.45:1.2 %1:0.91 !0.572 a3+c4:4 %0.45:1.24 %1:0.91 !0.431 a3+c4:2 %0.45:1.2 %1:0.91 |
!0.501 bb3:4 %0.45:1.24 %1:0.91 !0.343 bb3:2 %0.45:1.2 %1:0.92 !0.403 bb3:4 %0.45:1.24 %1:0.9 !0.321 bb3:2 %0.45:1.21 %1:0.9 !0.415 bb3:4 %0.45:1.25 %1:0.86 !0.275 bb3:2 %0.45:1.21 %1:0.88 !0.331 bb3:4 %0.45:1.25 %1:0.85 !0.255 bb3:2 %0.45:1.21 %1:0.9 |
!0.348 bb3+f4:4 %0.45:1.24 %1:0.92 !0.266 f4:2 %0.45:1.2 %1:0.94 !0.304 f4:4 %0.45:1.23 %1:0.95 !0.259 f4:2 %0.45:1.2 %1:0.93 !0.414 c4+g4:4 %0.45:1.23 %1:0.95 !0.324 c4+f4:2 %0.45:1.2 %1:0.94 !0.466 bb3+f4:6 %0.22:1.17 %0.45:1.27 %0.72:1.25 %1:1.04 |
!0.532 e4:4 %0.45:1.23 %1:0.97 !0.343 e4:2 %0.45:1.2 %1:0.94 !0.432 e4:4 %0.45:1.23 %1:0.95 !0.373 e4:2 %0.45:1.2 %1:0.93 !0.579 f4:4 %0.45:1.23 %1:0.93 !0.485 g4:2 %0.45:1.2 %1:0.92 !0.635 a4:4 %0.45:1.24 %1:0.92 !0.466 f4+a4:2 %0.45:1.21 %1:0.92 |
!0.617 f4+bb4:4 %0.45:1.25 %1:0.92 !0.428 d4+f4:2 %0.45:1.21 %1:0.92 !0.529 c4:4 %0.45:1.25 %1:0.94 !0.533 eb4:2 %0.45:1.21 %1:0.93 !0.504 d4:2 %0.45:1.21 %1:0.93 !0.619 c4+e4:2 %0.45:1.21 %1:0.92 !0.627 d4+f4:2 %0.45:1.21 %1:0.92 !0.65 e4+g4:2 %0.45:1.21 %1:0.92 !0.592 e4+g4:2 %0.45:1.21 %1:0.9 !0.571 e4+g4:2 %0.45:1.21 %1:0.9 |
!0.535 eb4+f4:4 %0.45:1.26 %1:0.9 !0.404 d4+f4:2 %0.45:1.21 %1:0.92 !0.496 c4:4 %0.45:1.25 %1:0.95 !0.517 eb4:2 %0.45:1.21 %1:0.95 !0.502 d4:2 %0.45:1.21 %1:0.94 !0.631 c4+e4:2 %0.45:1.21 %1:0.92 !0.644 d4+f4:2 %0.45:1.21 %1:0.92 !0.67 e4+g4:2 %0.45:1.21 %1:0.92 !0.616 e4+g4:2 %0.45:1.21 %1:0.89 !0.58 e4+g4:2 %0.45:1.22 %1:0.88 |
!0.598 eb4+f4:4 %0.45:1.27 %1:0.84 !0.358 d4+f4:2 %0.45:1.22 %1:0.88 !0.434 c4+f4:4 %0.45:1.27 %1:0.85 !0.31 c4+f4:2 %0.45:1.22 %1:0.89 !0.371 d4+f4:12 %0.22:1.17 %0.45:1.27 %0.72:1.23 %1:0.86 |
!0.265 bb3:4 %0.22:1.25 %0.45:1.27 %0.72:1.13 %1:0.91 !0.2 bb3:2 %0.45:1.22 %1:0.95 !0.297 c4:4 %0.45:1.24 %1:0.96 !0.244 c4:2 %0.45:1.21 %1:0.93 !0.343 c4:2 %0.45:1.2 %1:0.93 !0.367 bb3:2 %0.45:1.2 %1:0.93 !0.398 a3:2 %0.45:1.2 %1:0.93 !0.382 bb3:4 %0.45:1.23 %1:0.94 !0.273 bb3:2 %0.45:1.2 %1:0.93 |
!0.433 g3:4 %0.45:1.23 %1:0.93 !0.266 g3:2 %0.45:1.2 %1:0.92 !0.369 bb3:4 %0.45:1.23 %1:0.9 !0.237 bb3:2 %0.45:1.2 %1:0.59 r:12 |
!0.442 bb3+d4:4 %0.45:1.23 %1:0.97 !0.327 bb3+d4:2 %0.45:1.2 %1:0.94 !0.518 b3+d4:4 %0.45:1.23 %1:0.96 !0.42 b3+d4:2 %0.45:1.2 %1:0.94 !0.479 c4:4 %0.45:1.23 %1:0.94 !0.371 c4:2 %0.45:1.2 %1:0.92 !0.613 c#4:4 %0.45:1.24 %1:0.89 !0.389 c#4:2 %0.45:1.21 %1:0.89 |
!0.532 d4+g4:6 %0.22:1.22 %0.45:1.25 %0.72:1.08 %1:0.79 !0.356 bb3+d4:4 %0.45:1.25 %1:0.85 !0.273 c4+d4:2 %0.45:1.21 %1:0.89 !0.296 bb3+d4:6 %0.22:1.22 %0.45:1.24 %0.72:1.04 %1:0.57 r:6 |
!0.321 d4:4 %0.45:1.24 %1:0.93 !0.228 d4:2 %0.45:1.2 %1:0.92 !0.305 eb4:4 %0.45:1.24 %1:0.93 !0.245 eb4:2 %0.45:1.2 %1:0.93 !0.297 eb4:2 %0.45:1.2 %1:0.93 !0.382 d4:4 %0.45:1.23 %1:0.98 !0.395 d4_:4 %0.45:1.23 %1:0.98 !0.316 d4:2 %0.45:1.2 %1:0.95 |
!0.513 bb3:4 %0.45:1.23 %1:0.95 !0.372 c4:2 %0.45:1.2 %1:0.93 !0.472 d4:6 %0.22:1.18 %0.45:1.27 %0.72:1.17 %1:0.91 !0.395 bb3+d4:2 %0.45:1.2 %1:0.92 !0.514 a3+c4:2 %0.45:1.2 %1:0.91 !0.485 g3+bb3:2 %0.45:1.2 %1:0.91 !0.498 a3+c4:4 %0.45:1.24 %1:0.91 !0.376 a3+c4:2 %0.45:1.2 %1:0.91 |
!0.437 bb3:4 %0.45:1.24 %1:0.91 !0.299 bb3:2 %0.45:1.2 %1:0.92 !0.351 bb3:4 %0.45:1.24 %1:0.9 !0.279 bb3:2 %0.45:1.21 %1:0.9 !0.361 bb3:4 %0.45:1.25 %1:0.86 !0.239 bb3:2 %0.45:1.21 %1:0.88 !0.288 bb3:4 %0.45:1.25 %1:0.85 !0.222 bb3:2 %0.45:1.21 %1:0.9 |
!0.303 bb3+f4:4 %0.45:1.24 %1:0.92 !0.232 f4:2 %0.45:1.2 %1:0.94 !0.265 f4:4 %0.45:1.23 %1:0.95 !0.226 f4:2 %0.45:1.2 %1:0.93 !0.361 c4+g4:4 %0.45:1.23 %1:0.95 !0.282 c4+f4:2 %0.45:1.2 %1:0.94 !0.406 bb3+f4:6 %0.22:1.17 %0.45:1.27 %0.72:1.25 %1:1.04 |
!0.464 e4:4 %0.45:1.23 %1:0.97 !0.299 e4:2 %0.45:1.2 %1:0.94 !0.377 e4:4 %0.45:1.23 %1:0.95 !0.325 e4:2 %0.45:1.2 %1:0.93 !0.505 f4:4 %0.45:1.23 %1:0.93 !0.422 g4:2 %0.45:1.2 %1:0.92 !0.553 a4:4 %0.45:1.24 %1:0.92 !0.406 f4+a4:2 %0.45:1.21 %1:0.92 |
!0.537 f4+bb4:4 %0.45:1.25 %1:0.92 !0.373 d4+f4:2 %0.45:1.21 %1:0.92 !0.461 c4:4 %0.45:1.25 %1:0.94 !0.464 eb4:2 %0.45:1.21 %1:0.93 !0.439 d4:2 %0.45:1.21 %1:0.93 !0.539 c4+e4:2 %0.45:1.21 %1:0.92 !0.546 d4+f4:2 %0.45:1.21 %1:0.92 !0.566 e4+g4:2 %0.45:1.21 %1:0.92 !0.516 e4+g4:2 %0.45:1.21 %1:0.9 !0.497 e4+g4:2 %0.45:1.21 %1:0.9 |
!0.466 eb4+f4:4 %0.45:1.26 %1:0.9 !0.352 d4+f4:2 %0.45:1.21 %1:0.92 !0.432 c4:4 %0.45:1.25 %1:0.95 !0.45 eb4:2 %0.45:1.21 %1:0.95 !0.437 d4:2 %0.45:1.21 %1:0.94 !0.55 c4+e4:2 %0.45:1.21 %1:0.92 !0.555 d4+f4:2 %0.45:1.21 %1:0.92 !0.577 e4+g4:2 %0.45:1.21 %1:0.92 !0.527 e4+g4:2 %0.45:1.21 %1:0.89 !0.493 e4+g4:2 %0.45:1.22 %1:0.88 |
!0.507 eb4+f4:4 %0.45:1.27 %1:0.84 !0.3 d4+f4:2 %0.45:1.22 %1:0.88 !0.362 c4+f4:4 %0.45:1.27 %1:0.85 !0.254 c4+f4:2 %0.45:1.22 %1:0.89 !0.304 d4+f4:12 %0.22:1.17 %0.45:1.27 %0.72:1.23 %1:1.23 |
!0.39 d4+g4:4 %0.45:1.23 %1:1.02 !0.367 d4+g4:2 %0.45:1.2 %1:0.96 !0.553 d4+g4:4 %0.45:1.23 %1:0.98 !0.434 d4+g4:2 %0.45:1.2 %1:0.94 !0.551 c4+g4:6 %0.22:1.17 %0.45:1.27 %0.72:1.23 %1:0.99 !0.698 e4+g4:6 %0.22:1.18 %0.45:1.27 %0.72:1.17 %1:0.9 |
!0.73 e4+a4:4 %0.45:1.24 %1:0.87 !0.468 e4+a4:2 %0.45:1.21 %1:0.88 !0.561 e4+a4:4 %0.45:1.25 %1:0.83 !0.361 g4+a4:2 %0.45:1.21 %1:0.88 !0.326 f#4+a4:4 %0.45:1.25 %1:0.57 r:8 |
!0.405 d4:6 %0.22:1.17 %0.45:1.27 %0.72:1.23 %1:0.99 !0.427 d4:6 %0.22:1.18 %0.45:1.27 %0.72:1.2 %1:0.96 !0.343 e4+g4:2 %0.45:1.2 %1:0.61 r:10 |
!0.5 c4:12 %0.22:1.19 %0.45:1.27 %0.72:1.21 %1:0.97 !0.384 d4+f4:2 %0.45:1.2 %1:0.6 r:10 |
!0.528 bb3:12 %0.22:1.19 %0.45:1.27 %0.72:1.24 %1:1.02 !0.422 c4+eb4:2 %0.45:1.2 %1:0.61 r:10 |
!0.586 a3:6 %0.22:1.19 %0.45:1.27 %0.72:1.18 %1:0.92 !0.567 a3:4 %0.45:1.24 %1:0.92 !0.5 c4+d4:2 %0.45:1.2 %1:0.92 !0.594 bb3+d4:4 %0.45:1.24 %1:0.91 !0.452 bb3+d4:2 %0.45:1.2 %1:0.91 !0.604 bb3+d4:4 %0.45:1.23 %1:0.9 !0.472 c#4+e4:2 %0.45:1.2 %1:0.9 |
!0.615 d4+f#4:4 %0.45:1.23 %1:0.9 !0.47 d4+f#4:2 !0.488 d4+f#4:4 %0.45:1.23 %1:0.93 !0.475 c4:2 !0.513 bb3:4 %0.45:1.23 %1:0.92 !0.335 bb3:2 %0.45:1.2 %1:0.91 !0.45 bb3:4 %0.45:1.24 %1:0.88 !0.348 c4:2 %0.45:1.21 %1:0.89 |
!0.502 d4:4 %0.45:1.24 %1:0.85 !0.384 g4:2 %0.45:1.21 %1:0.88 !0.472 g4+d5:4 %0.45:1.24 %1:0.85 !0.333 g4+d5:2 %0.45:1.2 %1:0.89 !0.382 g4+c5:4 %0.45:1.25 %1:0.88 !0.28 g4+c5:2 %0.45:1.2 %1:0.91 !0.323 g4+c5:4 %0.45:1.25 %1:0.91 !0.239 g4+bb4:2 %0.45:1.21 %1:0.92 |
!0.33 g4+bb4:4 %0.45:1.26 %1:0.97 !0.237 g4+bb4:2 %0.45:1.21 %1:0.97 !0.388 g4+a4:4 %0.45:1.25 %1:1.04 !0.377 f#4+a4:2 %0.45:1.2 %1:0.99 !0.359 g4:2 %0.45:1.21 %1:0.64 r:10 |
!0.505 d4+a4:4 %0.45:1.27 %1:0.87 !0.323 d4+g4:2 %0.45:1.21 %1:0.93 !0.42 d4+g4:4 %0.45:1.26 %1:1.01 !0.38 c4+f#4:2 %0.45:1.2 %1:0.99 !0.393 bb3:2 %0.45:1.21 %1:0.64 r:10 |
!0.639 d4+a4:4 %0.22:1.27 %0.45:1.27 %0.72:1.11 %1:0.81 !0.341 d4+g4:2 %0.45:1.23 %1:0.85 !0.348 d4+g4:4 %0.22:1.27 %0.45:1.27 %0.72:1.08 %1:0.8 !0.231 c4+f#4:2 %0.45:1.23 %1:0.88 !0.252 bb3+d4:12 %0.22:1.15 %0.45:1.14 %0.72:0.96 %1:1.1 |
!0.334 d4+g4:4 %0.45:1.22 %1:1.04 !0.32 d4+g4:2 %0.45:1.2 %1:0.96 !0.482 d4+g4:4 %0.45:1.23 %1:0.98 !0.381 d4+g4:2 %0.45:1.2 %1:0.94 !0.483 c4+g4:6 %0.22:1.17 %0.45:1.27 %0.72:1.23 %1:0.99 !0.616 e4+g4:6 %0.22:1.18 %0.45:1.27 %0.72:1.17 %1:0.9 |
!0.635 e4+a4:4 %0.45:1.24 %1:0.87 !0.408 e4+a4:2 %0.45:1.21 %1:0.88 !0.489 e4+a4:4 %0.45:1.25 %1:0.83 !0.315 g4+a4:2 %0.45:1.21 %1:0.88 !0.284 f#4+a4:4 %0.45:1.25 %1:0.57 r:8 |
!0.353 d4:6 %0.22:1.17 %0.45:1.27 %0.72:1.23 %1:0.99 !0.372 d4:6 %0.22:1.18 %0.45:1.27 %0.72:1.2 %1:0.96 !0.299 e4+g4:2 %0.45:1.2 %1:0.61 r:10 |
!0.435 c4:12 %0.22:1.19 %0.45:1.27 %0.72:1.21 %1:0.97 !0.334 d4+f4:2 %0.45:1.2 %1:0.6 r:10 |
!0.459 bb3:12 %0.22:1.19 %0.45:1.27 %0.72:1.24 %1:1.02 !0.367 c4+eb4:2 %0.45:1.2 %1:0.61 r:10 |
!0.511 a3:6 %0.22:1.19 %0.45:1.27 %0.72:1.18 %1:0.92 !0.494 a3:4 %0.45:1.24 %1:0.92 !0.436 c4+d4:2 %0.45:1.2 %1:0.92 !0.518 bb3+d4:4 %0.45:1.24 %1:0.91 !0.394 bb3+d4:2 %0.45:1.2 %1:0.91 !0.526 bb3+d4:4 %0.45:1.23 %1:0.9 !0.411 c#4+e4:2 %0.45:1.2 %1:0.9 |
!0.536 d4+f#4:4 %0.45:1.23 %1:0.9 !0.41 d4+f#4:2 !0.425 d4+f#4:4 %0.45:1.23 %1:0.93 !0.414 c4:2 !0.447 bb3:4 %0.45:1.23 %1:0.92 !0.292 bb3:2 %0.45:1.2 %1:0.91 !0.392 bb3:4 %0.45:1.24 %1:0.88 !0.303 c4:2 %0.45:1.21 %1:0.89 |
!0.437 d4:4 %0.45:1.24 %1:0.85 !0.335 g4:2 %0.45:1.21 %1:0.88 !0.411 g4+d5:4 %0.45:1.24 %1:0.85 !0.29 g4+d5:2 %0.45:1.2 %1:0.89 !0.333 g4+c5:4 %0.45:1.25 %1:0.88 !0.244 g4+c5:2 %0.45:1.2 %1:0.91 !0.281 g4+c5:4 %0.45:1.25 %1:0.91 !0.208 g4+bb4:2 %0.45:1.21 %1:0.92 |
!0.288 g4+bb4:4 %0.45:1.26 %1:0.97 !0.206 g4+bb4:2 %0.45:1.21 %1:0.97 !0.338 g4+a4:4 %0.45:1.25 %1:1.04 !0.329 f#4+a4:2 %0.45:1.2 %1:0.99 !0.313 g4:2 %0.45:1.21 %1:0.64 r:10 |
!0.439 d4+a4:4 %0.45:1.27 %1:0.87 !0.281 d4+g4:2 %0.45:1.21 %1:0.93 !0.366 d4+g4:4 %0.45:1.26 %1:1.01 !0.331 c4+f#4:2 %0.45:1.2 %1:0.99 !0.342 bb3:2 %0.45:1.21 %1:0.64 r:10 |
!0.561 d4+a4:4 %0.22:1.27 %0.45:1.27 %0.72:1.11 %1:0.81 !0.301 d4+g4:2 %0.45:1.23 %1:0.85 !0.307 d4+g4:4 %0.22:1.27 %0.45:1.27 %0.72:1.08 %1:0.8 !0.205 c4+f#4:2 %0.45:1.23 %1:0.88 !0.194 bb3+d4:12 %0.22:1.15 %0.45:1.14 %0.72:0.89 %1:0.48
`;
const ACC_I_3: string = `
!0.615 g2:12 %0.22:1.19 %0.45:1.27 %0.72:1.27 %1:1.18 !0.544 g2:6 %0.22:1.18 %0.45:1.27 %0.72:1.2 %1:0.96 !0.679 g2:4 %0.45:1.23 %1:0.94 !0.714 g3:2 %0.45:1.2 %1:0.93 |
!1.027 eb3:3 %0.45:1.21 %1:0.94 !0.842 d3:1 !0.767 c3:2 %0.45:1.2 %1:0.92 !0.883 g3:4 %0.45:1.23 %1:0.9 !0.541 g2:2 %0.45:1.2 %1:0.9 !0.695 c3:6 %0.22:1.2 %0.45:1.26 %0.72:1.16 %1:0.91 !0.829 d3:4 %0.45:1.24 %1:0.95 !0.683 c3:2 %0.45:1.2 %1:0.94 |
!0.78 bb2:3 %0.45:1.22 %1:0.95 !0.652 a2:1 !0.718 g2:2 %0.45:1.2 %1:0.94 !1.103 f3:4 %0.45:1.23 %1:0.96 !0.91 f3:2 %0.45:1.2 %1:0.94 !1.041 eb3:6 %0.22:1.17 %0.45:1.27 %0.72:1.2 %1:0.94 !1.13 eb3:4 %0.45:1.24 %1:0.89 !0.784 eb3:2 %0.45:1.21 %1:0.89 |
!1.007 d3:4 %0.45:1.25 %1:0.86 !0.778 g3:2 %0.45:1.21 %1:0.88 !0.753 d3:4 %0.45:1.25 %1:0.85 !0.456 d2:2 %0.45:1.21 %1:0.89 !0.531 g2:6 %0.22:1.22 %0.45:1.24 %0.72:1.04 %1:0.57 r:6 |
!0.605 bb2:6 %0.22:1.18 %0.45:1.27 %0.72:1.19 %1:0.94 !0.516 bb2:6 %0.22:1.19 %0.45:1.27 %0.72:1.2 %1:0.95 !0.554 bb2:4 %0.45:1.24 %1:0.96 !0.652 c3:2 %0.45:1.2 %1:0.95 !0.88 d3:4 %0.45:1.23 %1:0.98 !0.619 bb2:2 %0.45:1.2 %1:0.95 |
!1.225 g3:4 %0.45:1.23 %1:0.95 !0.872 a3:2 %0.45:1.2 %1:0.93 !1.079 bb3:4 %0.45:1.23 %1:0.92 !0.686 bb2:2 %0.45:1.2 %1:0.92 !0.944 f3:6 %0.22:1.19 %0.45:1.26 %0.72:1.15 %1:0.9 !0.827 f2:6 %0.22:1.19 %0.45:1.26 %0.72:1.15 %1:0.89 |
!0.959 f3:4 %0.45:1.24 %1:0.91 !0.662 f3:2 %0.45:1.2 %1:0.92 !0.777 f3:4 %0.45:1.24 %1:0.9 !0.628 f3:2 %0.45:1.21 %1:0.9 !0.93 g3:3 %0.45:1.23 %1:0.89 !0.848 a3:1 !0.74 g3:2 %0.45:1.21 %1:0.88 !0.689 g3:4 %0.45:1.25 %1:0.85 !0.444 g2:2 %0.45:1.21 %1:0.9 |
!0.566 d3:4 %0.45:1.24 %1:0.92 !0.393 d3:2 %0.45:1.2 %1:0.94 !0.488 d3:4 %0.45:1.23 %1:0.95 !0.431 d3:2 %0.45:1.2 %1:0.93 !0.673 eb3:3 %0.45:1.22 %1:0.94 !0.654 f3:1 !0.611 eb3:2 %0.45:1.2 %1:0.94 !0.679 eb3:4 %0.45:1.23 %1:0.97 !0.652 d3:2 %0.45:1.2 %1:0.95 |
!0.884 c3:4 %0.45:1.23 %1:0.97 !0.577 c3:2 %0.45:1.2 %1:0.94 !0.727 c3:4 %0.45:1.23 %1:0.95 !0.631 c3:2 %0.45:1.2 %1:0.93 !1.071 f3:6 %0.22:1.18 %0.45:1.27 %0.72:1.18 %1:0.93 !0.848 f2:4 %0.45:1.24 %1:0.92 !0.792 f3:2 %0.45:1.21 %1:0.92 |
!1.135 bb3:4 %0.45:1.25 %1:0.92 !0.798 bb3:2 %0.45:1.21 %1:0.92 !1.089 f3:4 %0.45:1.25 %1:0.94 !0.865 f3:2 %0.45:1.21 %1:0.93 !1.047 g3:4 %0.45:1.25 %1:0.93 !0.877 c3:2 %0.45:1.21 %1:0.92 !0.949 c3:4 %0.45:1.25 %1:0.9 !0.796 bb2:2 %0.45:1.21 %1:0.9 |
!0.833 a2:4 %0.45:1.26 %1:0.9 !0.647 bb2:2 %0.45:1.21 %1:0.92 !1.041 f3:4 %0.45:1.25 %1:0.95 !0.855 f3:2 %0.45:1.21 %1:0.95 !1.071 g3:4 %0.45:1.25 %1:0.94 !0.938 c3:2 %0.45:1.21 %1:0.92 !1.022 c3:4 %0.45:1.26 %1:0.88 !0.847 bb2:2 %0.45:1.22 %1:0.88 |
!0.976 a2:4 %0.45:1.27 %1:0.84 !0.598 bb2:2 %0.45:1.22 %1:0.88 !0.834 f3:4 %0.45:1.27 %1:0.85 !0.491 f2:2 %0.45:1.22 %1:0.89 !0.608 bb2:12 %0.22:1.17 %0.45:1.27 %0.72:1.23 %1:0.86 |
!0.552 g2:12 %0.22:1.16 %0.45:1.27 %0.72:1.27 %1:1.13 !0.473 g2:6 %0.22:1.18 %0.45:1.27 %0.72:1.2 %1:0.96 !0.595 g2:4 %0.45:1.23 %1:0.94 !0.622 g3:2 %0.45:1.2 %1:0.93 |
!0.894 eb3:3 %0.45:1.21 %1:0.94 !0.733 d3:1 !0.668 c3:2 %0.45:1.2 %1:0.92 !0.769 g3:4 %0.45:1.23 %1:0.9 !0.472 g2:2 %0.45:1.2 %1:0.9 !0.605 c3:6 %0.22:1.2 %0.45:1.26 %0.72:1.16 %1:0.91 !0.722 d3:4 %0.45:1.24 %1:0.95 !0.595 c3:2 %0.45:1.2 %1:0.94 |
!0.679 bb2:3 %0.45:1.22 %1:0.95 !0.568 a2:1 !0.625 g2:2 %0.45:1.2 %1:0.94 !0.96 f3:4 %0.45:1.23 %1:0.96 !0.793 f3:2 %0.45:1.2 %1:0.94 !0.906 eb3:6 %0.22:1.17 %0.45:1.27 %0.72:1.2 %1:0.94 !0.984 eb3:4 %0.45:1.24 %1:0.89 !0.683 eb3:2 %0.45:1.21 %1:0.89 |
!0.877 d3:4 %0.45:1.25 %1:0.86 !0.678 g3:2 %0.45:1.21 %1:0.88 !0.656 d3:4 %0.45:1.25 %1:0.85 !0.397 d2:2 %0.45:1.21 %1:0.89 !0.463 g2:6 %0.22:1.22 %0.45:1.24 %0.72:1.04 %1:0.57 r:6 |
!0.527 bb2:6 %0.22:1.18 %0.45:1.27 %0.72:1.19 %1:0.94 !0.45 bb2:6 %0.22:1.19 %0.45:1.27 %0.72:1.2 %1:0.95 !0.483 bb2:4 %0.45:1.24 %1:0.96 !0.568 c3:2 %0.45:1.2 %1:0.95 !0.767 d3:4 %0.45:1.23 %1:0.98 !0.539 bb2:2 %0.45:1.2 %1:0.95 |
!1.067 g3:4 %0.45:1.23 %1:0.95 !0.76 a3:2 %0.45:1.2 %1:0.93 !0.94 bb3:4 %0.45:1.23 %1:0.92 !0.597 bb2:2 %0.45:1.2 %1:0.92 !0.823 f3:6 %0.22:1.19 %0.45:1.26 %0.72:1.15 %1:0.9 !0.72 f2:6 %0.22:1.19 %0.45:1.26 %0.72:1.15 %1:0.89 |
!0.835 f3:4 %0.45:1.24 %1:0.91 !0.576 f3:2 %0.45:1.2 %1:0.92 !0.677 f3:4 %0.45:1.24 %1:0.9 !0.547 f3:2 %0.45:1.21 %1:0.9 !0.81 g3:3 %0.45:1.23 %1:0.89 !0.738 a3:1 !0.645 g3:2 %0.45:1.21 %1:0.88 !0.6 g3:4 %0.45:1.25 %1:0.85 !0.387 g2:2 %0.45:1.21 %1:0.9 |
!0.493 d3:4 %0.45:1.24 %1:0.92 !0.342 d3:2 %0.45:1.2 %1:0.94 !0.425 d3:4 %0.45:1.23 %1:0.95 !0.376 d3:2 %0.45:1.2 %1:0.93 !0.586 eb3:3 %0.45:1.22 %1:0.94 !0.569 f3:1 !0.532 eb3:2 %0.45:1.2 %1:0.94 !0.592 eb3:4 %0.45:1.23 %1:0.97 !0.568 d3:2 %0.45:1.2 %1:0.95 |
!0.77 c3:4 %0.45:1.23 %1:0.97 !0.503 c3:2 %0.45:1.2 %1:0.94 !0.633 c3:4 %0.45:1.23 %1:0.95 !0.549 c3:2 %0.45:1.2 %1:0.93 !0.933 f3:6 %0.22:1.18 %0.45:1.27 %0.72:1.18 %1:0.93 !0.739 f2:4 %0.45:1.24 %1:0.92 !0.69 f3:2 %0.45:1.21 %1:0.92 |
!0.989 bb3:4 %0.45:1.25 %1:0.92 !0.695 bb3:2 %0.45:1.21 %1:0.92 !0.948 f3:4 %0.45:1.25 %1:0.94 !0.753 f3:2 %0.45:1.21 %1:0.93 !0.912 g3:4 %0.45:1.25 %1:0.93 !0.764 c3:2 %0.45:1.21 %1:0.92 !0.827 c3:4 %0.45:1.25 %1:0.9 !0.693 bb2:2 %0.45:1.21 %1:0.9 |
!0.725 a2:4 %0.45:1.26 %1:0.9 !0.564 bb2:2 %0.45:1.21 %1:0.92 !0.906 f3:4 %0.45:1.25 %1:0.95 !0.745 f3:2 %0.45:1.21 %1:0.95 !0.932 g3:4 %0.45:1.25 %1:0.94 !0.794 c3:2 %0.45:1.21 %1:0.92 !0.865 c3:4 %0.45:1.26 %1:0.88 !0.708 bb2:2 %0.45:1.22 %1:0.88 |
!0.815 a2:4 %0.45:1.27 %1:0.84 !0.493 bb2:2 %0.45:1.22 %1:0.88 !0.693 f3:4 %0.45:1.27 %1:0.85 !0.401 f2:2 %0.45:1.22 %1:0.89 !0.497 bb2:12 %0.22:1.17 %0.45:1.27 %0.72:1.23 %1:1.23 |
!0.666 f3:6 %0.22:1.14 %0.45:1.27 %0.72:1.27 %1:1.1 !0.945 f3:6 %0.22:1.17 %0.45:1.27 %0.72:1.26 %1:1.03 !0.807 eb3:3 %0.45:1.22 %1:0.95 !0.886 d3:1 !0.949 c3:2 %0.45:1.2 %1:0.94 !1.047 c3:4 %0.45:1.24 %1:0.92 !0.973 eb3:2 %0.45:1.21 %1:0.91 |
!1.169 g3:6 %0.22:1.2 %0.45:1.26 %0.72:1.09 %1:0.79 !0.902 g3:4 %0.45:1.25 %1:0.83 !0.554 c#3:2 %0.45:1.21 %1:0.88 !0.595 d3:4 %0.45:1.25 %1:0.87 !0.502 e3:2 %0.45:1.2 %1:0.92 !0.724 f#3:4 %0.45:1.24 %1:0.95 !0.584 d3:2 %0.45:1.2 %1:0.95 |
!0.785 g3:3 %0.45:1.21 %1:0.96 !0.695 a3:1 !0.754 g3:2 %0.45:1.2 %1:0.93 !0.827 g3:4 %0.45:1.23 %1:0.94 !0.65 f3:2 %0.45:1.2 %1:0.93 !0.652 eb3:6 %0.22:1.18 %0.45:1.27 %0.72:1.1 %1:0.62 r:6 |
!0.899 f3:3 %0.45:1.22 %1:0.92 !0.775 g3:1 !0.833 f3:2 %0.45:1.2 %1:0.92 !0.893 f3:4 %0.45:1.23 %1:0.93 !0.692 eb3:2 %0.45:1.2 %1:0.93 !0.707 d3:6 %0.22:1.18 %0.45:1.27 %0.72:1.09 %1:0.6 r:6 |
!0.949 eb3:3 %0.45:1.22 %1:0.92 !0.817 f3:1 !0.867 eb3:2 %0.45:1.2 %1:0.93 !0.939 eb3:4 %0.45:1.24 %1:0.94 !0.773 d3:2 %0.45:1.2 %1:0.94 !0.791 c3:6 %0.22:1.18 %0.45:1.27 %0.72:1.12 %1:0.63 r:6 |
!1.159 d3:3 %0.45:1.22 %1:0.92 !0.981 eb3:1 !1.067 d3:2 %0.45:1.2 %1:0.92 !1.129 d3:4 %0.45:1.24 %1:0.92 !0.982 f#3:2 %0.45:1.2 %1:0.92 !1.192 g3:4 %0.45:1.24 %1:0.91 !0.773 g2:2 %0.45:1.2 %1:0.91 !0.952 g2:4 %0.45:1.23 %1:0.9 !0.931 g3:2 %0.45:1.2 %1:0.9 |
!1.07 d3:4 %0.45:1.23 %1:0.9 !0.693 d2:2 !0.661 d2:4 %0.45:1.23 %1:0.93 !0.762 f#2:2 !0.969 g2:4 %0.45:1.23 %1:0.92 !0.649 g2:2 %0.45:1.2 %1:0.91 !0.872 g2:4 %0.45:1.24 %1:0.88 !0.686 a2:2 %0.45:1.21 %1:0.89 |
!0.963 bb2:4 %0.45:1.24 %1:0.85 !0.604 bb2:2 %0.45:1.21 %1:0.88 !0.644 bb2:4 %0.45:1.24 %1:0.85 !0.545 b2:2 %0.45:1.2 %1:0.89 !0.612 c3:4 %0.45:1.25 %1:0.88 !0.436 c3:2 %0.45:1.2 %1:0.91 !0.502 c3:4 %0.45:1.25 %1:0.91 !0.396 c#3:2 %0.45:1.21 %1:0.92 |
!0.609 d3:4 %0.45:1.26 %1:0.97 !0.483 g3:2 %0.45:1.21 %1:0.97 !0.671 d3:4 %0.45:1.25 %1:1.04 !0.6 d3:2 %0.45:1.2 %1:0.99 !0.679 e3:2 %0.45:1.21 %1:0.64 r:2 !1.057 g3:2 %0.45:1.21 %1:0.92 !0.98 g3:4 %0.45:1.26 %1:0.88 !0.752 g3:2 %0.45:1.22 %1:0.87 |
!0.905 f#3:4 %0.45:1.27 %1:0.87 !0.613 g3:2 %0.45:1.21 %1:0.93 !0.779 d3:4 %0.45:1.26 %1:1.01 !0.604 d3:2 %0.45:1.2 %1:0.99 !0.788 e3:2 %0.45:1.21 %1:0.64 r:2 !1.261 g3:2 %0.45:1.21 %1:0.93 !1.19 g3:4 %0.22:1.17 %0.45:1.27 %0.72:1.18 %1:0.88 !0.922 g3:2 %0.45:1.22 %1:0.87 |
!1.11 f#3:4 %0.22:1.27 %0.45:1.27 %0.72:1.11 %1:0.81 !0.639 g3:2 %0.45:1.23 %1:0.85 !0.638 d3:4 %0.22:1.27 %0.45:1.27 %0.72:1.08 %1:0.8 !0.331 d2:2 %0.45:1.23 %1:0.88 !0.407 g2:12 %0.22:1.15 %0.45:1.14 %0.72:0.96 %1:1.1 |
!0.558 f3:6 %0.22:1.12 %0.45:1.27 %0.72:1.27 %1:1.13 !0.818 f3:6 %0.22:1.17 %0.45:1.27 %0.72:1.26 %1:1.03 !0.711 eb3:3 %0.45:1.22 %1:0.95 !0.783 d3:1 !0.839 c3:2 %0.45:1.2 %1:0.94 !0.926 c3:4 %0.45:1.24 %1:0.92 !0.848 eb3:2 %0.45:1.21 %1:0.91 |
!1.018 g3:6 %0.22:1.2 %0.45:1.26 %0.72:1.09 %1:0.79 !0.786 g3:4 %0.45:1.25 %1:0.83 !0.483 c#3:2 %0.45:1.21 %1:0.88 !0.518 d3:4 %0.45:1.25 %1:0.87 !0.437 e3:2 %0.45:1.2 %1:0.92 !0.631 f#3:4 %0.45:1.24 %1:0.95 !0.508 d3:2 %0.45:1.2 %1:0.95 |
!0.684 g3:3 %0.45:1.21 %1:0.96 !0.605 a3:1 !0.657 g3:2 %0.45:1.2 %1:0.93 !0.72 g3:4 %0.45:1.23 %1:0.94 !0.566 f3:2 %0.45:1.2 %1:0.93 !0.568 eb3:6 %0.22:1.18 %0.45:1.27 %0.72:1.1 %1:0.62 r:6 |
!0.783 f3:3 %0.45:1.22 %1:0.92 !0.675 g3:1 !0.725 f3:2 %0.45:1.2 %1:0.92 !0.778 f3:4 %0.45:1.23 %1:0.93 !0.603 eb3:2 %0.45:1.2 %1:0.93 !0.616 d3:6 %0.22:1.18 %0.45:1.27 %0.72:1.09 %1:0.6 r:6 |
!0.826 eb3:3 %0.45:1.22 %1:0.92 !0.712 f3:1 !0.756 eb3:2 %0.45:1.2 %1:0.93 !0.818 eb3:4 %0.45:1.24 %1:0.94 !0.673 d3:2 %0.45:1.2 %1:0.94 !0.689 c3:6 %0.22:1.18 %0.45:1.27 %0.72:1.12 %1:0.63 r:6 |
!1.009 d3:3 %0.45:1.22 %1:0.92 !0.854 eb3:1 !0.929 d3:2 %0.45:1.2 %1:0.92 !0.983 d3:4 %0.45:1.24 %1:0.92 !0.856 f#3:2 %0.45:1.2 %1:0.92 !1.038 g3:4 %0.45:1.24 %1:0.91 !0.674 g2:2 %0.45:1.2 %1:0.91 !0.829 g2:4 %0.45:1.23 %1:0.9 !0.811 g3:2 %0.45:1.2 %1:0.9 |
!0.932 d3:4 %0.45:1.23 %1:0.9 !0.603 d2:2 !0.576 d2:4 %0.45:1.23 %1:0.93 !0.664 f#2:2 !0.844 g2:4 %0.45:1.23 %1:0.92 !0.566 g2:2 %0.45:1.2 %1:0.91 !0.76 g2:4 %0.45:1.24 %1:0.88 !0.597 a2:2 %0.45:1.21 %1:0.89 |
!0.839 bb2:4 %0.45:1.24 %1:0.85 !0.526 bb2:2 %0.45:1.21 %1:0.88 !0.561 bb2:4 %0.45:1.24 %1:0.85 !0.475 b2:2 %0.45:1.2 %1:0.89 !0.533 c3:4 %0.45:1.25 %1:0.88 !0.379 c3:2 %0.45:1.2 %1:0.91 !0.438 c3:4 %0.45:1.25 %1:0.91 !0.345 c#3:2 %0.45:1.21 %1:0.92 |
!0.53 d3:4 %0.45:1.26 %1:0.97 !0.421 g3:2 %0.45:1.21 %1:0.97 !0.584 d3:4 %0.45:1.25 %1:1.04 !0.522 d3:2 %0.45:1.2 %1:0.99 !0.591 e3:2 %0.45:1.21 %1:0.64 r:2 !0.92 g3:2 %0.45:1.21 %1:0.92 !0.854 g3:4 %0.45:1.26 %1:0.88 !0.655 g3:2 %0.45:1.22 %1:0.87 |
!0.788 f#3:4 %0.45:1.27 %1:0.87 !0.534 g3:2 %0.45:1.21 %1:0.93 !0.678 d3:4 %0.45:1.26 %1:1.01 !0.526 d3:2 %0.45:1.2 %1:0.99 !0.687 e3:2 %0.45:1.21 %1:0.64 r:2 !1.104 g3:2 %0.45:1.21 %1:0.93 !1.041 g3:4 %0.22:1.17 %0.45:1.27 %0.72:1.18 %1:0.88 !0.81 g3:2 %0.45:1.22 %1:0.87 |
!0.976 f#3:4 %0.22:1.27 %0.45:1.27 %0.72:1.11 %1:0.81 !0.564 g3:2 %0.45:1.23 %1:0.85 !0.563 d3:4 %0.22:1.27 %0.45:1.27 %0.72:1.08 %1:0.8 !0.288 d2:2 %0.45:1.23 %1:0.88 !0.31 g2:12 %0.22:1.15 %0.45:1.14 %0.72:0.89 %1:0.48
`;
const ACC_II_1: string = `
r:2 |
r:8 |
r:2 !0.558 g4:2 !0.53 g4:2 !0.536 g4:2 |
!0.662 d5:4 %0.45:1.2 %1:0.94 !0.547 a4:4 %0.45:1.2 %1:0.92 |
!0.563 g4:4 r:4 |
r:8 |
r:2 !0.625 bb4:2 !0.567 bb4:2 !0.632 c5:2 |
!0.707 d5:4 !0.592 c5:4 |
!0.494 bb4:4 r:4 |
!0.511 bb4:2 !0.417 bb4:2 !0.415 bb4:2 !0.476 c5:2 |
!0.423 c5:4 r:4 |
!0.52 g4:2 !0.45 g4:2 !0.458 g4:2 !0.529 a4:2 |
!0.469 a4:4 r:4 |
!0.513 eb4:2 !0.425 eb4:2 !0.42 eb4:2 !0.471 f4:2 |
!0.403 f4:4 r:2 !0.459 f4:2 |
!0.537 e4:2 !0.457 f4:2 !0.477 g4:2 !0.528 c5:2 |
!0.545 a4:2 !0.475 g4:2 !0.455 f4:2 !0.48 g4:2 |
!0.564 f#4:2 !0.484 g4:2 !0.511 a4:2 !0.574 d5:2 |
!0.586 bb4:2 !0.574 a4:2 !0.515 g4:2 !0.565 bb4:2 |
!0.675 a4:2 !0.587 bb4:2 !0.623 c5:2 !0.697 f5:2 |
!0.732 d5:2 !0.645 c5:2 !0.62 bb4:2 !0.684 b4:2 |
!0.602 c5:4 r:2 !0.695 c#5:2 |
!0.61 d5:4 r:2 !0.559 bb4:2 |
!0.62 c5:4 !0.511 bb4:4 |
!0.525 c5:2 !0.535 d5:2 !0.485 bb4:2 !0.642 g5:2 |
!0.638 f#5:2 !0.536 d5:2 !0.496 bb4:2 !0.513 g4:2 |
!0.443 f#4:2 r:2 !0.596 d5:4 |
!0.464 c5:2 r:2 !0.677 e5:4 |
!0.532 d5:2 r:2 !0.7 d5:2 !0.652 d5:2 |
!0.733 d5:4 !0.652 d5:4 |
!0.601 c#5:2 !0.735 a5:2 !0.642 f5:2 !0.699 d6:2 |
!0.635 c#6:2 !0.512 a5:2 !0.435 f5:2 !0.429 d5:2 |
!0.348 c#5:2 r:2 !0.286 e4:2 !0.281 e4:2 |
!0.375 f#4:2 !0.416 c5:2 !0.4 c5:2 !0.453 c5:2 |
!0.472 c5:2 !0.462 bb4:2 !0.406 d4:2 !0.375 d4:2 |
!0.461 e4:2 !0.492 bb4:2 !0.455 bb4:2 !0.495 bb4:2 |
!0.498 bb4:2 !0.412 a4:2 r:4 |
r:2 !0.523 d5:2 !0.482 d5:2 !0.485 d5:2 |
!0.586 d5:2 !0.441 c5:2 r:4 |
r:2 !0.521 c5:2 !0.484 c5:2 !0.485 c5:2 |
!0.589 c5:2 !0.442 bb4:2 r:4 |
r:2 !0.517 bb4:2 !0.475 bb4:2 !0.477 bb4:2 |
!0.496 bb4:2 r:2 !0.461 e4:4 |
!0.519 f4:4 !0.49 g4:4 |
!0.323 c4:2 r:2 !0.477 a4:4 |
!0.497 bb4:4 !0.453 c5:4 |
!0.315 f4:2 r:2 !0.382 d4:2 !0.456 e4:2 |
!0.486 f4:2 !0.416 c4:4 !0.403 f4:2 |
!0.509 eb4:2 !0.423 bb3:4 !0.391 eb4:2 |
!0.494 d4:2 !0.481 f4:2 !0.592 bb4:4 |
!0.411 bb4:2 r:2 !0.66 bb4:4 |
!0.586 bb4:8 %0.45:1.27 %1:1.04 |
!0.694 bb4:4 !0.742 a4:4 |
!0.839 bb4:4 !0.594 bb4:2 !0.656 eb4:2 |
!0.88 c5:2 !0.764 bb4:2 !0.697 bb4:2 !0.736 a4:2 |
!0.816 bb4:2 !0.578 bb3:2 !0.611 d4:2 !0.623 eb4:2 |
!0.715 f4:2 !0.725 bb4:2 !0.665 bb4:2 !0.709 a4:2 |
!0.796 bb4:2 !0.563 bb3:2 !0.605 d4:2 !0.617 eb4:2 |
!0.697 f4:2 !0.706 bb4:2 !0.702 bb4:2 !0.68 a4:2 |
!0.655 bb4:6 %0.45:1.23 %1:0.53 r:2 |
r:8 |
r:2 !0.499 g4:2 !0.469 g4:2 !0.471 g4:2 |
!0.581 d5:4 %0.45:1.2 %1:0.94 !0.478 a4:4 %0.45:1.2 %1:0.92 |
!0.491 g4:4 r:4 |
r:8 |
r:2 !0.544 bb4:2 !0.494 bb4:2 !0.55 c5:2 |
!0.616 d5:4 !0.515 c5:4 |
!0.43 bb4:4 r:4 |
!0.445 bb4:2 !0.363 bb4:2 !0.361 bb4:2 !0.415 c5:2 |
!0.369 c5:4 r:4 |
!0.453 g4:2 !0.392 g4:2 !0.399 g4:2 !0.461 a4:2 |
!0.408 a4:4 r:4 |
!0.446 eb4:2 !0.37 eb4:2 !0.366 eb4:2 !0.41 f4:2 |
!0.351 f4:4 r:2 !0.4 f4:2 |
!0.467 e4:2 !0.398 f4:2 !0.415 g4:2 !0.46 c5:2 |
!0.475 a4:2 !0.414 g4:2 !0.397 f4:2 !0.418 g4:2 |
!0.491 f#4:2 !0.421 g4:2 !0.445 a4:2 !0.5 d5:2 |
!0.51 bb4:2 !0.5 a4:2 !0.448 g4:2 !0.492 bb4:2 |
!0.588 a4:2 !0.512 bb4:2 !0.543 c5:2 !0.607 f5:2 |
!0.638 d5:2 !0.562 c5:2 !0.54 bb4:2 !0.596 b4:2 |
!0.525 c5:4 r:2 !0.605 c#5:2 |
!0.531 d5:4 r:2 !0.487 bb4:2 |
!0.54 c5:4 !0.445 bb4:4 |
!0.457 c5:2 !0.466 d5:2 !0.423 bb4:2 !0.559 g5:2 |
!0.555 f#5:2 !0.467 d5:2 !0.432 bb4:2 !0.447 g4:2 |
!0.386 f#4:2 r:2 !0.519 d5:4 |
!0.404 c5:2 r:2 !0.59 e5:4 |
!0.463 d5:2 r:2 !0.61 d5:2 !0.568 d5:2 |
!0.639 d5:4 !0.568 d5:4 |
!0.524 c#5:2 !0.64 a5:2 !0.559 f5:2 !0.609 d6:2 |
!0.553 c#6:2 !0.446 a5:2 !0.379 f5:2 !0.373 d5:2 |
!0.303 c#5:2 r:2 !0.249 e4:2 !0.245 e4:2 |
!0.326 f#4:2 !0.362 c5:2 !0.348 c5:2 !0.394 c5:2 |
!0.411 c5:2 !0.402 bb4:2 !0.354 d4:2 !0.326 d4:2 |
!0.402 e4:2 !0.428 bb4:2 !0.396 bb4:2 !0.431 bb4:2 |
!0.433 bb4:2 !0.359 a4:2 r:4 |
r:2 !0.455 d5:2 !0.42 d5:2 !0.423 d5:2 |
!0.51 d5:2 !0.384 c5:2 r:4 |
r:2 !0.454 c5:2 !0.421 c5:2 !0.423 c5:2 |
!0.513 c5:2 !0.385 bb4:2 r:4 |
r:2 !0.45 bb4:2 !0.414 bb4:2 !0.416 bb4:2 |
!0.432 bb4:2 r:2 !0.401 e4:4 |
!0.452 f4:4 !0.427 g4:4 |
!0.282 c4:2 r:2 !0.415 a4:4 |
!0.433 bb4:4 !0.395 c5:4 |
!0.275 f4:2 r:2 !0.333 d4:2 !0.397 e4:2 |
!0.423 f4:2 !0.362 c4:4 !0.351 f4:2 |
!0.444 eb4:2 !0.368 bb3:4 !0.341 eb4:2 |
!0.43 d4:2 !0.419 f4:2 !0.516 bb4:4 |
!0.358 bb4:2 r:2 !0.574 bb4:4 |
!0.51 bb4:8 %0.45:1.27 %1:1.04 |
!0.604 bb4:4 !0.647 a4:4 |
!0.73 bb4:4 !0.517 bb4:2 !0.572 eb4:2 |
!0.766 c5:2 !0.665 bb4:2 !0.607 bb4:2 !0.641 a4:2 |
!0.711 bb4:2 !0.504 bb3:2 !0.532 d4:2 !0.543 eb4:2 |
!0.623 f4:2 !0.632 bb4:2 !0.579 bb4:2 !0.618 a4:2 |
!0.694 bb4:2 !0.49 bb3:2 !0.524 d4:2 !0.533 eb4:2 |
!0.603 f4:2 !0.61 bb4:2 !0.604 bb4:2 !0.585 a4:2 |
!0.562 bb4:6 %0.45:1.23 %1:0.63 r:2 |
r:8 |
r:2 !0.848 bb4:2 !0.786 bb4:2 !0.687 bb4:2 |
!0.793 d5:4 %0.45:1.21 %1:0.93 !0.696 c5:4 %0.45:1.21 %1:0.92 |
!0.632 bb4:4 %0.45:1.2 %1:0.6 r:4 |
r:8 |
r:2 !0.664 g4:2 !0.608 g4:2 !0.603 g4:2 |
!0.758 bb4:4 !0.66 a4:4 |
!0.567 g4:4 r:4 |
!0.674 e5:6 %0.45:1.21 %1:0.91 !0.622 a5:2 |
!0.8 g5:2 !0.592 a4:2 !0.468 a4:2 r:2 |
!0.635 d5:6 %0.45:1.21 %1:0.91 !0.602 g5:2 |
!0.741 e5:2 !0.548 g4:2 !0.434 g4:2 r:2 |
!0.589 c5:6 %0.45:1.21 %1:0.9 !0.558 f5:2 |
!0.685 d5:2 !0.506 f4:2 !0.529 g4:2 !0.507 f4:2 |
!0.516 f4:2 !0.568 a4:2 !0.588 bb4:2 !0.56 g4:2 |
!0.667 a4:2 !0.553 e4:2 !0.575 f4:2 !0.608 g4:2 |
!0.615 g4:2 !0.677 b4:2 !0.698 c5:2 !0.646 a4:2 |
!0.719 bb4:2 !0.687 c5:2 !0.711 d5:2 !0.724 e5:2 |
!0.796 f5:2 !0.74 g5:2 !0.749 a5:2 !0.731 bb5:2 |
!0.633 c#5:2 !0.565 d5:2 !0.569 e5:2 !0.561 f5:2 |
!0.587 g5:6 %0.45:1.2 %1:0.88 !0.505 e6:2 |
!0.523 a5:6 %0.45:1.21 %1:0.92 !0.497 d6:2 |
!0.468 e5:6 %0.45:1.22 %1:0.95 !0.509 c#6:2 |
!0.594 d6:2 r:2 !0.46 a4:2 !0.562 f5:2 |
!0.638 f5:2 !0.584 e5:2 !0.603 e5:2 !0.587 d5:2 |
!0.674 d5:2 !0.616 c#5:2 !0.64 d5:2 !0.687 f5:2 |
!0.867 g5:2 !0.757 a5:2 !0.697 f5:2 !0.699 d5:2 |
!0.687 c#5:2 !0.728 a5:2 !0.665 f5:2 !0.674 d5:2 |
!0.662 c#5:2 !0.586 c5:2 !0.62 d5:4 |
!0.642 bb4:4 !0.46 bb4:2 !0.557 bb4:2 |
!0.624 bb4:2 !0.616 a4:2 !0.577 a4:4 |
!0.643 a4_:4 !0.496 a4:2 !0.593 a4:2 |
!0.713 a4:2 !0.62 g4:2 !0.571 g4:4 |
!0.636 g4_:4 !0.489 g4:2 !0.589 g4:2 |
!0.657 g4:2 !0.628 f4:2 !0.59 f4:4 |
!0.673 f4_:4 !0.526 f4:2 !0.635 f4:2 |
!0.71 f4:2 !0.694 e4:2 !0.77 a4:2 !0.79 g4:2 |
!0.734 f4:4 !0.585 a4:2 !0.607 f4:2 |
!0.595 e4:4 !0.48 a4:2 !0.597 g4:2 |
!0.58 f4:4 !0.498 a4:2 !0.575 f4:2 |
!0.669 e4:4 !0.607 a4:2 !0.681 a4:2 |
!0.936 d5:4 !0.648 a4:2 !0.704 a4:2 |
!0.966 e5:4 !0.619 a4:2 !0.668 a4:2 |
!0.722 a4:2 !0.78 d5:2 !0.706 d5:2 !0.736 c#5:2 |
!0.801 d5:4 !0.655 g5:2 !0.8 f5:2 |
!0.728 f5:2 !0.692 e5:2 !0.701 f5:2 !0.734 eb5:2 |
!0.683 eb5:2 !0.665 d5:2 !0.706 e5:2 !0.694 d5:2 |
!0.717 d5:2 !0.704 c#5:2 !0.733 d5:2 !0.78 c5:2 |
!0.767 bb4:2 !0.671 g4:4 !0.594 g4:2 |
!0.733 g4:2 !0.679 g4:2 !0.747 g4:2 !0.785 a4:2 |
!0.692 f#4:2 r:2 !0.687 d4:2 !0.728 g4:2 |
!0.853 b4:2 !0.963 g5:2 !0.845 g5:2 !0.795 g5:2 |
!0.688 f#5:2 r:2 !0.466 d4:2 !0.494 g4:2 |
!0.622 bb4:2 !0.667 g5:2 !0.618 g5:2 !0.639 g5:2 |
!0.611 f#5:2 r:6 |
r:2 !0.671 d5:2 !0.633 d5:2 !0.645 d5:2 |
!0.787 d5:2 !0.598 c5:2 r:4 |
r:2 !0.703 c5:2 !0.659 c5:2 !0.672 c5:2 |
!0.824 c5:2 !0.625 bb4:2 r:4 |
r:2 !0.723 bb4:2 !0.663 bb4:2 !0.661 bb4:2 |
!0.791 bb4:2 !0.599 a4:2 r:4 |
r:2 !0.699 a4:2 !0.648 a4:2 !0.657 a4:2 |
!0.656 g4:2 r:2 !0.723 g4:4 |
!0.636 g4:2 !0.818 bb4:2 !0.763 bb4:2 !0.77 bb4:2 |
!0.908 a4:2 !0.929 d5:2 !0.978 c5:2 !0.859 bb4:2 |
!0.925 a4:2 !0.937 d5:2 !0.98 c5:2 !0.862 bb4:2 |
!0.928 a4:4 !0.862 bb4:4 |
!0.78 a4:2 !0.777 a4:2 !0.882 b4:2 !0.809 b4:2 |
!0.985 c5:2 !0.798 g4:2 !0.73 g4:2 !0.838 bb4:2 |
!0.89 a4:2 !0.746 f#4:2 !0.793 a4:2 !0.724 a4:2 |
!0.821 g4:2 !0.789 bb4:2 !0.763 a4:2 !0.726 g4:2 |
!0.774 f#4:2 !0.718 g4:2 !0.66 g4:2 !0.702 f#4:2 |
!0.682 g4:2 r:2 !0.723 g4:2 !0.729 g4:2 |
!0.741 g4:2 !0.678 g4:2 !0.735 eb4:2 !0.731 f#4:2 |
!0.713 g4:2 r:2 !0.868 d5:2 !0.937 eb5:2 |
!0.893 d5:2 !0.678 g4:2 !0.642 g4:2 !0.58 f#4:2 |
!0.499 g4:8 %0.22:1.21 %0.45:1.17 %0.72:1.01 %1:0.59 |
r:8 |
r:2 !0.719 bb4:2 !0.675 bb4:2 !0.598 bb4:2 |
!0.698 d5:4 %0.45:1.21 %1:0.93 !0.617 c5:4 %0.45:1.21 %1:0.92 |
!0.557 bb4:4 %0.45:1.2 %1:0.6 r:4 |
r:8 |
r:2 !0.578 g4:2 !0.53 g4:2 !0.525 g4:2 |
!0.66 bb4:4 !0.575 a4:4 |
!0.494 g4:4 r:4 |
!0.587 e5:6 %0.45:1.21 %1:0.91 !0.542 a5:2 |
!0.697 g5:2 !0.516 a4:2 !0.407 a4:2 r:2 |
!0.553 d5:6 %0.45:1.21 %1:0.91 !0.524 g5:2 |
!0.645 e5:2 !0.478 g4:2 !0.378 g4:2 r:2 |
!0.513 c5:6 %0.45:1.21 %1:0.9 !0.486 f5:2 |
!0.597 d5:2 !0.441 f4:2 !0.461 g4:2 !0.441 f4:2 |
!0.449 f4:2 !0.494 a4:2 !0.512 bb4:2 !0.488 g4:2 |
!0.581 a4:2 !0.481 e4:2 !0.501 f4:2 !0.53 g4:2 |
!0.535 g4:2 !0.589 b4:2 !0.608 c5:2 !0.562 a4:2 |
!0.627 bb4:2 !0.598 c5:2 !0.619 d5:2 !0.63 e5:2 |
!0.693 f5:2 !0.644 g5:2 !0.652 a5:2 !0.637 bb5:2 |
!0.551 c#5:2 !0.492 d5:2 !0.496 e5:2 !0.489 f5:2 |
!0.511 g5:6 %0.45:1.2 %1:0.88 !0.439 e6:2 |
!0.456 a5:6 %0.45:1.21 %1:0.92 !0.433 d6:2 |
!0.407 e5:6 %0.45:1.22 %1:0.95 !0.443 c#6:2 |
!0.518 d6:2 r:2 !0.4 a4:2 !0.489 f5:2 |
!0.556 f5:2 !0.509 e5:2 !0.525 e5:2 !0.512 d5:2 |
!0.587 d5:2 !0.537 c#5:2 !0.558 d5:2 !0.598 f5:2 |
!0.755 g5:2 !0.659 a5:2 !0.607 f5:2 !0.609 d5:2 |
!0.599 c#5:2 !0.634 a5:2 !0.579 f5:2 !0.587 d5:2 |
!0.576 c#5:2 !0.51 c5:2 !0.54 d5:4 |
!0.559 bb4:4 !0.401 bb4:2 !0.485 bb4:2 |
!0.543 bb4:2 !0.536 a4:2 !0.503 a4:4 |
!0.56 a4_:4 !0.432 a4:2 !0.517 a4:2 |
!0.621 a4:2 !0.54 g4:2 !0.497 g4:4 |
!0.554 g4_:4 !0.426 g4:2 !0.513 g4:2 |
!0.572 g4:2 !0.547 f4:2 !0.514 f4:4 |
!0.586 f4_:4 !0.458 f4:2 !0.553 f4:2 |
!0.618 f4:2 !0.605 e4:2 !0.671 a4:2 !0.688 g4:2 |
!0.639 f4:4 !0.51 a4:2 !0.529 f4:2 |
!0.518 e4:4 !0.418 a4:2 !0.52 g4:2 |
!0.505 f4:4 !0.434 a4:2 !0.501 f4:2 |
!0.583 e4:4 !0.529 a4:2 !0.593 a4:2 |
!0.815 d5:4 !0.564 a4:2 !0.613 a4:2 |
!0.841 e5:4 !0.539 a4:2 !0.582 a4:2 |
!0.629 a4:2 !0.679 d5:2 !0.615 d5:2 !0.641 c#5:2 |
!0.698 d5:4 !0.57 g5:2 !0.697 f5:2 |
!0.634 f5:2 !0.603 e5:2 !0.611 f5:2 !0.639 eb5:2 |
!0.595 eb5:2 !0.579 d5:2 !0.615 e5:2 !0.604 d5:2 |
!0.624 d5:2 !0.613 c#5:2 !0.638 d5:2 !0.68 c5:2 |
!0.668 bb4:2 !0.585 g4:4 !0.518 g4:2 |
!0.638 g4:2 !0.591 g4:2 !0.651 g4:2 !0.683 a4:2 |
!0.603 f#4:2 r:2 !0.599 d4:2 !0.634 g4:2 |
!0.743 b4:2 !0.838 g5:2 !0.736 g5:2 !0.692 g5:2 |
!0.599 f#5:2 r:2 !0.406 d4:2 !0.43 g4:2 |
!0.542 bb4:2 !0.581 g5:2 !0.538 g5:2 !0.556 g5:2 |
!0.532 f#5:2 r:6 |
r:2 !0.585 d5:2 !0.552 d5:2 !0.561 d5:2 |
!0.685 d5:2 !0.52 c5:2 r:4 |
r:2 !0.612 c5:2 !0.574 c5:2 !0.586 c5:2 |
!0.718 c5:2 !0.544 bb4:2 r:4 |
r:2 !0.63 bb4:2 !0.578 bb4:2 !0.576 bb4:2 |
!0.689 bb4:2 !0.522 a4:2 r:4 |
r:2 !0.609 a4:2 !0.565 a4:2 !0.573 a4:2 |
!0.571 g4:2 r:2 !0.63 g4:4 |
!0.554 g4:2 !0.712 bb4:2 !0.665 bb4:2 !0.671 bb4:2 |
!0.791 a4:2 !0.809 d5:2 !0.852 c5:2 !0.748 bb4:2 |
!0.806 a4:2 !0.816 d5:2 !0.853 c5:2 !0.75 bb4:2 |
!0.809 a4:4 !0.751 bb4:4 |
!0.68 a4:2 !0.677 a4:2 !0.768 b4:2 !0.705 b4:2 |
!0.857 c5:2 !0.695 g4:2 !0.636 g4:2 !0.73 bb4:2 |
!0.776 a4:2 !0.649 f#4:2 !0.691 a4:2 !0.631 a4:2 |
!0.715 g4:2 !0.687 bb4:2 !0.665 a4:2 !0.632 g4:2 |
!0.674 f#4:2 !0.625 g4:2 !0.575 g4:2 !0.612 f#4:2 |
!0.594 g4:2 r:2 !0.63 g4:2 !0.635 g4:2 |
!0.645 g4:2 !0.591 g4:2 !0.641 eb4:2 !0.637 f#4:2 |
!0.621 g4:2 r:2 !0.759 d5:2 !0.821 eb5:2 |
!0.789 d5:2 !0.6 g4:2 !0.572 g4:2 !0.517 f#4:2 |
!0.446 g4:8 %0.22:1.21 %0.45:1.17 %0.72:0.97 %1:0.54
`;
const ACC_II_2: string = `
r:2 |
r:8 |
r:2 r:2 !0.487 d4:2 !0.504 eb4:2 |
!0.571 d4+g4+bb4:4 %0.45:1.2 %1:0.94 !0.481 c4+d4+f#4:4 %0.45:1.2 %1:0.92 |
!0.474 bb3+d4:4 r:4 |
r:8 |
r:2 !0.489 bb3+d4:2 !0.52 bb3+f4:2 !0.533 bb3+g4:2 |
!0.61 f4+bb4:4 !0.522 eb4+f4+a4:4 |
!0.418 d4+f4:4 r:4 |
!0.431 f4:2 !0.352 f4:2 !0.351 f4:2 !0.466 g4+bb4:2 |
!0.404 a4:4 r:4 |
!0.434 d4:2 !0.375 d4:2 !0.382 d4:2 !0.514 e4+g4:2 |
!0.436 f4:4 r:4 |
!0.428 bb3:2 !0.354 bb3:2 !0.351 bb3:2 !0.46 c4+eb4:2 |
!0.384 d4:4 r:2 !0.404 d4:2 |
!0.407 d4:2 !0.369 d4:2 !0.455 e4:2 !0.443 c4+g4:2 |
!0.467 c4+f4:2 !0.381 bb3+c4:2 !0.382 a3+c4:2 !0.413 eb4:2 |
!0.419 eb4:2 !0.383 eb4:2 !0.386 eb4:2 !0.483 d4+a4:2 |
!0.516 d4+g4:2 !0.424 c4+d4:2 !0.434 bb3+d4:2 !0.498 g4:2 |
!0.514 g4:2 !0.478 g4:2 !0.599 a4:2 !0.591 f4+c5:2 |
!0.633 f4+bb4:2 !0.523 eb4+f4:2 !0.524 d4+f4:2 !0.593 d4+g4:2 |
!0.511 eb4+g4:4 r:2 !0.604 e4+a4:2 |
!0.521 f4+a4:4 r:2 !0.502 d4+g4:2 |
!0.534 eb4+g4:4 !0.507 e4+g4:4 |
!0.412 f#4:2 !0.468 d4+a4:2 !0.446 d4+g4:2 !0.478 bb4:2 |
!0.598 c5:2 !0.473 d4+a4:2 !0.457 d4+g4:2 !0.382 bb3:2 |
!0.369 a3:2 r:2 !0.522 f4:4 |
!0.372 eb4:2 r:2 !0.593 g4:4 |
!0.43 f4:2 r:2 !0.566 f4:2 !0.527 f4:2 |
!0.703 a4:4 !0.643 e4+bb4:4 |
!0.549 e4+a4:2 !0.643 a4+e5:2 !0.593 a4+d5:2 !0.599 a5:2 |
!0.593 g5:2 !0.439 a4+e5:2 !0.401 a4+d5:2 !0.32 f4:2 |
!0.283 e4:2 r:2 !0.268 c#4:2 !0.263 c#4:2 |
!0.355 c4:2 !0.291 c4:2 !0.357 eb4:2 !0.365 d4:2 |
!0.384 d4:2 !0.363 d4:2 !0.369 bb3:2 !0.344 bb3:2 |
!0.42 bb3:2 !0.358 bb3:2 !0.432 d4:2 !0.415 c4:2 |
!0.42 c4:2 !0.328 c4:2 r:4 |
r:2 !0.431 d4:2 !0.398 d4:2 !0.402 d4:2 |
!0.485 d4:2 !0.365 c4:2 r:4 |
r:2 !0.431 c4:2 !0.399 c4:2 !0.401 c4:2 |
!0.484 c4:2 !0.362 bb3:2 r:4 |
r:2 !0.417 bb3:2 !0.383 bb3:2 !0.383 bb3:2 |
!0.395 bb3:2 r:2 !0.435 c4:4 |
!0.454 bb3:4 !0.404 bb3:4 |
!0.302 a3:2 r:2 !0.421 f4:4 |
!0.411 eb4:4 !0.356 eb4:4 |
!0.275 d4:2 r:2 r:2 r:2 |
r:2 r:4 r:2 |
r:2 r:4 r:2 |
r:2 r:2 !0.462 c4+g4:4 |
!0.361 d4+f4:2 r:2 !0.51 c4+g4:4 |
!0.519 d4+f4:8 %0.45:1.27 %1:1.04 |
!0.548 eb4:4 !0.566 eb4:4 |
!0.672 d4:4 !0.453 eb4:2 r:2 |
!0.72 eb4+f4:2 !0.653 d4+f4:2 !0.648 c4+f4:2 !0.648 eb4+f4:2 |
!0.607 d4+f4:2 r:2 !0.545 bb3:2 !0.544 bb3:2 |
!0.546 bb3:2 !0.59 d4:2 !0.562 c4:2 !0.518 c4:2 |
!0.557 d4:2 r:2 r:2 r:2 |
!0.571 bb3:2 !0.568 d4:2 !0.586 e4:2 !0.532 c4:2 |
!0.526 d4:6 %0.45:1.23 %1:0.53 r:2 |
r:8 |
r:2 r:2 !0.438 d4:2 !0.453 eb4:2 |
!0.513 d4+g4+bb4:4 %0.45:1.2 %1:0.94 !0.428 c4+d4+f#4:4 %0.45:1.2 %1:0.92 |
!0.419 bb3+d4:4 r:4 |
r:8 |
r:2 !0.426 bb3+d4:2 !0.453 bb3+f4:2 !0.464 bb3+g4:2 |
!0.531 f4+bb4:4 !0.454 eb4+f4+a4:4 |
!0.364 d4+f4:4 r:4 |
!0.376 f4:2 !0.307 f4:2 !0.305 f4:2 !0.406 g4+bb4:2 |
!0.352 a4:4 r:4 |
!0.378 d4:2 !0.327 d4:2 !0.333 d4:2 !0.448 e4+g4:2 |
!0.38 f4:4 r:4 |
!0.373 bb3:2 !0.309 bb3:2 !0.305 bb3:2 !0.401 c4+eb4:2 |
!0.335 d4:4 r:2 !0.352 d4:2 |
!0.355 d4:2 !0.321 d4:2 !0.396 e4:2 !0.385 c4+g4:2 |
!0.407 c4+f4:2 !0.331 bb3+c4:2 !0.333 a3+c4:2 !0.359 eb4:2 |
!0.365 eb4:2 !0.333 eb4:2 !0.336 eb4:2 !0.42 d4+a4:2 |
!0.449 d4+g4:2 !0.37 c4+d4:2 !0.378 bb3+d4:2 !0.433 g4:2 |
!0.448 g4:2 !0.416 g4:2 !0.522 a4:2 !0.515 f4+c5:2 |
!0.552 f4+bb4:2 !0.455 eb4+f4:2 !0.456 d4+f4:2 !0.516 d4+g4:2 |
!0.445 eb4+g4:4 r:2 !0.526 e4+a4:2 |
!0.453 f4+a4:4 r:2 !0.437 d4+g4:2 |
!0.465 eb4+g4:4 !0.442 e4+g4:4 |
!0.359 f#4:2 !0.408 d4+a4:2 !0.388 d4+g4:2 !0.416 bb4:2 |
!0.521 c5:2 !0.412 d4+a4:2 !0.398 d4+g4:2 !0.333 bb3:2 |
!0.321 a3:2 r:2 !0.454 f4:4 |
!0.324 eb4:2 r:2 !0.516 g4:4 |
!0.374 f4:2 r:2 !0.493 f4:2 !0.459 f4:2 |
!0.612 a4:4 !0.56 e4+bb4:4 |
!0.478 e4+a4:2 !0.56 a4+e5:2 !0.516 a4+d5:2 !0.522 a5:2 |
!0.517 g5:2 !0.382 a4+e5:2 !0.349 a4+d5:2 !0.279 f4:2 |
!0.247 e4:2 r:2 !0.234 c#4:2 !0.229 c#4:2 |
!0.309 c4:2 !0.254 c4:2 !0.311 eb4:2 !0.318 d4:2 |
!0.334 d4:2 !0.316 d4:2 !0.321 bb3:2 !0.299 bb3:2 |
!0.366 bb3:2 !0.312 bb3:2 !0.376 d4:2 !0.362 c4:2 |
!0.366 c4:2 !0.286 c4:2 r:4 |
r:2 !0.376 d4:2 !0.347 d4:2 !0.35 d4:2 |
!0.423 d4:2 !0.318 c4:2 r:4 |
r:2 !0.376 c4:2 !0.347 c4:2 !0.349 c4:2 |
!0.421 c4:2 !0.315 bb3:2 r:4 |
r:2 !0.363 bb3:2 !0.333 bb3:2 !0.334 bb3:2 |
!0.344 bb3:2 r:2 !0.379 c4:4 |
!0.396 bb3:4 !0.352 bb3:4 |
!0.263 a3:2 r:2 !0.366 f4:4 |
!0.358 eb4:4 !0.31 eb4:4 |
!0.24 d4:2 r:2 r:2 r:2 |
r:2 r:4 r:2 |
r:2 r:4 r:2 |
r:2 r:2 !0.402 c4+g4:4 |
!0.314 d4+f4:2 r:2 !0.445 c4+g4:4 |
!0.452 d4+f4:8 %0.45:1.27 %1:1.04 |
!0.478 eb4:4 !0.493 eb4:4 |
!0.585 d4:4 !0.394 eb4:2 r:2 |
!0.627 eb4+f4:2 !0.569 d4+f4:2 !0.565 c4+f4:2 !0.564 eb4+f4:2 |
!0.529 d4+f4:2 r:2 !0.474 bb3:2 !0.473 bb3:2 |
!0.475 bb3:2 !0.514 d4:2 !0.49 c4:2 !0.451 c4:2 |
!0.485 d4:2 r:2 r:2 r:2 |
!0.494 bb3:2 !0.492 d4:2 !0.505 e4:2 !0.457 c4:2 |
!0.451 d4:6 %0.45:1.23 %1:0.63 r:2 |
r:8 |
r:2 !0.669 bb3+d4:2 !0.73 bb3+f4:2 !0.671 bb3+g4:2 |
!0.698 f4+bb4:4 %0.45:1.21 %1:0.93 !0.62 eb4+f4+a4:4 %0.45:1.21 %1:0.92 |
!0.537 d4+f4:4 %0.45:1.2 %1:0.6 r:4 |
r:8 |
r:2 r:2 !0.553 d4:2 !0.561 eb4:2 |
!0.668 d4+g4:4 !0.582 c4+d4+f#4:4 |
!0.479 bb3+d4:4 r:4 |
!0.561 bb4:6 %0.45:1.21 %1:0.91 !0.533 a4+e5:2 |
!0.679 a4+d5:2 !0.585 g4:2 !0.442 f4:2 r:2 |
!0.528 ab4:6 %0.45:1.21 %1:0.91 !0.515 g4+d5:2 |
!0.649 g4+c5:2 !0.552 f4:2 !0.425 e4:2 r:2 |
!0.484 f4:6 %0.45:1.21 %1:0.9 !0.479 f4+c5:2 |
!0.602 f4+bb4:2 !0.511 eb4:2 !0.458 d4:2 !0.44 c4:2 |
!0.511 d4:2 !0.48 eb4:2 !0.509 f4:2 !0.463 c4:2 |
!0.484 c4:2 !0.468 bb3:2 !0.502 c4:2 !0.532 d4:2 |
!0.595 eb4:2 !0.573 f4:2 !0.604 g4:2 !0.535 d4:2 |
!0.533 d4:2 !0.569 f4:2 !0.519 f4:2 !0.602 a4:2 |
!0.716 f4+d5:2 !0.698 g4+d5:2 !0.623 a4+d5:2 !0.596 bb4+d5:2 |
!0.56 c#4+a4:2 !0.53 d4+a4:2 !0.468 e4+a4:2 !0.463 f4+bb4:2 |
!0.485 g4+e5:6 %0.45:1.2 %1:0.88 !0.461 e5+g5:2 |
!0.462 d5+f5:6 %0.45:1.21 %1:0.92 !0.426 f5+a5:2 |
!0.421 c#5:6 %0.45:1.22 %1:0.95 !0.444 e5+a5:2 |
!0.51 d5+a5:2 r:2 !0.394 f4:2 !0.447 a4:2 |
!0.518 bb4:2 !0.449 bb4:2 !0.49 a4:2 !0.461 a4:2 |
!0.544 g4:2 !0.471 g4:2 !0.496 f4:2 !0.613 a4+d5:2 |
!0.668 a4+c#5:2 !0.651 a4+e5:2 !0.627 a4+d5:2 !0.579 f4+b4:2 |
!0.611 e4+a4:2 !0.63 a4+e5:2 !0.602 a4+d5:2 !0.564 f4+b4:2 |
!0.592 e4+a4:2 !0.534 eb4+a4:2 !0.543 d4+a4:4 |
!0.591 d4+g4:4 !0.412 d4:2 !0.531 c#4:2 |
!0.562 d4:2 !0.557 f4:2 !0.508 c4:4 |
!0.525 c4_:4 !0.407 c4:2 !0.566 b3:2 |
!0.588 c4:2 !0.583 e4:2 !0.514 bb3:4 |
!0.524 bb3_:4 !0.404 bb3:2 !0.562 a3:2 |
!0.585 bb3:2 !0.586 d4:2 !0.537 a3:4 |
!0.558 a3_:4 !0.434 a3:2 !0.603 g#3:2 |
!0.629 a3:2 !0.633 c#4:2 !0.58 c#4:2 !0.656 e4:2 |
!0.666 d4:4 !0.515 f4:2 !0.546 d4:2 |
!0.536 c#4:4 !0.354 c#4:2 !0.487 e4:2 |
!0.516 d4:4 !0.432 f4:2 !0.51 d4:2 |
!0.592 c#4:4 !0.513 c#4+e4:2 !0.573 c#4+e4:2 |
!0.793 d4+a4:4 !0.565 f4:2 !0.614 f4:2 |
!0.794 e4+a4:4 !0.623 c#4+g4:2 !0.67 c#4+g4:2 |
!0.694 d4+f4:2 !0.649 e4+g4:2 !0.667 e4+a4:2 !0.601 e4+a4:2 |
!0.699 f4+a4:4 !0.54 b4:2 !0.669 d5:2 |
!0.625 g4:2 !0.56 g4:2 !0.578 a4:2 !0.614 c5:2 |
!0.587 f4:2 !0.538 f4:2 !0.567 g4:2 !0.63 b4:2 |
!0.613 e4:2 !0.52 e4:2 !0.6 f#4:2 !0.652 a4:2 |
!0.624 d4:2 !0.56 c4:4 !0.448 c4:2 |
!0.693 d4:2 !0.586 d4:2 !0.671 e4:2 !0.617 e4:2 |
!0.561 a3:2 r:2 r:2 r:2 |
!0.642 c#4:2 !0.763 b4+e5:2 !0.67 b4+e5:2 !0.631 b4+e5:2 |
!0.594 a4+d5:2 r:2 r:2 r:2 |
!0.429 c#4:2 !0.533 bb4+e5:2 !0.493 bb4+e5:2 !0.512 bb4+e5:2 |
!0.524 a4+d5:2 r:6 |
r:2 !0.543 f4+g4:2 !0.516 f4+g4:2 !0.528 f4+g4:2 |
!0.646 eb4+g4:2 !0.475 eb4+g4:2 r:4 |
r:2 !0.589 eb4+f4:2 !0.555 eb4+f4:2 !0.569 eb4+f4:2 |
!0.697 d4+f4:2 !0.511 d4+f4:2 r:4 |
r:2 !0.606 d4+eb4:2 !0.555 d4+eb4:2 !0.553 d4+eb4:2 |
!0.719 c4+eb4:2 !0.514 c4+eb4:2 r:4 |
r:2 !0.582 c4+d4:2 !0.538 c4+d4:2 !0.544 c4+d4:2 |
!0.565 bb3+d4:2 r:2 !0.728 b3+f4:4 |
!0.641 b3+f4:2 !0.69 c#4+e4:2 !0.643 c#4+e4:2 !0.647 c#4+e4:2 |
!0.744 d4:2 !0.747 f#4:2 !0.799 a4:2 !0.768 g4:2 |
!0.829 f#4:2 !0.694 f#4:2 !0.802 a4:2 !0.769 g4:2 |
!0.828 f#4:4 !0.69 d4:4 |
!0.59 d4:2 !0.76 f#4:2 !0.776 d4+g4:2 !0.772 f4+g4:2 |
!0.846 e4+g4:2 !0.716 e4:2 !0.682 d4:2 !0.622 d4:2 |
!0.676 d4:2 !0.606 d4:2 !0.682 e4:2 !0.623 e4:2 |
!0.708 d4:2 !0.681 c#4:2 !0.632 d4:2 !0.629 d4:2 |
!0.63 d4:2 !0.62 bb3+d4:2 !0.62 a3+d4:2 !0.571 a3+d4:2 |
!0.589 bb3+d4:2 r:2 !0.57 bb3:2 !0.601 c4:2 |
!0.696 d4:2 !0.65 bb3+eb4:2 !0.612 c4:2 !0.646 a3+d4:2 |
!0.617 bb3+d4:2 r:2 !0.72 bb3+g4:2 !0.76 c4+g4:2 |
!0.737 d4+g4:2 !0.596 bb3+eb4:2 !0.612 c4+eb4:2 !0.509 c4+d4:2 |
!0.428 bb3+d4:8 %0.22:1.21 %0.45:1.17 %0.72:1.01 %1:0.59 |
r:8 |
r:2 !0.573 bb3+d4:2 !0.626 bb3+f4:2 !0.578 bb3+g4:2 |
!0.603 f4+bb4:4 %0.45:1.21 %1:0.93 !0.541 eb4+f4+a4:4 %0.45:1.21 %1:0.92 |
!0.469 d4+f4:4 %0.45:1.2 %1:0.6 r:4 |
r:8 |
r:2 r:2 !0.482 d4:2 !0.489 eb4:2 |
!0.582 d4+g4:4 !0.507 c4+d4+f#4:4 |
!0.417 bb3+d4:4 r:4 |
!0.489 bb4:6 %0.45:1.21 %1:0.91 !0.465 a4+e5:2 |
!0.592 a4+d5:2 !0.509 g4:2 !0.385 f4:2 r:2 |
!0.46 ab4:6 %0.45:1.21 %1:0.91 !0.449 g4+d5:2 |
!0.565 g4+c5:2 !0.48 f4:2 !0.37 e4:2 r:2 |
!0.421 f4:6 %0.45:1.21 %1:0.9 !0.417 f4+c5:2 |
!0.524 f4+bb4:2 !0.445 eb4:2 !0.399 d4:2 !0.384 c4:2 |
!0.445 d4:2 !0.418 eb4:2 !0.444 f4:2 !0.403 c4:2 |
!0.422 c4:2 !0.408 bb3:2 !0.437 c4:2 !0.463 d4:2 |
!0.518 eb4:2 !0.499 f4:2 !0.526 g4:2 !0.466 d4:2 |
!0.464 d4:2 !0.496 f4:2 !0.452 f4:2 !0.524 a4:2 |
!0.624 f4+d5:2 !0.608 g4+d5:2 !0.542 a4+d5:2 !0.519 bb4+d5:2 |
!0.488 c#4+a4:2 !0.462 d4+a4:2 !0.408 e4+a4:2 !0.403 f4+bb4:2 |
!0.422 g4+e5:6 %0.45:1.2 %1:0.88 !0.402 e5+g5:2 |
!0.402 d5+f5:6 %0.45:1.21 %1:0.92 !0.371 f5+a5:2 |
!0.367 c#5:6 %0.45:1.22 %1:0.95 !0.386 e5+a5:2 |
!0.444 d5+a5:2 r:2 !0.343 f4:2 !0.389 a4:2 |
!0.451 bb4:2 !0.391 bb4:2 !0.427 a4:2 !0.402 a4:2 |
!0.474 g4:2 !0.41 g4:2 !0.432 f4:2 !0.534 a4+d5:2 |
!0.582 a4+c#5:2 !0.567 a4+e5:2 !0.547 a4+d5:2 !0.505 f4+b4:2 |
!0.532 e4+a4:2 !0.548 a4+e5:2 !0.525 a4+d5:2 !0.491 f4+b4:2 |
!0.516 e4+a4:2 !0.466 eb4+a4:2 !0.473 d4+a4:4 |
!0.515 d4+g4:4 !0.359 d4:2 !0.463 c#4:2 |
!0.489 d4:2 !0.485 f4:2 !0.443 c4:4 |
!0.457 c4_:4 !0.354 c4:2 !0.493 b3:2 |
!0.512 c4:2 !0.508 e4:2 !0.448 bb3:4 |
!0.456 bb3_:4 !0.352 bb3:2 !0.489 a3:2 |
!0.509 bb3:2 !0.51 d4:2 !0.468 a3:4 |
!0.486 a3_:4 !0.378 a3:2 !0.525 g#3:2 |
!0.548 a3:2 !0.551 c#4:2 !0.505 c#4:2 !0.571 e4:2 |
!0.58 d4:4 !0.449 f4:2 !0.475 d4:2 |
!0.466 c#4:4 !0.308 c#4:2 !0.424 e4:2 |
!0.45 d4:4 !0.376 f4:2 !0.444 d4:2 |
!0.516 c#4:4 !0.447 c#4+e4:2 !0.499 c#4+e4:2 |
!0.691 d4+a4:4 !0.492 f4:2 !0.534 f4:2 |
!0.691 e4+a4:4 !0.543 c#4+g4:2 !0.584 c#4+g4:2 |
!0.605 d4+f4:2 !0.565 e4+g4:2 !0.581 e4+a4:2 !0.524 e4+a4:2 |
!0.609 f4+a4:4 !0.47 b4:2 !0.583 d5:2 |
!0.544 g4:2 !0.488 g4:2 !0.503 a4:2 !0.535 c5:2 |
!0.511 f4:2 !0.468 f4:2 !0.494 g4:2 !0.549 b4:2 |
!0.534 e4:2 !0.453 e4:2 !0.523 f#4:2 !0.568 a4:2 |
!0.543 d4:2 !0.487 c4:4 !0.39 c4:2 |
!0.603 d4:2 !0.511 d4:2 !0.585 e4:2 !0.538 e4:2 |
!0.489 a3:2 r:2 r:2 r:2 |
!0.559 c#4:2 !0.665 b4+e5:2 !0.584 b4+e5:2 !0.549 b4+e5:2 |
!0.517 a4+d5:2 r:2 r:2 r:2 |
!0.374 c#4:2 !0.464 bb4+e5:2 !0.43 bb4+e5:2 !0.446 bb4+e5:2 |
!0.457 a4+d5:2 r:6 |
r:2 !0.473 f4+g4:2 !0.449 f4+g4:2 !0.46 f4+g4:2 |
!0.563 eb4+g4:2 !0.413 eb4+g4:2 r:4 |
r:2 !0.513 eb4+f4:2 !0.483 eb4+f4:2 !0.495 eb4+f4:2 |
!0.607 d4+f4:2 !0.445 d4+f4:2 r:4 |
r:2 !0.528 d4+eb4:2 !0.484 d4+eb4:2 !0.482 d4+eb4:2 |
!0.627 c4+eb4:2 !0.448 c4+eb4:2 r:4 |
r:2 !0.507 c4+d4:2 !0.468 c4+d4:2 !0.473 c4+d4:2 |
!0.492 bb3+d4:2 r:2 !0.634 b3+f4:4 |
!0.558 b3+f4:2 !0.601 c#4+e4:2 !0.56 c#4+e4:2 !0.564 c#4+e4:2 |
!0.648 d4:2 !0.65 f#4:2 !0.696 a4:2 !0.669 g4:2 |
!0.722 f#4:2 !0.605 f#4:2 !0.698 a4:2 !0.669 g4:2 |
!0.721 f#4:4 !0.601 d4:4 |
!0.514 d4:2 !0.662 f#4:2 !0.676 d4+g4:2 !0.673 f4+g4:2 |
!0.737 e4+g4:2 !0.624 e4:2 !0.594 d4:2 !0.541 d4:2 |
!0.589 d4:2 !0.528 d4:2 !0.594 e4:2 !0.543 e4:2 |
!0.616 d4:2 !0.593 c#4:2 !0.551 d4:2 !0.548 d4:2 |
!0.549 d4:2 !0.54 bb3+d4:2 !0.54 a3+d4:2 !0.497 a3+d4:2 |
!0.513 bb3+d4:2 r:2 !0.497 bb3:2 !0.524 c4:2 |
!0.606 d4:2 !0.566 bb3+eb4:2 !0.533 c4:2 !0.563 a3+d4:2 |
!0.537 bb3+d4:2 r:2 !0.628 bb3+g4:2 !0.666 c4+g4:2 |
!0.652 d4+g4:2 !0.529 bb3+eb4:2 !0.548 c4+eb4:2 !0.456 c4+d4:2 |
!0.385 bb3+d4:8 %0.22:1.21 %0.45:1.17 %0.72:0.97 %1:0.54
`;
const ACC_II_3: string = `
r:2 |
r:8 |
r:2 !0.854 g2:2 !0.941 bb2:2 !0.991 c3:2 |
!1.007 d3:4 %0.45:1.2 %1:0.94 !0.717 d2:4 %0.45:1.2 %1:0.92 |
!0.87 g2:4 r:4 |
r:8 |
r:2 !0.82 g2:2 !0.865 bb2:2 !0.883 c3:2 |
!0.983 d3:4 !0.702 f2:4 |
!0.628 bb2:4 r:4 |
!0.902 d4:2 !0.731 d4:2 !0.723 d4:2 !0.793 e4:2 |
!0.881 f4:2 !0.676 f3:2 !0.631 f3:2 !0.759 a3:2 |
!0.866 bb3:2 !0.734 bb3:2 !0.746 bb3:2 !0.858 c#4:2 |
!0.976 d4:2 !0.683 d3:2 !0.637 d3:2 !0.733 f3:2 |
!0.832 g3:2 !0.689 g3:2 !0.681 g3:2 !0.768 a3:2 |
!0.858 bb3:2 !0.599 bb2:2 !0.547 bb2:2 !0.774 bb3:2 |
!0.779 bb3:2 !0.706 bb3:2 !0.704 bb3:2 !0.673 e3:2 |
!0.761 f3:2 !0.619 c3:2 !0.603 f2:2 !0.823 c4:2 |
!0.841 c4:2 !0.774 c4:2 !0.788 c4:2 !0.77 f#3:2 |
!0.884 g3:2 !0.664 bb2:2 !0.677 g2:2 !0.992 eb4:2 |
!1.029 eb4:2 !0.959 eb4:2 !0.977 eb4:2 !0.992 a3:2 |
!1.13 bb3:2 !0.937 f3:2 !0.793 bb2:2 !0.934 f3:2 |
!0.988 eb3:2 !0.84 c3:2 !0.772 c3:2 !0.981 g3:2 |
!1.026 f3:2 !0.874 d3:2 !0.786 d3:2 !0.922 g3:2 |
!0.847 c3:2 !0.699 c3:2 !0.765 c#3:2 !0.692 c#3:2 |
!0.828 d3:2 !0.811 f#3:2 !0.821 g3:2 !0.717 c#3:2 |
!0.813 d3:2 !0.812 f#3:2 !0.836 g3:2 !0.743 c#3:2 |
!0.852 d3:2 !0.696 d2:2 !0.895 g3:2 !0.998 b3:2 |
!1.151 c4:2 !0.819 c3:2 !1.025 a3:2 !1.135 c#4:2 |
!1.298 d4:2 !0.936 d3:2 !1.136 bb3:2 !1.052 bb3:2 |
!1.136 f3:2 !0.953 f3:2 !1.068 g3:2 !0.947 g3:2 |
!1.133 a3:2 !1.078 c#4:2 !1.02 d4:2 !0.821 g#3:2 |
!0.837 a3:2 !0.735 c#4:2 !0.684 d4:2 !0.58 g#3:2 |
!0.624 a3:2 !0.426 a2:2 !0.551 a3:2 !0.543 a3:2 |
!0.592 d3:2 !0.666 a3:2 !0.668 g3:2 !0.679 f#3:2 |
!0.792 g3:2 !0.598 g2:2 !0.77 g3:2 !0.716 g3:2 |
!0.735 c3:2 !0.788 g3:2 !0.759 f3:2 !0.744 e3:2 |
!0.834 f3:2 !0.603 f2:2 !0.71 d3:2 !0.656 d3:2 |
!0.84 f3:2 !0.702 f3:2 !0.706 f3:2 !0.711 f3:2 |
!0.84 e3:2 !0.608 e2:2 !0.777 e3:2 !0.721 e3:2 |
!0.85 eb3:2 !0.713 eb3:2 !0.717 eb3:2 !0.72 eb3:2 |
!0.844 d3:2 !0.626 d2:2 !0.772 d3:2 !0.71 d3:2 |
!0.779 d3:2 !0.708 d3:2 !0.707 d3:2 !0.705 d3:2 |
!0.803 c3:2 !0.631 c2:2 !0.723 c3:2 !0.66 c3:2 |
!0.821 d3:2 !0.681 d3:2 !0.761 e3:2 !0.683 e3:2 |
!0.813 f3:2 !0.576 f2:2 !0.692 f3:2 !0.611 f3:2 |
!0.732 g3:2 !0.587 g3:2 !0.652 a3:2 !0.603 a3:2 |
!0.739 bb3:2 !0.514 bb2:2 !0.686 bb3:2 !0.659 bb3:2 |
!0.805 a3:2 !0.7 a3:2 !0.719 a3:2 !0.73 a3:2 |
!0.852 g3:2 !0.725 g3:2 !0.719 g3:2 !0.71 g3:2 |
!0.805 f3:2 !0.668 f3:2 !0.714 e3:2 !0.671 e3:2 |
!0.837 f3:2 !0.714 f3:2 !0.781 e3:2 !0.764 e3:2 |
!0.991 f3:2 !0.868 f3:2 !0.906 f3:2 !0.938 f3:2 |
!1.033 c3:2 !0.887 c3:2 !1.27 c4:2 !1.176 c4:2 |
!1.293 g3:2 !1.088 g3:2 !1.093 g3:2 !1.091 g3:2 |
!1.353 a3:2 !1.247 bb3:2 !1.123 f3:2 !0.884 f2:2 |
!0.913 bb2:4 %0.45:1.2 %1:0.91 !0.723 bb2:2 !0.978 c3:2 |
!1.122 d3:2 !1.127 g3:2 !1.031 eb3:2 !1.083 f3:2 |
!0.902 bb2:4 %0.45:1.21 %1:0.92 !0.731 bb2:2 !0.991 c3:2 |
!1.136 d3:2 !1.143 g3:2 !1.004 c3:2 !1.107 f3:2 |
!0.902 bb2:6 %0.45:1.23 %1:0.53 r:2 |
r:8 |
r:2 !0.708 g2:2 !0.786 bb2:2 !0.832 c3:2 |
!0.855 d3:4 %0.45:1.2 %1:0.94 !0.613 d2:4 %0.45:1.2 %1:0.92 |
!0.755 g2:4 r:4 |
r:8 |
r:2 !0.714 g2:2 !0.754 bb2:2 !0.769 c3:2 |
!0.856 d3:4 !0.612 f2:4 |
!0.547 bb2:4 r:4 |
!0.786 d4:2 !0.637 d4:2 !0.629 d4:2 !0.691 e4:2 |
!0.767 f4:2 !0.589 f3:2 !0.55 f3:2 !0.661 a3:2 |
!0.754 bb3:2 !0.64 bb3:2 !0.649 bb3:2 !0.747 c#4:2 |
!0.85 d4:2 !0.595 d3:2 !0.555 d3:2 !0.639 f3:2 |
!0.725 g3:2 !0.6 g3:2 !0.593 g3:2 !0.669 a3:2 |
!0.747 bb3:2 !0.522 bb2:2 !0.477 bb2:2 !0.674 bb3:2 |
!0.679 bb3:2 !0.615 bb3:2 !0.614 bb3:2 !0.586 e3:2 |
!0.663 f3:2 !0.539 c3:2 !0.525 f2:2 !0.717 c4:2 |
!0.732 c4:2 !0.674 c4:2 !0.686 c4:2 !0.671 f#3:2 |
!0.77 g3:2 !0.578 bb2:2 !0.59 g2:2 !0.864 eb4:2 |
!0.896 eb4:2 !0.835 eb4:2 !0.851 eb4:2 !0.864 a3:2 |
!0.984 bb3:2 !0.816 f3:2 !0.69 bb2:2 !0.813 f3:2 |
!0.861 eb3:2 !0.732 c3:2 !0.672 c3:2 !0.855 g3:2 |
!0.894 f3:2 !0.761 d3:2 !0.684 d3:2 !0.803 g3:2 |
!0.737 c3:2 !0.609 c3:2 !0.666 c#3:2 !0.603 c#3:2 |
!0.722 d3:2 !0.707 f#3:2 !0.715 g3:2 !0.625 c#3:2 |
!0.708 d3:2 !0.707 f#3:2 !0.728 g3:2 !0.647 c#3:2 |
!0.742 d3:2 !0.606 d2:2 !0.779 g3:2 !0.869 b3:2 |
!1.003 c4:2 !0.713 c3:2 !0.893 a3:2 !0.988 c#4:2 |
!1.131 d4:2 !0.815 d3:2 !0.99 bb3:2 !0.917 bb3:2 |
!0.99 f3:2 !0.83 f3:2 !0.93 g3:2 !0.825 g3:2 |
!0.987 a3:2 !0.939 c#4:2 !0.889 d4:2 !0.715 g#3:2 |
!0.729 a3:2 !0.64 c#4:2 !0.596 d4:2 !0.505 g#3:2 |
!0.544 a3:2 !0.371 a2:2 !0.48 a3:2 !0.473 a3:2 |
!0.516 d3:2 !0.58 a3:2 !0.582 g3:2 !0.591 f#3:2 |
!0.689 g3:2 !0.521 g2:2 !0.671 g3:2 !0.623 g3:2 |
!0.64 c3:2 !0.686 g3:2 !0.661 f3:2 !0.648 e3:2 |
!0.727 f3:2 !0.525 f2:2 !0.618 d3:2 !0.571 d3:2 |
!0.731 f3:2 !0.611 f3:2 !0.615 f3:2 !0.62 f3:2 |
!0.732 e3:2 !0.53 e2:2 !0.677 e3:2 !0.628 e3:2 |
!0.741 eb3:2 !0.621 eb3:2 !0.625 eb3:2 !0.627 eb3:2 |
!0.735 d3:2 !0.546 d2:2 !0.672 d3:2 !0.618 d3:2 |
!0.679 d3:2 !0.617 d3:2 !0.616 d3:2 !0.614 d3:2 |
!0.7 c3:2 !0.55 c2:2 !0.63 c3:2 !0.575 c3:2 |
!0.715 d3:2 !0.593 d3:2 !0.663 e3:2 !0.595 e3:2 |
!0.708 f3:2 !0.502 f2:2 !0.602 f3:2 !0.532 f3:2 |
!0.638 g3:2 !0.511 g3:2 !0.568 a3:2 !0.525 a3:2 |
!0.644 bb3:2 !0.448 bb2:2 !0.597 bb3:2 !0.574 bb3:2 |
!0.701 a3:2 !0.61 a3:2 !0.626 a3:2 !0.636 a3:2 |
!0.742 g3:2 !0.632 g3:2 !0.626 g3:2 !0.619 g3:2 |
!0.701 f3:2 !0.582 f3:2 !0.622 e3:2 !0.585 e3:2 |
!0.729 f3:2 !0.622 f3:2 !0.68 e3:2 !0.665 e3:2 |
!0.863 f3:2 !0.756 f3:2 !0.789 f3:2 !0.817 f3:2 |
!0.9 c3:2 !0.773 c3:2 !1.106 c4:2 !1.024 c4:2 |
!1.126 g3:2 !0.947 g3:2 !0.952 g3:2 !0.95 g3:2 |
!1.178 a3:2 !1.086 bb3:2 !0.978 f3:2 !0.77 f2:2 |
!0.795 bb2:4 %0.45:1.2 %1:0.91 !0.629 bb2:2 !0.852 c3:2 |
!0.977 d3:2 !0.981 g3:2 !0.898 eb3:2 !0.943 f3:2 |
!0.786 bb2:4 %0.45:1.21 %1:0.92 !0.633 bb2:2 !0.856 c3:2 |
!0.981 d3:2 !0.988 g3:2 !0.864 c3:2 !0.953 f3:2 |
!0.772 bb2:6 %0.45:1.23 %1:0.63 r:2 |
r:8 |
r:2 !1.199 bb2:2 !1.332 d3:2 !1.193 eb3:2 |
!1.145 d3:4 %0.45:1.21 %1:0.93 !0.883 f2:4 %0.45:1.21 %1:0.92 |
!0.951 bb2:4 %0.45:1.2 %1:0.6 r:4 |
r:8 |
r:2 !0.949 g2:2 !1.012 bb2:2 !1.04 c3:2 |
!1.174 d3:4 !0.863 d2:4 |
!0.788 g2:4 r:4 |
!1.234 c#4:2 !1.017 c#4:2 !1.008 c#4:2 !1.007 c#4:2 |
!1.223 d4:2 !1.01 a3:2 !0.861 d3:2 !1.107 d4:2 |
!1.146 b3:2 !0.953 b3:2 !0.951 b3:2 !0.928 b3:2 |
!1.127 c4:2 !0.903 g3:2 !0.757 c3:2 !0.996 c4:2 |
!1.028 a3:2 !0.86 a3:2 !0.857 a3:2 !0.85 a3:2 |
!1.03 bb3:2 !0.834 f3:2 !0.702 bb2:2 !0.71 a2:2 |
!0.798 bb2:2 !0.776 c3:2 !0.835 d3:2 !0.903 e3:2 |
!1.046 f3:2 !1.021 g3:2 !1.083 a3:2 !0.866 b2:2 |
!1.002 c3:2 !0.97 d3:2 !1.024 e3:2 !1.073 f#3:2 |
!1.219 g3:2 !1.158 a3:2 !1.173 bb3:2 !0.945 c#3:2 |
!1.051 d3:2 !0.98 e3:2 !0.974 f3:2 !0.978 g3:2 |
!1.082 a3:2 !0.986 b3:2 !0.995 c#4:2 !0.984 d4:2 |
!0.737 a2:2 !0.844 a3:2 !0.765 a3:2 !0.758 a3:2 |
!0.688 a2:2 !0.818 a3:2 !0.759 a3:2 !0.766 a3:2 |
!0.703 a2:2 !0.837 a3:2 !0.775 a3:2 !0.789 a3:2 |
!0.883 f3:2 !0.751 f3:2 !0.779 d3:2 !0.739 d3:2 |
!0.8 g2:2 !0.949 g3:2 !0.765 f2:2 !0.956 f3:2 |
!0.879 e2:2 !0.979 e3:2 !0.825 d2:2 !0.948 d3:2 |
!0.924 a2:2 !1.176 c#4:2 !1.166 d4:2 !1.055 g#3:2 |
!1.165 a3:2 !1.102 c#4:2 !1.086 d4:2 !0.998 g#3:2 |
!1.108 a3:2 !0.757 a2:2 !0.936 f#3:2 !0.863 f#3:2 |
!1.064 g3:2 !0.756 g2:2 !0.987 g3:2 !0.911 g3:2 |
!1.056 f3:2 !0.907 d3:2 !0.983 f3:2 !0.91 f3:2 |
!1.004 f3:2 !0.792 f2:2 !1.009 f3:2 !0.932 f3:2 |
!1.07 eb3:2 !0.914 c3:2 !0.975 eb3:2 !0.902 eb3:2 |
!0.998 eb3:2 !0.782 eb2:2 !0.996 eb3:2 !0.93 eb3:2 |
!1.105 d3:2 !0.932 bb2:2 !1.035 d3:2 !0.972 d3:2 |
!1.093 d3:2 !0.856 d2:2 !1.114 d3:2 !1.042 d3:2 |
!1.24 c#3:2 !1.048 a2:2 !0.955 a2:2 !0.934 a2:2 |
!1.007 a2:2 !0.896 a2:2 !0.86 a2:2 !0.82 a2:2 |
!0.857 a2:2 !0.738 a2:2 !0.719 a2:2 !0.725 a2:2 |
!0.802 a2:2 !0.729 a2:2 !0.747 a2:2 !0.801 a2:2 |
!0.937 a2:2 !0.893 a2:2 !1.284 a3:2 !1.214 a3:2 |
!1.367 f3:2 !1.173 f3:2 !1.204 d3:2 !1.095 d3:2 |
!1.265 c#3:2 !1.055 c#3:2 !1.029 a2:2 !0.928 a2:2 |
!1.225 d3:2 !1.299 bb3:2 !1.251 a3:2 !0.933 a2:2 |
!1.129 d3:2 !1.24 d4:2 !1.101 g3:2 !1.175 b3:2 |
!1.279 c4:2 !0.837 a2:2 !0.999 f3:2 !1.084 a3:2 |
!1.217 bb3:2 !0.798 g2:2 !0.993 e3:2 !1.075 g3:2 |
!1.253 a3:2 !0.891 a2:2 !1.034 d3:2 !1.159 f#3:2 |
!1.327 g3:2 !0.943 g2:2 !1.018 a2:2 !0.956 a2:2 |
!1.202 bb2:2 !1.034 bb2:2 !1.217 c#3:2 !1.129 c#3:2 |
!1.394 d3:2 !1.044 d2:2 !1.45 bb3:2 !1.365 g3:2 |
!1.376 e3:2 !1.142 c#3:2 !1.002 c#3:2 !0.944 c#3:2 |
!1.084 d3:2 !0.733 d2:2 !0.998 bb3:2 !0.957 g3:2 |
!0.974 e3:2 !0.817 c#3:2 !0.759 c#3:2 !0.791 c#3:2 |
!1.003 d3:2 !0.744 d2:2 !0.97 d3:2 !0.923 d3:2 |
!1.07 b2:2 !0.922 b2:2 !0.941 b2:2 !0.953 b2:2 |
!1.178 c3:2 !0.863 c2:2 !1.087 c3:2 !1.015 c3:2 |
!1.154 a2:2 !0.978 a2:2 !0.991 a2:2 !1.005 a2:2 |
!1.244 bb2:2 !1.054 bb2:2 !1.044 bb2:2 !1.034 bb2:2 |
!1.156 g2:2 !0.956 g2:2 !0.944 g2:2 !0.932 g2:2 |
!1.153 a2:2 !0.957 a2:2 !0.945 a2:2 !0.947 a2:2 |
!1.056 f#2:2 !0.89 f#2:2 !0.894 f#2:2 !0.902 f#2:2 |
!1.114 g2:2 !0.949 g2:2 !1.341 g3:2 !1.257 g3:2 |
!1.097 e2:2 !1.414 g3:2 !1.312 g3:2 !1.316 g3:2 |
!1.45 f#3:2 !1.292 d3:2 !1.184 d3:2 !1.176 d3:2 |
!1.285 d3:2 !1.053 d2:2 !1.248 d3:2 !1.134 d3:2 |
!1.233 d3:2 !1.053 d2:2 !1.34 g3:2 !1.236 g3:2 |
!1.45 f#3:2 !1.196 d3:2 !1.338 g3:2 !1.237 g3:2 |
!1.45 c4:2 !1.36 c4:2 !1.416 bb3:2 !1.318 g3:2 |
!1.402 f#3:2 !1.15 d3:2 !1.378 c4:2 !1.254 c4:2 |
!1.441 bb3:2 !1.219 g3:2 !1.181 f#3:2 !1.135 e3:2 |
!1.198 d3:2 !1.209 g3:2 !1.088 d3:2 !0.911 d2:2 |
!0.893 g2:2 r:2 !0.96 g2:2 !1.022 a2:2 |
!1.163 bb2:2 !1.192 eb3:2 !1.052 a2:2 !1.197 d3:2 |
!0.985 g2:2 r:2 !1.055 g2:2 !1.077 a2:2 |
!1.176 bb2:2 !1.156 eb3:2 !0.983 a2:2 !1.018 d3:2 |
!0.734 g2:8 %0.22:1.21 %0.45:1.17 %0.72:1.01 %1:0.59 |
r:8 |
r:2 !1.084 bb2:2 !1.199 d3:2 !1.07 eb3:2 |
!1.024 d3:4 %0.45:1.21 %1:0.93 !0.785 f2:4 %0.45:1.21 %1:0.92 |
!0.838 bb2:4 %0.45:1.2 %1:0.6 r:4 |
r:8 |
r:2 !0.826 g2:2 !0.881 bb2:2 !0.906 c3:2 |
!1.023 d3:4 !0.752 d2:4 |
!0.686 g2:4 r:4 |
!1.075 c#4:2 !0.885 c#4:2 !0.878 c#4:2 !0.877 c#4:2 |
!1.066 d4:2 !0.88 a3:2 !0.75 d3:2 !0.964 d4:2 |
!0.998 b3:2 !0.83 b3:2 !0.829 b3:2 !0.808 b3:2 |
!0.982 c4:2 !0.787 g3:2 !0.659 c3:2 !0.867 c4:2 |
!0.895 a3:2 !0.749 a3:2 !0.746 a3:2 !0.741 a3:2 |
!0.897 bb3:2 !0.726 f3:2 !0.612 bb2:2 !0.619 a2:2 |
!0.695 bb2:2 !0.676 c3:2 !0.727 d3:2 !0.787 e3:2 |
!0.911 f3:2 !0.89 g3:2 !0.943 a3:2 !0.754 b2:2 |
!0.873 c3:2 !0.845 d3:2 !0.892 e3:2 !0.935 f#3:2 |
!1.062 g3:2 !1.009 a3:2 !1.022 bb3:2 !0.823 c#3:2 |
!0.915 d3:2 !0.854 e3:2 !0.848 f3:2 !0.852 g3:2 |
!0.942 a3:2 !0.859 b3:2 !0.866 c#4:2 !0.857 d4:2 |
!0.642 a2:2 !0.735 a3:2 !0.666 a3:2 !0.66 a3:2 |
!0.6 a2:2 !0.712 a3:2 !0.661 a3:2 !0.668 a3:2 |
!0.612 a2:2 !0.729 a3:2 !0.675 a3:2 !0.687 a3:2 |
!0.769 f3:2 !0.654 f3:2 !0.679 d3:2 !0.644 d3:2 |
!0.697 g2:2 !0.827 g3:2 !0.666 f2:2 !0.833 f3:2 |
!0.766 e2:2 !0.853 e3:2 !0.718 d2:2 !0.826 d3:2 |
!0.805 a2:2 !1.024 c#4:2 !1.015 d4:2 !0.919 g#3:2 |
!1.015 a3:2 !0.96 c#4:2 !0.946 d4:2 !0.869 g#3:2 |
!0.965 a3:2 !0.659 a2:2 !0.815 f#3:2 !0.751 f#3:2 |
!0.927 g3:2 !0.658 g2:2 !0.86 g3:2 !0.794 g3:2 |
!0.92 f3:2 !0.79 d3:2 !0.856 f3:2 !0.793 f3:2 |
!0.875 f3:2 !0.69 f2:2 !0.879 f3:2 !0.812 f3:2 |
!0.932 eb3:2 !0.796 c3:2 !0.849 eb3:2 !0.786 eb3:2 |
!0.87 eb3:2 !0.681 eb2:2 !0.867 eb3:2 !0.81 eb3:2 |
!0.963 d3:2 !0.812 bb2:2 !0.901 d3:2 !0.847 d3:2 |
!0.952 d3:2 !0.745 d2:2 !0.971 d3:2 !0.908 d3:2 |
!1.08 c#3:2 !0.913 a2:2 !0.832 a2:2 !0.813 a2:2 |
!0.877 a2:2 !0.781 a2:2 !0.749 a2:2 !0.714 a2:2 |
!0.747 a2:2 !0.642 a2:2 !0.626 a2:2 !0.632 a2:2 |
!0.699 a2:2 !0.635 a2:2 !0.651 a2:2 !0.698 a2:2 |
!0.816 a2:2 !0.778 a2:2 !1.118 a3:2 !1.057 a3:2 |
!1.19 f3:2 !1.022 f3:2 !1.049 d3:2 !0.954 d3:2 |
!1.101 c#3:2 !0.919 c#3:2 !0.896 a2:2 !0.809 a2:2 |
!1.067 d3:2 !1.132 bb3:2 !1.09 a3:2 !0.812 a2:2 |
!0.983 d3:2 !1.08 d4:2 !0.959 g3:2 !1.023 b3:2 |
!1.114 c4:2 !0.729 a2:2 !0.87 f3:2 !0.944 a3:2 |
!1.06 bb3:2 !0.695 g2:2 !0.865 e3:2 !0.936 g3:2 |
!1.091 a3:2 !0.776 a2:2 !0.9 d3:2 !1.01 f#3:2 |
!1.156 g3:2 !0.821 g2:2 !0.886 a2:2 !0.833 a2:2 |
!1.047 bb2:2 !0.9 bb2:2 !1.06 c#3:2 !0.983 c#3:2 |
!1.214 d3:2 !0.909 d2:2 !1.282 bb3:2 !1.189 g3:2 |
!1.198 e3:2 !0.995 c#3:2 !0.872 c#3:2 !0.822 c#3:2 |
!0.944 d3:2 !0.638 d2:2 !0.869 bb3:2 !0.834 g3:2 |
!0.849 e3:2 !0.711 c#3:2 !0.661 c#3:2 !0.689 c#3:2 |
!0.874 d3:2 !0.648 d2:2 !0.845 d3:2 !0.804 d3:2 |
!0.932 b2:2 !0.803 b2:2 !0.82 b2:2 !0.83 b2:2 |
!1.026 c3:2 !0.752 c2:2 !0.947 c3:2 !0.884 c3:2 |
!1.005 a2:2 !0.852 a2:2 !0.863 a2:2 !0.875 a2:2 |
!1.083 bb2:2 !0.918 bb2:2 !0.909 bb2:2 !0.901 bb2:2 |
!1.007 g2:2 !0.832 g2:2 !0.822 g2:2 !0.812 g2:2 |
!1.004 a2:2 !0.833 a2:2 !0.823 a2:2 !0.825 a2:2 |
!0.92 f#2:2 !0.776 f#2:2 !0.779 f#2:2 !0.785 f#2:2 |
!0.971 g2:2 !0.826 g2:2 !1.168 g3:2 !1.095 g3:2 |
!0.955 e2:2 !1.232 g3:2 !1.143 g3:2 !1.146 g3:2 |
!1.344 f#3:2 !1.125 d3:2 !1.031 d3:2 !1.024 d3:2 |
!1.119 d3:2 !0.917 d2:2 !1.087 d3:2 !0.987 d3:2 |
!1.074 d3:2 !0.917 d2:2 !1.167 g3:2 !1.077 g3:2 |
!1.265 f#3:2 !1.041 d3:2 !1.165 g3:2 !1.078 g3:2 |
!1.424 c4:2 !1.185 c4:2 !1.234 bb3:2 !1.148 g3:2 |
!1.221 f#3:2 !1.001 d3:2 !1.2 c4:2 !1.092 c4:2 |
!1.255 bb3:2 !1.062 g3:2 !1.029 f#3:2 !0.989 e3:2 |
!1.043 d3:2 !1.053 g3:2 !0.948 d3:2 !0.794 d2:2 |
!0.777 g2:2 r:2 !0.836 g2:2 !0.89 a2:2 |
!1.013 bb2:2 !1.038 eb3:2 !0.916 a2:2 !1.042 d3:2 |
!0.858 g2:2 r:2 !0.921 g2:2 !0.945 a2:2 |
!1.039 bb2:2 !1.021 eb3:2 !0.864 a2:2 !0.896 d3:2 |
!0.646 g2:8 %0.22:1.21 %0.45:1.17 %0.72:0.97 %1:0.54
`;
const ACC_III_1: string = `
!0.715 g4:4 %0.22:1.19 %0.45:1.27 %0.72:1.18 %1:0.92 !0.499 g4:4 %0.22:1.19 %0.45:1.27 %0.72:1.09 %1:0.6 r:2 !0.619 f#4:2 %0.45:1.24 %1:0.92 !0.681 bb4:2 %0.45:1.24 %1:0.92 !0.636 d5:2 %0.45:1.24 %1:0.6 |
r:2 !0.491 a4:2 %0.45:1.23 %1:0.6 r:2 !0.651 c5:2 %0.45:1.23 %1:0.6 r:2 !0.607 g4:2 %0.45:1.23 %1:0.92 !0.649 bb4:2 %0.45:1.23 %1:0.92 !0.702 d5:2 %0.45:1.23 %1:0.92 |
!0.734 g5:4 %0.22:1.2 %0.45:1.27 %0.72:1.17 %1:0.91 !0.578 a5:4 %0.22:1.2 %0.45:1.27 %0.72:1.08 %1:0.59 r:2 !0.586 bb4:2 %0.45:1.23 %1:0.91 !0.623 d5:2 %0.45:1.23 %1:0.9 !0.549 f5:2 %0.45:1.23 %1:0.59 |
r:2 !0.531 g5:2 %0.45:1.24 %1:0.59 r:2 !0.406 g5:2 %0.45:1.24 %1:0.57 r:2 !0.398 g5:2 %0.45:1.24 %1:0.57 r:2 !0.364 f5:2 %0.45:1.23 %1:0.6 |
r:2 !0.36 eb5:2 %0.45:1.22 %1:0.6 r:2 !0.368 eb5:2 %0.45:1.22 %1:0.63 r:2 !0.497 eb5:2 %0.45:1.21 %1:0.62 r:2 !0.517 d5:2 %0.45:1.22 %1:0.61 |
r:2 !0.425 bb4:2 %0.45:1.22 %1:0.61 r:2 !0.45 bb4:2 %0.45:1.22 %1:0.59 r:2 !0.397 f4:2 %0.45:1.21 %1:0.59 r:2 !0.441 c5:2 %0.45:1.21 %1:0.89 |
!0.506 bb4:2 !0.401 bb4:2 !0.38 bb4:2 !0.377 a4:2 !0.302 bb4:6 %0.45:1.2 %1:0.51 r:2 |
!0.309 g5:2 r:2 !0.245 d5:2 r:2 |
!0.264 bb4:2 r:2 !0.24 g4:2 r:2 |
!0.317 bb4:2 r:2 !0.296 g4:2 r:2 |
!0.308 d4:2 r:2 !0.302 d4:2 r:2 |
r:4 !0.487 g4:4 |
!0.546 g4:4 !0.404 f#4:2 r:2 |
r:4 !0.676 bb4:4 |
!0.682 bb4:4 !0.464 a4:2 r:2 |
r:4 !0.645 c5:4 |
!0.62 c5:4 !0.411 b4:2 r:2 |
r:8 |
!0.727 d5:4 !0.557 d6:2 r:2 |
r:8 |
!0.818 d5:4 !0.584 d6:2 r:2 |
!0.609 g4:8 %0.45:1.21 %1:0.91 |
!0.633 a4:8 %0.45:1.22 %1:0.91 |
!0.647 a4:8 %0.45:1.21 %1:0.89 |
!0.597 g4:8 %0.45:1.2 %1:0.89 |
!0.59 g4:8 %0.45:1.2 %1:0.92 |
!0.556 f#4:2 !0.622 g4:2 !0.651 a4:2 !0.625 g4:2 |
!0.674 f#4:2 !0.635 g4:2 !0.662 a4:2 !0.631 g4:2 |
!0.581 f#4:2 r:6 |
r:2 !0.542 d4:2 !0.557 eb4:2 !0.644 f4:2 |
!0.533 eb4:2 r:6 |
r:2 !0.626 e4:2 !0.649 f4:2 !0.748 g4:2 |
!0.629 f4:2 r:6 |
!0.708 a4:8 %0.45:1.22 %1:0.89 |
!0.702 bb4:8 %0.45:1.21 %1:0.89 |
!0.595 e4:8 %0.45:1.23 %1:0.93 |
!0.461 e4:2 r:6 |
r:4 !0.591 a3:2 !0.657 c#4:2 |
!0.587 e4:4 %0.45:1.2 %1:0.61 r:4 |
r:4 !0.621 a3:2 !0.698 d4:2 |
!0.695 f4:4 r:4 |
r:4 !0.698 d4:2 !0.754 f#4:2 |
!0.747 a4:4 r:4 |
r:4 !0.675 d4:2 !0.747 g4:2 |
!0.743 bb4:4 r:4 |
r:4 !0.699 e4:2 !0.756 g#4:2 |
!0.75 b4:4 r:4 |
r:4 !0.658 e4:2 !0.724 a4:2 |
!0.709 c5:4 r:4 |
r:4 !0.684 a4:2 !0.734 c#5:2 |
!0.722 e5:4 r:4 |
r:4 !0.592 a4:2 !0.645 d5:2 |
!0.552 f5:4 %0.45:1.21 %1:0.59 r:4 |
r:4 !0.522 a4:2 !0.607 e5:2 |
!0.668 g5:4 %0.45:1.23 %1:0.6 r:4 |
!0.63 a5:4 %0.22:1.2 %0.45:1.27 %0.72:1.17 %1:0.91 !0.446 g5:4 %0.22:1.23 %0.45:1.27 %0.72:1.06 %1:0.57 r:2 !0.404 c#5:2 %0.45:1.25 %1:0.58 r:2 !0.423 d5:2 %0.45:1.25 %1:0.88 |
!0.372 a4:4 %0.22:1.26 %0.45:1.27 %0.72:1.13 %1:0.83 !0.221 g4:4 %0.22:1.19 %0.45:1.27 %0.72:1.09 %1:0.6 r:2 !0.283 g4:2 %0.45:1.24 %1:0.6 r:2 !0.324 f4:2 %0.45:1.24 %1:0.96 |
!0.49 d5:4 %0.22:1.14 %0.45:1.27 %0.72:1.22 %1:0.99 !0.395 d5:4 %0.22:1.17 %0.45:1.27 %0.72:1.11 %1:0.63 r:2 !0.376 e4:2 %0.45:1.23 %1:0.61 r:2 !0.518 g4:2 %0.45:1.23 %1:0.92 |
!0.431 f4:2 %0.45:1.24 %1:0.92 !0.473 d5:2 %0.45:1.24 %1:0.92 !0.487 d5:2 %0.45:1.24 %1:0.9 !0.493 c#5:2 %0.45:1.24 %1:0.9 !0.403 d5:8 %0.22:1.2 %0.45:1.22 %0.72:0.98 %1:0.5 |
r:2 !0.281 c5:2 %0.45:1.25 %1:0.58 r:2 !0.302 c5:2 %0.45:1.25 %1:0.59 r:2 !0.252 bb4:2 %0.45:1.23 %1:0.59 r:2 !0.274 a4:2 %0.45:1.23 %1:0.91 |
!0.262 bb4:2 %0.45:1.2 %1:0.91 !0.255 d5:2 %0.45:1.2 %1:0.91 !0.265 d5:2 %0.45:1.2 %1:0.91 !0.274 c#5:2 %0.45:1.2 %1:0.91 !0.233 d5:6 %0.45:1.23 %1:0.57 r:2 |
!0.281 d6:2 r:2 !0.247 a5:2 r:2 |
!0.25 f5:2 r:2 !0.22 d5:2 r:2 |
!0.281 f5:2 r:2 !0.268 d5:2 r:2 |
!0.314 a4:2 r:2 !0.32 f4:2 r:2 |
r:4 !0.525 d5:4 %0.45:1.21 %1:0.97 |
!0.577 d5:4 %0.45:1.2 %1:0.96 !0.481 c#5:2 r:2 |
r:4 !0.782 f5:4 |
!0.799 f5:4 !0.562 e5:2 r:2 |
r:4 !0.837 g5:4 |
!0.866 g5:4 !0.604 f5:2 r:2 |
!0.89 d5:4 !0.787 c5:4 |
!0.887 c5:4 !0.776 bb4:4 |
!0.861 bb4:4 !0.757 a4:4 |
!0.833 a4:4 !0.598 g4:2 !0.743 bb4:2 |
!0.775 a4:2 !0.7 bb4:2 !0.766 c5:2 !0.645 bb4:2 |
!0.557 a4:4 r:2 !0.555 bb4:2 |
!0.584 a4:2 !0.532 bb4:2 !0.597 c5:2 !0.521 bb4:2 |
!0.422 a4:6 %0.45:1.2 %1:0.61 r:2 |
r:2 !0.549 b4:2 !0.596 d5:2 !0.709 f5:2 |
!0.703 eb5:2 !0.6 eb5_:2 !0.612 eb5_:2 !0.622 eb5_:2 |
!0.757 eb5:2 !0.652 c5:2 !0.732 f5:2 !0.771 eb5:2 |
!0.768 d5:2 !0.641 d5_:2 !0.644 d5_:2 !0.646 d5_:2 |
!0.777 d5:2 !0.645 bb4:2 !0.727 eb5:2 !0.776 d5:2 |
!0.755 c5:2 !0.626 c5_:2 !0.617 c5_:2 !0.604 c5_:2 |
!0.709 c5:2 !0.589 a4:2 !0.655 d5:2 !0.693 c5:2 |
!0.512 bb4:4 %0.45:1.2 %1:0.6 r:4 |
r:4 !0.571 g3:2 !0.595 bb3:2 |
!0.587 d4:4 %0.45:1.2 %1:0.63 r:4 |
r:4 !0.712 g3:2 !0.826 c4:2 |
!0.849 eb4:4 r:4 |
r:4 !0.812 a3:2 !0.876 c#4:2 |
!0.861 e4:4 r:4 |
r:4 !0.744 a3:2 !0.817 d4:2 |
!0.799 f4:4 r:4 |
r:4 !0.779 d4:2 !0.84 f#4:2 |
!0.83 a4:4 r:4 |
r:4 !0.72 d4:2 !0.797 g4:2 |
!0.7 bb4:4 %0.45:1.21 %1:0.6 r:4 |
r:4 !0.673 d4:2 !0.783 a4:2 |
!0.857 c5:4 %0.45:1.23 %1:0.59 r:4 |
!0.738 d5:4 %0.22:1.22 %0.45:1.27 %0.72:1.16 %1:0.88 !0.521 d5:4 %0.22:1.24 %0.45:1.27 %0.72:1.05 %1:0.56 r:2 !0.42 f#4:2 %0.45:1.25 %1:0.58 r:2 !0.463 g4:2 %0.45:1.25 %1:0.9 |
!0.449 g4:4 %0.22:1.22 %0.45:1.27 %0.72:1.16 %1:0.89 !0.347 a4:4 %0.22:1.17 %0.45:1.27 %0.72:1.1 %1:0.62 r:2 !0.401 f#4:2 %0.45:1.24 %1:0.61 r:2 !0.508 g4:2 %0.45:1.24 %1:0.94 |
!0.651 g5:4 %0.22:1.17 %0.45:1.27 %0.72:1.2 %1:0.95 !0.613 g5:4 %0.22:1.18 %0.45:1.27 %0.72:1.1 %1:0.61 r:2 !0.579 a4:2 %0.45:1.22 %1:0.6 r:2 !0.729 c5:2 %0.45:1.22 %1:0.92 |
!0.617 bb4:2 %0.45:1.23 %1:0.92 !0.59 c5:2 %0.45:1.23 %1:0.92 !0.655 bb4:2 %0.45:1.23 %1:0.92 !0.607 bb4_:2 %0.45:1.23 %1:0.92 !0.541 g4:8 %0.22:1.19 %0.45:1.27 %0.72:1.09 %1:0.6 |
r:2 !0.463 f4:2 %0.45:1.24 %1:0.6 r:2 !0.595 f4:2 %0.45:1.24 %1:0.6 r:2 !0.525 eb4:2 %0.45:1.22 %1:0.6 r:2 !0.569 d4:2 %0.45:1.23 %1:0.9 |
!0.616 eb4:2 !0.505 c4:2 !0.497 d4:2 !0.419 d4:2 !0.31 d4:6 %0.45:1.18 %1:0.47 r:2 |
r:4 !0.257 d5:2 r:2 |
!0.256 bb4:2 r:2 !0.22 g4:2 r:2 |
r:4 !0.29 eb5:2 r:2 |
!0.342 c5:2 r:2 !0.307 g4:2 r:2 |
r:4 !0.467 d5:2 r:2 |
!0.543 bb4:2 r:2 !0.519 g4:2 r:2 |
r:4 !0.692 g4:4 |
!0.549 f#4:2 r:6 |
r:4 !0.598 a4:2 r:2 |
!0.709 f#4:4 !0.426 d4_:2 r:2 |
r:4 !0.612 bb4:2 r:2 |
!0.745 g4:4 !0.429 d4:2 r:2 |
r:4 !0.585 a4:2 r:2 |
!0.697 f#4:4 !0.404 d4_:2 r:2 |
r:4 !0.554 bb4:2 r:2 |
!0.639 g4:4 !0.645 d5:4 |
!0.687 eb5:4 !0.483 c6:2 r:2 |
!0.58 a4:4 !0.657 eb5:4 |
!0.668 d5:4 !0.51 bb5:2 r:2 |
!0.599 g4:4 !0.708 d5:4 |
!0.692 c5:4 !0.554 a5:2 r:2 |
!0.628 f#4:4 !0.717 c5:4 |
!0.696 bb4:4 !0.773 g5:4 |
!0.804 d5:4 !0.687 d5_:4 |
!0.564 d5:2 r:2 !0.626 eb4:4 |
!0.708 d4:4 !0.429 d4_:2 r:2 |
r:8 |
!0.616 d4:4 %0.45:1.21 %1:0.92 !0.601 d5:2 r:2 |
r:8 |
!0.686 d4:4 %0.45:1.22 %1:0.91 !0.625 d5:2 r:2 |
!0.694 eb5:4 %0.45:1.24 %1:0.89 !0.654 g5:4 %0.45:1.24 %1:0.9 !0.71 f#5:4 %0.45:1.25 %1:0.89 !0.729 f5:4 %0.45:1.25 %1:0.91 |
!0.716 e5:4 %0.45:1.26 %1:0.91 !0.637 eb5:4 %0.45:1.26 %1:0.92 !0.635 d5:8 %0.22:1.19 %0.45:1.27 %0.72:1.16 %1:0.9 |
!0.451 d5:4 %0.22:1.19 %0.45:1.27 %0.72:1.16 %1:0.91 !0.416 c5:2 %0.45:1.22 %1:0.9 !0.499 bb4:2 %0.45:1.22 %1:0.89 !0.478 a4:4 %0.22:1.23 %0.45:1.27 %0.72:1.14 %1:0.87 !0.403 g4:4 %0.22:1.25 %0.45:1.27 %0.72:1.12 %1:0.83 |
!0.341 g4:4 %0.45:1.27 %1:0.8 !0.28 f#4:4 %0.45:1.27 %1:0.86 !0.22 g4:14 %0.22:1.14 %0.45:1.18 %0.72:1 %1:0.55
`;
const ACC_III_2: string = `
!0.607 bb3+d4:4 %0.22:1.19 %0.45:1.27 %0.72:1.18 %1:0.92 !0.439 g3+c4:4 %0.22:1.19 %0.45:1.27 %0.72:1.09 %1:0.6 r:2 !0.541 d4:2 %0.45:1.24 %1:0.92 !0.593 d4+f#4:2 %0.45:1.24 %1:0.92 !0.517 d4+g4:2 %0.45:1.24 %1:0.6 |
r:2 !0.447 eb4+g4:2 %0.45:1.23 %1:0.6 r:2 !0.495 d4+f#4:2 %0.45:1.23 %1:0.6 r:2 r:2 !0.576 g4:2 %0.45:1.23 %1:0.92 !0.607 g4+bb4:2 %0.45:1.23 %1:0.92 |
!0.622 bb4+d5:4 %0.22:1.2 %0.45:1.27 %0.72:1.17 %1:0.91 !0.523 f4+c5+eb5:4 %0.22:1.2 %0.45:1.27 %0.72:1.08 %1:0.59 r:2 !0.492 f4:2 %0.45:1.23 %1:0.91 !0.535 f4+bb4:2 %0.45:1.23 %1:0.9 !0.482 bb4+d5:2 %0.45:1.23 %1:0.59 |
r:2 !0.455 g4+bb4+eb5:2 %0.45:1.24 %1:0.59 r:2 !0.348 g4+bb4+eb5:2 %0.45:1.24 %1:0.57 r:2 !0.341 g4+bb4+eb5:2 %0.45:1.24 %1:0.57 r:2 !0.323 f4+bb4+d5:2 %0.45:1.23 %1:0.6 |
r:2 !0.305 g4+bb4:2 %0.45:1.22 %1:0.6 r:2 !0.311 g4+bb4:2 %0.45:1.22 %1:0.63 r:2 !0.421 g4+bb4:2 %0.45:1.21 %1:0.62 r:2 !0.447 f4+bb4:2 %0.45:1.22 %1:0.61 |
r:2 !0.361 f4:2 %0.45:1.22 %1:0.61 r:2 !0.366 g4:2 %0.45:1.22 %1:0.59 r:2 !0.336 c4:2 %0.45:1.21 %1:0.59 r:2 !0.358 eb4+f4:2 %0.45:1.21 %1:0.89 |
!0.429 d4+f4:2 !0.387 c4+g4:2 !0.351 c4+f4:2 !0.301 c4+f4:2 !0.256 d4+f4:6 %0.45:1.2 %1:0.51 r:2 |
!0.265 bb4+d5:2 r:2 !0.22 g4+bb4:2 r:2 |
!0.234 d4+g4:2 r:2 !0.22 bb3+d4:2 r:2 |
!0.28 g4:2 r:2 !0.251 d4:2 r:2 |
!0.268 bb3:2 r:2 !0.262 g3+bb3:2 r:2 |
r:4 !0.413 bb3+d4:4 |
!0.504 a3+d4:4 !0.324 a3_+d4_:2 r:2 |
r:4 !0.576 d4+f4:4 |
!0.64 c4+f4:4 !0.376 c4_+f4_:2 r:2 |
r:4 !0.556 eb4+g4:4 |
!0.584 d4+g4:4 !0.332 d4_+g4_:2 r:2 |
r:8 |
r:4 !0.569 f5+a5:2 r:2 |
r:8 |
r:4 !0.596 f5+a5:2 r:2 |
!0.552 eb4:8 %0.45:1.21 %1:0.91 |
!0.551 eb4:8 %0.45:1.22 %1:0.91 |
!0.55 d4:8 %0.45:1.21 %1:0.89 |
!0.537 d4:8 %0.45:1.2 %1:0.89 |
!0.502 c4:8 %0.45:1.2 %1:0.92 |
!0.451 a3:2 !0.507 bb3:2 !0.58 c4:2 !0.509 bb3:2 |
!0.549 a3:2 !0.515 bb3:2 !0.585 c4:2 !0.508 bb3:2 |
!0.467 a3:2 r:6 |
r:2 !0.502 b3:2 !0.516 c4:2 !0.545 d4:2 |
!0.496 c4:2 r:6 |
r:2 !0.566 c#4:2 !0.583 d4:2 !0.614 e4:2 |
!0.56 d4:2 r:6 |
!0.576 d4:8 %0.45:1.22 %1:0.89 |
!0.508 d4:8 %0.45:1.21 %1:0.89 |
!0.533 bb3+d4:8 %0.45:1.23 %1:0.93 |
!0.434 a3+c#4:2 r:6 |
r:4 r:2 r:2 |
!0.497 c#4:4 %0.45:1.2 %1:0.61 r:4 |
r:4 r:2 r:2 |
!0.58 d4:4 r:4 |
r:4 r:2 r:2 |
!0.628 d4+f#4:4 r:4 |
r:4 r:2 r:2 |
!0.559 d4:4 r:4 |
r:4 r:2 r:2 |
!0.628 e4+g#4:4 r:4 |
r:4 r:2 r:2 |
!0.595 e4+a4:4 r:4 |
r:4 r:2 r:2 |
!0.592 a4+c#5:4 r:4 |
r:4 r:2 r:2 |
!0.461 a4+d5:4 %0.45:1.21 %1:0.59 r:4 |
r:4 r:2 r:2 |
!0.535 a4+e5:4 %0.45:1.23 %1:0.6 r:4 |
!0.514 a4+d5:4 %0.22:1.2 %0.45:1.27 %0.72:1.17 %1:0.91 !0.393 b4+e5:4 %0.22:1.23 %0.45:1.27 %0.72:1.06 %1:0.57 r:2 !0.367 g4:2 %0.45:1.25 %1:0.58 r:2 !0.329 f4:2 %0.45:1.25 %1:0.88 |
!0.301 d4:4 %0.22:1.26 %0.45:1.27 %0.72:1.13 %1:0.83 !0.198 e4:4 %0.22:1.19 %0.45:1.27 %0.72:1.09 %1:0.6 r:2 !0.216 c#4:2 %0.45:1.24 %1:0.6 r:2 !0.292 d4:2 %0.45:1.24 %1:0.96 |
!0.419 d4+a4:4 %0.22:1.14 %0.45:1.27 %0.72:1.22 %1:0.99 !0.373 d4+bb4:4 %0.22:1.17 %0.45:1.27 %0.72:1.11 %1:0.63 r:2 !0.339 c#4:2 %0.45:1.23 %1:0.61 r:2 !0.425 a3+e4:2 %0.45:1.23 %1:0.92 |
!0.384 a3+d4:2 %0.45:1.24 %1:0.92 !0.385 d4+g4:2 %0.45:1.24 %1:0.92 !0.45 e4+a4:2 %0.45:1.24 %1:0.9 !0.394 e4+a4:2 %0.45:1.24 %1:0.9 !0.343 f4+a4:8 %0.22:1.2 %0.45:1.22 %0.72:0.98 %1:0.5 |
r:2 !0.229 a4:2 %0.45:1.25 %1:0.58 r:2 !0.23 f#4:2 %0.45:1.25 %1:0.59 r:2 !0.199 d4:2 %0.45:1.23 %1:0.59 r:2 !0.245 f#4:2 %0.45:1.23 %1:0.91 |
!0.234 d4+g4:2 %0.45:1.2 %1:0.91 !0.194 d4+g4:2 %0.45:1.2 %1:0.91 !0.245 e4+a4:2 %0.45:1.2 %1:0.91 !0.22 e4+a4:2 %0.45:1.2 %1:0.91 !0.198 f4+a4:6 %0.45:1.23 %1:0.57 r:2 |
!0.241 f5+a5:2 r:2 !0.22 d5+f5:2 r:2 |
!0.222 a4+d5:2 r:2 !0.22 f4+a4:2 r:2 |
!0.248 a4+d5:2 r:2 !0.227 f4+a4:2 r:2 |
!0.273 d4+f4:2 r:2 !0.274 a3+d4:2 r:2 |
r:4 !0.444 f4+a4:4 %0.45:1.21 %1:0.97 |
!0.532 e4+a4:4 %0.45:1.2 %1:0.96 !0.384 e4_+a4_:2 r:2 |
r:4 !0.678 a4+c5:4 |
!0.76 g4+c5:4 !0.464 g4_+c5_:2 r:2 |
r:4 !0.744 bb4+d5:4 |
!0.843 a4+d5:4 !0.519 a4_+d5_:2 r:2 |
!0.703 eb4:4 !0.647 eb4_:4 |
!0.704 d4:4 !0.597 d4_:4 |
!0.681 c4:4 !0.612 c4_:4 |
!0.633 bb3:4 !0.441 bb3_:2 !0.684 g4:2 |
!0.714 f#4:2 !0.639 g4:2 !0.64 a4:2 !0.588 g4:2 |
!0.51 f#4:4 r:2 !0.502 g4:2 |
!0.529 f#4:2 !0.477 g4:2 !0.492 a4:2 !0.466 g4:2 |
!0.379 f#4:6 %0.45:1.2 %1:0.61 r:2 |
r:2 !0.477 g4:2 !0.448 g4_:2 !0.461 g4_:2 |
!0.52 g4:2 !0.485 g4:2 !0.597 c5:2 !0.635 bb4:2 |
!0.638 a4:2 !0.541 a4_:2 !0.548 a4_:2 !0.553 a4_:2 |
!0.667 a4:2 !0.556 f4:2 !0.623 bb4:2 !0.667 a4:2 |
!0.646 g4:2 !0.542 g4_:2 !0.539 g4_:2 !0.533 g4_:2 |
!0.641 g4:2 !0.571 eb4:2 !0.59 a4:2 !0.604 g4:2 |
!0.583 f#4:2 !0.477 f#4_:2 !0.471 f#4_:2 !0.47 f#4_:2 |
!0.443 d4+g4:4 %0.45:1.2 %1:0.6 r:4 |
r:4 r:2 r:2 |
!0.481 bb3:4 %0.45:1.2 %1:0.63 r:4 |
r:4 r:2 r:2 |
!0.622 g3:4 r:4 |
r:4 r:2 r:2 |
!0.725 c#4:4 r:4 |
r:4 r:2 r:2 |
!0.67 a3+d4:4 r:4 |
r:4 r:2 r:2 |
!0.681 d4+f#4:4 r:4 |
r:4 r:2 r:2 |
!0.587 d4+g4:4 %0.45:1.21 %1:0.6 r:4 |
r:4 r:2 r:2 |
!0.687 d4+a4:4 %0.45:1.23 %1:0.59 r:4 |
!0.599 d4+g4:4 %0.22:1.22 %0.45:1.27 %0.72:1.16 %1:0.88 !0.437 eb4+a4:4 %0.22:1.24 %0.45:1.27 %0.72:1.05 %1:0.56 r:2 !0.38 c4:2 %0.45:1.25 %1:0.58 r:2 !0.36 bb3:2 %0.45:1.25 %1:0.9 |
!0.414 d4:4 %0.22:1.22 %0.45:1.27 %0.72:1.16 %1:0.89 !0.288 eb4:4 %0.22:1.17 %0.45:1.27 %0.72:1.1 %1:0.62 r:2 !0.367 c4:2 %0.45:1.24 %1:0.61 r:2 !0.394 bb3:2 %0.45:1.24 %1:0.94 |
!0.558 g4+d5:4 %0.22:1.17 %0.45:1.27 %0.72:1.2 %1:0.95 !0.524 g4+e5:4 %0.22:1.18 %0.45:1.27 %0.72:1.1 %1:0.61 r:2 !0.476 f#4:2 %0.45:1.22 %1:0.6 r:2 !0.596 d4+a4:2 %0.45:1.22 %1:0.92 |
!0.55 d4+g4:2 %0.45:1.23 %1:0.92 !0.504 c4+g4:2 %0.45:1.23 %1:0.92 !0.585 d4+g4:2 %0.45:1.23 %1:0.92 !0.576 d4+f#4:2 %0.45:1.23 %1:0.92 !0.461 bb3+d4:8 %0.22:1.19 %0.45:1.27 %0.72:1.09 %1:0.6 |
r:2 !0.41 d4:2 %0.45:1.24 %1:0.6 r:2 !0.454 b3:2 %0.45:1.24 %1:0.6 r:2 !0.413 g3:2 %0.45:1.22 %1:0.6 r:2 !0.51 b3:2 %0.45:1.23 %1:0.9 |
!0.49 g3:2 !0.398 g3:2 !0.372 g3:2 !0.39 a3:2 !0.296 bb3:6 %0.45:1.18 %1:0.47 r:2 |
r:4 !0.22 bb4:2 r:2 |
!0.228 g4:2 r:2 !0.22 bb3:2 r:2 |
r:4 !0.251 c5:2 r:2 |
!0.291 g4:2 r:2 !0.269 eb4:2 r:2 |
r:4 !0.406 bb4:2 r:2 |
!0.482 g4:2 r:2 !0.397 bb3:2 r:2 |
r:4 !0.577 bb3+d4:4 |
!0.471 a3+d4:2 r:6 |
r:4 !0.523 f#4:2 r:2 |
!0.523 d4:4 r:2 r:2 |
r:4 !0.528 g4:2 r:2 |
!0.616 d4:4 !0.362 bb3:2 r:2 |
r:4 !0.511 f#4:2 r:2 |
!0.514 d4:4 r:2 r:2 |
r:4 !0.494 g4:2 r:2 |
!0.541 d4:4 !0.56 bb4:4 |
!0.585 bb4:4 !0.374 bb4_:2 r:2 |
r:4 !0.501 a4_:4 |
!0.571 a4:4 !0.38 a4_:2 r:2 |
r:4 !0.531 g4_:4 |
!0.595 g4:4 !0.402 g4_:2 r:2 |
r:4 !0.556 f#4_:4 |
!0.629 d4+g4:4 !0.662 bb4+d5:4 |
!0.683 a4:4 !0.597 f#4:4 |
!0.499 g4:2 r:2 !0.53 bb3:4 |
!0.586 a3:4 !0.359 a3:2 r:2 |
r:8 |
r:4 !0.587 f#4+a4:2 r:2 |
r:8 |
r:4 !0.586 f#4+a4:2 r:2 |
!0.571 g4+c5:4 %0.45:1.24 %1:0.89 !0.53 g4_+eb5:4 %0.45:1.24 %1:0.9 !0.579 g4_+d5:4 %0.45:1.25 %1:0.89 !0.523 g4+d5:4 %0.45:1.25 %1:0.91 |
!0.597 g4+c5:4 %0.45:1.26 %1:0.91 !0.5 g4+c5:4 %0.45:1.26 %1:0.92 !0.609 a4+c5:8 %0.22:1.19 %0.45:1.27 %0.72:1.16 %1:0.9 |
!0.418 bb4:4 %0.22:1.19 %0.45:1.27 %0.72:1.16 %1:0.91 !0.363 a4:2 %0.45:1.22 %1:0.9 !0.399 g4:2 %0.45:1.22 %1:0.89 !0.417 f#4:4 %0.22:1.23 %0.45:1.27 %0.72:1.14 %1:0.87 !0.335 bb3+d4:4 %0.22:1.25 %0.45:1.27 %0.72:1.12 %1:0.83 |
!0.316 bb3+eb4:4 %0.45:1.27 %1:0.8 !0.239 a3+d4:4 %0.45:1.27 %1:0.86 !0.194 bb3+d4:14 %0.22:1.14 %0.45:1.18 %0.72:1 %1:0.55
`;
const ACC_III_3: string = `
!1.038 g2:4 %0.22:1.19 %0.45:1.27 %0.72:1.18 %1:0.92 !1.111 eb3:4 %0.22:1.19 %0.45:1.27 %0.72:1.18 %1:0.92 !1.071 d3:6 %0.22:1.19 %0.45:1.27 %0.72:1.18 %1:0.92 !0.83 bb2:2 %0.45:1.24 %1:0.92 |
!1.136 c3:4 %0.22:1.19 %0.45:1.27 %0.72:1.18 %1:0.92 !0.951 d3:4 %0.22:1.2 %0.45:1.27 %0.72:1.18 %1:0.92 !0.805 g2:8 %0.22:1.2 %0.45:1.27 %0.72:1.16 %1:0.9 |
!0.925 g3:4 %0.22:1.2 %0.45:1.27 %0.72:1.17 %1:0.91 !1.012 a3:4 %0.22:1.2 %0.45:1.27 %0.72:1.17 %1:0.91 !1.155 bb3:4 %0.22:1.2 %0.45:1.27 %0.72:1.17 %1:0.91 !0.859 bb2:4 %0.22:1.22 %0.45:1.27 %0.72:1.16 %1:0.88 |
!0.977 eb3:4 %0.22:1.23 %0.45:1.27 %0.72:1.15 %1:0.88 !0.641 eb2:4 %0.22:1.25 %0.45:1.27 %0.72:1.13 %1:0.84 !0.6 bb2:4 %0.22:1.26 %0.45:1.27 %0.72:1.13 %1:0.83 !0.49 bb2:4 %0.22:1.19 %0.45:1.27 %0.72:1.18 %1:0.93 |
!0.798 eb4:4 %0.22:1.19 %0.45:1.27 %0.72:1.18 %1:0.93 !0.582 eb3:4 %0.22:1.13 %0.45:1.27 %0.72:1.23 %1:1.01 !0.926 bb3:4 %0.22:1.13 %0.45:1.26 %0.72:1.22 %1:1 !0.79 bb2:4 %0.22:1.17 %0.45:1.27 %0.72:1.18 %1:0.94 |
!0.849 d3:4 %0.22:1.18 %0.45:1.27 %0.72:1.18 %1:0.94 !0.793 e3:4 %0.22:1.21 %0.45:1.27 %0.72:1.15 %1:0.89 !0.856 f3:4 %0.45:1.26 %1:0.88 !0.739 a3:4 %0.45:1.26 %1:0.87 |
!0.737 bb3:2 !0.662 eb3:2 !0.658 f3:2 !0.485 f2:2 !0.409 bb2:6 %0.45:1.2 %1:0.51 r:2 |
!0.435 g3:4 %0.45:1.22 %1:0.85 !0.349 g3:4 %0.45:1.21 %1:0.95 |
!0.407 g3:4 %0.45:1.21 %1:0.95 !0.408 g3:4 %0.45:1.2 %1:0.98 |
!0.479 g2:4 !0.433 g2:4 |
!0.503 g2:4 !0.423 g2:4 |
r:4 !0.833 g3:4 |
!0.915 d3:4 !0.529 d2:2 r:2 |
r:4 !1.154 bb3:4 |
!1.13 f3:4 !0.592 f2:2 r:2 |
r:4 !1.086 c4:4 |
!1.026 g3:4 !0.532 g2:2 r:2 |
r:8 |
!1.186 d4:4 !0.622 d3:2 r:2 |
r:8 |
!1.3 d4:4 !0.653 d3:2 r:2 |
!1.208 c4:4 !1.001 c4:4 |
!1.034 f3:4 !0.879 f3:4 |
!1.189 bb3:4 !0.986 bb3:4 |
!1.001 eb3:4 !0.832 eb3:4 |
!1.107 a3:4 !0.942 a3:4 |
!0.993 d3:4 !0.838 d3:4 |
!0.848 d2:4 !0.925 d3:4 |
!0.606 d2:2 r:6 |
!1.106 g3:4 !0.778 g2:4 |
!0.713 c3:2 r:6 |
!1.27 a3:4 !0.907 a2:4 |
!0.824 d3:2 r:6 |
!1.215 f3:4 !0.999 f3:4 |
!1.184 g3:4 !0.974 g3:4 |
!0.767 g2:4 %0.45:1.2 %1:0.91 !0.65 g2:4 %0.45:1.2 %1:0.93 |
!0.673 a2:2 r:6 |
r:4 !1.073 a3:4 %0.45:1.2 %1:0.93 |
!1.108 a3:4 %0.45:1.2 %1:0.93 !0.716 a2:2 r:2 |
r:4 !1.096 d3:4 |
!1.083 d3:4 !0.649 d2:2 r:2 |
r:4 !1.087 d3:4 |
!1.115 d3:4 !0.661 d2:2 r:2 |
r:4 !1.234 g3:4 |
!1.24 g3:4 !0.679 g2:2 r:2 |
r:4 !1.158 e3:4 |
!1.159 e3:4 !0.685 e2:2 r:2 |
r:4 !1.215 a3:4 |
!1.207 a3:4 !0.654 a2:2 r:2 |
r:4 !1.157 a3:4 |
!1.154 a3:4 !0.633 a2:2 r:2 |
r:4 !0.968 a3:4 %0.45:1.2 %1:0.9 |
!0.96 a3:4 %0.45:1.21 %1:0.9 !0.602 a2:2 r:2 |
r:4 !0.884 a3:4 %0.45:1.21 %1:0.92 |
!1.02 a3:4 %0.45:1.23 %1:0.92 !0.637 a2:2 r:2 |
!0.669 f2:4 %0.22:1.2 %0.45:1.27 %0.72:1.17 %1:0.91 !0.6 g2:4 %0.22:1.23 %0.45:1.27 %0.72:1.15 %1:0.87 !0.669 a2:4 %0.22:1.24 %0.45:1.27 %0.72:1.15 %1:0.86 !0.528 d2:4 %0.22:1.25 %0.45:1.27 %0.72:1.14 %1:0.84 |
!0.669 f3:4 %0.22:1.26 %0.45:1.27 %0.72:1.13 %1:0.83 !0.501 g3:4 %0.22:1.19 %0.45:1.27 %0.72:1.18 %1:0.93 !0.601 a3:4 %0.22:1.19 %0.45:1.27 %0.72:1.18 %1:0.93 !0.592 d3:4 %0.22:1.13 %0.45:1.27 %0.72:1.23 %1:1 |
!0.609 f2:4 %0.22:1.14 %0.45:1.27 %0.72:1.22 %1:0.99 !0.634 g2:4 %0.22:1.17 %0.45:1.27 %0.72:1.2 %1:0.96 !0.701 a2:4 %0.22:1.17 %0.45:1.27 %0.72:1.2 %1:0.96 !0.782 c#3:4 %0.22:1.2 %0.45:1.27 %0.72:1.17 %1:0.91 |
!0.627 d3:2 %0.45:1.24 %1:0.92 !0.782 bb3:2 %0.45:1.24 %1:0.92 !0.877 a3:2 %0.45:1.24 %1:0.9 !0.661 a2:2 %0.45:1.24 %1:0.9 !0.721 d3:2 %0.45:1.24 %1:0.9 !0.625 a2:2 %0.45:1.24 %1:0.89 !0.54 f2:2 %0.45:1.24 %1:0.89 !0.486 d2:2 %0.45:1.25 %1:0.89 |
!0.678 f#3:4 %0.22:1.24 %0.45:1.27 %0.72:1.14 %1:0.85 !0.509 d3:4 %0.22:1.21 %0.45:1.27 %0.72:1.17 %1:0.9 !0.527 g3:4 %0.22:1.21 %0.45:1.27 %0.72:1.16 %1:0.9 !0.447 d3:4 %0.22:1.21 %0.45:1.27 %0.72:1.17 %1:0.9 |
!0.298 g2:2 %0.45:1.2 %1:0.91 !0.341 bb2:2 %0.45:1.2 %1:0.91 !0.377 a2:2 %0.45:1.2 %1:0.91 !0.34 a2:2 %0.45:1.2 %1:0.91 !0.288 d2:6 %0.45:1.23 %1:0.57 r:2 |
!0.429 d4:4 %0.45:1.22 %1:0.91 !0.354 d4:4 %0.45:1.22 %1:0.92 |
!0.389 d4:4 %0.45:1.22 %1:0.92 !0.372 d4:4 %0.45:1.21 %1:0.97 |
!0.4 d3:4 %0.45:1.21 %1:0.97 !0.384 d3:4 %0.45:1.2 %1:1.03 |
!0.494 d3:4 %0.45:1.2 %1:1.01 !0.438 d3:4 %0.45:1.2 %1:0.66 |
r:4 !0.729 d3:4 %0.45:1.21 %1:0.97 |
!1.023 a3:4 %0.45:1.2 %1:0.96 !0.625 a2:2 r:2 |
r:4 !1.103 f3:4 |
!1.394 c4:4 !0.708 c3:2 r:2 |
r:4 !1.155 g3:4 |
!1.45 d4:4 !0.776 d3:2 r:2 |
!1.354 g3:4 !1.307 a3:4 |
!1.45 bb3:4 !1.056 bb2:4 |
!1.337 e3:4 !1.261 f#3:4 |
!1.399 g3:4 !0.95 g2:4 |
!1.153 d3:4 !0.896 d3:4 |
!0.916 d3:4 !0.513 d2:2 r:2 |
!0.904 d3:4 !0.741 d3:4 |
!0.823 d3:4 !0.484 d2:2 r:2 |
!1.036 g3:4 !0.902 g3:4 |
!0.985 c3:4 !0.864 c3:4 |
!1.175 f3:4 !1.004 f3:4 |
!1.054 bb2:4 !0.899 bb2:4 |
!1.199 eb3:4 !0.994 eb3:4 |
!1.015 a2:4 !0.822 a2:4 |
!1.047 d3:4 !0.857 d3:4 |
!0.768 g2:4 %0.45:1.2 %1:0.92 !0.574 g2:4 %0.45:1.2 %1:0.62 |
r:4 !1.068 g3:4 %0.45:1.2 %1:0.96 |
!1.156 g3:4 %0.45:1.2 %1:0.96 !0.75 g2:2 r:2 |
r:4 !1.254 c3:4 |
!1.288 c3:4 !0.788 c2:2 r:2 |
r:4 !1.45 a3:4 |
!1.45 a3:4 !0.875 a2:2 r:2 |
r:4 !1.283 d3:4 |
!1.259 d3:4 !0.734 d2:2 r:2 |
r:4 !1.215 d3:4 |
!1.251 d3:4 !0.735 d2:2 r:2 |
r:4 !1.24 g3:4 %0.45:1.2 %1:0.92 |
!1.247 g3:4 %0.45:1.21 %1:0.92 !0.784 g2:2 r:2 |
r:4 !1.079 d3:4 %0.45:1.22 %1:0.91 |
!1.235 d3:4 %0.45:1.23 %1:0.91 !0.776 d2:2 r:2 |
!0.977 bb2:4 %0.22:1.22 %0.45:1.27 %0.72:1.16 %1:0.88 !0.852 c3:4 %0.22:1.24 %0.45:1.27 %0.72:1.14 %1:0.86 !0.913 d3:4 %0.22:1.25 %0.45:1.27 %0.72:1.14 %1:0.85 !0.723 g2:4 %0.22:1.22 %0.45:1.27 %0.72:1.16 %1:0.89 |
!0.804 bb2:4 %0.22:1.22 %0.45:1.27 %0.72:1.16 %1:0.89 !0.662 c3:4 %0.22:1.17 %0.45:1.27 %0.72:1.2 %1:0.95 !0.838 d3:4 %0.22:1.17 %0.45:1.27 %0.72:1.19 %1:0.95 !0.764 g2:4 %0.22:1.17 %0.45:1.27 %0.72:1.2 %1:0.95 |
!0.712 g2:4 %0.22:1.17 %0.45:1.27 %0.72:1.2 %1:0.95 !0.887 a2:4 %0.22:1.18 %0.45:1.27 %0.72:1.19 %1:0.93 !0.932 bb2:4 %0.22:1.18 %0.45:1.27 %0.72:1.19 %1:0.93 !0.873 f#2:4 %0.22:1.19 %0.45:1.27 %0.72:1.18 %1:0.92 |
!0.717 g2:2 %0.45:1.23 %1:0.92 !0.867 c3:2 %0.45:1.23 %1:0.92 !0.955 bb2:2 %0.45:1.23 %1:0.92 !0.886 bb2:2 %0.45:1.23 %1:0.92 !1.126 g3:2 %0.45:1.24 %1:0.92 !1.06 d3:2 %0.45:1.24 %1:0.92 !0.977 bb2:2 %0.45:1.24 %1:0.92 !0.913 g2:2 %0.45:1.24 %1:0.92 |
!1.084 bb2:4 %0.22:1.19 %0.45:1.27 %0.72:1.18 %1:0.92 !0.926 g2:4 %0.22:1.19 %0.45:1.27 %0.72:1.18 %1:0.93 !1.048 c3:4 %0.22:1.19 %0.45:1.27 %0.72:1.18 %1:0.93 !0.916 g2:4 %0.22:1.22 %0.45:1.27 %0.72:1.16 %1:0.88 |
!0.887 c3:2 !0.982 eb3:2 !0.907 d3:2 !0.632 d2:2 !0.531 g2:6 %0.45:1.18 %1:0.47 r:2 |
!0.405 g2:8 %0.45:1.14 %1:0.79 |
!0.328 g2_:8 %0.45:1.26 %1:0.98 |
!0.359 g2:8 %0.45:1.27 %1:1.13 |
!0.448 g2_:8 %0.45:1.27 %1:1.17 |
!0.588 g2:8 %0.45:1.27 %1:1.14 |
!0.737 g2_:8 %0.45:1.27 %1:1.08 |
!0.839 g2:4 !1.261 g3:4 |
!1.286 d3:4 !0.64 d2:2 r:2 |
r:4 !0.91 d3:2 r:2 |
!1.132 d3:4 !0.58 d2:2 r:2 |
r:4 !0.957 g3:2 r:2 |
!1.241 g3:4 !0.636 g2:2 r:2 |
r:4 !0.89 d3:2 r:2 |
!1.129 d3:4 !0.603 d2:2 r:2 |
r:4 !0.95 g3:2 r:2 |
!1.169 g3:4 !0.576 g2:2 r:2 |
!0.937 c3:4 !0.767 c3:4 |
!1.01 f3:4 !0.854 f3:4 |
!0.885 bb2:4 !0.759 bb2:4 |
!1.052 eb3:4 !0.906 eb3:4 |
!0.955 a2:4 !0.808 a2:4 |
!1.09 d3:4 !0.922 d3:4 |
!1.261 bb3:4 !1.124 g3:4 |
!1.231 f#3:4 !1.072 d3:4 |
!1.122 bb2:4 !0.972 g2:4 |
!1.057 f#2:4 !0.682 d2:2 r:2 |
r:8 |
!1.2 d3:4 %0.45:1.21 %1:0.92 !0.688 d2:2 r:2 |
r:8 |
!1.276 d3:4 %0.45:1.22 %1:0.91 !0.753 d2:2 r:2 |
!0.979 c3:4 %0.45:1.24 %1:0.89 !0.783 c3:4 %0.45:1.24 %1:0.9 !0.975 d3:4 %0.45:1.25 %1:0.89 !0.9 b2:4 %0.45:1.25 %1:0.91 |
!0.989 c3:4 %0.45:1.26 %1:0.91 !0.817 c3:4 %0.45:1.26 %1:0.92 !1.026 f#3:8 %0.22:1.19 %0.45:1.27 %0.72:1.16 %1:0.9 |
!0.813 g3:4 %0.22:1.19 %0.45:1.27 %0.72:1.16 %1:0.91 !0.723 c3:4 %0.22:1.22 %0.45:1.27 %0.72:1.14 %1:0.87 !0.789 d3:4 %0.22:1.23 %0.45:1.27 %0.72:1.14 %1:0.87 !0.542 d2:4 %0.22:1.25 %0.45:1.27 %0.72:1.12 %1:0.83 |
!0.602 c3:4 %0.45:1.27 %1:0.8 !0.481 d3:4 %0.45:1.27 %1:0.86 !0.312 g2:14 %0.22:1.14 %0.45:1.18 %0.72:1 %1:0.55
`;
function accompaniment(movement: i32, part: i32): string {
  if (movement == 0 && part == 0) return ACC_I_1;
  if (movement == 0 && part == 1) return ACC_I_2;
  if (movement == 0 && part == 2) return ACC_I_3;
  if (movement == 1 && part == 0) return ACC_II_1;
  if (movement == 1 && part == 1) return ACC_II_2;
  if (movement == 1 && part == 2) return ACC_II_3;
  if (movement == 2 && part == 0) return ACC_III_1;
  if (movement == 2 && part == 1) return ACC_III_2;
  if (movement == 2 && part == 2) return ACC_III_3;
  return "";
}

// SPDX-License-Identifier: AGPL-3.0-only
// The gestures of a human violinist, copied from Cremona (https://github.com/georgi/violin, AGPL-3.0),
// where they were measured from a solo violin track of the URMP data set (University of Rochester):
// finger position, bow speed, contact point and bow force, 100 frames per second. No recorded audio.
const TAKE_FRAMES: i32 = 5745;
const TAKE_STOP: f64 = 57.06;
const TAKE_NOTES: string = "29,61,0,0,9 74,64,0,1,14 121,66,0,1,6 208,66,0,1,-8 245,69,1,1,9 289,68,0,1,-3 347,64,0,1,-15 377,69,0,2,-7 414,71,1,2,1 454,69,0,1,-2 532,68,0,1,2 613,66,0,1,5 655,68,1,1,-6 693,66,0,1,-2 772,64,0,1,10 861,61,0,0,-2 1021,61,0,0,-2 1061,64,0,1,15 1109,66,0,1,2 1192,66,0,1,-11 1228,69,1,1,1 1269,68,0,1,-14 1321,64,1,1,15 1348,69,0,2,-15 1382,71,1,2,-11 1418,73,0,2,14 1487,73,0,2,5 1572,73,0,2,2 1613,71,1,2,-6 1651,69,0,2,-3 1729,71,0,2,-1 1809,69,0,1,4 1976,76,0,2,-4 2014,73,1,2,6 2056,71,0,2,-6 2130,71,0,2,-5 2205,69,0,1,-1 2244,73,0,2,-1 2283,71,0,2,-6 2357,64,0,1,11 2444,76,1,3,15 2470,73,1,2,5 2511,71,0,2,-5 2585,71,0,2,-2 2661,73,0,2,-5 2698,76,1,2,6 2739,78,0,3,-6 2885,78,0,3,-7 2921,80,1,3,8 2963,81,0,3,11 3049,80,0,3,-8 3120,78,0,3,15 3187,76,0,2,-1 3263,81,0,3,-6 3335,73,0,2,2 3413,71,0,2,-8 3448,69,1,2,-3 3485,71,0,2,0 3561,73,0,2,-1 3636,76,0,2,3 3791,73,0,2,4 3830,76,1,2,-1 3867,78,0,3,0 3942,78,0,3,-14 3974,81,1,3,10 4015,80,0,3,-10 4065,76,0,3,15 4090,81,0,3,-8 4124,83,1,3,5 4163,81,0,3,0 4237,80,1,3,-4 4308,78,0,3,5 4347,80,1,3,2 4385,78,0,3,-9 4453,76,0,3,0 4528,73,0,2,1 4680,73,0,2,7 4721,76,1,2,4 4761,78,0,3,-2 4836,78,0,3,-7 4872,81,1,3,8 4914,80,0,3,11 4957,76,1,3,15 4983,81,1,3,-13 5017,83,1,3,-8 5053,85,0,3,-10 5124,85,0,3,-7 5198,85,0,3,-3 5237,83,1,3,-1 5277,81,0,3,1 5359,83,0,3,15 5457,81,0,3,0";
const TAKE_DATA: string = `gICAgICAgICAgICAgICAgICAgICAgICAgICAgICNjY2NjY2NjZGQjY6Ojo6PjYuJi4qJiIiIh4aDgH17enl5eHd0cGxoYV5ZW1uqqqqqqqqqqaikoZ+enZ+goaGioqOjo6Kgn56dnJycnJydn6Cio6Sjo6KhoKWlpbS0tLS0xMrLx8O+ubWx
ramnqKqtsLS5vL6/wMDAv7q1r6mkn52dnqGlqa2zu8HDwLqzraijn52cnZ+ipaiqrbCysrCsp6KdmJeWlpaWl5mcnqCjpqioqqCgoJyWkZCQkZOXmZydnZ2dnp+fn56dnJuampyeoqSmqKein5+AbJWipqiop6WjoqKhoaGhoKCgn6Cgn56d
m5udn6CgoKChoJyXkYl/cVpJRpSUlJSZmpaRioJ6c3FyeIGIkJaanJuWjoN3bWloa3B2eHh4d3RvaWdlZWdrbWxtbWttbWtpY1xWVVitra2tra2tr62nnpeZo6enq7G2ubm4trOojY2NjY2AgICAgICAgICAeXp7ent5eXh5eXl4eXh5eXl5
eXl5enh5dmxsgJOeoKGhnpuWkY+PkZOUlJSTk5OVl5iZm5ydnqChoaGfnZmUkY+WlouLi4uLmKChnJSJg356dnd4eXyBiZijp6iloJeMgXx3dXV4f4aOmZ2enpuWjYJ8e3x9gYOEg4KDhIWFhoeGhoWEg4ODgHtzZlVDJRYWFpubm5uZk4p/
d3R1d3yCiZCWm5+ioJuTin5za2dobHF4f4aPlpqbmZOLg3p0b29xdXh9f39/fn19e3l5eXh3dnV1d3l7foCBg4ODg4B7dGhjXZeXl5ecnJuXko+NjY2OkZSZoaivsrGtpqCZlJKTlZibn6Kkp6mrrKysr4CInKWtq6yqop+ZlJWWlpiXl5eV
k5KQj4+Ojo6QkZGNi5GUkICAz8/Pz8zFvLWso5yVkY2JiIiIiY2SmJ6lq66uq6WdlIuDfn6BhImQmKGrtLq7t6+mnJONiIeJjZCSlJWWlpaXmp2fn56foKKkpaOgm5aQkKGhoaGhnpiTj4uHiImKiouOk5ifpKisr7Gwrqqjm5aSkZCTl5yi
paepqqiloZ+dm5uampqampucnp+goaGio6SkpaanqKqrrKytrq+wsbGwr62ssbGxsbGxkJCQkJOTkY2MjIuIhoWEgoGAgYKDhYeIiYuNj46Pj4yKhoSDg4SFiIyPk5WZnJ2empWQi4iEgoCAgIKDhYaKj5SYmpyamJWSj4qHhYSFhYaIio6R
lZmcnqChn5uWkYuGgoB/f4GFiYyQl52ip6iopJ+Zk5CLh4eIi46RlJaZnJ+hoqGfmpaTj4uHhIOEhoiKjI+RlJaXmZmYl5aVlpmgk3p6eoGEhoWDgX9+fX19fXx8fHt7fHx9fn5/f3+AgYB9eXNtZmJZW1ucnJycnJycnJyblpSTkZCQkpSV
l5iYmJeWlJOSkJCQkJCRk5aYm5yenp6enJucqamzs7Ozs7W1sq+qpJ2Xko2KiYmMkJWboKassra2sq2lnJWPiomLjpGVm6KpsLW4uLWwqJ+VjoiEhIeLkZidoaWoqaekoJ2XjoeEgYGBgoSIjZKXmoqKioqKjIuJhYF/f4GChIaIiouNj5GS
lJSVlJOSkpaam5icnIA7UZSmpaSjoqGgoKCgoJ+enJubm5mYl5SVlpeXmZqZlpGJfW1OPDAlmZmZmZaQioN9eHh7gIWMlZ2lrK+uqqSckoZ4b2xudH2Fi46Pjo2Mi4uKh4F7dGhbT01NTYCwsrCrqKWkop+eoKOorbGzs7Crpp+al5eXl29v
b29zd3h5eXl4d3Z1dnZ3eHl6e3p7e3t6eXl5ent7cHCAfY+cnZqWkYyJiYmLioaFhYiKiYmLjZCQj46Oj5GUlZSSlbKKioqSnKChoJ+bl5GMh4SDhYeNk5mfpayxtLOwqqCVi4SAf4CDh42TmZ+lqq+xsq6pn5SLhH99foCDiI6VnKOpra6r
qJ2EhISEgoGBgYKDhomNkpifpamtraqlnpSKgn58fn+ChYqQlp2jqq6wrqqlnZaPiIKAgYKEh4uQlZuhp6utrKmjnZaRjImGg4F/fn5/f4GEiY6WnaCin5+fnpeOh4F7eHd5fH6AgoOEhIWGiImKi4uLi4uNkJOXmp2dmZGGfICAoJ6dm5mW
j4V+end1dHR4fIOHi46PkJCQj46Ojo+Qj4mEg3h4eGxsbG9ydXd4eXl6enp7enp7e3t6enp6enp7e3t7fHx8fX19fX19fHx8fHx8fHx8fHx8e3x7e3x7e3p6enp6eXl5eXp6enp7e3p6e3x8fIaGhoaHh4SCfXdybmxsb3J1eHt/f4CAf315
dHBsamttbm5ubWtqamxub3BwcXFycXJzdHRzc3NycnNzcnFwb29ub29vb25sa2lqbm5ubm5udXV1g4mOkY+KhoJ8eHh3en2CgoODg4OBgIB/gIB/f318enp7fH6AgYWJi4uJhYF/fXx7e3p6e3x9foGFiIqJhYSDgoF+fHp5eHp5enx+gYSH
i4+PjYiEgX56d3Z2d3h6fYKGjZKSko+NioeEgX9+fn+BhYeJiomHhYKCgoGEhoeHhoWDhYWEhYWFhoeGh4qKjIyMjY6PkI6Gendyd31wbW1tbW19fX22tra2uMC+uLa2tK6op6OhnZqYmJufoKGgoqWmpqWlo6CblYyDg4Cbl5KKg3x3c3Fx
cnNzcnNzc3R1dnh6e3x+gYWGiIqKiomHhIB9fIuLi5OTk5OSj4qDfnt5eHd4enx/hYyUmZucm5mVj4iCfXt6eXl6e3+FjJOXmZ2fnpqUjYV+enh2dHN2eHyCi5WanJybmJSNhHx4dnV4dnZ2io2QlJeanJ2bl5GKgnx4dXN0d3yCi5ifn6Cg
nJaOh4B9fX6AhIeKi4qJh4aEhIKAf36AgoSGiIuNj5CQkZCPjoyHgHl2ioqKe3t7e3uEhIJ/e3h1cnFycnJzdXZ4ent7e3p6eXd0cGliXlxgYWRwcXFxcXFxcXFxamZlaG10en+DhYWCfXVwbm1ub3BxcnJyc3V3dG5ro6Ojo6urqaimo6Gf
nZmWlpmcn6Onq66xsrOysK2qqKWkoqGgoJ+goaOmqKqrq6uqq6qpqKenqKqsrKunop2amJaUkY6MjIyNjp2rq6urq6urrKqqq6uppqSioJ+enJqWlJOVl5uhpqmtr7CurKehm5aRkZSaoKWprbCwr6yopKGhoqKioJ6cm5mYl5eYmZucnp+i
paamrq6umJaTk5GVpKSfnJmVjoqJiYmKjZGUlJSVlpSSj4mBd3BcXICrq6ahl46Hg4GChYeKi4yMioiGhYeJi42PkJGRkZCPjYyKiIWGhoaGp6enp6alo56Yj4WAgICBg4SGjJSanJ6foJ+blIuDfnt7enp9gYeOlp2hpaipqKOakId+eHh4
eXt/hY2UmqCmqaqpopiOhn56d3OLi4uLkZeeo6eqqqiimZCIgn9+fn+BhIqSnaSpr7W5t7KroZeOi42PkpabnqCjpKOfmpWQjo6OkJKUlpeYmJiYmJmam5qam5uaoaGhmZmZm5ycmZWQiYSAfn+Bg4aJjI+QkpOTk5GQj46MiYaDgIGBgYCA
gJmXl5aTjouHhYODhISDgoF+fn+AgYF/gIKGh4aFhIF9eXRsakk+nJycnJycmpmYl5WUko+LioiIiYqLj5OXmZqbm5qXkYqDfnp5eXx/hIuSmaClqKqpp6Odlo+JhIB/gYSJkZmfpKanp6ainZaMgnp2dnl+hI2XnqOmqKmopqKclYyEgH5/
g4iPl52ipaenpqajn5qTjYiGhoeJjJCXnKCio6Oin5uXk5CMiomJiYqLjI+SlZugo6Smnp6cmJKMiIeIiImKiouMjo+RkpKTk5OTkpOTk5SVlZWUkpGAgKuwtLi4ubq4tbKsp6KgoKSprK+wr66trq+vr7CwsK6rqKShnaC+6OioqKitq6qq
o5qQhYeMlJ2kqrK6vr27s6ifl4uBgYCIk5yhpqyxs66popyUgHVwcneAjJSWmJqbnJual5OPjY6RlpmdoKKjpaeoqKmqrKuopJ+cmXlTWK6uqqWhmI+GgYGCh42Unaeyu7/BwsK+tqqfmIyGhIiOlqCuusDExcK7r6CakIqIiIuPk5eZmZiX
mJqdoKKlp6empqWinZShpaWlpqalop6Zk42IhYaKkZqipaioqKWhnJSLhIGBho6VmpybmZaSjoyMjIyMjpCRkpSVlZaWl5eYl5aUkY+Pj4+Pj5GRkZGPi4eCe3RtaGZmaGxvdHuGkJWSjYZ9dG1paGhrbnJ2en6Af316d3V1dnh5enp4eHd4
eHp7e3x9fn18fHt6ent+fnx6dnBuY168vLy8vL/AwLy1q6GbmJqhqLK8wsbGxL21rKOblIqJkJeepKqzu7u5ta6moZyZl5mbnZ6enZ2dnp+ho6Wnqaytrq2rp6Kjn5e3t7e3tbGsqKOemZSSkZCPkJSaoaiwusDAvbiwp5yWk5GQkpWZnKKr
sbW0qpuNiIWEhIWIi46QkpOVmJueoJ+goqWoqaqtr66sqaGhoaG4uLi7uLKqo5yTi4mLj5Wdpayxtba0r6ihnJudoKKgmZKLV4BucXR1dXZ1dnZ2dXV0dHV2dnd3eHh4eHh5eXp6enp5eHh0cGaYmJicnJuYkYqAd3Rxcnp+g4iPlp2ho6Kf
mpKKhH9+fX6BhYmNj4+OjY2Ni4qIiYuMjY+RkpSWl5mbnJycnJydnp6dm5iTkJnJycnJoqKipKSgmpSMhH14dXV3e4CFjJKYnJ+gn5qTi4F4cnJzd3p/g4iLjYyKiYiIh4iJi42OkJKSkpKSk5SXmZudnp+enpybl5ick5OTkpKSlJSTj4uI
hIGAfn17enp7fYGFio2PjoqFf3x6eHZ0c3J0dnh7f4GEh4iIh4SBfnt4dXJwcG9wc3d8gYaLi4uKiYeFgn14dHBvcHJ1eX2CiZOYnJ2cmJOLgnt1cG9ub3N4foaPlZeYlpCJgHhzb21wcXN0d3l6e31+fXx7fYCAgYKDhIOBgYCDhYWGiIqD
fn59enl7fXx6dF+srKysq6OakouDfnp5en2BhouSlpmbnZ2dnqGkpqanqqytq6empqaAoaCcmpeYl5SRkpCPkZOVlZWVlpWUk5OVlJGPjYiFhYSEhISEqamrq6qno52WjYeDg4OFh4mNkJSWmZygo6SjoJqSioSBgYKDhYiLkJmfpamrqaaj
n5uVkIuIhYOEhoqPlZufoqSkop+blZCMh4SDlJSUlJWXmZmYmJeWlpaWl5mbnqGkqKyvsLKysbCurKyAkJmampycmpiTioF8eXyCiIyOkJCRkI6Ni4uMjIuKjI6QkpWXl5eVkICA4+OPl5ycmJKGeW5qZmVkaG94hJCYoKepqKSdlYyGhYmQ
lpuenZiRjIyOjod7aGFhb29vbWxrbW9wcHFxc3R1dXV1d3h5enp6emRkZGRkZGRkYVtVTkpISk5TWF1hZGZnaWpsbW5ubmxqYGA5TFxgY2RjYmJiZGRkYmBfX19eXl5gY2RlZmZmZWRjYmBdWVBHMDiRkZmal5KHeG5oZWVobnaAi5KVl5eX
k4uAdm9qZWNjZGhxeoONk5ORjYV9eXBpZWNlaG1xdHV3eHp8fH1/goSFg4OCfnZuYU9JP6WrpJ2ajoR6dXNydHqEjpaepKmrrKiimpGHfnl5eXyAhoyPlZiamJWSj4yKioqLjI6QkZSXm52goqSlpaSjn5mRiX5ra2trqamqqqikoZ6cmpqb
nJ6hpKanp6WjoJ6cm5qam5ygpKqvsrOzs7KygJicnp6cmpiWk46IgXl2eHyBiIyQlZmcnaCjpaakoZ6al5GPkZ6mpqampaSioJ2ZlpOSkpOXn6asr7GwrqunopyXk5CQkpWYmpuampqbm5ycnqCipKSkpaamp6mpqqqqqaimo6CenpycnJmZ
mZmZmZmVjomCfXt5d3h6fICEhYSCf316d3V1dHR1dnh6enh2dHN1dnZ1dHV4ent7e3t9fn59fX6Afnt5eXp5eHl7enl2cnBraICAgICVpKqoo5+alZGMiIaFhYWIjZOZoaisr6+spJmRioR+enp+g4aJjJGYo6uxs7Gro5uSjIiFhIWGiY2S
mJ6mrLG0tLCqoZiQiYN+enh5fIGJkpylrLCysa6onZOJgXt6e32Bho6Xn6eusrSzsKuknJOMh4WGio6TmJ2jqayuraqmn5eRioWCgYGChYiMkZacoaWnpaKagYGBg4SEhISEhISEhIaIi46PkJGTlJaZnJ+ipaanqKeoqKiop6WkpKSAgL/G
xMPAu7Kpo5+enp6goJ+enZ2dnp+goqSmqKejoZ6blZKSkpKSrKysrrKzsrGuq6ejnpqVk5SXm5+kp6qtrq2qpqGbkYiCgICChImPl56ipqipp6SgmpOMhoKBgYOHjJSboaWnqKakoJuWkIuHhYOAl5eXn6Onqqurqqejn5qVkpCRk5aZm5ub
m5yfo6anqKakoqOjgJWbm5qdoKKhnZiQhYOGio+SlJeYmJaSj5CRkZKTkpORkZWXmJmYlpORgIDJwb65sqmglIh4bW1yeoeZpK+1uLi2r6ehm5ieoqeqqaeloZ6bm52aloCAgGZmZmZmZ2hpamxvcXN0dXRzc3Nzc3NzgG96fHt2cm9sa2pr
a2xvc3Z2dHFsamlrbnF0dnh7gH+BgYB5e4CBgoSFhYF7d3Nwb3B0eYGIiIiIh4aHiYuJiIaDgoKFn3t7e3uAgoODgHltX1VRTlFZZXJ9hYiLjIiCeW5kXFZPSkpOVVpja3R9gYSFgntyaWJaU09NT1NYX2dvd3yAhIaGhYN/endrb29saWVi
YF5fY2t0foSIiYZ/dGhgXFtXUExJRUdWZW93eHNyeYOGgHFhVlVWVFFPUl1ocHR3gYyQioJ/e3JkW15hYmZudXyBhoeMlZGKgHVqXlFLSE5ZZHB6fn58eHJsaGZnaWxub25ta2pqamhlX1uAqqKdlo6Fe3Jta21vdHuEjZOXm5uZlpSUlpia
nJ+fn56cm5iTjYWCkJCQlpOKg3x4c25rZ2RiYWFjaHSEjpSTko+IeGxkXVZSU1RUV15oeImMjoV1cGxmY2BfYWVrcnZ1c3JycnJycnR2eHp7foKFh4WGhYKDhIehoZmZmZmZm5uYkIR0ZlxRUFJZYm14hZScoJ+blY2BcWFTSUNETGJ/hpOc
oqSkopqPhHhuZmFka3N5f4WGhoaFhYSEg4ODgYGBg4aKjpGSlJaWlZSWmp2foKCfnpyal5SQioeHfX19fX59eHRxbmxpZmNhX15dYGNmbXR6fYCCgHp2cWtoZWRlZmlrcXd9gISGhYJ/f316d3VwbGxsbW5vcXZ8foCEhoaEgX55dHBubm1s
bG1tbm5ub3Fxc3V3eXp6d3JsZ2ZlZGZmZmVkY2NkanB0eHp6d3l4eHh2dHFta2loaGltcXV5fX+DhoaEgn55dHBubGtrbG1ucXV6foGEhYWGg4F+enZ1c3BsbG1ucHN1d3l8f4KAgYODgX96ent4dG5qaGtra2loaGhrbnJ1d3l7end4eHt7
eHd1c3R0dHV3eHx+f4SGhYOBfYF8c3l3eXJzeXF4bW2IamNomprPz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/Pz8/PoaGhoaGhoaGhQUFAQEA/Pz4+PT08Ojk4OTk6OjYuKy44QU1fd4Z3VkNIW3GBiYyNj5CRkZCOjYyMjI6PkpSWmJqdn6Kk
pqiqq6ypn4xtRSMdN2OKn6OjpamrrKytr7K1uby/wsXHycvNz9HS09TV1dbX2Nna3N7h5Obk39fLvKqZjouPlp6lrLS7wcbJysnJyMnKzM7Q0tPV1tjZ2dra2tnZ2NfW1dTT09LS0dHR0dHR0dHR0dLS0tLS0tLS09PT1NTU1dXV1dXU1NTW
2Nvd4OLh3tXFsJ+Yn6qxtr3DxsfHycvNzc3My8nJyMfGxcLAvby9vr/AwMHCwsC9u7ixqKCalZGOjYyLi4qKioqKi4uLjI2Oj5CRk5WXmJqbnJ2eoKGjpaqroo57eougsb7GzM7NysfExMbIy83P0NHR0tLR0dDPzs3My8nIx8bEw8LBwL69
vLu5t7a1tLOysa+uraysrKysqqinpqeopqSkqbK9xc7W3OPr8fHx59HBu7ixpp2XkY+RmKGorrK0tre4ubu8vsDBw8TGyMrLzc7OzcvJyMfCuLGzvcrU2dvY08zHw8PDxcbHx8jIyMjHx8fIycrLy8rIxMK+urKjjXpwbG54hpKan6Kkqa+2
vcLEw8LCwsLDw8PExMXFxsbHx8fHx8fGxsXEw8PCwsLDw8TGx8jKy83Oz9DR0tLT09LS0tPT09PT1tvi6e7q2LyjmZ6nr7S4u77BxMjM0NTX2tvd3t/f39/f397e3d3d3d3d3d3d3t7e3t7d3d3d3Nzc3Nzc3Nzc3Nzc3Nvb2tnY19XU09TV
19ja3N7c1caukXt2gY+bo6qus7e8wcbLz9PV1tfY2tvc3d3d3dza2dfX19jY2NfW1tjY19LP0tnf4uTk5OPk5ebm5ufn6Ojo6Ofm5ubn6Onn5ODc3NzZzrichXp5f4mVoay3wMXGxMHAwsXIyszO0NLU1dfY2tvc3d7f3+Dg4ODg4ODg39/f
39/f39/f39/f3t7e3t7e3d3c3Nvb29zc3d7e3dvX0sm5o46Ch5msuL/Cw8PFyMzQ1djc3uDi5Obn6Ojo6Ojn5uXk4+Lh4N/e3dza2djW1dTS0c/OzczLysrKy8zNztDS1NbY2tzf4OLj5OXl5ujp6unm5OPj4NK7pZeMd2JhcoeWnZ6dn6Wu
tru+vr6+v8DBw8PExcXFxcXFxcXFxcXFxMTExMTExMTEw8PCwsHAv7++vb28vLy8vb2+vr/AwcHCw8PExMXFxcbGx8fIycrMzc/Q0tPV1tfY2drb3N3d3t/g4eLj5Obn6Onq6+vr7Ovr6urp6Ofl5OPi4d/e3dva2dfW1dTT0tHR0NDQ0NDR
09XX2Nnc3+Pk39K7nomGlq2+yM3R1tre4uXn5+fm5uXl5eXk4+Lh4N/e3dza2NTPx7qmim1gbYicoqGgoaSnqqutsLS6v8THy87R1NbZ293f4OHi4+Pk5eXm5+jp6urr6uro4NC4oZKLjZKWnKKqsbW3uLi5u73AwsXHycrMzc7P0NDQ0NDQ
z8/Ozs3My8vKycnIx8fGxcXEw8LBwL++vby7u7q5uLe2tLOxr62usLS4u7y5tK2hkYOAh5GbpK21ubu9wMPGx8fHxsbHyMnJysvNz9DQ0M/O0NHRy8C4uL/DwbitpJ+foKOlp6mqqqqrq6usrK2trq6vr7CwsLGzuL/I0M6+p5qdqLK5vsHC
v7y7ury/w8bHyMjIyMjIx8fHxsbGxsbHx8jJy83Q0tPU09LPzMrJx8C0paKvw9LZ29rY1tPQzs7P0dPW2Nrb29jQxbqvo5SMkZylrLO5vsHEx8rNz9HS0tLT1NXV1tjZ2djW1tjb2s+7qaWwwc/W19bV1tfY2NjY2dnY2NjX19fY2tvb293g
4+fm3Meypqets7nAyM/U1tbU0s/Nzc3Oz8/Pz8/Pz87NzczLysrJycjIyMjIyMnJysrKysrKysnIx8XDwb68u7u8vsDDxMK6qpaGgYWQnKiwuL7CxsrN0NHT09TV1dbX2NjZ2dra29zc3d7f4ODh4eLi4eHh4N/f3t7d3dzc3N3d3d3d3d3c
3NrZ19TSz8zIxL+5s62qqKiqrrO5vbmsm5GUoK65wcXGwr+8u7y9v8HCwsPExcXGx8fIyMjJycrLzdDT1dbTzMC3uMHJzc3My8vMzc7Pzs3MzMzMzMvLy8vLy8rJyMjJzNDRy7mcgHV9kJ+kpaiutbu/w8XHyMnKysvMzc7P0NHS0tPT1NTU
1NXV1dTU1NPT0tHR0M/OzczLysnJyMfGxsXExMPCwcG/vr28u7y9v8PGyce8pIJnY3WOoauxtrzBxsnKy8zNzs7P0dLT09TV1dbW19fX2NjY2NnZ2dnZ2NjY19bW1dTT0tHQ0M/OzczLy8rIx8XEw8LBv769vb++s5l1VUJATWWBk5WOiIWH
i5GZoairrKupqKenp6enp6eoqKipqaqrrK2usLGys7S1tri5uru8vb6+v7/AwMC/v76+vby7u7q6ubm5ubq6urq6urq5uLi3trW0s7KysbGxsbGwsLCwsK+vr6+vr6+wsbGys7W2t7i5ubq6urq6urm4t7e1tLOysbCurayrqqmop6alpKOh
oJ6dm5iWk5GRkpKPhXViUkZES0pEPDg7Sl9ueYudp6iinZmVkY6NjpCTlZeanJ+jp62zuLu8vLu3tLO1ubi0tb/JzcvFvLWxsLCvr6+vsLGysrO0tre4ubu+wcXIy83Q0dDLwrisnYdycIGXqLG1ub3Dyc7T19nb29zc3d3d3dzc29nY19bW
1dXV1dbW19jZ2trb3Nzc3Nzc3Nvb2trZ2djY19fY2dze4ODf3Nra3d7UvJ+Rmqu3vb/Ey9Pa3d3b2NbV1dbX2NjZ2dra29vb29vb2tnZ2NfV1NPS0dDPzs3NzMzLy8vKysnJyMfGxcXFxcXFxsXEwLismX9kT0pTY3SCjZehrLfCy9PZ3N7f
4OLk5ufn6Ofn6Ojq6+zv8fHx6tvHsJyOhoWLlZ+joZ2bnKCnrrW6vcDCw8XFxcTExMbKzdDS09PSy7qefmhpeYuXn6WoqqmnpKGfoKKlqKutr7GztLa3ubq6u7u7u7u7u7u6urq6urq6u7u7vLy8vb29vb29vb29vb27uba0srKys7GpmIFx
coCTo62zuL3CxsnKysjGxMLBwcHBwsLCw8TExcbHyMjJysrLy8zMzc7Pz9DS09TV19ja293e4OHj5Obn6Onr7Ozt7u7u7e3u8PHx8e7o3tDAsqegnZ+msbm7u7q8v8TL0dfb3d7f4eHh4N3X09Xc39K5qaizwcrMysbEwsLCwsLCwsLCwsLB
wcHAwcHCw8XGyMjIxsC2qp6Lc2Zxh5uqtb3Cw8LBwcLDxMTExMTExMTEw8PCwsHAwMC/v7/AwMDBwsLDw8TExMXFxMTEw8PCwsLBwcHAv7/Aw8jO0tTTz8vGvamNe3+Qoa22vsfO1dnb2tjV09LS09PU1dbW19fY2NjY19bV1NPS0M/OzMvK
ycjHxsXEw8LBwL++vby7urm4uLe3t7e3t7i5ur2/u62VfW5tfI+hr7nAw8TDwb68vL29vr6/v8DAwMC+vbu6ubm5uLSroJ6pucXN0tXV1tfZ297g4uPl5+rs7/Hx8fHx8fHx8fHx8fHx8fHx6dvOuJyHfn2Ag4SGiY2Rk5STkpGRkpOUlZaX
mZqcnZ+goqOkpaanp6ioqKenpqalpKSjo6KioqKjo6Slp6iqrK6ws7W3ubu9v8HCxMXHyMrLzM3Oz9DQ0NDQz87OzcvKycjIx8bGxsXFxcXFxMTDwsLBwL+/vr6+vr/AwcHCw8TFxsfHx8fFxMPExsnM0NTY2NfUz8e3pZ2hrbe9wMPHzNLX
2t3e3+Dg4eHi4+Pj5OTk4+Pj4uLg39zX1Nbb3dzc3eDl6Ovu8PHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx5MOtqrCys7jAytLQxLWppq26xs3Oz8/Pz8/OzczLy8vLy8vMzc3Ozs7NzMrIxcPAvbu4trSzsrGxsbGysrO0tba4ury+wMLF
yMzQ0tPT1Nba4OHXw7ClnZCHjZyqtsDGy87Q0tXX2NjW1NPT0tLS0tLS0tLS0tPT1NXW19ja29ze3+Dh4+Tl5ubn5+jo6Ojn5+fm5uXk4uHh5evx7929oZulr7W5vcDCwL68u7u6u7y+v7+/v7+/vr69vby8u7u7urq6urm5urq6u7u8vL2+
v7/AwcLExsfHxsPAvLexq6SZkI2RmqWutrzAw8G+vLq6uru8v8DCw8PExMTFxcXFxsbHx8jJycrLzMzNzc7Oz8/Pz8/P0NDQ0dHS0tPT09TU1dXW1tfY2dze3tnRyb+nhWtpe5Wptb/J1d7j4t/e3+Dg4eHh4ODf3t3c29ra2dnZ2tra29vb
29vb2trZ2NfW1dTU09PT0tLS1NbZ3N7e3d7i5OHVwKaKcm56jKCxvsjP1dre4OHh4ODg4eLj5OXm5+jp6erq6+vr7Ozr6+rp6Ofm5eTi4eDf3t7d3d3d3d7e3t/f39/g4OHh4ODf3+Di5OTdzbaekZelsbnAxsvOz83My8vNz9HT1Nfa3Nzb
19LOy8vNzszFurCusLO4v8fMzcvIx8fJy83Ozs/P0NDR0tPU1NXV1dbX1tTOw6+Vg4WVp7S9xMjJycjHx8jIyMjHyMjIyMfHx8bGxsXFxcTExMPDwsLBwcC/v76+vr2+vr6/wMHCw8TFx8jJy8zOz9DR0tPW2trSwbGnoJ2iq7S9xcvPz8zG
v7u5u7/Dx8nKy8vLy8rJyMfFxMPBwMC/v7/AwcLExcfJy87Q09bY297h4+bo6uzt7/Hx8fHx8fHx8fHgvZJxaXqWrLe6uru/xcnN0NLS0dDQ0dLT09PT09PT09LS0tLS0tLS0tPT09PT1NTT09PT0tLS0tLS09PU1dbX2drb29zc3Nzc3Nzb
29va2trb29vb3Nzc3Nzb29rZ2NfW1dPS0dDPzs3My8rJyMfGxcTDwsLCwcLCwsPExsfIyszNz9DS09TV1tbX19fW1tXV1NPRzs3LycbGyMzR0sq1mYiLmam2vsLDw8G/vr/CxsrP0tXX2dve3+Dg4ODh4uPm6evjzrWrtcXO0M7My8nIycvN
0NLT09LS0dDQz8/Q0M/NycbDvrizsKulmo6JjZWfp62uq6uutLq+wMHBwcLDxMXGx8fIycnJycrJycnIx8bFxMLBv769u7q6ubm5ubm5urq7vLy9vb29vb6+vb29vr/CxcnLx7+7uru7vL6/wcPGyMnJycnKy8zP0dTU09DMyMXFydDTzL62
t7/HztHQy8S8t7Oxsra7vsDBwsPDxMTCv7u5uLi6vMDCxMjKxLGXfWhdZnuSprO7wMHDxcbIycrLzc/Q0dLT1NXV1tbX19fX2NnZ19XSzsvKzM/OxrWnq7/Q1NLQ0tXY3OHn7PHx8fHx8fHx8fHx8e/Xzc7Qz8/R2OPv8fHx8fHw7+7t7Ovn
4t7a19PQzs7Q09XX18/GwsLFyMzP0dPV1tjZ2djY19fX1tbV1dXV1tbW19bSx7ipop+bmJ6nsru/vbvAytXc29XNx8bKzM7Q0tPV1tfY2dna2tnZ2NfX1tXV1dTU1NTU1NPS0M7MycXCvrq1sKedk4qIjZmotLy+wMTIwa6hpLK+x8rKycnK
y8vKycnJycjIyMfGxcTDwsHAv76+vb28vLy8vLy8vb29vr6+vr6+vr6+vb28vLu7urm5ubu/xMO0mn9uboCWqLO7wcTGxsfJzdHT1dTT09PT09LS0dDOzMvKysvMy8jFxcfLzcvLzdHU19rb2tnY1tXV19rd3+Hi4+Xm5+jn5+bn6/Hx8fHx
2LajprO6vLu6ubq7vLy6uLi6vsHExcbHx8fHxsbFxcTDw8LCwsLCwsPDw8TExcXFxcXExMPCwcC+vby9vsDBwcC8taiUf3V3go6bp7G3ur2/w8fLztHT1dja3N3f4OHi4+Pk5OTk5OTk5OTk5OTj4+Pk5OTk5eXl5ubn5+fn5+fm5eTj4d/e
3uDi5eXh3NnY1MWtk3hlZHaPpLC5vsHBv727urq7u7y7u7q5t7W0sa+tq6mnpaOioqGhoaKjo6SlpqeoqKmpqqqqq6usrK2trq+vsLCwsLCwr6+uraysq6urq6ysrq+wsrO0tba3uLi5ubm6uru8vb7AwcPFx8jKy8zNzs/Pz8/Pzs7Ozs3N
zc3MzMvLysnJyMfFxMLAv8DCxcjLz9HRzL2olImJkZ2ptLzBxMXGx8jJy87R09bY2t3e4OLk5unq7O3t7e3u7/Ht38i4vdDm8fHx8O7s4dfS0dLT09PS0tHQz8/Ozs/Pz8/Q0NDMxLu1rqabkIiHi4+UmqGnrbO4ubezsK6usLGysrOztLS0
tbW1tba2tra3t7e4uLm5ubq6u7y8vb6+v8DBwcLDw8TExMXHycvMy8nFwb27uru7t7Cpp6qzvsfP09fa29nV0c7NzMzMzMvLycjHx8fIyMbExMnQ1M/HxszU2+Lq7u3m2cvBvb/Dx8nKysrKycnIxsXGx8fGw7++wsrW4uXXto52d4qgsLrA
xMnN0dXY2djX19fX19fW1dTT0dDNysXAu7ayr66xtbm2raamqrC3vcDAvru2sa6srK2usLKzs7S6xMe/rp+anaGmrbbBy9LX2dnX09DPz8/P09nf5Obm5ePf2M7Ev8HDxMPAvr6+vLaupqKhoqWnqKinp6akop6cnJ2goqWpr7a9vLCcjZCj
vNDd6O7v59nLw8PL1d3h5OXl5OPh3tvX1NDNysjGxcTExcXGx8jJycnIyMfGxcTEw8PDxMjP2eLq7/Hx8fHx8fDSqYyJmq/Ays3P0tvn8fHx8fHp39nUz8vIxMLAv7/AwcPFyMrMztDR0dHR0M/OzczMzMzMzc7Pz9DR0dLT1NHLwLWtqqux
vczZ2MaqmZ6wxtjj49XAraatvc7b4OHf3t7d3dvZ19XT0tDOzMrKzdDOw7WxvMvU19PKva6kn56hpaqusrW4u72/wcPExcfIys3P0tTW2drZ0b6ggnN8kKOvtre3ub7H0drg4t/Z09DOzczLysrLy8zMzc3NzMvJx8TBvbq3tbOxsbGytLa4
u77Bw8XHyMnJyMfFw8G/vLq3sqmdj4aFi5agpaanqamkoKKosLe+wsC5sKmlo6KkqrG1uLu+wMLExcbHyMjJycrLzc7Q0tPV19jZ2dnZ2NbV09HPzczKycjHxsXFxMTDwsLBwcDAwMDBwcLDxMbHycrLzc/U2uDl6evt7+zj0LOSdF5XY3iJ
kZadpq+5w8vR0s/Jwby4tLGuq6impaWmqKqsr7G0tbe3t7a0sq+tqqelpKOjo6Smp6mrrK2trKuppqOgnJmWk5GQkJCSlJeanqKmqq2wsrW2t7i4uLi4uLi4uLi3t7a1tLKwrqyppqOgnpuamZiZmpyeoaSnq66xs7W2t7e2tbSysa+urq2u
rrCxsrO0tbW1tLKwrauopKKfnZuZmZiYmJiYl5aVk5GOi4eCfnp2cm9samlpaWpsb3J2en6ChomNkJKUlZaWlpaVlJKRkI+OjYyLi4qKiYmIh4aFhIOBgH99fHt6eXh4d3Z2dnV1dXV2d3d1cGliX11cW1taWVlYWFdWVlVVVFRTU1JSUVFR
UVFRUVFRUVFRUVFRUVFRmZmZmZmZmZugpJ6KdGhma3eHkYx2W1NieIiPkJGUk4RmUmGIqbi5r6KZmqCnqrHD4PDduaWotbeli3h2goZgEREREREREVaCkIZlPisyR19wcWNQT2mDhGI3PXelqqCbm5yir7y7raCZlIx8YUAuPmiHjoN7hJGY
obG9vsDQ6/Pz8/PzwKm02PPz8+7i3Nvd3dvY1+Dz8/PLrKzAz8e3t8PHuKeoxPPz8/PjvqaepLrX7fPp0rWaioiUqcPc7OfMr6W01OjbuqGYk4RrV1FeeqDK7fPz1rOdi3FXUF91hYuIgnt1cW5uc3yGjZKfuuLz8/Pz8/Pz8/Lh0MC0rqqj
nJiQe1s6JipMdYyLfn+fzOvz582zoZqVjX93e4mRi3ZcRTUuLi4nGR1EdIl7WUZYfJacmIAxEREREREudJGUhF0uExUhKSw1TW2IkYZnSktph5SWl6CzxMKxpKnK8/Pz8/PIqKCkpZ2Ujn1gTVRobl1NVnOLj4N3g6Cvr7fU8/Pz6fLz879u
PElygmIXERERLW+WoKS/8/Pz8+a3oZuboKetsLO0r6ORemFHLhkRG0R0lbjz8/Pz8/Pz8/Pz8/Pz8/Pz88asuOTz8+zFsbPE2u3z8+3g2Ma4sbG3w8O9ubzI1uDh2cu2nYBlTj4/V3iBWRERERERERhqcDARERERETlri6C/7vPsupyaoJ2b
sdzz8/PWtKKgsNbz8/Ps4+Ts8/Pz8/Pz88OquO3z8/Py8PG6lGUYERERSoaenI1nKBERERERERERERERERFgipOIako/SFBOSEM+NTBDd8Pz8/Pz4bWu1/Pz8/O0hEURERERPmWBkZaVkId5bGx1dWNOUWqBfm5vgY+OhYyntZlfKRERERgp
MS8yTXSJfE0WERE1XX+Ws/Hz8/Pz8/PzvqexydnVxbCdinhoX19thaPC3Obcw6yfmpaVnbLQ8fPz8/Pz4bS67/Pz8/Pz0q637PPz8/Pz8/PRoo9+bWl1ho+MgHFiV1NUTz4rK0t1jY59ZlRJQ0NJU15tgZy5yL6qnJWLemRNOzM4Rlt1kqeu
p52QdEgpLEBLSEZNWWJobXN6gYqSkH1bPjU6RElHOiMRERERP3KQo8Pz8/Pz8/Pz8/Pz8/Pz8/Pz88+Yd1U4L0BjhZ254PPz6NG5pp6fpJ6CXERGV2ZoXkgtFhUxXYGPhGJAPVRgTCIRERE6gdrz8/PUr7jd8/Pz37udkJOYm6S/5/Pz1KqN
fXVzeH5+dWxxi7Pa8/Prz7KejG1NVqLh8/Pzwq/C3/Hz8+XFqZ+hp6eXdkcTERERERERESlcgZWnx/Pz8+W8pJ+pweDz8/PfvKOUgGROSk9PRjo7VnqRnaq2tqqgnqaxvMPEuKmt3fPz8/Pz8/O+op+jpqqzvcTJzs/EqH9VRFd5j5GFc2RX
STsyLzE0NjtIX3qOmJ6kqKaflpCRlZaRjZGfr7eypp+muMjEs6irtLSfeVI/SmqHmKrN8/Pz8/Pz8/Pz8/Pz8/Pxvqm53fPz8+PAj21tg5GNipemmW1BOE1dUkBIbpaloqKnn4JkX3SJjHJFNnbz8/Pz87B5JxERERERETV/lpmVinhlVk5P
U1haXF1hbH+Ok42BfIKDgISOkohzYFpYVltsg5KZnaa0wLmadWt8glkREREecJarxuPz7dGwlGMRERERERFKhp2vxdnfypxqTk1VXGyOsLeqoae2uaB0UlNxlamvtb6/r5yVlZGGgpCgmoeAiY+DYUFBYo+vtaqiqb/PxKJ5UjQnLkl1qNTp
37+jl5aYmJiaoa69zN7w8/Psyp5xT0NQc5+9v66jqLrGu6qmscbc6uvcxrOijndpc5bD39iveldXdZ7B2OXn28Stm46DeW9lWEo/PktnlM7z8/Pz8/Pz8/Pz8++8opqZmZmZmZmZVVVVVlleY2RkZGRkZGRiZ3uXoqKiop+Nd2pkZGNeWFZV
VVVVVVVVVVVVVVVVVVVVVllham1tbW1nXlhVVVVVVVVVVVVVWF5obW1tbW1oX1hVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV
VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVljeI6SkpKSkYt6bWZkXllWVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV15reXx8fHx3
a19XVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV
VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVZZXmNkZGRkZGNdWFZVVVVVVVVVVVVVVVVV
VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV
VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV
VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV1tja21tbWxjW1dVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV
VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV
VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV
VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV
VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV`;

// ---- Plugin ABI (src/WasmAbi.h) --------------------------------------
const MAX_FRAMES: i32 = 8192;
const inBuf = new StaticArray<f32>(MAX_FRAMES * 2);
const outBuf = new StaticArray<f32>(MAX_FRAMES * 2);
const params = new StaticArray<f32>(64);
const display = new StaticArray<f32>(16);
const NUM_PARAMS: i32 = 15;
// 0 pressure, 1 bow velocity, 2 bow position, 3 vibrato rate, 4 vibrato depth, 5 resonance, 6 bow noise,
// 7 damping, 8 reverb, 9 volume, 10 human player, 11 articulation (bowed, tremolo, pizzicato),
// 12 Devil's Trill (0 stop, 1 whole sonata, 2..4 one movement),
// 13 voices (1 = one solo instrument with slurs; more = polyphonic, and the sonata with its accompaniment),
// 14 instrument (0 auto, 1 violin, 2 viola, 3 cello)
const P_HUMAN: i32 = 10, P_ARTIC: i32 = 11, P_PLAY: i32 = 12, P_VOICES: i32 = 13, P_INSTRUMENT: i32 = 14;
const DEFAULTS: StaticArray<f32> = [50, 55, 11, 5.6, 20, 85, 25, 30, 0, 82, 100, 0, 0, 8, 0];

// The instruments are one model. A viola or cello is a violin played back slower: built for 1.5 or 3
// times the sample rate, it sounds a fifth or a twelfth lower, with a body to match.
const VIOLIN: i32 = 0, VIOLA: i32 = 1, CELLO: i32 = 2;
const SLOWER: StaticArray<f64> = [1.0, 1.5, 3.0];
const LOWER: StaticArray<f64> = [0.0, 7.019550008653875, 19.019550008653875]; // semitones
const LOWEST: StaticArray<f64> = [55.0, 48.0, 36.0];
const HIGHEST: StaticArray<f64> = [100.0, 93.0, 81.0];
const FIRST: StaticArray<i32> = [0, 8, 11]; // voices of each instrument in the pool
const COUNT: StaticArray<i32> = [8, 3, 3];
const VOICES: i32 = 14;

class Voice {
  id: i32 = -1;       // the note that holds it, -1 none
  part: i32 = -1;     // the MIDI part that used it last
  pitch: f64 = -100;  // the last note, as heard
  level: f64 = 1;     // how hard the last note was struck
  since: f64 = 0;     // when the note started, in samples
  awake: bool = false;
  quiet: i32 = 0;     // samples of silence since the last note
  panL: f32 = 1; panR: f32 = 1;
  constructor(public violin: Violin, public kind: i32) {}

  note(m: f64, mode: f64, time: f64, string: i32, second: f64): void {
    const k = SLOWER[this.kind], shift = LOWER[this.kind];
    let a = m + shift, b = second > 0.0 ? second + shift : 0.0;
    if (Math.abs(a - Math.round(a)) < 0.05) a = Math.round(a); // so that open strings are recognised
    if (b > 0.0 && Math.abs(b - Math.round(b)) < 0.05) b = Math.round(b);
    this.awake = true; this.quiet = 0;
    this.violin.fire(EV_NOTE, a, mode, time / k, string, b);
  }
  lift(time: f64): void { this.violin.fire(EV_LIFT, time / SLOWER[this.kind], 0, 0, -1, 0); }
  dynamic(level: f64, time: f64): void { this.violin.fire(EV_DYN, level, time / SLOWER[this.kind], 0, -1, 0); }
  vibrato(depth: f64): void { this.violin.fire(EV_VIB, depth, SLOWER[this.kind], 0, -1, 0); }
  tremolo(rate: f64): void { this.violin.fire(EV_TREM, rate * SLOWER[this.kind], 0, 0, -1, 0); }
  pluck(m: f64, velocity: f64): void {
    this.awake = true; this.quiet = 0;
    this.violin.fire(EV_PLUCK, m + LOWER[this.kind], velocity, 0, -1, 0);
  }
}

const voices = new Array<Voice>();
let solo: Violin | null = null;    // voice 0: the violin that plays the sonata
const movements = new Array<Performance>();
const cues = new Array<Array<Cue>>(); // the accompaniment of each movement
let cue = 0;
let first = true;
let playParam = 0;
let movement = -1;    // the movement that plays, -1 none
let lastMovement = -1;
let pause = 0;        // frames of silence before the next movement
let artic = 0;
let poly = 8;         // the voices knob
let shown = 0;        // the voice on the display
let clock: f64 = 0;
let sampleRate: f64 = 48000;
let depthParam: f32 = -1; // the vibrato depth knob at the last block
let depthWheel: f64 = -1; // the mod wheel, until the knob moves again
const voiceL = new StaticArray<f32>(MAX_FRAMES);
const voiceR = new StaticArray<f32>(MAX_FRAMES);

// one voice: held keys, the last one sounds
// expression (CC 11): of every MIDI part and of all together, 1 = as struck
const expression = new StaticArray<f64>(16);
let expressionAll: f64 = 1;
function resetExpression(): void {
  for (let i = 0; i < 16; i++) expression[i] = 1;
  expressionAll = 1;
}
// a voice's note takes a new expression
function swell(v: Voice): void {
  v.dynamic(Math.max(0.02, v.level * expression[max(v.part, 0)] * expressionAll), 0.03);
}

const held = new StaticArray<i32>(32);
const pitches = new StaticArray<f64>(32);
let keys = 0;

export function getInputPtr(): usize { return changetype<usize>(inBuf); }
export function getOutputPtr(): usize { return changetype<usize>(outBuf); }
export function getParamsPtr(): usize { return changetype<usize>(params); }
export function getNumParams(): i32 { return NUM_PARAMS; }
export function getDisplayPtr(): usize { return changetype<usize>(display); }

export function init(rate: f32, maxFrames: i32, channels: i32): void {
  sampleRate = <f64>rate;
  voices.length = 0;
  // violins sit from the middle to both sides, violas and cellos to the right
  const left: StaticArray<f32> = [1.0, 1.0, 0.5, 0.95, 0.65, 0.85, 0.75, 0.6, 0.7, 0.6, 0.8, 0.6, 0.75, 0.5];
  const right: StaticArray<f32> = [1.0, 0.55, 1.0, 0.7, 0.95, 0.75, 0.9, 1.0, 1.0, 0.95, 0.9, 1.0, 0.95, 1.0];
  for (let i = 0; i < VOICES; i++) {
    const kind = i < FIRST[VIOLA] ? VIOLIN : i < FIRST[CELLO] ? VIOLA : CELLO;
    const v = new Voice(new Violin(sampleRate * SLOWER[kind]), kind);
    v.panL = left[i]; v.panR = right[i];
    v.vibrato(1.0);
    voices.push(v);
  }
  solo = voices[0].violin;
  voices[0].awake = true;
  if (movements.length == 0) {
    const player = new Player();
    const pieces = sonata();
    for (let i = 0; i < pieces.length; i++) {
      const marks = new Array<f64>();
      movements.push(perform(pieces[i], player, marks));
      const list = new Array<Cue>();
      for (let part = 0; part < 3; part++) accompany(part, accompaniment(i, part), marks, list);
      cues.push(byTime(list));
    }
  }
  for (let i = 0; i < NUM_PARAMS; i++) params[i] = DEFAULTS[i];
  first = true; playParam = 0; movement = -1; pause = 0; artic = 0; keys = 0; poly = 8; shown = 0; clock = 0;
  depthParam = -1; depthWheel = -1;
  resetExpression();
}

// violin II, violin III, cello: where the sonata's parts play
function partVoice(part: i32): Voice { return voices[part == 2 ? FIRST[CELLO] : part + 1]; }

function startMovement(m: i32): void {
  movement = m;
  cue = 0;
  shown = 0;
  solo!.load(movements[m], 0.06);
  for (let part = 0; part < 3; part++) partVoice(part).vibrato(0.6);
}

function releaseAll(time: f64): void {
  for (let i = 0; i < voices.length; i++) {
    voices[i].id = -1;
    voices[i].lift(time);
  }
  keys = 0;
}

function stopScore(): void {
  if (movement < 0) return;
  movement = -1; pause = 0;
  solo!.stop();
  for (let i = 0; i < voices.length; i++) voices[i].vibrato(1.0);
  releaseAll(0.09);
}

// Which instrument plays a note: the one the id names (the MIDI player), else the knob, else by range.
function instrumentOf(id: i32, m: f64): i32 {
  const named = (id >> 11) & 7;
  if (named > 0) return named - 1;
  const knob = <i32>(params[P_INSTRUMENT] + 0.5);
  if (knob > 0) return knob - 1;
  return m < 55.0 ? CELLO : VIOLIN;
}

// The voice for a new note. A MIDI part that already holds an older note of the same instrument slurs
// into the new one; else a free voice, preferably the one this part used; else the oldest is taken.
function allocate(kind: i32, part: i32, m: f64): Voice {
  let slur = -1, free = -1, oldest = -1, total = 0;
  let near: f64 = 1e9, best: f64 = 1e9;
  for (let i = 0; i < voices.length; i++) {
    const v = voices[i];
    if (v.id >= 0) {
      total++;
      if (oldest < 0 || v.since < voices[oldest].since) oldest = i;
    }
    if (v.kind != kind) continue;
    const distance = Math.abs(v.pitch - m);
    if (v.id >= 0) {
      if (part > 0 && v.part == part && clock - v.since > 0.03 * sampleRate && distance < near) { near = distance; slur = i; }
    } else {
      const cost = (v.part == part ? 0.0 : v.part < 0 ? 100.0 : 200.0) + (v.pitch < 0.0 ? 90.0 : distance);
      if (cost < best) { best = cost; free = i; }
    }
  }
  if (slur >= 0) return voices[slur];
  if (free >= 0 && total < poly) return voices[free];
  // full: take the oldest note, of this instrument if the instrument is what ran out
  if (free < 0) {
    oldest = FIRST[kind];
    for (let i = FIRST[kind]; i < FIRST[kind] + COUNT[kind]; i++) if (voices[i].since < voices[oldest].since) oldest = i;
  }
  const v = voices[oldest < 0 ? FIRST[kind] : oldest];
  v.id = -1;
  v.lift(0.02);
  return v.kind == kind || free < 0 ? v : voices[free];
}

export function noteOn(id: i32, freq: f32, velocity: f32): void {
  stopScore();
  let m: f64 = 69.0 + 12.0 * Math.log2(<f64>freq / 440.0);
  // the frequency arrives as f32: snap to the semitone, so that an open string is recognised
  if (Math.abs(m - Math.round(m)) < 0.001) m = Math.round(m);
  const kind = instrumentOf(id, m);
  m = clampf(m, LOWEST[kind], HIGHEST[kind]);
  const vel = 0.15 + <f64>velocity * 1.35;

  if (poly <= 1) { // one instrument: keys held down slur into each other
    const v = voices[FIRST[kind]];
    if (keys > 0 && shown != FIRST[kind]) { voices[shown].lift(0.05); keys = 0; }
    shown = FIRST[kind];
    removeKey(id);
    if (keys == 32) removeKey(held[0]);
    const prev: f64 = keys > 0 ? pitches[keys - 1] : -1.0;
    held[keys] = id; pitches[keys] = m; keys++;
    const glide = 0.025 + 0.004 * Math.abs(m - (prev < 0.0 ? m : prev));
    if (artic == 2) { v.pluck(m, vel); return; }
    v.part = 0; v.level = vel;
    v.dynamic(vel * expression[0] * expressionAll, 0.02);
    v.tremolo(artic == 1 ? 11.0 : 0.0);
    if (prev >= 0.0) v.note(m, 1, glide, -1, 0);
    else v.note(m, 0, 0.04, -1, 0);
    return;
  }

  const part = (id >> 7) & 15;
  for (let i = 0; i < voices.length; i++) if (voices[i].id == id) { voices[i].id = -1; voices[i].lift(0.02); }
  const v = allocate(kind, part, m);
  const slur = v.id >= 0;
  const glide = 0.02 + 0.002 * Math.abs(m - v.pitch);
  v.id = id; v.part = part; v.since = clock;
  shown = voices.indexOf(v);
  if (artic == 2) { v.pitch = m; v.pluck(m, vel); return; }
  v.level = vel;
  v.dynamic(vel * expression[part] * expressionAll, 0.02);
  v.tremolo(artic == 1 ? 11.0 : 0.0);
  v.note(m, slur ? 1.0 : 0.0, slur ? glide : 0.028, -1, 0);
  v.pitch = m;
}

function removeKey(id: i32): i32 {
  for (let i = 0; i < keys; i++) {
    if (held[i] != id) continue;
    for (let j = i; j < keys - 1; j++) { held[j] = held[j + 1]; pitches[j] = pitches[j + 1]; }
    keys--;
    return i == keys ? 1 : 0; // was it the key that sounds?
  }
  return -1;
}

export function noteOff(id: i32): void {
  if (poly <= 1) {
    const top = removeKey(id);
    if (top < 0 || artic == 2 || movement >= 0) return;
    const v = voices[shown];
    if (keys == 0) v.lift(0.07);
    else if (top == 1) v.note(pitches[keys - 1], 1, 0.035, -1, 0);
    return;
  }
  for (let i = 0; i < voices.length; i++) {
    const v = voices[i];
    if (v.id != id) continue;
    v.id = -1;
    if (artic != 2) v.lift(0.07);
  }
}

export function controlChange(num: i32, value: f32): void {
  if (num == 1) depthWheel = <f64>value * 60.0;                             // mod wheel: vibrato depth
  else if (num == 2) {                                                     // breath: the loudness itself
    for (let i = 0; i < voices.length; i++) if (voices[i].awake) voices[i].dynamic(0.1 + <f64>value * 1.4, 0.03);
  } else if (num == 11) {                                                  // expression: 100 = as struck
    expressionAll = <f64>value * 1.27;
    for (let i = 0; i < voices.length; i++) if (voices[i].awake) swell(voices[i]);
  } else if (num == 121) resetExpression();                                // reset controllers
  else if (num == 123 || num == 120) releaseAll(0.05);                    // all notes off
}

// The gallery's MIDI player: a controller for one of the parts it plays (the note ids carry the part).
export function partControl(part: i32, num: i32, value: f32): void {
  if (num == 121) { resetExpression(); return; }
  if (num != 11 || part < 0 || part > 15) return;
  expression[part] = <f64>value * 1.27;
  for (let i = 0; i < voices.length; i++) if (voices[i].awake && voices[i].part == part) swell(voices[i]);
}

export function process(numFrames: i32): void {
  if (params[4] != depthParam) { depthParam = params[4]; depthWheel = -1; }
  for (let i = 0; i <= P_HUMAN; i++) {
    let value = <f64>params[i];
    if (i == 4 && depthWheel >= 0.0) value = depthWheel;
    for (let k = 0; k < voices.length; k++) voices[k].violin.setParam(i, value, first);
  }
  first = false;
  const count = max(1, min(8, <i32>(params[P_VOICES] + 0.5)));
  if (count != poly) {
    stopScore();
    releaseAll(0.05);
    poly = count; shown = 0;
  }
  const a = <i32>(params[P_ARTIC] + 0.5);
  if (a != artic) {
    artic = a;
    if (movement < 0) for (let i = 0; i < voices.length; i++) voices[i].tremolo(artic == 1 ? 11.0 : 0.0);
  }
  const play = <i32>(params[P_PLAY] + 0.5);
  if (play != playParam) {
    playParam = play;
    const start = play >= 1 && play <= 4;
    // A key stops the score, and the window then sets Play back to 0: that key stays held.
    if (start || movement >= 0) stopScore();
    if (start) {
      releaseAll(0.05);
      lastMovement = play == 1 ? movements.length - 1 : play - 2;
      startMovement(play == 1 ? 0 : play - 2);
    }
  }
  const lead = solo!;
  if (movement >= 0 && !lead.playing) { // a movement ended: a breath, then the next
    if (movement >= lastMovement) { movement = -1; for (let i = 0; i < voices.length; i++) voices[i].vibrato(1.0); }
    else if (pause == 0) pause = <i32>(sampleRate * 2.0);
    else {
      pause -= numFrames;
      if (pause <= 0) { pause = 0; startMovement(movement + 1); }
    }
  }
  if (movement >= 0 && lead.playing) { // the accompaniment follows the solo violin's clock
    const list = cues[movement];
    const now = lead.time + <f64>numFrames / sampleRate;
    for (; cue < list.length && list[cue].t <= now; cue++) {
      if (poly <= 1) continue;
      const c = list[cue];
      const v = partVoice(c.part);
      if (c.type == EV_NOTE) v.note(c.a, c.b, c.c, c.d, c.e);
      else if (c.type == EV_LIFT) v.lift(c.a);
      else if (c.type == EV_DYN) v.dynamic(c.a, c.b);
      else if (c.type == EV_VIB) v.vibrato(c.a);
    }
  }

  const outL = changetype<usize>(outBuf), outR = outL + (<usize>MAX_FRAMES << 2);
  lead.render(outL, outR, numFrames); // voice 0 writes, the others add
  const fromL = changetype<usize>(voiceL), fromR = changetype<usize>(voiceR);
  let others = 0;
  for (let k = 1; k < voices.length; k++) {
    const v = voices[k];
    if (!v.awake) continue;
    others++;
    v.violin.render(fromL, fromR, numFrames);
    let peak: f32 = 0;
    for (let i = 0; i < numFrames; i++) {
      const o = <usize>i << 2;
      const l = load<f32>(fromL + o), r = load<f32>(fromR + o);
      peak = <f32>Mathf.max(peak, Mathf.abs(l) + Mathf.abs(r));
      store<f32>(outL + o, load<f32>(outL + o) + l * v.panL);
      store<f32>(outR + o, load<f32>(outR + o) + r * v.panR);
    }
    // a voice that has rung out costs nothing until its next note
    if (v.id < 0 && movement < 0 && peak < 4e-5) {
      v.quiet += numFrames;
      if (<f64>v.quiet > 0.5 * sampleRate) v.awake = false;
    } else v.quiet = 0;
  }
  if (others > 0) { // many instruments together: round off what would clip
    for (let i = 0; i < numFrames; i++) {
      const o = <usize>i << 2;
      store<f32>(outL + o, soften(load<f32>(outL + o)));
      store<f32>(outR + o, soften(load<f32>(outR + o)));
    }
  }
  clock += <f64>numFrames;

  // for the GUI: the solo violin while the sonata plays, else the voice of the newest note
  const voice = voices[movement >= 0 ? 0 : shown];
  const v = voice.violin;
  let sounding = 0;
  for (let k = 0; k < voices.length; k++) if (voices[k].awake && voices[k].violin.gate) sounding++;
  display[0] = <f32>(movement + 1);
  display[1] = movement >= 0 ? <f32>Math.max(0.0, v.time) : 0;
  display[2] = movement >= 0 ? <f32>movements[movement].seconds : 0;
  display[3] = <f32>v.lead;
  display[4] = <f32>v.v2;
  display[5] = <f32>v.bowPos;
  display[6] = <f32>v.level;
  for (let i = 0; i < 4; i++) {
    const s = v.strings[i];
    display[7 + i] = <f32>Math.sqrt(s.energy);
    display[11 + i] = <f32>(s.pitch - LOWER[voice.kind]);
  }
  const flags: i32 = (v.gate ? 1 : 0) + 2 * sounding + 100 * voice.kind;
  display[15] = <f32>flags;
}

@inline function soften(x: f32): f32 {
  const a = Mathf.abs(x);
  if (a <= 0.75) return x;
  const y: f32 = 0.75 + 0.24 * <f32>Math.tanh((<f64>a - 0.75) / 0.24);
  return x < 0 ? -y : y;
}
