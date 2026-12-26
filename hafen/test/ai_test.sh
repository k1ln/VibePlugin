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
clang++ -std=c++20 -fobjc-arc -I"$framework/build/_deps/clap-src/include" -I"$framework/build/_deps/lv2-src/include" \
    "$here/window_test.mm" \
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
mkdir "$work/wclap"
tar -xzf "$(sed -n 's/^bundle //p' "$work/result")" -C "$work/wclap"
node "$here/wclap_check.mjs" "$work/wclap/my-filter.wclap" | tee "$work/result"
passed
window "VibePlugin FX" normal_test.js data  # the same settings, as on one computer

# Export: the plugin makes a product of itself, which then has to work without anything else. The
# test's input is noise up to 0.5 and the knob is turned to 0.5: the copy must put out 0.25.
window "VibePlugin FX" export_test.js data
product="$work/data/Exports/Test Product/Test Product"
codesign --verify --strict "$product.vst3" "$product.component" "$product.clap"
codesign --verify --strict --deep "$product.app"
codesign --verify --strict "$product.lv2"/*.dylib
echo "ok   the exported copies are signed"
env HAFEN_DATA_DIR="$work/data" "$work/window_test" "$product.clap" "$work/empty" "$here/product_test.js" \
    "${PICTURE:-$work/window.png}" | tee "$work/result"
passed
grep -q "loudest output: 0.2500" "$work/result" || { echo "FAIL the copy does not put out what the plugin did"; exit 1; }
echo "ok   a new instance of the copy has its sound"
# The LV2 one: its window shows the same, and it starts with the knob where it was.
env HAFEN_DATA_DIR="$work/data" "$work/window_test" "$product.lv2" "$work/empty" "$here/product_test.js" \
    "${PICTURE:-$work/window.png}" | tee "$work/result"
passed
cmake --build "$framework/build" --target lv2_test >/dev/null
"$(find "$framework/build" -name lv2_test -type f -perm +111 | head -1)" "$product.lv2" plugin half | tee "$work/result"
passed

# Sound files: loaded and saved by a plugin's GUI, and kept by the plugin.
window "VibePlugin FX" sample_test.js data
grep -q hello "$work/data/Documents/notes.txt" || { echo "FAIL a download link saved nothing"; exit 1; }
echo "ok   a download link in the GUI saves too"
voice="$work/data/Exports/Voice Check/Voice Check.clap"
env HAFEN_DATA_DIR="$work/data" "$work/window_test" "$voice" "$work/empty" "$here/sample_copy_test.js" \
    "${PICTURE:-$work/window.png}" | tee "$work/result"
passed
grep -q "loudest output: 0.1250" "$work/result" || { echo "FAIL the copy does not play the sound"; exit 1; }
echo "ok   and plays it"
[ -z "${KEEP:-}" ] || cp -R "$work/data/Exports" "$KEEP"
