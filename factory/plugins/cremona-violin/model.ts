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
