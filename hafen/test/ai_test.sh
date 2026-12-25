#!/usr/bin/env bash
# macOS. The AI buttons in the real plugin window, against a stand-in server: no model, no credits.
# Needs hafen/build.sh first, and Klanghafen's compiler pack (tools/pack.py) for the C build.
# Uses its own settings folder: yours are not read or changed.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../.." && pwd)"
framework="$(cd "${1:-$root/../Klanghafen}" && pwd)"
work="$(mktemp -d "${TMPDIR:-/tmp}/vibe-ai.XXXXXX")"
clang++ -std=c++17 -fobjc-arc -I"$framework/build/_deps/clap-src/include" "$here/window_test.mm" \
    -framework Cocoa -framework WebKit -o "$work/window_test"
node "$here/fake_cloud.mjs" 8765 "$root/build-hafen/page/vibe/starters.json" & server=$!
trap 'kill $server 2>/dev/null; rm -rf "$work"' EXIT
: > "$work/empty"
HAFEN_DATA_DIR="$work/data" HAFEN_COMPILERS="$framework/build/compilers" \
    "$work/window_test" "$root/build-hafen/plugins/VibePlugin FX.clap" "$work/empty" "$here/ai_test.js" \
    "${PICTURE:-$work/window.png}" | tee "$work/result"
! grep -qE "^FAIL|script error" "$work/result" && grep -q "^ok" "$work/result"
