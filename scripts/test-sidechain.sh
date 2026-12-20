#!/usr/bin/env bash
# =====================================================================
#  End-to-end sidechain test: builds the VST3 in build-test (NEVER installs it into your DAW
#  folders: that build has VSTAI_COPY_AFTER_BUILD=OFF), loads it with JUCE's VST3 host, enables its
#  "Sidechain" input bus and pushes real 4-channel blocks through it.
#
#    scripts/test-sidechain.sh
# =====================================================================
source "$(dirname "$0")/common.sh"
ensure_compiler
ensure_wasmtime
if [ -x "$REPO/compiler/vstai-asc" ]; then ASC=("$REPO/compiler/vstai-asc"); else ASC=("$REPO/compiler/vstai-node" "$REPO/compiler/asc-bundle.mjs"); fi
TMP="${TMPDIR:-/tmp}/vstai-sidechain-test"; mkdir -p "$TMP"

echo "▶ compiling the sidechain probe…"
"${ASC[@]}" "$REPO/wasm-template/assembly/sidechain-probe.ts" "$TMP/sidechain-probe.wasm"
node -e '
  const fs=require("fs");const w=fs.readFileSync(process.argv[1]).toString("base64");
  fs.writeFileSync(process.argv[2],JSON.stringify({format:1,name:"Sidechain Probe",isInstrument:false,explanation:"test fixture",params:[],wasmBase64:w,html:"<!doctype html><html><body></body></html>",assembly:"",publishedAt:1}));
' "$TMP/sidechain-probe.wasm" "$TMP/sidechain-probe.vstai"

echo "▶ building the VST3 (build-test, no install) and the host test…"
cmake -B "$REPO/build-test" -DCMAKE_BUILD_TYPE=Release -DWASMTIME_DIR="$WASMTIME_DIR" \
  -DWASMTIME_LIB="$WASMTIME_DIR/lib/libwasmtime.a" -DVSTAI_BUILD_TESTS=ON -DVSTAI_COPY_AFTER_BUILD=OFF >/dev/null
cmake --build "$REPO/build-test" --target VibePlugin_FX_VST3 vstai_sidechain_host_test -j >/dev/null

VST3="$(find "$REPO/build-test" -name 'VibePlugin FX.vst3' -type d | head -1)"
BIN="$(find "$REPO/build-test" -name vstai_sidechain_host_test -type f -perm +111 | head -1)"
[ -n "$VST3" ] && [ -n "$BIN" ] || { echo "build output not found"; exit 1; }
echo
# optional 4th argument: a plugin .vstai that uses the sidechain (e.g. factory/plugins/bottom-lock/bottom-lock.vstai)
EXTRA=()
[ -n "${1:-}" ] && EXTRA=("$(cd "$(dirname "$1")" && pwd)/$(basename "$1")")
"$BIN" "$VST3" "$TMP/sidechain-probe.vstai" "${EXTRA[@]}"
