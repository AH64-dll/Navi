"""Read one Fedora hourly JSONL run and recheck its retained browser receipts."""

import argparse
from datetime import datetime
import hashlib
import json
import math
from pathlib import Path
import re
import sys
import uuid

EXPECTED = "15fa982aa6856d0dfa5f0af886e740d240d872c08e7487beff46d7d980cceb74"


def verify(lines, root, expected=EXPECTED):
    root = root.resolve(strict=True)
    boots, sessions = set(), set()
    passed = skipped = 0
    previous = last_attempt = started = None
    terminal = None
    for index, line in enumerate(lines):
        row = json.loads(line)
        if not isinstance(row, dict) or terminal:
            raise ValueError("Invalid record or extra data after terminal state")
        now = datetime.fromisoformat(row["time"])
        if now.tzinfo is None or (previous and now < previous):
            raise ValueError("Missing time zone or clock moved backwards")
        previous = now
        state = row["state"]
        if index == 0:
            if state != "armed":
                raise ValueError("Expected one run beginning with armed")
            armed = now
            continue
        slot = passed + skipped
        if state == "stopped":
            terminal = "stopped"
            continue
        if state == "finished":
            counts = (row["passed"], row["skipped"], row["missed"])
            if (
                started
                or any(type(n) is not int for n in counts)
                or counts != (passed, skipped, 48 - slot)
            ):
                raise ValueError("Final counts disagree with the log")
            terminal = "complete" if passed == 48 else "partial"
            continue
        if slot >= 48 or type(row["slot"]) is not int or row["slot"] != slot:
            raise ValueError("Unexpected slot number")
        if state in ("starting", "skipped") and not started:
            if (now - armed).total_seconds() >= 48 * 3600:
                raise ValueError("Attempt outside pilot window")
            # Status sampling can delay a timestamp slightly after the slot opens.
            if last_attempt and (now - last_attempt).total_seconds() < 3595:
                raise ValueError("Slots too close together")
            last_attempt = now
            if state == "skipped":
                if (
                    type(row["pressure"]) is not bool
                    or type(row["available_mib"]) is not int
                ):
                    raise ValueError("Invalid pressure or memory sample")
                if row["pressure"] is not True and row["available_mib"] >= 12288:
                    raise ValueError("Skip without memory or pressure constraint")
                skipped += 1
            else:
                started = now
            continue
        if state != "passed" or not started:
            raise ValueError("Invalid boot sequence")
        seconds = row["seconds"]
        if (
            not math.isfinite(seconds)
            or not 45 <= seconds <= (now - started).total_seconds() + 1
        ):
            raise ValueError("Invalid boot duration")
        boot = uuid.UUID(row["uuid"])
        image = Path(row["artifact"])
        session = image.parent
        if (
            boot in boots
            or session in sessions
            or session.parent != root
            or not re.fullmatch("[0-9a-f]{32}", session.name)
            or not re.fullmatch(r"[0-9a-f]{32}\.png", image.name)
            or image.resolve(strict=True) != image
            or not image.is_file()
            or image.stat().st_nlink != 1
            or image.stat().st_size > 4 * 1024 * 1024
            or row["sha256"] != expected
            or hashlib.sha256(image.read_bytes()).hexdigest() != expected
        ):
            raise ValueError(f"Invalid or reused receipt at slot {slot}")
        if any(
            (session / name).exists() or (session / name).is_symlink()
            for name in ("run.qcow2", "guest.iso", "guest", "host")
        ):
            raise ValueError(f"Incomplete reset at slot {slot}")
        boots.add(boot)
        sessions.add(session)
        passed += 1
        started = None
    if previous is None:
        raise ValueError("Empty log")
    return dict(
        state=terminal or "unfinished",
        passed=passed,
        skipped=skipped,
        missed=48 - passed - skipped if terminal in ("complete", "partial") else None,
        unresolved_slot=passed + skipped if started else None,
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("log", type=Path)
    parser.add_argument("root", type=Path)
    args = parser.parse_args()
    try:
        with args.log.open() as lines:
            result = verify(lines, args.root)
    except (
        ValueError,
        OSError,
        RuntimeError,
        KeyError,
        TypeError,
        AttributeError,
        OverflowError,
    ) as exc:
        sys.exit(f"Cannot verify run: {exc}")
    print(json.dumps(result))
    sys.exit(0 if result["state"] == "complete" else 2)
