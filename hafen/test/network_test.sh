#!/usr/bin/env bash
# macOS. A generated GUI must not reach the network, and must still draw and work.
# Needs hafen/build.sh first. Uses its own settings folder: yours are not read or changed.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../.." && pwd)"
framework="$(cd "${1:-$root/../Klanghafen}" && pwd)"
work="$(mktemp -d "${TMPDIR:-/tmp}/vibe-net.XXXXXX")"
clang++ -std=c++20 -fobjc-arc -I"$framework/build/_deps/clap-src/include" -I"$framework/build/_deps/lv2-src/include" \
    "$here/window_test.mm" \
    -framework Cocoa -framework WebKit -o "$work/window_test"
node "$here/net_listener.mjs" 8766 8767 & server=$!
trap 'kill $server 2>/dev/null; rm -rf "$work"' EXIT
: > "$work/empty"
env HAFEN_DATA_DIR="$work/data" "$work/window_test" "$root/build-hafen/plugins/VibePlugin FX.clap" \
    "$work/empty" "$here/network_test.js" "${PICTURE:-$work/window.png}" | tee "$work/result"
if grep -qE "^FAIL|script error" "$work/result" || ! grep -q "^ok" "$work/result"; then exit 1; fi
