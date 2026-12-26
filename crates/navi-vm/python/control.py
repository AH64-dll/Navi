"""Navi desktop VM commands. Host actions originate here, never in a guest message."""

import argparse
import json
import os
import shutil
import subprocess
import sys
import time
import uuid
from pathlib import Path

import gate
import meter
from machine import Machine
from monitor import sample, usable
from preflight import probe

ROOT = Path.home() / ".local/share/navi/t3"
BIN = Path(__file__).resolve().parent.parent / "bin/navi-vm"
if not BIN.is_file():
    BIN = (
        Path(
            os.environ.get(
                "CARGO_TARGET_DIR", Path(__file__).resolve().parents[3] / "target"
            )
        )
        / "dist/navi-vm"
    )

if os.environ.get("NAVI_VM_BINARY"):
    BIN = Path(os.environ["NAVI_VM_BINARY"])


def rust(*args, data=None, timeout=15):
    cp = subprocess.run(
        [BIN, *args],
        text=True,
        input=json.dumps(data),
        capture_output=True,
        timeout=timeout,
    )
    if cp.returncode:
        raise RuntimeError(cp.stderr.strip()[-300:] or "worker unavailable")
    return json.loads(cp.stdout)


def doctor():
    report = probe()
    stats = sample()
    report["checks"]["memory_budget"] = usable() >= 12288
    report["checks"]["runtime"] = BIN.is_file() and bool(shutil.which("openssl"))
    from importlib.util import find_spec

    report["checks"]["iso_builder"] = bool(
        shutil.which("xorriso") or find_spec("pycdlib")
    )
    report["ready"] = all(report["checks"].values())
    report["resources"] = stats
    if BIN.is_file():
        report["advisory_policy"] = rust(
            "policy", data=[usable(), 8192, 8192, 0, stats["pressure"], False]
        )
    return report


def read_event():
    raw = sys.stdin.buffer.read(8193)
    if len(raw) > 8192:
        raise ValueError("event exceeds 8192 bytes")
    return json.loads(raw)


def commands(args):
    parser = argparse.ArgumentParser(prog="navid vm")
    parser.add_argument(
        "command",
        choices=[
            "doctor",
            "status",
            "list",
            "install",
            "configure",
            "seal",
            "start",
            "balance",
            "stop",
            "fixture",
            "text",
            "recover",
            "reset",
            "dashboard",
            "event",
            "providers",
            "pause",
            "resume",
            "usage",
            "plan",
        ],
    )
    parser.add_argument("--iso", type=Path)
    parser.add_argument(
        "--allow-network",
        action="store_true",
        help="enable guest networking including possible LAN access",
    )
    parser.add_argument(
        "--confirm",
        action="store_true",
        help="confirm sealing or deleting the stopped working disk",
    )
    parser.add_argument(
        "--extra-gib", type=int, default=0, choices=range(0, 257), metavar="0..256"
    )
    parser.add_argument("--cpus", type=int, default=4)
    opts = parser.parse_args(args)
    c = opts.command
    if c == "providers":
        from profile_status import profile_status

        return profile_status()
    if c in ("usage", "pause", "resume"):
        vm = Machine(ROOT)
        with vm.lock():
            if c != "usage":
                gate.set_paused(ROOT, c == "pause")
            return dict(meter.report(ROOT), limit=20, paused=gate.paused(ROOT))
    if c == "plan":
        if not opts.confirm:
            parser.error("plan --confirm uses one paid Go planner turn when required")
        from decisions import plan

        vm = Machine(ROOT)
        gate.check_allowed(ROOT, c)
        event = read_event()
        with vm.lock():
            gate.check_allowed(ROOT, c)
            e = rust("event", ROOT, "20", data=event)
            if e["action"] != "planner":
                return e
            attempt = meter.begin(ROOT)
        try:
            answer = plan(e["request"])
        except Exception:
            meter.finish(ROOT, attempt, None, False)
            raise
        meter.finish(ROOT, attempt, answer.get("usage"), True)
        return answer
    if c == "doctor":
        return doctor()
    if c == "dashboard":
        import ui

        ui.show(lambda args: json.dumps(commands(args), indent=2))
        return
    vm = Machine(ROOT)
    if c == "balance":
        from elastic import monitor

        return monitor(vm, rust)
    if c == "stop":
        with vm.lock():
            return {"stopped": vm.stop()}
    if c == "event":
        return rust("event", ROOT, "20", data=read_event())
    if c == "list":
        return {
            d.name: rust("list", d)
            for d in ROOT.iterdir()
            if len(d.name) == 32
            and d.is_dir()
            and not d.is_symlink()
            and (d / "jobs.sqlite").exists()
        }
    gate.check_allowed(ROOT, c)
    if c == "text":
        goal = sys.stdin.read(4097).strip()
    with vm.lock():
        gate.check_allowed(ROOT, c)
        if c == "status":
            return {
                "running": vm.status(),
                "paused": gate.paused(ROOT),
                "base": vm.base.exists(),
                "active": vm.active.exists(),
            }
        if c == "configure":
            if not opts.allow_network:
                parser.error("configure requires --allow-network")
            return vm.configure()
        if c == "seal":
            if not opts.confirm:
                parser.error("confirm clean, shut-down guest with --confirm")
            vm.seal()
            return {"sealed": True}
        if c == "install":
            if not opts.iso or not opts.allow_network:
                parser.error("install requires --iso FILE --allow-network")
            if not doctor()["ready"]:
                raise RuntimeError("Run doctor first")
            return vm.install(opts.iso.absolute())
        if c == "start":
            if vm.active.exists():
                raise RuntimeError("Reset previous session first")
            if not doctor()["ready"]:
                raise RuntimeError("Run doctor first")
            if opts.extra_gib * 1024 > usable() - 12288:
                raise RuntimeError("Insufficient safe capacity")
            return vm.start(BIN, opts.allow_network, opts.extra_gib * 1024, opts.cpus)
        if not vm.active.exists():
            raise RuntimeError("No guest session")
        session = vm.session()
        if session.is_symlink():
            raise ValueError("unexpected session link")
        if c == "recover":
            if vm.status():
                raise RuntimeError("Stop guest first")
            return rust("recover", session)
        if c == "reset":
            if not opts.confirm or vm.status():
                raise RuntimeError(
                    "Stop guest and use --confirm to discard its writable disk"
                )
            rust("recover", session)
            for name in ("guest.iso", "run.qcow2"):
                (session / name).unlink(missing_ok=True)
            for d in ("host", "guest"):
                if (session / d).is_dir():
                    shutil.rmtree(session / d)
            vm.active.unlink()
            return {"reset": True, "retained": str(session)}
        if not vm.status():
            raise RuntimeError("Start guest first")
        cid = (ROOT / "cid").read_text()
        goal = "Check the local browser fixture" if c == "fixture" else goal
        if not goal or len(goal.encode()) > 4096:
            raise ValueError("need 1 to 4096 bytes on stdin")
        job = {
            "id": uuid.uuid4().hex,
            "kind": c,
            "goal": goal,
            "generation": session.name,
            "deadline": int(time.time()) + 120,
        }
    # Release control lock so emergency stop remains available during a turn.
    from events import record

    try:
        result = rust("send", session, cid, data=job, timeout=130)
    except Exception:
        rust(
            "event",
            ROOT,
            "20",
            data=record(job["id"], 1, "unknown_failure", "job failed; inspect locally"),
        )
        raise
    result["notice"] = rust(
        "event",
        ROOT,
        "20",
        data=record(job["id"], 1, "verified_done", "artifact available"),
    )
    return result


if __name__ == "__main__":
    os.umask(0o077)
    try:
        answer = commands(sys.argv[1:])
        if answer is not None:
            print(json.dumps(answer, indent=2))
    except (RuntimeError, ValueError, OSError, subprocess.SubprocessError) as e:
        sys.exit(str(e))
