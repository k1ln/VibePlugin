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
//   c4_       a note of a chord held over from the chord before (accompaniment only)
//   e4:8{f4}  trill on the top note with the upper note in braces (added for Tartini; not in Cremona)

const TRILL: f64 = 0.072; // seconds per note of a trill

class Tok {
  kind: i32 = 0; // 0 note, 1 rest, 2 hold, 3 dynamic, 4 tempo, 5 vibrato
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
  ev.push(new Ev(0, EV_VIB, vib, 1, 0, -1, 0));
  ev.push(new Ev(0, EV_DYN, piece.start, 0, 0, -1, 0));
  for (let x = 0; x < toks.length; x++) {
    const tok = toks[x];
    if (tok.kind == 3) { dyn = tok.value; continue; }
    if (tok.kind == 4) { bpm = tok.value; continue; }
    if (tok.kind == 5) { vib = tok.value; ev.push(new Ev(t, EV_VIB, vib, 1, 0, -1, 0)); continue; }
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
  for (let x = 0; x < toks.length; x++) {
    const tok = toks[x];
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
    const level = (0.35 + 0.5 * dynamic) * (part == 2 ? 0.9 : 0.75) * (tok.accent ? 1.2 : 1.0);
    cues.push(new Cue(t0, part, EV_DYN, level * (1.0 + rnd.next() * 0.1), 0.01, 0, -1, 0));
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
!0.75 !0.75 g4+d5:3 eb5:1 d5:2 c5+eb5:1 f5:1 g5:2 eb5:2~ g4+eb5:10 g4+d5:2 |
!0.75 c4+c5:4 c4+c5:2~ c#4+bb4:3 a4:1~ bb4:2~ d4+bb4:2 d4+a4:10 |
!0.75 bb4:3 c5:1 bb4:2 g4+b4:6 g4+c5:3 b4:1~ c5:2~ !0.9 g4+c5:4 c#5:2~ |
!0.9 d5:2 c5:1~ bb4:1~ a4:1~ g4:1~ !0.8 bb4:3 c5:1 a4:1.5 a4:0.5 g3+g4:6 g4:6~ |
!0.8 !1.05 bb4+f5:3 g5:1 f5:2 eb5+g5:1 a5:1~ bb5:2~ g5:2~ bb4+g5:2 bb4+f5:8~ d4+f5:2 |
!1.05 eb4+eb5:4 eb4+eb5:2~ !1.15 e4+db5:3 c5:1~ db5:2~ f4+db5:2 !0.9 f4+c5:10~ |
!0.9 !0.75 d4+bb4:3 c5:1 bb4:2 d4+f5:2 d5:2~ bb4:2~ !0.9 eb4+bb4:4 a4:2~ bb4:6 |
!0.9 !0.95 f4+bb4:3 c5:1 bb4:2 f4+f5:2 d5:2~ bb4:2~ g4+bb4:4 a4:2~ bb4:6 |
!0.95 !1.2 e4+g5:4 e4+g5:2 e4+c5:2 e4+d5:2~ bb4:2~ !1 f4+a4:4 g4+c5:2~ f4+c5:4 eb5:2~ |
!1 !0.85 f4+d5:3 c5:1~ bb4:2~ !1 f4+c5:5{d5} bb4:0.5~ c5:0.5~ bb4:2 !1.25 e5+g5:4 e5+g5:4 r:2 |
!1.25 !1 f5:3 eb5:1~ d5:1~ c5:0.5~ bb4:0.5~ f4+c5:5{d5} bb4:0.5~ c5:0.5~ bb4:2 !1.25 e5+g5:4 e5+g5:4 r:2 |
!1.25 !1 f5:3 eb5:1~ d5:1~ c5:0.5~ bb4:0.5~ f4+c5:6{d5} bb3+f4+bb4:12 |
!0.637 !0.637 g4+d5:3 eb5:1 d5:2 c5+eb5:1 f5:1 g5:2 eb5:2~ g4+eb5:10 g4+d5:2 |
!0.637 c4+c5:4 c4+c5:2~ c#4+bb4:3 a4:1~ bb4:2~ d4+bb4:2 d4+a4:10 |
!0.637 bb4:3 c5:1 bb4:2 g4+b4:6 g4+c5:3 b4:1~ c5:2~ !0.765 g4+c5:4 c#5:2~ |
!0.765 d5:2 c5:1~ bb4:1~ a4:1~ g4:1~ !0.68 bb4:3 c5:1 a4:1.5 a4:0.5 g3+g4:6 g4:6~ |
!0.68 !0.892 bb4+f5:3 g5:1 f5:2 eb5+g5:1 a5:1~ bb5:2~ g5:2~ bb4+g5:2 bb4+f5:8~ d4+f5:2 |
!0.892 eb4+eb5:4 eb4+eb5:2~ !0.977 e4+db5:3 c5:1~ db5:2~ f4+db5:2 !0.765 f4+c5:10~ |
!0.765 !0.637 d4+bb4:3 c5:1 bb4:2 d4+f5:2 d5:2~ bb4:2~ !0.765 eb4+bb4:4 a4:2~ bb4:6 |
!0.765 !0.807 f4+bb4:3 c5:1 bb4:2 f4+f5:2 d5:2~ bb4:2~ g4+bb4:4 a4:2~ bb4:6 |
!0.807 !1.02 e4+g5:4 e4+g5:2 e4+c5:2 e4+d5:2~ bb4:2~ !0.85 f4+a4:4 g4+c5:2~ f4+c5:4 eb5:2~ |
!0.85 !0.722 f4+d5:3 c5:1~ bb4:2~ !0.85 f4+c5:5{d5} bb4:0.5~ c5:0.5~ bb4:2 !1.063 e5+g5:4 e5+g5:4 r:2 |
!1.063 !0.85 f5:3 eb5:1~ d5:1~ c5:0.5~ bb4:0.5~ f4+c5:5{d5} bb4:0.5~ c5:0.5~ bb4:2 !1.063 e5+g5:4 e5+g5:4 r:2 |
!1.063 !0.85 f5:3 eb5:1~ d5:1~ c5:0.5~ bb4:0.5~ f4+c5:6{d5} bb3+f4+bb4:12 |
!1 !0.75 d4+b4:3 c5:1 b4:2 d4+f5:4 b4:2~ eb4+c5:3 b4:1~ c5:2~ c5:6 |
!0.75 !0.9 e4+c#5:3 d5:1 c#5:2 !1 e4+c#5:4 g5:2~ !1.1 d4+f#5:3 e5:1 d5:2 !0.9 d5:6 |
!0.9 bb4+d5:3 c5+d5:1~ bb4+d5:2 bb4+d5:4 a4+d5:2~ g4+eb5:3 g4+f5:1~ g4+eb5:2 g4+eb5:4 g4+d5:2~ |
!0.9 a4+c5:3 bb4+c5:1~ a4+c5:2 a4+c5:4 g4+c5:2~ f4+d5:3 f4+eb5:1~ f4+d5:2 f4+d5:4 f4+c5:2~ |
!0.9 g4+bb4:3 a4+bb4:1~ g4+bb4:2 g4+bb4:4 f4+bb4:2~ eb4+c5:3 eb4+d5:1~ eb4+c5:2 eb4+c5:4 eb4+bb4:2~ |
!0.9 f#4+a4:3 g4+a4:1~ f#4+a4:2 f#4+a4:4 d4+c5:2~ g4+c5:2 bb4:1~ a4:1~ g4:2~ g4:4 c#4+bb4:2 |
!0.9 d4+a4:2 g4:1~ f#4:1~ eb4:1~ d4:1~ !0.95 d4:4 c5:2~ !1.05 bb4:4 eb5:2~ !1.15 d5:4 f#5:2~ |
!1.15 !1.25 g5:6 g5:6~ g5:6 g5:4~ eb5:2~ |
!1.25 !1 d5:3 c5:1~ bb4:1~ a4:0.5~ g4:0.5~ a4:5{bb4} g4:0.5~ a4:0.5~ g4:2 !1.25 c#5+e5:4 c#5+e5:4 r:2 |
!1.25 !1 d5:3 c5:1~ bb4:1~ a4:0.5~ g4:0.5~ bb4:3 c5:1~ a4:2 g4:2 !1.25 c#5+e5:4 c#5+e5:4 r:2 |
!1.25 !1 d5:3 c5:1~ bb4:1~ a4:0.5~ g4:0.5~ !0.85 bb4:3 c5:1~ a4:2{bb4} !0.75 g3+g4:12 |
!0.85 !0.637 d4+b4:3 c5:1 b4:2 d4+f5:4 b4:2~ eb4+c5:3 b4:1~ c5:2~ c5:6 |
!0.637 !0.765 e4+c#5:3 d5:1 c#5:2 !0.85 e4+c#5:4 g5:2~ !0.935 d4+f#5:3 e5:1 d5:2 !0.765 d5:6 |
!0.765 bb4+d5:3 c5+d5:1~ bb4+d5:2 bb4+d5:4 a4+d5:2~ g4+eb5:3 g4+f5:1~ g4+eb5:2 g4+eb5:4 g4+d5:2~ |
!0.765 a4+c5:3 bb4+c5:1~ a4+c5:2 a4+c5:4 g4+c5:2~ f4+d5:3 f4+eb5:1~ f4+d5:2 f4+d5:4 f4+c5:2~ |
!0.765 g4+bb4:3 a4+bb4:1~ g4+bb4:2 g4+bb4:4 f4+bb4:2~ eb4+c5:3 eb4+d5:1~ eb4+c5:2 eb4+c5:4 eb4+bb4:2~ |
!0.765 f#4+a4:3 g4+a4:1~ f#4+a4:2 f#4+a4:4 d4+c5:2~ g4+c5:2 bb4:1~ a4:1~ g4:2~ g4:4 c#4+bb4:2 |
!0.765 d4+a4:2 g4:1~ f#4:1~ eb4:1~ d4:1~ !0.807 d4:4 c5:2~ !0.892 bb4:4 eb5:2~ !0.977 d5:4 f#5:2~ |
!0.977 !1.063 g5:6 g5:6~ g5:6 g5:4~ eb5:2~ |
!1.063 !0.85 d5:3 c5:1~ bb4:1~ a4:0.5~ g4:0.5~ a4:5{bb4} g4:0.5~ a4:0.5~ g4:2 !1.063 c#5+e5:4 c#5+e5:4 r:2 |
!1.063 !0.85 d5:3 c5:1~ bb4:1~ a4:0.5~ g4:0.5~ bb4:3 c5:1~ a4:2 g4:2 !1.063 c#5+e5:4 c#5+e5:4 r:2 |
!1.063 !0.85 d5:3 c5:1~ bb4:1~ a4:0.5~ g4:0.5~ !0.722 bb4:3 c5:1~ a4:2{bb4} !0.637 g3+g4:12
`;

const SCORE_II: string = `
!1.1 !1.2 d5:2 |
!1.2 g5:4 d5:4 |
!1.2 g4:6 f4:1 eb4:1 |
!1.2 eb4:0.5 d4:1.5~ c4:1' bb3:1' d4:0.5 c4:1.5~ bb3:1 a3:1 |
!1.2 bb3:0.67 a3:0.67~ g3:0.66~ g3:2 r:2 f5:2 |
!1.2 bb5:4 f5:4 |
!1.2 bb4:6 a4:1 g4:1 |
!1.2 g4:0.5 f4:1.5~ eb4:1' d4:1' f4:0.5 eb4:1.5~ d4:1 c4:1 |
!1.2 d4:0.67 c4:0.67~ bb3:0.66~ bb3:2 r:4 |
!1.2 !1 bb5:1{c6} a5:1~ bb5:1{c6} a5:1 bb5:1 d6:1 c6:1 bb5:1 |
!1 a5:1 g5:1~ f5:1 e5:1~ e5:0.5 f5:3.5~ |
!1 g5:1{a5} f#5:1~ g5:1{a5} f#5:1 g5:1 bb5:1~ a5:1 g5:1 |
!1 f5:1 e5:1~ d5:1 c#5:1~ c#5:0.5 d5:3.5~ |
!1 eb5:1{f5} d5:1~ eb5:1{f5} d5:1 eb5:1 g5:1~ f5:1 eb5:1 |
!1 d5:1{eb5} c5:1~ bb4:1{c5} a4:1~ bb4:1 !0.75 d5:1 g4:1 d5:1 |
!0.75 e4:1 d5:1 f4:1 d5:1 e4:1 d5:1 c5:1{d5} bb4:1 |
!0.75 a4:1 g4:1~ f4:1{g4} e4:1~ f4:1 eb5:1 g4:1 eb5:1 |
!0.75 f#4:1 eb5:1 g4:1 eb5:1 f#4:1 eb5:1 d5:1{eb5} c5:1 |
!0.75 bb4:1 a4:1~ g4:1{a4} f#4:1~ !0.9 g4:1 g5:1 bb4:1 g5:1 |
!0.9 !1.15 a4:1 g5:1 bb4:1 g5:1 a4:1 g5:1 f5:1{g5} eb5:1 |
!1.15 d5:1 c5:1~ bb4:1{c5} a4:1~ bb4:1 ab5:1 g5:1 b4:1 |
!1.15 c5:1{d5} b4:1~ c5:1{d5} b4:1 c5:1 bb5:1 a5:1 c#5:1 |
!1.15 !1.25 d5:1{eb5} c#5:1~ d5:1{eb5} c#5:1 d5:2 c5:1 bb4:1 |
!1.25 a4:1 g4:1 f#4:1 g4:1 g4:3{a4} f#4:0.5~ eb4:0.5~ |
!1.25 !0.75 d4:1 f#4:1 a4:1 d5:1 bb4:1~ g4:0.4~ a4:0.2~ g4:0.2~ e4:0.2~ f#4:1~ g4:1 |
!0.75 d4:1 f#4:1 a4:1 d5:1 bb4:1~ g4:0.4~ a4:0.2~ g4:0.2~ e4:0.2~ f#4:1~ g4:1 |
!0.75 d4:1 f#4:1 a4:1 d5:1 c5:1{d5} b4:1~ !1 ab5:1 f5:1 |
!1 eb5:1{f5} d5:1~ c5:1 eb5:1 d5:1{eb5} c#5:1~ a5:1 g5:1 |
!1 f5:1{g5} e5:1~ d5:1 c#5:1 d5:1 e5:1 f5:1 g5:1 |
!1 a5:2 g5:1 f5:1 e5:1 d5:1~ c#5:1 d5:1 |
!1 !1.25 a4:1 c#5:1 e5:1 a5:1 f5:1{g5} d5:1~ c#5:1 d5:1 |
!1.25 a4:1 c#5:1 e5:1 a5:1 f5:1{g5} d5:1~ c#5:1 d5:1 |
!1.25 a4:1 c#5:1 e5:1 a5:1> g5:1{a5} f#5:1~ g5:1 a5:1> |
!1.25 c5:1{d5} b4:1~ c5:1 c5:1> !0.75 eb4:1' c5:1' d4:1' c5:1' |
!0.75 !1.2 g4:1 c5:1~ bb4:1 g5:1> f5:1{g5} e5:1~ f5:1 g5:1> |
!1.2 bb4:1{c5} a4:1~ bb4:1 bb4:1> !0.75 d4:1' bb4:1' c4:1' bb4:1' |
!0.75 f4:1 bb4:1~ a4:1 d5:1' c#5:1 d5:1~ a5:1 d5:1 |
!0.75 e5:1{f5} d5:1~ d5:1 a4:1 g#4:1' a4:1' d4:1' a4:1' |
!0.75 e4:1 a4:1~ g4:1 c5:1 b4:1 c5:1~ g5:1 c5:1 |
!0.75 d5:1{e5} c5:1~ c5:1 g4:1~ f#4:1' g4:1' c4:1' g4:1' |
!0.75 !0.85 d4:1 g4:1~ f4:1~ bb4:1' a4:1 !0.95 bb4:1~ f5:1 bb4:1~ |
!0.95 d5:1{eb5} bb4:1~ bb4:1' f4:1~ e4:1' f4:1' bb3:1' f4:1' |
!0.95 c4:1 f4:1~ e4:1~ c5:1' !1.2 b4:1> c5:1~ b4:1> c5:1~ |
!1.2 bb4:1{c5} a4:1~ bb4:1~ g5:1' e5:1' c5:1' bb4:1' c4:1' |
!1.2 f4:1 bb4:1~ a4:1~ f5:1 e5:1> f5:1~ e5:1> f5:1~ |
!1.2 eb5:1{f5} d5:1~ eb5:1~ c6:1' a5:1' f5:1' eb5:1' f4:1' |
!1.2 bb4:1 eb5:1~ d5:1 g5:1~ a5:1{bb5} g5:1~ c6:1 g5:1~ |
!1.2 a4:1 c5:1~ g5:1' f5:1' g5:1{a5} f5:1~ c6:1' f5:1' |
!1.2 !0.95 g4:1 bb4:1~ f5:1' eb5:1' f5:1{g5} eb5:1~ bb5:1' eb5:1' |
!0.95 f4:1 a4+c5:1~ eb5:1~ d5:1 !0.75 c5:1{d5} bb4:1~ e4:1' bb4:1~ |
!0.75 c5:1{d5} bb4:1~ f4:1' bb4:1~ c5:1{d5} bb4:1~ e4:1' bb4:1~ |
!0.75 !0.85 c5:1{d5} bb4:1~ f4:1' g4:1' !0.95 a4:1' bb4:1' c5:1' d5:1' |
!0.95 !1.05 eb5:1' b4:1~ c5:1' d5:1' !1.15 eb5:1' f5:1' g5:1' a5:1' |
!1.15 !1.25 bb5:1 f#5:1~ g5:1 d5:1~ eb5:1 b4:1~ c5:1 g4:1~ |
!1.25 f4:1 eb5:1~ d5:1 c5:1 c5:3{d5} bb4:1 |
!1.25 bb3:1 f4:1~ bb4:1~ c5:1' d5:1' bb4:1~ eb5:1 c5:1~ |
!1.25 f5:1 d5:1 c5:1{d5} bb4:1 eb5:1 c5:1 bb4:1{c5} a4:1 |
!1.25 bb3:1 f4:1~ bb4:1~ c5:1' d5:1' bb4:1~ eb5:1 c5:1~ |
!1.25 f5:1 d5:1 c5:1{d5} bb4:1 eb5:1 c5:1 bb4:1{c5} a4:1 |
!1.25 !1.2 bb3+bb4:6 d5:2 |
!1.02 g5:4 d5:4 |
!1.02 g4:6 f4:1 eb4:1 |
!1.02 eb4:0.5 d4:1.5~ c4:1' bb3:1' d4:0.5 c4:1.5~ bb3:1 a3:1 |
!1.02 bb3:0.67 a3:0.67~ g3:0.66~ g3:2 r:2 f5:2 |
!1.02 bb5:4 f5:4 |
!1.02 bb4:6 a4:1 g4:1 |
!1.02 g4:0.5 f4:1.5~ eb4:1' d4:1' f4:0.5 eb4:1.5~ d4:1 c4:1 |
!1.02 d4:0.67 c4:0.67~ bb3:0.66~ bb3:2 r:4 |
!1.02 !0.85 bb5:1{c6} a5:1~ bb5:1{c6} a5:1 bb5:1 d6:1 c6:1 bb5:1 |
!0.85 a5:1 g5:1~ f5:1 e5:1~ e5:0.5 f5:3.5~ |
!0.85 g5:1{a5} f#5:1~ g5:1{a5} f#5:1 g5:1 bb5:1~ a5:1 g5:1 |
!0.85 f5:1 e5:1~ d5:1 c#5:1~ c#5:0.5 d5:3.5~ |
!0.85 eb5:1{f5} d5:1~ eb5:1{f5} d5:1 eb5:1 g5:1~ f5:1 eb5:1 |
!0.85 d5:1{eb5} c5:1~ bb4:1{c5} a4:1~ bb4:1 !0.637 d5:1 g4:1 d5:1 |
!0.637 e4:1 d5:1 f4:1 d5:1 e4:1 d5:1 c5:1{d5} bb4:1 |
!0.637 a4:1 g4:1~ f4:1{g4} e4:1~ f4:1 eb5:1 g4:1 eb5:1 |
!0.637 f#4:1 eb5:1 g4:1 eb5:1 f#4:1 eb5:1 d5:1{eb5} c5:1 |
!0.637 bb4:1 a4:1~ g4:1{a4} f#4:1~ !0.765 g4:1 g5:1 bb4:1 g5:1 |
!0.765 !0.977 a4:1 g5:1 bb4:1 g5:1 a4:1 g5:1 f5:1{g5} eb5:1 |
!0.977 d5:1 c5:1~ bb4:1{c5} a4:1~ bb4:1 ab5:1 g5:1 b4:1 |
!0.977 c5:1{d5} b4:1~ c5:1{d5} b4:1 c5:1 bb5:1 a5:1 c#5:1 |
!0.977 !1.063 d5:1{eb5} c#5:1~ d5:1{eb5} c#5:1 d5:2 c5:1 bb4:1 |
!1.063 a4:1 g4:1 f#4:1 g4:1 g4:3{a4} f#4:0.5~ eb4:0.5~ |
!1.063 !0.637 d4:1 f#4:1 a4:1 d5:1 bb4:1~ g4:0.4~ a4:0.2~ g4:0.2~ e4:0.2~ f#4:1~ g4:1 |
!0.637 d4:1 f#4:1 a4:1 d5:1 bb4:1~ g4:0.4~ a4:0.2~ g4:0.2~ e4:0.2~ f#4:1~ g4:1 |
!0.637 d4:1 f#4:1 a4:1 d5:1 c5:1{d5} b4:1~ !0.85 ab5:1 f5:1 |
!0.85 eb5:1{f5} d5:1~ c5:1 eb5:1 d5:1{eb5} c#5:1~ a5:1 g5:1 |
!0.85 f5:1{g5} e5:1~ d5:1 c#5:1 d5:1 e5:1 f5:1 g5:1 |
!0.85 a5:2 g5:1 f5:1 e5:1 d5:1~ c#5:1 d5:1 |
!0.85 !1.063 a4:1 c#5:1 e5:1 a5:1 f5:1{g5} d5:1~ c#5:1 d5:1 |
!1.063 a4:1 c#5:1 e5:1 a5:1 f5:1{g5} d5:1~ c#5:1 d5:1 |
!1.063 a4:1 c#5:1 e5:1 a5:1> g5:1{a5} f#5:1~ g5:1 a5:1> |
!1.063 c5:1{d5} b4:1~ c5:1 c5:1> !0.637 eb4:1' c5:1' d4:1' c5:1' |
!0.637 !1.02 g4:1 c5:1~ bb4:1 g5:1> f5:1{g5} e5:1~ f5:1 g5:1> |
!1.02 bb4:1{c5} a4:1~ bb4:1 bb4:1> !0.637 d4:1' bb4:1' c4:1' bb4:1' |
!0.637 f4:1 bb4:1~ a4:1 d5:1' c#5:1 d5:1~ a5:1 d5:1 |
!0.637 e5:1{f5} d5:1~ d5:1 a4:1 g#4:1' a4:1' d4:1' a4:1' |
!0.637 e4:1 a4:1~ g4:1 c5:1 b4:1 c5:1~ g5:1 c5:1 |
!0.637 d5:1{e5} c5:1~ c5:1 g4:1~ f#4:1' g4:1' c4:1' g4:1' |
!0.637 !0.722 d4:1 g4:1~ f4:1~ bb4:1' a4:1 !0.807 bb4:1~ f5:1 bb4:1~ |
!0.807 d5:1{eb5} bb4:1~ bb4:1' f4:1~ e4:1' f4:1' bb3:1' f4:1' |
!0.807 c4:1 f4:1~ e4:1~ c5:1' !1.02 b4:1> c5:1~ b4:1> c5:1~ |
!1.02 bb4:1{c5} a4:1~ bb4:1~ g5:1' e5:1' c5:1' bb4:1' c4:1' |
!1.02 f4:1 bb4:1~ a4:1~ f5:1 e5:1> f5:1~ e5:1> f5:1~ |
!1.02 eb5:1{f5} d5:1~ eb5:1~ c6:1' a5:1' f5:1' eb5:1' f4:1' |
!1.02 bb4:1 eb5:1~ d5:1 g5:1~ a5:1{bb5} g5:1~ c6:1 g5:1~ |
!1.02 a4:1 c5:1~ g5:1' f5:1' g5:1{a5} f5:1~ c6:1' f5:1' |
!1.02 !0.807 g4:1 bb4:1~ f5:1' eb5:1' f5:1{g5} eb5:1~ bb5:1' eb5:1' |
!0.807 f4:1 a4+c5:1~ eb5:1~ d5:1 !0.637 c5:1{d5} bb4:1~ e4:1' bb4:1~ |
!0.637 c5:1{d5} bb4:1~ f4:1' bb4:1~ c5:1{d5} bb4:1~ e4:1' bb4:1~ |
!0.637 !0.722 c5:1{d5} bb4:1~ f4:1' g4:1' !0.807 a4:1' bb4:1' c5:1' d5:1' |
!0.807 !0.892 eb5:1' b4:1~ c5:1' d5:1' !0.977 eb5:1' f5:1' g5:1' a5:1' |
!0.977 !1.063 bb5:1 f#5:1~ g5:1 d5:1~ eb5:1 b4:1~ c5:1 g4:1~ |
!1.063 f4:1 eb5:1~ d5:1 c5:1 c5:3{d5} bb4:1 |
!1.063 bb3:1 f4:1~ bb4:1~ c5:1' d5:1' bb4:1~ eb5:1 c5:1~ |
!1.063 f5:1 d5:1 c5:1{d5} bb4:1 eb5:1 c5:1 bb4:1{c5} a4:1 |
!1.063 bb3:1 f4:1~ bb4:1~ c5:1' d5:1' bb4:1~ eb5:1 c5:1~ |
!1.063 f5:1 d5:1 c5:1{d5} bb4:1 eb5:1 c5:1 bb4:1{c5} a4:1 |
!1.063 !1.02 bb3+bb4:6 f5:2 |
!1.2 bb5:4 f5:4 |
!1.2 bb4:6 a4:1 g4:1 |
!1.2 g4:0.5 f4:1.5~ eb4:1 d4:1 f4:0.5 eb4:1.5~ d4:1 c4:1 |
!1.2 d4:0.67 c4:0.67~ bb3:0.66~ bb3:2 r:2 d5:2 |
!1.2 g5:4 d5:4 |
!1.2 g4:6 f4:1 eb4:1 |
!1.2 eb4:0.5 d4:1.5~ c4:1 bb3:1 d4:0.5 c4:1.5~ bb3:1 a3:1 |
!1.2 bb3:0.67 a3:0.67~ g3:0.66~ g3:2 r:4 |
!1.2 !0.75 g5:1{a5} f#5:1~ g5:1{a5} f#5:1 g5:1 bb5:1~ a5:1 g5:1 |
!0.75 f5:1 e5:1~ d5:1 c#5:1~ c#5:0.5 d5:3.5 |
!0.75 f5:1{g5} e5:1~ f5:1{g5} e5:1 f5:1 ab5:1~ g5:1 f5:1 |
!0.75 e5:1 d5:1~ c5:1 b4:1~ b4:0.5 c5:3.5 |
!0.75 !0.9 e5:1{f5} d5:1~ e5:1{f5} d5:1 e5:1 g5:1~ f5:1 e5:1 |
!0.9 d5:1{eb5} c5:1~ bb4:1{c5} a4:1~ bb4:1 d5:1 c5:1 eb5:1 |
!0.9 d5:1 f5:1 eb5:1 g5:1 f5:1 d5:1 c5:1{d5} bb4:1 |
!0.9 a4:1 c5:1 bb4:1 d5:1 c5:1 eb5:1 d5:1 f5:1 |
!0.9 eb5:1 g5:1 f5:1 ab5:1 g5:1 eb5:1 d5:1{eb5} c5:1 |
!0.9 bb4:1 d5:1 c5:1 eb5:1 d5:1 f5:1 e5:1 g5:1 |
!0.9 f5:1 a5:1 g5:1 bb5:1 a5:1 f5:1 e5:1{f5} d5:1 |
!0.9 !1.05 c#5:1 e5:1 d5:1 f5:1 e5:1 g5:1 f5:1 a5:1 |
!1.05 g5:1 e5:1 a4:1 e5:1 !1.15 g5:1 bb5:1~ a5:1>{bb5} g5:1 |
!1.15 f5:1 d5:1 a4:1 d5:1 f5:1 a5:1~ g5:1>{a5} f5:1 |
!1.15 e5:1 c#5:1 a4:1 c#5:1 e5:1 g5:1~ f5:1>{g5} e5:1 |
!1.15 d5:1 a4:1 f4:1 a4:1 d5:1 f5:1~ e5:1>{f5} d5:1 |
!1.15 !0.75 g4:1 f5:1~ bb5:1 g5:1~ f4:1 f5:1~ a5:1 f5:1~ |
!0.75 !0.95 e4:1 e5:1~ g5:1 e5:1~ d4:1 d5:1~ f5:1 d5:1~ |
!0.95 !1.2 a3:1/0 a4:1~/1 a4:1~/2 a5:1'/3 f5:1 d5:0.4~ c#5:0.2~ d5:0.2~ b4:0.2~ c#5:1~ d5:1 |
!1.2 a3:1/0 a4:1~/1 a4:1~/2 a5:1'/3 f5:1 d5:0.4~ c#5:0.2~ d5:0.2~ b4:0.2~ c#5:1~ d5:1 |
!1.2 a3:1/0 a4:1~/1 a4:1~/2 eb5:1'/2 !0.75 d5:1~ c5:1~ bb4:1~ a4:1 |
!0.75 g4:1{a4} f#4:1~ g4:1~ bb4:1' d4:1 bb4:1~ c#4:1 bb4:1~ |
!0.75 d4:1 bb4:1~ a4:1~ d5:1' c5:1' bb4:1' a4:1' g4:1' |
!0.75 f4:1{g4} e4:1~ f4:1~ a4:1' c4:1 a4:1~ b3:1 a4:1~ |
!0.75 c4:1 a4:1~ g4:1~ c5:1' bb4:1' a4:1' g4:1' f4:1' |
!0.75 eb4:1{f4} d4:1~ eb4:1~ g4:1' bb3:1 g4:1~ a3:1 g4:1~ |
!0.75 bb3:1 g4:1~ f4:1~ bb4:1' a4:1' g4:1' f4:1' e4:1' |
!0.75 d4:1 c#4:1~ d4:1~ f4:1' a3:1 f4:1~ g#3:1 f4:1~ |
!0.75 a3:1 f4:1~ e4:1~ a4:1' e5:1> a4:1~ e5:1> g4:1~ |
!0.75 a3:1 d4:1~ f4:1~ a4:1' d5:1> a4:1~ d5:1> f4:1~ |
!0.75 a3:1 c#4:1~ e4:1~ a4:1' e5:1> a4:1~ e5:1> g4:1~ |
!0.75 a3:1 d4:1~ f4:1~ a4:1' d5:1> a4:1~ d5:1> f4:1~ |
!0.75 !0.95 a3:1 c#4:1~ e4:1~ a4:1' g#4:1 a4:1~ g#4:1 a4:1~ |
!0.95 !1.05 d5:1 bb4:1~ a4:1~ g#4:1' g#4:1 a4:1~ g#4:1 a4:1~ |
!1.05 e5:1 bb4:1~ a4:1~ g#4:1' g#4:1 a4:1~ g#4:1 a4:1~ |
!1.05 f5:1 d5:1~ g5:1 e5:1~ e5:4{f5} |
!1.05 !1.25 d5:3 d6:1' b5:1~ g5:1~ f5:1~ g4:1 |
!1.25 c5:1 f5:1~ e5:1 c6:1' a5:1~ f5:1~ eb5:1~ f4:1 |
!1.25 bb4:1 eb5:1~ d5:1 bb5:1' g5:1~ e5:1~ d5:1~ e4:1 |
!1.25 a4:1 d5:1~ c#5:1 a5:1' f#5:1~ d5:1~ c5:1~ d4:1 |
!1.25 !0.75 g3:1 g4:1~ bb4:1 g4:1~ a3:1 a4:1~ c5:1 a4:1~ |
!0.75 !0.9 bb3:1 bb4:1~ d5:1 bb4:1~ c#4:1 c#5:1~ e5:1 c#5:1~ |
!0.9 !1.2 d4:1 d5:1~ f#5:1~ a5:1' g5:1 d5:1 bb4:1 g4:1 |
!1.2 c#4:1 g4:1~ bb4:1~ bb5:1' g5:1 e5:1 bb4:1 g4:1 |
!1.2 d4:1 f#4:1~ a4:1~ a5:1' g5:1 d5:1 bb4:1 g4:1 |
!1.2 c#4:1 g4:1~ bb4:1~ bb5:1' g5:1 e5:1 bb4:1 g4:1 |
!1.2 d4:1 f#4:1~ a4:1~ d5:1 !0.75 c5:1 b4:1~ a4:1{b4} g4:1 |
!0.75 !1.25 g4:1/0 g4:1~/1 d5:1~ d6:1' f5:1 d6:1' bb4:1 d6:1' |
!1.25 !1.15 eb5:1 d6:1~ c6:1 !0.75 c5:1' bb4:1 a4:1~ g4:1{a4} f#4:1 |
!0.75 !1.25 f4:1/0 f4:1~/1 c5:1~ c6:1' eb5:1 c6:1' c5:1 c6:1' |
!1.25 !1.15 d5:1 c6:1~ bb5:1 !0.75 bb4:1 a4:1~ g4:1~ f4:1{g4} eb4:1 |
!0.75 !1.25 eb4:1/0 eb4:1~/1 bb4:1~ bb5:1' d5:1 bb5:1' bb4:1 bb5:1' |
!1.25 !1.15 c5:1 bb5:1~ a5:1 !0.75 a4:1' g4:1 f#4:1~ eb4:1{f4} d4:1 |
!0.75 !1.25 d4:1/0 d4:1~/1 a4:1~ a5:1' c5:1 a5:1' a4:1 a5:1' |
!1.25 !1.1 bb4:1 a5:1~ g5:1 d5:1' !0.75 c5:1{d5} b4:1~ g5:1' eb5:1' |
!0.75 d5:1{eb5} c5:1~ g5:1' e5:1' d5:1{eb5} c#5:1~ bb5:1' g5:1' |
!0.75 !1.25 d4:1 d5:1~ f#5:1~ d6:1' c6:1 a5:1 bb5:1 g5:1 |
!1.25 d4:1 d5:1~ a5:1~ d6:1' c6:1 a5:1 bb5:1 g5:1 |
!1.25 d4:1 d5:1~ a5:1~ eb6:1> d6:1 f#5:1~ g5:1> bb5:1 |
!1.25 a5:1 c#5:1~ d5:1 a5:1> g5:1 b4:1~ c5:1 d5:1 |
!1.25 !0.75 eb5:1 f#4:1~ g4:1~ a4:1~ bb4:1 b4:1~ c5:1~ c#5:1 |
!0.75 !0.95 d5:1 c#5:1~ d5:1 d5:1 !1.1 eb5:1 e5:1~ f5:1 f#5:1 |
!1.1 !1.3 g5:1>{a5} f#5:1~ g5:1 c#5:1 d5:1>{eb5} c5:1~ d5:1 e4:1 |
!1.3 d4:1 c5:1~ bb4:1 a4:1 a4:3{bb4} g4:0.5~ a4:0.5~ |
!1.3 !1.2 g3:1 d4:1~ g4:1~ a4:1~ bb4:1{c5} a4:0.5~ bb4:0.5~ c5:1{d5} bb4:0.5~ c5:0.5~ |
!1.2 d5:1 bb4:1~ a4:1{bb4} g4:1~ c5:1 a4:1~ g4:1{a4} f#4:1~ |
!1.2 g3:1 d4:1~ g4:1~ a4:1~ bb4:1{c5} a4:0.5~ bb4:0.5~ c5:1{d5} bb4:0.5~ c5:0.5~ |
!1.2 d5:1 bb4:1~ a4:1{bb4} g4:1~ c5:1 a4:1~ g4:1{a4} f#4:1~ |
!1.2 g3+g4:6 f5:2 |
!1.02 bb5:4 f5:4 |
!1.02 bb4:6 a4:1 g4:1 |
!1.02 g4:0.5 f4:1.5~ eb4:1 d4:1 f4:0.5 eb4:1.5~ d4:1 c4:1 |
!1.02 d4:0.67 c4:0.67~ bb3:0.66~ bb3:2 r:2 d5:2 |
!1.02 g5:4 d5:4 |
!1.02 g4:6 f4:1 eb4:1 |
!1.02 eb4:0.5 d4:1.5~ c4:1 bb3:1 d4:0.5 c4:1.5~ bb3:1 a3:1 |
!1.02 bb3:0.67 a3:0.67~ g3:0.66~ g3:2 r:4 |
!1.02 !0.637 g5:1{a5} f#5:1~ g5:1{a5} f#5:1 g5:1 bb5:1~ a5:1 g5:1 |
!0.637 f5:1 e5:1~ d5:1 c#5:1~ c#5:0.5 d5:3.5 |
!0.637 f5:1{g5} e5:1~ f5:1{g5} e5:1 f5:1 ab5:1~ g5:1 f5:1 |
!0.637 e5:1 d5:1~ c5:1 b4:1~ b4:0.5 c5:3.5 |
!0.637 !0.765 e5:1{f5} d5:1~ e5:1{f5} d5:1 e5:1 g5:1~ f5:1 e5:1 |
!0.765 d5:1{eb5} c5:1~ bb4:1{c5} a4:1~ bb4:1 d5:1 c5:1 eb5:1 |
!0.765 d5:1 f5:1 eb5:1 g5:1 f5:1 d5:1 c5:1{d5} bb4:1 |
!0.765 a4:1 c5:1 bb4:1 d5:1 c5:1 eb5:1 d5:1 f5:1 |
!0.765 eb5:1 g5:1 f5:1 ab5:1 g5:1 eb5:1 d5:1{eb5} c5:1 |
!0.765 bb4:1 d5:1 c5:1 eb5:1 d5:1 f5:1 e5:1 g5:1 |
!0.765 f5:1 a5:1 g5:1 bb5:1 a5:1 f5:1 e5:1{f5} d5:1 |
!0.765 !0.892 c#5:1 e5:1 d5:1 f5:1 e5:1 g5:1 f5:1 a5:1 |
!0.892 g5:1 e5:1 a4:1 e5:1 !0.977 g5:1 bb5:1~ a5:1>{bb5} g5:1 |
!0.977 f5:1 d5:1 a4:1 d5:1 f5:1 a5:1~ g5:1>{a5} f5:1 |
!0.977 e5:1 c#5:1 a4:1 c#5:1 e5:1 g5:1~ f5:1>{g5} e5:1 |
!0.977 d5:1 a4:1 f4:1 a4:1 d5:1 f5:1~ e5:1>{f5} d5:1 |
!0.977 !0.637 g4:1 f5:1~ bb5:1 g5:1~ f4:1 f5:1~ a5:1 f5:1~ |
!0.637 !0.807 e4:1 e5:1~ g5:1 e5:1~ d4:1 d5:1~ f5:1 d5:1~ |
!0.807 !1.02 a3:1/0 a4:1~/1 a4:1~/2 a5:1'/3 f5:1 d5:0.4~ c#5:0.2~ d5:0.2~ b4:0.2~ c#5:1~ d5:1 |
!1.02 a3:1/0 a4:1~/1 a4:1~/2 a5:1'/3 f5:1 d5:0.4~ c#5:0.2~ d5:0.2~ b4:0.2~ c#5:1~ d5:1 |
!1.02 a3:1/0 a4:1~/1 a4:1~/2 eb5:1'/2 !0.637 d5:1~ c5:1~ bb4:1~ a4:1 |
!0.637 g4:1{a4} f#4:1~ g4:1~ bb4:1' d4:1 bb4:1~ c#4:1 bb4:1~ |
!0.637 d4:1 bb4:1~ a4:1~ d5:1' c5:1' bb4:1' a4:1' g4:1' |
!0.637 f4:1{g4} e4:1~ f4:1~ a4:1' c4:1 a4:1~ b3:1 a4:1~ |
!0.637 c4:1 a4:1~ g4:1~ c5:1' bb4:1' a4:1' g4:1' f4:1' |
!0.637 eb4:1{f4} d4:1~ eb4:1~ g4:1' bb3:1 g4:1~ a3:1 g4:1~ |
!0.637 bb3:1 g4:1~ f4:1~ bb4:1' a4:1' g4:1' f4:1' e4:1' |
!0.637 d4:1 c#4:1~ d4:1~ f4:1' a3:1 f4:1~ g#3:1 f4:1~ |
!0.637 a3:1 f4:1~ e4:1~ a4:1' e5:1> a4:1~ e5:1> g4:1~ |
!0.637 a3:1 d4:1~ f4:1~ a4:1' d5:1> a4:1~ d5:1> f4:1~ |
!0.637 a3:1 c#4:1~ e4:1~ a4:1' e5:1> a4:1~ e5:1> g4:1~ |
!0.637 a3:1 d4:1~ f4:1~ a4:1' d5:1> a4:1~ d5:1> f4:1~ |
!0.637 !0.807 a3:1 c#4:1~ e4:1~ a4:1' g#4:1 a4:1~ g#4:1 a4:1~ |
!0.807 !0.892 d5:1 bb4:1~ a4:1~ g#4:1' g#4:1 a4:1~ g#4:1 a4:1~ |
!0.892 e5:1 bb4:1~ a4:1~ g#4:1' g#4:1 a4:1~ g#4:1 a4:1~ |
!0.892 f5:1 d5:1~ g5:1 e5:1~ e5:4{f5} |
!0.892 !1.063 d5:3 d6:1' b5:1~ g5:1~ f5:1~ g4:1 |
!1.063 c5:1 f5:1~ e5:1 c6:1' a5:1~ f5:1~ eb5:1~ f4:1 |
!1.063 bb4:1 eb5:1~ d5:1 bb5:1' g5:1~ e5:1~ d5:1~ e4:1 |
!1.063 a4:1 d5:1~ c#5:1 a5:1' f#5:1~ d5:1~ c5:1~ d4:1 |
!1.063 !0.637 g3:1 g4:1~ bb4:1 g4:1~ a3:1 a4:1~ c5:1 a4:1~ |
!0.637 !0.765 bb3:1 bb4:1~ d5:1 bb4:1~ c#4:1 c#5:1~ e5:1 c#5:1~ |
!0.765 !1.02 d4:1 d5:1~ f#5:1~ a5:1' g5:1 d5:1 bb4:1 g4:1 |
!1.02 c#4:1 g4:1~ bb4:1~ bb5:1' g5:1 e5:1 bb4:1 g4:1 |
!1.02 d4:1 f#4:1~ a4:1~ a5:1' g5:1 d5:1 bb4:1 g4:1 |
!1.02 c#4:1 g4:1~ bb4:1~ bb5:1' g5:1 e5:1 bb4:1 g4:1 |
!1.02 d4:1 f#4:1~ a4:1~ d5:1 !0.637 c5:1 b4:1~ a4:1{b4} g4:1 |
!0.637 !1.063 g4:1/0 g4:1~/1 d5:1~ d6:1' f5:1 d6:1' bb4:1 d6:1' |
!1.063 !0.977 eb5:1 d6:1~ c6:1 !0.637 c5:1' bb4:1 a4:1~ g4:1{a4} f#4:1 |
!0.637 !1.063 f4:1/0 f4:1~/1 c5:1~ c6:1' eb5:1 c6:1' c5:1 c6:1' |
!1.063 !0.977 d5:1 c6:1~ bb5:1 !0.637 bb4:1 a4:1~ g4:1~ f4:1{g4} eb4:1 |
!0.637 !1.063 eb4:1/0 eb4:1~/1 bb4:1~ bb5:1' d5:1 bb5:1' bb4:1 bb5:1' |
!1.063 !0.977 c5:1 bb5:1~ a5:1 !0.637 a4:1' g4:1 f#4:1~ eb4:1{f4} d4:1 |
!0.637 !1.063 d4:1/0 d4:1~/1 a4:1~ a5:1' c5:1 a5:1' a4:1 a5:1' |
!1.063 !0.935 bb4:1 a5:1~ g5:1 d5:1' !0.637 c5:1{d5} b4:1~ g5:1' eb5:1' |
!0.637 d5:1{eb5} c5:1~ g5:1' e5:1' d5:1{eb5} c#5:1~ bb5:1' g5:1' |
!0.637 !1.063 d4:1 d5:1~ f#5:1~ d6:1' c6:1 a5:1 bb5:1 g5:1 |
!1.063 d4:1 d5:1~ a5:1~ d6:1' c6:1 a5:1 bb5:1 g5:1 |
!1.063 d4:1 d5:1~ a5:1~ eb6:1> d6:1 f#5:1~ g5:1> bb5:1 |
!1.063 a5:1 c#5:1~ d5:1 a5:1> g5:1 b4:1~ c5:1 d5:1 |
!1.063 !0.637 eb5:1 f#4:1~ g4:1~ a4:1~ bb4:1 b4:1~ c5:1~ c#5:1 |
!0.637 !0.807 d5:1 c#5:1~ d5:1 d5:1 !0.935 eb5:1 e5:1~ f5:1 f#5:1 |
!0.935 !1.105 g5:1>{a5} f#5:1~ g5:1 c#5:1 d5:1>{eb5} c5:1~ d5:1 e4:1 |
!1.105 d4:1 c5:1~ bb4:1 a4:1 a4:3{bb4} g4:0.5~ a4:0.5~ |
!1.105 !1.02 g3:1 d4:1~ g4:1~ a4:1~ bb4:1{c5} a4:0.5~ bb4:0.5~ c5:1{d5} bb4:0.5~ c5:0.5~ |
!1.02 d5:1 bb4:1~ a4:1{bb4} g4:1~ c5:1 a4:1~ g4:1{a4} f#4:1~ |
!1.02 g3:1 d4:1~ g4:1~ a4:1~ bb4:1{c5} a4:0.5~ bb4:0.5~ c5:1{d5} bb4:0.5~ c5:0.5~ |
!1.02 d5:1 bb4:1~ a4:1{bb4} g4:1~ c5:1 a4:1~ g4:1{a4} f#4:1~ |
!1.02 g3+g4:8
`;

const SCORE_III: string = `
!0.75 !0.75 g5:2 g5:1' g5:1' g5:3{a5} f#5:0.5~ g5:0.5~ a5:4 d5:4 |
!0.75 eb5:2 d5:1 c5:1 c5:0.5 bb4:2.5~ a4:1~ bb4:1 a4:1~ g4:6 |
!0.75 !0.95 bb5:2 a5:1 g5:1~ f5:2~ eb5:2 d5:3 eb5:1~ f5:4 |
!0.95 !1.2 g5:4 g5:2~ a5:0.5~ bb5:0.5~ a5:0.5~ g5:0.5~ f5:4{g5} eb5:4 |
!1.2 !0.75 g5:4 g5:2~ a5:0.5~ bb5:0.5~ a5:0.5~ g5:0.5~ f5:4{g5} eb5:4 |
!0.75 !0.95 bb5:2 bb5:1' bb5:1' bb5:2~ c6:0.5~ d6:0.5~ c6:0.5~ bb5:0.5~ bb5:3{c6} a5:0.5~ g5:0.5~ f5:2.5{g5} g5:0.5~ f5:0.5~ eb5:0.5~ |
!0.95 !0.8 d5:2.5{eb5} eb5:0.5~ d5:0.5~ c5:0.5~ c5:4{d5} bb4:6 =112 !0.75 g5:2' |
!0.75 g5:2' d5:2' d5:2' bb4:2' |
!0.75 bb4:2' g4:2' g4:2' !0.85 g4+bb4:2' |
!0.85 !0.95 g4+bb4:2' d4+g4:2' d4+g4:2' bb3+d4:2' |
!0.95 bb3+d4:2' g3+d4:2' g3+d4:2' !1.2 g4:1 f#4:1~ |
!1.2 g4:2 g3+d4:1 a3+d4:1~ bb3+d4:1 g3+d4:1~ bb3+d4:1 c4+d4:1~ |
!1.2 d4+d4:6> bb4:1 a4:1~ |
!1.2 bb4:2 bb3+f4:1 c4+f4:1~ d4+g4:1 bb3+g4:1~ d4+f4:1 e4+f4:1~ |
!1.2 f4+f4:6> c5:1 b4:1~ |
!1.2 c5:2 c4+g4:1 d4+g4:1~ e4+g4:1 c4+g4:1~ e4+g4:1 f#4+g4:1~ |
!1.2 g4+g4:6> !0.75 d5:2 |
!0.75 c5:1 d5:1~ bb4:1 d5:1~ a4:1 d5:1~ g4:1 d5:1~ |
!0.75 !1.2 f4+a4+d5:2' f4+a4+d5:2' f4+a4+d5:2' !0.75 d5:2' |
!0.75 c5:1 d5:1~ bb4:1 d5:1~ a4:1 d5:1~ g4:1 d5:1~ |
!0.75 !1.2 d4+a4+d5:2' d4+a4+d5:2' d4+a4+d5:2' !0.75 d5:2' |
!0.75 !0.85 eb5:1 d5:1~ eb5:1 d5:1~ eb5:2 g4+eb5:2 |
!0.85 c5+a4:1 c5+g4:1~ c5+a4:1 c5+g4:1~ c5+a4:2 c#5:2~ |
!0.85 !1.2 d5:1 c#5:1~ d5:1 c#5:1~ d5:2 f#4+d5:2 |
!1.2 bb4+g4:1 bb4+f#4:1~ bb4+g4:1 bb4+f#4:1~ bb4+g4:2 b4:2~ |
!1.2 c5:1 b4:1~ c5:1 b4:1~ c5:2 e4+c5:2 |
!1.2 !0.9 f#4+a4:1 d4:1~ g4+bb4:1 d4:1~ a4+c5:1 d4:1~ g4+bb4:1 d4:1~ |
!0.9 f#4+a4:1 d4:1~ g4+bb4:1 d4:1~ a4+c5:1 d4:1~ g4+bb4:1 d4:1~ |
!0.9 !1.2 f#4+a4:1 d4:1~ d5:1 c5:1~ bb4:1~ a4:1~ g4:1~ f#4:1~ |
!1.2 f#4:1 g4:1~ b3+d4:1 g3:1~ c4+e4:1 g3:1~ d4+f4:1 g3:1~ |
!1.2 c4+e4:1 g3:1~ eb5:1> d5:1~ c#5:1~ b4:1~ a4:1~ g#4:1~ |
!1.2 g#4:1 a4:1~ c#4+e4:1 a3:1~ d4+f4:1 a3:1~ e4+g4:1 a3:1~ |
!1.2 d4+f4:1 a3:1~ a5:1> g5:1~ f5:1~ e5:1~ d5:1~ c#5:1~ |
!1.2 c#5:1 d5:1~ f5:1> e5:1~ d5:1~ c5:1~ bb4:1~ a4:1~ |
!1.2 a4:1 bb4:1~ d5:1~ c5:1~ bb4:1~ a4:1~ g4:1~ f#4:1~ |
!1.2 f#4:1 g4:1~ bb4:1~ a4:1~ g4:1~ f4:1~ e4:1~ d4:1~ |
!1.2 c#4:1 b3:1~ a3:4~ !0.75 a3+e4:2{f4} |
!0.75 !0.8 a3+e4:2~{f4} c#4+e4:2{f4} c#4+e4:2{f4} e4+e4:2{f4} |
!0.8 !0.8 e4+e4:2~{f4} a3+e4:2{f4} a3+e4:2{f4} a3+g4:2{a4} |
!0.8 !0.8 a3+f4:2~{g4} d4+f4:2{g4} d4+f4:2{g4} f4+f4:2{g4} |
!0.8 !0.8 f4+f4:2~{g4} a3+f4:2{g4} a3+f4:2{g4} d4+a4:2{bb4} |
!0.8 !0.85 d4+a4:2~{bb4} f#4+a4:2{bb4} f#4+a4:2{bb4} a4+a4:2{bb4} |
!0.85 !0.9 a4+a4:2~{bb4} d4+a4:2{bb4} d4+a4:2{bb4} d4+bb4:2{c5} |
!0.9 !0.95 d4+bb4:2~{c5} g4+bb4:2{c5} g4+bb4:2{c5} bb4+bb4:2{c5} |
!0.95 !1 bb4+bb4:2~{c5} d4+bb4:2{c5} d4+bb4:2{c5} e4+b4:2{c#5} |
!1 !1.05 e4+b4:2~{c#5} g#4+b4:2{c#5} g#4+b4:2{c#5} b4+b4:2{c#5} |
!1.05 !1.05 b4+b4:2~{c#5} e4+b4:2{c#5} e4+b4:2{c#5} e4+c5:2{d5} |
!1.05 !1.1 e4+c5:2~{d5} a4+c5:2{d5} a4+c5:2{d5} c5+c5:2{d5} |
!1.1 !1.1 c5+c5:2~{d5} e4+c5:2{d5} e4+c5:2{d5} a4+e5:2{f5} |
!1.1 !1.15 a4+e5:2~{f5} c#5+e5:2{f5} c#5+e5:2{f5} e5+e5:2{f5} |
!1.15 !1.2 e5+e5:2~{f5} a4+e5:2{f5} a4+e5:2{f5} a4+f5:2{g5} |
!1.2 !1.2 a4+f5:2~{g5} d5+f5:2{g5} d5+f5:2{g5} f5+f5:2{g5} |
!1.2 !1.25 f5+f5:2~{g5} a4+f5:2{g5} a4+f5:2{g5} a4+g5:2{a5} |
!1.25 !1.3 a4+g5:2~{a5} e5+g5:2{a5} e5+g5:2{a5} g5+g5:2{a5} |
!1.3 g5+g5:7~{a5} a5:1~ |
!1.3 =72 !1.25 a5:2 g5:1~ f5:1~ e5:0.5 f5:0.5~ g5:2.5~ d5:0.5~ c#5:3{d5} d5:0.5~ e5:0.5~ d5:4 |
!1.25 !0.75 a5:2 g5:1~ f5:1~ e5:0.5 f5:0.5~ g5:2.5~ d5:0.5~ c#5:3{d5} d5:0.5~ e5:0.5~ d5:4 |
!0.75 !1.25 d6:2 d6:1' d6:1' d6:3 c6:0.5~ bb5:0.5~ bb5:3{c6} a5:0.5~ bb5:0.5~ a5:2~ g5:2~ |
!1.25 !1.1 f5:1 e5:0.5~ f5:0.5~ g5:1~ d5:1~ e5:4{f5} d5:8~ |
!1.1 !0.75 c5:2 c5:1' c5:1' c5:3 a4:1~ bb4:3{c5} a4:0.5~ bb4:0.5~ a4:3 g4:1~ |
!0.75 !0.85 g4:1.5 a4:0.5~ d4:1.5~ g4:0.5~ !0.75 e4:4{f4} d4:6 =112 d6:2' |
!0.75 d6:2' a5:2' a5:2' f5:2' |
!0.75 f5:2' d5:2' d5:2' !0.85 d5+f5:2' |
!0.85 !0.95 d5+f5:2' a4+d5:2' a4+d5:2' f4+a4:2' |
!0.95 f4+a4:2' d4+a4:2' d4+a4:2' !1.2 d5:1 c#5:1~ |
!1.2 d5:2 d4+a4:1 e4+a4:1~ f4+a4:1 d4+a4:1~ f4+a4:1 g4+a4:1~ |
!1.2 a4+a4:6> f5:1 e5:1~ |
!1.2 f5:2 f4+c5:1 g4+c5:1~ a4+d5:1 f4+d5:1~ a4+d5:1 b4+d5:1~ |
!1.2 c5+c5:6> !1.25 g5:1 f#5:1~ |
!1.25 g5:2 g4+d5:1 a4+d5:1~ bb4+d5:1 g4+d5:1~ bb4+d5:1 c#5+d5:1~ |
!1.25 d5+d5:6 !0.75 d5+d5:2 |
!0.75 d5+eb5:2 c5+eb5:1~ b4+eb5:1~ c5+eb5:2~ c5+eb5:2 |
!0.75 c5+d5:2 bb4+d5:1~ a4+d5:1~ bb4+d5:2~ bb4+d5:2 |
!0.75 bb4+c5:2 a4+c5:1~ g4+c5:1~ a4+c5:2~ a4+c5:2 |
!0.75 a4+bb4:2 g4+bb4:1~ f#4+bb4:1~ g4+bb4:2~ !1.1 g4+bb4:2 |
!1.1 !0.9 f#4+a4:1 d4:1~ g4+bb4:1 d4:1~ a4+c5:1 d4:1~ g4+bb4:1 d4:1~ |
!0.9 f#4+a4:2 e4+a4:1~ f#4+a4:1~ d4+a4:2 g4+bb4:2 |
!0.9 !1.05 f#4+a4:1 d4:1~ g4+bb4:1 d4:1~ a4+c5:1 d4:1~ g4+bb4:1 d4:1~ |
!1.05 f#4+a4:2 e4+a4:1~ f#4+a4:1~ d4:2~ !0.75 d5:1 c5:1~ |
!0.75 b4:1 c5:1~ d5:1~ eb5:1~ f5:1~ ab5:1~ g5:1~ f5:1~ |
!0.75 eb5:1 d5:1~ c5:1~ b4:1~ c5:1~ eb5:1~ bb4:1~ eb5:1~ |
!0.75 !0.85 a4:1 c5:1~ eb5:1~ g5:1~ f5:1~ a5:1~ c6:1~ eb5:1~ |
!0.85 d5:1 c5:1~ bb4:1~ a4:1~ bb4:1~ d5:1~ a4:1~/2 d5:1~ |
!0.85 g4:1 bb4:1~ d5:1~ f5:1~ eb5:1~ g5:1~ bb5:1~ d5:1~ |
!0.85 c5:1 bb4:1~ a4:1~ g4:1~ a4:1~ c5:1~ g4:1~ c5:1~ |
!0.85 !0.95 f#4:1 a4:1~ c5:1~ eb5:1~ !1.1 d5:1~ f#5:1~ a5:1~ c5:1~ |
!1.1 !0.95 bb4:1 a4:1~ g4:1~ f#4:1~ !0.8 g4:2~ !0.75 g3+d4:2{eb4} |
!0.75 !0.8 g3+d4:2~{eb4} bb3+d4:2{eb4} bb3+d4:2{eb4} d4+d4:2{eb4} |
!0.8 !0.8 d4+d4:2~{eb4} g3+d4:2{eb4} g3+d4:2{eb4} g3+eb4:2{f4} |
!0.8 !0.85 g3+eb4:2~{f4} c4+eb4:2{f4} c4+eb4:2{f4} eb4+eb4:2{f4} |
!0.85 !0.85 eb4+eb4:2~{f4} g3+eb4:2{f4} g3+eb4:2{f4} a3+e4:2{f4} |
!0.85 !0.9 a3+e4:2~{f4} c#4+e4:2{f4} c#4+e4:2{f4} e4+e4:2{f4} |
!0.9 !0.9 e4+e4:2~{f4} a3+e4:2{f4} a3+e4:2{f4} a3+f4:2{g4} |
!0.9 !0.95 a3+f4:2~{g4} d4+f4:2{g4} d4+f4:2{g4} f4+f4:2{g4} |
!0.95 !0.95 f4+f4:2~{g4} a3+f4:2{g4} a3+f4:2{g4} d4+a4:2{bb4} |
!0.95 !1 d4+a4:2~{bb4} f#4+a4:2{bb4} f#4+a4:2{bb4} a4+a4:2{bb4} |
!1 !1.05 a4+a4:2~{bb4} d4+a4:2{bb4} d4+a4:2{bb4} d4+bb4:2{c5} |
!1.05 !1.1 d4+bb4:2~{c5} g4+bb4:2{c5} g4+bb4:2{c5} bb4+bb4:2{c5} |
!1.1 !1.15 bb4+bb4:2~{c5} d4+bb4:2{c5} d4+bb4:2{c5} d4+c5:2{d5} |
!1.15 !1.2 d4+c5:2~{d5} a4+c5:2{d5} a4+c5:2{d5} c5+c5:2{d5} |
!1.2 c5+c5:8~{d5} |
!1.2 =72 !1.25 d5:2 c5:1~ bb4:1~ a4:0.5 bb4:0.5~ c5:2.5~ g4:0.5~ f#4:3{g4} g4:0.5~ a4:0.5~ g4:4 |
!1.25 !0.75 d5:2 c5:1~ bb4:1~ a4:0.5 bb4:0.5~ c5:2.5~ g4:0.5~ f#4:3{g4} g4:0.5~ a4:0.5~ g4:4 |
!0.75 !1.25 g5:2 g5:1' g5:1' g5:3 f5:0.5~ e5:0.5~ e5:3{f5} d5:0.5~ e5:0.5~ d5:3 c5:1~ |
!1.25 !0.85 bb4:1 a4:0.5~ bb4:0.5~ c5:1~ g4:1~ a4:4{bb4} g4:8~ |
!0.85 =72 !0.75 f4:2 f4:1' f4:1' f4:3 d4:1~ eb4:3{f4} d4:0.5~ eb4:0.5~ d4:3 c4:1~ |
!0.75 !0.85 c4:1.5 d4:0.5~ g3:1.5~ c4:0.5~ a3:4{bb3} g3:6 =112 !0.75 g5:1 f#5:1~ |
!0.75 g5:2' d5+g5:2' d5+g5:2' bb4+g5:2' |
!0.75 bb4+g5:2' g4+bb4:2' g4+bb4:2' g5:1 f#5:1~ |
!0.75 g5:2' eb5+g5:2' eb5+g5:2' c5+g5:2' |
!0.75 c5+g5:2' g4:2' g4:2' g5:1 f#5:1~ |
!0.75 !0.85 g5:2' d5+g5:2' d5+g5:2' bb4+g5:2' |
!0.85 bb4+g5:2' g4+bb4:2' g4+bb4:2' !1.2 d4:1 c4:1~ |
!1.2 bb3+d4:1 a3+d4:1~ g3+d4:1~ a3+d4:1~ bb3+eb4:1 a3+eb4:1~ bb3+eb4:1~ c4+eb4:1~ |
!1.2 d4+d4:6 !0.75 d5:2{eb5} |
!0.75 d5:2~{eb5} a4+d5:2{eb5} a4+d5:2~{eb5} f#4+d5:2{eb5} |
!0.75 f#4+d5:2~{eb5} d4+d5:2{eb5} d4+d5:2~{eb5} d5:2{eb5} |
!0.75 !0.85 d5:2~{eb5} bb4+d5:2{eb5} bb4+d5:2~{eb5} g4+d5:2{eb5} |
!0.85 g4+d5:2~{eb5} d4+d5:2{eb5} d4+d5:2~{eb5} d5:2{eb5} |
!0.85 !0.95 d5:2~{eb5} a4+d5:2{eb5} a4+d5:2~{eb5} f#4+d5:2{eb5} |
!0.95 f#4+d5:2~{eb5} d4+d5:2{eb5} d4+d5:2~{eb5} d5:2{eb5} |
!0.95 !1.1 d5:2~{eb5} bb4+d5:2{eb5} bb4+d5:2~{eb5} g4+d5:2{eb5} |
!1.1 g4+d5:2~{eb5} d4+d5:2{eb5} d4+d5:2~{eb5} d5:2{eb5} |
!1.1 !0.9 eb5:1 d5:1~ eb5:1 d5:1~ !1.1 eb5:1 d5:1~ c5:1~ !0.95 bb4:1~ |
!0.95 !0.85 a4:1 g4:1~ f4:1~ e4:1~ f4:1~ a4:1~ bb4:1~ c#5:1~ |
!0.85 !0.95 d5:1 c#5:1~ d5:1 c#5:1~ !1.1 d5:1 c5:1~ bb4:1~ !0.95 a4:1~ |
!0.95 !0.85 g4:1 f4:1~ e4:1~ d4:1~ e4:1~ g4:1~ a4:1~ b4:1~ |
!0.85 !0.95 c5:1 b4:1~ c5:1 b4:1~ !1.1 c5:1 bb4:1~ a4:1~ !0.9 g4:1~ |
!0.9 !0.85 f#4:1 e4:1~ d4:1~ e4:1~ d4:1 a5:1> g5:1~ f#5:1~ |
!0.85 !0.95 g5:1 d5:1~ bb4:1~ d5:1~ g4:1 eb5:1> d5:1~ c#5:1~ |
!0.95 !1.05 d5:1 a4:1~ f#4:1~ a4:1~ d4:1 a4:1> g4:1~ f#4:1~ |
!1.05 !1.1 g4:1 d4:1~ bb3:1~ d4:1~ g3:1 a3:1~ bb3:1~ c4:1~ |
!1.1 !1.2 d4:4 d4:1~ g4+bb4:1' f#4+a4:1' g4+bb4:1' |
!1.2 a4+c5:1' g4+bb4:1' f#4+a4:1' g4+bb4:1' a4+c5:1' g4+bb4:1' f#4+a4:1' g4+bb4:1' |
!1.2 d4:2 d4:2 d4:1' g4+bb4:1' f#4+a4:1' g4+bb4:1' |
!1.2 a4+c5:1' g4+bb4:1' f#4+a4:1' g4+bb4:1' a4+c5:1' g4+bb4:1' f#4+a4:1' g4+bb4:1' |
!1.2 d4+d4:8 |
!1.2 =50 &.8 !0.75 eb4+c5:2 eb4+c5:1 eb4+c5:1 eb4+c5:2 g5:2~ g4+f#5:4 g4+f5:4~ |
!0.75 !0.9 c5+e5:4 c5+eb5:4 c5+d5:8 |
!0.9 !1.1 bb4+d5:2 bb4+d5:1 bb4+d5:1 a4+c5:2 g4+bb4:2~ f#4+a4:4{bb4} !1.25 g4+bb4:3 g3:1> |
!1.25 c4+g4+bb4:3 a3:1> d4+f#4+a4:3 d4:1> g3+d4+bb4+g5:14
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
d4:4 d4:2 eb4:4 eb4:2 eb4:2 d4:2 d4:2 d4:4 d4:2 |
c4:4 eb4:2 c4:4 c#4:2 d4:6 d4:6 |
g4:4 g4:2 g4:4 g4:2 g4:4 g4:2 g4:4 g4:2 |
bb4:6 g4:4 f#4:2 g4:3 d4:1 bb3:2 g3:4 r:2 |
f4:4 f4:2 g4:4 g4:2 g4:2 f4:4 f4_:4 f4:2 |
eb4:4 eb4:2 e4:6 f4:2 f4:2 f4:2 f4:4 f4:2 |
d4:4 d4:2 d4:4 d4:2 eb4:4 eb4:2 eb4:4 eb4:2 |
bb4:4 bb4:2 bb4:4 bb4:2 bb4:4 a4:2 bb4:6 |
bb4:4 bb4:2 c5:4 bb4:2 a4:4 bb4:2 c5:4 eb5:2 |
d5:4 bb4:2 bb4:4 a4:2 bb4:2 bb4:2 bb4:2 bb4:2 c5:2 c5:2 |
c5:4 bb4:2 bb4:4 a4:2 bb4:2 bb4:2 bb4:2 bb4:2 c5:2 c5:2 |
c5:4 bb4:2 bb4:4 a4:2 bb4:12 |
d4:4 d4:2 eb4:4 eb4:2 eb4:2 d4:2 d4:2 d4:4 d4:2 |
c4:4 eb4:2 c4:4 c#4:2 d4:6 d4:6 |
g4:4 g4:2 g4:4 g4:2 g4:4 g4:2 g4:4 g4:2 |
bb4:6 g4:4 f#4:2 g4:3 d4:1 bb3:2 g3:4 r:2 |
f4:4 f4:2 g4:4 g4:2 g4:2 f4:4 f4_:4 f4:2 |
eb4:4 eb4:2 e4:6 f4:2 f4:2 f4:2 f4:4 f4:2 |
d4:4 d4:2 d4:4 d4:2 eb4:4 eb4:2 eb4:4 eb4:2 |
bb4:4 bb4:2 bb4:4 bb4:2 bb4:4 a4:2 bb4:6 |
bb4:4 bb4:2 c5:4 bb4:2 a4:4 bb4:2 c5:4 eb5:2 |
d5:4 bb4:2 bb4:4 a4:2 bb4:2 bb4:2 bb4:2 bb4:2 c5:2 c5:2 |
c5:4 bb4:2 bb4:4 a4:2 bb4:2 bb4:2 bb4:2 bb4:2 c5:2 c5:2 |
c5:4 bb4:2 bb4:4 a4:2 bb4:12 |
b4:4 b4:2 b4:4 b4:2 c5:6 c5:6 |
c#5:4 c#5:2 c#5:4 c#5:2 d5:4 g4:2 a4:4 f#4:2 |
bb4:3 c5:1 bb4:2 bb4:4 a4:2 c5:3 d5:1 c5:2 c5:4 bb4:2 |
a4:3 bb4:1 a4:2 a4:4 g4:2 bb4:3 c5:1 bb4:2 bb4:4 a4:2 |
g4:3 a4:1 g4:2 g4:4 f4:2 a4:3 bb4:1 a4:2 a4:4 g4:2 |
f#4:3 g4:1 f#4:2 f#4:4 a4:2 g4:4 g4:2 g4:4 bb4:2 |
a4:4 a4:2 a4:4 d4:2 d4:4 eb4:2 d4:4 f#4:2 |
g4:4 d5:2 g5:4 f5:2 eb5:4 eb5:2 eb5:4 eb5:2 |
d5:4 d5:2 d5:6 d5:2 c#4:2 e4:2 g4:2 bb4:2 c#5:2 |
d5:4 bb4:2 bb4:4 a4:2 g4:2 c#4:2 e4:2 g4:2 bb4:2 c#5:2 |
d5:4 bb4:2 bb4:4 a4:2 g4:12 |
b4:4 b4:2 b4:4 b4:2 c5:6 c5:6 |
c#5:4 c#5:2 c#5:4 c#5:2 d5:4 g4:2 a4:4 f#4:2 |
bb4:3 c5:1 bb4:2 bb4:4 a4:2 c5:3 d5:1 c5:2 c5:4 bb4:2 |
a4:3 bb4:1 a4:2 a4:4 g4:2 bb4:3 c5:1 bb4:2 bb4:4 a4:2 |
g4:3 a4:1 g4:2 g4:4 f4:2 a4:3 bb4:1 a4:2 a4:4 g4:2 |
f#4:3 g4:1 f#4:2 f#4:4 a4:2 g4:4 g4:2 g4:4 bb4:2 |
a4:4 a4:2 a4:4 d4:2 d4:4 eb4:2 d4:4 f#4:2 |
g4:4 d5:2 g5:4 f5:2 eb5:4 eb5:2 eb5:4 eb5:2 |
d5:4 d5:2 d5:6 d5:2 c#4:2 e4:2 g4:2 bb4:2 c#5:2 |
d5:4 bb4:2 bb4:4 a4:2 g4:2 c#4:2 e4:2 g4:2 bb4:2 c#5:2 |
d5:4 bb4:2 bb4:4 a4:2 g4:12
`;
const ACC_I_2: string = `
bb3:4 bb3:2 c4:4 c4:2 c4:2 bb3:2 a3:2 bb3:4 bb3:2 |
g3:4 g3:2 bb3:4 bb3:2 r:12 |
bb3+d4:4 bb3+d4:2 b3+d4:4 b3+d4:2 c4:4 c4:2 c#4:4 c#4:2 |
d4+g4:6 bb3+d4:4 c4+d4:2 bb3+d4:6 r:6 |
d4:4 d4:2 eb4:4 eb4:2 eb4:2 d4:4 d4_:4 d4:2 |
bb3:4 c4:2 d4:6 bb3+d4:2 a3+c4:2 g3+bb3:2 a3+c4:4 a3+c4:2 |
bb3:4 bb3:2 bb3:4 bb3:2 bb3:4 bb3:2 bb3:4 bb3:2 |
bb3+f4:4 f4:2 f4:4 f4:2 c4+g4:4 c4+f4:2 bb3+f4:6 |
e4:4 e4:2 e4:4 e4:2 f4:4 g4:2 a4:4 f4+a4:2 |
f4+bb4:4 d4+f4:2 c4:4 eb4:2 d4:2 c4+e4:2 d4+f4:2 e4+g4:2 e4+g4:2 e4+g4:2 |
eb4+f4:4 d4+f4:2 c4:4 eb4:2 d4:2 c4+e4:2 d4+f4:2 e4+g4:2 e4+g4:2 e4+g4:2 |
eb4+f4:4 d4+f4:2 c4+f4:4 c4+f4:2 d4+f4:12 |
bb3:4 bb3:2 c4:4 c4:2 c4:2 bb3:2 a3:2 bb3:4 bb3:2 |
g3:4 g3:2 bb3:4 bb3:2 r:12 |
bb3+d4:4 bb3+d4:2 b3+d4:4 b3+d4:2 c4:4 c4:2 c#4:4 c#4:2 |
d4+g4:6 bb3+d4:4 c4+d4:2 bb3+d4:6 r:6 |
d4:4 d4:2 eb4:4 eb4:2 eb4:2 d4:4 d4_:4 d4:2 |
bb3:4 c4:2 d4:6 bb3+d4:2 a3+c4:2 g3+bb3:2 a3+c4:4 a3+c4:2 |
bb3:4 bb3:2 bb3:4 bb3:2 bb3:4 bb3:2 bb3:4 bb3:2 |
bb3+f4:4 f4:2 f4:4 f4:2 c4+g4:4 c4+f4:2 bb3+f4:6 |
e4:4 e4:2 e4:4 e4:2 f4:4 g4:2 a4:4 f4+a4:2 |
f4+bb4:4 d4+f4:2 c4:4 eb4:2 d4:2 c4+e4:2 d4+f4:2 e4+g4:2 e4+g4:2 e4+g4:2 |
eb4+f4:4 d4+f4:2 c4:4 eb4:2 d4:2 c4+e4:2 d4+f4:2 e4+g4:2 e4+g4:2 e4+g4:2 |
eb4+f4:4 d4+f4:2 c4+f4:4 c4+f4:2 d4+f4:12 |
d4+g4:4 d4+g4:2 d4+g4:4 d4+g4:2 c4+g4:6 e4+g4:6 |
e4+a4:4 e4+a4:2 e4+a4:4 g4+a4:2 f#4+a4:4 r:8 |
d4:6 d4:6 e4+g4:2 r:10 |
c4:12 d4+f4:2 r:10 |
bb3:12 c4+eb4:2 r:10 |
a3:6 a3:4 c4+d4:2 bb3+d4:4 bb3+d4:2 bb3+d4:4 c#4+e4:2 |
d4+f#4:4 d4+f#4:2 d4+f#4:4 c4:2 bb3:4 bb3:2 bb3:4 c4:2 |
d4:4 g4:2 g4+d5:4 g4+d5:2 g4+c5:4 g4+c5:2 g4+c5:4 g4+bb4:2 |
g4+bb4:4 g4+bb4:2 g4+a4:4 f#4+a4:2 g4:2 r:10 |
d4+a4:4 d4+g4:2 d4+g4:4 c4+f#4:2 bb3:2 r:10 |
d4+a4:4 d4+g4:2 d4+g4:4 c4+f#4:2 bb3+d4:12 |
d4+g4:4 d4+g4:2 d4+g4:4 d4+g4:2 c4+g4:6 e4+g4:6 |
e4+a4:4 e4+a4:2 e4+a4:4 g4+a4:2 f#4+a4:4 r:8 |
d4:6 d4:6 e4+g4:2 r:10 |
c4:12 d4+f4:2 r:10 |
bb3:12 c4+eb4:2 r:10 |
a3:6 a3:4 c4+d4:2 bb3+d4:4 bb3+d4:2 bb3+d4:4 c#4+e4:2 |
d4+f#4:4 d4+f#4:2 d4+f#4:4 c4:2 bb3:4 bb3:2 bb3:4 c4:2 |
d4:4 g4:2 g4+d5:4 g4+d5:2 g4+c5:4 g4+c5:2 g4+c5:4 g4+bb4:2 |
g4+bb4:4 g4+bb4:2 g4+a4:4 f#4+a4:2 g4:2 r:10 |
d4+a4:4 d4+g4:2 d4+g4:4 c4+f#4:2 bb3:2 r:10 |
d4+a4:4 d4+g4:2 d4+g4:4 c4+f#4:2 bb3+d4:12
`;
const ACC_I_3: string = `
g2:12 g2:6 g2:4 g3:2 |
eb3:3 d3:1 c3:2 g3:4 g2:2 c3:6 d3:4 c3:2 |
bb2:3 a2:1 g2:2 f3:4 f3:2 eb3:6 eb3:4 eb3:2 |
d3:4 g3:2 d3:4 d2:2 g2:6 r:6 |
bb2:6 bb2:6 bb2:4 c3:2 d3:4 bb2:2 |
g3:4 a3:2 bb3:4 bb2:2 f3:6 f2:6 |
f3:4 f3:2 f3:4 f3:2 g3:3 a3:1 g3:2 g3:4 g2:2 |
d3:4 d3:2 d3:4 d3:2 eb3:3 f3:1 eb3:2 eb3:4 d3:2 |
c3:4 c3:2 c3:4 c3:2 f3:6 f2:4 f3:2 |
bb3:4 bb3:2 f3:4 f3:2 g3:4 c3:2 c3:4 bb2:2 |
a2:4 bb2:2 f3:4 f3:2 g3:4 c3:2 c3:4 bb2:2 |
a2:4 bb2:2 f3:4 f2:2 bb2:12 |
g2:12 g2:6 g2:4 g3:2 |
eb3:3 d3:1 c3:2 g3:4 g2:2 c3:6 d3:4 c3:2 |
bb2:3 a2:1 g2:2 f3:4 f3:2 eb3:6 eb3:4 eb3:2 |
d3:4 g3:2 d3:4 d2:2 g2:6 r:6 |
bb2:6 bb2:6 bb2:4 c3:2 d3:4 bb2:2 |
g3:4 a3:2 bb3:4 bb2:2 f3:6 f2:6 |
f3:4 f3:2 f3:4 f3:2 g3:3 a3:1 g3:2 g3:4 g2:2 |
d3:4 d3:2 d3:4 d3:2 eb3:3 f3:1 eb3:2 eb3:4 d3:2 |
c3:4 c3:2 c3:4 c3:2 f3:6 f2:4 f3:2 |
bb3:4 bb3:2 f3:4 f3:2 g3:4 c3:2 c3:4 bb2:2 |
a2:4 bb2:2 f3:4 f3:2 g3:4 c3:2 c3:4 bb2:2 |
a2:4 bb2:2 f3:4 f2:2 bb2:12 |
f3:6 f3:6 eb3:3 d3:1 c3:2 c3:4 eb3:2 |
g3:6 g3:4 c#3:2 d3:4 e3:2 f#3:4 d3:2 |
g3:3 a3:1 g3:2 g3:4 f3:2 eb3:6 r:6 |
f3:3 g3:1 f3:2 f3:4 eb3:2 d3:6 r:6 |
eb3:3 f3:1 eb3:2 eb3:4 d3:2 c3:6 r:6 |
d3:3 eb3:1 d3:2 d3:4 f#3:2 g3:4 g2:2 g2:4 g3:2 |
d3:4 d2:2 d2:4 f#2:2 g2:4 g2:2 g2:4 a2:2 |
bb2:4 bb2:2 bb2:4 b2:2 c3:4 c3:2 c3:4 c#3:2 |
d3:4 g3:2 d3:4 d3:2 e3:2 r:2 g3:2 g3:4 g3:2 |
f#3:4 g3:2 d3:4 d3:2 e3:2 r:2 g3:2 g3:4 g3:2 |
f#3:4 g3:2 d3:4 d2:2 g2:12 |
f3:6 f3:6 eb3:3 d3:1 c3:2 c3:4 eb3:2 |
g3:6 g3:4 c#3:2 d3:4 e3:2 f#3:4 d3:2 |
g3:3 a3:1 g3:2 g3:4 f3:2 eb3:6 r:6 |
f3:3 g3:1 f3:2 f3:4 eb3:2 d3:6 r:6 |
eb3:3 f3:1 eb3:2 eb3:4 d3:2 c3:6 r:6 |
d3:3 eb3:1 d3:2 d3:4 f#3:2 g3:4 g2:2 g2:4 g3:2 |
d3:4 d2:2 d2:4 f#2:2 g2:4 g2:2 g2:4 a2:2 |
bb2:4 bb2:2 bb2:4 b2:2 c3:4 c3:2 c3:4 c#3:2 |
d3:4 g3:2 d3:4 d3:2 e3:2 r:2 g3:2 g3:4 g3:2 |
f#3:4 g3:2 d3:4 d3:2 e3:2 r:2 g3:2 g3:4 g3:2 |
f#3:4 g3:2 d3:4 d2:2 g2:12
`;
const ACC_II_1: string = `
r:2 |
r:8 |
r:2 g4:2 g4:2 g4:2 |
d5:4 a4:4 |
g4:4 r:4 |
r:8 |
r:2 bb4:2 bb4:2 c5:2 |
d5:4 c5:4 |
bb4:4 r:4 |
bb4:2 bb4:2 bb4:2 c5:2 |
c5:4 r:4 |
g4:2 g4:2 g4:2 a4:2 |
a4:4 r:4 |
eb4:2 eb4:2 eb4:2 f4:2 |
f4:4 r:2 f4:2 |
e4:2 f4:2 g4:2 c5:2 |
a4:2 g4:2 f4:2 g4:2 |
f#4:2 g4:2 a4:2 d5:2 |
bb4:2 a4:2 g4:2 bb4:2 |
a4:2 bb4:2 c5:2 f5:2 |
d5:2 c5:2 bb4:2 b4:2 |
c5:4 r:2 c#5:2 |
d5:4 r:2 bb4:2 |
c5:4 bb4:4 |
c5:2 d5:2 bb4:2 g5:2 |
f#5:2 d5:2 bb4:2 g4:2 |
f#4:2 r:2 d5:4 |
c5:2 r:2 e5:4 |
d5:2 r:2 d5:2 d5:2 |
d5:4 d5:4 |
c#5:2 a5:2 f5:2 d6:2 |
c#6:2 a5:2 f5:2 d5:2 |
c#5:2 r:2 e4:2 e4:2 |
f#4:2 c5:2 c5:2 c5:2 |
c5:2 bb4:2 d4:2 d4:2 |
e4:2 bb4:2 bb4:2 bb4:2 |
bb4:2 a4:2 r:4 |
r:2 d5:2 d5:2 d5:2 |
d5:2 c5:2 r:4 |
r:2 c5:2 c5:2 c5:2 |
c5:2 bb4:2 r:4 |
r:2 bb4:2 bb4:2 bb4:2 |
bb4:2 r:2 e4:4 |
f4:4 g4:4 |
c4:2 r:2 a4:4 |
bb4:4 c5:4 |
f4:2 r:2 d4:2 e4:2 |
f4:2 c4:4 f4:2 |
eb4:2 bb3:4 eb4:2 |
d4:2 f4:2 bb4:4 |
bb4:2 r:2 bb4:4 |
bb4:8 |
bb4:4 a4:4 |
bb4:4 bb4:2 eb4:2 |
c5:2 bb4:2 bb4:2 a4:2 |
bb4:2 bb3:2 d4:2 eb4:2 |
f4:2 bb4:2 bb4:2 a4:2 |
bb4:2 bb3:2 d4:2 eb4:2 |
f4:2 bb4:2 bb4:2 a4:2 |
bb4:6 r:2 |
r:8 |
r:2 g4:2 g4:2 g4:2 |
d5:4 a4:4 |
g4:4 r:4 |
r:8 |
r:2 bb4:2 bb4:2 c5:2 |
d5:4 c5:4 |
bb4:4 r:4 |
bb4:2 bb4:2 bb4:2 c5:2 |
c5:4 r:4 |
g4:2 g4:2 g4:2 a4:2 |
a4:4 r:4 |
eb4:2 eb4:2 eb4:2 f4:2 |
f4:4 r:2 f4:2 |
e4:2 f4:2 g4:2 c5:2 |
a4:2 g4:2 f4:2 g4:2 |
f#4:2 g4:2 a4:2 d5:2 |
bb4:2 a4:2 g4:2 bb4:2 |
a4:2 bb4:2 c5:2 f5:2 |
d5:2 c5:2 bb4:2 b4:2 |
c5:4 r:2 c#5:2 |
d5:4 r:2 bb4:2 |
c5:4 bb4:4 |
c5:2 d5:2 bb4:2 g5:2 |
f#5:2 d5:2 bb4:2 g4:2 |
f#4:2 r:2 d5:4 |
c5:2 r:2 e5:4 |
d5:2 r:2 d5:2 d5:2 |
d5:4 d5:4 |
c#5:2 a5:2 f5:2 d6:2 |
c#6:2 a5:2 f5:2 d5:2 |
c#5:2 r:2 e4:2 e4:2 |
f#4:2 c5:2 c5:2 c5:2 |
c5:2 bb4:2 d4:2 d4:2 |
e4:2 bb4:2 bb4:2 bb4:2 |
bb4:2 a4:2 r:4 |
r:2 d5:2 d5:2 d5:2 |
d5:2 c5:2 r:4 |
r:2 c5:2 c5:2 c5:2 |
c5:2 bb4:2 r:4 |
r:2 bb4:2 bb4:2 bb4:2 |
bb4:2 r:2 e4:4 |
f4:4 g4:4 |
c4:2 r:2 a4:4 |
bb4:4 c5:4 |
f4:2 r:2 d4:2 e4:2 |
f4:2 c4:4 f4:2 |
eb4:2 bb3:4 eb4:2 |
d4:2 f4:2 bb4:4 |
bb4:2 r:2 bb4:4 |
bb4:8 |
bb4:4 a4:4 |
bb4:4 bb4:2 eb4:2 |
c5:2 bb4:2 bb4:2 a4:2 |
bb4:2 bb3:2 d4:2 eb4:2 |
f4:2 bb4:2 bb4:2 a4:2 |
bb4:2 bb3:2 d4:2 eb4:2 |
f4:2 bb4:2 bb4:2 a4:2 |
bb4:6 r:2 |
r:8 |
r:2 bb4:2 bb4:2 bb4:2 |
d5:4 c5:4 |
bb4:4 r:4 |
r:8 |
r:2 g4:2 g4:2 g4:2 |
bb4:4 a4:4 |
g4:4 r:4 |
e5:6 a5:2 |
g5:2 a4:2 a4:2 r:2 |
d5:6 g5:2 |
e5:2 g4:2 g4:2 r:2 |
c5:6 f5:2 |
d5:2 f4:2 g4:2 f4:2 |
f4:2 a4:2 bb4:2 g4:2 |
a4:2 e4:2 f4:2 g4:2 |
g4:2 b4:2 c5:2 a4:2 |
bb4:2 c5:2 d5:2 e5:2 |
f5:2 g5:2 a5:2 bb5:2 |
c#5:2 d5:2 e5:2 f5:2 |
g5:6 e6:2 |
a5:6 d6:2 |
e5:6 c#6:2 |
d6:2 r:2 a4:2 f5:2 |
f5:2 e5:2 e5:2 d5:2 |
d5:2 c#5:2 d5:2 f5:2 |
g5:2 a5:2 f5:2 d5:2 |
c#5:2 a5:2 f5:2 d5:2 |
c#5:2 c5:2 d5:4 |
bb4:4 bb4:2 bb4:2 |
bb4:2 a4:2 a4:4 |
a4_:4 a4:2 a4:2 |
a4:2 g4:2 g4:4 |
g4_:4 g4:2 g4:2 |
g4:2 f4:2 f4:4 |
f4_:4 f4:2 f4:2 |
f4:2 e4:2 a4:2 g4:2 |
f4:4 a4:2 f4:2 |
e4:4 a4:2 g4:2 |
f4:4 a4:2 f4:2 |
e4:4 a4:2 a4:2 |
d5:4 a4:2 a4:2 |
e5:4 a4:2 a4:2 |
a4:2 d5:2 d5:2 c#5:2 |
d5:4 g5:2 f5:2 |
f5:2 e5:2 f5:2 eb5:2 |
eb5:2 d5:2 e5:2 d5:2 |
d5:2 c#5:2 d5:2 c5:2 |
bb4:2 g4:4 g4:2 |
g4:2 g4:2 g4:2 a4:2 |
f#4:2 r:2 d4:2 g4:2 |
b4:2 g5:2 g5:2 g5:2 |
f#5:2 r:2 d4:2 g4:2 |
bb4:2 g5:2 g5:2 g5:2 |
f#5:2 r:6 |
r:2 d5:2 d5:2 d5:2 |
d5:2 c5:2 r:4 |
r:2 c5:2 c5:2 c5:2 |
c5:2 bb4:2 r:4 |
r:2 bb4:2 bb4:2 bb4:2 |
bb4:2 a4:2 r:4 |
r:2 a4:2 a4:2 a4:2 |
g4:2 r:2 g4:4 |
g4:2 bb4:2 bb4:2 bb4:2 |
a4:2 d5:2 c5:2 bb4:2 |
a4:2 d5:2 c5:2 bb4:2 |
a4:4 bb4:4 |
a4:2 a4:2 b4:2 b4:2 |
c5:2 g4:2 g4:2 bb4:2 |
a4:2 f#4:2 a4:2 a4:2 |
g4:2 bb4:2 a4:2 g4:2 |
f#4:2 g4:2 g4:2 f#4:2 |
g4:2 r:2 g4:2 g4:2 |
g4:2 g4:2 eb4:2 f#4:2 |
g4:2 r:2 d5:2 eb5:2 |
d5:2 g4:2 g4:2 f#4:2 |
g4:8 |
r:8 |
r:2 bb4:2 bb4:2 bb4:2 |
d5:4 c5:4 |
bb4:4 r:4 |
r:8 |
r:2 g4:2 g4:2 g4:2 |
bb4:4 a4:4 |
g4:4 r:4 |
e5:6 a5:2 |
g5:2 a4:2 a4:2 r:2 |
d5:6 g5:2 |
e5:2 g4:2 g4:2 r:2 |
c5:6 f5:2 |
d5:2 f4:2 g4:2 f4:2 |
f4:2 a4:2 bb4:2 g4:2 |
a4:2 e4:2 f4:2 g4:2 |
g4:2 b4:2 c5:2 a4:2 |
bb4:2 c5:2 d5:2 e5:2 |
f5:2 g5:2 a5:2 bb5:2 |
c#5:2 d5:2 e5:2 f5:2 |
g5:6 e6:2 |
a5:6 d6:2 |
e5:6 c#6:2 |
d6:2 r:2 a4:2 f5:2 |
f5:2 e5:2 e5:2 d5:2 |
d5:2 c#5:2 d5:2 f5:2 |
g5:2 a5:2 f5:2 d5:2 |
c#5:2 a5:2 f5:2 d5:2 |
c#5:2 c5:2 d5:4 |
bb4:4 bb4:2 bb4:2 |
bb4:2 a4:2 a4:4 |
a4_:4 a4:2 a4:2 |
a4:2 g4:2 g4:4 |
g4_:4 g4:2 g4:2 |
g4:2 f4:2 f4:4 |
f4_:4 f4:2 f4:2 |
f4:2 e4:2 a4:2 g4:2 |
f4:4 a4:2 f4:2 |
e4:4 a4:2 g4:2 |
f4:4 a4:2 f4:2 |
e4:4 a4:2 a4:2 |
d5:4 a4:2 a4:2 |
e5:4 a4:2 a4:2 |
a4:2 d5:2 d5:2 c#5:2 |
d5:4 g5:2 f5:2 |
f5:2 e5:2 f5:2 eb5:2 |
eb5:2 d5:2 e5:2 d5:2 |
d5:2 c#5:2 d5:2 c5:2 |
bb4:2 g4:4 g4:2 |
g4:2 g4:2 g4:2 a4:2 |
f#4:2 r:2 d4:2 g4:2 |
b4:2 g5:2 g5:2 g5:2 |
f#5:2 r:2 d4:2 g4:2 |
bb4:2 g5:2 g5:2 g5:2 |
f#5:2 r:6 |
r:2 d5:2 d5:2 d5:2 |
d5:2 c5:2 r:4 |
r:2 c5:2 c5:2 c5:2 |
c5:2 bb4:2 r:4 |
r:2 bb4:2 bb4:2 bb4:2 |
bb4:2 a4:2 r:4 |
r:2 a4:2 a4:2 a4:2 |
g4:2 r:2 g4:4 |
g4:2 bb4:2 bb4:2 bb4:2 |
a4:2 d5:2 c5:2 bb4:2 |
a4:2 d5:2 c5:2 bb4:2 |
a4:4 bb4:4 |
a4:2 a4:2 b4:2 b4:2 |
c5:2 g4:2 g4:2 bb4:2 |
a4:2 f#4:2 a4:2 a4:2 |
g4:2 bb4:2 a4:2 g4:2 |
f#4:2 g4:2 g4:2 f#4:2 |
g4:2 r:2 g4:2 g4:2 |
g4:2 g4:2 eb4:2 f#4:2 |
g4:2 r:2 d5:2 eb5:2 |
d5:2 g4:2 g4:2 f#4:2 |
g4:8
`;
const ACC_II_2: string = `
r:2 |
r:8 |
r:2 r:2 d4:2 eb4:2 |
d4+g4+bb4:4 c4+d4+f#4:4 |
bb3+d4:4 r:4 |
r:8 |
r:2 bb3+d4:2 bb3+f4:2 bb3+g4:2 |
f4+bb4:4 eb4+f4+a4:4 |
d4+f4:4 r:4 |
f4:2 f4:2 f4:2 g4+bb4:2 |
a4:4 r:4 |
d4:2 d4:2 d4:2 e4+g4:2 |
f4:4 r:4 |
bb3:2 bb3:2 bb3:2 c4+eb4:2 |
d4:4 r:2 d4:2 |
d4:2 d4:2 e4:2 c4+g4:2 |
c4+f4:2 bb3+c4:2 a3+c4:2 eb4:2 |
eb4:2 eb4:2 eb4:2 d4+a4:2 |
d4+g4:2 c4+d4:2 bb3+d4:2 g4:2 |
g4:2 g4:2 a4:2 f4+c5:2 |
f4+bb4:2 eb4+f4:2 d4+f4:2 d4+g4:2 |
eb4+g4:4 r:2 e4+a4:2 |
f4+a4:4 r:2 d4+g4:2 |
eb4+g4:4 e4+g4:4 |
f#4:2 d4+a4:2 d4+g4:2 bb4:2 |
c5:2 d4+a4:2 d4+g4:2 bb3:2 |
a3:2 r:2 f4:4 |
eb4:2 r:2 g4:4 |
f4:2 r:2 f4:2 f4:2 |
a4:4 e4+bb4:4 |
e4+a4:2 a4+e5:2 a4+d5:2 a5:2 |
g5:2 a4+e5:2 a4+d5:2 f4:2 |
e4:2 r:2 c#4:2 c#4:2 |
c4:2 c4:2 eb4:2 d4:2 |
d4:2 d4:2 bb3:2 bb3:2 |
bb3:2 bb3:2 d4:2 c4:2 |
c4:2 c4:2 r:4 |
r:2 d4:2 d4:2 d4:2 |
d4:2 c4:2 r:4 |
r:2 c4:2 c4:2 c4:2 |
c4:2 bb3:2 r:4 |
r:2 bb3:2 bb3:2 bb3:2 |
bb3:2 r:2 c4:4 |
bb3:4 bb3:4 |
a3:2 r:2 f4:4 |
eb4:4 eb4:4 |
d4:2 r:2 r:2 r:2 |
r:2 r:4 r:2 |
r:2 r:4 r:2 |
r:2 r:2 c4+g4:4 |
d4+f4:2 r:2 c4+g4:4 |
d4+f4:8 |
eb4:4 eb4:4 |
d4:4 eb4:2 r:2 |
eb4+f4:2 d4+f4:2 c4+f4:2 eb4+f4:2 |
d4+f4:2 r:2 bb3:2 bb3:2 |
bb3:2 d4:2 c4:2 c4:2 |
d4:2 r:2 r:2 r:2 |
bb3:2 d4:2 e4:2 c4:2 |
d4:6 r:2 |
r:8 |
r:2 r:2 d4:2 eb4:2 |
d4+g4+bb4:4 c4+d4+f#4:4 |
bb3+d4:4 r:4 |
r:8 |
r:2 bb3+d4:2 bb3+f4:2 bb3+g4:2 |
f4+bb4:4 eb4+f4+a4:4 |
d4+f4:4 r:4 |
f4:2 f4:2 f4:2 g4+bb4:2 |
a4:4 r:4 |
d4:2 d4:2 d4:2 e4+g4:2 |
f4:4 r:4 |
bb3:2 bb3:2 bb3:2 c4+eb4:2 |
d4:4 r:2 d4:2 |
d4:2 d4:2 e4:2 c4+g4:2 |
c4+f4:2 bb3+c4:2 a3+c4:2 eb4:2 |
eb4:2 eb4:2 eb4:2 d4+a4:2 |
d4+g4:2 c4+d4:2 bb3+d4:2 g4:2 |
g4:2 g4:2 a4:2 f4+c5:2 |
f4+bb4:2 eb4+f4:2 d4+f4:2 d4+g4:2 |
eb4+g4:4 r:2 e4+a4:2 |
f4+a4:4 r:2 d4+g4:2 |
eb4+g4:4 e4+g4:4 |
f#4:2 d4+a4:2 d4+g4:2 bb4:2 |
c5:2 d4+a4:2 d4+g4:2 bb3:2 |
a3:2 r:2 f4:4 |
eb4:2 r:2 g4:4 |
f4:2 r:2 f4:2 f4:2 |
a4:4 e4+bb4:4 |
e4+a4:2 a4+e5:2 a4+d5:2 a5:2 |
g5:2 a4+e5:2 a4+d5:2 f4:2 |
e4:2 r:2 c#4:2 c#4:2 |
c4:2 c4:2 eb4:2 d4:2 |
d4:2 d4:2 bb3:2 bb3:2 |
bb3:2 bb3:2 d4:2 c4:2 |
c4:2 c4:2 r:4 |
r:2 d4:2 d4:2 d4:2 |
d4:2 c4:2 r:4 |
r:2 c4:2 c4:2 c4:2 |
c4:2 bb3:2 r:4 |
r:2 bb3:2 bb3:2 bb3:2 |
bb3:2 r:2 c4:4 |
bb3:4 bb3:4 |
a3:2 r:2 f4:4 |
eb4:4 eb4:4 |
d4:2 r:2 r:2 r:2 |
r:2 r:4 r:2 |
r:2 r:4 r:2 |
r:2 r:2 c4+g4:4 |
d4+f4:2 r:2 c4+g4:4 |
d4+f4:8 |
eb4:4 eb4:4 |
d4:4 eb4:2 r:2 |
eb4+f4:2 d4+f4:2 c4+f4:2 eb4+f4:2 |
d4+f4:2 r:2 bb3:2 bb3:2 |
bb3:2 d4:2 c4:2 c4:2 |
d4:2 r:2 r:2 r:2 |
bb3:2 d4:2 e4:2 c4:2 |
d4:6 r:2 |
r:8 |
r:2 bb3+d4:2 bb3+f4:2 bb3+g4:2 |
f4+bb4:4 eb4+f4+a4:4 |
d4+f4:4 r:4 |
r:8 |
r:2 r:2 d4:2 eb4:2 |
d4+g4:4 c4+d4+f#4:4 |
bb3+d4:4 r:4 |
bb4:6 a4+e5:2 |
a4+d5:2 g4:2 f4:2 r:2 |
ab4:6 g4+d5:2 |
g4+c5:2 f4:2 e4:2 r:2 |
f4:6 f4+c5:2 |
f4+bb4:2 eb4:2 d4:2 c4:2 |
d4:2 eb4:2 f4:2 c4:2 |
c4:2 bb3:2 c4:2 d4:2 |
eb4:2 f4:2 g4:2 d4:2 |
d4:2 f4:2 f4:2 a4:2 |
f4+d5:2 g4+d5:2 a4+d5:2 bb4+d5:2 |
c#4+a4:2 d4+a4:2 e4+a4:2 f4+bb4:2 |
g4+e5:6 e5+g5:2 |
d5+f5:6 f5+a5:2 |
c#5:6 e5+a5:2 |
d5+a5:2 r:2 f4:2 a4:2 |
bb4:2 bb4:2 a4:2 a4:2 |
g4:2 g4:2 f4:2 a4+d5:2 |
a4+c#5:2 a4+e5:2 a4+d5:2 f4+b4:2 |
e4+a4:2 a4+e5:2 a4+d5:2 f4+b4:2 |
e4+a4:2 eb4+a4:2 d4+a4:4 |
d4+g4:4 d4:2 c#4:2 |
d4:2 f4:2 c4:4 |
c4_:4 c4:2 b3:2 |
c4:2 e4:2 bb3:4 |
bb3_:4 bb3:2 a3:2 |
bb3:2 d4:2 a3:4 |
a3_:4 a3:2 g#3:2 |
a3:2 c#4:2 c#4:2 e4:2 |
d4:4 f4:2 d4:2 |
c#4:4 c#4:2 e4:2 |
d4:4 f4:2 d4:2 |
c#4:4 c#4+e4:2 c#4+e4:2 |
d4+a4:4 f4:2 f4:2 |
e4+a4:4 c#4+g4:2 c#4+g4:2 |
d4+f4:2 e4+g4:2 e4+a4:2 e4+a4:2 |
f4+a4:4 b4:2 d5:2 |
g4:2 g4:2 a4:2 c5:2 |
f4:2 f4:2 g4:2 b4:2 |
e4:2 e4:2 f#4:2 a4:2 |
d4:2 c4:4 c4:2 |
d4:2 d4:2 e4:2 e4:2 |
a3:2 r:2 r:2 r:2 |
c#4:2 b4+e5:2 b4+e5:2 b4+e5:2 |
a4+d5:2 r:2 r:2 r:2 |
c#4:2 bb4+e5:2 bb4+e5:2 bb4+e5:2 |
a4+d5:2 r:6 |
r:2 f4+g4:2 f4+g4:2 f4+g4:2 |
eb4+g4:2 eb4+g4:2 r:4 |
r:2 eb4+f4:2 eb4+f4:2 eb4+f4:2 |
d4+f4:2 d4+f4:2 r:4 |
r:2 d4+eb4:2 d4+eb4:2 d4+eb4:2 |
c4+eb4:2 c4+eb4:2 r:4 |
r:2 c4+d4:2 c4+d4:2 c4+d4:2 |
bb3+d4:2 r:2 b3+f4:4 |
b3+f4:2 c#4+e4:2 c#4+e4:2 c#4+e4:2 |
d4:2 f#4:2 a4:2 g4:2 |
f#4:2 f#4:2 a4:2 g4:2 |
f#4:4 d4:4 |
d4:2 f#4:2 d4+g4:2 f4+g4:2 |
e4+g4:2 e4:2 d4:2 d4:2 |
d4:2 d4:2 e4:2 e4:2 |
d4:2 c#4:2 d4:2 d4:2 |
d4:2 bb3+d4:2 a3+d4:2 a3+d4:2 |
bb3+d4:2 r:2 bb3:2 c4:2 |
d4:2 bb3+eb4:2 c4:2 a3+d4:2 |
bb3+d4:2 r:2 bb3+g4:2 c4+g4:2 |
d4+g4:2 bb3+eb4:2 c4+eb4:2 c4+d4:2 |
bb3+d4:8 |
r:8 |
r:2 bb3+d4:2 bb3+f4:2 bb3+g4:2 |
f4+bb4:4 eb4+f4+a4:4 |
d4+f4:4 r:4 |
r:8 |
r:2 r:2 d4:2 eb4:2 |
d4+g4:4 c4+d4+f#4:4 |
bb3+d4:4 r:4 |
bb4:6 a4+e5:2 |
a4+d5:2 g4:2 f4:2 r:2 |
ab4:6 g4+d5:2 |
g4+c5:2 f4:2 e4:2 r:2 |
f4:6 f4+c5:2 |
f4+bb4:2 eb4:2 d4:2 c4:2 |
d4:2 eb4:2 f4:2 c4:2 |
c4:2 bb3:2 c4:2 d4:2 |
eb4:2 f4:2 g4:2 d4:2 |
d4:2 f4:2 f4:2 a4:2 |
f4+d5:2 g4+d5:2 a4+d5:2 bb4+d5:2 |
c#4+a4:2 d4+a4:2 e4+a4:2 f4+bb4:2 |
g4+e5:6 e5+g5:2 |
d5+f5:6 f5+a5:2 |
c#5:6 e5+a5:2 |
d5+a5:2 r:2 f4:2 a4:2 |
bb4:2 bb4:2 a4:2 a4:2 |
g4:2 g4:2 f4:2 a4+d5:2 |
a4+c#5:2 a4+e5:2 a4+d5:2 f4+b4:2 |
e4+a4:2 a4+e5:2 a4+d5:2 f4+b4:2 |
e4+a4:2 eb4+a4:2 d4+a4:4 |
d4+g4:4 d4:2 c#4:2 |
d4:2 f4:2 c4:4 |
c4_:4 c4:2 b3:2 |
c4:2 e4:2 bb3:4 |
bb3_:4 bb3:2 a3:2 |
bb3:2 d4:2 a3:4 |
a3_:4 a3:2 g#3:2 |
a3:2 c#4:2 c#4:2 e4:2 |
d4:4 f4:2 d4:2 |
c#4:4 c#4:2 e4:2 |
d4:4 f4:2 d4:2 |
c#4:4 c#4+e4:2 c#4+e4:2 |
d4+a4:4 f4:2 f4:2 |
e4+a4:4 c#4+g4:2 c#4+g4:2 |
d4+f4:2 e4+g4:2 e4+a4:2 e4+a4:2 |
f4+a4:4 b4:2 d5:2 |
g4:2 g4:2 a4:2 c5:2 |
f4:2 f4:2 g4:2 b4:2 |
e4:2 e4:2 f#4:2 a4:2 |
d4:2 c4:4 c4:2 |
d4:2 d4:2 e4:2 e4:2 |
a3:2 r:2 r:2 r:2 |
c#4:2 b4+e5:2 b4+e5:2 b4+e5:2 |
a4+d5:2 r:2 r:2 r:2 |
c#4:2 bb4+e5:2 bb4+e5:2 bb4+e5:2 |
a4+d5:2 r:6 |
r:2 f4+g4:2 f4+g4:2 f4+g4:2 |
eb4+g4:2 eb4+g4:2 r:4 |
r:2 eb4+f4:2 eb4+f4:2 eb4+f4:2 |
d4+f4:2 d4+f4:2 r:4 |
r:2 d4+eb4:2 d4+eb4:2 d4+eb4:2 |
c4+eb4:2 c4+eb4:2 r:4 |
r:2 c4+d4:2 c4+d4:2 c4+d4:2 |
bb3+d4:2 r:2 b3+f4:4 |
b3+f4:2 c#4+e4:2 c#4+e4:2 c#4+e4:2 |
d4:2 f#4:2 a4:2 g4:2 |
f#4:2 f#4:2 a4:2 g4:2 |
f#4:4 d4:4 |
d4:2 f#4:2 d4+g4:2 f4+g4:2 |
e4+g4:2 e4:2 d4:2 d4:2 |
d4:2 d4:2 e4:2 e4:2 |
d4:2 c#4:2 d4:2 d4:2 |
d4:2 bb3+d4:2 a3+d4:2 a3+d4:2 |
bb3+d4:2 r:2 bb3:2 c4:2 |
d4:2 bb3+eb4:2 c4:2 a3+d4:2 |
bb3+d4:2 r:2 bb3+g4:2 c4+g4:2 |
d4+g4:2 bb3+eb4:2 c4+eb4:2 c4+d4:2 |
bb3+d4:8
`;
const ACC_II_3: string = `
r:2 |
r:8 |
r:2 g2:2 bb2:2 c3:2 |
d3:4 d2:4 |
g2:4 r:4 |
r:8 |
r:2 g2:2 bb2:2 c3:2 |
d3:4 f2:4 |
bb2:4 r:4 |
d4:2 d4:2 d4:2 e4:2 |
f4:2 f3:2 f3:2 a3:2 |
bb3:2 bb3:2 bb3:2 c#4:2 |
d4:2 d3:2 d3:2 f3:2 |
g3:2 g3:2 g3:2 a3:2 |
bb3:2 bb2:2 bb2:2 bb3:2 |
bb3:2 bb3:2 bb3:2 e3:2 |
f3:2 c3:2 f2:2 c4:2 |
c4:2 c4:2 c4:2 f#3:2 |
g3:2 bb2:2 g2:2 eb4:2 |
eb4:2 eb4:2 eb4:2 a3:2 |
bb3:2 f3:2 bb2:2 f3:2 |
eb3:2 c3:2 c3:2 g3:2 |
f3:2 d3:2 d3:2 g3:2 |
c3:2 c3:2 c#3:2 c#3:2 |
d3:2 f#3:2 g3:2 c#3:2 |
d3:2 f#3:2 g3:2 c#3:2 |
d3:2 d2:2 g3:2 b3:2 |
c4:2 c3:2 a3:2 c#4:2 |
d4:2 d3:2 bb3:2 bb3:2 |
f3:2 f3:2 g3:2 g3:2 |
a3:2 c#4:2 d4:2 g#3:2 |
a3:2 c#4:2 d4:2 g#3:2 |
a3:2 a2:2 a3:2 a3:2 |
d3:2 a3:2 g3:2 f#3:2 |
g3:2 g2:2 g3:2 g3:2 |
c3:2 g3:2 f3:2 e3:2 |
f3:2 f2:2 d3:2 d3:2 |
f3:2 f3:2 f3:2 f3:2 |
e3:2 e2:2 e3:2 e3:2 |
eb3:2 eb3:2 eb3:2 eb3:2 |
d3:2 d2:2 d3:2 d3:2 |
d3:2 d3:2 d3:2 d3:2 |
c3:2 c2:2 c3:2 c3:2 |
d3:2 d3:2 e3:2 e3:2 |
f3:2 f2:2 f3:2 f3:2 |
g3:2 g3:2 a3:2 a3:2 |
bb3:2 bb2:2 bb3:2 bb3:2 |
a3:2 a3:2 a3:2 a3:2 |
g3:2 g3:2 g3:2 g3:2 |
f3:2 f3:2 e3:2 e3:2 |
f3:2 f3:2 e3:2 e3:2 |
f3:2 f3:2 f3:2 f3:2 |
c3:2 c3:2 c4:2 c4:2 |
g3:2 g3:2 g3:2 g3:2 |
a3:2 bb3:2 f3:2 f2:2 |
bb2:4 bb2:2 c3:2 |
d3:2 g3:2 eb3:2 f3:2 |
bb2:4 bb2:2 c3:2 |
d3:2 g3:2 c3:2 f3:2 |
bb2:6 r:2 |
r:8 |
r:2 g2:2 bb2:2 c3:2 |
d3:4 d2:4 |
g2:4 r:4 |
r:8 |
r:2 g2:2 bb2:2 c3:2 |
d3:4 f2:4 |
bb2:4 r:4 |
d4:2 d4:2 d4:2 e4:2 |
f4:2 f3:2 f3:2 a3:2 |
bb3:2 bb3:2 bb3:2 c#4:2 |
d4:2 d3:2 d3:2 f3:2 |
g3:2 g3:2 g3:2 a3:2 |
bb3:2 bb2:2 bb2:2 bb3:2 |
bb3:2 bb3:2 bb3:2 e3:2 |
f3:2 c3:2 f2:2 c4:2 |
c4:2 c4:2 c4:2 f#3:2 |
g3:2 bb2:2 g2:2 eb4:2 |
eb4:2 eb4:2 eb4:2 a3:2 |
bb3:2 f3:2 bb2:2 f3:2 |
eb3:2 c3:2 c3:2 g3:2 |
f3:2 d3:2 d3:2 g3:2 |
c3:2 c3:2 c#3:2 c#3:2 |
d3:2 f#3:2 g3:2 c#3:2 |
d3:2 f#3:2 g3:2 c#3:2 |
d3:2 d2:2 g3:2 b3:2 |
c4:2 c3:2 a3:2 c#4:2 |
d4:2 d3:2 bb3:2 bb3:2 |
f3:2 f3:2 g3:2 g3:2 |
a3:2 c#4:2 d4:2 g#3:2 |
a3:2 c#4:2 d4:2 g#3:2 |
a3:2 a2:2 a3:2 a3:2 |
d3:2 a3:2 g3:2 f#3:2 |
g3:2 g2:2 g3:2 g3:2 |
c3:2 g3:2 f3:2 e3:2 |
f3:2 f2:2 d3:2 d3:2 |
f3:2 f3:2 f3:2 f3:2 |
e3:2 e2:2 e3:2 e3:2 |
eb3:2 eb3:2 eb3:2 eb3:2 |
d3:2 d2:2 d3:2 d3:2 |
d3:2 d3:2 d3:2 d3:2 |
c3:2 c2:2 c3:2 c3:2 |
d3:2 d3:2 e3:2 e3:2 |
f3:2 f2:2 f3:2 f3:2 |
g3:2 g3:2 a3:2 a3:2 |
bb3:2 bb2:2 bb3:2 bb3:2 |
a3:2 a3:2 a3:2 a3:2 |
g3:2 g3:2 g3:2 g3:2 |
f3:2 f3:2 e3:2 e3:2 |
f3:2 f3:2 e3:2 e3:2 |
f3:2 f3:2 f3:2 f3:2 |
c3:2 c3:2 c4:2 c4:2 |
g3:2 g3:2 g3:2 g3:2 |
a3:2 bb3:2 f3:2 f2:2 |
bb2:4 bb2:2 c3:2 |
d3:2 g3:2 eb3:2 f3:2 |
bb2:4 bb2:2 c3:2 |
d3:2 g3:2 c3:2 f3:2 |
bb2:6 r:2 |
r:8 |
r:2 bb2:2 d3:2 eb3:2 |
d3:4 f2:4 |
bb2:4 r:4 |
r:8 |
r:2 g2:2 bb2:2 c3:2 |
d3:4 d2:4 |
g2:4 r:4 |
c#4:2 c#4:2 c#4:2 c#4:2 |
d4:2 a3:2 d3:2 d4:2 |
b3:2 b3:2 b3:2 b3:2 |
c4:2 g3:2 c3:2 c4:2 |
a3:2 a3:2 a3:2 a3:2 |
bb3:2 f3:2 bb2:2 a2:2 |
bb2:2 c3:2 d3:2 e3:2 |
f3:2 g3:2 a3:2 b2:2 |
c3:2 d3:2 e3:2 f#3:2 |
g3:2 a3:2 bb3:2 c#3:2 |
d3:2 e3:2 f3:2 g3:2 |
a3:2 b3:2 c#4:2 d4:2 |
a2:2 a3:2 a3:2 a3:2 |
a2:2 a3:2 a3:2 a3:2 |
a2:2 a3:2 a3:2 a3:2 |
f3:2 f3:2 d3:2 d3:2 |
g2:2 g3:2 f2:2 f3:2 |
e2:2 e3:2 d2:2 d3:2 |
a2:2 c#4:2 d4:2 g#3:2 |
a3:2 c#4:2 d4:2 g#3:2 |
a3:2 a2:2 f#3:2 f#3:2 |
g3:2 g2:2 g3:2 g3:2 |
f3:2 d3:2 f3:2 f3:2 |
f3:2 f2:2 f3:2 f3:2 |
eb3:2 c3:2 eb3:2 eb3:2 |
eb3:2 eb2:2 eb3:2 eb3:2 |
d3:2 bb2:2 d3:2 d3:2 |
d3:2 d2:2 d3:2 d3:2 |
c#3:2 a2:2 a2:2 a2:2 |
a2:2 a2:2 a2:2 a2:2 |
a2:2 a2:2 a2:2 a2:2 |
a2:2 a2:2 a2:2 a2:2 |
a2:2 a2:2 a3:2 a3:2 |
f3:2 f3:2 d3:2 d3:2 |
c#3:2 c#3:2 a2:2 a2:2 |
d3:2 bb3:2 a3:2 a2:2 |
d3:2 d4:2 g3:2 b3:2 |
c4:2 a2:2 f3:2 a3:2 |
bb3:2 g2:2 e3:2 g3:2 |
a3:2 a2:2 d3:2 f#3:2 |
g3:2 g2:2 a2:2 a2:2 |
bb2:2 bb2:2 c#3:2 c#3:2 |
d3:2 d2:2 bb3:2 g3:2 |
e3:2 c#3:2 c#3:2 c#3:2 |
d3:2 d2:2 bb3:2 g3:2 |
e3:2 c#3:2 c#3:2 c#3:2 |
d3:2 d2:2 d3:2 d3:2 |
b2:2 b2:2 b2:2 b2:2 |
c3:2 c2:2 c3:2 c3:2 |
a2:2 a2:2 a2:2 a2:2 |
bb2:2 bb2:2 bb2:2 bb2:2 |
g2:2 g2:2 g2:2 g2:2 |
a2:2 a2:2 a2:2 a2:2 |
f#2:2 f#2:2 f#2:2 f#2:2 |
g2:2 g2:2 g3:2 g3:2 |
e2:2 g3:2 g3:2 g3:2 |
f#3:2 d3:2 d3:2 d3:2 |
d3:2 d2:2 d3:2 d3:2 |
d3:2 d2:2 g3:2 g3:2 |
f#3:2 d3:2 g3:2 g3:2 |
c4:2 c4:2 bb3:2 g3:2 |
f#3:2 d3:2 c4:2 c4:2 |
bb3:2 g3:2 f#3:2 e3:2 |
d3:2 g3:2 d3:2 d2:2 |
g2:2 r:2 g2:2 a2:2 |
bb2:2 eb3:2 a2:2 d3:2 |
g2:2 r:2 g2:2 a2:2 |
bb2:2 eb3:2 a2:2 d3:2 |
g2:8 |
r:8 |
r:2 bb2:2 d3:2 eb3:2 |
d3:4 f2:4 |
bb2:4 r:4 |
r:8 |
r:2 g2:2 bb2:2 c3:2 |
d3:4 d2:4 |
g2:4 r:4 |
c#4:2 c#4:2 c#4:2 c#4:2 |
d4:2 a3:2 d3:2 d4:2 |
b3:2 b3:2 b3:2 b3:2 |
c4:2 g3:2 c3:2 c4:2 |
a3:2 a3:2 a3:2 a3:2 |
bb3:2 f3:2 bb2:2 a2:2 |
bb2:2 c3:2 d3:2 e3:2 |
f3:2 g3:2 a3:2 b2:2 |
c3:2 d3:2 e3:2 f#3:2 |
g3:2 a3:2 bb3:2 c#3:2 |
d3:2 e3:2 f3:2 g3:2 |
a3:2 b3:2 c#4:2 d4:2 |
a2:2 a3:2 a3:2 a3:2 |
a2:2 a3:2 a3:2 a3:2 |
a2:2 a3:2 a3:2 a3:2 |
f3:2 f3:2 d3:2 d3:2 |
g2:2 g3:2 f2:2 f3:2 |
e2:2 e3:2 d2:2 d3:2 |
a2:2 c#4:2 d4:2 g#3:2 |
a3:2 c#4:2 d4:2 g#3:2 |
a3:2 a2:2 f#3:2 f#3:2 |
g3:2 g2:2 g3:2 g3:2 |
f3:2 d3:2 f3:2 f3:2 |
f3:2 f2:2 f3:2 f3:2 |
eb3:2 c3:2 eb3:2 eb3:2 |
eb3:2 eb2:2 eb3:2 eb3:2 |
d3:2 bb2:2 d3:2 d3:2 |
d3:2 d2:2 d3:2 d3:2 |
c#3:2 a2:2 a2:2 a2:2 |
a2:2 a2:2 a2:2 a2:2 |
a2:2 a2:2 a2:2 a2:2 |
a2:2 a2:2 a2:2 a2:2 |
a2:2 a2:2 a3:2 a3:2 |
f3:2 f3:2 d3:2 d3:2 |
c#3:2 c#3:2 a2:2 a2:2 |
d3:2 bb3:2 a3:2 a2:2 |
d3:2 d4:2 g3:2 b3:2 |
c4:2 a2:2 f3:2 a3:2 |
bb3:2 g2:2 e3:2 g3:2 |
a3:2 a2:2 d3:2 f#3:2 |
g3:2 g2:2 a2:2 a2:2 |
bb2:2 bb2:2 c#3:2 c#3:2 |
d3:2 d2:2 bb3:2 g3:2 |
e3:2 c#3:2 c#3:2 c#3:2 |
d3:2 d2:2 bb3:2 g3:2 |
e3:2 c#3:2 c#3:2 c#3:2 |
d3:2 d2:2 d3:2 d3:2 |
b2:2 b2:2 b2:2 b2:2 |
c3:2 c2:2 c3:2 c3:2 |
a2:2 a2:2 a2:2 a2:2 |
bb2:2 bb2:2 bb2:2 bb2:2 |
g2:2 g2:2 g2:2 g2:2 |
a2:2 a2:2 a2:2 a2:2 |
f#2:2 f#2:2 f#2:2 f#2:2 |
g2:2 g2:2 g3:2 g3:2 |
e2:2 g3:2 g3:2 g3:2 |
f#3:2 d3:2 d3:2 d3:2 |
d3:2 d2:2 d3:2 d3:2 |
d3:2 d2:2 g3:2 g3:2 |
f#3:2 d3:2 g3:2 g3:2 |
c4:2 c4:2 bb3:2 g3:2 |
f#3:2 d3:2 c4:2 c4:2 |
bb3:2 g3:2 f#3:2 e3:2 |
d3:2 g3:2 d3:2 d2:2 |
g2:2 r:2 g2:2 a2:2 |
bb2:2 eb3:2 a2:2 d3:2 |
g2:2 r:2 g2:2 a2:2 |
bb2:2 eb3:2 a2:2 d3:2 |
g2:8
`;
const ACC_III_1: string = `
g4:4 g4:4 r:2 f#4:2 bb4:2 d5:2 |
r:2 a4:2 r:2 c5:2 r:2 g4:2 bb4:2 d5:2 |
g5:4 a5:4 r:2 bb4:2 d5:2 f5:2 |
r:2 g5:2 r:2 g5:2 r:2 g5:2 r:2 f5:2 |
r:2 eb5:2 r:2 eb5:2 r:2 eb5:2 r:2 d5:2 |
r:2 bb4:2 r:2 bb4:2 r:2 f4:2 r:2 c5:2 |
bb4:2 bb4:2 bb4:2 a4:2 bb4:6 r:2 |
g5:2 r:2 d5:2 r:2 |
bb4:2 r:2 g4:2 r:2 |
bb4:2 r:2 g4:2 r:2 |
d4:2 r:2 d4:2 r:2 |
r:4 g4:4 |
g4:4 f#4:2 r:2 |
r:4 bb4:4 |
bb4:4 a4:2 r:2 |
r:4 c5:4 |
c5:4 b4:2 r:2 |
r:8 |
d5:4 d6:2 r:2 |
r:8 |
d5:4 d6:2 r:2 |
g4:8 |
a4:8 |
a4:8 |
g4:8 |
g4:8 |
f#4:2 g4:2 a4:2 g4:2 |
f#4:2 g4:2 a4:2 g4:2 |
f#4:2 r:6 |
r:2 d4:2 eb4:2 f4:2 |
eb4:2 r:6 |
r:2 e4:2 f4:2 g4:2 |
f4:2 r:6 |
a4:8 |
bb4:8 |
e4:8 |
e4:2 r:6 |
r:4 a3:2 c#4:2 |
e4:4 r:4 |
r:4 a3:2 d4:2 |
f4:4 r:4 |
r:4 d4:2 f#4:2 |
a4:4 r:4 |
r:4 d4:2 g4:2 |
bb4:4 r:4 |
r:4 e4:2 g#4:2 |
b4:4 r:4 |
r:4 e4:2 a4:2 |
c5:4 r:4 |
r:4 a4:2 c#5:2 |
e5:4 r:4 |
r:4 a4:2 d5:2 |
f5:4 r:4 |
r:4 a4:2 e5:2 |
g5:4 r:4 |
a5:4 g5:4 r:2 c#5:2 r:2 d5:2 |
a4:4 g4:4 r:2 g4:2 r:2 f4:2 |
d5:4 d5:4 r:2 e4:2 r:2 g4:2 |
f4:2 d5:2 d5:2 c#5:2 d5:8 |
r:2 c5:2 r:2 c5:2 r:2 bb4:2 r:2 a4:2 |
bb4:2 d5:2 d5:2 c#5:2 d5:6 r:2 |
d6:2 r:2 a5:2 r:2 |
f5:2 r:2 d5:2 r:2 |
f5:2 r:2 d5:2 r:2 |
a4:2 r:2 f4:2 r:2 |
r:4 d5:4 |
d5:4 c#5:2 r:2 |
r:4 f5:4 |
f5:4 e5:2 r:2 |
r:4 g5:4 |
g5:4 f5:2 r:2 |
d5:4 c5:4 |
c5:4 bb4:4 |
bb4:4 a4:4 |
a4:4 g4:2 bb4:2 |
a4:2 bb4:2 c5:2 bb4:2 |
a4:4 r:2 bb4:2 |
a4:2 bb4:2 c5:2 bb4:2 |
a4:6 r:2 |
r:2 b4:2 d5:2 f5:2 |
eb5:2 eb5_:2 eb5_:2 eb5_:2 |
eb5:2 c5:2 f5:2 eb5:2 |
d5:2 d5_:2 d5_:2 d5_:2 |
d5:2 bb4:2 eb5:2 d5:2 |
c5:2 c5_:2 c5_:2 c5_:2 |
c5:2 a4:2 d5:2 c5:2 |
bb4:4 r:4 |
r:4 g3:2 bb3:2 |
d4:4 r:4 |
r:4 g3:2 c4:2 |
eb4:4 r:4 |
r:4 a3:2 c#4:2 |
e4:4 r:4 |
r:4 a3:2 d4:2 |
f4:4 r:4 |
r:4 d4:2 f#4:2 |
a4:4 r:4 |
r:4 d4:2 g4:2 |
bb4:4 r:4 |
r:4 d4:2 a4:2 |
c5:4 r:4 |
d5:4 d5:4 r:2 f#4:2 r:2 g4:2 |
g4:4 a4:4 r:2 f#4:2 r:2 g4:2 |
g5:4 g5:4 r:2 a4:2 r:2 c5:2 |
bb4:2 c5:2 bb4:2 bb4_:2 g4:8 |
r:2 f4:2 r:2 f4:2 r:2 eb4:2 r:2 d4:2 |
eb4:2 c4:2 d4:2 d4:2 d4:6 r:2 |
r:4 d5:2 r:2 |
bb4:2 r:2 g4:2 r:2 |
r:4 eb5:2 r:2 |
c5:2 r:2 g4:2 r:2 |
r:4 d5:2 r:2 |
bb4:2 r:2 g4:2 r:2 |
r:4 g4:4 |
f#4:2 r:6 |
r:4 a4:2 r:2 |
f#4:4 d4_:2 r:2 |
r:4 bb4:2 r:2 |
g4:4 d4:2 r:2 |
r:4 a4:2 r:2 |
f#4:4 d4_:2 r:2 |
r:4 bb4:2 r:2 |
g4:4 d5:4 |
eb5:4 c6:2 r:2 |
a4:4 eb5:4 |
d5:4 bb5:2 r:2 |
g4:4 d5:4 |
c5:4 a5:2 r:2 |
f#4:4 c5:4 |
bb4:4 g5:4 |
d5:4 d5_:4 |
d5:2 r:2 eb4:4 |
d4:4 d4_:2 r:2 |
r:8 |
d4:4 d5:2 r:2 |
r:8 |
d4:4 d5:2 r:2 |
eb5:4 g5:4 f#5:4 f5:4 |
e5:4 eb5:4 d5:8 |
d5:4 c5:2 bb4:2 a4:4 g4:4 |
g4:4 f#4:4 g4:14
`;
const ACC_III_2: string = `
bb3+d4:4 g3+c4:4 r:2 d4:2 d4+f#4:2 d4+g4:2 |
r:2 eb4+g4:2 r:2 d4+f#4:2 r:2 r:2 g4:2 g4+bb4:2 |
bb4+d5:4 f4+c5+eb5:4 r:2 f4:2 f4+bb4:2 bb4+d5:2 |
r:2 g4+bb4+eb5:2 r:2 g4+bb4+eb5:2 r:2 g4+bb4+eb5:2 r:2 f4+bb4+d5:2 |
r:2 g4+bb4:2 r:2 g4+bb4:2 r:2 g4+bb4:2 r:2 f4+bb4:2 |
r:2 f4:2 r:2 g4:2 r:2 c4:2 r:2 eb4+f4:2 |
d4+f4:2 c4+g4:2 c4+f4:2 c4+f4:2 d4+f4:6 r:2 |
bb4+d5:2 r:2 g4+bb4:2 r:2 |
d4+g4:2 r:2 bb3+d4:2 r:2 |
g4:2 r:2 d4:2 r:2 |
bb3:2 r:2 g3+bb3:2 r:2 |
r:4 bb3+d4:4 |
a3+d4:4 a3_+d4_:2 r:2 |
r:4 d4+f4:4 |
c4+f4:4 c4_+f4_:2 r:2 |
r:4 eb4+g4:4 |
d4+g4:4 d4_+g4_:2 r:2 |
r:8 |
r:4 f5+a5:2 r:2 |
r:8 |
r:4 f5+a5:2 r:2 |
eb4:8 |
eb4:8 |
d4:8 |
d4:8 |
c4:8 |
a3:2 bb3:2 c4:2 bb3:2 |
a3:2 bb3:2 c4:2 bb3:2 |
a3:2 r:6 |
r:2 b3:2 c4:2 d4:2 |
c4:2 r:6 |
r:2 c#4:2 d4:2 e4:2 |
d4:2 r:6 |
d4:8 |
d4:8 |
bb3+d4:8 |
a3+c#4:2 r:6 |
r:4 r:2 r:2 |
c#4:4 r:4 |
r:4 r:2 r:2 |
d4:4 r:4 |
r:4 r:2 r:2 |
d4+f#4:4 r:4 |
r:4 r:2 r:2 |
d4:4 r:4 |
r:4 r:2 r:2 |
e4+g#4:4 r:4 |
r:4 r:2 r:2 |
e4+a4:4 r:4 |
r:4 r:2 r:2 |
a4+c#5:4 r:4 |
r:4 r:2 r:2 |
a4+d5:4 r:4 |
r:4 r:2 r:2 |
a4+e5:4 r:4 |
a4+d5:4 b4+e5:4 r:2 g4:2 r:2 f4:2 |
d4:4 e4:4 r:2 c#4:2 r:2 d4:2 |
d4+a4:4 d4+bb4:4 r:2 c#4:2 r:2 a3+e4:2 |
a3+d4:2 d4+g4:2 e4+a4:2 e4+a4:2 f4+a4:8 |
r:2 a4:2 r:2 f#4:2 r:2 d4:2 r:2 f#4:2 |
d4+g4:2 d4+g4:2 e4+a4:2 e4+a4:2 f4+a4:6 r:2 |
f5+a5:2 r:2 d5+f5:2 r:2 |
a4+d5:2 r:2 f4+a4:2 r:2 |
a4+d5:2 r:2 f4+a4:2 r:2 |
d4+f4:2 r:2 a3+d4:2 r:2 |
r:4 f4+a4:4 |
e4+a4:4 e4_+a4_:2 r:2 |
r:4 a4+c5:4 |
g4+c5:4 g4_+c5_:2 r:2 |
r:4 bb4+d5:4 |
a4+d5:4 a4_+d5_:2 r:2 |
eb4:4 eb4_:4 |
d4:4 d4_:4 |
c4:4 c4_:4 |
bb3:4 bb3_:2 g4:2 |
f#4:2 g4:2 a4:2 g4:2 |
f#4:4 r:2 g4:2 |
f#4:2 g4:2 a4:2 g4:2 |
f#4:6 r:2 |
r:2 g4:2 g4_:2 g4_:2 |
g4:2 g4:2 c5:2 bb4:2 |
a4:2 a4_:2 a4_:2 a4_:2 |
a4:2 f4:2 bb4:2 a4:2 |
g4:2 g4_:2 g4_:2 g4_:2 |
g4:2 eb4:2 a4:2 g4:2 |
f#4:2 f#4_:2 f#4_:2 f#4_:2 |
d4+g4:4 r:4 |
r:4 r:2 r:2 |
bb3:4 r:4 |
r:4 r:2 r:2 |
g3:4 r:4 |
r:4 r:2 r:2 |
c#4:4 r:4 |
r:4 r:2 r:2 |
a3+d4:4 r:4 |
r:4 r:2 r:2 |
d4+f#4:4 r:4 |
r:4 r:2 r:2 |
d4+g4:4 r:4 |
r:4 r:2 r:2 |
d4+a4:4 r:4 |
d4+g4:4 eb4+a4:4 r:2 c4:2 r:2 bb3:2 |
d4:4 eb4:4 r:2 c4:2 r:2 bb3:2 |
g4+d5:4 g4+e5:4 r:2 f#4:2 r:2 d4+a4:2 |
d4+g4:2 c4+g4:2 d4+g4:2 d4+f#4:2 bb3+d4:8 |
r:2 d4:2 r:2 b3:2 r:2 g3:2 r:2 b3:2 |
g3:2 g3:2 g3:2 a3:2 bb3:6 r:2 |
r:4 bb4:2 r:2 |
g4:2 r:2 bb3:2 r:2 |
r:4 c5:2 r:2 |
g4:2 r:2 eb4:2 r:2 |
r:4 bb4:2 r:2 |
g4:2 r:2 bb3:2 r:2 |
r:4 bb3+d4:4 |
a3+d4:2 r:6 |
r:4 f#4:2 r:2 |
d4:4 r:2 r:2 |
r:4 g4:2 r:2 |
d4:4 bb3:2 r:2 |
r:4 f#4:2 r:2 |
d4:4 r:2 r:2 |
r:4 g4:2 r:2 |
d4:4 bb4:4 |
bb4:4 bb4_:2 r:2 |
r:4 a4_:4 |
a4:4 a4_:2 r:2 |
r:4 g4_:4 |
g4:4 g4_:2 r:2 |
r:4 f#4_:4 |
d4+g4:4 bb4+d5:4 |
a4:4 f#4:4 |
g4:2 r:2 bb3:4 |
a3:4 a3:2 r:2 |
r:8 |
r:4 f#4+a4:2 r:2 |
r:8 |
r:4 f#4+a4:2 r:2 |
g4+c5:4 g4_+eb5:4 g4_+d5:4 g4+d5:4 |
g4+c5:4 g4+c5:4 a4+c5:8 |
bb4:4 a4:2 g4:2 f#4:4 bb3+d4:4 |
bb3+eb4:4 a3+d4:4 bb3+d4:14
`;
const ACC_III_3: string = `
g2:4 eb3:4 d3:6 bb2:2 |
c3:4 d3:4 g2:8 |
g3:4 a3:4 bb3:4 bb2:4 |
eb3:4 eb2:4 bb2:4 bb2:4 |
eb4:4 eb3:4 bb3:4 bb2:4 |
d3:4 e3:4 f3:4 a3:4 |
bb3:2 eb3:2 f3:2 f2:2 bb2:6 r:2 |
g3:4 g3:4 |
g3:4 g3:4 |
g2:4 g2:4 |
g2:4 g2:4 |
r:4 g3:4 |
d3:4 d2:2 r:2 |
r:4 bb3:4 |
f3:4 f2:2 r:2 |
r:4 c4:4 |
g3:4 g2:2 r:2 |
r:8 |
d4:4 d3:2 r:2 |
r:8 |
d4:4 d3:2 r:2 |
c4:4 c4:4 |
f3:4 f3:4 |
bb3:4 bb3:4 |
eb3:4 eb3:4 |
a3:4 a3:4 |
d3:4 d3:4 |
d2:4 d3:4 |
d2:2 r:6 |
g3:4 g2:4 |
c3:2 r:6 |
a3:4 a2:4 |
d3:2 r:6 |
f3:4 f3:4 |
g3:4 g3:4 |
g2:4 g2:4 |
a2:2 r:6 |
r:4 a3:4 |
a3:4 a2:2 r:2 |
r:4 d3:4 |
d3:4 d2:2 r:2 |
r:4 d3:4 |
d3:4 d2:2 r:2 |
r:4 g3:4 |
g3:4 g2:2 r:2 |
r:4 e3:4 |
e3:4 e2:2 r:2 |
r:4 a3:4 |
a3:4 a2:2 r:2 |
r:4 a3:4 |
a3:4 a2:2 r:2 |
r:4 a3:4 |
a3:4 a2:2 r:2 |
r:4 a3:4 |
a3:4 a2:2 r:2 |
f2:4 g2:4 a2:4 d2:4 |
f3:4 g3:4 a3:4 d3:4 |
f2:4 g2:4 a2:4 c#3:4 |
d3:2 bb3:2 a3:2 a2:2 d3:2 a2:2 f2:2 d2:2 |
f#3:4 d3:4 g3:4 d3:4 |
g2:2 bb2:2 a2:2 a2:2 d2:6 r:2 |
d4:4 d4:4 |
d4:4 d4:4 |
d3:4 d3:4 |
d3:4 d3:4 |
r:4 d3:4 |
a3:4 a2:2 r:2 |
r:4 f3:4 |
c4:4 c3:2 r:2 |
r:4 g3:4 |
d4:4 d3:2 r:2 |
g3:4 a3:4 |
bb3:4 bb2:4 |
e3:4 f#3:4 |
g3:4 g2:4 |
d3:4 d3:4 |
d3:4 d2:2 r:2 |
d3:4 d3:4 |
d3:4 d2:2 r:2 |
g3:4 g3:4 |
c3:4 c3:4 |
f3:4 f3:4 |
bb2:4 bb2:4 |
eb3:4 eb3:4 |
a2:4 a2:4 |
d3:4 d3:4 |
g2:4 g2:4 |
r:4 g3:4 |
g3:4 g2:2 r:2 |
r:4 c3:4 |
c3:4 c2:2 r:2 |
r:4 a3:4 |
a3:4 a2:2 r:2 |
r:4 d3:4 |
d3:4 d2:2 r:2 |
r:4 d3:4 |
d3:4 d2:2 r:2 |
r:4 g3:4 |
g3:4 g2:2 r:2 |
r:4 d3:4 |
d3:4 d2:2 r:2 |
bb2:4 c3:4 d3:4 g2:4 |
bb2:4 c3:4 d3:4 g2:4 |
g2:4 a2:4 bb2:4 f#2:4 |
g2:2 c3:2 bb2:2 bb2:2 g3:2 d3:2 bb2:2 g2:2 |
bb2:4 g2:4 c3:4 g2:4 |
c3:2 eb3:2 d3:2 d2:2 g2:6 r:2 |
g2:8 |
g2_:8 |
g2:8 |
g2_:8 |
g2:8 |
g2_:8 |
g2:4 g3:4 |
d3:4 d2:2 r:2 |
r:4 d3:2 r:2 |
d3:4 d2:2 r:2 |
r:4 g3:2 r:2 |
g3:4 g2:2 r:2 |
r:4 d3:2 r:2 |
d3:4 d2:2 r:2 |
r:4 g3:2 r:2 |
g3:4 g2:2 r:2 |
c3:4 c3:4 |
f3:4 f3:4 |
bb2:4 bb2:4 |
eb3:4 eb3:4 |
a2:4 a2:4 |
d3:4 d3:4 |
bb3:4 g3:4 |
f#3:4 d3:4 |
bb2:4 g2:4 |
f#2:4 d2:2 r:2 |
r:8 |
d3:4 d2:2 r:2 |
r:8 |
d3:4 d2:2 r:2 |
c3:4 c3:4 d3:4 b2:4 |
c3:4 c3:4 f#3:8 |
g3:4 c3:4 d3:4 d2:4 |
c3:4 d3:4 g2:14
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
const DEFAULTS: StaticArray<f32> = [50, 55, 11, 5.6, 20, 85, 25, 30, 0, 75, 100, 0, 0, 8, 0];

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
  const vel = 0.35 + <f64>velocity * 1.1;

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
    v.dynamic(vel, 0.02);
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
  v.dynamic(vel, 0.02);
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
  else if (num == 2 || num == 11) {                                        // breath, expression
    for (let i = 0; i < voices.length; i++) if (voices[i].awake) voices[i].dynamic(0.1 + <f64>value * 1.4, 0.03);
  } else if (num == 123 || num == 120) releaseAll(0.05);                    // all notes off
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
