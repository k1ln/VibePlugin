#!/usr/bin/env python3
"""Uploads the zips of scripts/export-native.py to the bucket the gallery links to, packs all LV2
plugins of each OS into one archive, and writes docs/gallery/native/index.json.

    python3 scripts/publish-native.py <folder with zips> [more folders] [--no-upload]

Credentials and bucket come from .env.scaleway (as for scripts/build-vst3-gallery.mjs). What an
earlier run published for other plugins or systems stays in the list.
"""
import argparse
import json
import os
import re
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MANIFEST = ROOT / "docs/gallery/native/index.json"
NAME = re.compile(r"^(.+)-(macos|windows|linux)-(clap|vst3|au|lv2|app)\.zip$")
PREFIX = "native/"


def environment():
    env = dict(os.environ)
    file = ROOT / ".env.scaleway"
    if file.exists():
        for line in file.read_text().splitlines():
            key, eq, value = line.partition("=")
            if eq and not key.startswith("#"):
                env.setdefault(key.strip(), value.strip().strip("\"'"))
    env.setdefault("AWS_ACCESS_KEY_ID", env.get("SCW_ACCESS_KEY", ""))
    env.setdefault("AWS_SECRET_ACCESS_KEY", env.get("SCW_SECRET_KEY", ""))
    env.setdefault("SCW_REGION", "fr-par")
    return env


def upload(files, env):
    with tempfile.TemporaryDirectory() as stage:
        for f in files:
            (Path(stage) / f.name).symlink_to(f.resolve())
        subprocess.run(["aws", "s3", "sync", stage, f"s3://{env['SCW_BUCKET']}/{PREFIX}", "--follow-symlinks",
                        "--endpoint-url", f"https://s3.{env['SCW_REGION']}.scw.cloud", "--region", env["SCW_REGION"],
                        "--acl", "public-read", "--content-type", "application/zip",
                        "--cache-control", "public, max-age=3600", "--only-show-errors"], env=env, check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("folders", nargs="+", type=Path)
    parser.add_argument("--no-upload", action="store_true")
    args = parser.parse_args()
    env = environment()
    if not env.get("SCW_BUCKET"):
        sys.exit("SCW_BUCKET is missing (.env.scaleway)")

    # The committed gallery: a plugin still being written is not part of "all".
    tracked = subprocess.run(["git", "ls-files", "docs/gallery/data/*.vstai"], cwd=ROOT, capture_output=True, text=True, check=True).stdout
    ids = {Path(line).stem for line in tracked.split()}
    found = {}  # (id, os, format) -> zip
    for folder in args.folders:
        for f in sorted(folder.rglob("*.zip")):
            match = NAME.match(f.name)
            if match and match[1] in ids:
                found[match.groups()] = f

    manifest = json.loads(MANIFEST.read_text()) if MANIFEST.exists() else {"items": {}, "all": {}}
    manifest["base"] = f"https://{env['SCW_BUCKET']}.s3.{env['SCW_REGION']}.scw.cloud/{PREFIX}"
    for (slug, system, kind), f in found.items():
        manifest["items"].setdefault(slug, {}).setdefault(system, {})[kind] = f.stat().st_size

    archives = []
    with tempfile.TemporaryDirectory() as tmp:
        for system in sorted({k[1] for k in found}):
            parts = [f for (_, s, kind), f in sorted(found.items()) if s == system and kind == "lv2"]
            if len(parts) < len(ids) * 0.9:  # a test run: do not replace the archive of everything
                print(f"{system}: {len(parts)} LV2 plugins, too few for an archive of all")
                continue
            out = Path(tmp) / f"vibeplugin-gallery-lv2-{system}.zip"
            with zipfile.ZipFile(out, "w") as whole:
                for part in parts:
                    with zipfile.ZipFile(part) as one:
                        for info in one.infolist():
                            if info.is_dir() or info.filename.startswith("__MACOSX/") or "/._" in info.filename:
                                continue
                            info.compress_type = zipfile.ZIP_DEFLATED
                            whole.writestr(info, one.read(info))  # info keeps the file mode
            manifest["all"].setdefault(system, {})["lv2"] = {"file": out.name, "bytes": out.stat().st_size, "count": len(parts)}
            archives.append(out)
        if not args.no_upload:
            upload([*found.values(), *archives], env)
            print(f"uploaded {len(found)} zips and {len(archives)} archives")

    manifest["items"] = dict(sorted(manifest["items"].items()))
    MANIFEST.parent.mkdir(parents=True, exist_ok=True)
    MANIFEST.write_text(json.dumps(manifest, separators=(",", ":")) + "\n")
    print(f"{MANIFEST.relative_to(ROOT)}: {len(manifest['items'])} plugins")


if __name__ == "__main__":
    main()
