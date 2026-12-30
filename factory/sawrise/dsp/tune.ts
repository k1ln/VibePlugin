// ---- the tune player -------------------------------------------------------------
// The host only lets keys 0-127 through to the engine, so the panel talks to the player with
// key 0 and a "velocity" above 1, a whole number no keyboard can send: op (2 bits) << 21 | value (21 bits), plus 2.
//   op 0  command: kind (5 bits) << 16 | argument (16 bits)     op 1  start of the next note (ticks)
//   op 2  the note: key (7) << 14 | velocity 0-15 (4) << 10 | length in 4 ticks (10)
const USERMAX: i32 = 8000;
const uT = new StaticArray<i32>(USERMAX); const uL = new StaticArray<i32>(USERMAX); const uK = new StaticArray<i32>(USERMAX);
let userN: i32 = 0; let userT: i32 = 0; let userLen: f64 = 0; let userBpm: f32 = 138;
let tunePlaying: bool = false; let tuneId: i32 = 0; let tunePos: f64 = 0; let tuneLen: f64 = 0; let tuneBpm: f32 = 138; let tuneNext: i32 = 0; let tuneLoop: bool = true; let tuneMask: i32 = 15;
let lenHi: i32 = 0;

function tuneStop(): void { tunePlaying = false; for (let v = 0; v < NV; v++) if (vEnd[v] >= 0) vGate[v] = 0; }
function tuneStart(id: i32): void {
  tuneStop(); tuneId = id;
  if (id < NTUNES) { tuneBpm = <f32>TBPM[id]; tuneLen = <f64>TLEN[id]; } else { if (userN == 0) return; tuneBpm = userBpm; tuneLen = userLen; }
  tunePos = 0; tuneNext = 0; tunePlaying = true; drumAt = -1; autoOn = false; wobTo = 0; drumTo = 0; winTo = 0;
}
function command(raw: i32): void {
  const x = raw - 2; const op = x >> 21, v = x & 0x1FFFFF;
  if (op == 1) { userT = v; return; }
  if (op == 2) { if (userN < USERMAX) { uT[userN] = userT; uK[userN] = v >> 10; uL[userN] = max(4, (v & 1023) * 4); userN++; } return; }
  const kind = v >> 16, a = v & 0xFFFF;
  if (kind == 0) tuneStop();
  else if (kind == 1) tuneStart(a);
  else if (kind == 2) { if (tuneId >= NTUNES) tuneStop(); userN = 0; }
  else if (kind == 3) { userBpm = <f32>a * <f32>0.01; if (tunePlaying && tuneId >= NTUNES) tuneBpm = userBpm; }
  else if (kind == 7) { askBars = max(1, a & 255); autoWob = (a & 256) != 0; autoDrum = (a & 512) != 0; }
  else if (kind == 8) { askDrop = true; if (a != 0) { askGo = true; autoWob = (a & 256) != 0; autoDrum = (a & 512) != 0; } }
  else if (kind == 9) askStop = true;
  else if (kind == 4) userLen = <f64>a * 48.0;             // quarters
  else if (kind == 5) tuneLoop = a != 0;
  else if (kind == 6) { tuneMask = a; for (let i = 0; i < NV; i++) if (vEnd[i] >= 0 && vId[i] <= -10 && !((a >> (-10 - vId[i])) & 1)) vGate[i] = 0; }
}
function tuneAdvance(step: f64): void {
  // end the notes that are over
  for (let v = 0; v < NV; v++) if (vOn[v] && vGate[v] && vEnd[v] >= 0 && tunePos >= vEnd[v]) vGate[v] = 0;
  const user = tuneId >= NTUNES; const first = user ? 0 : TFIRST[tuneId], total = user ? userN : TFIRST[tuneId + 1] - first;
  while (tuneNext < total) {
    const j = first + tuneNext; const t = user ? uT[j] : TT[j]; if (<f64>t > tunePos) break;
    const len = user ? uL[j] : TL_[j], kv = user ? uK[j] : TK[j];       // key << 4 | velocity
    const part = user ? 0 : TP[j]; tuneNext++;
    if (!((tuneMask >> part) & 1)) continue;
    const pitch = <f32>(kv >> 4);
    if (part == 0) display[0] = pitch;
    startVoice(pickVoice(), -10 - part, pitch, <f32>(kv & 15) / <f32>15.0, <f64>(t + len), pitch);
  }
  const before = tunePos; tunePos += step;
  if (!user && (tuneMask & 8)) drums(before);
  if (tunePos >= tuneLen) {
    if (tuneLoop) { tunePos -= tuneLen; tuneNext = 0; for (let v = 0; v < NV; v++) if (vEnd[v] >= 0) vGate[v] = 0;  }
    else tuneStop();
  }
}
// ---- plain drums under the built-in tunes: four to the floor, or half-time after a drop -----------
let subG: f32 = 1;
const DVOL: StaticArray<f32> = [0.4, 0.7, 1.0, 1.35]; const BLEN: StaticArray<f32> = [7.0, 3.2, 1.5, 0.8, 0.35];
const kickBuf = new StaticArray<f32>(CTL);
let subT: f32 = 9; let kickT: f32 = 9; let kickPh: f32 = 0; let hatE: f32 = 0; let hatZ: f32 = 0; let drumAt: i32 = -1; let snT: f32 = 9; let snV: f32 = 0; let crZ: f32 = 0;
function kick(): void { kickT = 0; kickPh = 0; }
let snP: f32 = 1;
function snare(v: f32): void { snT = 0; snV = v; snP = 1; }
function drums(pos: f64): void {
  const bar = <i32>Math.floor(pos / 192.0), half = THALF[tuneId] != 0;
  if (half && bar >= TB1[tuneId]) { if (!hushAll && !(dropK == 6 && screamAt >= 0)) hits(pos - <f64>TB1[tuneId] * 192.0, BEATOF[dropK]); } else hits(pos, half && bar >= TB0[tuneId] ? 1 : 0);
}
let rolled: f64 = -1;
// the roll of the build-up. Light speed ends in 256ths, where the hits melt into a tone; the snare is tuned up on the way
function roll(pos: f64): void {
  const mode = <i32>Mathf.round(p(P_broll)), b = buildB; if (gap || mode == 5) return;
  let step: f64 = 48.0;      // ticks, 48 to a quarter
  if (mode == 0) step = b < 0.15 ? 48.0 : b < 0.35 ? 24.0 : b < 0.52 ? 12.0 : b < 0.66 ? 6.0 : b < 0.78 ? 3.0 : b < 0.9 ? 1.5 : 0.75;
  else if (mode == 1) step = b < 0.25 ? 48.0 : b < 0.5 ? 24.0 : b < 0.75 ? 12.0 : 6.0;
  else if (mode == 2) step = 24.0; else if (mode == 3) step = b < 0.5 ? 16.0 : b < 0.8 ? 8.0 : 4.0;
  else step = b < 0.35 ? 48.0 : b < 0.6 ? 24.0 : b < 0.8 ? 12.0 : 6.0;
  const at = Math.floor(pos / step) * step; if (at < rolled - 1.0) rolled = -1; if (at <= rolled + 0.01) return; rolled = at;
  if (mode == 4 && b < 0.6) { kick(); return; }
  snare((<f32>0.25 + b * <f32>0.55) * (step < 2.0 ? <f32>0.75 : <f32>1.0)); snP = <f32>1.0 + b * b * <f32>1.2;
}
function hits(pos: f64, kind: i32): void {
  if (kind == 1) { roll(pos); return; }
  const h = <i32>Math.floor(pos / 6.0); if (h == drumAt) return; drumAt = h;       // 32nds
  const s = h & 31, bar = (h >> 5) & 7;
  if (kind == 2) {                                                                  // half time, two bars that answer each other, a fill in the eighth
    if (s == 0 || (bar & 1 ? s == 10 || s == 26 : s == 22)) kick();
    if (s == 16) snare(1.0); else if (bar & 1 && s == 30) snare(0.3); else if (bar == 7 && s > 23 && s % 2 == 0) snare(<f32>0.02 * <f32>s);
    if (s % 4 == 0) hatE = s % 8 == 4 ? 1.0 : 0.5; else if ((bar & 3) == 3 && s > 16) hatE = 0.4;
    return;
  }
  if (kind == 3) {                                                                  // two-step, ghost notes, a busier second bar
    if (s == 0 || s == 20 || (bar & 1 && s == 6)) kick(); if (s == 8 || s == 24) snare(1.0); else if (s == 14 || (bar & 1 && s == 18) || (bar == 7 && s > 26)) snare(0.28);
    if (s % 4 == 0) hatE = s % 8 == 4 ? 1.0 : 0.55; return;
  }
  if (kind == 4) {                                                                  // every kick brings the 808 with it
    if (s == 0 || s == 12 || (bar & 1 && s == 22)) { kick(); boom(); } if (s == 16) snare(1.0); else if (bar == 7 && s > 23 && s % 2 == 0) snare(0.5);
    if (bar & 1 && s >= 24) hatE = <f32>0.35 + <f32>(s - 24) * <f32>0.07; else if ((bar & 3) == 2 && s >= 8 && s < 16) hatE = 0.6; else if (s % 4 == 0) hatE = s % 8 == 0 ? 0.9 : 0.5; return;
  }
  if (s % 8 == 0) kick(); if (s % 8 == 4) hatE = 1;
}
function kickRender(n: i32): void {
  if (kickT > 0.5 && hatE < 0.001 && snT > 0.4 && dropT > 3.5 && subT > 3.5) { for (let i = 0; i < n; i++) kickBuf[i] = 0; if (dropT < 9) dropT = 9; return; }
  const hd: f32 = Mathf.exp(-isr / <f32>0.028), dv: f32 = DVOL[<i32>Mathf.round(p(P_drumv))], subK: f32 = <f32>1.0 - Mathf.exp(-isr / (subOff ? <f32>0.03 : <f32>0.0005)), bl: f32 = BLEN[<i32>Mathf.round(p(P_booml))];
  for (let i = 0; i < n; i++) {
    let y: f32 = 0; const w = rnd();
    if (kickT < 0.5) {
      kickPh += (<f32>48.0 + <f32>170.0 * Mathf.exp(-kickT * <f32>38.0) + <f32>900.0 * Mathf.exp(-kickT * <f32>400.0)) * isr;
      y = sat(Mathf.sin(TAU * kickPh) * Mathf.exp(-kickT * <f32>7.0) * <f32>1.8) * min<f32>(1.0, kickT * <f32>2000.0) * min<f32>(1.0, (<f32>0.5 - kickT) * <f32>50.0) * <f32>0.85;
      kickT += isr;
    }
    if (snT < 0.4) {
      const e: f32 = min<f32>(1.0, snT * <f32>3000.0) * min<f32>(1.0, (<f32>0.4 - snT) * <f32>40.0) * snV;
      y += (Mathf.sin(TAU * (<f32>185.0 * snP * snT + <f32>2.2 * (<f32>1.0 - Mathf.exp(-snT * <f32>60.0)))) * Mathf.exp(-snT * <f32>24.0) * <f32>0.55 + (w - hatZ * <f32>0.5) * Mathf.exp(-snT * <f32>13.0) * <f32>0.3) * e;
      snT += isr;
    }
    hatE *= hd; y += (w - hatZ) * hatE * <f32>0.09; hatZ = w; y *= dv;
    if (dropT < 3.5) {
      const e: f32 = min<f32>(1.0, dropT * <f32>600.0) * min<f32>(1.0, (<f32>3.5 - dropT) * <f32>4.0);
      crZ += (w - crZ) * <f32>0.35;
      y += (w - crZ) * Mathf.exp(-dropT * <f32>2.6) * (dropK == 6 ? <f32>0.0 : <f32>0.2) * e;
      dropT += isr;
    }
    subG += ((subOff ? <f32>0.0 : <f32>1.0) - subG) * subK;
    if (subT < 3.5) {
      dropPh += (boomHz + <f32>140.0 * Mathf.exp(-subT * <f32>8.0)) * isr; if (dropPh >= 1.0) dropPh -= 1.0;
      y += sat(Mathf.sin(TAU * dropPh) * Mathf.exp(-subT * bl) * subG * <f32>1.6) * <f32>0.8 * min<f32>(1.0, subT * <f32>600.0) * min<f32>(1.0, (<f32>3.5 - subT) * <f32>4.0);
      subT += isr;
    }
    kickBuf[i] = y;
  }
}
