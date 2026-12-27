"""Package the full, local-only Linux preview from Git and three dist binaries."""

import argparse
import hashlib
import io
import json
from pathlib import Path
import stat
import subprocess
import zipfile

ROOT = Path(__file__).resolve().parents[2]
NAME = "Navi-Linux-Preview"
START = """# Navi Linux preview

Use x86-64 Linux with glibc 2.39 or newer and Python 3.11 or newer.
Extract the whole archive and open a terminal in this directory.

Run `sha256sum --quiet -c SHA256SUMS` to check the extracted files.
Run `./bin/navid vm doctor` for local VM readiness checks.
The optional public tunnel helper, guest OS, browser and model weights are excluded.

For a per-user installation, back up your existing installation first.
Run `bash install-navi.sh` to replace user launchers, binaries and service files.
The installer leaves services stopped if they were stopped and does not restart running ones.
The installed launchers work independently of the extracted directory.

See [Linux setup](source/README.md), [T3 OS](source/docs/T3OS.md) and
[Mini](source/docs/Mini.md). Run archive commands from this directory.
Run source build commands from the source directory.
"""


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dist", type=Path)
    parser.add_argument("notices", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    rev = git("rev-parse", "HEAD").decode().strip()
    if git("status", "--short", "--untracked-files=no"):
        parser.error("Commit tracked changes before packaging")
    with zipfile.ZipFile(args.notices) as notices:
        if notices.testzip() or not json.loads(
            notices.read("dependency-licenses.json")
        ):
            parser.error("Invalid third-party notices")

    files = {}
    with zipfile.ZipFile(io.BytesIO(git("archive", "--format=zip", rev))) as source:
        for entry in source.infolist():
            if entry.is_dir():
                continue
            name = entry.filename
            if stat.S_ISLNK(entry.external_attr >> 16) or any(
                c in name for c in "\r\n\\"
            ):
                parser.error(f"Unsupported archive entry {name!r}")
            item = (
                source.read(entry),
                0o755 if entry.external_attr >> 16 & 0o111 else 0o644,
            )
            files["source/" + name] = item
            if name in ("install-navi.sh", "LICENSE"):
                files[name] = item
            elif name.startswith("skills/"):
                files["bin/" + name] = item
            elif name.startswith("crates/navi-vm/python/") and name.endswith(".py"):
                files["bin/navi-vm-python/" + Path(name).name] = item
            elif name.startswith("crates/navi-vm/guest/"):
                files["bin/navi-vm-python/guest/" + Path(name).name] = item

    executables = {}
    for name in ("navid", "anu-bot", "navi-vm"):
        binary = (args.dist / name).read_bytes()
        if binary[:6] != b"\x7fELF\x02\x01" or binary[18:20] != b"\x3e\x00":
            parser.error(f"Expected x86-64 ELF for {name}")
        files["bin/" + name] = binary, 0o755
        executables[name] = hashlib.sha256(binary).hexdigest()
    manifest = dict(
        source_revision=rev, target="x86_64-unknown-linux-gnu", executables=executables
    )
    files["BUILD.json"] = (json.dumps(manifest, indent=2) + "\n").encode(), 0o644
    files["START-HERE.md"] = START.encode(), 0o644
    files["licenses/third-party.zip"] = args.notices.read_bytes(), 0o644
    files["SHA256SUMS"] = (
        "".join(
            f"{hashlib.sha256(data).hexdigest()}  {name}\n"
            for name, (data, _) in sorted(files.items())
        ).encode(),
        0o644,
    )
    with zipfile.ZipFile(args.output, "x") as bundle:
        for name, (data, mode) in sorted(files.items()):
            info = zipfile.ZipInfo(f"{NAME}/{name}")
            info.create_system = 3
            info.external_attr = (stat.S_IFREG | mode) << 16
            bundle.writestr(info, data, compress_type=zipfile.ZIP_DEFLATED)
    print(hashlib.sha256(args.output.read_bytes()).hexdigest(), args.output.name)


if __name__ == "__main__":
    main()
