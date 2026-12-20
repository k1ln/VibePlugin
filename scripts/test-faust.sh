#!/usr/bin/env bash
# Faust DSP pipeline regression test: compiles the prompt's reference programs with the
# bundled compiler and drives them through the plugin ABI (Node WebAssembly, no DAW).
#   scripts/test-faust.sh
source "$(dirname "$0")/common.sh"
ensure_compiler
cd "$REPO" && exec node tests/faust/run.mjs
