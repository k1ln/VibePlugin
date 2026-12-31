// ---- Rosewood Strings: a string orchestra, every player computed ------------
// Each player has four strings and a bow of their own (violin.ts), comes in a little before or after the others, is
// tuned a little differently and has a vibrato of their own. Players of one kind share the filters of the wood.
const NUM_PARAMS: i32 = 64;
const P_WHO = 0, P_STYLE = 1, P_COUNT = 2, P_TIME = 3, P_TUNE = 4, P_VDEPTH = 5, P_VRATE = 6, P_START = 7, P_PRESS = 8, P_POS = 9, P_BRIGHT = 10;
const P_NOISE = 11, P_BITE = 12, P_VARY = 13, P_RES = 14, P_RING = 15, P_HALL = 16, P_LENGTH = 17, P_DAMP = 18, P_WIDTH = 19, P_LEVEL = 20, P_DYN = 21;
const P_MIX = 22; // solo, violins I, violins II, violas, cellos, basses
const P_HANDS = 28, P_HANDRATES = 38, P_WARM = 48, P_FROM = 49, P_OFTEN = 50, P_ANSWER = 51, P_WIDE = 52, P_ARM = 53, P_SLIDE = 54, P_STAGE = 55, P_BOND = 56, P_PLANE = 57, P_CATCH = 58, P_ROSIN = 59, P_RAYS = 60, P_STROKE = 61, P_SHINE = 62, P_LOW = 63; // vibrato and its speed, for each of the ten sections and single players by itself
const DEFAULTS: StaticArray<f32> = [0, 0, 1, 1.0, 1.0, 1, 1, 0.5, 0.5, 0.5, 0, 0, 0, 0.5, 0.75, 0.5, 0.72, 0.45, 0.45, 1, 0.75, 0.5, 0.75, 0.75, 0.75, 0.75, 0.75, 0.75, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0.5, 0.4, 0.5, 1, 8, 0.5, 0, 0.5, 0.5, 0.5, 0.0, 0.0, 0.6, 1.0, 0.6, 1.0];

// sections, in the order of "midiParts": solo violin, violins I, violins II, violas, cellos, basses, then one player each: violin 2, violin 3, viola, cello
const NSEC: i32 = 10;
const COUNT: StaticArray<i32> = [1, 8, 7, 5, 4, 2, 1, 1, 1, 1];
const KIND: StaticArray<i32> = [0, 0, 0, 1, 2, 3, 0, 0, 1, 4];   // violin, viola, cello, bass; 4: a cello playing alone (fit/cello.py)
// The players who sit alone: each has their own left hand, or three violins would swing like one. Speed and width of the vibrato against the soloist's.
const ONE_RATE: StaticArray<f64> = [1, 1, 1, 1, 1, 1, 0.9, 0.96, 0.95, 1], ONE_DEPTH: StaticArray<f64> = [1, 1, 1, 1, 1, 1, 0.88, 0.72, 0.95, 1];
const CHAIR: StaticArray<i32> = [0, 1, 2, 3, 4, 5, 2, 2, 3, 4];  // whose fader
// where they sit, seen from the hall: -1 left, 1 right; and how wide the group is
const SEAT: StaticArray<f64> = [-0.12, -0.62, -0.18, 0.28, 0.6, 0.78, -0.5, 0.2, 0.3, 0.55];
const SPAN: StaticArray<f64> = [0, 0.32, 0.3, 0.24, 0.22, 0.1, 0, 0, 0, 0];
const BACK: StaticArray<f64> = [0.0, -0.8, -1.2, -2.2, -1.4, -3.4, 0.0, -0.5, -0.5, -0.3]; // how far behind the soloist (m)
const MIX: StaticArray<f64> = [8.3, -3.5, -4.5, -5.0, -3.5, -7.0, 5.7, 5.7, -6.0, -7.0]; // dB of the whole group against one player

const ALONE = 1.0; // dB: a section of one player lacks the others' brilliance
// the four families: open strings, vibrating length (m), tension (N), stiffness; how much larger than a violin the body acts
const K_HZ: StaticArray<f64> = [195.998, 293.665, 440.0, 659.255, 130.813, 195.998, 293.665, 440.0, 65.406, 97.999, 146.832, 220.0, 41.203, 55.0, 73.416, 97.999, 65.406, 97.999, 146.832, 220.0];
const K_LEN: StaticArray<f64> = [0.328, 0.375, 0.69, 1.05, 0.69];
const K_TEN: StaticArray<f64> = [44.0, 49.0, 55.0, 72.0, 52.0, 50.0, 50.0, 65.0, 125.0, 130.0, 135.0, 160.0, 270.0, 280.0, 290.0, 300.0, 125.0, 130.0, 135.0, 160.0];
const K_STIFF: StaticArray<f64> = [3.0e-5, 2.2e-5, 1.5e-5, 2.0e-5, 3.2e-5, 2.5e-5, 1.8e-5, 2.0e-5, 4.0e-5, 3.0e-5, 2.2e-5, 2.2e-5, 6.0e-5, 5.0e-5, 4.0e-5, 3.5e-5, 4.0e-5, 3.0e-5, 2.2e-5, 2.2e-5];
const K_SIZE: StaticArray<f64> = [1.0, 1.22, 2.45, 3.9, 2.45];
const K_TOP: StaticArray<f64> = [16000.0, 15000.0, 13000.0, 7000.0, 17500.0];
const K_GAIN: StaticArray<f64> = [15.2, 14.1, 2.7, 1.5];  // dB

const inBuf: StaticArray<f32> = new StaticArray<f32>(MAX_FRAMES * 2);
const outBuf: StaticArray<f32> = new StaticArray<f32>(MAX_FRAMES * 2);
const params: StaticArray<f32> = new StaticArray<f32>(64);
const display: StaticArray<f32> = new StaticArray<f32>(16);

const CHUNK: i32 = 64;
const ready: StaticArray<f32> = new StaticArray<f32>(CHUNK * 2);
let left_: i32 = 0;        // samples of ready not yet handed out
let clock: f64 = 0;        // samples computed so far

const EVENTS: i32 = 64;
class Player {
  sec: i32 = 0; kind: i32 = 0; nth: i32 = 0;
  strings: Str[] = []; arm: Arm = new Arm(); echo: Echoes = new Echoes();
  on: f64 = -10; off: f64 = -10; rest: f64 = 1; pace: f64 = 1; gap: f64 = 0.3; others: bool = false;
  lag: f64 = 0; tuning: f64 = 0; vibRate: f64 = 1; vibDepth: f64 = 1; gl: f64 = 0.7; gr: f64 = 0.7;
  // what the player has heard but not yet played, in order
  at: StaticArray<f64> = new StaticArray<f64>(EVENTS); id: StaticArray<i32> = new StaticArray<i32>(EVENTS);
  midi: StaticArray<f64> = new StaticArray<f64>(EVENTS); dyn: StaticArray<f64> = new StaticArray<f64>(EVENTS); // dyn < 0: let go
  head: i32 = 0; size: i32 = 0; last: f64 = 0;

  // One player: a key that comes while another is down may be the next note under the same bow (the old key goes up a moment later)
  // or a second string sounding with the first. It waits a fortieth of a second to find out.
  wId: i32 = 0; wMidi: f64 = 0; wDyn: f64 = 0; wAt: f64 = -1.0;
  wait(id: i32, midi: f64, dyn: f64): void { this.wId = id; this.wMidi = midi; this.wDyn = dyn; this.wAt = clock + 0.025 * sr; }
  goOn(): void { // no slur
    if (this.wAt < 0.0) return;
    this.wAt = -1.0; this.put(clock, this.wId, this.wMidi, this.wDyn);
  }
  slur(id: i32): bool { // the old key goes up: is a note waiting for its string?
    if (this.wAt < 0.0 || id == this.wId || this.size > 0) return false;
    const s = this.strings; let from: Str | null = null;
    for (let k = 0; k < 4; k++) if (s[k].held && s[k].id == id) from = s[k];
    if (!from) return false;
    this.wAt = -1.0; this.turn();
    const f = from!, open = 69.0 + 12.0 * Math.log2(OPEN_HZ[f.idx] / 440.0), m = this.wMidi;
    if (m > open - 0.4 && (Math.abs(m - f.midi) < 4.5 || f.idx == 3 || natural(m) == f.idx)) { f.age = 0; startNote(f, this.wId, m, this.wDyn, playStyle(), 1, true); }
    else { sound(this.wId, m, this.wDyn); release(f); }
    this.done(); return true;
  }

  put(t: f64, id: i32, midi: f64, dyn: f64): void {
    if (this.size == EVENTS) this.play(); // cannot fall that far behind
    this.last = Math.max(t, this.last); // never out of order: a late release would end the note after it
    const i = (this.head + this.size++) & (EVENTS - 1);
    this.at[i] = this.last; this.id[i] = id; this.midi[i] = midi; this.dyn[i] = dyn;
  }
  play(): void {
    const i = this.head; this.head = (i + 1) & (EVENTS - 1); this.size--;
    const id = this.id[i], s = this.strings;
    this.turn();
    for (let k = 0; k < 4; k++) if (s[k].held && s[k].id == id) release(s[k]);
    if (this.dyn[i] >= 0.0) sound(id, this.midi[i], this.dyn[i]);
    this.done();
  }
  // from here on the engine is this player
  turn(): void {
    arm = this.arm; strings = this.strings; lastOn = this.on; lastOff = this.off; lastRest = this.rest; lastPace = this.pace; lastGap = this.gap; lastOthers = this.others;
    uVibRate = <f64>params[P_VRATE] * this.vibRate * <f64>params[P_HANDRATES + this.sec]; uVibDepth = <f64>params[P_VDEPTH] * this.vibDepth * <f64>params[P_HANDS + this.sec];
    choose(this.kind, COUNT[this.sec] > 1); handDepth = K_HAND[this.kind] * (COUNT[this.sec] > 1 ? 0.8 : 1.0); handRate = K_HANDRATE[this.kind];
    const many = COUNT[this.sec] > 1, low = labRecorded || this.kind == 0 ? 0.0 : <f64>params[P_LOW];
    uLaw = low > 0.005; lawTop = this.kind == 3 ? 3 : 1; LAW[9] = K_SOFT[this.kind]; lawLight = 1.0 - low * (1.0 - K_LIGHT[this.kind]); lawTrim = low * K_LOWTRIM[this.kind]; lawShine = Math.pow(10.0, low * K_LOWSHINE[this.kind] / 20.0);
    if (uAnswer > 0.0) bridge(this.kind, K_SIZE[this.kind], K_TEN[this.kind * 4 + 2], K_LEN[this.kind]);
    evenMore = !many; if (!many && evenRow != this.sec) { evenRow = this.sec; const q = this.sec == 0 ? 0 : this.sec - 5; for (let i = 0; i < 50; i++) unchecked(EVEN_MORE[i] = CHAIR_EVEN[q * 50 + i]); }
    slideTime = 0.014; hillCut = this.kind == 4; uVary = 2.0 * <f64>params[P_VARY] * (hillCut ? 0.55 : 1.0);
    uStray = many ? SPREAD[1] : 1.0; uBitten = many ? SPREAD[2] : SPREAD[3]; uOwn = many ? 0.55 : 0.9; crowd = many ? 1.0 : 0.0;
    uSwing = many ? 0.5 : 1.0; // in a section every player leans in at another moment
    cry = this.kind == 0 && !many ? 1.0 + uBright : 0.0; hueDepth = this.kind == 4 ? 0.6 : 1.0; // (a low string turns rough sooner)
    topHz = many ? K_TOP[this.kind] : 17500.0; sleepAt = many ? 4e-3 : 1e-4; ringLoss = many ? 3.0 : 1.0;
  }
  done(): void { this.on = lastOn; this.off = lastOff; this.rest = lastRest; this.pace = lastPace; this.gap = lastGap; this.others = lastOthers; }
}
// the Low string bow knob: how much of the bow's weight is left in a loud note at 100 % (a heavy bow keeps a thick string from finding its tone), and what that takes from loudness and treble, given back (dB; violin, viola, cello, bass, the cello alone)
const K_LIGHT: StaticArray<f64> = [1.0, 0.7, 0.7, 0.5, 0.7], K_LOWTRIM: StaticArray<f64> = [0.0, -1.0, -2.8, -1.8, 0.0], K_LOWSHINE: StaticArray<f64> = [0.0, 5.0, 6.0, 3.0, 5.0];
export function labLaw(i: i32, v: f64): void { LAW[i] = v; }
const K_SOFT: StaticArray<f64> = [1.0, 2.2, 1.8, 1.5, 2.2]; // and its weight in a soft one
export function labSoft(k: i32, v: f64): void { K_SOFT[k] = v; }
export function labLow(i: i32, k: i32, v: f64): void { (i == 0 ? K_LIGHT : i == 1 ? K_LOWTRIM : K_LOWSHINE)[k] = v; }
const K_HAND: StaticArray<f64> = [1.0, 0.9, 0.76, 0.55, 0.76], K_HANDRATE: StaticArray<f64> = [1.0, 0.96, 0.92, 0.85, 0.92]; // cello: three cellists playing alone; viola and bass in between and below
// how far the overtones swell with the vibrato, and how uneven the bow's grip is (fit/weave.py; a cello so uneven would buzz): violin, viola, cello, bass, the cello alone
const K_SWAY: StaticArray<f64> = [1.3, 1.0, 0.6, 0.5, 0.3], K_WEAVE: StaticArray<f64> = [1.0, 0.8, 0.5, 0.4, 0.4];
// what the wood does to single notes of the solo violin, violins II and III, the viola and the cello who sit alone, taken back to within 1.5 dB (fit/chairs.py; dB, a semitone each from the lowest string)
const CHAIR_EVEN: StaticArray<f64> = [7.2, -1.3, -5.6, -0.4, 0.0, 3.0, -1.0, 5.5, -1.0, 3.6, 0.0, 0.0, 1.8, -5.6, -6.8, -4.8, -0.5, 2.2, 4.1, 7.4, -4.0, 7.6, 0.1, -0.5, 4.7, -4.0, -1.5, -5.0, -3.8, -0.8, -7.8, 0.0, -4.0, -1.8, -0.3, -2.1, 1.8, -3.8, 1.1, -3.2, -3.5, -2.0, -8.5, 4.6, -2.1, -0.9, 0.0, 0.0, 0.0, 0.0,
  7.2, -1.3, -5.6, -0.4, 0.0, 3.0, -1.0, 5.5, -1.0, 3.6, 0.0, 0.0, 1.8, -5.6, -6.8, -4.8, -0.5, 2.2, 4.1, 7.4, -4.0, 7.6, 0.1, -0.5, 4.7, -4.0, -1.5, -5.0, -3.8, -0.8, -7.8, 0.0, -4.0, -1.8, -0.3, -2.1, 1.8, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0,
  7.2, -1.3, -5.6, -0.4, 0.0, 3.0, -1.0, 5.5, -1.0, 3.6, 0.0, 0.0, 1.8, -5.6, -6.8, -4.8, -0.5, 2.2, 4.1, 7.4, -4.0, 7.6, 0.1, -0.5, 4.7, -4.0, -1.5, -5.0, -3.8, -0.8, -7.8, 0.0, -4.0, -1.8, -0.3, -2.1, 1.8, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0,
  1.7, 0.2, -1.6, 2.8, 4.2, 3.9, -1.1, -1.3, -1.7, -8.3, 1.9, -2.0, -0.2, -5.0, -3.1, -1.8, 0.6, 6.0, -0.0, 2.1, 1.3, 1.3, 0.3, -1.7, -0.2, 0.3, -5.6, -2.1, -2.2, -0.3, -4.3, -4.4, -2.9, -3.2, -5.6, -1.3, -1.0, 0.6, 4.3, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0,
  1.1, 0.4, -5.0, 0.1, -5.2, 0.2, -3.2, 1.1, -0.6, -2.7, 2.4, -3.1, -1.3, 2.9, -0.1, -0.2, -8.1, 0.9, -6.0, 0.8, -0.7, -3.9, 0.1, 1.4, -2.5, 3.3, -2.4, 0.6, 3.0, 1.9, -6.7, -3.6, -4.1, -0.3, -3.4, -1.9, -3.1, 4.9, 0.6, 0.5, 2.8, -2.6, -0.3, 4.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0];
let evenRow: i32 = -1;
let kindNow = -1, labOver = false;
export function labFine(): void { labOver = true; kindNow = -1; }
function choose(kind: i32, group: bool): void {
  const which = kind + (group ? 8 : 0);
  if (which == kindNow) return;
  kindNow = which;
  over = sr < 70000.0 && (kind < 2 || kind == 4 || labOver) ? 2 : 1; dt = 1.0 / (sr * <f64>over); // the low strings need no finer steps
  swayAll = unchecked(K_SWAY[kind]); weaveAll = unchecked(K_WEAVE[kind]);
  climb = group ? kind : -1;
  roundHz = kind == 4 ? 700.0 : 1500.0; evenOwn = kind == 4;
  const len = K_LEN[kind];
  for (let i = 0; i < 4; i++) {
    const f = K_HZ[kind * 4 + i], c = 2.0 * len * f;
    OPEN_HZ[i] = f; TENSION[i] = K_TEN[kind * 4 + i]; RHO[i] = kind == 0 ? VIOLIN_RHO[i] : TENSION[i] / (c * c); STIFF[i] = K_STIFF[kind * 4 + i];
    TREBLE[i] = kind == 4 ? SOLO_TREBLE[i] : group ? GROUP_TREBLE[i] : VIOLIN_TREBLE[i]; ROUND[i] = kind == 4 ? SOLO_ROUND[i] : group ? GROUP_ROUND[i] : VIOLIN_ROUND[i];
  }
  lowest = 69.0 + 12.0 * Math.log2(OPEN_HZ[0] / 440.0);
  evenShift = 12.0 * Math.log2(K_SIZE[kind]);
}
const VIOLIN_TREBLE: StaticArray<f64> = [0.25, 0.5, 0.35, 1.15], VIOLIN_ROUND: StaticArray<f64> = [1.1, 1.1, 0.35, -0.9]; // as in violin.ts
// a section digs into its low strings: with the soloist's light bow the opening of the Summer was 6 to 10 dB too dull (fit/real_summer.py)
const GROUP_TREBLE: StaticArray<f64> = [1.1, 0.9, 0.6, 1.15], GROUP_ROUND: StaticArray<f64> = [0.2, 0.3, 0.2, -0.9];
const SPREAD: StaticArray<f64> = [0.12, 3.0, 0.22, 0.17]; // how far apart a section is tuned (semitones), how far its single strokes stray against a soloist's, how far off a quick stroke begins (section, one player)
export function labSpread(i: i32, v: f64): void { SPREAD[i] = v; }
const VIOLIN_RHO: StaticArray<f64> = [2.6e-3, 1.35e-3, 0.72e-3, 0.39e-3];

const players: Player[] = [];
const first = new StaticArray<i32>(NSEC + 1);
const part = new StaticArray<i32>(NSEC);         // whose expression a section follows
const expr = new StaticArray<f64>(16), exprNow = new StaticArray<f64>(NSEC);
const heldIn = new StaticArray<i32>(NSEC), KEYS: i32 = 32, keysIn = new StaticArray<i32>(NSEC * KEYS); // keys down, and which
const busy = new StaticArray<f64>(NSEC);
let dynCtl: f64 = -1.0, dynKnob: f64 = -1.0, wheelV: f64 = -1.0, volume: f64 = 1.0, volumeNow: f64 = 1.0;
let keyStyle = -1, styleParam = -1, widthNow: f64 = -1.0;

// the wood of one family, both sides
class Wooden {
  heard: f64 = 0; sent: f64 = 0; send: f64 = 1.0; // how much of it goes into the hall (intoHall())
  l: Biquad[] = []; r: Biquad[] = []; ring: Resonance = new Resonance(); gl: Wood = new Wood(); gr: Wood = new Wood();
  bl: StaticArray<f64> = new StaticArray<f64>(CHUNK); br: StaticArray<f64> = new StaticArray<f64>(CHUNK);
  idle: i32 = 1 << 30; gain: f64 = 1.0;
  // a cello's large body answers a high tone with hundreds of short echoes: they blur the string's one spike per cycle, which else is heard as a buzz
  blur: AllPass[] = []; hiL: f64 = 0; hiR: f64 = 0; hl: StaticArray<f64> = new StaticArray<f64>(CHUNK); hr: StaticArray<f64> = new StaticArray<f64>(CHUNK);
  grain: f64 = 0.9;
  grained: bool = false; // the narrow resonances of one violin: in a group everybody has others, and they even out
  airL: Biquad | null = null; airR: Biquad | null = null; airHz: f64 = 285.0; airDb: f64 = 0;
  warm(): void {
    if (this.airL) this.airL!.peak(this.airHz * 0.985, this.airDb * uWarm, 1.8);
    if (this.airR) this.airR!.peak(this.airHz * 1.015, this.airDb * uWarm, 1.8);
  }
  build(kind: i32, solo: bool): void {
    const cello = kind == 4;
    const size = K_SIZE[kind], shift = 1.0 / size, n = 4 + NPEAK * 3;
    for (let side = 0; side < 2; side++) {
      const eq = side ? this.r : this.l, p = side ? bodyNowR : bodyNow; eq.length = 0;
      for (let i = 0; i < n; i++) p[i] = unchecked(BODIES[side * n + i]);
      for (let i = 0; i < NPEAK + 2; i++) eq.push(new Biquad());
      designSide(eq, p, shift);
      const f: StaticArray<f64> = [188.0, 225.0, 370.0, 830.0], g: StaticArray<f64> = [-15.0, -6.0, 3.0, -4.0], q: StaticArray<f64> = [4.0, 1.5, 1.6, 1.2];
      for (let i = 0; i < 4; i++) { const b = new Biquad(); b.peak(f[i] * shift, g[i], q[i]); eq.push(b); }
      if (cello) for (let i = 0; i < NSOLO; i++) { const b = new Biquad(); b.peak(SOLO_HZ[i], SOLO_TONE[i], 1.4); eq.push(b); }
      else if (solo) for (let i = 0; i < NLONE; i++) { const b = new Biquad(); b.peak(LONE_HZ[i], LONE[i], LONE_Q[i]); eq.push(b); }
      else if (!solo) for (let i = 0; i < NTONE; i++) { const b = new Biquad(); b.peak(TONE_HZ[i], TONE[kind * NTONE + i], 1.4); eq.push(b); }
    }
    // the plates of a violin ring most between 400 and 550 Hz (its B1 modes): the warmth of the wood. Our violins had 4 to 11 dB too little there
    // against dry recordings of a section, and 6 against a whole orchestra (fit/wood.py, fit/real_summer.py)
    if (!cello && (kind == 0 || solo)) for (let side = 0; side < 2; side++) for (let i = 0; i < 2; i++) {
      const b = new Biquad(); b.peak(PLATE[i * 2] * (side ? 1.012 : 0.988), PLATE[solo ? 5 : 4] * PLATE[i * 2 + 1], 5.0); (side ? this.r : this.l).push(b);
    }
    // the air in the body rings lowest of all, near 280 Hz in a violin and 230 in a viola: without it the tone is thin (two real orchestras)
    if (!cello && (kind < 2 || solo)) for (let side = 0; side < 2; side++) {
      const b = new Biquad(); (side ? this.r : this.l).push(b); if (side) this.airR = b; else this.airL = b;
    }
    this.airHz = kind == 1 ? 230.0 : 285.0; this.airDb = solo ? WARM[1] : WARM[0]; this.warm();
    this.blur.length = 0;
    if (!solo) for (let i = 0; i < NBLUR * 2; i++) { const a = new AllPass(); a.g = cello ? BLUR_G[0] : BLUR_G[2]; a.set(BLUR[i]); this.blur.push(a); }
    this.ring.design(shift); const fine = cello ? SOLO_WOOD[0] : shift, q = cello ? SOLO_WOOD[1] : woodQ;
    this.gl.design(0, fine, q, cello ? 30.0 : 0.0); this.gr.design(1, fine, q, cello ? 30.0 : 0.0);
    this.grained = solo || cello; this.grain = cello ? SOLO_WOOD[2] : 0.3;
    if (cello) for (let i = 0; i < 49; i++) EVEN_OWN[i] = SOLO_EVEN[i]; this.gain = Math.pow(10.0, (solo ? 5.6 : cello ? SOLO_GAIN[0] : K_GAIN[kind]) / 20.0); // 5.6: what the grain takes away
  }
  run(outL: StaticArray<f64>, outR: StaticArray<f64>): void {
    if (this.idle > <i32>(3.0 * sr)) return;
    const l = this.bl, r = this.br;
    for (let i = 0; i < this.l.length; i++) { this.l[i].run(l, CHUNK); this.r[i].run(r, CHUNK); }
    if (this.grained) {
      const grain = this.grain, direct = Math.sqrt(1.0 - grain * grain);
      this.gl.run(l, CHUNK, direct, grain); this.gr.run(r, CHUNK, direct, grain);
    }
    if (this.blur.length) {
      const k = 1.0 - Math.exp(-2.0 * Math.PI * BLUR_G[1] / sr), a = this.hl, b = this.hr;
      for (let i = 0; i < CHUNK; i++) {
        this.hiL += (unchecked(l[i]) - this.hiL) * k; this.hiR += (unchecked(r[i]) - this.hiR) * k;
        unchecked(a[i] = l[i] - this.hiL); unchecked(b[i] = r[i] - this.hiR); unchecked(l[i] = this.hiL); unchecked(r[i] = this.hiR);
      }
      for (let i = 0; i < NBLUR; i++) { this.blur[i].run(a, CHUNK); this.blur[NBLUR + i].run(b, CHUNK); }
      for (let i = 0; i < CHUNK; i++) { unchecked(l[i] += a[i]); unchecked(r[i] += b[i]); }
    }
    this.ring.run(l, r, CHUNK, RES[1] * uRes, true);
    for (let i = 0; i < CHUNK; i++) { unchecked(outL[i] += l[i] * this.gain); unchecked(outR[i] += r[i] * this.gain); }
  }
}
const PLATE: StaticArray<f64> = [432.0, 1.0, 520.0, 0.65, 9.5, 5.0]; // Hz and share of each, dB in a section and alone
export function labPlate(i: i32, v: f64): void { PLATE[i] = v; }
export function labLone(i: i32, hz: f64, db: f64, q: f64): void { LONE_HZ[i] = hz; LONE[i] = db; LONE_Q[i] = q; }
// half-octave steps by which a scaled violin body differs from the recorded sections, overtone by overtone, long and short notes. Kept gentle: the
// jagged fit before (12 dB up beside 10 dB down) left low notes with one single overtone, an electronic tone (fit/tone.py)
const NTONE: i32 = 16;
const TONE_HZ: StaticArray<f64> = [62.0, 88.0, 125.0, 177.0, 250.0, 354.0, 500.0, 707.0, 1000.0, 1414.0, 2000.0, 2828.0, 4000.0, 5657.0, 8000.0, 11314.0];
const TONE: StaticArray<f64> = [
  -0.6, -0.8, -1.0, -1.1, -0.5, 1.6, 0.4, -1.1, 2.0, 3.0, -0.7, 0.9, -0.1, -0.7, 0.0, 2.0,
  0.8, 1.0, 1.5, 2.4, 3.6, 2.8, 0.9, 1.1, 3.7, 3.4, -0.6, 0.0, 0.2, 0.2, 1.5, 2.0,
  2.3, 4.3, 4.8, 3.3, 2.0, 3.0, 3.5, 3.6, 1.2, -0.2, 3.2, 8.9, 6.9, 2.5, 4.0, 7.0,
  2.3, 3.5, 2.8, -0.7, -0.7, 2.5, 1.5, -1.7, -0.9, 1.5, 0.4, 0.4, -0.5, -0.4, 2.0, 2.0];
// the cello alone: every note of a real one, C2 to C6 (fit/cello.py)
const NSOLO: i32 = 16;
const SOLO_HZ: StaticArray<f64> = [62.0, 88.0, 125.0, 177.0, 250.0, 354.0, 500.0, 707.0, 1000.0, 1414.0, 2000.0, 2828.0, 4000.0, 5657.0, 8000.0, 11314.0];
const SOLO_TONE: StaticArray<f64> = [-24.0, -4.7, -24.0, -4.5, -17.0, -8.6, -11.9, -2.2, -24.0, -22.6, -6.5, -9.6, -14.8, -28.0, -23.0, -15.0];
const SOLO_TREBLE: StaticArray<f64> = [1.4, 1.2, 0.8, 0.2], SOLO_ROUND: StaticArray<f64> = [4.5, 2.6, 2.2, -1.3]; // strings C G D A
const SOLO_GAIN: StaticArray<f64> = [54.9];
const SOLO_WOOD: StaticArray<f64> = [0.7, 45.0, 0.85]; // where its narrow resonances lie against a violin's, how narrow, how much of the sound
// makes every semitone from C2 to C6 equally loud, dB
const SOLO_EVEN: StaticArray<f64> = [-5.8, -5.4, -4.3, -2.9, 1.9, -0.9, -5.4, -6.7, -6.1, -6.7, -4.7, -0.7, -0.8, -2.6, -2.8, -2.6, 3.5, 0.6, -4.1, -4.9, -3.7, -6.0, -2.5, 1.3, 0.4, -2.6, -2.5, -3.0, 1.1, 1.7, -0.4, -3.0, 0.7, 0.7, 3.3, 5.6, 3.0, 0.2, 3.4, -0.5, 4.1, 9.0, 9.9, 2.2, 10.0, 4.8, 2.4, 7.9, 13.9];
const NBLUR: i32 = 4;
const BLUR: StaticArray<f64> = [0.00113, 0.00191, 0.00307, 0.00473, 0.00127, 0.00179, 0.00331, 0.00449]; // left, then right, seconds
const BLUR_G: StaticArray<f64> = [0.25, 1500.0, 0.0]; // how much, and from which frequency up
export function labBlur(g: f64, hz: f64): void { BLUR_G[0] = g; BLUR_G[1] = hz; labBuild(); }
const NWOODS: i32 = 6;
const woods: Wooden[] = []; // solo violin, then violins, violas, cellos, basses, the cello alone
const sympathy = new Sympathy();
const one: StaticArray<f64> = new StaticArray<f64>(CHUNK), sumL: StaticArray<f64> = new StaticArray<f64>(CHUNK), sumR: StaticArray<f64> = new StaticArray<f64>(CHUNK);

// hall: sixteen delay lines, over a second of them together (eight short ones left gaps between the room's own tones, which rings like metal), in a lossless mix, low tones living longer than high ones
const FDN_LEN: i32 = 32768, FDN_N: i32 = 16;
const FDN_MS: StaticArray<f64> = [0.0293, 0.0337, 0.0389, 0.0431, 0.0479, 0.0541, 0.0587, 0.0643, 0.0701, 0.0757, 0.0823, 0.0887, 0.0953, 0.1021, 0.1093, 0.1171];
const fdn: StaticArray<f64> = new StaticArray<f64>(FDN_LEN * FDN_N);
const fdnAt = new StaticArray<i32>(FDN_N), fdnLp = new StaticArray<f64>(FDN_N), fdnG = new StaticArray<f64>(FDN_N), fdnP = new StaticArray<f64>(FDN_N), fdnV = new StaticArray<f64>(FDN_N);
let fdnPos = 0, airL: f64 = 0, airR: f64 = 0, hallLen: f64 = -1.0, hallDamp: f64 = -1.0;
const smearL: AllPass[] = [new AllPass(), new AllPass(), new AllPass(), new AllPass()], smearR: AllPass[] = [new AllPass(), new AllPass(), new AllPass(), new AllPass()];
const hallL: StaticArray<f64> = new StaticArray<f64>(CHUNK), hallR: StaticArray<f64> = new StaticArray<f64>(CHUNK);
const HALLK: f64 = 0.44; // as loud as the eight lines were
function designHall(len: f64, damp: f64): void {
  hallLen = len; hallDamp = damp;
  const high = 0.95 - 0.7 * damp;
  for (let k = 0; k < FDN_N; k++) {
    const d = <f64>fdnAt[k] / sr, g0 = Math.pow(10.0, -3.0 * d / len), g1 = Math.pow(10.0, -3.0 * d / (len * high));
    const r = g1 / g0, r2 = r * r, c = Math.cos(2.0 * Math.PI * 4000.0 / sr), q = (1.0 - r2 * c) / (1.0 - r2 + 1e-12);
    fdnG[k] = g0; fdnP[k] = r > 0.9999 ? 0.0 : q - Math.sqrt(Math.max(0.0, q * q - 1.0));
  }
}

export function getInputPtr(): usize { return changetype<usize>(inBuf); }
export function getOutputPtr(): usize { return changetype<usize>(outBuf); }
export function getParamsPtr(): usize { return changetype<usize>(params); }
export function getNumParams(): i32 { return NUM_PARAMS; }
export function getDisplayPtr(): usize { return changetype<usize>(display); }

export function init(rate: f32, maxFrames: i32, channels: i32): void {
  sr = <f64>rate;
  for (let i = 0; i < 2 * NSTYLE * NG; i++) gest[i] = unchecked(GESTURES[i]);
  for (let i = 0; i < NUM_PARAMS; i++) params[i] = DEFAULTS[i];
  seed = 0x2545f491; rays.design(violinNo); fraySeed = 0x1b873593; crumbs = 0x9E3779B9; armSeed = 0x7f4a7c15; player = 0; now = 0; clock = 0; left_ = 0; uBody = 1.0; kindNow = -1; evenRow = -1;
  players.length = 0;
  for (let s = 0; s < NSEC; s++) {
    first[s] = players.length;
    for (let k = 0; k < COUNT[s]; k++) {
      const p = new Player(); p.sec = s; p.kind = KIND[s]; p.nth = k; p.arm.key = s; if (COUNT[s] > 1) p.echo.count = 0.65;
      choose(p.kind, COUNT[p.sec] > 1);
      for (let i = 0; i < 4; i++) { const st = new Str(); st.idx = i; st.midi = 12.0 * Math.log2(OPEN_HZ[i] / 440.0) + 69.0; p.strings.push(st); }
      p.lag = 0.5 + 0.5 * chance(); p.tuning = chance(); p.vibRate = Math.exp(0.12 * chance()); p.vibDepth = Math.exp(0.35 * chance());
      if (COUNT[s] == 1) { p.lag = 0; p.tuning = 0; p.vibRate = ONE_RATE[s]; p.vibDepth = ONE_DEPTH[s]; }
      players.push(p);
    }
    part[s] = 0; exprNow[s] = 1.0; heldIn[s] = 0; busy[s] = 0;
  }
  first[NSEC] = players.length;
  expr.fill(1.0); limiter.clear();
  woods.length = 0; uWarm = <f64>params[P_WARM];
  for (let i = 0; i < NWOODS; i++) { const w = new Wooden(); w.build(max(0, i - 1), i == 0); woods.push(w); }
  choose(0, false); strings = players[0].strings; sympathy.design();
  for (let i = 0; i < FDN_N; i++) fdnAt[i] = min(FDN_LEN - 1, <i32>(FDN_MS[i] * sr));
  fdn.fill(0); fdnLp.fill(0); airL = 0; airR = 0; hallLen = -1.0;
  smearL[0].set(0.0047); smearL[1].set(0.0113); smearR[0].set(0.0053); smearR[1].set(0.0127); smearL[2].set(0.0019); smearR[2].set(0.0023); smearL[3].set(0.0173); smearR[3].set(0.0191);
  dynCtl = -1.0; dynKnob = -1.0; wheelV = -1.0; volume = 1.0; volumeNow = 1.0; keyStyle = -1; styleParam = -1; widthNow = -1.0;
  controls(); styleParam = -1;
}

function controls(): void {
  uPress = Math.pow(3.0, <f64>params[P_PRESS] - 0.5);
  uPos = Math.pow(3.0, <f64>params[P_POS] - 0.5);
  uNoise = <f64>params[P_NOISE] * 2.0; uScratch = uNoise * uNoise;
  const start = <f64>params[P_START];
  uStart = (0.005 + 0.6 * start * start * start) / 2.3;
  uBite = 4.0 * <f64>params[P_BITE] * <f64>params[P_BITE];
  uVary = 2.0 * <f64>params[P_VARY]; uFrom = <f64>params[P_FROM]; uOften = <f64>params[P_OFTEN]; uAnswer = <f64>params[P_ANSWER]; uWide = <f64>params[P_WIDE];
  uShine = labRecorded ? 0.0 : <f64>params[P_SHINE]; uStroke = labRecorded ? 0.0 : <f64>params[P_STROKE]; uArm = <f64>params[P_ARM]; uTurn = Math.min(1.5, 2.0 * uArm); uSlide = <f64>params[P_SLIDE]; uStage = <f64>params[P_STAGE]; uBond = <f64>params[P_BOND]; uPlane = <f64>params[P_PLANE]; uCatch = labRecorded ? 0.0 : <f64>params[P_CATCH]; uRosin = labRecorded ? 0.0 : <f64>params[P_ROSIN]; uRays = <f64>params[P_RAYS];
  uBright = <f64>params[P_BRIGHT]; uRing = <f64>params[P_RING];
  uRes = 4.0 * <f64>params[P_RES] * <f64>params[P_RES];
  const knob = <f64>params[P_DYN];
  if (dynKnob < 0.0) dynKnob = knob;
  else if (Math.abs(knob - dynKnob) > 0.001) { dynKnob = knob; setDynamic(knob); }
  const s = <i32>(params[P_STYLE] + 0.5);
  if (s != styleParam) { styleParam = s; keyStyle = -1; }
  const wide = <f64>params[P_WIDTH];
  if (wide != widthNow) {
    widthNow = wide;
    for (let i = 0; i < players.length; i++) {
      const p = players[i], n = COUNT[p.sec];
      const x = wide * (SEAT[p.sec] + (n > 1 ? SPAN[p.sec] * (2.0 * <f64>p.nth / <f64>(n - 1) - 1.0) : 0.0)), a = (clamp(x, -1.0, 1.0) * 0.7 + 1.0) * Math.PI * 0.25;
      p.gl = Math.cos(a); p.gr = Math.sin(a);
      p.echo.place(6.0 * (x / Math.max(0.01, wide)) * (wide > 0.0 ? 1.0 : 0.0), BACK[p.sec] - (n > 1 ? 1.3 * <f64>(p.nth & 1) : 0.0), wide);
    }
  }
}
function setDynamic(d: f64): void {
  dynCtl = clamp(d, 0.0, 1.0);
  for (let k = 0; k < players.length; k++) for (let i = 0; i < 4; i++) if (players[k].strings[i].held) players[k].strings[i].dyn = dynCtl;
}
function playStyle(): i32 { return keyStyle >= 0 ? keyStyle : min(NSTYLE - 1, max(0, styleParam)); }
function natural(midi: f64): i32 {
  for (let i = 3; i > 0; i--) if (midi >= 12.0 * Math.log2(OPEN_HZ[i] / 440.0) + 68.6) return i;
  return 0;
}
function pick(midi: f64): Str {
  let best: Str | null = null;
  for (let i = 3; i >= 0; i--) {
    if (midi < 12.0 * Math.log2(OPEN_HZ[i] / 440.0) + 68.6 && i > 0) continue;
    if (!strings[i].held) return strings[i];
    if (!best) best = strings[i];
  }
  let oldest = best ? best! : strings[0];
  for (let i = 0; i < 4; i++) if (strings[i].age > oldest.age) oldest = strings[i];
  return oldest;
}
function sound(id: i32, midi: f64, dyn: f64): void {
  const style = playStyle();
  let k = style == S_AHARM ? 4 : style == S_NHARM ? 2 : 1, low = midi - 12.0 * Math.log2(<f64>k);
  if (low < lowest) { k = 1; low = midi; }
  if (k == 1 && !isPlucked(style) && style != S_BATT) {
    const f = under(low, true); if (f) { f!.age = 0; startNote(f!, id, low, dyn, style, 1, true); return; }
    const g = under(low, false); if (g) { const o = g!, n = pick(low); if (n != o) { n.age = 0; startNote(n, id, low, dyn, style, 1, false); release(o); return; } }
  }
  const st = pick(low); st.age = 0;
  startNote(st, id, low, dyn, style, k, false);
}

function serving(sec: i32): i32 { return max(1, <i32>Math.round(<f64>COUNT[sec] * <f64>params[P_COUNT])); }
function give(sec: i32, id: i32, midi: f64, dyn: f64): void {
  takeBack(sec, id); // the same key again
  if (heldIn[sec] == KEYS) takeBack(sec, keysIn[sec * KEYS]);
  const n = serving(sec), nth = heldIn[sec]++;
  keysIn[sec * KEYS + nth] = id;
  const low = 69.0 + 12.0 * Math.log2(K_HZ[KIND[sec] * 4] / 440.0);
  while (midi < low - 0.5) midi += 12.0;
  const loose = 2.0 * <f64>params[P_TIME], apart = 2.0 * <f64>params[P_TUNE];
  for (let k = 0; k < n; k++) {
    const q = players[first[sec] + k];
    if (COUNT[sec] == 1) {
      const style = playStyle(), bowed = !isPlucked(style) && style != S_BATT && style != S_SPIC && style != S_NHARM && style != S_AHARM;
      q.goOn();
      q.turn(); const sure = under(midi, true) != null || under(midi, false) != null; q.done();
      if (nth == 1 && bowed && !sure && now - q.on > 0.06) { q.wait(id, midi, clamp(dyn, 0.0, 1.0)); continue; }
    }
    if (nth >= 2 && n > 1 && k % 2 != nth % 2) continue; // more than two tones at once: the desks divide them
    const p = players[first[sec] + k], alone = COUNT[sec] == 1;
    // a section is together to about a hundredth of a second and tuned to some hundredths of a semitone
    const late = alone ? 0.0 : clamp(loose * (0.007 * p.lag + 0.005 * (1.0 + chance())), 0.0, 0.08);
    p.put(clock + late * sr, id, midi + (alone ? 0.0 : SPREAD[0] * apart * p.tuning), clamp(dyn * (alone ? 1.0 : 1.0 + 0.12 * chance()), 0.0, 1.0));
  }
}
function takeBack(sec: i32, id: i32): void {
  let at = 0; const from = sec * KEYS, n = heldIn[sec];
  while (at < n && keysIn[from + at] != id) at++;
  if (at == n) return; // not one of this section's
  for (; at < n - 1; at++) keysIn[from + at] = keysIn[from + at + 1];
  heldIn[sec] = n - 1;
  const loose = 2.0 * <f64>params[P_TIME];
  for (let i = first[sec]; i < first[sec + 1]; i++) {
    const p = players[i];
    if (p.slur(id)) continue;
    p.goOn();
    p.put(clock + (COUNT[sec] == 1 ? 0.0 : loose * (0.007 * p.lag + 0.005) * sr), id, 0.0, -1.0);
  }
}

// from a keyboard with "All strings": who has this note in a comfortable place
function inRange(sec: i32, m: f64): bool {
  return sec == 1 ? m >= 64.0 : sec == 2 ? m >= 57.0 && m < 79.0 : sec == 3 ? m >= 50.0 && m < 65.0 : sec == 4 ? m >= 36.0 && m < 55.0 : sec == 5 && m < 41.0;
}
export function noteOn(id: i32, freq: f32, velocity: f32): void {
  controls();
  const m = 69.0 + 12.0 * Math.log2(<f64>freq / 440.0), v = dynCtl >= 0.0 ? dynCtl : clamp(<f64>velocity, 0.0, 1.0);
  const inst = (id >> 11) & 63;
  if (inst > 0) { const s = min(NSEC, inst) - 1; part[s] = (id >> 7) & 15; give(s, id, m, v); return; }
  if (m < 24.0) { const k = <i32>Math.round(m) - 7; if (k >= 0 && k < NSTYLE) keyStyle = k; return; } // the lowest keys pick the style
  const who = <i32>(params[P_WHO] + 0.5);
  if (who > 0) { part[who - 1] = 0; give(min(NSEC, who) - 1, id, m, v); return; }
  for (let s = 1; s < 6; s++) if (inRange(s, m)) { part[s] = 0; give(s, id, m, v); }
}
export function noteOff(id: i32): void {
  const inst = (id >> 11) & 63;
  if (inst > 0) { takeBack(min(NSEC, inst) - 1, id); return; }
  for (let s = 0; s < NSEC; s++) takeBack(s, id);
}
// the controllers of one part of a MIDI file: expression is that part's loudness
export function partControl(which: i32, num: i32, value: f32): void {
  if (num == 11) expr[which & 15] = <f64>value;
  else if (num == 121) expr.fill(1.0);
}
export function controlChange(num: i32, value: f32): void {
  if (num == 1 || num == 2) setDynamic(<f64>value);
  else if (num == 11) volume = <f64>value;
  else if (num == 121) { dynCtl = -1.0; volume = 1.0; expr.fill(1.0); }
  else if (num == 120 || num == 123) { heldIn.fill(0); for (let k = 0; k < players.length; k++) { const p = players[k]; p.size = 0; p.wAt = -1.0; p.turn(); for (let i = 0; i < 4; i++) release(p.strings[i]); p.done(); } }
  controls();
}

function level(i: i32): f64 { const v = <f64>params[i]; return v < 0.005 ? 0.0 : Math.pow(10.0, (v - 0.75) * 2.0); }

const oneL = new StaticArray<f64>(CHUNK), oneR = new StaticArray<f64>(CHUNK), feedL = new StaticArray<f64>(CHUNK), feedR = new StaticArray<f64>(CHUNK); // one wood; all of them, as much as goes into the hall
function render(): void {
  now += <f64>CHUNK / sr;
  if (Math.abs(<f64>params[P_WARM] - uWarm) > 1e-4) { uWarm += (<f64>params[P_WARM] - uWarm) * clamp(<f64>CHUNK / (0.04 * sr), 0.0, 1.0); for (let i = 0; i < NWOODS; i++) woods[i].warm(); }
  sumL.fill(0); sumR.fill(0);
  for (let i = 0; i < NWOODS; i++) { woods[i].bl.fill(0); woods[i].br.fill(0); woods[i].idle += woods[i].idle < 1 << 29 ? CHUNK : 0; }
  for (let s = 0; s < NSEC; s++) {
    exprNow[s] += (expr[part[s]] - exprNow[s]) * clamp(<f64>CHUNK / (0.02 * sr), 0.0, 1.0);
    const n = serving(s), kind = KIND[s];
    const wood = woods[kind == 0 && COUNT[s] == 1 ? 0 : kind + 1]; // whoever plays alone has the wood of one violin, not of a section
    // a group's loudness does not hang on how many play
    const g = exprNow[s] * level(P_MIX + CHAIR[s]) * Math.pow(10.0, (MIX[s] + (n == 1 && COUNT[s] > 1 ? ALONE : 0.0)) / 20.0) / Math.sqrt(<f64>n);
    let peak = 0.0; const stage = uStage; if (wood == woods[0] && uRays > 0.0) uStage *= Math.sqrt(1.0 - uRays * uRays); // its walls are in Rays
    const all = g * wood.gain;
    for (let i = first[s]; i < first[s + 1]; i++) {
      const p = players[i];
      if (p.wAt >= 0.0 && p.wAt <= clock) p.goOn();
      while (p.size > 0 && p.at[p.head] <= clock) p.play();
      const st = p.strings;
      if (!st[0].active && !st[1].active && !st[2].active && !st[3].active) { if (uStage > 0.0 && p.echo.left > 0) { p.echo.run(one, wood.bl, wood.br, CHUNK, g * p.echo.share(), false); wood.idle = 0; } continue; }
      p.turn(); one.fill(0);
      runStrings(st, one, CHUNK);
      if (s == 0) sympathy.run(one, CHUNK, RES[0] * uRes);
      p.done();
      let own = 0.0;
      const less = uStage > 0.0 ? p.echo.share() : 1.0, gl = g * less * p.gl, gr = g * less * p.gr, bl = wood.bl, br = wood.br;
      for (let j = 0; j < CHUNK; j++) { const x = unchecked(one[j]); unchecked(bl[j] += gl * x); unchecked(br[j] += gr * x); const a = Math.abs(x) * g; if (a > peak) peak = a; own += x * x; }
      if (uStage > 0.0) p.echo.run(one, bl, br, CHUNK, g * less, true); else p.echo.left = 0;
      own = Math.sqrt(own) * all; wood.heard += own; wood.sent += own * intoHall(p.gap, now - p.on);
      wood.idle = 0;
    }
    uStage = stage;
    busy[s] = Math.max(busy[s] * 0.985, peak * wood.gain);
  }
  feedL.fill(0); feedR.fill(0);
  const sendK = 1.0 - Math.exp(-1.0 / (0.04 * sr));
  for (let i = 0; i < NWOODS; i++) {
    const w = woods[i]; oneL.fill(0); oneR.fill(0); w.run(oneL, oneR); const lit = i == 0 && uRays > 0.0;
    if (lit) rays.run(oneL, oneR, rayL, rayR, CHUNK, uRays);
    if (i == 0) { shine[0].run(oneL, CHUNK); shine[1].run(oneR, CHUNK); if (lit) { shine[2].run(rayL, CHUNK); shine[3].run(rayR, CHUNK); } }
    const to = w.heard > 1e-9 ? w.sent / w.heard : w.send; w.heard = 0; w.sent = 0;
    for (let j = 0; j < CHUNK; j++) {
      w.send += (to - w.send) * sendK;
      const l = unchecked(oneL[j]), r = unchecked(oneR[j]);
      unchecked(sumL[j] += l); unchecked(sumR[j] += r); unchecked(feedL[j] += (lit ? unchecked(rayL[j]) : l) * w.send); unchecked(feedR[j] += (lit ? unchecked(rayR[j]) : r) * w.send);
    }
  }
  clock += <f64>CHUNK;

  const gain = 0.6 * Math.pow(10.0, (<f64>params[P_LEVEL] - 0.75) * 2.0), hall = <f64>params[P_HALL], damp = <f64>params[P_DAMP];
  const len = 0.75 * Math.pow(2.0, (<f64>params[P_LENGTH] - 0.3) * 5.0), wet = 0.34 * 4.0 * hall * hall * Math.min(1.0, Math.sqrt(1.1 / len));
  if (len != hallLen || damp != hallDamp) designHall(len, damp);
  const airLp = 1.0 - Math.exp(-2.0 * Math.PI * (15000.0 - 11000.0 * hallDamp) / sr);
  for (let i = 0; i < CHUNK; i++) {
    volumeNow += (volume - volumeNow) * 0.002;
    const g = gain * volumeNow, l = unchecked(sumL[i]) * g, r = unchecked(sumR[i]) * g;
    unchecked(sumL[i] = l); unchecked(sumR[i] = r);
    airL += (unchecked(feedL[i]) * g - airL) * airLp; airR += (unchecked(feedR[i]) * g - airR) * airLp;
    unchecked(hallL[i] = airL + 0.3 * airR); unchecked(hallR[i] = airR + 0.3 * airL);
  }
  for (let i = 0; i < 4; i++) { smearL[i].run(hallL, CHUNK); smearR[i].run(hallR, CHUNK); }
  let peak = 0.0;
  for (let i = 0; i < CHUNK; i++) {
    const xl = unchecked(hallL[i]), xr = unchecked(hallR[i]);
    let sum = 0.0;
    for (let k = 0; k < FDN_N; k++) {
      const r = unchecked(fdn[k * FDN_LEN + ((fdnPos - fdnAt[k]) & (FDN_LEN - 1))]), p = unchecked(fdnP[k]);
      const y = (1.0 - p) * r * unchecked(fdnG[k]) + p * unchecked(fdnLp[k]);
      unchecked(fdnLp[k] = y); unchecked(fdnV[k] = y); sum += y;
    }
    sum *= 0.125;
    for (let k = 0; k < FDN_N; k++) unchecked(fdn[k * FDN_LEN + fdnPos] = (k & 1 ? -xr : xl) + fdnV[k] - sum);
    fdnPos = (fdnPos + 1) & (FDN_LEN - 1);
    limiter.run(unchecked(sumL[i]) + wet * (fdnV[0] + fdnV[3] - fdnV[4] + fdnV[6] - fdnV[9] + fdnV[10] - fdnV[12] + fdnV[15]) * HALLK,
      unchecked(sumR[i]) + wet * (fdnV[1] - fdnV[2] + fdnV[5] + fdnV[7] + fdnV[8] - fdnV[11] - fdnV[13] + fdnV[14]) * HALLK);
    const l = limiter.outL, r = limiter.outR;
    unchecked(ready[i] = <f32>l); unchecked(ready[CHUNK + i] = <f32>r);
    peak = Math.max(peak, Math.max(Math.abs(l), Math.abs(r)));
  }
  for (let s = 0; s < NSEC; s++) display[s] = <f32>busy[s];
  display[10] = <f32>Math.max(<f64>display[10] * 0.98, peak);
  display[11] = <f32>playStyle();
  display[12] = <f32>params[P_COUNT];
}

export function process(numFrames: i32): void {
  controls();
  const left = changetype<usize>(outBuf), right = left + (<usize>MAX_FRAMES << 2);
  for (let i = 0; i < numFrames; ) {
    if (left_ == 0) { render(); left_ = CHUNK; }
    const n = min(left_, numFrames - i), from = CHUNK - left_;
    for (let k = 0; k < n; k++) { store<f32>(left + (<usize>(i + k) << 2), unchecked(ready[from + k])); store<f32>(right + (<usize>(i + k) << 2), unchecked(ready[CHUNK + from + k])); }
    left_ -= n; i += n;
  }
}

// ---- hooks for fit/ and tests/ ----
export function labTone(kind: i32, i: i32, db: f64): void { TONE[kind * NTONE + i] = db; }
export function labGain(kind: i32, db: f64): void { K_GAIN[kind] = db; }
const rays = new Rays(), rayL: StaticArray<f64> = new StaticArray<f64>(CHUNK), rayR: StaticArray<f64> = new StaticArray<f64>(CHUNK);
let violinNo: u32 = 258000774;
export function labViolinNo(v: i32): void { violinNo = <u32>v; rays.design(violinNo); }
// one click through the wood: ears (left, right) into the output buffer (fit/choose.mjs)
export function labRayClick(): void { rays.clear(); const l = new StaticArray<f64>(4096), r = new StaticArray<f64>(4096), a = new StaticArray<f64>(4096), b = new StaticArray<f64>(4096); l[0] = 1.0; r[0] = 1.0; rays.run(l, r, a, b, 4096, 1.0); const o = changetype<usize>(outBuf); for (let i = 0; i < 4096; i++) { store<f32>(o + (<usize>i << 2), <f32>l[i]); store<f32>(o + (<usize>(i + 4096) << 2), <f32>r[i]); } rays.clear(); }
export function labBuild(): void { rays.design(violinNo); for (let i = 0; i < NWOODS; i++) woods[i].build(max(0, i - 1), i == 0); }
export function labActive(): i32 { let n = 0; for (let k = 0; k < players.length; k++) for (let i = 0; i < 4; i++) if (players[k].strings[i].active) n++; return n; }
export function labSolo(i: i32, v: f64): void { if (i < NSOLO) SOLO_TONE[i] = v; else if (i == NSOLO) SOLO_GAIN[0] = v; else if (i >= 40) SOLO_EVEN[i - 40] = v; else if (i < NSOLO + 3 || i == 30) SOLO_WOOD[i == 30 ? 2 : i - NSOLO - 1] = v; else { if (i < NSOLO + 7) SOLO_TREBLE[i - NSOLO - 3] = v; else SOLO_ROUND[i - NSOLO - 7] = v; kindNow = -1; } }
export function labSend(): f64 { return woods[0].send; }
