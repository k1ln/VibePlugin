// ---- wobble, build-up, drop ----------------------------------------------------------
// Build-up is one control from 0 to 1, so the DAW can draw it: pitch and noise rise, the lows leave, a stutter gets
// faster. Falling back to 0 from above a half is the drop: a sub that dives, and a crash. The panel's button (and a tune)
// runs the whole thing in time: build-up, half a beat of silence, drop, then eight bars of wobble if asked for.
let buildB: f32 = 0; let armed: bool = false; let gap: bool = false; let wobOn: bool = false;
let autoOn: bool = false; let autoFrom: f64 = 0; let autoTo: f64 = 0; let autoWob: bool = false; let wobFrom: f64 = 0; let wobTo: f64 = 0; let askBars: i32 = 0; let askDrop: bool = false;
let dub: f32 = 0;      // dubstep mode, 0 = off: it adds to whatever sound is loaded
// the kinds: 0 dubstep, 1 trance (four to the floor, a deep pump in place of the wobble), 2 drum & bass, 3 trap (808s and hat rolls),
// 4 tape stop (the last beat winds down), 5 fake-out (two beats, silence, then the real one),
// 6 scream (no boom: the sound opens its mouth while it builds, screams for four beats and falls back into the beat)
let dropK: i32 = 0; let tape: f32 = 0; let tapeV: f32 = 1; let pumpX: f32 = 0; let again: bool = false; let hushAll: bool = false;
const BEATOF: StaticArray<i32> = [2, 0, 3, 4, 2, 2, 2, 2];
// 7 waves: eight steps set on the panel come round and round
const BARSOF: StaticArray<f64> = [16.0, 32.0, 64.0, 128.0, 1e12];
const UP: StaticArray<f32> = [7.0, 12.0, 19.0, 24.0];
let seqAt: i32 = -1; let seqShow: f32 = -1; let hushTo: f32 = 1; let growlNow: bool = false; let chopNow: bool = false; let wobNow: bool = false; let winTo: f64 = 0; let screamLen: f64 = 4; let askGo: bool = false; let askStop: bool = false; let boomHz: f32 = 33; let subOff: bool = false; let hardOn: f32 = 0;
@inline function stepOf(i: i32): i32 { return <i32>Mathf.round(p(P_step1 + i)); }
// the boom sits on the lowest note held, or on the key chosen, always between 31 and 62 Hz
function boom(): void {
  subT = 0; dropPh = 0; const k = <i32>Mathf.round(p(P_boomk)); let m: f32 = 200;
  if (k > 0) m = <f32>(k + 23); else for (let v = 0; v < NV; v++) if (vOn[v] && vGate[v]) m = min<f32>(m, vPitch[v]);
  if (m > 199) { boomHz = 33; return; }
  boomHz = <f32>440.0 * Mathf.exp((m - <f32>69.0) * RATIO_LN); while (boomHz >= 62.0) boomHz *= <f32>0.5; while (boomHz < 31.0) boomHz *= 2.0;
}
function waves(beat: f64, rel: f64): void {
  const per: f64 = p(P_stepf) > 0.5 ? 2.0 : 1.0, pos = rel * per, abs = <i32>(<i64>Math.floor(pos) % 1048576), i = abs & 7, x: f32 = <f32>(pos - Math.floor(pos)), kind = stepOf(i);
  if (abs != seqAt) {
    if (kind == 1) { boom(); subOff = false; } else subOff = p(P_booml) < 3.5;      // a boom makes room for the next step if (abs > 0 && abs % 32 == 0) dropT = 0;
    if (kind == 3) { if (i == 0 || stepOf(i - 1) != 3 || seqAt < 0) { let run = 1; while (i + run < 8 && stepOf(i + run) == 3) run++; screamAt = beat; screamLen = <f64>run / per; } } else screamAt = -1;
    seqAt = abs;
  }
  seqShow = <f32>i; wobNow = wobNow && (kind == 0 || kind == 2);
  if (kind == 1) hushTo = 0.06; else if (kind == 2) growlNow = true; else if (kind == 4) chopNow = true; else if (kind == 5) tape = <f32>-30.0 * x * x; else if (kind == 6) { gap = true; hushAll = true; }
}
let scream: f32 = 0; let screamSt: f32 = 0; let screamAt: f64 = -1; let screamAsk: bool = false; let roughPh: f32 = 0; let vibPh: f32 = 0;
let autoDrum: bool = false; let drumTo: f64 = 0; let growlM: f32 = 0; let growlOn: f32 = 0;
let dropT: f32 = 9; let dropPh: f32 = 0;
const LLEN: StaticArray<f32> = [1.0, 4.0, 2.0, 1.0, 0.6666667, 0.5, 0.33333334, 0.25, 0.16666667, 0.125, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0];

function dropReset(): void { buildB = 0; armed = false; gap = false; wobOn = false; autoOn = false; wobTo = 0; drumTo = 0; growlOn = 0; dub = p(P_dubon) > 0.5 ? p(P_dub) : <f32>0.0; askBars = 0; askDrop = false; dropT = 9; subT = 9; pumpX = 0; again = false; scream = 0; screamSt = 0; screamAt = -1; screamAsk = false; lfoVol = 1; lfoDrive = 0; hush = 1; hushTo = 1; winTo = 0; seqAt = -1; seqShow = -1; subOff = false; hardOn = 0; askGo = false; askStop = false; }
function dropBusy(): bool { return winTo > 0 || autoOn || wobTo > 0 || drumTo > 0 || screamAt >= 0; }
function fire(): void { dropT = 0; dropPh = 0; if (dropK == 6) screamAsk = true; else boom(); armed = false; }
function open(beat: f64): void { const to = beat + BARSOF[<i32>Mathf.round(p(P_dropl))]; drumAt = -1; seqAt = -1; wobFrom = beat; winTo = to; if (autoDrum) drumTo = to; if (autoWob) wobTo = to; }
function dropStep(beat: f64, n: i32): void {
  let want: f32 = p(P_build); gap = false; wobOn = false; dropK = <i32>Mathf.round(p(P_dropk)); tape = 0; tapeV = 1; hushAll = false; let rel: f64 = -1, left: f64 = 99; wobNow = false; hushTo = 1; growlNow = false; chopNow = false; seqShow = -1;
  if (askBars > 0) { autoOn = true; wobTo = 0; drumTo = 0; winTo = 0; drumAt = -1; autoFrom = beat; autoTo = Math.ceil((beat + <f64>askBars * 4.0 - 1.0) / 4.0) * 4.0; askBars = 0; }
  if (askDrop) { askDrop = false; if (autoOn) autoTo = beat; else { fire(); if (askGo) open(beat); } askGo = false; }
  if (askStop) { askStop = false; autoOn = false; wobTo = 0; drumTo = 0; winTo = 0; screamAt = -1; subT = 9; armed = false; }
  if (autoOn) {
    if (beat < autoFrom) autoOn = false;                       // the song jumped
    else if (beat >= autoTo) { autoOn = false; armed = true; want = 0; open(beat); }
    else { want = max<f32>(want, <f32>((beat - autoFrom) / (autoTo - autoFrom))); left = autoTo - beat; }
  }
  if (winTo > 0 && (beat < wobFrom || beat >= winTo)) winTo = 0;
  if (wobTo > 0) { if (beat >= wobFrom && beat < wobTo) wobNow = true; else wobTo = 0; }
  if (drumTo > 0 && (beat < wobFrom || beat >= drumTo)) drumTo = 0;
  if (!tunePlaying && autoDrum) { if (autoOn && autoTo - beat >= (dropK == 4 || dropK == 6 ? 0.0 : BGAP[<i32>Mathf.round(p(P_bgap))])) hits(beat * 48.0 - Math.floor(autoFrom / 4.0) * 192.0, 1); else if (drumTo > 0) { if (!(dropK == 7 && stepOf(<i32>(<i64>Math.floor((beat - wobFrom) * (p(P_stepf) > 0.5 ? 2.0 : 1.0)) & 7)) == 6) && !(dropK == 6 && beat - wobFrom < 4.0) && !(dropK == 5 && beat - wobFrom >= 2.0 && beat - wobFrom < 4.0)) hits((beat - wobFrom) * 48.0, BEATOF[dropK]); } }
  if (winTo > 0) rel = beat - wobFrom;
  if (tunePlaying && tuneId < NTUNES && TB1[tuneId] > 0) {
    const bar = beat * 0.25, a = <f64>TB0[tuneId], b = <f64>TB1[tuneId];
    if (bar >= a && bar < b) { want = max<f32>(want, <f32>((bar - a) / (b - a))); left = (b - bar) * 4.0; } else if (bar >= b) { wobNow = true; rel = (bar - b) * 4.0; }
  }
  if (dropK == 4) { if (left < 1.0) { const x: f32 = <f32>(1.0 - left); tape = <f32>-42.0 * x * x; tapeV = min<f32>(1.0, <f32>left * <f32>2.0); } }
  else gap = left < BGAP[<i32>Mathf.round(p(P_bgap))] && dropK != 6;
  if (dropK == 5 && rel >= 0) { if (rel < 2.0) again = true; else if (rel < 4.0) { gap = true; hushAll = true; } else if (again) { again = false; fire(); } }
  if (rel >= 0) seqShow = 8;
  if (dropK == 7 && rel >= 0) waves(beat, rel); else { if (seqAt >= 0) subOff = false; seqAt = -1; }
  wobOn = wobNow && dropK != 1; pumpX += ((wobNow && dropK == 1 ? <f32>0.85 : <f32>0.0) - pumpX) * cSmooth;
  if (want > 0.5) armed = true; else if (armed && want < 0.1) fire();
  if (screamAsk) { screamAsk = false; screamLen = 4; screamAt = beat; }
  let sc: f32 = dropK == 6 ? buildB * buildB * <f32>0.55 : 0.0, st: f32 = 0;
  if (screamAt >= 0) {
    const x: f32 = <f32>((beat - screamAt) / screamLen * 4.0);
    if (x < 0 || x >= 4.0) screamAt = -1;
    else { const fall: f32 = x > 3.0 ? x - <f32>3.0 : 0.0; sc = <f32>1.0 - fall * fall; vibPh += <f32>6.8 * isr * <f32>n; if (vibPh >= 1.0) vibPh -= 1.0; st = (UP[<i32>Mathf.round(p(P_screamh))] + <f32>0.7 * Mathf.sin(TAU * vibPh) + x * <f32>0.25) * (<f32>1.0 - fall * fall); }
  }
  scream += (sc - scream) * cSmooth; screamSt += (st - screamSt) * min<f32>(1.0, <f32>n * isr / <f32>0.02); if (scream < 0.0005) scream = 0;
  const sh = <i32>Mathf.round(p(P_bcurve)), bw: f32 = sh == 1 ? want * want : sh == 2 ? Mathf.sqrt(max<f32>(want, 0.0)) : want;
  buildB += (bw - buildB) * (want < buildB ? min<f32>(1.0, <f32>n * isr / <f32>0.03) : cSmooth); if (buildB < 0.0001) buildB = 0;
  display[12] = want; display[13] = dropT; display[14] = lfo; display[15] = wobOn ? 1.0 : 0.0;
}
function wobble(beat: f64, n: i32, rate: f32): void {
  // after a drop a sound that wobbles in time keeps its own wobble; any other gets the plain one
  const own = !wobOn || dub > 0.2 || p(P_lsync) > 0.5;
  dub += ((p(P_dubon) > 0.5 ? p(P_dub) : <f32>0.0) - dub) * cSmooth; if (dub < 0.0005) dub = 0;
  const free = p(P_lsync) < 0.5; const sync = own && !(free && dub > 0) ? <i32>Mathf.round(p(P_lsync)) : dropK == 2 ? 5 : dropK == 3 ? 6 : 10, shape = own ? <i32>Mathf.round(p(P_lshape)) : 0, dest = growlNow ? 4 : own && !(wobOn && p(P_ldest) < 0.5) ? <i32>Mathf.round(p(P_ldest)) : 5;
  const depth: f32 = growlNow ? max<f32>(p(P_ldepth), 0.95) : own ? max<f32>(max<f32>(p(P_ldepth), dub), wobOn && p(P_ldepth) < 0.3 ? <f32>0.85 : <f32>0.0) : 0.85;
  let cycle: f64 = 0, held = false;
  if (sync == 0) { lfoPh += rate * isr * <f32>n; if (lfoPh >= 1.0) { lfoPh -= 1.0; lfoN++; } cycle = <f64>lfoN; }
  else {
    const b0 = Math.floor(beat), k = <i32>b0 & 7, many = sync == 16 ? OWN[<i32>Mathf.round(p(P_beat1 + k))] : sync >= 10 ? DUB[(sync - 10) * 8 + k] : 0; held = sync == 16 && many == 0;
    const q = sync >= 10 ? (beat - b0) * <f64>many : beat / <f64>LLEN[sync];
    cycle = Math.floor(q); lfoPh = <f32>(q - cycle); cycle += sync >= 10 ? b0 * 12.0 : 0.0;
  }
  if (held) lfo = 1;
  else if (shape == 0) lfo = sync == 0 ? Mathf.sin(TAU * lfoPh) : -Mathf.cos(TAU * lfoPh);      // in time: closed on the beat, opens between
  else if (shape == 1) lfo = <f32>1.0 - <f32>4.0 * Mathf.abs(lfoPh - <f32>0.5);
  else if (shape == 2) lfo = <f32>1.0 - <f32>2.0 * lfoPh;
  else if (shape == 3) lfo = <f32>2.0 * lfoPh - <f32>1.0;
  else if (shape == 4) lfo = lfoPh < 0.5 ? 1.0 : -1.0;
  else if (shape == 6) lfo = <f32>2.0 * Mathf.exp(<f32>-4.5 * lfoPh) * min<f32>(1.0, lfoPh * <f32>16.0) - <f32>1.0;
  else { let h = <u32>(<i32>cycle) * 2654435761; h ^= h >> 15; h *= 2246822519; h ^= h >> 13; lfo = <f32>(<i32>h) * <f32>4.656612873e-10; }
  // a bright sound has to close further before a wobble is heard: its middle comes down with the depth
  lfoCut = dest == 1 ? 0.0 : lfo * depth * (dest >= 4 ? <f32>1.6 : <f32>3.0) - (sync == 0 || dest >= 4 ? <f32>0.0 : max<f32>(0.0, p(P_f1cut) - <f32>0.55) * <f32>13.0 * depth);
  if (dest == 5) lfoCut += depth * <f32>1.5;
  hardOn += (max<f32>(dest == 5 ? depth : <f32>0.0, dub * <f32>0.8) * (<f32>1.0 - scream) - hardOn) * cSmooth;
  if (scream > 0) { lfoCut = lfoCut * (<f32>1.0 - scream) + scream * <f32>3.0; }
  lfoVol = dest == 1 || dest == 2 ? <f32>1.0 - depth * (<f32>0.5 - <f32>0.5 * lfo) : 1.0;
  if (chopNow) { const c = beat * 8.0; if (c - Math.floor(c) > 0.55) lfoVol = 0; }
  growlM = <f32>0.5 + <f32>0.5 * lfo; growlM += (<f32>0.8 + <f32>0.05 * Mathf.sin(TAU * vibPh) - growlM) * scream; growlOn += (max<f32>(scream, max<f32>(dest == 4 ? depth : <f32>0.0, dub * <f32>0.4)) - growlOn) * cSmooth;
  lfoDrive = dest >= 3 ? depth * (<f32>0.5 + <f32>0.5 * lfo) * <f32>0.45 : 0.0;
}
let lfoN: i32 = 0;
function stutter(beat: f64): f32 {
  const mode = <i32>Mathf.round(p(P_bstut)); if (buildB < 0.02 || mode == 0) return 1.0;
  const up: f64 = buildB < 0.25 ? 1.0 : buildB < 0.5 ? 2.0 : buildB < 0.75 ? 4.0 : 8.0; let rate: f64 = up;
  if (mode == 2) rate = 2.0; else if (mode == 3) rate = 4.0; else if (mode == 4) rate = buildB < 0.5 ? 3.0 : buildB < 0.8 ? 6.0 : 12.0; else if (mode == 5) { if (buildB < 0.75) return 1.0; rate = 8.0; }
  const x = beat * rate; return x - Math.floor(x) < 0.6 ? 1.0 : <f32>1.0 - min<f32>(1.0, buildB * <f32>1.5);
}
const BPIT: StaticArray<f32> = [-12.0, 0.0, 2.0, 5.0, 7.0, 12.0, 19.0, 24.0]; const BNOI: StaticArray<f32> = [0.0, 0.5, 1.0, 2.0]; const BWAS: StaticArray<f32> = [0.0, 0.35, 0.9]; const BGAP: StaticArray<f64> = [0.0, 0.5, 1.0, 2.0, 4.0];
const hz1 = new StaticArray<f32>(8); let rz: f32 = 0; let rz2: f32 = 0; let sirPh: f32 = 0; let sirLf: f32 = 0;
function riser(n: i32): void {
  if (buildB <= 0) { for (let i = 0; i < 8; i++) hz1[i] = 0; rz = 0; rz2 = 0; sirLf = 0; return; }
  const tq: f32 = tape * <f32>0.1 + <f32>1.0; const b: f32 = tape < 0 ? buildB * max<f32>(0.0, tq) : buildB;      // a tape stop needs its lows back
  const sweep = <i32>Mathf.round(p(P_bsweep)), sir = <i32>Mathf.round(p(P_bsiren)), nar: f32 = <f32>1.0 - b * p(P_bnarrow);
  const cut: f32 = sweep == 0 ? <f32>1.0 - Mathf.exp(-TAU * <f32>15.0 * Mathf.pow(50.0, b) * isr) : 0.0;
  const lpF: f32 = sweep == 1 ? <f32>260.0 * Mathf.pow(60.0, b) : <f32>16000.0 * Mathf.pow(0.016, b), lpK: f32 = <f32>1.0 - Mathf.exp(-TAU * min<f32>(lpF, sr * <f32>0.4) * isr), lpM: f32 = sweep == 1 || sweep == 2 ? min<f32>(1.0, b * <f32>12.0) : 0.0;
  const hi: f32 = <f32>1.0 - Mathf.exp(-TAU * min<f32>(sr * <f32>0.4, <f32>500.0 * Mathf.pow(20.0, b)) * isr), lo: f32 = hi * <f32>0.35, lv: f32 = b * b * <f32>0.16 * BNOI[<i32>Mathf.round(p(P_bnoise))];
  sirLf += (sir == 3 ? <f32>0.35 : <f32>1.0 + b * <f32>5.0) * isr * <f32>n; if (sirLf >= 1.0) sirLf -= 1.0;
  const sirF: f32 = (sir == 1 ? <f32>400.0 * Mathf.pow(8.0, b) : sir == 2 ? (sirLf < 0.5 ? <f32>720.0 : <f32>960.0) * (<f32>1.0 + b * <f32>0.8) : (<f32>260.0 + <f32>520.0 * b) * (<f32>1.0 + <f32>0.35 * Mathf.sin(TAU * sirLf))) * isr, sirV: f32 = sir > 0 ? min<f32>(1.0, b * <f32>3.0) * (<f32>0.03 + <f32>0.07 * b) : 0.0;
  for (let i = 0; i < n; i++) {
    let l = mixL[i], r = mixR[i];
    if (sweep == 0) {
      hz1[0] += (l - hz1[0]) * cut; l -= hz1[0]; hz1[1] += (l - hz1[1]) * cut; l -= hz1[1];
      hz1[2] += (r - hz1[2]) * cut; r -= hz1[2]; hz1[3] += (r - hz1[3]) * cut; r -= hz1[3];
    } else if (lpM > 0) {
      hz1[4] += (l - hz1[4]) * lpK; hz1[5] += (hz1[4] - hz1[5]) * lpK; l += (hz1[5] - l) * lpM;
      hz1[6] += (r - hz1[6]) * lpK; hz1[7] += (hz1[6] - hz1[7]) * lpK; r += (hz1[7] - r) * lpM;
    }
    if (nar < 1.0) { const m: f32 = (l + r) * <f32>0.5, d: f32 = (l - r) * <f32>0.5 * nar; l = m + d; r = m - d; }
    rz += (rnd() - rz) * hi; rz2 += (rz - rz2) * lo; const w: f32 = (rz - rz2) * lv;
    let q: f32 = 0; if (sirV > 0) { sirPh += sirF; if (sirPh >= 1.0) sirPh -= 1.0; q = Mathf.sin(TAU * sirPh); if (sir > 1) q = sat(q * <f32>2.5); q *= sirV; }
    mixL[i] = l + w + q; mixR[i] = r + w * <f32>0.6 + q;
  }
}
// ---- growl: everything above the bass is folded and sent through a mouth that opens with the wobble; the bass stays clean ----
const MOUTH: StaticArray<f32> = [290, 780, 2240, 520, 920, 2400, 740, 1250, 2550, 390, 2050, 2900];     // oo, oh, ah, ee
const gz = new StaticArray<f32>(20); let gM: f32 = 0;
function growl(n: i32): void {
  if (growlOn < 0.0005) { for (let i = 0; i < 20; i++) gz[i] = 0; return; }
  gM += (growlM - gM) * (<f32>1.0 - Mathf.exp(-<f32>n * isr / <f32>0.004));
  const at: f32 = min<f32>(gM, 0.9999) * <f32>3.0, j = <i32>at, fr: f32 = at - <f32>j;
  const fold: f32 = <f32>5.0 + growlOn * gM * <f32>16.0, lg: f32 = Mathf.tan(<f32>3.1415927 * <f32>130.0 * isr), la: f32 = <f32>1.0 / (<f32>1.0 + lg * (lg + <f32>1.41421356));
  const rInc: f32 = <f32>83.0 * isr, r0: f32 = roughPh, shift: f32 = <f32>1.0 + scream * <f32>0.3; roughPh += rInc * <f32>n; if (roughPh >= 1.0) roughPh -= 1.0;
  for (let ch = 0; ch < 2; ch++) {
    const buf = ch ? mixR : mixL, z = ch * 10; let l1 = gz[z], l2 = gz[z + 1];
    for (let i = 0; i < n; i++) {
      const x = unchecked(buf[i]); const v3: f32 = x - l2, v1: f32 = la * (l1 + lg * v3), v2: f32 = l2 + lg * v1; l1 = <f32>2.0 * v1 - l1; l2 = <f32>2.0 * v2 - l2;
      unchecked(vl[i] = v2); unchecked(vr[i] = Mathf.sin((x - v2) * fold) * <f32>0.3); 
      if (scream > 0) { const e: f32 = min<f32>(1.0, Mathf.abs(x - v2) * <f32>8.0); vr[i] = (vr[i] + rnd() * e * scream * <f32>0.16) * (<f32>1.0 - scream * <f32>0.6 * (<f32>0.5 + <f32>0.5 * Mathf.sin(TAU * (r0 + rInc * <f32>i)))); }
      unchecked(tmpG[i] = <f32>0.07 * vr[i]);
    }
    gz[z] = l1; gz[z + 1] = l2;
    for (let b = 0; b < 3; b++) {
      const f: f32 = (MOUTH[j * 3 + b] + (MOUTH[j * 3 + 3 + b] - MOUTH[j * 3 + b]) * fr) * shift, g: f32 = Mathf.tan(<f32>3.1415927 * f * isr), k: f32 = b == 0 ? 0.3 : 0.2, a1: f32 = <f32>1.0 / (<f32>1.0 + g * (g + k)), am: f32 = (b == 0 ? <f32>1.2 - <f32>0.85 * gM : (b == 1 ? <f32>2.1 : <f32>1.7) * (<f32>0.35 + <f32>0.65 * gM)) * k * <f32>1.7;
      let b1 = gz[z + 2 + b * 2], b2 = gz[z + 3 + b * 2];
      for (let i = 0; i < n; i++) { const v3: f32 = unchecked(vr[i]) - b2, v1: f32 = a1 * (b1 + g * v3), v2: f32 = b2 + g * v1; b1 = <f32>2.0 * v1 - b1; b2 = <f32>2.0 * v2 - b2; unchecked(tmpG[i] += v1 * am); }
      gz[z + 2 + b * 2] = b1; gz[z + 3 + b * 2] = b2;
    }
    const mix: f32 = min<f32>(1.0, growlOn * <f32>1.4);
    for (let i = 0; i < n; i++) { const x = unchecked(buf[i]); unchecked(buf[i] = x + (vl[i] + hard(tmpG[i] * (<f32>1.2 + <f32>4.8 * gM)) * <f32>0.24 - x) * mix); }
  }
}
const tmpG = new StaticArray<f32>(CTL);
// ---- the scream: fifteen saws bent by a sine an octave below, squashed, forced through two screeching resonances and clipped hard ----
const SN: i32 = 15; const sPh = new StaticArray<f32>(SN); const sIn = new StaticArray<f32>(SN); const sz = new StaticArray<f32>(12); let sFm: f32 = 0; let sHeld: f32 = 0; let sPit: f32 = 72; let sOpen: f32 = 0;
@inline function hard(x: f32): f32 { const y: f32 = x / (<f32>1.0 + Mathf.abs(x) * <f32>0.55); return y > 1.0 ? 1.0 : y < -1.0 ? -1.0 : y; }
function screamer(n: i32): void {
  if (scream < 0.02) { for (let i = 0; i < 12; i++) sz[i] = 0; sHeld = 0; return; }
  let top: f32 = -1; for (let v = 0; v < NV; v++) if (vOn[v] && vGate[v]) top = max<f32>(top, vPitch[v]);
  sHeld += ((top >= 0 ? <f32>1.0 : <f32>0.0) - sHeld) * cSmooth;
  if (top >= 0) { while (top < 55.0) top += 12.0; while (top >= 67.0) top -= 12.0; sPit = top; }
  const f0: f32 = <f32>440.0 * Mathf.exp((sPit + bend + screamSt - <f32>69.0) * RATIO_LN) * isr;
  for (let j = 0; j < SN; j++) { const d: f32 = <f32>(j - 7) * <f32>0.075; sIn[j] = f0 * Mathf.exp((d + (j % 5 == 4 ? <f32>-12.0 : j % 5 == 2 ? <f32>12.0 : <f32>0.0)) * RATIO_LN); }
  const lv: f32 = scream * scream * sHeld, inv: f32 = <f32>1.0 / <f32>n;
  sOpen += (<f32>0.55 * scream + <f32>0.45 * (<f32>0.5 + <f32>0.5 * lfo) - sOpen) * (<f32>1.0 - Mathf.exp(-<f32>n * isr / <f32>0.01));
  const fa: f32 = <f32>850.0 * Mathf.pow(2.0, sOpen * <f32>1.7), g1: f32 = Mathf.tan(<f32>3.1415927 * min<f32>(<f32>0.4, fa * isr)), g2: f32 = Mathf.tan(<f32>3.1415927 * min<f32>(<f32>0.4, fa * <f32>1.93 * isr)), k: f32 = 0.16;
  const p1: f32 = <f32>1.0 / (<f32>1.0 + g1 * (g1 + k)), p2: f32 = <f32>1.0 / (<f32>1.0 + g2 * (g2 + k)), hp: f32 = <f32>1.0 - Mathf.exp(-TAU * <f32>240.0 * isr), lp: f32 = <f32>1.0 - Mathf.exp(-TAU * <f32>9000.0 * isr), duck: f32 = <f32>1.0 - lv * <f32>0.75;
  for (let i = 0; i < n; i++) {
    sFm += f0 * <f32>0.5; if (sFm >= 1.0) sFm -= 1.0; const fm: f32 = <f32>1.0 + <f32>0.55 * scream * Mathf.sin(TAU * sFm);
    let l: f32 = 0, r: f32 = 0;
    for (let j = 0; j < SN; j++) {
      const inc: f32 = unchecked(sIn[j]) * fm; let q: f32 = unchecked(sPh[j]) + inc; if (q >= 1.0) q -= 1.0; unchecked(sPh[j] = q);
      let y: f32 = <f32>2.0 * q - <f32>1.0;
      if (q < inc) { const t: f32 = q / inc; y -= t + t - t * t - <f32>1.0; } else if (q > <f32>1.0 - inc) { const t: f32 = (q - <f32>1.0) / inc; y -= t * t + t + t + <f32>1.0; }
      if (j & 1) l += y; else r += y;
    }
    for (let ch = 0; ch < 2; ch++) {
      const z = ch * 6; const own: f32 = ch ? r + l * <f32>0.35 : l + r * <f32>0.35; const x: f32 = hard(own * <f32>1.6);
      let b1 = unchecked(sz[z]), b2 = unchecked(sz[z + 1]); let v3: f32 = x - b2, v1: f32 = p1 * (b1 + g1 * v3), v2: f32 = b2 + g1 * v1; unchecked(sz[z] = <f32>2.0 * v1 - b1); unchecked(sz[z + 1] = <f32>2.0 * v2 - b2); let y: f32 = x * <f32>0.45 + v1 * <f32>0.5;
      b1 = unchecked(sz[z + 2]); b2 = unchecked(sz[z + 3]); v3 = x - b2; v1 = p2 * (b1 + g2 * v3); v2 = b2 + g2 * v1; unchecked(sz[z + 2] = <f32>2.0 * v1 - b1); unchecked(sz[z + 3] = <f32>2.0 * v2 - b2); y += v1 * <f32>0.42;
      y = hard(y * <f32>5.0); const lo: f32 = unchecked(sz[z + 4]) + (y - unchecked(sz[z + 4])) * hp; unchecked(sz[z + 4] = lo); y -= lo; const hi: f32 = unchecked(sz[z + 5]) + (y - unchecked(sz[z + 5])) * lp; unchecked(sz[z + 5] = hi);
      const buf = ch ? mixR : mixL; unchecked(buf[i] = buf[i] * duck + hi * lv * <f32>0.42);
    }
  }
}
// ---- the hardcore wobble: it swells into a wall of overdrive, a resonance tears through it, and all of it is clipped; the bass below stays clean ----
const hzz = new StaticArray<f32>(16); let hM: f32 = 0;
function hardcore(n: i32): void {
  if (hardOn < 0.0005) { for (let i = 0; i < 16; i++) hzz[i] = 0; return; }
  const m0: f32 = hM; hM += (growlM - hM) * (<f32>1.0 - Mathf.exp(-<f32>n * isr / <f32>0.0035));
  const inv: f32 = <f32>1.0 / <f32>n, mix: f32 = min<f32>(1.0, hardOn * <f32>1.3), low: f32 = <f32>1.0 - hardOn;
  const lg: f32 = Mathf.tan(<f32>3.1415927 * <f32>110.0 * isr), la: f32 = <f32>1.0 / (<f32>1.0 + lg * (lg + <f32>1.41421356));
  const f1: f32 = <f32>260.0 * Mathf.pow(2.0, hM * <f32>3.6), g1: f32 = Mathf.tan(<f32>3.1415927 * min<f32>(<f32>0.4, f1 * isr)), g2: f32 = Mathf.tan(<f32>3.1415927 * min<f32>(<f32>0.4, f1 * <f32>2.7 * isr)), k: f32 = 0.22, p1: f32 = <f32>1.0 / (<f32>1.0 + g1 * (g1 + k)), p2: f32 = <f32>1.0 / (<f32>1.0 + g2 * (g2 + k));
  const lp: f32 = <f32>1.0 - Mathf.exp(-TAU * (<f32>900.0 + <f32>10000.0 * hM * hM) * isr);
  for (let ch = 0; ch < 2; ch++) {
    const buf = ch ? mixR : mixL, z = ch * 8; let l1 = hzz[z], l2 = hzz[z + 1], a1 = hzz[z + 2], a2 = hzz[z + 3], b1 = hzz[z + 4], b2 = hzz[z + 5], hp = hzz[z + 6], o1 = hzz[z + 7];
    for (let i = 0; i < n; i++) {
      const m: f32 = m0 + (hM - m0) * <f32>(i + 1) * inv, x = unchecked(buf[i]);
      let v3: f32 = x - l2, v1: f32 = la * (l1 + lg * v3), v2: f32 = l2 + lg * v1; l1 = <f32>2.0 * v1 - l1; l2 = <f32>2.0 * v2 - l2; const bass: f32 = v2;
      const d: f32 = hard((x - bass) * (<f32>5.0 + <f32>28.0 * m));
      v3 = d - a2; v1 = p1 * (a1 + g1 * v3); v2 = a2 + g1 * v1; a1 = <f32>2.0 * v1 - a1; a2 = <f32>2.0 * v2 - a2; let y: f32 = d * (<f32>0.25 + <f32>0.45 * m) + v1 * <f32>0.55;
      v3 = d - b2; v1 = p2 * (b1 + g2 * v3); v2 = b2 + g2 * v1; b1 = <f32>2.0 * v1 - b1; b2 = <f32>2.0 * v2 - b2; y += v1 * <f32>0.4 * m;
      y = hard(y * (<f32>1.5 + <f32>4.5 * m)); hp += (y - hp) * <f32>0.012; y -= hp; o1 += (y - o1) * lp;
      const amp: f32 = low + hardOn * (<f32>0.1 + <f32>0.9 * m * Mathf.sqrt(m));
      unchecked(buf[i] = x + (bass + o1 * amp * <f32>0.36 - x) * mix);
    }
    hzz[z] = l1; hzz[z + 1] = l2; hzz[z + 2] = a1; hzz[z + 3] = a2; hzz[z + 4] = b1; hzz[z + 5] = b2; hzz[z + 6] = hp; hzz[z + 7] = o1;
  }
}
