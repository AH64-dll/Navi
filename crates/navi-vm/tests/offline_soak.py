"""Opt-in KVM exercise. Preserve failed overlays for inspection."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import time
import xml.etree.ElementTree as ET

import control
import monitor


def cycle(vm, delay):
    monitor.check_automated_io()
    started = time.monotonic()
    uid = control.commands(["start"])["uuid"]
    try:
        xml = ET.fromstring(vm.run("dumpxml", uid))
        if xml.find("devices/interface") is not None:
            raise RuntimeError("unexpected network interface")
        time.sleep(delay)
        monitor.check_automated_io()
        result = control.commands(["fixture"], expected_boot=uid)
        artifact = Path(result["artifact"])
        if artifact.suffix != ".png" or artifact.parent != vm.session():
            raise RuntimeError("unexpected browser receipt")
        digest = hashlib.sha256(artifact.read_bytes()).hexdigest()
    finally:
        control.commands(["stop"], expected_boot=uid)
    control.commands(["reset", "--confirm"], expected_boot=uid)
    if (
        any(
            (artifact.parent / name).exists()
            for name in ("run.qcow2", "guest.iso", "guest", "host")
        )
        or not artifact.is_file()
    ):
        raise RuntimeError("unexpected reset contents")
    return dict(
        uuid=uid,
        artifact=str(artifact),
        sha256=digest,
        seconds=round(time.monotonic() - started, 2),
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--confirm", action="store_true", required=True)
    parser.add_argument("--boots", type=int, required=True)
    parser.add_argument("--delay", type=int, default=45)
    parser.add_argument("--interval", type=int, default=0)
    opts = parser.parse_args()
    if not 1 <= opts.boots <= 200 or not 1 <= opts.delay <= 240 or opts.interval < 0:
        parser.error("use 1..200 boots, 1..240 seconds delay, nonnegative interval")
    vm = control.Machine(control.ROOT)
    if not vm.base.is_file() or vm.base.is_symlink() or vm.base.stat().st_mode & 0o222:
        parser.error("seal a test base first")
    for i in range(opts.boots):
        if i:
            time.sleep(opts.interval)
        print(json.dumps(cycle(vm, opts.delay)), flush=True)


if __name__ == "__main__":
    os.umask(0o077)
    main()
