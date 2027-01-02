#!/usr/bin/env python3
"""Every gallery plugin as a native CLAP, VST3, LV2, standalone app (and, on macOS, Audio Unit),
built with Klanghafen (https://github.com/k1ln/Klanghafen) and zipped, one zip per plugin and format.

    python3 scripts/export-native.py --hafen ../Klanghafen --work /tmp/export [--shard 0/8] [ids...]

The Klanghafen checkout needs its compilers (python3 tools/setup.py). Zips land in <work>/dist as
<id>-<os>-<format>.zip. .github/workflows/gallery-native.yml runs this for Linux and Windows.
On macOS, --sign "Developer ID Application: ..." signs what it zips (scripts/notarize-native.py
then has Apple check it).
"""
import argparse
import json
import platform
import re
import shutil
import subprocess
import sys
import time
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OS = {"Darwin": "macos", "Windows": "windows", "Linux": "linux"}[platform.system()]
FORMATS = ["clap", "vst3", "lv2", "app"] + (["au"] if OS == "macos" else [])
TARGETS = ["clap", "vst3", "lv2", "lv2ui", "lv2ttl", "standalone", "notices"] + (["auv2", "auv2_plist"] if OS == "macos" else [])

# Plugins with releases of their own; everything else stays 1.0.0.
VERSIONS = {"rosewood-violin": "1.1.0", "rosewood-strings": "1.1.0"}
# Windows that want another size than the importer's.
WINDOWS = {"goldmessing": [980, 816]}


def run(*command, **more):
    return subprocess.run([str(c) for c in command], **more)


def prepare(hafen, plugins):
    """Every gallery plugin as a Klanghafen folder. All of them, so names and codes come out the
    same whatever part of them is built."""
    shutil.rmtree(plugins, ignore_errors=True)
    sources = sorted((ROOT / "docs/gallery/data").glob("*.vstai"))
    done = run(sys.executable, hafen / "hafen", "import", "--into", plugins, *sources)
    if done.returncode:
        print("some plugins could not be imported, see above", flush=True)
    names = set()
    for file in sorted(plugins.glob("*/plugin.json")):
        folder, slug = file.parent, file.parent.name
        m = json.loads(file.read_text(encoding="utf-8"))
        m.update(vendor="VibePlugin", au_manufacturer="Vibp", version=VERSIONS.get(slug, "1.0.0"),
                 id="com.vibeplugin." + re.sub(r"[^a-z0-9]", "", slug.lower()))
        m["window"] = WINDOWS.get(slug, m["window"])
        m["name"] = m["name"].replace("&", "and")  # build commands do not survive an "&"
        # Two names that differ only in case or spaces would be one file on a Mac or on Windows.
        name, number = m["name"], 2
        while re.sub(r"[^a-z0-9]", "", m["name"].lower()) in names:
            m["name"] = f"{name} {number}"
            m["file"] = re.sub(r"[^A-Za-z0-9]", "", m["name"].title())
            m["au_code"] = m["au_code"][:3] + str(number)
            number += 1
        names.add(re.sub(r"[^a-z0-9]", "", m["name"].lower()))
        # A plugin under its own license (factory/plugins/<id>/LICENSE) carries it along.
        own = [ROOT / "factory/plugins" / slug / f for f in ("LICENSE", "NOTICE")]
        if own[0].is_file():
            m["notices"] = []
            for text in filter(Path.is_file, own):
                shutil.copyfile(text, folder / f"{text.name}.txt")
                m["notices"].append(f"{text.name}.txt")
        file.write_text(json.dumps(m, indent=2, ensure_ascii=False), encoding="utf-8")


def built(build, m):
    """What the build made of one plugin, by format."""
    out, f, name = build / "plugins", m["file"], m["name"]
    patterns = {"clap": f"{f}.clap", "vst3": f"{f}.vst3", "lv2": f"{f}.lv2", "au": f"{f}.component",
                "app": {"macos": f"{name}.app", "windows": f"{name}.exe", "linux": name}[OS]}
    found = {}
    for kind in FORMATS:
        # Make and Ninja write into plugins/, Visual Studio into plugins/<format>/Release/. The
        # shallowest match: a VST3 folder holds a binary of the same name deeper down.
        hits = [out / "LV2" / patterns[kind]] if kind == "lv2" else [
            h for depth in ("", "*/", "*/*/") for h in out.glob(depth + patterns[kind])]
        for hit in hits:
            if hit.exists() and binary_size(hit) > 100_000:  # a bundle without its program is no plugin
                found[kind] = hit
                break
    return found


def binary_size(path):
    if path.is_file():
        return path.stat().st_size
    return max((p.stat().st_size for p in path.rglob("*") if p.is_file()), default=0)


def sign(path, identity, entitlements=None):
    extra = ["--entitlements", entitlements] if entitlements else []
    for _ in range(4):
        r = run("codesign", "--force", "--sign", identity, "--options", "runtime", "--timestamp", *extra, path, capture_output=True, text=True)
        if not r.returncode:
            return run("codesign", "--verify", "--strict", path, check=True, capture_output=True)
        time.sleep(3)  # Apple's timestamp server is sometimes busy
    raise RuntimeError(r.stderr)


def archive(source, zip_path, extra_files):
    """source (a file or a folder) with its name, and extra_files beside it."""
    zip_path.unlink(missing_ok=True)
    if OS == "macos":  # ditto keeps what a signature covers
        run("ditto", "-c", "-k", "--keepParent", source, zip_path, check=True)
    with zipfile.ZipFile(zip_path, "a" if OS == "macos" else "w", zipfile.ZIP_DEFLATED) as z:
        if OS != "macos":
            for p in [source] if source.is_file() else sorted(source.rglob("*")):
                if p.is_file():
                    z.write(p, p.relative_to(source.parent).as_posix())
        for p in extra_files:
            z.write(p, p.name)


def package(build, dist, stage, m, slug, args):
    done = built(build, m)
    for kind, source in done.items():
        extra = []
        if kind == "clap" and source.is_file():
            extra = [p for p in [source.parent / (source.name + ".LICENSES.txt")] if p.is_file()]
        if kind == "app" and source.is_file():
            # The programs share one folder, and so one license file: give each its own.
            key = "plugins_" + re.sub(r"[^A-Za-z0-9]", "_", slug)  # as cmake/Dsp.cmake names it
            extra = list(build.glob(f"generated/**/*{key}/THIRD_PARTY_LICENSES.txt"))
        if args.sign:
            copy = stage / slug / kind / source.name
            shutil.rmtree(copy.parent, ignore_errors=True)
            copy.parent.mkdir(parents=True)
            shutil.copytree(source, copy, symlinks=True)
            if kind == "lv2":
                for lib in copy.glob("*.so"):
                    sign(lib, args.sign)
            else:
                sign(copy, args.sign, args.entitlements if kind == "app" else None)
            source = copy
        archive(source, dist / f"{slug}-{OS}-{kind}.zip", [p for p in extra if p.is_file()])
    shutil.rmtree(stage / slug, ignore_errors=True)
    return done


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("ids", nargs="*", help="gallery ids; none: all of them")
    parser.add_argument("--hafen", required=True, type=Path, help="a Klanghafen checkout")
    parser.add_argument("--work", required=True, type=Path, help="scratch folder for the build and the zips")
    parser.add_argument("--shard", default="0/1", help="i/n: build the i-th of n parts")
    parser.add_argument("--sign", help="macOS: a Developer ID Application identity")
    parser.add_argument("--batch", type=int, default=12)
    parser.add_argument("--jobs", type=int, default=4)
    args = parser.parse_args()
    hafen, work = args.hafen.resolve(), args.work.resolve()
    plugins, build, dist, stage = work / "plugins", work / "build", work / "dist", work / "stage"
    dist.mkdir(parents=True, exist_ok=True)
    args.entitlements = work / "jit.entitlements"
    args.entitlements.write_text(
        '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n'
        '<plist version="1.0"><dict>\n<key>com.apple.security.cs.allow-jit</key><true/>\n'
        '<key>com.apple.security.cs.allow-unsigned-executable-memory</key><true/>\n</dict></plist>\n')

    prepare(hafen, plugins)
    every = sorted(p.parent.name for p in plugins.glob("*/plugin.json"))
    part, parts = map(int, args.shard.split("/"))
    todo = [s for s in (args.ids or every) if s in every][part::parts]
    # A plugin whose zips are all there is done: a stopped run goes on where it was.
    todo = [s for s in todo if not all((dist / f"{s}-{OS}-{kind}.zip").is_file() for kind in FORMATS)]
    manifests = {s: json.loads((plugins / s / "plugin.json").read_text(encoding="utf-8")) for s in todo}
    print(f"{len(todo)} of {len(every)} plugins for {OS}", flush=True)
    # Ninja builds several targets at once; make takes them one after the other.
    ninja = OS != "windows" and shutil.which("ninja")
    run("cmake", "-S", hafen, "-B", build, *(["-G", "Ninja"] if ninja else []), "-DCMAKE_BUILD_TYPE=Release", "-DHAFEN_LANGUAGES=assemblyscript",
        "-DHAFEN_PLUGINS=" + ";".join((plugins / s).as_posix() for s in todo), check=True)

    failed = {}
    for at in range(0, len(todo), args.batch):
        batch = todo[at:at + args.batch]
        targets = [f"{manifests[s]['file']}_{t}" for s in batch for t in TARGETS]
        keep_going = ["--", "-k", *(["0"] if ninja else [])] if OS != "windows" else []
        r = run("cmake", "--build", build, "--config", "Release", "--parallel", args.jobs, "--target", *targets, *keep_going)
        for slug in batch:
            m = manifests[slug]
            try:
                done = package(build, dist, stage, m, slug, args)
                missing = [k for k in FORMATS if k not in done]
                if missing:
                    failed[slug] = "missing: " + ", ".join(missing)
                for source in done.values():  # keep the disk from filling up
                    shutil.rmtree(source) if source.is_dir() else source.unlink()
            except Exception as e:  # noqa: BLE001 - one plugin must not stop the rest
                failed[slug] = str(e)[-300:]
        print(f"{at + len(batch)}/{len(todo)} build={r.returncode} failed={len(failed)}", flush=True)
    (work / f"failed-{OS}-{part}.json").write_text(json.dumps(failed, indent=1))
    print("failed:", failed or "none", flush=True)
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
