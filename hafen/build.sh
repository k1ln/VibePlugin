#!/usr/bin/env bash
# Builds VibePlugin on Klanghafen (no JUCE) into build-hafen/plugins/. Nothing is installed.
#   hafen/build.sh [--compilers] [path to Klanghafen]      default: ../Klanghafen
# Builds two editions: VibePlugin, with AssemblyScript and Faust, which compile in its window, and
# VibePlugin Dev with every language. --compilers puts the compilers of the others inside each
# VibePlugin Dev plugin (about 1.2 GB each).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
compilers=
if [ "${1:-}" = --compilers ]; then compilers=yes; shift; fi
framework="$(cd "${1:-$here/../../Klanghafen}" && pwd)"
python=python3
# Git Bash on Windows: the paths as CMake and Python know them.
case "$(uname -s)" in
    MINGW*|MSYS*) python=python; here="$(cygpath -m "$here")"; framework="$(cygpath -m "$framework")" ;;
esac
# The standalone app, which an export can make too, needs Xcode's ibtool; the command line tools lack it.
if [ "$(uname -s)" = Darwin ] && ! xcrun --find ibtool >/dev/null 2>&1 && [ -d /Applications/Xcode.app ]; then
    export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
fi
[ -e "$framework/build/tools/zig" ] || "$python" "$framework/tools/setup.py"
"$python" "$here/page.py"   # the window's files, before CMake lists them
cmake -S "$framework" -B "$here/../build-hafen" -DHAFEN_LANGUAGES=c -DHAFEN_PLUGINS="$here/fx;$here/synth;$here/fx-dev;$here/synth-dev"
cmake --build "$here/../build-hafen" --config Release -j8
if [ -n "$compilers" ]; then
    plugins="$here/../build-hafen/plugins"
    [ -f "$framework/build/compilers/hafen-compile" ] || "$python" "$framework/tools/pack.py"
    "$python" "$framework/tools/bundle_compilers.py" "$framework/build/compilers" "$plugins/VibePlugin Dev "*
fi
