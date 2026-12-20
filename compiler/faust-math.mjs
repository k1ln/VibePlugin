// faust-math.mjs
// =====================================================================
//  Faust's wasm backend does not contain sin/exp/pow/... — it IMPORTS them
//  from the host (`env._sinf`, `env._expf`, ...). A VibePlugin module must
//  have NO imports (the host and the WebCLAP/web-player shims provide none),
//  so the adapter replaces every such import with a function defined inside
//  the module. They are written here as WebAssembly text, computed in f64 with
//  short polynomial kernels and demoted to f32, which is far more accurate
//  than the f32 result needs. They use no memory and no tables, so they
//  cannot collide with anything in the Faust module.
//
//  Public API:  mathFunctions(names) -> { wat, missing }
//     names   [{name:"_sinf", fn:"fimport$0"}] — the import and the function id it must define
//     wat     text of the helper functions + one `$fimport$<n>` definition per name
//             is NOT produced here — the adapter binds names; this returns the
//             bodies keyed by import name, plus the shared f64 helpers.
// =====================================================================

const f = (x) => {
  // WAT float literal
  if (x === Infinity) return "inf";
  if (x === -Infinity) return "-inf";
  if (Number.isNaN(x)) return "nan";
  return Number(x).toExponential(18);
};
const C = (x) => `(f64.const ${f(x)})`;
const A = (a, b) => `(f64.add ${a} ${b})`;
const S = (a, b) => `(f64.sub ${a} ${b})`;
const M = (a, b) => `(f64.mul ${a} ${b})`;
const D = (a, b) => `(f64.div ${a} ${b})`;
const L = (n) => `(local.get $${n})`;
const SET = (n, v) => `(local.set $${n} ${v})`;
const CALL = (fn, ...a) => `(call $${fn} ${a.join(" ")})`;

// c0 + x*(c1 + x*(c2 + ...))
function horner(x, c) {
  let e = C(c[c.length - 1]);
  for (let i = c.length - 2; i >= 0; i--) e = A(C(c[i]), M(x, e));
  return e;
}
const fact = (n) => (n <= 1 ? 1 : n * fact(n - 1));
const series = (n, sign, first) => // coefficients of z^k: sign^k / (2k+first)!
  Array.from({ length: n }, (_, k) => (sign === -1 && k % 2 ? -1 : 1) / fact(2 * k + first));

const LN2 = Math.LN2, LOG2E = Math.LOG2E, PI = Math.PI;

// ---- shared f64 helpers ------------------------------------------------
const HELPERS = `
(func $f64_exp (param $x f64) (result f64)
  (local $k f64) (local $r f64)
  (if (f64.ne (local.get $x) (local.get $x)) (then (return (local.get $x))))
  (if (f64.gt (local.get $x) ${C(700)}) (then (return ${C(Infinity)})))
  (if (f64.lt (local.get $x) ${C(-700)}) (then (return ${C(0)})))
  ${SET("k", `(f64.nearest ${M(L("x"), C(LOG2E))})`)}
  ${SET("r", S(S(L("x"), M(L("k"), C(0.6931471803691238))), M(L("k"), C(1.9082149292705877e-10))))}
  (f64.mul
    ${horner(L("r"), Array.from({ length: 13 }, (_, i) => 1 / fact(i)))}
    (f64.reinterpret_i64
      (i64.shl (i64.add (i64.trunc_sat_f64_s (local.get $k)) (i64.const 1023)) (i64.const 52)))))

(func $f64_log (param $x f64) (result f64)
  (local $bits i64) (local $e f64) (local $m f64) (local $s f64) (local $z f64)
  (if (f64.ne (local.get $x) (local.get $x)) (then (return (local.get $x))))
  (if (f64.lt (local.get $x) ${C(0)}) (then (return (f64.div ${C(0)} ${C(0)}))))
  (if (f64.eq (local.get $x) ${C(0)}) (then (return ${C(-Infinity)})))
  (if (f64.eq (local.get $x) ${C(Infinity)}) (then (return (local.get $x))))
  ${SET("e", C(0))}
  (if (f64.lt (local.get $x) ${C(2.2250738585072014e-308)})
    (then ${SET("x", M(L("x"), C(2 ** 54)))} ${SET("e", C(-54))}))
  (local.set $bits (i64.reinterpret_f64 (local.get $x)))
  ${SET("e", A(L("e"), `(f64.convert_i64_s (i64.sub (i64.and (i64.shr_u (local.get $bits) (i64.const 52)) (i64.const 2047)) (i64.const 1023)))`))}
  ${SET("m", `(f64.reinterpret_i64 (i64.or (i64.and (local.get $bits) (i64.const 4503599627370495)) (i64.const 4607182418800017408)))`)}
  (if (f64.gt (local.get $m) ${C(Math.SQRT2)})
    (then ${SET("m", M(L("m"), C(0.5)))} ${SET("e", A(L("e"), C(1)))}))
  ${SET("s", D(S(L("m"), C(1)), A(C(2), S(L("m"), C(1)))))}
  ${SET("z", M(L("s"), L("s")))}
  ${A(M(L("e"), C(LN2)),
      M(M(C(2), L("s")), horner(L("z"), Array.from({ length: 9 }, (_, i) => 1 / (2 * i + 1)))))})

(func $sin_k (param $r f64) (result f64)
  (local $z f64)
  ${SET("z", M(L("r"), L("r")))}
  ${M(L("r"), horner(L("z"), series(8, -1, 1)))})

(func $cos_k (param $r f64) (result f64)
  (local $z f64)
  ${SET("z", M(L("r"), L("r")))}
  ${horner(L("z"), series(8, -1, 0))})

;; reduce x to r in [-pi/4, pi/4]; returns r, quadrant in global $quad
(global $quad (mut i32) (i32.const 0))
(func $reduce (param $x f64) (result f64)
  (local $n f64)
  ${SET("n", `(f64.nearest ${M(L("x"), C(2 / PI))})`)}
  (global.set $quad (i32.and (i32.wrap_i64 (i64.trunc_sat_f64_s (local.get $n))) (i32.const 3)))
  ${S(S(S(L("x"), M(L("n"), C(1.5707963267341256))), M(L("n"), C(6.077100506506192e-11))), M(L("n"), C(2.0222662487959506e-21)))})

(func $f64_sin (param $x f64) (result f64)
  (local $r f64)
  (if (f64.ne (local.get $x) (local.get $x)) (then (return (local.get $x))))
  ${SET("r", CALL("reduce", L("x")))}
  (if (i32.eq (global.get $quad) (i32.const 0)) (then (return ${CALL("sin_k", L("r"))})))
  (if (i32.eq (global.get $quad) (i32.const 1)) (then (return ${CALL("cos_k", L("r"))})))
  (if (i32.eq (global.get $quad) (i32.const 2)) (then (return (f64.neg ${CALL("sin_k", L("r"))}))))
  (f64.neg ${CALL("cos_k", L("r"))}))

(func $f64_cos (param $x f64) (result f64)
  (local $r f64)
  (if (f64.ne (local.get $x) (local.get $x)) (then (return (local.get $x))))
  ${SET("r", CALL("reduce", L("x")))}
  (if (i32.eq (global.get $quad) (i32.const 0)) (then (return ${CALL("cos_k", L("r"))})))
  (if (i32.eq (global.get $quad) (i32.const 1)) (then (return (f64.neg ${CALL("sin_k", L("r"))}))))
  (if (i32.eq (global.get $quad) (i32.const 2)) (then (return (f64.neg ${CALL("cos_k", L("r"))}))))
  ${CALL("sin_k", L("r"))})

(func $f64_atan (param $x f64) (result f64)
  (local $a f64) (local $z f64) (local $inv i32) (local $big i32) (local $r f64)
  (if (f64.ne (local.get $x) (local.get $x)) (then (return (local.get $x))))
  ${SET("a", "(f64.abs (local.get $x))")}
  (local.set $inv (f64.gt (local.get $a) ${C(1)}))
  (if (local.get $inv) (then ${SET("a", D(C(1), L("a")))}))
  (local.set $big (f64.gt (local.get $a) ${C(0.2679491924311227)}))
  (if (local.get $big)
    (then ${SET("a", D(S(M(L("a"), C(Math.sqrt(3))), C(1)), A(C(Math.sqrt(3)), L("a"))))}))
  ${SET("z", M(L("a"), L("a")))}
  ${SET("r", M(L("a"), horner(L("z"), Array.from({ length: 13 }, (_, i) => (i % 2 ? -1 : 1) / (2 * i + 1)))))}
  (if (local.get $big) (then ${SET("r", A(L("r"), C(PI / 6)))}))
  (if (local.get $inv) (then ${SET("r", S(C(PI / 2), L("r")))}))
  (f64.copysign (local.get $r) (local.get $x)))

(func $f64_atan2 (param $y f64) (param $x f64) (result f64)
  (if (f64.gt (local.get $x) ${C(0)}) (then (return ${CALL("f64_atan", D(L("y"), L("x")))})))
  (if (f64.lt (local.get $x) ${C(0)})
    (then
      (if (f64.ge (local.get $y) ${C(0)})
        (then (return ${A(CALL("f64_atan", D(L("y"), L("x"))), C(PI))})))
      (return ${S(CALL("f64_atan", D(L("y"), L("x"))), C(PI))})))
  (if (f64.gt (local.get $y) ${C(0)}) (then (return ${C(PI / 2)})))
  (if (f64.lt (local.get $y) ${C(0)}) (then (return ${C(-PI / 2)})))
  ${C(0)})

(func $f64_pow (param $x f64) (param $y f64) (result f64)
  (local $r f64) (local $isint i32)
  (if (f64.eq (local.get $y) ${C(0)}) (then (return ${C(1)})))
  (if (f64.eq (local.get $x) ${C(1)}) (then (return ${C(1)})))
  (if (f64.eq (local.get $x) ${C(0)})
    (then (if (f64.gt (local.get $y) ${C(0)}) (then (return ${C(0)}))) (return ${C(Infinity)})))
  (local.set $isint (f64.eq (local.get $y) (f64.trunc (local.get $y))))
  (if (f64.lt (local.get $x) ${C(0)})
    (then
      (if (i32.eqz (local.get $isint)) (then (return (f64.div ${C(0)} ${C(0)}))))
      ${SET("r", CALL("f64_exp", M(L("y"), CALL("f64_log", "(f64.neg (local.get $x))"))))}
      (if (f64.eq ${S(L("y"), M(`(f64.floor ${M(L("y"), C(0.5))})`, C(2)))} ${C(1)})
        (then (return (f64.neg (local.get $r)))))
      (return (local.get $r))))
  ${CALL("f64_exp", M(L("y"), CALL("f64_log", L("x"))))})

(func $f64_tanh (param $x f64) (result f64)
  (local $e f64)
  (if (f64.ne (local.get $x) (local.get $x)) (then (return (local.get $x))))
  (if (f64.gt (local.get $x) ${C(20)}) (then (return ${C(1)})))
  (if (f64.lt (local.get $x) ${C(-20)}) (then (return ${C(-1)})))
  (if (f64.lt (f64.abs (local.get $x)) ${C(0.01)})
    (then (return ${M(L("x"), horner(M(L("x"), L("x")), [1, -1 / 3, 2 / 15]))})))
  ${SET("e", CALL("f64_exp", M(C(2), L("x"))))}
  ${D(S(L("e"), C(1)), A(L("e"), C(1)))})
`;

const one = (name, body) =>
  `(func $${name} (param f32) (result f32) (f32.demote_f64 ${body("(f64.promote_f32 (local.get 0))")}))`;
const two = (name, body) =>
  `(func $${name} (param f32 f32) (result f32) (f32.demote_f64 ${body("(f64.promote_f32 (local.get 0))", "(f64.promote_f32 (local.get 1))")}))`;
const sqrt = (x) => `(f64.sqrt ${x})`;

// name (as Faust imports it) -> a function body definition with that SAME name
const FUNCS = {
  _sinf:   (fn) => one(fn, (x) => CALL("f64_sin", x)),
  _cosf:   (fn) => one(fn, (x) => CALL("f64_cos", x)),
  _tanf:   (fn) => one(fn, (x) => D(CALL("f64_sin", x), CALL("f64_cos", x))),
  _atanf:  (fn) => one(fn, (x) => CALL("f64_atan", x)),
  _atan2f: (fn) => two(fn, (y, x) => CALL("f64_atan2", y, x)),
  _asinf:  (fn) => one(fn, (x) => CALL("f64_atan2", x, sqrt(`(f64.max ${C(0)} ${S(C(1), M(x, x))})`))),
  _acosf:  (fn) => one(fn, (x) => CALL("f64_atan2", sqrt(`(f64.max ${C(0)} ${S(C(1), M(x, x))})`), x)),
  _expf:   (fn) => one(fn, (x) => CALL("f64_exp", x)),
  _exp2f:  (fn) => one(fn, (x) => CALL("f64_exp", M(x, C(LN2)))),
  _exp10f: (fn) => one(fn, (x) => CALL("f64_exp", M(x, C(Math.LN10)))),
  _logf:   (fn) => one(fn, (x) => CALL("f64_log", x)),
  _log2f:  (fn) => one(fn, (x) => M(CALL("f64_log", x), C(LOG2E))),
  _log10f: (fn) => one(fn, (x) => M(CALL("f64_log", x), C(Math.LOG10E))),
  _powf:   (fn) => two(fn, (x, y) => CALL("f64_pow", x, y)),
  _fmodf:  (fn) => two(fn, (x, y) => S(x, M(y, `(f64.trunc ${D(x, y)})`))),
  _remainderf: (fn) => two(fn, (x, y) => S(x, M(y, `(f64.nearest ${D(x, y)})`))),
  _roundf: (fn) => one(fn, (x) => `(f64.copysign (f64.floor ${A(`(f64.abs ${x})`, C(0.5))}) ${x})`),
  _tanhf:  (fn) => one(fn, (x) => CALL("f64_tanh", x)),
  _sinhf:  (fn) => one(fn, (x) => M(C(0.5), S(CALL("f64_exp", x), CALL("f64_exp", `(f64.neg ${x})`)))),
  _coshf:  (fn) => one(fn, (x) => M(C(0.5), A(CALL("f64_exp", x), CALL("f64_exp", `(f64.neg ${x})`)))),
  _asinhf: (fn) => one(fn, (x) => CALL("f64_log", A(x, sqrt(A(M(x, x), C(1)))))),
  _acoshf: (fn) => one(fn, (x) => CALL("f64_log", A(x, sqrt(S(M(x, x), C(1)))))),
  _atanhf: (fn) => one(fn, (x) => M(C(0.5), CALL("f64_log", D(A(C(1), x), S(C(1), x))))),
  _log1pf: (fn) => one(fn, (x) => CALL("f64_log", A(C(1), x))),
  _expm1f: (fn) => one(fn, (x) => S(CALL("f64_exp", x), C(1))),
};

/** Text of the shared helpers plus the definitions of the requested imports.
 *  `missing` lists import names this library cannot provide. */
export function mathFunctions(names) {
  const missing = [];
  const defs = [];
  for (const n of names) {
    if (FUNCS[n.name]) defs.push(FUNCS[n.name](n.fn));
    else missing.push(n.name);
  }
  return { helpers: HELPERS, defs, missing };
}

export const MATH_NAMES = Object.keys(FUNCS);
