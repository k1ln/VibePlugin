// ---- overdrive -> distortion (2x oversampled) -> chorus -> gate -> pump -> delay -> reverb -> volume ----
const HBA: StaticArray<f32> = [0.03668150, 0.27463176, 0.56109897, 0.76974183, 0.89226082, 0.96209455];
const HBB: StaticArray<f32> = [0.13654762, 0.42313862, 0.67754005, 0.83988962, 0.93154196, 0.98781637];
const hb = new StaticArray<f32>(4 * 2 * 6 * 2);      // up/down x L/R, 12 allpasses, 2 states
const hbOld = new StaticArray<f32>(4);
@inline function chain(bank: i32, second: i32, x0: f32): f32 {
  let x = x0;
  for (let i = 0; i < 6; i++) {
    const s = (bank * 2 + second) * 12 + i * 2;
    const c: f32 = second ? unchecked(HBB[i]) : unchecked(HBA[i]);
    const y: f32 = unchecked(hb[s]) + c * (x - unchecked(hb[s + 1]));
    unchecked(hb[s] = x); unchecked(hb[s + 1] = y); x = y;
  }
  return x;
}
let over: f32 = 0; let dist: f32 = 0; let toneA: f32 = 1; const toneZ = new StaticArray<f32>(2);
const hold = new StaticArray<f32>(2); let holdN: f32 = 0;
const dcx = new StaticArray<f32>(2); const dcy = new StaticArray<f32>(2);

@inline function shape(x: f32, ch: i32, pre: f32, mk: f32, wetO: f32, dpre: f32, dmk: f32, wetD: f32, type: i32): f32 {
  let y = x;
  if (wetO > 0) { const t: f32 = sat(y * pre + <f32>0.25) - <f32>0.2449; y += (t * mk - y) * wetO; }
  if (wetD > 0) {
    let t: f32 = y * dpre;
    if (type == 0) t = clampf(t, -1.0, 1.0);
    else if (type == 1) { t = t * <f32>0.5 + <f32>0.25; t = t - Mathf.floor(t); t = (t < 0.5 ? t : <f32>1.0 - t) * <f32>4.0 - <f32>1.0; }
    else if (type == 2) { t = clampf(t, -1.0, 1.0); t = Mathf.round(t * crushQ) / crushQ; }
    else { const a: f32 = Mathf.abs(t); t = sat(t * <f32>2.0) * <f32>0.6 + sat(a * <f32>3.0) * <f32>0.4 - <f32>0.2; }
    y += (t * dmk - y) * wetD;
  }
  return y;
}
let crushQ: f32 = 16;

// delays
const CHN: i32 = 8192; const chl = new StaticArray<f32>(CHN); const chr = new StaticArray<f32>(CHN); let chAt: i32 = 0; let chPh: f32 = 0;
const DLN: i32 = 524288; const dll = new StaticArray<f32>(DLN); const dlr = new StaticArray<f32>(DLN); let dlAt: i32 = 0;
let dlNow: f32 = 0; let dlOld: f32 = 0; let dlFade: f32 = 1; let dLpL: f32 = 0; let dLpR: f32 = 0; let dHpL: f32 = 0; let dHpR: f32 = 0;
const DTIME: StaticArray<f32> = [0.25, 0.5, 0.75, 1.0, 1.5, 0.3333333];
// reverb: 4 input allpasses, then 8 delay lines with a Hadamard matrix
const RN: i32 = 32768; const rv = new StaticArray<f32>(RN * 8); let rvAt: i32 = 0;
const RMS: StaticArray<f32> = [0.0297, 0.0371, 0.0411, 0.0437, 0.0533, 0.0617, 0.0703, 0.0797];
const rLen = new StaticArray<f32>(8); const rGain = new StaticArray<f32>(8); const rLp = new StaticArray<f32>(8); const rOut = new StaticArray<f32>(8);
const APN: i32 = 4096; const ap = new StaticArray<f32>(APN * 4); const apLen = new StaticArray<i32>(4); let apAt: i32 = 0;
const APMS: StaticArray<f32> = [0.0047, 0.0036, 0.0127, 0.0093];
let rPh: f32 = 0; let rSizeWas: f32 = -1; let rHpL: f32 = 0; let rHpR: f32 = 0;
let mChorus: f32 = 0; let mDelay: f32 = 0; let mRev: f32 = 0; let mFb: f32 = 0; let mVol: f32 = 0; let gateG: f32 = 1; let pumpG: f32 = 1; let tailDc: f32 = 0;
let meterL: f32 = 0; let meterR: f32 = 0;
const PUMPLEN: StaticArray<f32> = [4.0, 2.0, 1.0, 0.5, 0.33333334, 0.25];
let hush: f32 = 1;
const PAT: StaticArray<i32> = [0x5555, 0x4444, 0xEEEE, 0x9249, 0xDDDD, 0x4949, 0xF7B7, 0x5DB5];   // bit 0 = first 16th

function initFx(): void {
  for (let i = 0; i < hb.length; i++) hb[i] = 0;
  for (let i = 0; i < 4; i++) hbOld[i] = 0;
  for (let i = 0; i < CHN; i++) { chl[i] = 0; chr[i] = 0; }
  memory.fill(changetype<usize>(dll), 0, <usize>DLN << 2); memory.fill(changetype<usize>(dlr), 0, <usize>DLN << 2);
  memory.fill(changetype<usize>(rv), 0, <usize>(RN * 8) << 2); memory.fill(changetype<usize>(ap), 0, <usize>(APN * 4) << 2);
  for (let i = 0; i < 8; i++) { rLen[i] = min<f32>(RMS[i] * sr, <f32>(RN - 64)); rLp[i] = 0; rOut[i] = 0; }
  for (let i = 0; i < 4; i++) apLen[i] = min(APN - 1, <i32>(APMS[i] * sr));
  dcx[0] = 0; dcx[1] = 0; dcy[0] = 0; dcy[1] = 0; toneZ[0] = 0; toneZ[1] = 0; dLpL = 0; dLpR = 0; dHpL = 0; dHpR = 0; rHpL = 0; rHpR = 0;
  dlNow = 0; dlFade = 1; rSizeWas = -1; gateG = 1; pumpG = 1; meterL = 0; meterR = 0;
  over = p(P_over); dist = p(P_dist); mChorus = p(P_chorus); mDelay = p(P_dmix); mRev = p(P_rmix); mFb = p(P_dfb); mVol = p(P_master);
}
@inline function tap(b: StaticArray<f32>, mask: i32, at: i32, d: f32): f32 {
  const i = <i32>d; const f: f32 = d - <f32>i; const a = unchecked(b[(at - i) & mask]); return a + (unchecked(b[(at - i - 1) & mask]) - a) * f;
}

function effects(n: i32, beat: f64, bpm: f32): void {
  const k = cSmooth;
  growl(n);
  hardcore(n);
  over += (min<f32>(1.0, p(P_over) + lfoDrive + dub * <f32>0.35 + scream * <f32>0.3 + buildB * buildB * p(P_bgrow) * <f32>0.8) - over) * k; dist += (p(P_dist) - dist) * k; mChorus += (p(P_chorus) - mChorus) * k;
  mDelay += (p(P_dmix) - mDelay) * k; mRev += (min<f32>(1.0, p(P_rmix) * (<f32>1.0 - dub * <f32>0.6) + buildB * BWAS[<i32>Mathf.round(p(P_bwash))]) - mRev) * k; mFb += (p(P_dfb) - mFb) * k; mVol += (p(P_master) - mVol) * k;
  const wetO: f32 = over > 0.002 ? min<f32>(1.0, over * <f32>8.0) : 0.0, wetD: f32 = dist > 0.002 ? min<f32>(1.0, dist * <f32>5.0) : 0.0;
  const pre: f32 = <f32>1.0 + over * over * <f32>24.0, mk: f32 = <f32>1.0 / Mathf.pow(pre, 0.55);
  const dpre: f32 = <f32>1.0 + dist * dist * <f32>14.0, dmk: f32 = <f32>0.95 / Mathf.pow(dpre, sDist == 1 ? 0.35 : 0.5);
  crushQ = Mathf.pow(2.0, <f32>6.0 - dist * <f32>4.5);
  toneA = <f32>1.0 - Mathf.exp(-TAU * <f32>900.0 * Mathf.pow(22.0, p(P_tone)) * isr);
  const dcR: f32 = <f32>1.0 - TAU * <f32>8.0 * isr;
  if (wetO > 0 || wetD > 0) {
    const holdStep: f32 = sDist == 2 && wetD > 0 ? <f32>44100.0 * isr * Mathf.pow(0.09, dist) : 1.0;
    for (let i = 0; i < n; i++) {
      holdN += holdStep; const take = holdN >= 1.0; if (take) holdN -= <f32>1.0; if (holdN > 1.0) holdN = 0;
      for (let ch = 0; ch < 2; ch++) {
        const buf = ch ? mixR : mixL; let x = unchecked(buf[i]);
        if (holdStep < 1.0) { if (take) hold[ch] = x; x += (hold[ch] - x) * wetD; }
        const a = chain(ch, 0, x), b = chain(ch, 1, x);
        const ya = shape(a, ch, pre, mk, wetO, dpre, dmk, wetD, sDist), yb = shape(b, ch, pre, mk, wetO, dpre, dmk, wetD, sDist);
        // decimate: even samples through one branch, the odd ones of the moment before through the other
        let y: f32 = (chain(2 + ch, 0, yb) + chain(2 + ch, 1, ya)) * <f32>0.5;
        const z: f32 = toneZ[ch] + (y - toneZ[ch]) * toneA; toneZ[ch] = z; y = z;
        const o: f32 = y - dcx[ch] + dcR * dcy[ch]; dcx[ch] = y; dcy[ch] = o;
        unchecked(buf[i] = o);
      }
    }
  }
  screamer(n);
  riser(n);
  kickRender(n);
  // gate and pump
  const step = (<i32>Math.floor(beat * 4.0)) & 15; const into: f32 = <f32>(beat * 4.0 - Math.floor(beat * 4.0));
  const open: f32 = (PAT[sGate] >> step) & 1 && into < 0.88 ? 1.0 : 0.0;
  const gTo: f32 = (<f32>1.0 - p(P_gate) * (<f32>1.0 - open)) * (tape < 0 ? tapeV : stutter(beat)) * lfoVol, gK: f32 = <f32>1.0 - Mathf.exp(-<f32>CTL * isr / <f32>0.0022);
  const g0 = gateG; gateG += (gTo - gateG) * gK;
  const pl = beat / <f64>PUMPLEN[<i32>Mathf.round(p(P_prate))]; const bt: f32 = <f32>(pl - Math.floor(pl)); const dip: f32 = bt < 0.75 ? Mathf.pow(<f32>1.0 - bt / <f32>0.75, 1.6) : 0.0;
  const p0 = pumpG; pumpG += (<f32>1.0 - max<f32>(p(P_pump), pumpX) * dip - pumpG) * gK;
  const q0 = hush; hush += ((gap ? <f32>0.0 : hushTo) - hush) * gK;
  display[6] = gateG; display[7] = pumpG;
  // delay time: crossfade to a new one
  const want: f32 = clampf(DTIME[sTime] * <f32>60.0 / bpm * sr, 32.0, <f32>(DLN - 8));
  if (dlNow == 0) { dlNow = want; dlOld = want; } else if (dlFade >= 1.0 && Mathf.abs(want - dlNow) > 1.0) { dlOld = dlNow; dlNow = want; dlFade = 0; }
  const size = p(P_rsize);
  if (size != rSizeWas) { rSizeWas = size; const t60: f32 = <f32>0.4 * Mathf.pow(22.0, size); for (let i = 0; i < 8; i++) rGain[i] = Mathf.pow(0.001, rLen[i] * isr / t60); }
  const rDamp: f32 = <f32>1.0 - Mathf.exp(-TAU * (<f32>5200.0 + size * <f32>1500.0) * isr), hpK: f32 = <f32>1.0 - Mathf.exp(-TAU * <f32>170.0 * isr);
  const dDamp: f32 = <f32>1.0 - Mathf.exp(-TAU * <f32>5500.0 * isr), fadeK: f32 = isr * <f32>25.0;
  const chBase: f32 = <f32>0.011 * sr, chDep: f32 = <f32>0.0035 * sr, inv: f32 = <f32>1.0 / <f32>n;
  chPh += <f32>0.55 * isr * <f32>n; if (chPh >= 1.0) chPh -= 1.0;
  const c1: f32 = chBase + chDep * Mathf.sin(TAU * chPh), c2: f32 = chBase + chDep * Mathf.cos(TAU * chPh);
  rPh += <f32>0.31 * isr * <f32>n; if (rPh >= 1.0) rPh -= 1.0;
  const rm: f32 = <f32>0.00022 * sr * (<f32>1.0 + Mathf.sin(TAU * rPh)), rm2: f32 = <f32>0.00022 * sr * (<f32>1.0 + Mathf.cos(TAU * rPh));
  const dst: f32 = c1 - chL0, dst2: f32 = c2 - chR0; const rmA0 = rmA, rmB0 = rmB;
  const duckA: f32 = p(P_duck) * <f32>0.92, duckUp: f32 = <f32>1.0 - Mathf.exp(-isr / <f32>0.004), duckDn: f32 = <f32>1.0 - Mathf.exp(-isr / <f32>0.22);
  for (let i = 0; i < n; i++) {
    const t: f32 = <f32>(i + 1) * inv;
    let l = unchecked(mixL[i]), r = unchecked(mixR[i]);
    // chorus
    unchecked(chl[chAt] = l); unchecked(chr[chAt] = r);
    if (mChorus > 0.001) {
      const wl = tap(chl, CHN - 1, chAt, chL0 + dst * t), wr = tap(chr, CHN - 1, chAt, chR0 + dst2 * t);
      l = l * (<f32>1.0 - mChorus * <f32>0.3) + (wl * <f32>0.8 - wr * <f32>0.2) * mChorus * <f32>0.8; r = r * (<f32>1.0 - mChorus * <f32>0.3) + (wr * <f32>0.8 - wl * <f32>0.2) * mChorus * <f32>0.8;
    }
    chAt = (chAt + 1) & (CHN - 1);
    const gg: f32 = (g0 + (gateG - g0) * t) * (p0 + (pumpG - p0) * t); l *= gg; r *= gg;
    // ping-pong delay
    let dl = tap(dll, DLN - 1, dlAt, dlNow), dr = tap(dlr, DLN - 1, dlAt, dlNow);
    if (dlFade < 1.0) { const ol = tap(dll, DLN - 1, dlAt, dlOld), or = tap(dlr, DLN - 1, dlAt, dlOld); dl = ol + (dl - ol) * dlFade; dr = or + (dr - or) * dlFade; dlFade += fadeK; }
    dLpL += (dl - dLpL) * dDamp; dLpR += (dr - dLpR) * dDamp;
    dHpL += (dLpL - dHpL) * hpK; dHpR += (dLpR - dHpR) * hpK;
    const el: f32 = dLpL - dHpL, er: f32 = dLpR - dHpR, fb: f32 = mFb * <f32>0.92;
    unchecked(dll[dlAt] = (l + r) * <f32>0.6 + er * fb); unchecked(dlr[dlAt] = el * (fb * <f32>0.5 + <f32>0.5) + (r - l) * <f32>0.3); dlAt = (dlAt + 1) & (DLN - 1);
    const lv: f32 = Mathf.abs(l) + Mathf.abs(r); duckE += (lv - duckE) * (lv > duckE ? duckUp : duckDn);
    const wetG: f32 = <f32>1.0 - duckA * min<f32>(1.0, duckE * <f32>4.0);
    const wetl: f32 = l + el * mDelay * <f32>0.9 * wetG, wetr: f32 = r + er * mDelay * <f32>0.9 * wetG;
    // reverb
    if (mRev > 0.0005) {
      rHpL += (wetl - rHpL) * hpK; rHpR += (wetr - rHpR) * hpK;
      let xl: f32 = wetl - rHpL, xr: f32 = wetr - rHpR;
      for (let a = 0; a < 4; a++) {
        const b = a * APN; const d = unchecked(ap[b + ((apAt - unchecked(apLen[a])) & (APN - 1))]);
        const x: f32 = a < 2 ? xl : xr; const w: f32 = x + d * <f32>0.6; unchecked(ap[b + apAt] = w); const y: f32 = d - w * <f32>0.6;
        if (a < 2) xl = y; else xr = y;
      }
      apAt = (apAt + 1) & (APN - 1);
      for (let j = 0; j < 8; j++) {
        const m: f32 = j == 1 || j == 4 ? rmA0 + (rm - rmA0) * t : j == 3 || j == 6 ? rmB0 + (rm2 - rmB0) * t : 0;
        const d: f32 = unchecked(rLen[j]) - m; const di = <i32>d; const df: f32 = d - <f32>di; const b = j * RN;
        const a = unchecked(rv[b + ((rvAt - di) & (RN - 1))]); const y: f32 = a + (unchecked(rv[b + ((rvAt - di - 1) & (RN - 1))]) - a) * df;
        const z: f32 = unchecked(rLp[j]) + (y - unchecked(rLp[j])) * rDamp; unchecked(rLp[j] = z); unchecked(rOut[j] = z * rGain[j]);
      }
      let a0 = rOut[0] + rOut[1], a1 = rOut[0] - rOut[1], a2 = rOut[2] + rOut[3], a3 = rOut[2] - rOut[3], a4 = rOut[4] + rOut[5], a5 = rOut[4] - rOut[5], a6 = rOut[6] + rOut[7], a7 = rOut[6] - rOut[7];
      const b0 = a0 + a2, b1 = a1 + a3, b2 = a0 - a2, b3 = a1 - a3, b4 = a4 + a6, b5 = a5 + a7, b6 = a4 - a6, b7 = a5 - a7; const h: f32 = 0.35355339;
      rv[rvAt] = (b0 + b4) * h + xl; rv[RN + rvAt] = (b1 + b5) * h + xr; rv[2 * RN + rvAt] = (b2 + b6) * h + xl; rv[3 * RN + rvAt] = (b3 + b7) * h + xr;
      rv[4 * RN + rvAt] = (b0 - b4) * h - xl; rv[5 * RN + rvAt] = (b1 - b5) * h - xr; rv[6 * RN + rvAt] = (b2 - b6) * h - xl; rv[7 * RN + rvAt] = (b3 - b7) * h - xr;
      rvAt = (rvAt + 1) & (RN - 1);
      l = wetl * (<f32>1.0 - mRev * <f32>0.35) + (rOut[0] - rOut[3] + rOut[4] - rOut[6]) * mRev * wetG * <f32>0.5; r = wetr * (<f32>1.0 - mRev * <f32>0.35) + (rOut[1] - rOut[2] + rOut[5] - rOut[7]) * mRev * wetG * <f32>0.5;
    } else { l = wetl; r = wetr; }
    unchecked(mixL[i] = l); unchecked(mixR[i] = r);
  }
  finish(n);
  for (let i = 0; i < n; i++) {
    const t: f32 = <f32>(i + 1) * inv; let l = unchecked(mixL[i]), r = unchecked(mixR[i]);
    // the kick joins after the effects; a soft knee keeps everything below 1
    const vol: f32 = mVol * mVol * <f32>1.75; const kk = unchecked(kickBuf[i]); const kq: f32 = hushAll ? q0 + (hush - q0) * t : 1.0;
    const quiet: f32 = vol * (<f32>1.0 - dub * <f32>0.5) * (q0 + (hush - q0) * t); l = limit(l * quiet + kk * mVol * kq); r = limit(r * quiet + kk * mVol * kq);
    unchecked(mixL[i] = l); unchecked(mixR[i] = r);
    meterL = max<f32>(Mathf.abs(l), meterL * meterFall); meterR = max<f32>(Mathf.abs(r), meterR * meterFall);
  }
  chL0 = c1; chR0 = c2; rmA = rm; rmB = rm2; meterFall = <f32>1.0 - isr * <f32>7.0;
  display[4] = meterL; display[5] = meterR;
}
let chL0: f32 = 500; let chR0: f32 = 500; let rmA: f32 = 0; let rmB: f32 = 0; let meterFall: f32 = 0.9998;
@inline function limit(x: f32): f32 { const a: f32 = Mathf.abs(x); if (a <= 0.6) return x; const y: f32 = <f32>0.6 + <f32>0.38 * Mathf.tanh((a - <f32>0.6) / <f32>0.38); return x < 0 ? -y : y; }
