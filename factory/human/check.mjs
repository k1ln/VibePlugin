// node check.mjs: soloist.js against net.py on real scores
import { readFileSync } from "node:fs"; import { Soloist, features } from "../../docs/gallery/soloist.js";
const b = readFileSync(new URL("../../docs/gallery/soloist.bin", import.meta.url)), S = new Soloist(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); let bad = 0;
for (const c of JSON.parse(readFileSync(new URL("cache/check.json", import.meta.url)))) {
  const X = features(c), far = (A, B) => { let m = 0, w = ""; A.forEach((a, i) => { for (let j = 0; j < B[i].length; j++) { const d = Math.abs(a[j] - B[i][j]); if (d > m) { m = d; w = `beat ${i} number ${j}`; } } }); return [m, w]; };
  const t = performance.now(), F = far(X, c.features), C = far(S.common(X), c.common), P = far(S.play(X, c.style, 1, { given: c.y })[0], c.play); const ok = F[0] < 1e-3 && C[0] < 2e-2 && P[0] < 5e-2; bad += !ok;
  console.log(ok ? "ok  " : "FAIL", c.title.slice(0, 40).padEnd(40), X.length, "beats: notes read", F[0].toExponential(1), F[0] > 1e-3 ? F[1] : "", "| shared part", C[0].toExponential(1), "| playing part", P[0].toExponential(1), `| ${(performance.now() - t).toFixed(0)} ms`);
}
process.exit(bad ? 1 : 0);
