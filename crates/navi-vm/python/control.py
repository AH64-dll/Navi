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

import activity
import assignments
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
        input=json.dumps(data, ensure_ascii=False, separators=(",", ":")),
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


def read_event(maximum=8192):
    raw = sys.stdin.buffer.read(maximum + 1)
    if len(raw) > maximum:
        raise ValueError("Event input too large")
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
            "events",
            "enqueue",
            "queue",
            "dispatch",
            "cancel",
            "inbox",
            "budget",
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
    parser.add_argument(
        "--daily-limit",
        type=int,
        metavar="0..20",
        help="set daily planner reservations, zero disables paid planning",
    )
    parser.add_argument("--count", type=int, default=25, metavar="1..200")
    parser.add_argument("--task", help="exact local queue ID")
    parser.add_argument(
        "--kind", choices=["fixture", "text"], help="assignment type for enqueue"
    )
    opts = parser.parse_args(args)
    if opts.command in ("cancel", "dispatch") and (not opts.task or not opts.confirm):
        parser.error("use --task ID --confirm")
    if opts.command == "enqueue" and not opts.kind:
        parser.error("specify --kind fixture or text")
    if opts.command != "enqueue" and opts.kind:
        parser.error("--kind requires enqueue")
    if opts.task is not None and opts.command not in ("queue", "dispatch", "cancel"):
        parser.error("unexpected --task")
    if opts.daily_limit is not None and opts.command != "budget":
        parser.error("Use budget --daily-limit N")
    if not 1 <= opts.count <= 200:
        parser.error("count must be 1..200")
    c = opts.command
    if c == "providers":
        from profile_status import profile_status

        return profile_status()
    if c in ("usage", "pause", "resume", "budget"):
        vm = Machine(ROOT)
        with vm.lock():
            if c in ("pause", "resume"):
                gate.set_paused(ROOT, c == "pause")
            return dict(
                meter.report(ROOT),
                limit=activity.daily_limit(ROOT, opts.daily_limit),
                paused=gate.paused(ROOT),
            )
    if c == "plan":
        if not opts.confirm:
            parser.error("plan --confirm uses one paid Go planner turn when required")
        from decisions import plan

        vm = Machine(ROOT)
        gate.check_allowed(ROOT, c)
        event = read_event()
        with vm.lock():
            gate.check_allowed(ROOT, c)
            cap = activity.daily_limit(ROOT)
            if not cap:
                raise PermissionError("Paid planning disabled by local budget")
            e = rust("event", ROOT, str(cap), data=event)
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
        return rust("observe", ROOT, data=[read_event()])[0]
    if c == "events":
        rows = read_event(512 * 1024)
        if not isinstance(rows, list):
            raise ValueError("Expected a JSON array")
        return rust("observe", ROOT, data=rows)
    if c == "inbox":
        return activity.inbox(ROOT, opts.count)
    if c == "list":
        return dict(activity.jobs(ROOT))
    if c == "queue":
        return assignments.recent(ROOT, opts.count, opts.task)
    if c == "cancel":
        return assignments.finish(ROOT, opts.task, "cancelled")
    gate.check_allowed(ROOT, c)
    goal = ""
    if c == "text" or (c == "enqueue" and opts.kind == "text"):
        goal = sys.stdin.read(4097).strip()
    with vm.lock():
        gate.check_allowed(ROOT, c)
        if c == "enqueue":
            return assignments.enqueue(ROOT, opts.kind, goal)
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
            receipt = rust("recover", session)
            assignments.reconcile(ROOT, session)
            return receipt
        if c == "reset":
            if not opts.confirm or vm.status():
                raise RuntimeError(
                    "Stop guest and use --confirm to discard its writable disk"
                )
            rust("recover", session)
            assignments.reconcile(ROOT, session)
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
        if c not in ("fixture", "text", "dispatch"):
            raise ValueError("Unknown task")
        if (session / "assigned").exists():
            raise RuntimeError("Guest already used. Start a fresh session.")
        if c == "dispatch":
            kind, goal = assignments.claim(ROOT, opts.task, session.name)
        else:
            kind = c
            if c == "fixture":
                goal = assignments.FIXTURE
        if not goal or len(goal.encode()) > 4096:
            raise ValueError("need 1 to 4096 bytes on stdin")
        job = {
            "id": opts.task if c == "dispatch" else uuid.uuid4().hex,
            "kind": kind,
            "goal": goal,
            "generation": session.name,
            "deadline": int(time.time()) + 120,
        }
        with (session / "assigned").open("x") as marker:
            marker.write(job["id"])
    # Release control lock so emergency stop remains available during a turn.
    from events import record

    try:
        result = rust("send", session, cid, data=job, timeout=130)
    except Exception:
        if c == "dispatch":
            try:
                assignments.finish(ROOT, opts.task, "review")
            except (RuntimeError, ValueError):
                print("Reconcile queue with recover", file=sys.stderr)
        try:
            rust(
                "observe",
                ROOT,
                data=[
                    record(
                        job["id"], 1, "unknown_failure", "job failed, inspect locally"
                    )
                ],
            )
        except (RuntimeError, OSError, subprocess.SubprocessError):
            print("Job failed and its notice could not be recorded", file=sys.stderr)
        raise
    if c == "dispatch":
        try:
            result["assignment"] = assignments.finish(ROOT, opts.task, "completed")
        except (RuntimeError, ValueError):
            result["assignment"] = {
                "id": opts.task,
                "message": "Check ledger before retrying",
            }
    try:
        result["notice"] = rust(
            "observe",
            ROOT,
            data=[record(job["id"], 1, "verified_done", "artifact available")],
        )[0]
    except (RuntimeError, OSError, subprocess.SubprocessError):
        result["notice"] = {
            "action": "unavailable",
            "message": "Job completed. Check saved evidence before retrying.",
        }
    return result


if __name__ == "__main__":
    os.umask(0o077)
    try:
        answer = commands(sys.argv[1:])
        if answer is not None:
            print(json.dumps(answer, indent=2))
    except (RuntimeError, ValueError, OSError, subprocess.SubprocessError) as e:
        sys.exit(str(e))
