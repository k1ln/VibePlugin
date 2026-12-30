// soloist.js — plays a score as soloists do: a small neural network that learnt, from recordings of violinists, cellists and
// pianists playing alone, where players take time and where they grow louder. It reads notes and gives a tempo and a loudness for every beat.
// Made by factory/human (net.py, common.py, export.py); features() must stay the same as in net.py. The numbers are in soloist.bin.

const NF = 56, HID = 96, K = 4, NY = 2;
const clip = (x, a, b) => Math.min(b, Math.max(a, x));

// p: { G: beats' starts in quarters (one more than there are beats), step, usual: seconds a beat, phase: 0..1 in the bar, bar: quarters a bar, notes: [[quarter, length, key]] }
export function features(p) {
  const { G, step: st } = p, N = G.length - 1, X = Array.from({ length: N }, () => new Float32Array(NF));
  const n = p.notes.map((x) => [x[0], x[0] + x[1], x[2]]).sort((a, b) => a[0] - b[0]);
  let s1 = 0, s2 = 0; for (const x of p.notes) { const w = Math.min(x[1], 4) + 0.1; s1 += x[2] * w; s2 += w; }
  const mid = s1 / s2, many = new Float64Array(N); let last = 0, prev = -1, pk = 0;
  for (let i = 0; i < N; i++) {
    const x = X[i], a = G[i] - 0.01, b = G[i] + st - 0.01, S = n.filter((y) => y[0] < b && y[1] > a + 0.02), Q = n.filter((y) => y[0] >= a && y[0] < b);
    many[i] = n.reduce((m, y) => m + (y[0] < b && y[1] > G[i] + 0.01 ? 1 : 0), 0);
    if (S.length) {
      const top = Math.max(...S.map((y) => y[2])); x[0] = (top - mid) / 12; x[1] = (Math.min(...S.map((y) => y[2])) - mid) / 12; x[2] = last ? (top - last) / 12 : 0; last = top; x[3] = 1;
      let sum = 1e-9; const c = new Float64Array(12);
      for (const y of S) { const w = Math.min(y[1], b) - Math.max(y[0], a); c[Math.trunc(y[2]) % 12] += w; sum += w; }
      for (let j = 0; j < 12; j++) x[4 + j] = c[j] / sum;
      x[16] = Math.log2(Math.max(0.05, Math.max(...S.map((y) => y[1] - y[0])) / st)) / 3; x[17] = clip((Math.max(...S.map((y) => y[1])) - b) / st, -1, 4) / 4;
    }
    x[18] = Math.min(Q.length, 24) / 8; x[19] = new Set(Q.map((y) => Math.round(y[0] * 24))).size / 4; x[20] = Q.some((y) => y[0] < a + 0.03) ? 1 : 0;
    if (Q.length) x[21] = (Math.max(...Q.map((y) => y[2])) - Math.min(...Q.map((y) => y[2]))) / 12;
    for (const y of Q) x[38 + Math.min(5, Math.trunc((y[0] - G[i] + 0.01) / st * 6))] = 1;
    const z = Q.filter((y) => y[0] < G[i] + 0.03);
    if (z.length) { const l = Math.max(...z.map((y) => y[2])); x[44] = z.length / 4; x[45] = Math.log2(Math.max(0.05, Math.min(...z.map((y) => y[1] - y[0])) / st)) / 3; x[46] = pk ? clip((l - pk) / 12, -2, 2) : 0; }
    x[47] = prev >= 0 ? Math.log2(Math.max(0.05, (G[i] - prev) / st)) / 3 : 0;
    if (Q.length) { prev = Q[Q.length - 1][0]; pk = Q[Q.length - 1][2]; }
  }
  const middle = [...many].sort((a, b) => a - b), med = (middle[(N - 1) >> 1] + middle[N >> 1]) / 2, end = (N - 1) * p.usual;
  const mean9 = (k, i) => { let s = 0; for (let j = -4; j <= 4; j++) s += X[clip(i + j, 0, N - 1)][k]; return s / 9; };
  const hear = X.map((x) => x.slice(4, 16)), avg = (a, b) => { const c = new Float64Array(12); for (let i = a; i < b; i++) for (let j = 0; j < 12; j++) c[j] += hear[i][j] / (b - a); return c; };
  const cs = (u, v) => { let s = 0, a = 0, b = 0; for (let j = 0; j < 12; j++) { s += u[j] * v[j]; a += u[j] * u[j]; b += v[j] * v[j]; } return s / (Math.sqrt(a) * Math.sqrt(b) + 1e-6); };
  const whole = avg(0, N), seen = new Map();
  for (let i = 0; i < N; i++) {
    const x = X[i], ph = p.phase[i] * 2 * Math.PI, t = i * p.usual;
    x[22] = Math.sin(ph); x[23] = Math.cos(ph); x[24] = Math.sin(2 * ph); x[25] = Math.cos(2 * ph); x[26] = p.phase[i] < 0.01 ? 1 : 0;
    x[27] = Math.exp(-t / 3); x[28] = Math.exp(-(end - t) / 3); x[29] = Math.exp(-(end - t) / 12); x[30] = Math.log(p.usual / 0.6); x[31] = Math.log2(p.bar[i] / st + 1e-6) / 3;
    x[32] = many[i] / 4; x[33] = med <= 1.5 ? 1 : 0; x[34] = i + 1 < N ? X[i + 1][0] - x[0] : 0; x[35] = mean9(0, i); x[36] = x[0] - x[35]; x[37] = mean9(19, i);
    const run = avg(Math.max(0, i - 8), Math.min(N, i + 9));
    x[48] = cs(hear[i], run); x[49] = cs(hear[i], whole); if (i) { x[50] = cs(hear[i], hear[i - 1]); x[53] = Math.abs(x[1] - X[i - 1][1]); }
    x[51] = cs(run, whole); x[52] = hear[i].reduce((s, v) => s + (v > 0.02 ? 1 : 0), 0) / 6;
    const g = X.slice(i, i + 4), sig = [...g.map((y) => [...y.slice(4, 16)].map((v) => v.toFixed(2)).join()), ...g.map((y) => y[18].toFixed(2))].join("|");
    x[54] = Math.min(seen.get(sig) || 0, 2) / 2; seen.set(sig, (seen.get(sig) || 0) + 1);
    let top = -Infinity; for (let j = Math.max(0, i - 6); j < Math.min(N, i + 7); j++) top = Math.max(top, X[j][0]); x[55] = x[0] >= top - 1e-6 ? 1 : 0;
  }
  return X;
}

// ---- the few kinds of layer it is made of ----
function matrix(w, shape) {
  const [m] = shape, n = w.length / m;
  return (x, bias, out = new Float32Array(m)) => { for (let i = 0, k = 0; i < m; i++) { let s = bias ? bias[i] : 0; for (let j = 0; j < n; j++, k++) s += w[k] * x[j]; out[i] = s; } return out; };
}
function cell(ih, hh, bi, bh, sig) {
  const u = new Float32Array(3 * HID), v = new Float32Array(3 * HID);
  return (x, h) => { ih(x, bi, u); hh(h, bh, v); const o = new Float32Array(HID); for (let i = 0; i < HID; i++) { const r = sig(u[i] + v[i]), z = sig(u[HID + i] + v[HID + i]), n = Math.tanh(u[2 * HID + i] + r * v[2 * HID + i]); o[i] = (1 - z) * n + z * h[i]; } return o; };
}
const join = (...a) => { const o = new Float32Array(a.reduce((s, x) => s + x.length, 0)); let k = 0; for (const x of a) { o.set(x, k); k += x.length; } return o; };

export class Soloist {
  constructor(buffer) {
    const size = new DataView(buffer).getUint32(0, true); this.head = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, size))); this.T = new Map(); const base = 4 + size;
    if (this.head.nf !== NF) throw new Error("soloist.bin does not belong to this soloist.js");
    for (const { name, shape, at } of this.head.tensors) {
      const m = shape[0], n = shape.slice(1).reduce((a, b) => a * b, 1), s = new Float32Array(buffer, base + at, m), q = new Int8Array(buffer, base + at + 4 * m, m * n), w = new Float32Array(m * n);
      for (let i = 0, k = 0; i < m; i++) for (let j = 0; j < n; j++, k++) w[k] = q[k] * s[i];
      this.T.set(name, w);
    }
    this.players = this.head.players;
  }
  static async load(url = new URL("./soloist.bin", import.meta.url)) { const r = await fetch(url); if (!r.ok) throw new Error("soloist.bin: " + r.status); return new Soloist(await r.arrayBuffer()); }
  lin(name) { const b = this.T.get(name + "bias"), f = matrix(this.T.get(name + "weight"), [b.length]); return (x) => f(x, b); }
  rnn(name, suffix) { const g = (k) => this.T.get(name + k + suffix), sig = (v) => 1 / (1 + Math.exp(-v)); return cell(matrix(g("weight_ih"), [3 * HID]), matrix(g("weight_hh"), [3 * HID]), g("bias_ih"), g("bias_hh"), sig); }
  both(name, X) {                                                 // two layers, forwards and backwards
    for (const l of ["_l0", "_l1"]) {
      const f = this.rnn(name, l), b = this.rnn(name, l + "_reverse"), A = [], B = []; let h = new Float32Array(HID);
      for (let i = 0; i < X.length; i++) A.push(h = f(X[i], h));
      h = new Float32Array(HID); for (let i = X.length - 1; i >= 0; i--) B[i] = h = b(X[i], h);
      X = A.map((a, i) => join(a, B[i]));
    }
    return X;
  }
  // what players share: [tempo, loudness] a beat
  common(X) {
    const N = X.length, out = Array.from({ length: N }, () => [0, 0]);
    for (let c = 1; c <= this.head.copies; c++) {
      const inp = this.lin(c + ".inp."), A = X.map((x) => inp(x).map(Math.tanh)), w = this.T.get(c + ".c1.weight"), b = this.T.get(c + ".c1.bias");
      const Z = A.map((a, i) => a.map((v, o) => { let s = b[o]; for (let t = -2; t <= 2; t++) { const y = A[i + t]; if (y) for (let j = 0, k = (o * HID) * 5 + t + 2; j < HID; j++, k += 5) s += w[k] * y[j]; } return v + Math.tanh(s); }));
      const E = this.both(c + ".enc.", Z), last = this.lin(c + ".out.");
      E.forEach((e, i) => { const y = last(join(e, Z[i])); out[i][0] += y[0] / this.head.copies; out[i][1] += y[1] / this.head.copies; });
    }
    return out;
  }
  // The other half plays: what it did in the beats before goes into the next. given: what was really played (for the test); else it draws, `takes` times.
  play(X, style, who = 0, { takes = 6, heat = 0.8, roll = Math.random, given } = {}) {
    const inp = this.lin("0.inp."), E = this.both("0.enc.", X.map((x) => inp(x).map(Math.tanh))), dec = this.rnn("0.dec.", "_l0"), last = this.lin("0.out."), S = join(style, this.T.get("0.char.weight").subarray(who * 8, who * 8 + 8)), out = [];
    for (let k = 0; k < (given ? 1 : takes); k++) {
      let h = new Float32Array(HID), y = [0, 0]; const m = [0, 0], line = [];
      for (let i = 0; i < E.length; i++) {
        if (i) for (let j = 0; j < 2; j++) m[j] += 0.3 * (y[j] - m[j]);
        h = dec(join(E[i], S, y, m), h); const o = last(join(h, E[i]));
        if (given) { line.push(o); y = given[i]; continue; }
        let top = -Infinity; for (let j = 0; j < K; j++) top = Math.max(top, o[j]);
        const w = Array.from({ length: K }, (_, j) => Math.exp((o[j] - top) / heat)); let u = roll() * w.reduce((a, b) => a + b), c = 0; while (c < K - 1 && (u -= w[c]) > 0) c++;
        y = [0, 1].map((j) => clip(o[K + c * NY + j] + heat * Math.exp(clip(o[K + K * NY + c * NY + j], -3, 1.5)) * Math.sqrt(-2 * Math.log(1 - roll())) * Math.cos(2 * Math.PI * roll()), -5, 5)); line.push(y);
      }
      out.push(line);
    }
    return out;
  }
}
