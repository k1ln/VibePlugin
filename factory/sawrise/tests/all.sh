#!/bin/sh
# Builds Sawrise and runs all its checks; the independent ones side by side, the CPU timing alone.
cd "$(dirname "$0")/.." || exit 1
node build.mjs || exit 1
T=$(mktemp -d); fail=0
run() { ( "$@" > "$T/$N" 2>&1; echo $? > "$T/$N.code" ) & }
for N in bars filters sounds controls tunes random motion finish; do run node tests/engine.mjs $N; done
[ -f tests/gui.mjs ] && { N=gui; run node tests/gui.mjs; N=persist; run node ../tools/persist-check.mjs "$PWD"; }
wait
N=cpu; run node tests/engine.mjs cpu; wait
for f in "$T"/*.code; do n=$(basename "$f" .code); echo "== $n"; tail -8 "$T/$n"; [ "$(cat "$f")" = 0 ] || { fail=1; echo "   FAILED"; }; done
exit $fail
