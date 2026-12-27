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


def cycle(vm, delay, *, expected_sha256=None, health=None):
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
        if (
            artifact.is_symlink()
            or artifact.suffix != ".png"
            or artifact.parent != vm.session()
        ):
            raise RuntimeError("unexpected browser receipt")
        digest = hashlib.sha256(artifact.read_bytes()).hexdigest()
        if expected_sha256 is not None and digest != expected_sha256:
            raise RuntimeError(f"Browser screenshot changed: {digest}")
    finally:
        control.commands(["stop"], expected_boot=uid)
    # Stop first, even if the media has become unsafe for further writes.
    if health is not None:
        health()
    monitor.check_automated_io()
    control.commands(["reset", "--confirm"], expected_boot=uid)
    if (
        any(
            (artifact.parent / name).exists()
            for name in ("run.qcow2", "guest.iso", "guest", "host")
        )
        or artifact.is_symlink()
        or not artifact.is_file()
        or hashlib.sha256(artifact.read_bytes()).hexdigest() != digest
    ):
        raise RuntimeError("unexpected reset contents")
    return dict(
        uuid=uid,
        artifact=str(artifact),
        sha256=digest,
        seconds=round(time.monotonic() - started, 2),
    )


def hourly(root, health, output, *, expected_sha256=None):
    """Run for at most two elapsed days. Never catch up missed awake hours."""
    deadline = time.clock_gettime(time.CLOCK_BOOTTIME) + 48 * 3600
    next_slot = time.monotonic()
    passed = skipped = 0
    for slot in range(48):
        remaining = deadline - time.clock_gettime(time.CLOCK_BOOTTIME)
        while remaining > 180 and (wait := next_slot - time.monotonic()) > 0:
            time.sleep(min(60, wait, remaining - 180))
            remaining = deadline - time.clock_gettime(time.CLOCK_BOOTTIME)
        if remaining <= 180:
            break
        next_slot = time.monotonic() + 3600
        health()
        control.require_storage(root)
        if (root / "active").exists():
            raise RuntimeError("Unresolved overlay")
        stats = monitor.sample()
        available = monitor.usable(stats)
        if available < 12288 or stats["pressure"]:
            skipped += 1
            output(
                slot=slot,
                state="skipped",
                available_mib=available,
                pressure=stats["pressure"],
            )
            continue
        output(slot=slot, state="starting")
        result = cycle(
            control.Machine(root), 45, health=health, expected_sha256=expected_sha256
        )
        health()
        expected_sha256 = result["sha256"]
        passed += 1
        output(slot=slot, state="passed", **result)
    output(
        state="finished", passed=passed, skipped=skipped, missed=48 - passed - skipped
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
    control.require_storage(control.ROOT)
    vm = control.Machine(control.ROOT)
    if not vm.base.is_file() or vm.base.is_symlink() or vm.base.stat().st_mode & 0o222:
        parser.error("seal a test base first")
    expected = None
    for i in range(opts.boots):
        if i:
            time.sleep(opts.interval)
        result = cycle(vm, opts.delay, expected_sha256=expected)
        expected = result["sha256"]
        print(json.dumps(result), flush=True)


if __name__ == "__main__":
    os.umask(0o077)
    main()
