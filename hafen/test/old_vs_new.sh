#!/usr/bin/env bash
# macOS. Compares the installed JUCE VibePlugin with the one built by hafen/build.sh, for a few
# factory plugins (or the .vstai files given).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$here/../.."
build="$root/build-hafen"
sdk="$build/_deps/vst3sdk-src"
lib="$build/lib/Release"
out="$build/old_vs_new"
clang++ -std=c++17 -O1 -fobjc-arc -DRELEASE=1 -I "$sdk" -x objective-c++ \
    "$here/old_vs_new.cpp" "$sdk/public.sdk/source/vst/hosting/module_mac.mm" \
    "$sdk/public.sdk/source/common/memorystream.cpp" "$sdk/public.sdk/source/vst/utility/stringconvert.cpp" "$sdk/public.sdk/source/vst/hosting/plugprovider.cpp" \
    -x none "$lib/libsdk_hosting.a" "$lib/libsdk_common.a" "$lib/libsdk.a" "$lib/libbase.a" "$lib/libpluginterfaces.a" \
    -framework Cocoa -framework CoreFoundation -o "$out"
[ $# -gt 0 ] || set -- "$root/factory/plugins/acid-bass/acid-bass.vstai"
failed=0
for document in "$@"; do
    kind=FX
    grep -q '"isInstrument": *true' "$document" && kind=Synth
    "$out" "$HOME/Library/Audio/Plug-Ins/VST3/VibePlugin $kind.vst3" "$build/plugins/VibePlugin $kind.vst3" "$document" || failed=1
done
exit $failed
