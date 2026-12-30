// ---- two filters per voice, in series, stereo -----------------------------------
// 0 off, 1 low-pass 24, 2 low-pass 12, 3 acid, 4 high-pass 24, 5 high-pass 12, 6 band, 7 notch, 8 comb, 9 vowel
const FS = new StaticArray<f32>(NV * 2 * 2 * 8);
const COMBN: i32 = 4096;
const comb = new StaticArray<f32>(NV * 2 * 2 * COMBN);
const combAt = new StaticArray<i32>(NV * 2);
const vCut = new StaticArray<f32>(NV * 2);
const VOW: StaticArray<f32> = [730, 1090, 2440, 530, 1840, 2480, 270, 2290, 3010, 570, 840, 2410, 300, 870, 2240];
let f1cut: f32 = 0; let f2cut: f32 = 0; let f1res: f32 = 0; let f2res: f32 = 0; let fType1: i32 = 0; let fType2: i32 = 0;
let filtersFresh: bool = true;

function clearFilters(v: i32): void {
  for (let i = v * 32; i < (v + 1) * 32; i++) FS[i] = 0;
  if (fType1 == 8 || fType2 == 8) for (let i = v * 4 * COMBN; i < (v + 1) * 4 * COMBN; i++) comb[i] = 0;
  vCut[v * 2] = -1; vCut[v * 2 + 1] = -1;
}
function filterSetup(): void {
  const k: f32 = filtersFresh ? 1.0 : cSmooth; filtersFresh = false;
  let t1 = <i32>Mathf.round(p(P_f1type)); if (wobOn && t1 == 0) t1 = 1; const t2 = <i32>Mathf.round(p(P_f2type));
  if (t1 != fType1) { fType1 = t1; for (let v = 0; v < NV; v++) for (let i = 0; i < 16; i++) FS[v * 32 + i] = 0; if (t1 == 8) for (let i = 0; i < comb.length; i++) comb[i] = 0; }
  if (t2 != fType2) { fType2 = t2; for (let v = 0; v < NV; v++) for (let i = 16; i < 32; i++) FS[v * 32 + i] = 0; if (t2 == 8) for (let i = 0; i < comb.length; i++) comb[i] = 0; }
  f1cut += ((wobOn ? <f32>0.42 : p(P_f1cut)) - f1cut) * k; f2cut += (p(P_f2cut) - f2cut) * k;
  f1res += ((wobOn ? max<f32>(0.35, p(P_f1res)) : p(P_f1res)) - f1res) * k; f2res += (p(P_f2res) - f2res) * k;
}
function voiceFilters(v: i32, n: i32, env: f32, pitch: f32): void {
  if (fType1 > 0) {
    // octaves above 20 Hz
    let o: f32 = f1cut * <f32>10.0 + p(P_f1env) * env * <f32>7.0 + p(P_f1key) * (pitch - <f32>60.0) / <f32>12.0 + lfoCut + wheel * <f32>4.0;
    runFilter(v, 0, fType1, clampf(o, 0.0, 10.0), f1res, n);
    display[8] = <f32>20.0 * Mathf.pow(2.0, clampf(o, 0.0, 10.0));
  }
  if (fType2 > 0) runFilter(v, 1, fType2, clampf(f2cut * <f32>10.0, 0.0, 10.0), f2res, n);
}
// one TPT state-variable pass; mode 0 low, 1 high, 2 band (unity at the peak), 3 notch
@inline function svf(buf: StaticArray<f32>, s: i32, g: f32, k: f32, mode: i32, n: i32): void {
  let a = FS[s], b = FS[s + 1];
  const a1: f32 = <f32>1.0 / (<f32>1.0 + g * (g + k)), a2: f32 = g * a1, a3: f32 = g * a2;
  for (let i = 0; i < n; i++) {
    const x = unchecked(buf[i]);
    const v3: f32 = x - b, v1: f32 = a1 * a + a2 * v3, v2: f32 = b + a2 * a + a3 * v3;
    a = <f32>2.0 * v1 - a; b = <f32>2.0 * v2 - b;
    unchecked(buf[i] = mode == 0 ? v2 : mode == 1 ? x - k * v1 - v2 : mode == 2 ? k * v1 : x - k * v1);
  }
  FS[s] = a; FS[s + 1] = b;
}
function ladder(buf: StaticArray<f32>, s: i32, g: f32, k: f32, acid: bool, n: i32): void {
  let z1 = FS[s], z2 = FS[s + 1], z3 = FS[s + 2], z4 = FS[s + 3];
  const G: f32 = g / (<f32>1.0 + g), d: f32 = <f32>1.0 / (<f32>1.0 + g), G2: f32 = G * G, den: f32 = <f32>1.0 / (<f32>1.0 + k * G2 * G2);
  const make: f32 = <f32>1.0 + k * (acid ? <f32>0.3 : <f32>0.45), pre: f32 = acid ? 2.4 : 1.0, post: f32 = acid ? 0.55 : 1.0;
  for (let i = 0; i < n; i++) {
    const S: f32 = d * (G2 * G * z1 + G2 * z2 + G * z3 + z4);
    const u: f32 = sat((unchecked(buf[i]) * pre * make - k * S) * den);
    let q: f32 = (u - z1) * G; const y1: f32 = q + z1; z1 = y1 + q;
    q = (y1 - z2) * G; const y2: f32 = q + z2; z2 = y2 + q;
    q = (y2 - z3) * G; const y3: f32 = q + z3; z3 = y3 + q;
    q = (y3 - z4) * G; const y4: f32 = q + z4; z4 = y4 + q;
    unchecked(buf[i] = (acid ? y3 : y4) * post);
  }
  FS[s] = z1; FS[s + 1] = z2; FS[s + 2] = z3; FS[s + 3] = z4;
}
function runFilter(v: i32, slot: i32, type: i32, oct: f32, res: f32, n: i32): void {
  // the cutoff glides a little, so a step of the envelope or a knob never clicks
  const w = v * 2 + slot;
  if (vCut[w] < 0) vCut[w] = oct; else vCut[w] += (oct - vCut[w]) * min<f32>(1.0, <f32>CTL * isr * <f32>2500.0);
  oct = vCut[w];
  const hz: f32 = min<f32>(<f32>20.0 * Mathf.pow(2.0, oct), sr * <f32>0.45);
  const g: f32 = Mathf.tan(<f32>3.1415927 * hz * isr);
  const q: f32 = <f32>1.41 - res * <f32>1.36;
  for (let ch = 0; ch < 2; ch++) {
    const buf = ch ? vr : vl;
    const s = (w * 2 + ch) * 8;
    if (type == 1) ladder(buf, s, g, res * <f32>3.9, false, n);
    else if (type == 3) ladder(buf, s, g, res * <f32>4.4, true, n);
    else if (type == 2) svf(buf, s, g, q, 0, n);
    else if (type == 4) { svf(buf, s, g, <f32>1.848, 1, n); svf(buf, s + 2, g, <f32>0.765 - res * <f32>0.7, 1, n); }
    else if (type == 5) svf(buf, s, g, q, 1, n);
    else if (type == 6) svf(buf, s, g, <f32>1.6 - res * <f32>1.5, 2, n);
    else if (type == 7) svf(buf, s, g, <f32>1.8 - res * <f32>1.5, 3, n);
    else if (type == 8) {
      const base = (w * 2 + ch) * COMBN; let at = combAt[w];
      const len: f32 = clampf(sr / max<f32>(hz, 20.0), 2.0, <f32>(COMBN - 4)); const li = <i32>len; const fr: f32 = len - <f32>li;
      const fb: f32 = res * <f32>0.93, lv: f32 = <f32>1.0 / (<f32>1.0 + fb * <f32>0.8);
      let lp = FS[s];
      for (let i = 0; i < n; i++) {
        const a = unchecked(comb[base + ((at - li) & (COMBN - 1))]), b = unchecked(comb[base + ((at - li - 1) & (COMBN - 1))]);
        const d: f32 = a + (b - a) * fr; lp += (d - lp) * <f32>0.7;
        const x = unchecked(buf[i]);
        unchecked(comb[base + at] = x + lp * fb); at = (at + 1) & (COMBN - 1);
        unchecked(buf[i] = (x + d) * lv * <f32>0.75);
      }
      FS[s] = lp; if (ch == 1) combAt[w] = at;
    } else if (type == 9) {
      // cutoff walks A E I O U; resonance sharpens the three formants
      const x: f32 = oct * <f32>0.3999; const j = <i32>x; const fr: f32 = x - <f32>j;
      const kk: f32 = <f32>0.32 - res * <f32>0.26;
      for (let i = 0; i < n; i++) vt[i] = 0;
      for (let b = 0; b < 3; b++) {
        const f: f32 = VOW[j * 3 + b] + (VOW[(j + 1) * 3 + b] - VOW[j * 3 + b]) * fr;
        const gg: f32 = Mathf.tan(<f32>3.1415927 * f * isr);
        for (let i = 0; i < n; i++) vb[i] = buf[i];
        svf(vb, s + b * 2, gg, kk, 2, n);
        const lv: f32 = b == 0 ? 2.2 : b == 1 ? 2.0 : 1.5;
        for (let i = 0; i < n; i++) vt[i] += vb[i] * lv;
      }
      for (let i = 0; i < n; i++) buf[i] = vt[i] + buf[i] * <f32>0.06;
    }
  }
}
const vt = new StaticArray<f32>(CTL);
const vb = new StaticArray<f32>(CTL);
