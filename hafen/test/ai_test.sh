#!/usr/bin/env bash
# macOS. The AI buttons in the real plugin window, against a stand-in server: no model, no credits.
# All of them in VibePlugin Dev, then the one language of VibePlugin.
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
# `set -e` does not stop at a failed `! grep`, so this says it plainly.
passed() {
    if grep -qE "^FAIL|script error" "$work/result" || ! grep -q "^ok" "$work/result"; then exit 1; fi
}
# A plugin with the compilers inside it has to find them by itself.
window() { # plugin, script, settings folder
    local plugin="$root/build-hafen/plugins/$1.clap" pack=(HAFEN_COMPILERS="$framework/build/compilers")
    [ -d "$plugin/Contents/Resources/compilers" ] && pack=(HAFEN_COMPILERS_INSIDE=1)
    env HAFEN_DATA_DIR="$work/$3" "${pack[@]}" \
        "$work/window_test" "$plugin" "$work/empty" "$here/$2" "${PICTURE:-$work/window.png}" | tee "$work/result"
    passed
}
window "VibePlugin Dev FX" ai_test.js data
window "VibePlugin FX" normal_test.js data  # the same settings, as on one computer

# Export: the plugin makes a product of itself, which then has to work without anything else. The
# test's input is noise up to 0.5 and the knob is turned to 0.5: the copy must put out 0.25.
window "VibePlugin FX" export_test.js data
product="$work/data/Exports/Test Product/Test Product"
codesign --verify --strict "$product.vst3" "$product.component" "$product.clap"
echo "ok   the exported copies are signed"
env HAFEN_DATA_DIR="$work/data" "$work/window_test" "$product.clap" "$work/empty" "$here/product_test.js" \
    "${PICTURE:-$work/window.png}" | tee "$work/result"
passed
grep -q "loudest output: 0.2500" "$work/result" || { echo "FAIL the copy does not put out what the plugin did"; exit 1; }
echo "ok   a new instance of the copy has its sound"
[ -z "${KEEP:-}" ] || cp -R "$work/data/Exports" "$KEEP"
