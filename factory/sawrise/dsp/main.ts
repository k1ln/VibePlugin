// ---------------------------------------------------------------------
//  Sawrise engine. Up to 11 supersaws a note, each a stack of 1-9 oscillators, 12 notes.
//  Everything that moves is updated every CTL frames; gains are ramped in between.
// ---------------------------------------------------------------------
const MAXF: i32 = 8192;
const CTL: i32 = 8;
const NV: i32 = 12;
const NC: i32 = SIDES + 1;       // the middle one and its sides
const NU: i32 = 9;
const TAU: f32 = 6.2831853;
const inBuf = new StaticArray<f32>(MAXF * 2);
const outBuf = new StaticArray<f32>(MAXF * 2);
const params = new StaticArray<f32>(64);
const display = new StaticArray<f32>(16);
let stride: i32 = MAXF;
let sr: f32 = 48000;
let isr: f32 = 1.0 / 48000.0;

export function getInputPtr(): usize { return changetype<usize>(inBuf); }
export function getOutputPtr(): usize { return changetype<usize>(outBuf); }
export function getParamsPtr(): usize { return changetype<usize>(params); }
export function getNumParams(): i32 { return NUM_PARAMS; }
export function getDisplayPtr(): usize { return changetype<usize>(display); }

// the controls, unpacked from the host's parameters (see pack.js) whenever one of those changes
const ctl = new StaticArray<f32>(NCTRL);
const seen = new StaticArray<f32>(NUM_PARAMS);
let changed: bool = true;
let settle: i32 = 0;           // control steps until the saws have reached where the controls want them
@inline function p(i: i32): f32 { return unchecked(ctl[i]); }
function unpack(force: bool): void {
  for (let s = 0; s < NUM_PARAMS; s++) {
    const x = unchecked(params[s]); if (!force && x == unchecked(seen[s])) continue;
    seen[s] = x; changed = true;
    const a = SFIRST[s], b = SFIRST[s + 1];
    if (b - a == 1) { ctl[FC[a]] = clampf(x, CMIN[FC[a]], CMAX[FC[a]]); continue; }
    let k = <i32>Mathf.round(max<f32>(x, 0.0));
    for (let j = a; j < b; j++) {
      const n = FN[j], d = k % n; k /= n;
      if (FK[j] == 1) { const h = d - ((n - 1) >> 1), a1 = abs(h); const y: f32 = Mathf.exp(<f32>a1 * <f32>0.0087250166); const x1: f32 = a1 <= 402 ? <f32>0.03 * (y - <f32>1.0 / y) : <f32>1.0 + <f32>(a1 - 402) / <f32>27.0; ctl[FC[j]] = h < 0 ? -x1 : x1; }
      else ctl[FC[j]] = CMIN[FC[j]] + (CMAX[FC[j]] - CMIN[FC[j]]) * <f32>d / <f32>(n - 1);
    }
  }
}
@inline function clampf(x: f32, a: f32, b: f32): f32 { return x < a ? a : x > b ? b : x; }
@inline function sat(x: f32): f32 { const c: f32 = clampf(x, -3.0, 3.0); const q: f32 = c * c; return c * (<f32>27.0 + q) / (<f32>27.0 + <f32>9.0 * q); }
let seed: u32 = 22222;
@inline function rnd(): f32 { seed ^= seed << 13; seed ^= seed >> 17; seed ^= seed << 5; return <f32>(<i32>seed) * <f32>4.656612873e-10; }

// ---- band-limited wavetables: 5 waves x 31 tables, three to an octave -------------
const TL: i32 = 4096;
const NM: i32 = 31;
const tab = new StaticArray<f32>(5 * NM * (TL + 1));
const mipH = new StaticArray<f32>(NM);
const fre = new StaticArray<f64>(TL);
const fim = new StaticArray<f64>(TL);
let tablesDone: bool = false;
function fft(): void {
  let j = 0;
  for (let i = 1; i < TL; i++) {
    let bit = TL >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { const a = fre[i]; fre[i] = fre[j]; fre[j] = a; const b = fim[i]; fim[i] = fim[j]; fim[j] = b; }
  }
  for (let len = 2; len <= TL; len <<= 1) {
    const ang: f64 = 6.283185307179586 / <f64>len, h = len >> 1;
    for (let k = 0; k < h; k++) {
      const wr = Math.cos(ang * <f64>k), wi = Math.sin(ang * <f64>k);
      for (let i = k; i < TL; i += len) {
        const u = fre[i], v = fim[i], x = fre[i + h] * wr - fim[i + h] * wi, y = fre[i + h] * wi + fim[i + h] * wr;
        fre[i] = u + x; fim[i] = v + y; fre[i + h] = u - x; fim[i + h] = v - y;
      }
    }
  }
}
function buildTables(): void {
  if (tablesDone) return;
  tablesDone = true;
  const PI: f64 = 3.141592653589793;
  for (let m = 0; m < NM; m++) {
    const top: i32 = <i32>Math.max(1.0, Math.floor(1024.0 * Math.pow(2.0, -<f64>m / 3.0)));
    mipH[m] = <f32>top;
    for (let w = 0; w < 5; w++) {
      for (let i = 0; i < TL; i++) { fre[i] = 0; fim[i] = 0; }
      for (let h = 1; h <= top; h++) {
        const n = <f64>h;
        let s: f64 = 0, c: f64 = 0;              // amplitudes of sin and cos
        if (w == 0) s = -2.0 / (PI * n);         // rising saw, 0.5 of the way = zero
        else if (w == 1) { if (h & 1) s = 4.0 / (PI * n) * 0.8; }
        else if (w == 2) { s = (1.0 - Math.cos(TAU64 * n * 0.25)) * 2.0 / (PI * n) * 0.8; c = Math.sin(TAU64 * n * 0.25) * 2.0 / (PI * n) * 0.8; }
        else if (w == 3) { if (h & 1) s = ((h >> 1) & 1 ? -1.0 : 1.0) * 8.0 / (PI * PI * n * n); }
        else if (h == 1) s = 1.0;
        // Lanczos sigma on the last harmonics keeps the ringing small
        fre[h] = c; fim[h] = -s;
      }
      fft();
      const base = (w * NM + m) * (TL + 1);
      for (let i = 0; i < TL; i++) tab[base + i] = <f32>fre[i];
      tab[base + TL] = tab[base];
    }
  }
}
const TAU64: f64 = 6.283185307179586;

// ---- voices ----------------------------------------------------------------------
const vNote = new StaticArray<f32>(NV);      // the pitch aimed at, in MIDI keys
const vPitch = new StaticArray<f32>(NV);     // where glide has it now
const vId = new StaticArray<i32>(NV);
const vVel = new StaticArray<f32>(NV);
const vGate = new StaticArray<i32>(NV);
const vOn = new StaticArray<i32>(NV);
const vAge = new StaticArray<i32>(NV);
const vEnd = new StaticArray<f64>(NV);       // a tune's note: its end in ticks, else -1
const vEnv = new StaticArray<f32>(NV);
const vStage = new StaticArray<i32>(NV);
const vFenv = new StaticArray<f32>(NV);
const vFstage = new StaticArray<i32>(NV);
const vGain = new StaticArray<f32>(NV);
const vSub = new StaticArray<u32>(NV);
const phase = new StaticArray<u32>(NV * NC * NU);
let ageCount: i32 = 0;
let lastPitch: f32 = 60;
const heldId = new StaticArray<i32>(32);
const heldVel = new StaticArray<f32>(32);
let heldN: i32 = 0;
let keysDown: i32 = 0;

// the supersaws, smoothed
const cPos = new StaticArray<f32>(NC);
const cLvl = new StaticArray<f32>(NC);
const cOld = new StaticArray<f32>(NC);
const cWave = new StaticArray<i32>(NC);
const cPan = new StaticArray<f32>(NC);
let count: i32 = 7; let saws: i32 = 1; let sawsWas: i32 = 0;
let inner: f32 = 0;
const uOff = new StaticArray<f32>(NU);
const uPan = new StaticArray<f32>(NU);
let norm: f32 = 1;
let fresh: bool = true;
let sMode: i32 = 0; let sPlay: i32 = 0; let sTime: i32 = 0; let sGate: i32 = 0; let sDist: i32 = 0; let sOct: i32 = 0;
let bend: f32 = 0; let bendTo: f32 = 0; let wheel: f32 = 0; let wheelTo: f32 = 0;
let lfoPh: f32 = 0; let lfo: f32 = 0; let lfoCut: f32 = 0; let lfoVol: f32 = 1; let lfoDrive: f32 = 0;
const vDive = new StaticArray<f32>(NV); let diveK: f32 = 1;

const JP: StaticArray<f32> = [0.0, -0.18144, 0.18144, -0.57156, 0.57156, -1.0, 1.0, -1.35, 1.35];

function readSwitches(): void {
  let v = <i32>Mathf.round(p(P_setup));
  sMode = v % 3; v /= 3; sPlay = v % 3; v /= 3; sTime = v % 6; v /= 6; sGate = v % 8; v /= 8; sDist = v % 4; v /= 4; sOct = v % 5 - 2;
  for (let i = 0; i < NC; i++) cWave[i] = <i32>Mathf.round(p(P_wave0 + i));
}

// where supersaw i stands and how loud it is, before smoothing
function wantPos(i: i32): f32 {
  if (sMode == 1) {
    const ranks = max(1, count >> 1), rank = (i + 1) >> 1;
    const r: f32 = <f32>rank / <f32>ranks, s: f32 = p(P_spread);
    const e: f32 = <f32>0.5 + p(P_curve) * <f32>2.0;
    return (i & 1 ? <f32>-2.0 : <f32>2.0) * s * s * Mathf.pow(r, e);
  }
  const x = p(P_pos1 + i - 1);
  return sMode == 2 ? Mathf.round(x) : x;
}
function wantLvl(i: i32): f32 {
  if (i >= count) return 0;
  if (sMode == 1) {
    const ranks = max(1, count >> 1), rank = (i + 1) >> 1;
    // its own level (0.5 = as Falloff has it) times its place in the fan
    return min<f32>(1.0, p(P_lvl1 + i - 1) * <f32>2.0 * clampf(<f32>1.0 - p(P_fall) * (<f32>0.6 + <f32>0.4 * <f32>rank / <f32>ranks), 0.0, 1.0));
  }
  return p(P_lvl1 + i - 1);
}
let cSmooth: f32 = 0.01;
const tPos = new StaticArray<f32>(NC);
const tLvl = new StaticArray<f32>(NC);
// every oscillator's pitch ratio and place in the stereo field, the same for all notes
const oRat = new StaticArray<f32>(NC * NU);
const oL = new StaticArray<f32>(NC * NU);
const oR = new StaticArray<f32>(NC * NU);
function updateSaws(): void {
  if (changed) {
    changed = false; settle = <i32>(<f32>14.0 * <f32>0.012 * sr / <f32>CTL) + 1;
    readSwitches();
    count = <i32>clampf(Mathf.round(p(P_count)), 1, <f32>NC);
    // never more than MAXOSC oscillators a note
    saws = min(<i32>clampf(Mathf.round(p(P_saws)), 1, 9), MAXOSC / count);
    tLvl[0] = p(P_mid);
    for (let i = 1; i < NC; i++) { tPos[i] = wantPos(i); tLvl[i] = wantLvl(i); }
  }
  if (settle == 0) return;
  settle--;
  const k: f32 = fresh || settle == 0 ? 1.0 : cSmooth;
  if (saws != sawsWas) {
    sawsWas = saws;
    const half = saws >> 1;
    for (let u = 0; u < saws; u++) {
      if (saws == 1) { uOff[u] = 0; uPan[u] = 0; continue; }
      const even = (saws & 1) == 0;
      const r = even ? (u >> 1) + 1 : (u + 1) >> 1;
      const x: f32 = saws == 7 || saws == 9 ? JP[u] : (even ? (<f32>r - <f32>0.5) / <f32>half : <f32>r / <f32>half) * (u & 1 ? <f32>-1.0 : <f32>1.0);
      uOff[u] = x;
      uPan[u] = u == 0 && !even ? 0 : (u & 1 ? <f32>-1.0 : <f32>1.0) * (r & 1 ? <f32>1.0 : <f32>-1.0) * (<f32>0.45 + <f32>0.55 * <f32>r / <f32>max(1, half));
    }
  }
  const d = p(P_inner);
  inner += (d * d * d * <f32>1.0 - inner) * k;
  let sum: f32 = 0; let top: f32 = 0.001;
  const width = p(P_width);
  for (let i = 0; i < NC; i++) {
    cOld[i] = cLvl[i];
    const l: f32 = tLvl[i];
    if (i > 0) { const w = tPos[i]; if (cLvl[i] < 0.0005) cPos[i] = w; else cPos[i] += (w - cPos[i]) * k; }
    cLvl[i] += (l - cLvl[i]) * k;
    if (l == 0 && cLvl[i] < 0.0004) cLvl[i] = 0;
    const rank = (i + 1) >> 1;
    const pan: f32 = i == 0 ? 0 : (i & 1 ? <f32>-1.0 : <f32>1.0) * (rank & 1 ? <f32>1.0 : <f32>-1.0) * (<f32>0.4 + <f32>0.6 * <f32>rank / <f32>max(1, count >> 1));
    cPan[i] = pan * width;
    sum += cLvl[i] * cLvl[i]; top = max(top, cLvl[i]);
  }
  norm = <f32>0.30 / Mathf.sqrt(<f32>0.35 + sum / (top * top)) / Mathf.sqrt(<f32>saws);
  if (settle == 0) for (let i = 0; i < NC; i++) cOld[i] = cLvl[i];
  for (let c = 0; c < NC; c++) if (cLvl[c] > 0 || cOld[c] > 0) ratios(c);
  fresh = false;
}
function ratios(c: i32): void {
  const width = p(P_width);
  for (let u = 0; u < saws; u++) {
    const q = c * NU + u;
    oRat[q] = Mathf.exp((cPos[c] + uOff[u] * inner + dCt[c]) * RATIO_LN);
    const pan: f32 = clampf(cPan[c] * (saws > 1 ? <f32>0.65 : <f32>1.0) + uPan[u] * width * (c == 0 ? <f32>0.8 : <f32>0.5), -1.0, 1.0);
    oL[q] = Mathf.sqrt(<f32>0.5 * (<f32>1.0 - pan)); oR[q] = Mathf.sqrt(<f32>0.5 * (<f32>1.0 + pan));
  }
}

function startVoice(v: i32, id: i32, pitch: f32, vel: f32, end: f64, from: f32): void {
  const silent = !vOn[v] || vEnv[v] < 0.001;
  vId[v] = id; vNote[v] = pitch; vPitch[v] = from; vVel[v] = vel; vGate[v] = 1; vAge[v] = ++ageCount; vEnd[v] = end;
  vStage[v] = 0; vFstage[v] = 0; vDive[v] = 1;
  layerStart(v, silent);
  if (silent) {
    vEnv[v] = 0; vFenv[v] = 0; vGain[v] = 0;
    const free: f32 = <f32>1.0 - p(P_punch);
    for (let i = v * NC * NU; i < (v + 1) * NC * NU; i++) phase[i] = <u32>(<i64>(rnd() * free * <f32>2147483000.0)) + 0x80000000;
    vSub[v] = 0;
    clearFilters(v);
  }
  vOn[v] = 1;
}
function pickVoice(): i32 {
  let best = 0; let score: f32 = 1e30;
  for (let v = 0; v < NV; v++) {
    if (!vOn[v]) return v;
    const s: f32 = (vGate[v] ? <f32>10.0 : <f32>0.0) + vEnv[v] + <f32>(vAge[v] - ageCount) * <f32>0.001;
    if (s < score) { score = s; best = v; }
  }
  return best;
}
function glideFrom(pitch: f32): f32 { const f: f32 = p(P_glide) > 0.001 ? lastPitch : pitch; lastPitch = pitch; return f; }

export function noteOn(id: i32, freq: f32, vel: f32): void {
  if (id == 0 && vel > 1.0) { command(<i32>vel); return; }      // see tune.ts
  unpack(false);
  const pitch: f32 = <f32>69.0 + <f32>12.0 * Mathf.log2(max<f32>(freq, 1.0) / <f32>440.0);
  readSwitches();
  if (keysDown == 0 && !dropBusy()) freeBeat = 0;
  keysDown++;
  display[0] = pitch;
  if (sPlay == 0) {
    for (let v = 0; v < NV; v++) if (vOn[v] && vId[v] == id && vGate[v]) vGate[v] = 0;
    startVoice(pickVoice(), id, pitch, vel, -1, glideFrom(pitch));
    return;
  }
  if (heldN < 32) { heldId[heldN] = id; heldVel[heldN] = vel; heldN++; }
  for (let v = 0; v < NV; v++) if (vOn[v] && vEnd[v] < 0) {
    if (sPlay == 2 && vGate[v] && heldN > 1) { vId[v] = id; vNote[v] = pitch; lastPitch = pitch; return; }
    startVoice(v, id, pitch, vel, -1, p(P_glide) > 0.001 ? vPitch[v] : pitch); lastPitch = pitch; return;
  }
  startVoice(pickVoice(), id, pitch, vel, -1, glideFrom(pitch));
}
export function noteOff(id: i32): void {
  if (keysDown > 0) keysDown--;
  if (heldN > 0) {
    let k = -1;
    for (let i = 0; i < heldN; i++) if (heldId[i] == id) { k = i; break; }
    if (k >= 0) {
      for (let i = k; i < heldN - 1; i++) { heldId[i] = heldId[i + 1]; heldVel[i] = heldVel[i + 1]; }
      heldN--;
      if (heldN > 0 && sPlay > 0) {
        const back = heldId[heldN - 1];
        for (let v = 0; v < NV; v++) if (vOn[v] && vGate[v] && vId[v] == id && vEnd[v] < 0) { vId[v] = back; vNote[v] = <f32>back; lastPitch = <f32>back; display[0] = <f32>back; }
        return;
      }
    }
  }
  for (let v = 0; v < NV; v++) if (vOn[v] && vId[v] == id && vEnd[v] < 0) vGate[v] = 0;
}
export function controlChange(num: i32, value: f32): void {
  if (num == 128) bendTo = value * <f32>2.0;
  else if (num == 1) wheelTo = value;
  else if (num == 121) { bendTo = 0; wheelTo = 0; }
}

// ---- time ------------------------------------------------------------------------
let hostPlaying: bool = false; let hostPpq: f64 = 0; let hostBpm: f32 = 0; let freeBeat: f64 = 0;
export function transport(playing: i32, ppq: f64, bpm: f32): void { hostPlaying = playing != 0; hostPpq = ppq; if (bpm > 0) hostBpm = bpm; }

@inline function envTime(x: f32): f32 { return <f32>0.001 + x * x * x * <f32>8.0; }
@inline function coef(t: f32): f32 { return <f32>1.0 - Mathf.exp(-<f32>CTL * isr / t); }

const vl = new StaticArray<f32>(CTL);
const vr = new StaticArray<f32>(CTL);
const mixL = new StaticArray<f32>(CTL);
const mixR = new StaticArray<f32>(CTL);
const RATIO_LN: f32 = 0.05776226505;     // ln 2 / 12

function renderVoice(v: i32, n: i32, aA: f32, aD: f32, aS: f32, aR: f32, fA: f32, fD: f32, fS: f32, gl: f32, sub: f32, noise: f32): void {
  // envelopes
  let e = vEnv[v]; let f = vFenv[v];
  if (!vGate[v]) { e -= e * aR; f -= f * aR; if (e < 0.0002) { vOn[v] = 0; vEnv[v] = 0; return; } }
  else {
    if (vStage[v] == 0) { e += aA; if (e >= 1.0) { e = 1.0; vStage[v] = 1; } } else e += (aS - e) * aD;
    if (vFstage[v] == 0) { f += fA; if (f >= 1.0) { f = 1.0; vFstage[v] = 1; } } else f += (fS - f) * fD;
  }
  vEnv[v] = e; vFenv[v] = f;
  vPitch[v] += (vNote[v] - vPitch[v]) * gl;
  const pitch: f32 = vPitch[v] + bend + <f32>(sOct * 12) + buildB * buildB * BPIT[<i32>Mathf.round(p(P_bpitch))] + tape + screamSt + p(P_dive) * vDive[v]; vDive[v] *= diveK;
  const f0: f32 = <f32>440.0 * Mathf.exp((pitch - <f32>69.0) * RATIO_LN);
  const inc0: f32 = f0 * isr;
  for (let i = 0; i < n; i++) { vl[i] = 0; vr[i] = 0; }

  const g0: f32 = vGain[v]; const g1: f32 = e * (<f32>0.35 + <f32>0.65 * vVel[v]);
  vGain[v] = g1;
  const inv: f32 = <f32>1.0 / <f32>n;
  for (let c = 0; c < NC; c++) {
    if (cLvl[c] <= 0 && cOld[c] <= 0) continue;
    const lv: f32 = cLvl[c] * dLv[c], lo: f32 = cOld[c] * dLv[c];
    const w = cWave[c];
    let m = 0;
    for (let u = 0; u < saws; u++) {
      const at = (v * NC + c) * NU + u;
      const q0 = c * NU + u; const inc: f32 = inc0 * unchecked(oRat[q0]);
      if (inc >= 0.49) continue;
      const gl_ = unchecked(oL[q0]), gr_ = unchecked(oR[q0]);
      let a: f32 = lo * g0 * norm; const da: f32 = (lv * g1 * norm - a) * inv;
      let ph = phase[at]; const dp: u32 = <u32>(<f64>inc * 4294967296.0);
      if (w == 5) {
        for (let i = 0; i < n; i++) {                    // the digital saw of 1996: no band-limiting at all
          const s: f32 = <f32>(<i32>(ph ^ 0x80000000)) * <f32>4.656612873e-10 * a;
          unchecked(vl[i] += s * gl_); unchecked(vr[i] += s * gr_); a += da; ph += dp;
        }
      } else {
        const need: f32 = <f32>0.49 / inc;
        { while (m > 0 && mipH[m - 1] <= need) m--; while (m < NM - 1 && mipH[m] > need) m++; }
        const base = changetype<usize>(tab) + (<usize>((w * NM + m) * (TL + 1)) << 2);
        for (let i = 0; i < n; i++) {
          const q = base + (<usize>(ph >> 20) << 2);
          const s0 = load<f32>(q);
          const s: f32 = (s0 + (load<f32>(q, 4) - s0) * (<f32>(ph & 0xFFFFF) * <f32>9.5367431640625e-7)) * a;
          unchecked(vl[i] += s * gl_); unchecked(vr[i] += s * gr_); a += da; ph += dp;
        }
      }
      phase[at] = ph;
    }
  }
  if (sub > 0.0 || noise > 0.0) {
    let ph = vSub[v]; const dp: u32 = <u32>(<f64>inc0 * 0.5 * 4294967296.0);
    let g: f32 = g0; const dg: f32 = (g1 - g0) * inv;
    const base = changetype<usize>(tab) + (<usize>(4 * NM * (TL + 1)) << 2);
    for (let i = 0; i < n; i++) {
      const s: f32 = load<f32>(base + (<usize>(ph >> 20) << 2)) * sub * g * <f32>0.45;
      const k: f32 = noise * g * <f32>0.16;
      vl[i] += s + rnd() * k; vr[i] += s + rnd() * k; g += dg; ph += dp;
    }
    vSub[v] = ph;
  }
  voiceFilters(v, n, f, pitch);
  layer(v, n, pitch, g0, g1);
  for (let i = 0; i < n; i++) { mixL[i] += vl[i]; mixR[i] += vr[i]; }
}

export function init(sampleRate: f32, maxFrames: i32, numChannels: i32): void {
  sr = sampleRate > 0 ? sampleRate : 48000; isr = <f32>1.0 / sr; stride = maxFrames > 0 ? min(maxFrames, MAXF) : MAXF;
  if (!tablesDone) setDefaults();
  unpack(true);
  buildTables();
  cSmooth = <f32>1.0 - Mathf.exp(-<f32>CTL * isr / <f32>0.012);
  for (let v = 0; v < NV; v++) { vOn[v] = 0; vGate[v] = 0; vEnv[v] = 0; clearFilters(v); }
  heldN = 0; keysDown = 0; fresh = true; sawsWas = 0; bend = 0; bendTo = 0; wheel = 0; wheelTo = 0; hostPlaying = false;
  for (let i = 0; i < NC; i++) cLvl[i] = 0;
  initFx(); tuneStop(); dropReset(); finishReset(); driftReset();
  display[0] = -1;
}

export function process(frames: i32): void {
  unpack(false);
  const aA: f32 = <f32>CTL * isr / envTime(p(P_a)), aD = coef(envTime(p(P_d)) * <f32>0.35), aR = coef(envTime(p(P_r)) * <f32>0.25), aS = p(P_s);
  const fA: f32 = <f32>CTL * isr / envTime(p(P_fa)), fD = coef(envTime(p(P_fd)) * <f32>0.35), fS = p(P_fs);
  const gt = p(P_glide); const gl: f32 = gt > 0.001 ? coef(gt * gt * <f32>0.5 + <f32>0.002) : 1.0;
  const lr = p(P_lrate); const lrate: f32 = <f32>0.05 * Mathf.pow(400.0, lr);
  for (let at = 0; at < frames;) {
    const n = min(CTL, frames - at);
    // a shorter last slice moves the envelopes a hair faster: hosts split blocks at events only
    const bpm: f32 = tunePlaying ? tuneBpm : hostBpm > 0 ? hostBpm : params[63] > 0 ? params[63] : 138.0;
    const step: f64 = <f64>bpm / 60.0 / <f64>sr * <f64>n;
    let beat: f64;
    if (tunePlaying) { beat = tunePos / 48.0; tuneAdvance(step * 48.0); }
    else if (hostPlaying) { beat = hostPpq; hostPpq += step; }
    else { beat = freeBeat; freeBeat += step; }
    updateSaws();
    driftStep(n); layerSetup(n);
    bend += (bendTo - bend) * cSmooth; wheel += (wheelTo - wheel) * cSmooth;
    dropStep(beat, n);
    wobble(beat, n, lrate);
    diveK = Mathf.exp(-<f32>n * isr / (<f32>0.0125 * <f32>(1 << <i32>Mathf.round(p(P_divet)))));
    filterSetup();
    for (let i = 0; i < CTL; i++) { mixL[i] = 0; mixR[i] = 0; }
    let on = 0; let env: f32 = 0;
    for (let v = 0; v < NV; v++) if (vOn[v]) { on++; renderVoice(v, n, aA, aD, aS, aR, fA, fD, fS, gl, min<f32>(1.0, p(P_sub) + dub * <f32>0.5), p(P_noise)); env = max(env, vEnv[v]); }
    effects(n, beat, bpm);
    for (let i = 0; i < n; i++) { unchecked(outBuf[at + i] = mixL[i]); unchecked(outBuf[stride + at + i] = mixR[i]); }
    display[9] = seqShow; display[10] = env; display[3] = <f32>(beat % 8.0);
    at += n;
  }
  display[1] = tunePlaying ? <f32>(tuneId + 1) : 0;
  display[2] = tunePlaying && tuneLen > 0 ? <f32>(tunePos / tuneLen) : 0;
  display[11] = <f32>userN;
}
