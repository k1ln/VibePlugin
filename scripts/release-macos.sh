#!/usr/bin/env bash
# =====================================================================
#  The macOS release of VibePlugin on Klanghafen: build, sign with the Developer ID, notarize,
#  staple and package.
#
#    scripts/release-macos.sh [--no-notarize] [path to Klanghafen]      default: ../Klanghafen
#
#  Makes in dist/release/vX.Y.Z, the version being the one in hafen/fx/plugin.json:
#    VibePlugin-Standard-{VST3,AU}-vX.Y.Z-macos.zip    VibePlugin FX and Synth (AssemblyScript, Faust)
#    VibePlugin-Dev-{VST3,AU}-vX.Y.Z-macos.zip         VibePlugin Dev FX and Synth: every language,
#                                                      the compilers inside each plugin
#
#  Needs: the Developer ID Application certificate in the keychain, a notarytool keychain profile
#  (default "vibeplugin", see `xcrun notarytool store-credentials`), compiler/node_modules
#  (compiler/build.sh) and Klanghafen's compilers (tools/setup.py).
#
#  RELEASING, after the commit is pushed:
#    ./scripts/release-macos.sh
#    gh release create vX.Y.Z dist/release/vX.Y.Z/*.zip --title "VibePlugin X.Y.Z" --notes "..."
#  The new tag starts .github/workflows/release.yml, which adds Windows and Linux.
# =====================================================================
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
notarize=yes
if [ "${1:-}" = --no-notarize ]; then notarize=; shift; fi
FRAMEWORK="$(cd "${1:-$REPO/../Klanghafen}" && pwd)"

IDENTITY="${VSTAI_SIGN_ID:-Developer ID Application: Kilian Hertel (8P7SXGP62N)}"
PROFILE="${VSTAI_NOTARY_PROFILE:-vibeplugin}"
STAGE="$REPO/dist/stage"

version_of() { python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["version"])' "$1"; }
VERSION="$(version_of "$REPO/hafen/fx/plugin.json")"
for edition in synth fx-dev synth-dev; do
  [ "$(version_of "$REPO/hafen/$edition/plugin.json")" = "$VERSION" ] ||
    { echo "!! hafen/$edition/plugin.json has another version than hafen/fx/plugin.json" >&2; exit 1; }
done
OUT="$REPO/dist/release/v$VERSION"    # earlier versions stay
echo "==> VibePlugin $VERSION  (identity: $IDENTITY)"

# ---- 1. the plugins, and the compiler pack with every program signed ---
"$REPO/hafen/build.sh" "$FRAMEWORK"
python3 "$FRAMEWORK/tools/pack.py" --sign "$IDENTITY"

# ---- 2. copies to sign: build-hafen stays as it was --------------------
rm -rf "$OUT" "$STAGE"
mkdir -p "$OUT" "$STAGE/upload/vst3" "$STAGE/upload/au" "$STAGE/upload/dev-vst3" "$STAGE/upload/dev-au"
BUNDLES=()
for name in "VibePlugin FX" "VibePlugin Synth" "VibePlugin Dev FX" "VibePlugin Dev Synth"; do
  case "$name" in *" Dev "*) edition=dev- ;; *) edition= ;; esac
  for kind in vst3:vst3 component:au; do
    copy="$STAGE/upload/$edition${kind#*:}/$name.${kind%:*}"
    cp -Rc "$REPO/build-hafen/plugins/$name.${kind%:*}" "$copy"
    if [ -n "$edition" ]; then
      python3 "$FRAMEWORK/tools/bundle_compilers.py" "$FRAMEWORK/build/compilers" "$copy"
    elif [ -e "$copy/Contents/Resources/compilers" ]; then
      echo "!! $name has compilers inside: remove build-hafen and run again" >&2; exit 1
    fi
    BUNDLES+=("$copy")
  done
done

# ---- 3. sign ------------------------------------------------------------
# The compilers are already signed; the plugin's signature covers them as they are. The hardened
# runtime and a timestamp: Apple notarizes nothing without them.
for bundle in "${BUNDLES[@]}"; do
  echo "==> signing ${bundle##*/}"
  # The standalone app's program, kept in Resources for exporting, is not signed with the
  # bundle, and Apple wants every program signed.
  for program in "$bundle/Contents/Resources/formats/standalone/MacOS/"*; do
    [ -f "$program" ] || continue
    codesign --force --sign "$IDENTITY" --options runtime --timestamp "$program"
  done
  codesign --force --sign "$IDENTITY" --options runtime --timestamp "$bundle"
  codesign --verify --deep --strict "$bundle"
done

# The signed compilers have to work, and using them must not break the seal.
inside="$STAGE/upload/dev-vst3/VibePlugin Dev FX.vst3"
echo "==> every starter, compiled by the signed compilers"
python3 "$FRAMEWORK/core/test/compile_test.py" \
  "$inside/Contents/Resources/compilers/hafen-compile" "$inside/Contents/Resources/compilers"
codesign --verify --deep --strict "$inside"

# ---- 4. notarize, all of them in one upload -----------------------------
if [ -n "$notarize" ]; then
  echo "==> uploading to Apple, then waiting for the answer (the Dev plugins are large)"
  ditto -c -k --sequesterRsrc "$STAGE/upload" "$STAGE/upload.zip"
  answer="$(xcrun notarytool submit "$STAGE/upload.zip" --keychain-profile "$PROFILE" --wait 2>&1)" || true
  echo "$answer"
  case "$answer" in
    *"status: Accepted"*) ;;
    *) echo "!! Apple did not accept it: xcrun notarytool log <id> --keychain-profile $PROFILE" >&2; exit 1 ;;
  esac
  for bundle in "${BUNDLES[@]}"; do
    xcrun stapler staple "$bundle"    # so it also opens without a network
    xcrun stapler validate "$bundle"
  done
fi

# ---- 5. package ---------------------------------------------------------
# Both plugins of a format at the archive's root, so unzipping gives two .vst3s to drop into the
# VST3 folder, or two .component files for ~/Library/Audio/Plug-Ins/Components.
package() { ( cd "$STAGE/upload/$1" && ditto -c -k --sequesterRsrc . "$OUT/$2" ); }
package vst3     "VibePlugin-Standard-VST3-v$VERSION-macos.zip"
package au       "VibePlugin-Standard-AU-v$VERSION-macos.zip"
package dev-vst3 "VibePlugin-Dev-VST3-v$VERSION-macos.zip"
package dev-au   "VibePlugin-Dev-AU-v$VERSION-macos.zip"
rm -rf "$STAGE"

echo
ls -lh "$OUT" | awk 'NR > 1 {print "    " $5 "  " $9 " " $10}'
if [ -n "$notarize" ]; then
  echo "    next: gh release create v$VERSION dist/release/v$VERSION/*.zip --title \"VibePlugin $VERSION\" --notes \"...\""
else
  echo "    NOT notarized: other Macs will refuse these. Do not release them."
fi
