// ---- the plugin: controls, keys, strings, room --------------------------------
const NUM_PARAMS: i32 = 41;
const P_STYLE = 0, P_RES = 1, P_PRESS = 2, P_POS = 3, P_SPEED = 4, P_NOISE = 5, P_START = 6, P_RELEASE = 7;
const P_VDEPTH = 8, P_VRATE = 9, P_BRIGHT = 10, P_SIZE = 11, P_HALL = 12, P_MODE = 13, P_LEVEL = 14, P_DYN = 15, P_BITE = 16, P_WIDTH = 17;
const P_TURN = 40, P_LATER = 18, P_VARY = 19, P_BODY = 20, P_LENGTH = 21, P_DAMP = 22, P_GRAIN = 23, P_RING = 24, P_SWING = 25, P_WARM = 26, P_FROM = 27, P_OFTEN = 28, P_ANSWER = 29, P_WIDE = 30, P_ARM = 31, P_SLIDE = 32, P_STAGE = 33, P_BOND = 34, P_PLANE = 35, P_CATCH = 36, P_ROSIN = 37, P_STROKE = 38, P_SHINE = 39;
const echo = new Echoes();

const inBuf: StaticArray<f32> = new StaticArray<f32>(MAX_FRAMES * 2);
const outBuf: StaticArray<f32> = new StaticArray<f32>(MAX_FRAMES * 2);
const params: StaticArray<f32> = new StaticArray<f32>(64);
const display: StaticArray<f32> = new StaticArray<f32>(16);
const mono: StaticArray<f64> = new StaticArray<f64>(MAX_FRAMES);
const side: StaticArray<f64> = new StaticArray<f64>(MAX_FRAMES); // the right channel, from the body on
const apart: StaticArray<f64> = new StaticArray<f64>(MAX_FRAMES); // what separates left and right

let curBody = -1;
// The instrument is violin A. The second fitted violin is only for the tests: all recordings kept out of the fitting are of it.
let labV: i32 = 0;
export function labViolin(v: i32): void { labV = v; }
const roomMix: StaticArray<f64> = new StaticArray<f64>(2);
const roomRt: StaticArray<f64> = new StaticArray<f64>(2);
const mute = new Biquad();  // the sordino: a weight on the bridge takes the top away
const muteR = new Biquad();
// below its lowest air resonance a violin hardly radiates: takes the boom out of the lowest notes
const bass: Biquad[] = [new Biquad(), new Biquad()], bassR: Biquad[] = [new Biquad(), new Biquad()];
const sympathy = new Sympathy(), resonance = new Resonance();
// what thirteen recordings of violinists playing alone have in common and violin A lacked: warmth, less of the box (fit/many.py)
const voice: Biquad[] = [new Biquad(), new Biquad()], voiceR: Biquad[] = [new Biquad(), new Biquad()];
const wide: AllPass[] = [new AllPass(), new AllPass()];
let muteOn: f64 = -1.0;
let curSize: f64 = 1.0;
let keyStyle = -1;        // chosen by keyswitch, -1 = the Style control
let styleParam = -1;
let dry = false;
let expression: f64 = 1.0;
let volume: f64 = 1.0;     // expression as it is applied, smoothed
let dynCtl: f64 = -1.0;    // the live dynamic (wheel, breath or knob); -1: each note keeps its velocity
let dynKnob: f64 = -1.0;
let wheel: f64 = -1.0;
let bend: f64 = 0.0;
let outGain: f64 = 1.0;
const held = new StaticArray<i32>(16);
const heldMidi = new StaticArray<f64>(16);
const heldVel = new StaticArray<f64>(16);
let keys = 0;

// hall: eight delay lines in a lossless mix. Low tones live longer than high ones, as they do in a real room.
const FDN_LEN: i32 = 16384;
const FDN_MS: StaticArray<f64> = [0.0171, 0.0213, 0.0259, 0.0307, 0.0373, 0.0431, 0.0497, 0.0569];
const fdn: StaticArray<f64> = new StaticArray<f64>(FDN_LEN * 8);
const fdnAt = new StaticArray<i32>(8);
const fdnLp = new StaticArray<f64>(8);
const fdnG = new StaticArray<f64>(8);   // gain per trip
const fdnP = new StaticArray<f64>(8);   // loss of treble per trip
const fdnV = new StaticArray<f64>(8);
let fdnPos = 0;
let hallIn: f64 = 0, hallLen: f64 = -1.0, hallDamp: f64 = -1.0;
const smear: AllPass[] = [new AllPass(), new AllPass()];
const hallBuf: StaticArray<f64> = new StaticArray<f64>(MAX_FRAMES);

function designHall(len: f64, damp: f64): void {
  hallLen = len; hallDamp = damp;
  // the treble lasts 0.95 down to 0.25 of the time the bass does
  const high = 0.95 - 0.7 * damp;
  for (let k = 0; k < 8; k++) {
    const d = <f64>fdnAt[k] / sr;
    const g0 = Math.pow(10.0, -3.0 * d / len);
    const g1 = Math.pow(10.0, -3.0 * d / (len * high)); // wanted at 4 kHz
    // one-pole low-pass, unity at the bottom, r at 4 kHz: solve for its pole
    const r = g1 / g0, r2 = r * r, c = Math.cos(2.0 * Math.PI * 4000.0 / sr);
    const q = (1.0 - r2 * c) / (1.0 - r2 + 1e-12);
    fdnG[k] = g0;
    fdnP[k] = r > 0.9999 ? 0.0 : q - Math.sqrt(Math.max(0.0, q * q - 1.0));
  }
}

export function getInputPtr(): usize { return changetype<usize>(inBuf); }
export function getOutputPtr(): usize { return changetype<usize>(outBuf); }
export function getParamsPtr(): usize { return changetype<usize>(params); }
export function getNumParams(): i32 { return NUM_PARAMS; }
export function getDisplayPtr(): usize { return changetype<usize>(display); }

function loadBody(b: i32): void {
  curBody = b;
  player = b;
  const n = bodyNow.length;
  for (let i = 0; i < n; i++) {
    bodyNow[i] = unchecked(BODIES[b * 2 * n + i]);
    bodyNowR[i] = unchecked(BODIES[b * 2 * n + n + i]);
  }
  designBody(curSize); resonance.design(1.0 / curSize); warm();
  woodL.design(b * 2, 1.0 / curSize, woodQ); woodR.design(b * 2 + 1, 1.0 / curSize, woodQ);
}

// single notes the wood makes much louder or softer than their neighbours, taken back to within 1.5 dB of them (fit/chairs.py)
const VIOLIN_EVEN: StaticArray<f64> = [7.2, 2.1, -6.1, -2.9, 0.0, 0.8, -3.6, 5.6, -1.7, 1.2, 2.9, -2.1, -1.2, -1.5, -5.3, -4.2, -0.2, 4.7, 3.3, 2.7, -1.4, 7.3, 0.8, -1.9, 6.5, -3.0, -1.1, -5.8, -1.4, -0.1, -5.7, -1.7, -3.2, -4.2, -1.7, -0.0, 1.9, -3.1, 2.7, -0.0, 1.9, 0.2, -3.4, 3.9, 3.0, 0.7, 0.0, 0.0, 0.0, 0.0];
export function init(rate: f32, maxFrames: i32, channels: i32): void {
  sr = <f64>rate;
  over = sr < 70000.0 ? 2 : 1;
  dt = 1.0 / (sr * <f64>over);
  for (let i = 0; i < 2 * NSTYLE * NG; i++) gest[i] = unchecked(GESTURES[i]);
  strings.length = 0;
  for (let i = 0; i < 4; i++) { const s = new Str(); s.idx = i; s.midi = 12.0 * Math.log2(OPEN_HZ[i] / 440.0) + 69.0; strings.push(s); }
  bodyEq.length = 0; bodyEqR.length = 0;
  for (let i = 0; i < NPEAK + 2; i++) { bodyEq.push(new Biquad()); bodyEqR.push(new Biquad()); }
  for (let i = 0; i < NUM_PARAMS; i++) params[i] = PDEF[i];
  curSize = 1.0; uBody = 1.0; now = 0.0; lastOn = -10.0; lastOff = -10.0; lastRest = 1.0; lastPace = 1.0; lastOthers = false;
  for (let b = 0; b < 2; b++) { roomMix[b] = unchecked(ROOM_MIX[b]); roomRt[b] = unchecked(ROOM_RT[b]); }
  evenMore = true; for (let i = 0; i < 50; i++) EVEN_MORE[i] = VIOLIN_EVEN[i];
  limiter.clear(); muteOn = -1.0; mute.clear(); muteR.clear();
  bass[0].peak(188.0, -15.0, 4.0); bassR[0].peak(188.0, -15.0, 4.0); bass[1].peak(225.0, -6.0, 1.5); bassR[1].peak(225.0, -6.0, 1.5);
  for (let i = 0; i < 2; i++) { bass[i].clear(); bassR[i].clear(); }
  voice[0].peak(370.0, 3.0, 1.6); voiceR[0].peak(370.0, 3.0, 1.6); voice[1].peak(830.0, -4.0, 1.2); voiceR[1].peak(830.0, -4.0, 1.2);
  for (let i = 0; i < 2; i++) { voice[i].clear(); voiceR[i].clear(); }
  lone.length = 0; loneR.length = 0;
  for (let i = 0; i < NLONE; i++) { const a = new Biquad(), b = new Biquad(); a.peak(LONE_HZ[i], LONE[i], LONE_Q[i]); b.peak(LONE_HZ[i], LONE[i], LONE_Q[i]); lone.push(a); loneR.push(b); }
  // the plates of the violin, where its wood is warmest (as in ensemble.ts, fit/wood.py)
  for (let i = 0; i < 2; i++) { const f = i ? 520.0 : 432.0, g = i ? 3.25 : 5.0, a = new Biquad(), b = new Biquad(); a.peak(f * 0.988, g, 5.0); b.peak(f * 1.012, g, 5.0); lone.push(a); loneR.push(b); }
  uWarm = <f64>params[P_WARM]; airOf.clear(); airOfR.clear(); lone.push(airOf); loneR.push(airOfR); warm();
  swayAll = 1.3;
  sympathy.design();
  wide[0].set(0.0029); wide[1].set(0.0071);
  loadBody(0);
  for (let i = 0; i < 8; i++) fdnAt[i] = min(FDN_LEN - 1, <i32>(FDN_MS[i] * sr));
  fdn.fill(0); fdnLp.fill(0); hallIn = 0; hallLen = -1.0;
  smear[0].set(0.0047); smear[1].set(0.0113);
  keys = 0; waitTill = -1.0; slideTime = 0.014; keyStyle = -1; styleParam = -1; dry = false; expression = 1.0; volume = 1.0; dynCtl = -1.0; dynKnob = -1.0; wheel = -1.0; bend = 0.0; outGain = 1.0;
  labDepth = -1.0; labDelay = -1.0; labRecorded = false;
  seed = 0x2545f491; fraySeed = 0x1b873593; crumbs = 0x9E3779B9; armSeed = 0x7f4a7c15; arm.reset(); echo.clear(); echo.place(-0.7, 0.0, 1.0);
  controls();
  dynKnob = -1.0; // a restored session writes its knobs after this: that is not a hand on the knob
  styleParam = -1;
}

const lone: Biquad[] = [], loneR: Biquad[] = [];
const airOf = new Biquad(), airOfR = new Biquad(); // the air in the body rings lowest of all: the Warmth knob
function warm(): void { airOf.peak(285.0 * 0.985 / curSize, WARM[1] * uWarm, 1.8); airOfR.peak(285.0 * 1.015 / curSize, WARM[1] * uWarm, 1.8); }
function controls(): void {
  uPress = Math.pow(3.0, <f64>params[P_PRESS] - 0.5);
  uPos = Math.pow(3.0, <f64>params[P_POS] - 0.5);
  uSpeed = Math.pow(3.0, <f64>params[P_SPEED] - 0.5);
  uNoise = <f64>params[P_NOISE] * 2.0;
  uScratch = uNoise * uNoise;                    // the scratch goes from nothing to four times (12 dB) the recorded one
  const start = <f64>params[P_START];
  uStart = (0.005 + 0.6 * start * start * start) / 2.3; // bow start: 5 ms to 0.6 s until nine tenths of the speed
  uBite = 4.0 * <f64>params[P_BITE] * <f64>params[P_BITE];
  uLater = <f64>params[P_LATER];
  uVary = 2.0 * <f64>params[P_VARY]; uFrom = <f64>params[P_FROM]; uOften = <f64>params[P_OFTEN];
  uAnswer = <f64>params[P_ANSWER]; uWide = <f64>params[P_WIDE];
  uShine = labRecorded ? 0.0 : <f64>params[P_SHINE]; uStroke = labRecorded ? 0.0 : <f64>params[P_STROKE]; uArm = <f64>params[P_ARM]; uTurn = <f64>params[P_TURN]; uSlide = <f64>params[P_SLIDE]; uStage = <f64>params[P_STAGE]; uBond = <f64>params[P_BOND]; uPlane = <f64>params[P_PLANE]; uCatch = labRecorded ? 0.0 : <f64>params[P_CATCH]; uRosin = labRecorded ? 0.0 : <f64>params[P_ROSIN]; bridge(0, 1.0, 55.0, 0.328);
  uRelease = Math.pow(6.0, <f64>params[P_RELEASE] - 0.5);
  uVibDepth = wheel >= 0.0 ? wheel * 2.0 : <f64>params[P_VDEPTH];
  const knob = <f64>params[P_DYN];
  if (dynKnob < 0.0) dynKnob = knob;
  else if (Math.abs(knob - dynKnob) > 0.001) { dynKnob = knob; setDynamic(knob); }
  uVibRate = <f64>params[P_VRATE];
  uBright = <f64>params[P_BRIGHT]; cry = 1.0 + uBright;
  uRing = <f64>params[P_RING];
  uSwing = 2.0 * <f64>params[P_SWING];
  uRes = 4.0 * <f64>params[P_RES] * <f64>params[P_RES];
  const b = labV;
  const size = <f64>params[P_SIZE];
  const wood = <f64>params[P_BODY];
  if (b != curBody || Math.abs(size - curSize) > 0.002 || Math.abs(wood - uBody) > 0.002) { curSize = size; uBody = wood; loadBody(b); }
  const s = <i32>(params[P_STYLE] + 0.5);
  if (s != styleParam) { styleParam = s; keyStyle = -1; }
}

// piano to forte, without a step: every held note follows
function setDynamic(d: f64): void {
  dynCtl = clamp(d, 0.0, 1.0);
  for (let i = 0; i < 4; i++) if (strings[i].held) strings[i].dyn = dynCtl;
}

function playStyle(): i32 { return keyStyle >= 0 ? keyStyle : min(NSTYLE - 1, max(0, styleParam)); }

// The string a note belongs on: the highest one it can be played on, so the hand stays low.
function natural(midi: f64): i32 {
  for (let i = 3; i > 0; i--) if (midi >= 12.0 * Math.log2(OPEN_HZ[i] / 440.0) + 68.6) return i;
  return 0;
}

// The string a violinist would take: the one giving the lowest position, else a free lower one.
function pick(midi: f64): Str {
  let best: Str | null = null;
  for (let i = 3; i >= 0; i--) {
    const open = 12.0 * Math.log2(OPEN_HZ[i] / 440.0) + 69.0;
    if (midi < open - 0.4 && i > 0) continue;
    const s = strings[i];
    if (!s.held) return s;
    if (!best) best = s;
  }
  let oldest = best ? best! : strings[0];
  for (let i = 0; i < 4; i++) if (strings[i].age > oldest.age) oldest = strings[i];
  return oldest;
}

// Natural harmonic: an open string whose 2nd..6th harmonic is the note; else a stopped string touched at 1/4.
function harmonicFor(midi: f64, style: i32): i32 {
  if (style == S_AHARM) return 4;
  if (style != S_NHARM) return 1;
  for (let k = 2; k <= 6; k++) {
    for (let i = 0; i < 4; i++) {
      const m = 12.0 * Math.log2(OPEN_HZ[i] * <f64>k / 440.0) + 69.0;
      if (Math.abs(m - midi) < 0.45) return k;
    }
  }
  return 4;
}

function sound(id: i32, midi: f64, dyn: f64, slur: bool, on: Str | null): void {
  const style = playStyle();
  let k = harmonicFor(midi, style);
  let low = midi - 12.0 * Math.log2(<f64>k);
  if (low < 55.0) { k = midi >= 67.0 ? 2 : 1; low = midi - 12.0 * Math.log2(<f64>k); }
  let st = on ? on! : pick(low);
  st.age = 0;
  startNote(st, id, low, dyn, style, k, slur);
}

// Solo: the finger moves along the string as far as a hand can go; beyond that the bow crosses to another string
// and the one it leaves rings on.
function slurTo(id: i32, midi: f64, dyn: f64, from: Str | null): void {
  if (!from) { sound(id, midi, dyn, false, null); return; }
  const f = from!, open = 12.0 * Math.log2(OPEN_HZ[f.idx] / 440.0) + 69.0;
  const style = playStyle(), harm = style == S_NHARM || style == S_AHARM;
  if (harm || (midi > open - 0.4 && (midi < open + 7.6 || f.idx == 3)) || isPlucked(style) || strings[natural(midi)] == f) { sound(id, midi, dyn, true, from); return; }
  sound(id, midi, dyn, false, strings[natural(midi)]);
  f.t += 0.05; // it was there first
  release(f);
}

export function noteOn(id: i32, freq: f32, velocity: f32): void {
  controls();
  const m = 69.0 + 12.0 * Math.log2(<f64>freq / 440.0);
  if (m < 48.0) { // keyswitches: C1 (24) upwards pick the playing style
    const k = <i32>Math.round(m) - 24;
    if (k >= 0 && k < NSTYLE) keyStyle = k;
    return;
  }
  const midi = clamp(m, 55.0, 112.0);
  const dyn = dynCtl >= 0.0 ? dynCtl : clamp(<f64>velocity, 0.0, 1.0);
  if (params[P_MODE] > 0.5) { // solo: one string, overlapping keys slur
    let from: Str | null = null;
    for (let i = 0; i < 4; i++) if (strings[i].held) from = strings[i];
    if (keys == 16) keys = 15;
    held[keys] = id; heldMidi[keys] = midi; heldVel[keys] = dyn; keys++;
    slurTo(id, midi, dyn, from);
    return;
  }
  goOn();
  let from: Str | null = null, down = 0;
  for (let i = 0; i < 4; i++) if (strings[i].held) { if (strings[i].id == id) release(strings[i]); else { from = strings[i]; down++; } }
  const s = playStyle(), bowed = !isPlucked(s) && s != S_BATT && s != S_SPIC && s != S_NHARM && s != S_AHARM;
  // a key that comes while another is down may be the next note under the same bow (the old key goes up a moment later)
  // or a second string sounding with the first: it waits a fortieth of a second to find out
  if (bowed) {
    const f = under(midi, true); if (f) { sound(id, midi, dyn, true, f); return; }
    const g = under(midi, false); if (g) { sound(id, midi, dyn, false, null); if (g!.held && g!.id != id) release(g!); return; }
  }
  if (down == 1 && bowed && now - lastOn > 0.06) { waitId = id; waitMidi = midi; waitDyn = dyn; waitTill = now + 0.025; return; }
  sound(id, midi, dyn, false, null);
}
let waitId = 0, waitMidi: f64 = 0, waitDyn: f64 = 0, waitTill: f64 = -1.0;
function goOn(): void { if (waitTill >= 0.0) { waitTill = -1.0; sound(waitId, waitMidi, waitDyn, false, null); } }

export function noteOff(id: i32): void {
  if (params[P_MODE] > 0.5) {
    let top = false;
    for (let i = 0; i < keys; i++) {
      if (held[i] != id) continue;
      top = i == keys - 1;
      for (let j = i; j < keys - 1; j++) { held[j] = held[j + 1]; heldMidi[j] = heldMidi[j + 1]; heldVel[j] = heldVel[j + 1]; }
      keys--;
      break;
    }
    if (top && keys > 0) {
      for (let i = 0; i < 4; i++) if (strings[i].held) { slurTo(held[keys - 1], heldMidi[keys - 1], heldVel[keys - 1], strings[i]); return; }
    }
    if (keys == 0) for (let i = 0; i < 4; i++) release(strings[i]);
    return;
  }
  for (let i = 0; i < 4; i++) if (strings[i].held && strings[i].id == id) {
    if (waitTill >= 0.0 && id != waitId) { waitTill = -1.0;
      const f = strings[i], near = waitMidi > 12.0 * Math.log2(OPEN_HZ[f.idx] / 440.0) + 68.6 && Math.abs(waitMidi - f.midi) < 4.5;
      if (near || f.idx == natural(waitMidi)) sound(waitId, waitMidi, waitDyn, true, f);
      else { sound(waitId, waitMidi, waitDyn, false, null); f.t += 0.05; release(f); }
      return;
    }
    release(strings[i]);
  }
  if (waitTill >= 0.0 && id == waitId) { goOn(); for (let i = 0; i < 4; i++) if (strings[i].held && strings[i].id == id) release(strings[i]); }
}

export function controlChange(num: i32, value: f32): void {
  if (num == 1 || num == 2) setDynamic(<f64>value);          // mod wheel or breath: piano to forte
  else if (num == 11) expression = <f64>value;               // expression: volume
  else if (num == 129) wheel = <f64>value > 0.02 ? <f64>value : -1.0; // aftertouch: vibrato depth
  else if (num == 128) bend = <f64>value * 2.0;
  else if (num == 121) { wheel = -1.0; bend = 0.0; dynCtl = -1.0; expression = 1.0; }
  else if (num == 120 || num == 123) { keys = 0; waitTill = -1.0; for (let i = 0; i < 4; i++) release(strings[i]); }
  controls();
}

// the web player's MIDI files: the loudness curve of the first part
export function partControl(part: i32, num: i32, value: f32): void { if (part <= 1) controlChange(num, value); }


let sendNow: f64 = 1.0;
export function process(numFrames: i32): void {
  controls();
  now += <f64>numFrames / sr;
  if (Math.abs(<f64>params[P_WARM] - uWarm) > 1e-4) { uWarm += (<f64>params[P_WARM] - uWarm) * clamp(<f64>numFrames / (0.04 * sr), 0.0, 1.0); warm(); }
  if (waitTill >= 0.0 && now > waitTill) goOn();
  mono.fill(0, 0, numFrames);
  let lead: Str | null = null;
  for (let i = 0; i < 4; i++) {
    const s = strings[i];
    if (!s.active) continue;
    s.midi += bend - s.bent; s.cur += bend - s.bent; s.bent = bend;
    if (!lead || s.age < lead!.age) lead = s;
  }
  runStrings(strings, mono, numFrames);
  if (!dry) sympathy.run(mono, numFrames, RES[0] * uRes);
  memory.copy(changetype<usize>(side), changetype<usize>(mono), <usize>numFrames << 3);
  if (!dry) {
    for (let i = 0; i < bodyEq.length; i++) bodyEq[i].run(mono, numFrames);
    // the right side is run even when it is the same, so that changing violin does not click
    for (let i = 0; i < bodyEqR.length; i++) bodyEqR[i].run(side, numFrames);
    if (playStyle() == S_SORD) {
      const f = G(S_SORD, G_MUTE);
      if (f != muteOn) { muteOn = f; mute.lowpass(f, 0.8); muteR.lowpass(f, 0.8); }
      mute.run(mono, numFrames);
      muteR.run(side, numFrames);
    }
    bass[curBody].run(mono, numFrames); bassR[curBody].run(side, numFrames);
    if (curBody == 0) for (let i = 0; i < 2; i++) { voice[i].run(mono, numFrames); voiceR[i].run(side, numFrames); }
    if (curBody == 0) for (let i = 0; i < lone.length; i++) { lone[i].run(mono, numFrames); loneR[i].run(side, numFrames); }
    const grain = 1.0 - Math.pow(1.0 - woodMix, 2.0 * <f64>params[P_GRAIN]);
    if (grain > 0.001) {
      const direct = Math.sqrt(1.0 - grain * grain);
      woodL.run(mono, numFrames, direct, grain);
      if (twoSided) woodR.run(side, numFrames, direct, grain); else memory.copy(changetype<usize>(side), changetype<usize>(mono), <usize>numFrames << 3);
    }
    resonance.run(mono, side, numFrames, RES[1] * uRes, twoSided);
    if (curBody == 0) { shine[0].run(mono, numFrames); shine[1].run(side, numFrames); }
    // only the violin recorded in stereo: as wide as its recordings
    if (twoSided) {
      for (let i = 0; i < numFrames; i++) unchecked(apart[i] = 0.5 * (mono[i] + side[i]));
      for (let i = 0; i < wide.length; i++) wide[i].run(apart, numFrames);
      const a = 0.75 * <f64>params[P_WIDTH], keep = 1.0 / Math.sqrt(1.0 + a * a); // same loudness at any width
      for (let i = 0; i < numFrames; i++) {
        const d = a * unchecked(apart[i]);
        unchecked(mono[i] = (mono[i] + d) * keep);
        unchecked(side[i] = (side[i] - d) * keep);
      }
    }
  }

  // more or less body is a change of colour, not of loudness (measured per violin)
  const bodyDb = uBody < 1.0 ? (1.0 - uBody) * (curBody == 0 ? -6.5 : 3.4) : (uBody - 1.0) * (curBody == 0 ? 2.0 : -8.4);
  // the fitted grain takes some level away (measured, fit/loudness of the build without it)
  const grainDb = (curBody == 0 ? 5.6 : 4.2) * Math.min(1.0, 2.0 * <f64>params[P_GRAIN]);
  const gain = dry ? 1.0 : outGain * Math.pow(10.0, (bodyDb + grainDb) / 20.0) * Math.pow(10.0, (<f64>params[P_LEVEL] - 0.75) * 40.0 / 20.0);
  const hall = <f64>params[P_HALL];
  // length: a quarter of the recorded room's to twelve times it
  const len = roomRt[curBody] * Math.pow(2.0, (<f64>params[P_LENGTH] - 0.3) * 5.0);
  // a longer hall gathers more sound: keep it as loud, only longer
  const wet = dry ? 0.0 : roomMix[curBody] * 4.0 * hall * hall * Math.min(1.0, Math.sqrt(roomRt[curBody] / len));
  if (len != hallLen || <f64>params[P_DAMP] != hallDamp) designHall(len, <f64>params[P_DAMP]);
  const airLp = 1.0 - Math.exp(-2.0 * Math.PI * (15000.0 - 11000.0 * hallDamp) / sr);
  const left = changetype<usize>(outBuf), right = left + (<usize>MAX_FRAMES << 2);
  let peak = 0.0;
  const sendTo = labRecorded ? 1.0 : intoHall(lastGap, now - lastOn), sendK = 1.0 - Math.exp(-1.0 / (0.04 * sr));
  for (let i = 0; i < numFrames; i++) {
    volume += (expression - volume) * 0.002;
    const g = gain * volume;
    unchecked(mono[i] *= g); unchecked(side[i] *= g);
    hallIn += (0.5 * (unchecked(mono[i]) + unchecked(side[i])) - hallIn) * airLp; // the hall hears both sides
    sendNow += (sendTo - sendNow) * sendK;
    unchecked(hallBuf[i] = hallIn * sendNow);
  }
  if (uStage > 0.0 && !dry && (lead || echo.left > 0)) { // the same echoes for the player alone
    const less = echo.share();
    for (let i = 0; i < numFrames; i++) unchecked(apart[i] = 0.5 * (mono[i] + side[i]));
    for (let i = 0; i < numFrames; i++) { unchecked(mono[i] *= less); unchecked(side[i] *= less); }
    echo.run(apart, mono, side, numFrames, 1.414 * less, lead != null);
  }
  if (wet > 0.0) { smear[0].run(hallBuf, numFrames); smear[1].run(hallBuf, numFrames); }
  for (let i = 0; i < numFrames; i++) {
    const x = unchecked(hallBuf[i]);
    let sum = 0.0;
    for (let k = 0; k < 8; k++) {
      const r = unchecked(fdn[k * FDN_LEN + ((fdnPos - fdnAt[k]) & (FDN_LEN - 1))]);
      const p = unchecked(fdnP[k]);
      const y = (1.0 - p) * r * unchecked(fdnG[k]) + p * unchecked(fdnLp[k]);
      unchecked(fdnLp[k] = y);
      unchecked(fdnV[k] = y);
      sum += y;
    }
    sum *= 0.25; // Householder mix: loses nothing
    for (let k = 0; k < 8; k++) unchecked(fdn[k * FDN_LEN + fdnPos] = x * (k & 1 ? -1.0 : 1.0) + fdnV[k] - sum);
    fdnPos = (fdnPos + 1) & (FDN_LEN - 1);
    let l = unchecked(mono[i]) + wet * (fdnV[0] + fdnV[3] - fdnV[4] + fdnV[6]) * 0.7;
    let r = unchecked(side[i]) + wet * (fdnV[1] - fdnV[2] + fdnV[5] + fdnV[7]) * 0.7;
    if (!dry) { limiter.run(l, r); l = limiter.outL; r = limiter.outR; }
    store<f32>(left + (<usize>i << 2), <f32>l);
    store<f32>(right + (<usize>i << 2), <f32>r);
    if (Math.abs(l) > peak) peak = Math.abs(l);
    if (Math.abs(r) > peak) peak = Math.abs(r);
  }

  display[0] = <f32>playStyle();
  display[1] = lead ? <f32>lead!.idx : -1;
  display[2] = lead ? <f32>lead!.cur : 0;
  display[3] = lead ? <f32>lead!.vb : 0;
  display[4] = lead ? <f32>lead!.fn_ : 0;
  display[5] = lead ? <f32>lead!.beta : 0;
  for (let i = 0; i < 4; i++) display[6 + i] = strings[i].active ? <f32>(strings[i].held ? 1.0 : 0.4) : 0;
  display[10] = <f32>peak;
}

// ---- hooks for fit/ and tests/: the fitter plays the very code the plugin runs ----
export function labGesture(violin: i32, style: i32, i: i32, value: f64): void { gest[(violin * NSTYLE + style) * NG + i] = value; }
export function labBody(i: i32, value: f64): void {
  if (i >= bodyNow.length) { bodyNowR[i - bodyNow.length] = value; return; }
  bodyNow[i] = value;
  bodyNowR[i] = value; // one set given: both sides alike, a second set overrides the right
}
export function labDesign(): void { designBody(curSize); }
export function labRoom(mix: f64, rt: f64): void { roomMix[0] = mix; roomMix[1] = mix; roomRt[0] = rt; roomRt[1] = rt; }
export function labVibrato(cents: f64, rate: f64, delay: f64): void { labDepth = cents; labRate = rate; labDelay = delay; }
export function labWood(q: f64, mix: f64): void { woodQ = q; woodMix = mix; loadBody(curBody); }
export function labDry(on: i32): void { dry = on != 0; }
export function labAsRecorded(on: i32): void { labRecorded = on != 0; }
export function labSeed(v: i32): void { seed = <u32>v | 1; }
export function labPeek(string: i32, what: i32): f64 {
  const s = strings[string];
  if (what == 3) return <f64>s.slips;
  return what == 0 ? s.fix : what == 1 ? s.stuck * s.target : (s.clock - s.lastSlip) * s.target;
}
