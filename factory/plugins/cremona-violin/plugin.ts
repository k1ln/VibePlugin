// ---- Plugin ABI (src/WasmAbi.h) --------------------------------------
const MAX_FRAMES: i32 = 8192;
const inBuf = new StaticArray<f32>(MAX_FRAMES * 2);
const outBuf = new StaticArray<f32>(MAX_FRAMES * 2);
const params = new StaticArray<f32>(64);
const display = new StaticArray<f32>(16);
const NUM_PARAMS: i32 = 15;
// 0 pressure, 1 bow velocity, 2 bow position, 3 vibrato rate, 4 vibrato depth, 5 resonance, 6 bow noise,
// 7 damping, 8 reverb, 9 volume, 10 human player, 11 articulation (bowed, tremolo, pizzicato),
// 12 Devil's Trill (0 stop, 1 whole sonata, 2..4 one movement),
// 13 voices (1 = one solo instrument with slurs; more = polyphonic, and the sonata with its accompaniment),
// 14 instrument (0 auto, 1 violin, 2 viola, 3 cello)
const P_HUMAN: i32 = 10, P_ARTIC: i32 = 11, P_PLAY: i32 = 12, P_VOICES: i32 = 13, P_INSTRUMENT: i32 = 14;
const DEFAULTS: StaticArray<f32> = [50, 55, 11, 5.6, 20, 85, 25, 30, 0, 82, 100, 0, 0, 8, 0];

// The instruments are one model. A viola or cello is a violin played back slower: built for 1.5 or 3
// times the sample rate, it sounds a fifth or a twelfth lower, with a body to match.
const VIOLIN: i32 = 0, VIOLA: i32 = 1, CELLO: i32 = 2;
const SLOWER: StaticArray<f64> = [1.0, 1.5, 3.0];
const LOWER: StaticArray<f64> = [0.0, 7.019550008653875, 19.019550008653875]; // semitones
const LOWEST: StaticArray<f64> = [55.0, 48.0, 36.0];
const HIGHEST: StaticArray<f64> = [100.0, 93.0, 81.0];
const FIRST: StaticArray<i32> = [0, 8, 11]; // voices of each instrument in the pool
const COUNT: StaticArray<i32> = [8, 3, 3];
const VOICES: i32 = 14;

class Voice {
  id: i32 = -1;       // the note that holds it, -1 none
  part: i32 = -1;     // the MIDI part that used it last
  pitch: f64 = -100;  // the last note, as heard
  level: f64 = 1;     // how hard the last note was struck
  since: f64 = 0;     // when the note started, in samples
  awake: bool = false;
  quiet: i32 = 0;     // samples of silence since the last note
  panL: f32 = 1; panR: f32 = 1;
  constructor(public violin: Violin, public kind: i32) {}

  note(m: f64, mode: f64, time: f64, string: i32, second: f64): void {
    const k = SLOWER[this.kind], shift = LOWER[this.kind];
    let a = m + shift, b = second > 0.0 ? second + shift : 0.0;
    if (Math.abs(a - Math.round(a)) < 0.05) a = Math.round(a); // so that open strings are recognised
    if (b > 0.0 && Math.abs(b - Math.round(b)) < 0.05) b = Math.round(b);
    this.awake = true; this.quiet = 0;
    this.violin.fire(EV_NOTE, a, mode, time / k, string, b);
  }
  lift(time: f64): void { this.violin.fire(EV_LIFT, time / SLOWER[this.kind], 0, 0, -1, 0); }
  dynamic(level: f64, time: f64): void { this.violin.fire(EV_DYN, level, time / SLOWER[this.kind], 0, -1, 0); }
  vibrato(depth: f64): void { this.violin.fire(EV_VIB, depth, SLOWER[this.kind], 0, -1, 0); }
  tremolo(rate: f64): void { this.violin.fire(EV_TREM, rate * SLOWER[this.kind], 0, 0, -1, 0); }
  pluck(m: f64, velocity: f64): void {
    this.awake = true; this.quiet = 0;
    this.violin.fire(EV_PLUCK, m + LOWER[this.kind], velocity, 0, -1, 0);
  }
}

const voices = new Array<Voice>();
let solo: Violin | null = null;    // voice 0: the violin that plays the sonata
const movements = new Array<Performance>();
const cues = new Array<Array<Cue>>(); // the accompaniment of each movement
let cue = 0;
let first = true;
let playParam = 0;
let movement = -1;    // the movement that plays, -1 none
let lastMovement = -1;
let pause = 0;        // frames of silence before the next movement
let artic = 0;
let poly = 8;         // the voices knob
let shown = 0;        // the voice on the display
let clock: f64 = 0;
let sampleRate: f64 = 48000;
let depthParam: f32 = -1; // the vibrato depth knob at the last block
let depthWheel: f64 = -1; // the mod wheel, until the knob moves again
const voiceL = new StaticArray<f32>(MAX_FRAMES);
const voiceR = new StaticArray<f32>(MAX_FRAMES);

// one voice: held keys, the last one sounds
// expression (CC 11): of every MIDI part and of all together, 1 = as struck
const expression = new StaticArray<f64>(16);
let expressionAll: f64 = 1;
function resetExpression(): void {
  for (let i = 0; i < 16; i++) expression[i] = 1;
  expressionAll = 1;
}
// a voice's note takes a new expression
function swell(v: Voice): void {
  v.dynamic(Math.max(0.02, v.level * expression[max(v.part, 0)] * expressionAll), 0.03);
}

const held = new StaticArray<i32>(32);
const pitches = new StaticArray<f64>(32);
let keys = 0;

export function getInputPtr(): usize { return changetype<usize>(inBuf); }
export function getOutputPtr(): usize { return changetype<usize>(outBuf); }
export function getParamsPtr(): usize { return changetype<usize>(params); }
export function getNumParams(): i32 { return NUM_PARAMS; }
export function getDisplayPtr(): usize { return changetype<usize>(display); }

export function init(rate: f32, maxFrames: i32, channels: i32): void {
  sampleRate = <f64>rate;
  voices.length = 0;
  // violins sit from the middle to both sides, violas and cellos to the right
  const left: StaticArray<f32> = [1.0, 1.0, 0.5, 0.95, 0.65, 0.85, 0.75, 0.6, 0.7, 0.6, 0.8, 0.6, 0.75, 0.5];
  const right: StaticArray<f32> = [1.0, 0.55, 1.0, 0.7, 0.95, 0.75, 0.9, 1.0, 1.0, 0.95, 0.9, 1.0, 0.95, 1.0];
  for (let i = 0; i < VOICES; i++) {
    const kind = i < FIRST[VIOLA] ? VIOLIN : i < FIRST[CELLO] ? VIOLA : CELLO;
    const v = new Voice(new Violin(sampleRate * SLOWER[kind]), kind);
    v.panL = left[i]; v.panR = right[i];
    v.vibrato(1.0);
    voices.push(v);
  }
  solo = voices[0].violin;
  voices[0].awake = true;
  if (movements.length == 0) {
    const player = new Player();
    const pieces = sonata();
    for (let i = 0; i < pieces.length; i++) {
      const marks = new Array<f64>();
      movements.push(perform(pieces[i], player, marks));
      const list = new Array<Cue>();
      for (let part = 0; part < 3; part++) accompany(part, accompaniment(i, part), marks, list);
      cues.push(byTime(list));
    }
  }
  for (let i = 0; i < NUM_PARAMS; i++) params[i] = DEFAULTS[i];
  first = true; playParam = 0; movement = -1; pause = 0; artic = 0; keys = 0; poly = 8; shown = 0; clock = 0;
  depthParam = -1; depthWheel = -1;
  resetExpression();
}

// violin II, violin III, cello: where the sonata's parts play
function partVoice(part: i32): Voice { return voices[part == 2 ? FIRST[CELLO] : part + 1]; }

function startMovement(m: i32): void {
  movement = m;
  cue = 0;
  shown = 0;
  solo!.load(movements[m], 0.06);
  for (let part = 0; part < 3; part++) partVoice(part).vibrato(0.6);
}

function releaseAll(time: f64): void {
  for (let i = 0; i < voices.length; i++) {
    voices[i].id = -1;
    voices[i].lift(time);
  }
  keys = 0;
}

function stopScore(): void {
  if (movement < 0) return;
  movement = -1; pause = 0;
  solo!.stop();
  for (let i = 0; i < voices.length; i++) voices[i].vibrato(1.0);
  releaseAll(0.09);
}

// Which instrument plays a note: the one the id names (the MIDI player), else the knob, else by range.
function instrumentOf(id: i32, m: f64): i32 {
  const named = (id >> 11) & 7;
  if (named > 0) return named - 1;
  const knob = <i32>(params[P_INSTRUMENT] + 0.5);
  if (knob > 0) return knob - 1;
  return m < 55.0 ? CELLO : VIOLIN;
}

// The voice for a new note. A MIDI part that already holds an older note of the same instrument slurs
// into the new one; else a free voice, preferably the one this part used; else the oldest is taken.
function allocate(kind: i32, part: i32, m: f64): Voice {
  let slur = -1, free = -1, oldest = -1, total = 0;
  let near: f64 = 1e9, best: f64 = 1e9;
  for (let i = 0; i < voices.length; i++) {
    const v = voices[i];
    if (v.id >= 0) {
      total++;
      if (oldest < 0 || v.since < voices[oldest].since) oldest = i;
    }
    if (v.kind != kind) continue;
    const distance = Math.abs(v.pitch - m);
    if (v.id >= 0) {
      if (part > 0 && v.part == part && clock - v.since > 0.03 * sampleRate && distance < near) { near = distance; slur = i; }
    } else {
      const cost = (v.part == part ? 0.0 : v.part < 0 ? 100.0 : 200.0) + (v.pitch < 0.0 ? 90.0 : distance);
      if (cost < best) { best = cost; free = i; }
    }
  }
  if (slur >= 0) return voices[slur];
  if (free >= 0 && total < poly) return voices[free];
  // full: take the oldest note, of this instrument if the instrument is what ran out
  if (free < 0) {
    oldest = FIRST[kind];
    for (let i = FIRST[kind]; i < FIRST[kind] + COUNT[kind]; i++) if (voices[i].since < voices[oldest].since) oldest = i;
  }
  const v = voices[oldest < 0 ? FIRST[kind] : oldest];
  v.id = -1;
  v.lift(0.02);
  return v.kind == kind || free < 0 ? v : voices[free];
}

export function noteOn(id: i32, freq: f32, velocity: f32): void {
  stopScore();
  let m: f64 = 69.0 + 12.0 * Math.log2(<f64>freq / 440.0);
  // the frequency arrives as f32: snap to the semitone, so that an open string is recognised
  if (Math.abs(m - Math.round(m)) < 0.001) m = Math.round(m);
  const kind = instrumentOf(id, m);
  m = clampf(m, LOWEST[kind], HIGHEST[kind]);
  const vel = 0.15 + <f64>velocity * 1.35;

  if (poly <= 1) { // one instrument: keys held down slur into each other
    const v = voices[FIRST[kind]];
    if (keys > 0 && shown != FIRST[kind]) { voices[shown].lift(0.05); keys = 0; }
    shown = FIRST[kind];
    removeKey(id);
    if (keys == 32) removeKey(held[0]);
    const prev: f64 = keys > 0 ? pitches[keys - 1] : -1.0;
    held[keys] = id; pitches[keys] = m; keys++;
    const glide = 0.025 + 0.004 * Math.abs(m - (prev < 0.0 ? m : prev));
    if (artic == 2) { v.pluck(m, vel); return; }
    v.part = 0; v.level = vel;
    v.dynamic(vel * expression[0] * expressionAll, 0.02);
    v.tremolo(artic == 1 ? 11.0 : 0.0);
    if (prev >= 0.0) v.note(m, 1, glide, -1, 0);
    else v.note(m, 0, 0.04, -1, 0);
    return;
  }

  const part = (id >> 7) & 15;
  for (let i = 0; i < voices.length; i++) if (voices[i].id == id) { voices[i].id = -1; voices[i].lift(0.02); }
  const v = allocate(kind, part, m);
  const slur = v.id >= 0;
  const glide = 0.02 + 0.002 * Math.abs(m - v.pitch);
  v.id = id; v.part = part; v.since = clock;
  shown = voices.indexOf(v);
  if (artic == 2) { v.pitch = m; v.pluck(m, vel); return; }
  v.level = vel;
  v.dynamic(vel * expression[part] * expressionAll, 0.02);
  v.tremolo(artic == 1 ? 11.0 : 0.0);
  v.note(m, slur ? 1.0 : 0.0, slur ? glide : 0.028, -1, 0);
  v.pitch = m;
}

function removeKey(id: i32): i32 {
  for (let i = 0; i < keys; i++) {
    if (held[i] != id) continue;
    for (let j = i; j < keys - 1; j++) { held[j] = held[j + 1]; pitches[j] = pitches[j + 1]; }
    keys--;
    return i == keys ? 1 : 0; // was it the key that sounds?
  }
  return -1;
}

export function noteOff(id: i32): void {
  if (poly <= 1) {
    const top = removeKey(id);
    if (top < 0 || artic == 2 || movement >= 0) return;
    const v = voices[shown];
    if (keys == 0) v.lift(0.07);
    else if (top == 1) v.note(pitches[keys - 1], 1, 0.035, -1, 0);
    return;
  }
  for (let i = 0; i < voices.length; i++) {
    const v = voices[i];
    if (v.id != id) continue;
    v.id = -1;
    if (artic != 2) v.lift(0.07);
  }
}

export function controlChange(num: i32, value: f32): void {
  if (num == 1) depthWheel = <f64>value * 60.0;                             // mod wheel: vibrato depth
  else if (num == 2) {                                                     // breath: the loudness itself
    for (let i = 0; i < voices.length; i++) if (voices[i].awake) voices[i].dynamic(0.1 + <f64>value * 1.4, 0.03);
  } else if (num == 11) {                                                  // expression: 100 = as struck
    expressionAll = <f64>value * 1.27;
    for (let i = 0; i < voices.length; i++) if (voices[i].awake) swell(voices[i]);
  } else if (num == 121) resetExpression();                                // reset controllers
  else if (num == 123 || num == 120) releaseAll(0.05);                    // all notes off
}

// The gallery's MIDI player: a controller for one of the parts it plays (the note ids carry the part).
export function partControl(part: i32, num: i32, value: f32): void {
  if (num == 121) { resetExpression(); return; }
  if (num != 11 || part < 0 || part > 15) return;
  expression[part] = <f64>value * 1.27;
  for (let i = 0; i < voices.length; i++) if (voices[i].awake && voices[i].part == part) swell(voices[i]);
}

export function process(numFrames: i32): void {
  if (params[4] != depthParam) { depthParam = params[4]; depthWheel = -1; }
  for (let i = 0; i <= P_HUMAN; i++) {
    let value = <f64>params[i];
    if (i == 4 && depthWheel >= 0.0) value = depthWheel;
    for (let k = 0; k < voices.length; k++) voices[k].violin.setParam(i, value, first);
  }
  first = false;
  const count = max(1, min(8, <i32>(params[P_VOICES] + 0.5)));
  if (count != poly) {
    stopScore();
    releaseAll(0.05);
    poly = count; shown = 0;
  }
  const a = <i32>(params[P_ARTIC] + 0.5);
  if (a != artic) {
    artic = a;
    if (movement < 0) for (let i = 0; i < voices.length; i++) voices[i].tremolo(artic == 1 ? 11.0 : 0.0);
  }
  const play = <i32>(params[P_PLAY] + 0.5);
  if (play != playParam) {
    playParam = play;
    const start = play >= 1 && play <= 4;
    // A key stops the score, and the window then sets Play back to 0: that key stays held.
    if (start || movement >= 0) stopScore();
    if (start) {
      releaseAll(0.05);
      lastMovement = play == 1 ? movements.length - 1 : play - 2;
      startMovement(play == 1 ? 0 : play - 2);
    }
  }
  const lead = solo!;
  if (movement >= 0 && !lead.playing) { // a movement ended: a breath, then the next
    if (movement >= lastMovement) { movement = -1; for (let i = 0; i < voices.length; i++) voices[i].vibrato(1.0); }
    else if (pause == 0) pause = <i32>(sampleRate * 2.0);
    else {
      pause -= numFrames;
      if (pause <= 0) { pause = 0; startMovement(movement + 1); }
    }
  }
  if (movement >= 0 && lead.playing) { // the accompaniment follows the solo violin's clock
    const list = cues[movement];
    const now = lead.time + <f64>numFrames / sampleRate;
    for (; cue < list.length && list[cue].t <= now; cue++) {
      if (poly <= 1) continue;
      const c = list[cue];
      const v = partVoice(c.part);
      if (c.type == EV_NOTE) v.note(c.a, c.b, c.c, c.d, c.e);
      else if (c.type == EV_LIFT) v.lift(c.a);
      else if (c.type == EV_DYN) v.dynamic(c.a, c.b);
      else if (c.type == EV_VIB) v.vibrato(c.a);
    }
  }

  const outL = changetype<usize>(outBuf), outR = outL + (<usize>MAX_FRAMES << 2);
  lead.render(outL, outR, numFrames); // voice 0 writes, the others add
  const fromL = changetype<usize>(voiceL), fromR = changetype<usize>(voiceR);
  let others = 0;
  for (let k = 1; k < voices.length; k++) {
    const v = voices[k];
    if (!v.awake) continue;
    others++;
    v.violin.render(fromL, fromR, numFrames);
    let peak: f32 = 0;
    for (let i = 0; i < numFrames; i++) {
      const o = <usize>i << 2;
      const l = load<f32>(fromL + o), r = load<f32>(fromR + o);
      peak = <f32>Mathf.max(peak, Mathf.abs(l) + Mathf.abs(r));
      store<f32>(outL + o, load<f32>(outL + o) + l * v.panL);
      store<f32>(outR + o, load<f32>(outR + o) + r * v.panR);
    }
    // a voice that has rung out costs nothing until its next note
    if (v.id < 0 && movement < 0 && peak < 4e-5) {
      v.quiet += numFrames;
      if (<f64>v.quiet > 0.5 * sampleRate) v.awake = false;
    } else v.quiet = 0;
  }
  if (others > 0) { // many instruments together: round off what would clip
    for (let i = 0; i < numFrames; i++) {
      const o = <usize>i << 2;
      store<f32>(outL + o, soften(load<f32>(outL + o)));
      store<f32>(outR + o, soften(load<f32>(outR + o)));
    }
  }
  clock += <f64>numFrames;

  // for the GUI: the solo violin while the sonata plays, else the voice of the newest note
  const voice = voices[movement >= 0 ? 0 : shown];
  const v = voice.violin;
  let sounding = 0;
  for (let k = 0; k < voices.length; k++) if (voices[k].awake && voices[k].violin.gate) sounding++;
  display[0] = <f32>(movement + 1);
  display[1] = movement >= 0 ? <f32>Math.max(0.0, v.time) : 0;
  display[2] = movement >= 0 ? <f32>movements[movement].seconds : 0;
  display[3] = <f32>v.lead;
  display[4] = <f32>v.v2;
  display[5] = <f32>v.bowPos;
  display[6] = <f32>v.level;
  for (let i = 0; i < 4; i++) {
    const s = v.strings[i];
    display[7 + i] = <f32>Math.sqrt(s.energy);
    display[11 + i] = <f32>(s.pitch - LOWER[voice.kind]);
  }
  const flags: i32 = (v.gate ? 1 : 0) + 2 * sounding + 100 * voice.kind;
  display[15] = <f32>flags;
}

@inline function soften(x: f32): f32 {
  const a = Mathf.abs(x);
  if (a <= 0.75) return x;
  const y: f32 = 0.75 + 0.24 * <f32>Math.tanh((<f64>a - 0.75) / 0.24);
  return x < 0 ? -y : y;
}
