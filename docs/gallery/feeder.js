// feeder.js — the audio thread's part of ahead.js: plays the parcels it is sent, in order, and says how much it has used.
class Feeder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.queue = []; this.at = 0; this.used = 0; this.epoch = 0; this.started = false; this.gaps = 0; this.last = [0, 0]; this.fade = 0;
    this.port.onmessage = ({ data }) => {
      if (!data.port) return;
      this.from = data.port;
      this.from.onmessage = ({ data: m }) => {
        if (!m.l) { this.epoch = m.epoch; this.queue = []; this.at = 0; this.used = 0; this.started = false; this.fade = 1; return; }
        if (m.epoch === this.epoch) this.queue.push(m);
      };
    };
  }
  process(_, [out]) {
    const n = out[0].length, q = this.queue[0];
    if (q && (this.started || this.queue.length > 1)) {
      this.started = true;
      const from = [q.l, q.r];
      for (let c = 0; c < out.length; c++) { out[c].set(from[c].subarray(this.at, this.at + n)); }
      this.at += n; this.used += n;
      if (this.at >= q.l.length) { this.queue.shift(); this.at = 0; this.from.postMessage({ epoch: this.epoch, used: this.used }); }
    } else {
      for (const c of out) c.fill(0);
      if (this.started) { this.started = false; this.port.postMessage({ type: "gap", count: ++this.gaps }); } // ran dry: collect two parcels again first
    }
    // no click where sound begins, ends or jumps: the last value dies away under it within 3 ms
    if (this.fade) { this.rest = [...this.last]; this.fade = 0; }
    const jump = this.rest && (Math.abs(this.rest[0]) > 1e-4 || Math.abs(this.rest[1]) > 1e-4);
    if (jump) for (let c = 0; c < out.length; c++) { let v = this.rest[c]; for (let i = 0; i < n; i++) { out[c][i] += v; v *= 0.97; } this.rest[c] = v; }
    for (let c = 0; c < out.length; c++) this.last[c] = out[c][n - 1];
    return true;
  }
}
registerProcessor("vstai-feeder", Feeder);
