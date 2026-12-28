// ---- the plugin: controls, keys, strings, room --------------------------------
const NUM_PARAMS: i32 = 16;
const P_STYLE = 0, P_VIOLIN = 1, P_PRESS = 2, P_POS = 3, P_SPEED = 4, P_NOISE = 5, P_ATTACK = 6, P_RELEASE = 7;
const P_VDEPTH = 8, P_VRATE = 9, P_BRIGHT = 10, P_SIZE = 11, P_ROOM = 12, P_MODE = 13, P_LEVEL = 14, P_DYN = 15;

const inBuf: StaticArray<f32> = new StaticArray<f32>(MAX_FRAMES * 2);
const outBuf: StaticArray<f32> = new StaticArray<f32>(MAX_FRAMES * 2);
const params: StaticArray<f32> = new StaticArray<f32>(64);
const display: StaticArray<f32> = new StaticArray<f32>(16);
const mono: StaticArray<f64> = new StaticArray<f64>(MAX_FRAMES);

let curBody = -1;
const roomMix: StaticArray<f64> = new StaticArray<f64>(2);
const roomRt: StaticArray<f64> = new StaticArray<f64>(2);
const mute = new Biquad();  // the sordino: a weight on the bridge takes the top away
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

// room: four delay lines in a lossless mix, one-pole damped
const FDN_LEN: i32 = 16384;
const fdn: StaticArray<f64> = new StaticArray<f64>(FDN_LEN * 4);
const fdnAt = new StaticArray<i32>(4);
const fdnLp = new StaticArray<f64>(4);
const fdnGain = new StaticArray<f64>(4);
let fdnPos = 0;

export function getInputPtr(): usize { return changetype<usize>(inBuf); }
export function getOutputPtr(): usize { return changetype<usize>(outBuf); }
export function getParamsPtr(): usize { return changetype<usize>(params); }
export function getNumParams(): i32 { return NUM_PARAMS; }
export function getDisplayPtr(): usize { return changetype<usize>(display); }

function loadBody(b: i32): void {
  curBody = b;
  player = b;
  for (let i = 0; i < bodyNow.length; i++) bodyNow[i] = unchecked(BODIES[b * bodyNow.length + i]);
  designBody(curSize);
}

export function init(rate: f32, maxFrames: i32, channels: i32): void {
  sr = <f64>rate;
  over = sr < 70000.0 ? 2 : 1;
  dt = 1.0 / (sr * <f64>over);
  for (let i = 0; i < 2 * NSTYLE * NG; i++) gest[i] = unchecked(GESTURES[i]);
  strings.length = 0;
  for (let i = 0; i < 4; i++) { const s = new Str(); s.idx = i; s.midi = 12.0 * Math.log2(OPEN_HZ[i] / 440.0) + 69.0; strings.push(s); }
  bodyEq.length = 0;
  for (let i = 0; i < NPEAK + 2; i++) bodyEq.push(new Biquad());
  for (let i = 0; i < NUM_PARAMS; i++) params[i] = PDEF[i];
  curSize = 1.0;
  for (let b = 0; b < 2; b++) { roomMix[b] = unchecked(ROOM_MIX[b]); roomRt[b] = unchecked(ROOM_RT[b]); }
  muteOn = -1.0; mute.clear();
  loadBody(0);
  const ms: StaticArray<f64> = [0.0137, 0.0191, 0.0233, 0.0311];
  for (let i = 0; i < 4; i++) fdnAt[i] = min(FDN_LEN - 1, <i32>(ms[i] * sr));
  fdn.fill(0); fdnLp.fill(0);
  keys = 0; keyStyle = -1; styleParam = -1; dry = false; expression = 1.0; volume = 1.0; dynCtl = -1.0; dynKnob = -1.0; wheel = -1.0; bend = 0.0; outGain = 1.0;
  labDepth = -1.0; labDelay = -1.0;
  seed = 0x2545f491;
  controls();
  dynKnob = -1.0; // a restored session writes its knobs after this: that is not a hand on the knob
  styleParam = -1;
}

function controls(): void {
  uPress = Math.pow(3.0, <f64>params[P_PRESS] - 0.5);
  uPos = Math.pow(3.0, <f64>params[P_POS] - 0.5);
  uSpeed = Math.pow(3.0, <f64>params[P_SPEED] - 0.5);
  uNoise = <f64>params[P_NOISE] * 2.0;
  uAttack = Math.pow(6.0, <f64>params[P_ATTACK] - 0.5);
  uRelease = Math.pow(6.0, <f64>params[P_RELEASE] - 0.5);
  uVibDepth = wheel >= 0.0 ? wheel * 3.0 : <f64>params[P_VDEPTH];
  const knob = <f64>params[P_DYN];
  if (dynKnob < 0.0) dynKnob = knob;
  else if (Math.abs(knob - dynKnob) > 0.001) { dynKnob = knob; setDynamic(knob); }
  uVibRate = <f64>params[P_VRATE];
  uBright = <f64>params[P_BRIGHT];
  const b = <i32>(params[P_VIOLIN] + 0.5);
  const size = <f64>params[P_SIZE];
  if (b != curBody || Math.abs(size - curSize) > 0.002) { curSize = size; loadBody(b); }
  const s = <i32>(params[P_STYLE] + 0.5);
  if (s != styleParam) { styleParam = s; keyStyle = -1; }
}

// piano to forte, without a step: every held note follows
function setDynamic(d: f64): void {
  dynCtl = clamp(d, 0.0, 1.0);
  for (let i = 0; i < 4; i++) if (strings[i].held) strings[i].dyn = dynCtl;
}

function playStyle(): i32 { return keyStyle >= 0 ? keyStyle : min(NSTYLE - 1, max(0, styleParam)); }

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
    sound(id, midi, dyn, from != null, from);
    return;
  }
  for (let i = 0; i < 4; i++) if (strings[i].held && strings[i].id == id) release(strings[i]);
  sound(id, midi, dyn, false, null);
}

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
      for (let i = 0; i < 4; i++) if (strings[i].held) { sound(held[keys - 1], heldMidi[keys - 1], heldVel[keys - 1], true, strings[i]); return; }
    }
    if (keys == 0) for (let i = 0; i < 4; i++) release(strings[i]);
    return;
  }
  for (let i = 0; i < 4; i++) if (strings[i].held && strings[i].id == id) release(strings[i]);
}

export function controlChange(num: i32, value: f32): void {
  if (num == 1 || num == 2) setDynamic(<f64>value);          // mod wheel or breath: piano to forte
  else if (num == 11) expression = <f64>value;               // expression: volume
  else if (num == 129) wheel = <f64>value > 0.02 ? <f64>value : -1.0; // aftertouch: vibrato depth
  else if (num == 128) bend = <f64>value * 2.0;
  else if (num == 121) { wheel = -1.0; bend = 0.0; dynCtl = -1.0; expression = 1.0; }
  else if (num == 120 || num == 123) { keys = 0; for (let i = 0; i < 4; i++) release(strings[i]); }
  controls();
}

@inline function soften(x: f64): f64 {
  const a = Math.abs(x);
  if (a <= 0.8) return x;
  const y = 0.8 + 0.2 * Math.tanh((a - 0.8) * 5.0);
  return x < 0 ? -y : y;
}

export function process(numFrames: i32): void {
  controls();
  mono.fill(0, 0, numFrames);
  let lead: Str | null = null;
  for (let i = 0; i < 4; i++) {
    const s = strings[i];
    if (!s.active) continue;
    s.midi += bend - s.bent; s.cur += bend - s.bent; s.bent = bend;
    runString(s, mono, numFrames);
    if (!lead || s.age < lead!.age) lead = s;
  }
  if (!dry) for (let i = 0; i < bodyEq.length; i++) bodyEq[i].run(mono, numFrames);
  if (!dry && playStyle() == S_SORD) {
    const f = G(S_SORD, G_MUTE);
    if (f != muteOn) { muteOn = f; mute.lowpass(f, 0.8); }
    mute.run(mono, numFrames);
  }

  const gain = dry ? 1.0 : outGain * Math.pow(10.0, (<f64>params[P_LEVEL] - 0.75) * 40.0 / 20.0);
  const wet = dry ? 0.0 : roomMix[curBody] * <f64>params[P_ROOM] * 2.0;
  const rt = roomRt[curBody];
  for (let k = 0; k < 4; k++) fdnGain[k] = Math.pow(10.0, -3.0 * <f64>fdnAt[k] / (rt * sr));
  const left = changetype<usize>(outBuf), right = left + (<usize>MAX_FRAMES << 2);
  let peak = 0.0;
  for (let i = 0; i < numFrames; i++) {
    volume += (expression - volume) * 0.002;
    const x = unchecked(mono[i]) * gain * volume;
    const r0 = fdn[(fdnPos - fdnAt[0]) & (FDN_LEN - 1)];
    const r1 = fdn[FDN_LEN + ((fdnPos - fdnAt[1]) & (FDN_LEN - 1))];
    const r2 = fdn[FDN_LEN * 2 + ((fdnPos - fdnAt[2]) & (FDN_LEN - 1))];
    const r3 = fdn[FDN_LEN * 3 + ((fdnPos - fdnAt[3]) & (FDN_LEN - 1))];
    fdnLp[0] += (r0 * fdnGain[0] - fdnLp[0]) * 0.6;
    fdnLp[1] += (r1 * fdnGain[1] - fdnLp[1]) * 0.6;
    fdnLp[2] += (r2 * fdnGain[2] - fdnLp[2]) * 0.6;
    fdnLp[3] += (r3 * fdnGain[3] - fdnLp[3]) * 0.6;
    const s = 0.5 * (fdnLp[0] + fdnLp[1] + fdnLp[2] + fdnLp[3]);
    fdn[fdnPos] = x + fdnLp[0] - s;
    fdn[FDN_LEN + fdnPos] = x + fdnLp[1] - s;
    fdn[FDN_LEN * 2 + fdnPos] = x + fdnLp[2] - s;
    fdn[FDN_LEN * 3 + fdnPos] = x + fdnLp[3] - s;
    fdnPos = (fdnPos + 1) & (FDN_LEN - 1);
    let l = x + wet * (r0 - r1 + r2 - r3) * 0.7;
    let r = x + wet * (r0 + r1 - r2 - r3) * 0.7;
    if (!dry) { l = soften(l); r = soften(r); }
    store<f32>(left + (<usize>i << 2), <f32>l);
    store<f32>(right + (<usize>i << 2), <f32>r);
    if (Math.abs(l) > peak) peak = Math.abs(l);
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
export function labBody(i: i32, value: f64): void { bodyNow[i] = value; }
export function labDesign(): void { designBody(curSize); }
export function labRoom(mix: f64, rt: f64): void { roomMix[0] = mix; roomMix[1] = mix; roomRt[0] = rt; roomRt[1] = rt; }
export function labVibrato(cents: f64, rate: f64, delay: f64): void { labDepth = cents; labRate = rate; labDelay = delay; }
export function labDry(on: i32): void { dry = on != 0; }
export function labSeed(v: i32): void { seed = <u32>v | 1; }
export function labPeek(string: i32, what: i32): f64 {
  const s = strings[string];
  return what == 0 ? s.fix : what == 1 ? s.stuck * s.target : (s.clock - s.lastSlip) * s.target;
}
