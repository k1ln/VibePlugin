// ---- Cremona as a voice of this concert --------------------------------
// The model itself is factory/plugins/cremona-violin/model.ts (AGPL-3.0-only, a port of
// https://github.com/georgi/violin); build.mjs puts it in front of this file.
// variant 0 violin, 1 viola, 2 cello: the same instrument played at a higher inner rate, which lowers it.
// Tone controls: ca = bow pressure, cb = bow position, breath = bow noise.

const creL = new StaticArray<f32>(64);
const creR = new StaticArray<f32>(64);

class CremonaVoice extends Voice {
  v: Violin; factor: f64 = 1.0; semis: f64 = 0.0; sent: f64 = 0.0; midi: f64 = 69.0; built: i32;
  constructor(variant: i32) {
    super();
    this.built = variant;
    const factor = variant == 2 ? 3.0 : variant == 1 ? 1.5 : 1.0;
    this.factor = factor;
    this.semis = variant == 2 ? 19.0196 : variant == 1 ? 7.0196 : 0.0;
    this.v = new Violin(SR * factor);
  }
  private knobs(): void {
    const v = this.v;
    v.setParam(0, 30.0 + this.ca * 40.0, true);
    v.setParam(1, 30.0 + this.loud() * 40.0, true);
    v.setParam(2, 5.0 + this.cb * 12.0, true);
    v.setParam(3, 5.6, true);
    v.setParam(5, 85.0, true);
    v.setParam(6, this.breath * 60.0, true);
    v.setParam(7, clip(75.0 - this.bright * 65.0, 5.0, 70.0), true);
    v.setParam(8, 0.0, true);
    v.setParam(9, 75.0, true);
    v.setParam(10, 0.0, true);
  }
  start(f: f64): void {
    const v = this.v;
    v.fire(EV_END, 0.0, 0.0, 0.0, 0, 0.0);
    v.recover();
    this.knobs();
    this.sent = this.dyn;
    this.midi = hzMidi(f) + this.semis;
    v.fire(EV_DYN, this.dyn * 1.2, 0.001, 0.0, 0, 0.0);
    v.fire(EV_NOTE, this.midi, 0.0, Math.max(0.004, this.attack) / this.factor, -1, 0.0);
  }
  tune(f: f64): void {
    const m = clip(hzMidi(f) + this.semis, 54.0, 101.0);
    const v = this.v;
    const s = v.strings[v.lead];
    s.to = m; s.from = m; this.midi = m;
  }
  level(): void {
    if (Math.abs(this.dyn - this.sent) < 0.01) return;
    this.sent = this.dyn;
    this.v.fire(EV_DYN, this.dyn * 1.2, 0.05 / this.factor, 0.0, 0, 0.0);
  }
  /** depth in cents, rate in Hz: the player's own vibrato */
  vibrato(cents: f64, rate: f64): void {
    this.v.setParam(4, cents, false);
    this.v.setParam(3, rate / this.factor, false);
  }
  release(): void { this.v.fire(EV_LIFT, this.releaseTime / this.factor, 0.0, 0.0, 0, 0.0); }
  run(out: StaticArray<f64>, n: i32): void {
    this.v.render(changetype<usize>(creL), changetype<usize>(creR), n);
    for (let i = 0; i < n; i++) unchecked(out[i] = (<f64>creL[i] + <f64>creR[i]) * 0.5);
  }
}
