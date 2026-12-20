const MAX_FRAMES: i32 = 8192;
const MAX_CHANNELS: i32 = 2;
const MAX_PARAMS: i32 = 64;
const NIN: i32 = 4;
// The 16 band-pass filters (Q 6, 15% apart) overlap, so a steady tone passes through ~1.75 of them at once
// (their sum is 1.65-1.87 across 30-150 Hz). Every band-signal that is SUBTRACTED from the master is scaled
// by this so that "duck by 6 dB" really means about -6 dB (and not -10) when neighbouring bands duck together.
// Detection is not scaled: sensitivity thresholds stay where they were.
const BAND_NORM: f32 = 0.57;
const NB: i32 = 16;

// Parameter map (indices are frozen for later steps):
//   0        Morph (-1..+1)
//   1..24    per input i: base = 1 + i*6 -> group(0=A,1=B), depth dB, attack ms, release ms, sensitivity, match dB
//   25       Anchor on (0/1)
//   26       Anchor target dB (-60..0, RMS of the anchored low band)   [Learn writes it]
//   27       Anchor range +-dB (0..3)
//   28       Anchor time ms (100..2000)
//   29       Anchor learn trigger (1 = learning ~1.5 s, the DSP clears it when done)
//   30       Anchor silence freeze dB (-90..-30)
//   31       Anchor bands (1..16: the bottom N bands are anchored)
//   32..47   routing matrix, input i quad q at 32 + i*4 + q; 4 cells x 6 bits packed in one f32 (24-bit integer)
//   48..51   Rest Yield per-band depth, 4 bands x 6 bits per float (0..63 -> 0..24 dB)
//   52       Rest Yield on (0/1)
//   53       Rest follows stems (0..1)
//   54       Rest follows anchor boost (0..1)
//   55       Rest release ms (20..2000)
//   56       Sidechain routing, bit mask: bits 0..3 = input i listens to the SIDECHAIN (else to the master),
//            bit 4 = "the sidechain is also part of the master": the inputs that listen to the master then
//            hear master MINUS sidechain, so the stem cannot trigger or duck itself. Default 17 (Kick on the
//            sidechain, the rest on master-minus-kick).
//   57       readout: anchored low-band level dB (written by the DSP)
//   58       readout: anchor gain dB (written by the DSP)
//   59..62   per-band gain-reduction readout (written by DSP, 4 bands x 6 bits each, 0..24 dB)
//   63       RESERVED

const inBuf = new StaticArray<f32>(MAX_FRAMES * MAX_CHANNELS);
const outBuf = new StaticArray<f32>(MAX_FRAMES * MAX_CHANNELS);
const scBuf = new StaticArray<f32>(MAX_FRAMES * MAX_CHANNELS);   // DAW sidechain input (silence when unrouted)
const display = new StaticArray<f32>(16);   // engine -> GUI: [0] sidechain peak dB, [1..4] input activity 0..1
const params = new StaticArray<f32>(MAX_PARAMS);

let sampleRate: f32 = 44100;
let channels: i32 = 2;

const wgt = new StaticArray<f32>(NIN * NB);
const bq = new StaticArray<f32>(NB * 3);
const z1 = new StaticArray<f32>(NIN * NB * 2);
const z2 = new StaticArray<f32>(NIN * NB * 2);
const env = new StaticArray<f32>(NIN * NB);
const bandL = new StaticArray<f32>(NIN * NB);
const bandR = new StaticArray<f32>(NIN * NB);
const grPk = new StaticArray<f32>(NB);
const grp = new StaticArray<i32>(NIN);
const depthDb = new StaticArray<f32>(NIN);
const atkC = new StaticArray<f32>(NIN);
const relC = new StaticArray<f32>(NIN);
const thr = new StaticArray<f32>(NIN);
const mtc = new StaticArray<f32>(NIN);
const srcSc = new StaticArray<i32>(NIN);      // 1 = this input listens to the sidechain
const rowAct = new StaticArray<f32>(NIN);     // strongest trigger of each input this block (0..1)

// ---- Anchor (slow gain rider on the bottom bands) ----
const alz = new StaticArray<f32>(4);   // low-pass state: z1L z2L z1R z2R
let alb0: f32 = 0; let alb1: f32 = 0; let ala1: f32 = 0; let ala2: f32 = 0;
let lastK: i32 = -1;
let pwA: f32 = 0;          // smoothed power of the anchored low band
let ancDb: f32 = 0;        // gain the rider is applying now (dB)
let ancDes: f32 = 0;       // gain it is heading for (dB)
let ancLvl: f32 = -120;    // last measured low-band level (dB)
let learning: bool = false;
let learnLeft: i32 = 0;
let learnTotal: i32 = 0;
let learnCnt: i32 = 0;
let learnSum: f64 = 0;

// ---- Rest Yield (other low content yields to stems and anchor) ----
const tBand = new StaticArray<f32>(NB);       // strongest stem trigger per band this sample (0..1)
const restDepth = new StaticArray<f32>(NB);   // dB
const rz1 = new StaticArray<f32>(NB * 2);
const rz2 = new StaticArray<f32>(NB * 2);
let restStem: f32 = 0;

function clampf(x: f32, lo: f32, hi: f32): f32 {
  return x < lo ? lo : (x > hi ? hi : x);
}

function defPack(i: i32, q: i32): f32 {
  let lo: i32 = 0;
  let hi: i32 = -1;
  if (i == 0) { lo = 3; hi = 13; }
  else if (i == 1) { lo = 5; hi = 15; }
  else if (i == 2) { lo = 0; hi = 10; }
  let v: i32 = 0;
  for (let k = 0; k < 4; k++) {
    const b: i32 = q * 4 + k;
    if (b >= lo && b <= hi) v |= (63 << (6 * k));
  }
  return f32(v);
}

function setAnchorLP(k: i32): void {
  // 2nd-order Butterworth low-pass at the top edge of the bottom k bands
  lastK = k;
  const fc: f32 = f32(20.0) * Mathf.pow(f32(9.0), f32(k) / f32(16.0));
  const w0: f32 = f32(2.0) * Mathf.PI * fc / sampleRate;
  const cs: f32 = Mathf.cos(w0);
  const alpha: f32 = Mathf.sin(w0) / (f32(2.0) * f32(0.70710678));
  const a0: f32 = f32(1.0) + alpha;
  alb0 = (f32(1.0) - cs) * f32(0.5) / a0;
  alb1 = (f32(1.0) - cs) / a0;
  ala1 = f32(-2.0) * cs / a0;
  ala2 = (f32(1.0) - alpha) / a0;
}

export function init(sr: f32, maxFrames: i32, ch: i32): void {
  sampleRate = sr;
  channels = ch < MAX_CHANNELS ? ch : MAX_CHANNELS;
  if (channels < 1) channels = 1;
  for (let k = 0; k < NIN * NB * 2; k++) { z1[k] = 0; z2[k] = 0; }
  for (let k = 0; k < NIN * NB; k++) { env[k] = 0; bandL[k] = 0; bandR[k] = 0; wgt[k] = 0; }
  for (let b = 0; b < NB; b++) grPk[b] = 0;
  for (let k = 0; k < MAX_PARAMS; k++) params[k] = 0;
  params[0] = 1.0;
  params[26] = -24; params[27] = 3; params[28] = 600; params[30] = -60; params[31] = 8;
  params[53] = 1; params[54] = 1; params[55] = 250; params[56] = 17;
  for (let k = 0; k < 16; k++) display[k] = 0;
  for (let k = 0; k < 4; k++) { alz[k] = 0; }
  for (let k = 0; k < NB * 2; k++) { rz1[k] = 0; rz2[k] = 0; }
  for (let b = 0; b < NB; b++) { tBand[b] = 0; restDepth[b] = 0; }
  pwA = 0; ancDb = 0; ancDes = 0; ancLvl = -120; learning = false; restStem = 0; lastK = -1;
  for (let i = 0; i < NIN; i++) {
    const base: i32 = 1 + i * 6;
    params[base] = i == 0 ? f32(0) : f32(1);
    params[base + 1] = 6;
    params[base + 2] = 5;
    params[base + 3] = 120;
    params[base + 4] = 0.5;
    params[base + 5] = 0;
    for (let q = 0; q < 4; q++) params[32 + i * 4 + q] = defPack(i, q);
  }
  const Q: f32 = 6.0;
  for (let b = 0; b < NB; b++) {
    const fc: f32 = f32(20.0) * Mathf.pow(f32(9.0), (f32(b) + f32(0.5)) / f32(16.0));
    const w0: f32 = f32(2.0) * Mathf.PI * fc / sr;
    const alpha: f32 = Mathf.sin(w0) / (f32(2.0) * Q);
    const a0: f32 = f32(1.0) + alpha;
    bq[b * 3] = alpha / a0;
    bq[b * 3 + 1] = f32(-2.0) * Mathf.cos(w0) / a0;
    bq[b * 3 + 2] = (f32(1.0) - alpha) / a0;
  }
}

export function getInputPtr(): usize { return changetype<usize>(inBuf); }
export function getOutputPtr(): usize { return changetype<usize>(outBuf); }
export function getParamsPtr(): usize { return changetype<usize>(params); }
export function getNumParams(): i32 { return 64; }
export function getSidechainPtr(): usize { return changetype<usize>(scBuf); }
export function getDisplayPtr(): usize { return changetype<usize>(display); }

export function process(n: i32): void {
  const morph: f32 = clampf(params[0], -1, 1);
  const sAB: f32 = clampf(f32(1.0) + morph, 0, 1); // A ducks B
  const sBA: f32 = clampf(f32(1.0) - morph, 0, 1); // B ducks A
  const ch: i32 = channels;
  const sr: f32 = sampleRate;

  // ---- Anchor + Rest Yield block-rate settings ----
  const ancOn: bool = params[25] >= 0.5;
  const ancTarget: f32 = clampf(params[26], -60, 0);
  const ancRange: f32 = clampf(params[27], 0, 3);
  const ancMs: f32 = clampf(params[28], 100, 2000);
  const freezeDb: f32 = clampf(params[30], -90, -30);
  let kBands: i32 = i32(params[31] + f32(0.5));
  if (kBands < 1) kBands = 1;
  if (kBands > NB) kBands = NB;
  if (kBands != lastK) setAnchorLP(kBands);
  // Slow while riding; a quick (50 ms) release back to unity once the Anchor is switched off,
  // so the plugin is transparent again within half a second whatever the Time setting is.
  const cG: f32 = f32(1.0) - Mathf.exp(f32(-1.0) / ((ancOn ? ancMs : f32(50.0)) * f32(0.001) * sr));
  const cPw: f32 = Mathf.exp(f32(-1.0) / (f32(0.08) * sr));
  if (!learning && params[29] >= 0.5) {
    learning = true;
    learnTotal = i32(f32(1.5) * sr);
    learnLeft = learnTotal;
    learnCnt = 0;
    learnSum = 0;
  }
  const routeMask: i32 = i32(params[56] + f32(0.5));
  const scInMaster: bool = ((routeMask >> 4) & 1) != 0;
  for (let i = 0; i < NIN; i++) { srcSc[i] = (routeMask >> i) & 1; rowAct[i] = 0; }
  let scPeak: f32 = 0;
  const restOn: bool = params[52] >= 0.5;
  const stemAmt: f32 = clampf(params[53], 0, 1);
  const ancAmt: f32 = clampf(params[54], 0, 1);
  const rRel: f32 = clampf(params[55], 20, 2000);
  const rc: f32 = Mathf.exp(f32(-1.0) / (rRel * f32(0.001) * sr));
  let anyRest: bool = false;
  for (let q = 0; q < 4; q++) {
    const v: i32 = i32(params[48 + q]);
    for (let k = 0; k < 4; k++) {
      const d: f32 = f32((v >> (6 * k)) & 63) * (f32(24.0) / f32(63.0));
      restDepth[q * 4 + k] = d;
      if (d > 0.05) anyRest = true;
    }
  }
  const restActive: bool = restOn && anyRest;

  for (let i = 0; i < NIN; i++) {
    const base: i32 = 1 + i * 6;
    grp[i] = params[base] >= 0.5 ? 1 : 0;
    depthDb[i] = clampf(params[base + 1], 0, 24);
    const a: f32 = clampf(params[base + 2], 0.1, 100);
    const r: f32 = clampf(params[base + 3], 5, 2000);
    atkC[i] = Mathf.exp(f32(-1.0) / (a * f32(0.001) * sampleRate));
    relC[i] = Mathf.exp(f32(-1.0) / (r * f32(0.001) * sampleRate));
    const s: f32 = clampf(params[base + 4], 0, 1);
    thr[i] = Mathf.pow(f32(10.0), (f32(-6.0) - f32(54.0) * s) / f32(20.0));
    const m: f32 = clampf(params[base + 5], -12, 12);
    mtc[i] = Mathf.pow(f32(10.0), m / f32(20.0));
    for (let q = 0; q < 4; q++) {
      const v: i32 = i32(params[32 + i * 4 + q]);
      for (let k = 0; k < 4; k++) {
        wgt[i * NB + q * 4 + k] = f32((v >> (6 * k)) & 63) / f32(63.0);
      }
    }
  }

  for (let f = 0; f < n; f++) {
    const xl: f32 = inBuf[f];
    const xr: f32 = ch > 1 ? inBuf[MAX_FRAMES + f] : xl;
    const sl: f32 = scBuf[f];
    const sr: f32 = ch > 1 ? scBuf[MAX_FRAMES + f] : sl;
    const spk: f32 = Mathf.abs(sl) > Mathf.abs(sr) ? Mathf.abs(sl) : Mathf.abs(sr);
    if (spk > scPeak) scPeak = spk;

    // band-filter every assigned stem and follow its level. An input hears either the sidechain
    // or the master; when the sidechain is part of the master, "the master" is master minus
    // sidechain (silence on the sidechain leaves the master untouched).
    for (let i = 0; i < NIN; i++) {
      let il: f32 = xl;
      let ir: f32 = xr;
      if (srcSc[i] != 0) { il = sl; ir = sr; }
      else if (scInMaster) { il = xl - sl; ir = xr - sr; }
      for (let b = 0; b < NB; b++) {
        const idx: i32 = i * NB + b;
        if (wgt[idx] <= 0.0005) {
          bandL[idx] = 0;
          bandR[idx] = 0;
          env[idx] = 0;
          z1[idx * 2] = 0; z2[idx * 2] = 0;
          z1[idx * 2 + 1] = 0; z2[idx * 2 + 1] = 0;
          continue;
        }
        const b0: f32 = bq[b * 3];
        const a1: f32 = bq[b * 3 + 1];
        const a2: f32 = bq[b * 3 + 2];
        const zi: i32 = idx * 2;
        const yl: f32 = b0 * il + z1[zi];
        z1[zi] = z2[zi] - a1 * yl;
        z2[zi] = -b0 * il - a2 * yl;
        const yr: f32 = b0 * ir + z1[zi + 1];
        z1[zi + 1] = z2[zi + 1] - a1 * yr;
        z2[zi + 1] = -b0 * ir - a2 * yr;
        bandL[idx] = yl;
        bandR[idx] = yr;
        let lvl: f32 = Mathf.abs(yl);
        const lr: f32 = Mathf.abs(yr);
        if (lr > lvl) lvl = lr;
        lvl = lvl * mtc[i];
        let e: f32 = env[idx];
        const c: f32 = lvl > e ? atkC[i] : relC[i];
        e = lvl + c * (e - lvl);
        env[idx] = e;
      }
    }

    // stem-difference ducking: out = master + sum (g - 1) * band stem
    let dl: f32 = 0;
    let dr: f32 = 0;
    for (let b = 0; b < NB; b++) {
      let rA: f32 = 0;
      let rB: f32 = 0;
      let tm: f32 = 0;
      for (let i = 0; i < NIN; i++) {
        const idx: i32 = i * NB + b;
        const w: f32 = wgt[idx];
        if (w <= 0.0005) continue;
        const t: f32 = clampf(env[idx] / thr[i] - f32(1.0), 0, 1);
        if (t * w > tm) tm = t * w;
        if (t * w > rowAct[i]) rowAct[i] = t * w;
        const red: f32 = t * w * depthDb[i];
        if (grp[i] == 0) { if (red > rA) rA = red; }
        else { if (red > rB) rB = red; }
      }
      tBand[b] = tm;
      const dB: f32 = rA * sAB;
      const dA: f32 = rB * sBA;
      if (dB <= 0 && dA <= 0) continue;
      const gB: f32 = dB > 0 ? Mathf.exp(-dB * f32(0.1151293)) : f32(1.0);
      const gA: f32 = dA > 0 ? Mathf.exp(-dA * f32(0.1151293)) : f32(1.0);
      const gm: f32 = dA > dB ? dA : dB;
      if (gm > grPk[b]) grPk[b] = gm;
      // Subtract the ducked part of each SIGNAL once. Inputs that share a source hear the very same
      // band signal, so their cuts must not stack: take the deepest cut per source.
      let kM: f32 = 0;   // inputs on the master (or master minus sidechain)
      let kS: f32 = 0;   // inputs on the sidechain
      let iM: i32 = -1;
      let iS: i32 = -1;
      for (let i = 0; i < NIN; i++) {
        const idx: i32 = i * NB + b;
        const w: f32 = wgt[idx];
        if (w <= 0.0005) continue;
        const g: f32 = grp[i] == 0 ? gA : gB;
        if (g < 1.0) {
          const k: f32 = (g - f32(1.0)) * w;
          if (srcSc[i] != 0) { if (k < kS) { kS = k; iS = idx; } }
          else { if (k < kM) { kM = k; iM = idx; } }
        }
      }
      if (iM >= 0) { dl += kM * BAND_NORM * bandL[iM]; dr += kM * BAND_NORM * bandR[iM]; }
      if (iS >= 0) { dl += kS * BAND_NORM * bandL[iS]; dr += kS * BAND_NORM * bandR[iS]; }
    }

    // ---- Anchor: slow rider on the bottom bands (out += (g - 1) * low band) ----
    if (ancOn || learning || ancDb != 0) {
      const yl: f32 = alb0 * xl + alz[0];
      alz[0] = alb1 * xl - ala1 * yl + alz[1];
      alz[1] = alb0 * xl - ala2 * yl;
      const yr: f32 = alb0 * xr + alz[2];
      alz[2] = alb1 * xr - ala1 * yr + alz[3];
      alz[3] = alb0 * xr - ala2 * yr;
      const pw: f32 = f32(0.5) * (yl * yl + yr * yr);
      pwA = pw + cPw * (pwA - pw);
      if ((f & 31) == 0) {
        if (pwA < f32(1.0e-14)) pwA = 0;
        ancLvl = f32(10.0) * Mathf.log10(pwA + f32(1.0e-12));
        const loud: bool = ancLvl >= freezeDb;   // below the freeze level the rider just holds
        if (!ancOn) ancDes = 0;
        else if (loud) ancDes = clampf(ancTarget - ancLvl, -ancRange, ancRange);
        else ancDes = ancDb;                      // silence freeze: stop where we are, do not keep gliding
        if (learning && loud) { learnSum += f64(pwA); learnCnt++; }
      }
      ancDb += (ancDes - ancDb) * cG;
      if (!ancOn && Mathf.abs(ancDb) < f32(1.0e-3)) { ancDb = 0; ancDes = 0; }
      if (ancDb != 0) {
        const k: f32 = Mathf.exp(ancDb * f32(0.1151293)) - f32(1.0);
        dl += k * yl;
        dr += k * yr;
      }
      if (learning) {
        learnLeft--;
        if (learnLeft <= 0) {
          learning = false;
          params[29] = 0;
          if (learnCnt * 32 >= learnTotal / 5) {   // heard signal for at least ~20% of the window
            const mean: f32 = f32(learnSum / f64(learnCnt));
            params[26] = clampf(f32(10.0) * Mathf.log10(mean + f32(1.0e-12)), -60, 0);
          }
        }
      }
    }

    // ---- Rest Yield: the other low content yields to the stems and the anchor ----
    if (restActive) {
      let trig: f32 = 0;
      for (let b = 0; b < NB; b++) if (tBand[b] > trig) trig = tBand[b];
      restStem = trig > restStem ? trig : trig + rc * (restStem - trig);
      const boost: f32 = (ancOn && ancDb > 0 && ancRange > 0) ? ancDb / ancRange : f32(0);
      let act: f32 = stemAmt * restStem + ancAmt * (boost > 1 ? f32(1) : boost);
      if (act > 1) act = 1;
      for (let b = 0; b < NB; b++) {
        const zi: i32 = b * 2;
        if (restDepth[b] <= 0.05) {
          rz1[zi] = 0; rz2[zi] = 0; rz1[zi + 1] = 0; rz2[zi + 1] = 0;
          continue;
        }
        const b0: f32 = bq[b * 3];
        const a1: f32 = bq[b * 3 + 1];
        const a2: f32 = bq[b * 3 + 2];
        const rl: f32 = b0 * xl + rz1[zi];
        rz1[zi] = rz2[zi] - a1 * rl;
        rz2[zi] = -b0 * xl - a2 * rl;
        const rr: f32 = b0 * xr + rz1[zi + 1];
        rz1[zi + 1] = rz2[zi + 1] - a1 * rr;
        rz2[zi + 1] = -b0 * xr - a2 * rr;
        if (act <= 0.001) continue;
        // territory: the anchored bands and any band a stem is working in keep their content
        let terr: f32 = tBand[b];
        if (ancOn && b < kBands) terr = 1;
        const red: f32 = restDepth[b] * act * (f32(1.0) - terr);
        if (red <= 0.01) continue;
        if (red > grPk[b]) grPk[b] = red;
        const k: f32 = (Mathf.exp(-red * f32(0.1151293)) - f32(1.0)) * BAND_NORM;
        dl += k * rl;
        dr += k * rr;
      }
    }

    outBuf[f] = xl + dl;
    if (ch > 1) outBuf[MAX_FRAMES + f] = xr + dr;
  }

  // publish per-band gain reduction (4 bands x 6 bits per float)
  for (let q = 0; q < 4; q++) {
    let v: i32 = 0;
    for (let k = 0; k < 4; k++) {
      const b: i32 = q * 4 + k;
      const qv: i32 = i32(clampf(grPk[b] * f32(2.625), 0, 63) + f32(0.5));
      v |= (qv << (6 * k));
      grPk[b] = grPk[b] * f32(0.5);
    }
    params[59 + q] = f32(v);
  }
  params[57] = ancLvl;
  params[58] = ancDb;
  display[0] = f32(20.0) * Mathf.log10(scPeak + f32(1.0e-6));
  for (let i = 0; i < NIN; i++) display[1 + i] = rowAct[i];
}
