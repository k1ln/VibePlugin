// ---- the second layer: 5 oscillators a note with their own octave, filter and decay -----------------
const LU: i32 = 5;
const LOFF: StaticArray<f32> = [0.0, -0.45, 0.5, -1.0, 0.95];
const LPAN: StaticArray<f32> = [0.0, -0.6, 0.6, 0.9, -0.9];
const lPh = new StaticArray<u32>(NV * LU); const lZ = new StaticArray<f32>(NV * 4); const lEnv = new StaticArray<f32>(NV); const lCutV = new StaticArray<f32>(NV);
const layL = new StaticArray<f32>(CTL); const layR = new StaticArray<f32>(CTL);
let layLvl: f32 = 0; let layOld: f32 = 0; let layK: f32 = 1;
function layerStart(v: i32, silent: bool): void { lEnv[v] = 1; if (!silent) return; for (let i = 0; i < 4; i++) lZ[v * 4 + i] = 0; for (let u = 0; u < LU; u++) lPh[v * LU + u] = <u32>(<i64>(rnd() * <f32>2147483000.0)); lCutV[v] = 1; }
function layerSetup(n: i32): void {
  layOld = layLvl; layLvl += (p(P_laylvl) - layLvl) * cSmooth; if (p(P_laylvl) == 0 && layLvl < 0.0005) layLvl = 0;
  const d = p(P_laydec); layK = d > 0.985 ? 1.0 : Mathf.exp(-<f32>n * isr / (envTime(d) * <f32>0.3));
}
function layer(v: i32, n: i32, pitch: f32, g0: f32, g1: f32): void {
  const e0 = lEnv[v]; lEnv[v] = e0 * layK;
  if (layLvl <= 0 && layOld <= 0) return;
  const oct = <i32>Mathf.round(p(P_layoct)) - 2, w = <i32>Mathf.round(p(P_laywave)), det = p(P_laydet), wd = p(P_width);
  const inc0: f32 = <f32>440.0 * Mathf.exp((pitch + <f32>(oct * 12) - <f32>69.0) * RATIO_LN) * isr;
  for (let i = 0; i < n; i++) { layL[i] = 0; layR[i] = 0; }
  const a0: f32 = g0 * e0 * layOld * <f32>0.16, da: f32 = (g1 * lEnv[v] * layLvl * <f32>0.16 - a0) / <f32>n;
  for (let u = 0; u < LU; u++) {
    const inc: f32 = inc0 * Mathf.exp(LOFF[u] * det * det * <f32>0.6 * RATIO_LN); if (inc >= 0.49) continue;
    const pan: f32 = LPAN[u] * wd, gl: f32 = Mathf.sqrt(<f32>0.5 * (<f32>1.0 - pan)), gr: f32 = Mathf.sqrt(<f32>0.5 * (<f32>1.0 + pan));
    let ph = lPh[v * LU + u], a: f32 = a0; const dp: u32 = <u32>(<f64>inc * 4294967296.0);
    let m = 0; const need: f32 = <f32>0.49 / inc; while (m < NM - 1 && mipH[m] > need) m++;
    const base = changetype<usize>(tab) + (<usize>(((w == 5 ? 0 : w) * NM + m) * (TL + 1)) << 2);
    for (let i = 0; i < n; i++) {
      let s: f32; if (w == 5) s = <f32>(<i32>(ph ^ 0x80000000)) * <f32>4.656612873e-10; else { const q = base + (<usize>(ph >> 20) << 2); const s0 = load<f32>(q); s = s0 + (load<f32>(q, 4) - s0) * (<f32>(ph & 0xFFFFF) * <f32>9.5367431640625e-7); }
      layL[i] += s * a * gl; layR[i] += s * a * gr; a += da; ph += dp;
    }
    lPh[v * LU + u] = ph;
  }
  // low-pass 12, follows the keys; a short decay closes it too, which makes the pluck
  const o: f32 = clampf(p(P_laycut) * <f32>10.0 + (pitch - <f32>60.0) / <f32>12.0 + (lEnv[v] - <f32>1.0) * <f32>3.0, 0.0, 10.0);
  const g: f32 = Mathf.tan(<f32>3.1415927 * min<f32>(<f32>20.0 * Mathf.pow(2.0, o), sr * <f32>0.45) * isr), k: f32 = 1.2, a1: f32 = <f32>1.0 / (<f32>1.0 + g * (g + k)), a2: f32 = g * a1, a3: f32 = g * a2;
  for (let ch = 0; ch < 2; ch++) {
    const buf = ch ? layR : layL, out = ch ? vr : vl, z = v * 4 + ch * 2; let b1 = lZ[z], b2 = lZ[z + 1];
    for (let i = 0; i < n; i++) { const v3: f32 = buf[i] - b2, v1: f32 = a1 * b1 + a2 * v3, v2: f32 = b2 + a2 * b1 + a3 * v3; b1 = <f32>2.0 * v1 - b1; b2 = <f32>2.0 * v2 - b2; out[i] += v2; }
    lZ[z] = b1; lZ[z + 1] = b2;
  }
}
// ---- drift: every supersaw wanders on its own, in pitch and loudness ---------------------------------
const dCt = new StaticArray<f32>(NC); const dLv = new StaticArray<f32>(NC); const dPh = new StaticArray<f32>(NC); let driftAt: i32 = 0; let driftWas: f32 = 0; let driftT: f32 = 0;
function driftReset(): void { for (let c = 0; c < NC; c++) { dCt[c] = 0; dLv[c] = 1; dPh[c] = <f32>c * <f32>0.754877; } }
function driftStep(n: i32): void {
  const a = p(P_drift); if (a == 0 && driftWas == 0) return;
  driftWas = a; driftT += <f32>n * isr; if (driftT > 1000.0) driftT -= 1000.0;
  const all = a == 0; const from = all ? 0 : driftAt, to = all ? NC : driftAt + 1;
  for (let c = from; c < to; c++) {
    const r: f32 = <f32>0.09 + <f32>0.011 * <f32>((c * 7) % 23), x: f32 = TAU * (dPh[c] + driftT * r);
    dCt[c] = a * a * <f32>0.16 * (Mathf.sin(x) + <f32>0.6 * Mathf.sin(x * <f32>1.618 + <f32>c)); dLv[c] = <f32>1.0 + a * <f32>0.4 * Mathf.sin(x * <f32>0.79 + <f32>2.0);
    if (c < count) ratios(c);
  }
  driftAt = (driftAt + 1) % max(1, count);
}
// ---- the finish: glue (three-band upward and downward compression), then mono bass --------------------
const bz = new StaticArray<f32>(28); const bE = new StaticArray<f32>(3); const bG = new StaticArray<f32>(3); const mz = new StaticArray<f32>(2);
let glueMix: f32 = 0; let monoMix: f32 = 0; let sLow: f32 = 0; let sHigh: f32 = 0; let sBand: f32 = 0; let monoHz: f32 = 100;
const BT: StaticArray<f32> = [-21.0, -21.0, -30.0];
function finishReset(): void { for (let i = 0; i < 28; i++) bz[i] = 0; for (let i = 0; i < 3; i++) { bE[i] = 0; bG[i] = 1; } mz[0] = 0; mz[1] = 0; glueMix = 0; monoMix = 0; duckE = 0; }
@inline function split(s: i32, x: f32, g: f32, a1: f32): void {
  const b1 = unchecked(bz[s]), b2 = unchecked(bz[s + 1]); const v3: f32 = x - b2, v1: f32 = a1 * (b1 + g * v3), v2: f32 = b2 + g * v1;
  unchecked(bz[s] = <f32>2.0 * v1 - b1); unchecked(bz[s + 1] = <f32>2.0 * v2 - b2); sLow = v2; sBand = v1; sHigh = x - <f32>1.41421356 * v1 - v2;
}
function finish(n: i32): void {
  const amt: f32 = min<f32>(1.0, p(P_glue) + dub * <f32>0.5); glueMix += ((amt > 0 ? <f32>1.0 : <f32>0.0) - glueMix) * cSmooth;
  if (glueMix > 0.0005) {
    const gA: f32 = Mathf.tan(<f32>3.1415927 * <f32>170.0 * isr), gB: f32 = Mathf.tan(<f32>3.1415927 * <f32>2600.0 * isr);
    const aA: f32 = <f32>1.0 / (<f32>1.0 + gA * (gA + <f32>1.41421356)), aB: f32 = <f32>1.0 / (<f32>1.0 + gB * (gB + <f32>1.41421356));
    let e0: f32 = 0, e1: f32 = 0, e2: f32 = 0; const g0 = bG[0], g1 = bG[1], g2 = bG[2];
    for (let ch = 0; ch < 2; ch++) {
      const s = ch * 14, buf = ch ? mixR : mixL;
      for (let i = 0; i < n; i++) {
        const x = unchecked(buf[i]);
        split(s, x, gA, aA); const h: f32 = sHigh; split(s + 2, sLow, gA, aA); const lo: f32 = sLow; split(s + 4, h, gA, aA); const up: f32 = sHigh;
        split(s + 6, up, gB, aB); const h2: f32 = sHigh; split(s + 8, sLow, gB, aB); const mid: f32 = sLow; split(s + 10, h2, gB, aB); const hi: f32 = sHigh;
        split(s + 12, lo, gB, aB); const lo2: f32 = lo - <f32>2.82842712 * sBand;          // keeps the low band in phase with the others
        e0 += lo2 * lo2; e1 += mid * mid; e2 += hi * hi;
        unchecked(buf[i] = x + (lo2 * g0 + mid * g1 + hi * g2 - x) * glueMix);
      }
    }
    const up: f32 = <f32>1.0 - Mathf.exp(-<f32>n * isr / <f32>0.006), dn: f32 = <f32>1.0 - Mathf.exp(-<f32>n * isr / <f32>0.11), sm: f32 = <f32>1.0 - Mathf.exp(-<f32>n * isr / <f32>0.004);
    for (let b = 0; b < 3; b++) {
      const e: f32 = (b == 0 ? e0 : b == 1 ? e1 : e2) / <f32>(n * 2); bE[b] += (e - bE[b]) * (e > bE[b] ? up : dn);
      const db: f32 = <f32>4.3429448 * Mathf.log(bE[b] + <f32>1e-10); let g: f32 = (BT[b] - db) * amt * <f32>0.6;
      g = clampf(g, -14.0, <f32>9.0 * amt); if (db < -52.0) g *= clampf((db + <f32>72.0) * <f32>0.05, 0.0, 1.0);
      bG[b] += (Mathf.exp(g * <f32>0.11512925) - bG[b]) * sm;
    }
  }
  const mono: f32 = max<f32>(p(P_mono), dub * <f32>0.65); monoMix += ((mono > 0 ? <f32>1.0 : <f32>0.0) - monoMix) * cSmooth;
  if (monoMix > 0.0005) {
    if (mono > 0) monoHz = <f32>40.0 * Mathf.pow(10.0, mono);
    const g: f32 = Mathf.tan(<f32>3.1415927 * monoHz * isr), a1: f32 = <f32>1.0 / (<f32>1.0 + g * (g + <f32>1.41421356)); let b1 = mz[0], b2 = mz[1];
    for (let i = 0; i < n; i++) {
      const l = mixL[i], r = mixR[i], m: f32 = (l + r) * <f32>0.5, s: f32 = (l - r) * <f32>0.5;
      const v3: f32 = s - b2, v1: f32 = a1 * (b1 + g * v3), v2: f32 = b2 + g * v1; b1 = <f32>2.0 * v1 - b1; b2 = <f32>2.0 * v2 - b2;
      const q: f32 = s - (<f32>1.41421356 * v1 + v2) * monoMix; mixL[i] = m + q; mixR[i] = m - q;
    }
    mz[0] = b1; mz[1] = b2;
  }
}
let duckE: f32 = 0;
