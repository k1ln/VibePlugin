#!/usr/bin/env python3
"""Has Apple check the signed macOS zips of scripts/export-native.py, staples the tickets to the
bundles and zips them again. Many plugins go up in one submission.

    python3 scripts/notarize-native.py <folder with the zips> [--profile vibeplugin]

The profile is made once with "xcrun notarytool store-credentials".
"""
import argparse
import json
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path


def run(*command, **more):
    return subprocess.run([str(c) for c in command], **more)


def staple(bundle):
    """The ticket comes from Apple's servers, which a busy line does not always reach."""
    for attempt in range(6):
        if not run("xcrun", "stapler", "staple", "-q", bundle, capture_output=True).returncode:
            return True
        time.sleep(10 * (attempt + 1))
    return False


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("dist", type=Path)
    parser.add_argument("--profile", default="vibeplugin")
    parser.add_argument("--plugins", type=int, default=25, help="plugins per submission")
    args = parser.parse_args()
    done_file = args.dist / "notarized.json"
    done = set(json.loads(done_file.read_text())) if done_file.exists() else set()
    zips = {}
    for z in sorted(args.dist.glob("*-macos-*.zip")):
        if z.name not in done:
            zips.setdefault(z.name.split("-macos-")[0], []).append(z)
    plugins = sorted(zips)
    bad = []
    for at in range(0, len(plugins), args.plugins):
        with tempfile.TemporaryDirectory(dir=args.dist.parent) as tmp:
            stage = Path(tmp) / "stage"
            batch = [z for p in plugins[at:at + args.plugins] for z in zips[p]]
            for z in batch:
                run("ditto", "-x", "-k", z, stage / z.stem, check=True)
            upload = Path(tmp) / "upload.zip"
            run("ditto", "-c", "-k", stage, upload, check=True)
            r = run("xcrun", "notarytool", "submit", upload, "--keychain-profile", args.profile, "--wait",
                    "--output-format", "json", capture_output=True, text=True)
            answer = json.loads(r.stdout) if r.stdout.strip().startswith("{") else {}
            if answer.get("status") != "Accepted":
                print(f"not accepted: {r.stdout.strip()} {r.stderr.strip()}\n"
                      f"  xcrun notarytool log {answer.get('id')} --keychain-profile {args.profile}", flush=True)
                bad += [z.name for z in batch]
                continue
            upload.unlink()
            for z in batch:
                folder = stage / z.stem
                bundles = [p for p in folder.iterdir() if p.suffix in (".clap", ".vst3", ".component", ".app")]
                if not bundles:  # an LV2 folder cannot carry a ticket: macOS asks Apple when it loads
                    done.add(z.name)
                    continue
                if not staple(bundles[0]):
                    bad.append(z.name)
                    continue
                again = Path(tmp) / z.name
                run("ditto", "-c", "-k", "--keepParent", bundles[0], again, check=True)
                shutil.move(again, z)
                done.add(z.name)
        done_file.write_text(json.dumps(sorted(done)))
        print(f"{min(at + args.plugins, len(plugins))}/{len(plugins)} plugins, {len(bad)} zips failed", flush=True)
    print("failed:", bad or "none")
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
