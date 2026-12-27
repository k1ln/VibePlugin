// ---- Performance sequencer -------------------------------------------
// Turns a compact text score into timed events for the model (port of perform() of Cremona).
//
//   a4:2      note and length in sixteenths      ~  slur from the previous note     '  staccato
//   d4+f4+a4  double stop or rolled chord        >  accent                          ^  slide into the note
//   r:4       rest                               /2 play on string 2 (0 = G)        |  bar line (ignored)
//   !1.2      dynamic level                      =96 tempo in quarter notes         &.5 vibrato amount
//   -:8       hold and change only the dynamic
//   %.5:1.2   after a note: grow or fade to 1.2 times its level, reached half way through it (added)
//   c4_       a note of a chord held over from the chord before (accompaniment only)
//   e4:8{f4}  trill on the top note with the upper note in braces (added for Tartini; not in Cremona)

const TRILL: f64 = 0.072; // seconds per note of a trill

class Tok {
  kind: i32 = 0; // 0 note, 1 rest, 2 hold, 3 dynamic, 4 tempo, 5 vibrato, 6 swell
  value: f64 = 0;
  notes: Array<i32> = new Array<i32>();
  dur: f64 = 1;
  slur: bool = false; stacc: bool = false; accent: bool = false; slide: bool = false; tied: bool = false;
  str: i32 = -1;
  upper: i32 = 0;
  time: f64 = 0; level: f64 = 0; // phrasing
}

class Piece {
  constructor(
    public id: string, public bpm: f64, public lead: f64, public start: f64, public vib: f64,
    public human: f64, public span: f64, public release: f64, public score: string) {}
}

function midiOf(s: string, at: i32): i32 {
  const c = s.charCodeAt(at);
  const step = c == 99 ? 0 : c == 100 ? 2 : c == 101 ? 4 : c == 102 ? 5 : c == 103 ? 7 : c == 97 ? 9 : 11;
  let i = at + 1, acc = 0;
  const a = s.charCodeAt(i);
  if (a == 35) { acc = 1; i++; } else if (a == 98) { acc = -1; i++; }
  return 12 * (s.charCodeAt(i) - 48 + 1) + step + acc;
}

function parseScore(score: string): Array<Tok> {
  const out = new Array<Tok>();
  const n = score.length;
  let i = 0, dur: f64 = 1;
  while (i < n) {
    while (i < n && score.charCodeAt(i) <= 32) i++;
    let e = i;
    while (e < n && score.charCodeAt(e) > 32) e++;
    if (e == i) break;
    const w = score.substring(i, e);
    i = e;
    const c = w.charCodeAt(0);
    if (c == 124) continue; // |
    const t = new Tok();
    if (c == 33 || c == 61 || c == 38) { // ! = &
      t.kind = c == 33 ? 3 : c == 61 ? 4 : 5;
      t.value = F64.parseFloat(w.substring(1));
      out.push(t);
      continue;
    }
    if (c == 37) { // %where:how much
      t.kind = 6;
      t.value = F64.parseFloat(w.substring(w.indexOf(":") + 1));
      t.level = F64.parseFloat(w.substring(1, w.indexOf(":")));
      out.push(t);
      continue;
    }
    let j = 0;
    if (c == 114) { t.kind = 1; j = 1; }
    else if (c == 45) { t.kind = 2; j = 1; }
    else {
      while (j < w.length) {
        const at = j;
        j++;
        const a = w.charCodeAt(j);
        if (a == 35 || a == 98) j++;
        j++; // octave
        t.notes.push(midiOf(w, at));
        if (j < w.length && w.charCodeAt(j) == 95) { t.tied = true; j++; } // "_": held over (accompaniment)
        if (j < w.length && w.charCodeAt(j) == 43) j++; else break;
      }
    }
    if (j < w.length && w.charCodeAt(j) == 58) { // :length
      let k = ++j;
      while (k < w.length && (w.charCodeAt(k) == 46 || (w.charCodeAt(k) >= 48 && w.charCodeAt(k) <= 57))) k++;
      dur = F64.parseFloat(w.substring(j, k));
      j = k;
    }
    t.dur = dur;
    while (j < w.length) {
      const f = w.charCodeAt(j);
      if (f == 126) t.slur = true; else if (f == 39) t.stacc = true; else if (f == 62) t.accent = true; else if (f == 94) t.slide = true;
      else break;
      j++;
    }
    if (j < w.length && w.charCodeAt(j) == 47) { t.str = w.charCodeAt(j + 1) - 48; j += 2; }
    if (j < w.length && w.charCodeAt(j) == 123) t.upper = midiOf(w, j + 1);
    out.push(t);
  }
  return out;
}

function topNote(t: Tok): i32 {
  let m = 0;
  for (let i = 0; i < t.notes.length; i++) if (t.notes[i] > m) m = t.notes[i];
  return m;
}
function hasPitch(t: Tok): bool { return t.kind == 0; }
function isTimed(t: Tok): bool { return t.kind <= 2; }

// Phrasing: how much longer and louder a player makes each note.
function phrasing(toks: Array<Tok>, span: f64): Array<Tok> {
  const N = new Array<Tok>();
  for (let i = 0; i < toks.length; i++) if (isTimed(toks[i])) N.push(toks[i]);
  let a = 0, at: f64 = 0;
  for (let i = 0; i < N.length; i++) {
    at += N[i].dur;
    const last = i == N.length - 1;
    if (!last && at < span && !(N[i].kind == 1 && N[i].dur >= 4.0)) continue;
    let x: f64 = 0, sum: f64 = 0;
    let count = 0;
    for (let j = a; j <= i; j++) if (hasPitch(N[j])) { sum += <f64>topNote(N[j]); count++; }
    const mean = sum / <f64>(count != 0 ? count : 1);
    for (let j = a; j <= i; j++) {
      const n = N[j];
      const u = (x + n.dur / 2.0) / at;
      x += n.dur;
      n.time = -0.035 + 0.10 * Math.pow(Math.abs(2.0 * u - 0.9), 3.0) + (last ? 0.10 * Math.max(0.0, u - 0.7) / 0.3 : 0.0);
      if (hasPitch(n)) n.level = 0.09 * Math.sin(Math.PI * Math.min(1.0, u * 1.1)) - 0.05 + 0.007 * clampf(<f64>topNote(n) - mean, -12.0, 12.0);
      if (hasPitch(n) && j > 0 && j + 1 < N.length) {
        const prev = <f64>topNote(N[j - 1]), next = <f64>topNote(N[j + 1]);
        if (<f64>topNote(n) - prev > 2.0 && <f64>topNote(n) > next && n.dur >= 1.0) n.time += 0.05;
      }
    }
    a = i + 1; at = 0;
  }
  return N;
}

// ---- the gestures of the human player (take.ts) ----------------------
class Note {
  at: i32 = 0; midi: f64 = 0; slur: i32 = 0; stretch: f64 = 0; len: i32 = 0;
  vibrato: f64 = 0; level: f64 = 0; tune: f64 = 0; accent: f64 = 0;
}

function base64(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  let n = 0, acc: u32 = 0, bits = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    let v: i32 = -1;
    if (c >= 65 && c <= 90) v = c - 65; else if (c >= 97 && c <= 122) v = c - 71; else if (c >= 48 && c <= 57) v = c + 4;
    else if (c == 43) v = 62; else if (c == 47) v = 63;
    if (v < 0) continue;
    acc = (acc << 6) | <u32>v; bits += 6;
    if (bits >= 8) { bits -= 8; out[n++] = <u8>(acc >> bits); }
  }
  return out;
}

function smooth(x: Float32Array, s: i32, e: i32, w: i32, out: Float32Array): void {
  for (let k = s; k < e; k++) {
    let a: f64 = 0, b: f64 = 0;
    for (let j = -2 * w; j <= 2 * w; j++) {
      const m = k + j;
      const r: f64 = m < s ? 2.0 * <f64>x[s] - <f64>x[min(e - 1, 2 * s - m)] : m >= e ? 2.0 * <f64>x[e - 1] - <f64>x[max(s, 2 * e - 2 - m)] : <f64>x[m];
      const q = <f64>j / <f64>w;
      const g = Math.exp(-0.5 * q * q);
      a += g * r; b += g;
    }
    out[k] = <f32>(a / b);
  }
}

class Player {
  n: i32 = TAKE_FRAMES;
  notes: Array<Note> = new Array<Note>();
  centre: Float32Array = new Float32Array(TAKE_FRAMES);
  vibrato: Float32Array = new Float32Array(TAKE_FRAMES);
  extent: Float32Array = new Float32Array(TAKE_FRAMES);
  speed: Float32Array = new Float32Array(TAKE_FRAMES);
  contact: Float32Array = new Float32Array(TAKE_FRAMES);
  force: Float32Array = new Float32Array(TAKE_FRAMES);

  constructor() {
    const raw = base64(TAKE_DATA);
    const n = TAKE_FRAMES, slow = (n + 3) / 4;
    const parts = TAKE_NOTES.split(" ");
    for (let i = 0; i < parts.length; i++) {
      const f = parts[i].split(",");
      const q = new Note();
      q.at = <i32>F64.parseFloat(f[0]); q.midi = F64.parseFloat(f[1]); q.slur = <i32>F64.parseFloat(f[2]); q.stretch = F64.parseFloat(f[4]) / 100.0;
      this.notes.push(q);
    }
    for (let i = 0; i < this.notes.length; i++) {
      const q = this.notes[i];
      const end = i + 1 < this.notes.length ? this.notes[i + 1].at : <i32>Math.round(TAKE_STOP * 100.0);
      q.len = end - q.at;
    }
    const cents = new Float32Array(n), size = new Float32Array(n);
    for (let k = 0; k < n; k++) cents[k] = <f32>(<f64>raw[k] / 255.0 * 180.0 - 90.0);
    for (let k = 0; k < n; k++) {
      const u = <f64>k / 4.0;
      const i = min(slow - 2, <i32>u);
      const f = u - <f64>i;
      this.speed[k] = <f32>Math.pow(10.0, (<f64>raw[n + k] / 255.0 * 36.0 - 30.0) / 20.0);
      const c = 2 * n, g = 2 * n + slow;
      this.contact[k] = <f32>Math.exp((<f64>raw[c + i] + (<f64>raw[c + i + 1] - <f64>raw[c + i]) * f) / 255.0 * 1.5 - 0.9);
      this.force[k] = <f32>((<f64>raw[g + i] + (<f64>raw[g + i + 1] - <f64>raw[g + i]) * f) / 255.0 * 0.75 - 0.25);
    }
    // split the pitch curve into a slow centre and the vibrato
    const count = this.notes.length;
    for (let i = 0; i < count; i++) {
      const q = this.notes[i];
      const s = i != 0 ? q.at : 0, e = i < count - 1 ? q.at + q.len : n;
      smooth(cents, s, e, 9, this.centre);
      for (let k = s; k < e; k++) {
        this.vibrato[k] = <f32>(<f64>cents[k] - <f64>this.centre[k]);
        size[k] = <f32>(Math.abs(<f64>this.vibrato[k]) * 1.57);
        this.centre[k] = <f32>(<f64>this.centre[k] / 100.0);
      }
      smooth(size, s, e, 9, this.extent);
      let v: f64 = 0, a: f64 = 0, t: f64 = 0, c = 0;
      for (let k = s + 8; k < e - 6; k++) { v += <f64>this.extent[k]; a += Math.log(<f64>this.speed[k]); t += <f64>this.centre[k]; c++; }
      q.vibrato = v / <f64>c; q.level = a / <f64>c; q.tune = t / <f64>c;
    }
    for (let i = 0; i < count; i++) {
      let a: f64 = 0, c = 0;
      for (let j = max(0, i - 4); j < min(count, i + 5); j++) { a += this.notes[j].level; c++; }
      this.notes[i].accent = this.notes[i].level - a / <f64>c;
    }
  }
}

// a played note that borrows a gesture
class Line {
  constructor(public at: f64, public len: f64, public midi: f64, public slur: i32, public vibrato: f64) {}
}

// Each note borrows the gesture of the most similar recorded note. Vibrato and intonation keep their
// real speed, the bow stroke stretches to the new length.
function borrow(player: Player, track: Float32Array, line: Array<Line>, amount: f64): void {
  const count = player.notes.length;
  const used = new Int32Array(count);
  used.fill(-99);
  const frames = track.length / TRACK;
  for (let i = 0; i < line.length; i++) {
    const q = line[i];
    const s = <i32>Math.round(q.at * 100.0), len = <i32>Math.round(q.len * 100.0), e = min(frames, s + len);
    if (len < 3) continue;
    let best = 0;
    let low: f64 = 1e9;
    for (let n = 0; n < count; n++) {
      const d = player.notes[n];
      const c = Math.abs(Math.log(<f64>len / <f64>d.len)) + (d.slur != q.slur ? 0.35 : 0.0) + 0.02 * Math.abs(d.midi - q.midi)
        + 1.2 * Math.pow(Math.exp(<f64>(used[n] - i)), 0.3) - (len > 45 ? 0.035 * Math.min(18.0, d.vibrato) : 0.0);
      if (c < low) { low = c; best = n; }
    }
    used[best] = i;
    const d = player.notes[best];
    const last = d.len - 5, turn = <i32>(<f64>d.len * 0.35), span = last - turn;
    const quick = clampf(<f64>(len - 12) / 25.0, 0.0, 1.0);
    let mean: f64 = 0;
    for (let k = 9; k < d.len - 8; k++) mean += Math.log(<f64>player.speed[d.at + k]);
    mean /= <f64>max(1, d.len - 17);
    for (let k = s; k < e; k++) {
      let u = k - s;
      if (u > last) { u = (u - last) % (2 * span); u = u < span ? last - u : turn + u - span; } // read the vibrato back and forth
      const j = d.at + u;
      const w = <i32>(<f64>(d.at + 9) + <f64>(k - s) / <f64>len * <f64>(d.len - 18));
      const o = k * TRACK;
      const open: f64 = q.slur != 0 && k - s < 6 ? <f64>(k - s) / 6.0 : 1.0;
      track[o] = <f32>(clampf(<f64>player.centre[j] - 0.7 * d.tune, -0.22, 0.16) * amount * open * (0.4 + 0.6 * quick));
      track[o + 1] = <f32>(<f64>player.vibrato[j] * q.vibrato * (0.35 + 0.65 * quick));
      track[o + 2] = <f32>(<f64>player.extent[j] * q.vibrato * (0.35 + 0.65 * quick));
      track[o + 3] = <f32>Math.exp(clampf((Math.log(<f64>player.speed[w]) - mean) * quick, -0.5, 0.4) * amount);
      track[o + 4] = <f32>Math.pow(clampf(<f64>player.contact[w], 0.7, 1.35), 0.7 * amount * quick);
    }
  }
  for (let pass = 0; pass < 2; pass++) {
    for (let c = 3; c <= 4; c++) {
      let a = <f64>track[c];
      for (let o = TRACK + c; o < track.length - TRACK; o += TRACK) {
        const b = <f64>track[o];
        track[o] = <f32>((a + 2.0 * b + <f64>track[o + TRACK]) / 4.0);
        a = b;
      }
    }
  }
}

class Ev {
  constructor(public t: f64, public type: i32, public a: f64, public b: f64, public c: f64, public d: i32, public e: f64) {}
  @inline rank(): i32 { return this.type == EV_DYN || this.type == EV_VIB ? -1 : 1; }
}

// The pseudo random walk of the sequencer
class Rnd {
  seed: f64 = 7;
  next(): f64 { this.seed = (this.seed * 16807.0) % 2147483647.0; return this.seed / 2147483647.0 - 0.5; }
}

function placeChord(notes: Array<i32>): i32 { // lowest-to-highest notes on neighbouring strings
  for (let s = 4 - notes.length; s >= 0; s--) {
    let fits = true;
    for (let i = 0; i < notes.length; i++) if (<f64>notes[i] < OPEN(s + i)) fits = false;
    if (fits) return s;
  }
  return 0;
}

function isOpenString(n: i32): bool { return n == 55 || n == 62 || n == 69 || n == 76; }

function tune(n: i32, human: f64, T: f64, rnd: Rnd): f64 { // stopped notes are never perfectly in tune
  return isOpenString(n) ? <f64>n : <f64>n + human * rnd.next() * (T < 0.16 ? 0.10 : 0.06);
}

// marks, when given, gets [position in sixteenths, seconds, dynamic] for every step of the score,
// so that the accompaniment can follow the player's time.
function perform(piece: Piece, player: Player, marks: Array<f64> | null = null): Performance {
  const toks = parseScore(piece.score);
  phrasing(toks, piece.span);
  const ev = new Array<Ev>();
  const line = new Array<Line>();
  const human = piece.human;
  let h = 0;
  for (let i = 0; i < piece.id.length; i++) h = (h * 3 + piece.id.charCodeAt(i)) % 60;
  const rnd = new Rnd();
  let t = piece.lead, bpm = piece.bpm, dyn: f64 = 1, vib = piece.vib;
  let sounding = false;
  let position: f64 = 0;
  let noteOn: f64 = 0, noteT: f64 = 0, noteLevel: f64 = 0, reached: f64 = 0; // the note a swell shapes
  ev.push(new Ev(0, EV_VIB, vib, 1, 0, -1, 0));
  ev.push(new Ev(0, EV_DYN, piece.start, 0, 0, -1, 0));
  for (let x = 0; x < toks.length; x++) {
    const tok = toks[x];
    if (tok.kind == 3) { dyn = tok.value; continue; }
    if (tok.kind == 4) { bpm = tok.value; continue; }
    if (tok.kind == 5) { vib = tok.value; ev.push(new Ev(t, EV_VIB, vib, 1, 0, -1, 0)); continue; }
    if (tok.kind == 6) {
      const from = Math.max(reached * noteT, 0.015); // the note's own level is set first
      ev.push(new Ev(noteOn + from, EV_DYN, noteLevel * tok.value, Math.max(0.01, tok.level * noteT - from), 0, -1, 0));
      reached = tok.level;
      continue;
    }
    const real = player.notes[4 + h++ % 84];
    const plain = tok.dur * 15.0 / bpm;
    const T = plain * (1.0 + human * (tok.time + real.stretch * (plain < 0.2 ? 0.2 : 0.5)));
    const on = t + (T > 0.16 && sounding ? rnd.next() * 0.012 : rnd.next() * 0.003);
    if (marks) { marks.push(position); marks.push(t); marks.push(dyn); }
    position += tok.dur;
    if (tok.kind == 1) { if (sounding) ev.push(new Ev(t, EV_LIFT, 0.06, 0, 0, -1, 0)); sounding = false; t += T; continue; }
    if (tok.kind == 2) { ev.push(new Ev(t, EV_DYN, dyn, T, 0, -1, 0)); t += T; continue; }
    const notes = tok.notes.slice(0);
    for (let i = 1; i < notes.length; i++) { // ascending
      const v = notes[i];
      let j = i - 1;
      while (j >= 0 && notes[j] > v) { notes[j + 1] = notes[j]; j--; }
      notes[j + 1] = v;
    }
    const count = notes.length, top = notes[count - 1];
    const full = dyn * (tok.accent ? 1.3 : 1.0) * (1.0 + human * (tok.level + (tok.dur * 15.0 / bpm < 0.2 ? 0.08 : 0.4) * real.accent));
    const share: f64 = count == 1 ? 1.0 : count == 2 ? 0.94 : 0.8; // two strings are louder than one
    const level = (full > 1.0 ? 1.0 + 0.65 * (full - 1.0) : full) * share;
    const trill = tok.upper != 0 && T > 0.1;
    let str = tok.str >= 0 ? tok.str : count > 1 ? placeChord(notes) : -1;
    if (trill && str < 0) str = top < 62 ? 0 : top < 69 ? 1 : top < 76 ? 2 : 3; // a trill stays on one string
    // left hand: wider and faster vibrato on long and strong notes, almost none on fast ones
    const depth = vib * (T < 0.16 ? 0.15 : T < 0.34 ? 0.55 : 0.85 + 0.3 * Math.min(1.0, T / 1.5)) * (1.0 + human * (0.5 * rnd.next() + 0.25 * (level - 1.0)));
    if (vib != 0.0) {
      const rate = 1.0 + human * (0.14 * rnd.next() + 0.05 * (level - 1.0));
      ev.push(new Ev(on, EV_VIB, trill ? 0.0 : Math.max(0.0, depth), rate, 0, -1, 0));
    }
    noteOn = on; noteT = T; noteLevel = level; reached = 0;
    const slur = tok.slur && sounding, stacc = tok.stacc;
    line.push(new Line(on, T, <f64>top, slur ? 1 : 0, stacc || trill ? 0.0 : vib));
    ev.push(new Ev(on, EV_DYN, level * (1.0 + rnd.next() * 0.08), slur ? T * 0.6 : 0.006, 0, -1, 0));
    const attack: f64 = stacc ? 0.011 : T < 0.16 ? 0.014 : T < 0.35 ? 0.028 : tok.accent ? 0.03 : T < 0.8 ? 0.06 : 0.11;
    const glide = tok.slide ? Math.min(0.2, T * 0.35) : Math.min(0.045, 0.012 + T * 0.06);
    if (count > 2) { // roll the chord: lower pair before the beat, upper notes on the beat
      const low0 = tune(notes[0], human, T, rnd), low1 = tune(notes[1], human, T, rnd);
      ev.push(new Ev(on - 0.085, EV_NOTE, low0, 0, 0.022, str, low1));
      const up = count == 4 ? 2 : 1;
      const up0 = tune(notes[up], human, T, rnd), up1 = tune(notes[up + 1], human, T, rnd);
      ev.push(new Ev(on + 0.015, EV_NOTE, up0, 2, 0.012, str + up, up1));
    } else {
      const n0 = tune(notes[0], human, T, rnd);
      const n1 = count > 1 ? tune(notes[1], human, T, rnd) : 0.0;
      ev.push(new Ev(on, EV_NOTE, n0, slur ? 1.0 : 0.0, slur ? glide : attack, str, n1));
      if (trill) {
        // A trill that runs on into the next note (the Devil's Trill over a moving lower voice) ends
        // on the upper note, so that the alternation goes on. Otherwise it ends on the main note.
        let next = x + 1;
        while (next < toks.length && toks[next].kind > 2) next++;
        const goesOn = next < toks.length && toks[next].kind == 0 && toks[next].upper == tok.upper && topNote(toks[next]) == top;
        let m = <i32>(T / TRILL);
        if (goesOn) m = max(2, <i32>Math.round(T / TRILL / 2.0) * 2);
        else {
          if ((m & 1) == 0) m--;
          m = max(3, m); // main, upper, ..., main
        }
        for (let k = 1; k < m; k++) {
          const moving: f64 = (k & 1) != 0 ? <f64>tok.upper : <f64>top;
          const at = on + <f64>k * T / <f64>m;
          if (count > 1) ev.push(new Ev(at, EV_NOTE, n0, 1, 0.008, str, moving));
          else ev.push(new Ev(at, EV_NOTE, moving, 1, 0.008, str, 0));
        }
      }
    }
    sounding = true;
    if (stacc) { ev.push(new Ev(on + Math.min(T * 0.52, 0.16), EV_LIFT, 0.018, 0, 0, -1, 0)); sounding = false; }
    t += T;
  }
  const end = t + 1.6;
  if (marks) { marks.push(position); marks.push(t); marks.push(dyn); }
  ev.push(new Ev(Math.min(t, end - 0.3), EV_LIFT, piece.release, 0, 0, -1, 0));
  ev.push(new Ev(end, EV_END, 0, 0, 0, -1, 0));
  for (let i = 0; i < ev.length; i++) if (ev[i].t < 0.0) ev[i].t = 0;
  for (let i = 1; i < ev.length; i++) { // stable insertion sort: by time, dynamics and vibrato first
    const v = ev[i];
    let j = i - 1;
    while (j >= 0 && (ev[j].t > v.t || (ev[j].t == v.t && ev[j].rank() > v.rank()))) { ev[j + 1] = ev[j]; j--; }
    ev[j + 1] = v;
  }
  const out = new Performance();
  out.seconds = end;
  const events = new Float64Array(ev.length * STRIDE);
  for (let i = 0; i < ev.length; i++) {
    const o = i * STRIDE, e = ev[i];
    events[o] = e.t; events[o + 1] = <f64>e.type; events[o + 2] = e.a; events[o + 3] = e.b; events[o + 4] = e.c; events[o + 5] = <f64>e.d; events[o + 6] = e.e;
  }
  out.events = events;
  const track = new Float32Array((<i32>Math.ceil(end * 100.0) + 8) * TRACK);
  for (let o = 0; o < track.length; o += TRACK) { track[o + 3] = 1; track[o + 4] = 1; }
  borrow(player, track, line, Math.min(1.0, human));
  out.track = track;
  return out;
}

// ---- the accompaniment: violin II, violin III and cello ---------------
// No recorded gestures here: each part is a plain list of bow strokes, placed on the solo's time.
class Cue {
  constructor(public t: f64, public part: i32, public type: i32, public a: f64, public b: f64, public c: f64, public d: i32, public e: f64) {}
}

// Where the solo player is at a position of the score. `marks` comes from perform().
class TimeMap {
  k: i32 = 0;
  constructor(public marks: Array<f64>) {}
  at(position: f64): f64 {
    const m = this.marks, count = m.length / 3;
    while (this.k > 0 && m[this.k * 3] > position) this.k--;
    while (this.k + 2 < count && m[(this.k + 1) * 3] <= position) this.k++;
    const o = this.k * 3, p0 = m[o], p1 = m[o + 3];
    return m[o + 1] + (p1 > p0 ? (position - p0) / (p1 - p0) : 0.0) * (m[o + 4] - m[o + 1]);
  }
  get dynamic(): f64 { return this.marks[this.k * 3 + 2]; } // at the position asked for last
}

// Appends the cues of one part (0 violin II, 1 violin III, 2 cello).
function accompany(part: i32, text: string, marks: Array<f64>, cues: Array<Cue>): void {
  const toks = parseScore(text);
  const rnd = new Rnd();
  rnd.seed = <f64>(11 + part * 6);
  const map = new TimeMap(marks);
  let position: f64 = 0;
  let sounding = false;
  let previous = new Array<i32>();
  let own: f64 = 0; // the part's own level, when its text gives one
  let noteOn: f64 = 0, noteT: f64 = 0, noteLevel: f64 = 0, reached: f64 = 0;
  for (let x = 0; x < toks.length; x++) {
    const tok = toks[x];
    if (tok.kind == 3) { own = tok.value; continue; }
    if (tok.kind == 6) {
      const from = Math.max(reached * noteT, 0.02);
      cues.push(new Cue(noteOn + from, part, EV_DYN, noteLevel * tok.value, Math.max(0.01, tok.level * noteT - from), 0, -1, 0));
      reached = tok.level;
      continue;
    }
    if (!isTimed(tok)) continue;
    const t0 = map.at(position), dynamic = map.dynamic;
    position += tok.dur;
    const t1 = map.at(position);
    if (tok.kind != 0) {
      if (sounding) cues.push(new Cue(t0, part, EV_LIFT, 0.08, 0, 0, -1, 0));
      sounding = false;
      continue;
    }
    const notes = tok.notes.slice(0);
    for (let i = 1; i < notes.length; i++) {
      const v = notes[i];
      let j = i - 1;
      while (j >= 0 && notes[j] > v) { notes[j + 1] = notes[j]; j--; }
      notes[j + 1] = v;
    }
    const n = notes.length;
    let same = sounding && tok.tied && n == previous.length;
    for (let i = 0; i < n && same; i++) if (notes[i] != previous[i]) same = false;
    previous = notes;
    const level = (own > 0.0 ? own : (0.35 + 0.5 * dynamic) * (part == 2 ? 0.9 : 0.75)) * (tok.accent ? 1.2 : 1.0);
    noteOn = t0; noteT = t1 - t0; noteLevel = level; reached = 0;
    cues.push(new Cue(t0, part, EV_DYN, level * (1.0 + rnd.next() * 0.1), 0.01, 0, -1, 0));
    // long notes get more vibrato than passing ones
    if (own > 0.0) cues.push(new Cue(t0, part, EV_VIB, t1 - t0 < 0.3 ? 0.3 : t1 - t0 < 0.8 ? 0.6 : 0.9, 1, 0, -1, 0));
    if (!same) { // else the bow just goes on
      const on = t0 + rnd.next() * 0.012;
      const slur = tok.tied && sounding;
      const attack: f64 = t1 - t0 < 0.4 ? 0.022 : 0.05;
      if (n > 2) {
        const str = placeChord(notes), up = n == 4 ? 2 : 1;
        cues.push(new Cue(on - 0.06, part, EV_NOTE, <f64>notes[0], 0, 0.022, str, <f64>notes[1]));
        cues.push(new Cue(on + 0.01, part, EV_NOTE, <f64>notes[up], 2, 0.012, str + up, <f64>notes[up + 1]));
      } else {
        cues.push(new Cue(on, part, EV_NOTE, <f64>notes[0], slur ? 1 : 0, slur ? 0.02 : attack,
          n > 1 ? placeChord(notes) : -1, n > 1 ? <f64>notes[1] : 0.0));
      }
    }
    sounding = true;
    // short notes are played with separate, lifted strokes, unless the next one holds them
    let next = x + 1;
    while (next < toks.length && !isTimed(toks[next])) next++;
    if (tok.dur <= 2.0 && !(next < toks.length && toks[next].tied)) {
      cues.push(new Cue(t0 + 0.72 * (t1 - t0), part, EV_LIFT, 0.05, 0, 0, -1, 0));
      sounding = false;
    }
  }
  if (sounding) cues.push(new Cue(map.at(position), part, EV_LIFT, 0.6, 0, 0, -1, 0));
}

function byTime(cues: Array<Cue>): Array<Cue> {
  for (let i = 1; i < cues.length; i++) { // stable insertion sort, the lists are nearly in order
    const v = cues[i];
    let j = i - 1;
    while (j >= 0 && cues[j].t > v.t) { cues[j + 1] = cues[j]; j--; }
    cues[j + 1] = v;
  }
  return cues;
}
