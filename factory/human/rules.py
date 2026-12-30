"""How well the hand-made rules of the slider follow the same soloists: the mark the network has to beat."""
import json, subprocess, tempfile, os, numpy as np, train
P = [p for p in train.load() if p["kind"].startswith("Solo")]
J = [dict(notes=[[(a - p["G"][0]) * p["usual"] / p["step"] + 1, max(.02, l * p["usual"] / p["step"]), int(k)] for a, l, k, _ in p["notes"].tolist()], grid=[1 + i * p["usual"] for i in range(len(p["G"]))],
          bars=[dict(t=1 + i * p["usual"], quarters=float(p["bar"][i])) for i in range(len(p["G"])) if p["phase"][i] < .01], q=p["usual"] / p["step"]) for p in P]
JS = '''import { readFileSync } from "node:fs"; import { humanize } from "%s/docs/gallery/human.js";
const out = JSON.parse(readFileSync(process.argv[2])).map((p) => { const e = p.grid.map((t) => ({ on: t, off: t + .01, note: 60, vel: .6 }));
  const bars = p.bars.map((b, i) => ({ ...b, length: b.quarters * p.q, end: i === p.bars.length - 1 }));
  const r = humanize([{ name: "Solo violin", channel: 0, program: 40, expression: [], notes: p.notes.map(([on, l, note]) => ({ on, off: on + l, note, vel: .6 })) }, { name: "clock", channel: 1, program: 0, expression: [], notes: e }], bars.length ? bars : null, .5);
  const c = r[1].notes; return c.slice(0, -1).map((n, i) => [Math.log(Math.max(1e-3, c[i + 1].on - n.on)), n.vel]); });
process.stdout.write(JSON.stringify(out));''' % os.path.abspath("../..")
with tempfile.TemporaryDirectory() as d:
    open(d + "/r.mjs", "w").write(JS); json.dump(J, open(d + "/p.json", "w")); O = json.loads(subprocess.run(["node", d + "/r.mjs", d + "/p.json"], check=True, capture_output=True).stdout)
A = {}
for p, o in zip(P, O):
    o = np.array(o); ok = p["ok"]
    if ok.sum() < 30: continue
    A.setdefault("violin, never heard" if p["kind"] == "Solo Violin" and not p["may"] else p["kind"], []).append((ok.sum(), *[np.nan_to_num(np.corrcoef(o[ok, i], p[k][ok])[0, 1]) for i, k in enumerate(("y", "loud"))]))
for k, v in A.items(): v = np.array(v); print(f"rules: {k:22s} {len(v):3d}  tempo {np.average(v[:,1], weights=v[:,0]):.2f}  loudness {np.average(v[:,2], weights=v[:,0]):.2f}")
