#!/usr/bin/env bash
# Builds VibePlugin on Klanghafen (no JUCE) into build-hafen/plugins/. Nothing is installed.
#   hafen/build.sh [path to Klanghafen]      default: ../Klanghafen
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
framework="$(cd "${1:-$here/../../Klanghafen}" && pwd)"
[ -x "$framework/build/tools/zig" ] || python3 "$framework/tools/setup.py"
python3 "$here/page.py"   # the window's files, before CMake lists them
cmake -S "$framework" -B "$here/../build-hafen" -DHAFEN_LANGUAGES=c -DHAFEN_PLUGINS="$here/fx;$here/synth"
cmake --build "$here/../build-hafen" -j8
