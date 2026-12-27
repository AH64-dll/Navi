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
import bootstrap
import gate
import meter
import mini
import station
import runtime_watch
from machine import Machine
from monitor import cpu_count, sample, telemetry, usable
from preflight import probe, require_storage


def storage_root():
    location = os.environ.get("NAVI_VM_ROOT")
    if location is None:
        return Path.home() / ".local/share/navi/t3"
    path = Path(location)
    if not path.is_absolute() or not path.is_dir() or path.resolve() != path:
        raise ValueError(
            "NAVI_VM_ROOT requires an existing absolute directory without links"
        )
    st = path.stat()
    if st.st_uid != os.getuid() or st.st_mode & 0o077:
        raise PermissionError("NAVI_VM_ROOT must be private and owned by this user")
    return path


ROOT = storage_root()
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
    stats = sample()
    report = probe(ROOT, stats=stats)
    report["checks"]["runtime"] = BIN.is_file() and bool(shutil.which("openssl"))
    builder = bootstrap.iso_builder()
    report["iso_builder"] = Path(builder).name if builder else None
    report["checks"]["iso_builder"] = bool(report["iso_builder"])
    checks = report["checks"]
    report["runtime_changes"] = {"baseline": "unavailable"}
    if checks["storage_healthy"]:
        try:
            report["runtime_changes"] = runtime_watch.check(ROOT, BIN)
        except OSError:
            checks["storage_healthy"] = False
    report["ready"] = all(checks.values())
    report["mini"] = mini.ready(stats, ROOT, storage_healthy=checks["storage_healthy"])
    report["resources"] = stats
    if BIN.is_file():
        report["advisory_policy"] = rust(
            "policy", data=[usable(stats), 8192, 8192, 0, stats["pressure"], False]
        )
    return report


def read_event(maximum=8192):
    raw = sys.stdin.buffer.read(maximum + 1)
    if len(raw) > maximum:
        raise ValueError("Event input too large")
    return json.loads(raw)


def _require_boot(vm, expected):
    if expected is not None and vm.id_file.read_text().strip() != expected:
        raise RuntimeError("VM changed since start")


def commands(args, *, expected_boot=None):
    if args and args[0] == "batch":
        import batch

        Machine(ROOT)
        return batch.run(ROOT, args[1:], commands)
    parser = argparse.ArgumentParser(
        prog="navid vm", epilog="Use navid vm batch --help to delegate a reviewed set."
    )
    parser.add_argument(
        "command",
        choices=[
            "doctor",
            "telemetry",
            "runtimes",
            "local",
            "recover-local",
            "mini",
            "prepare-mini",
            "stop-mini",
            "recover-mini",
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
            "sync-pending",
            "sync",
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
            "reconcile",
            "plan",
        ],
    )
    parser.add_argument("--iso", type=Path)
    parser.add_argument("--model", type=Path)
    parser.add_argument("--kernel", type=Path)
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
    parser.add_argument("--cpus", type=int)
    parser.add_argument(
        "--daily-limit",
        type=int,
        metavar="0..20",
        help="set daily planner reservations, zero disables paid planning",
    )
    parser.add_argument("--count", type=int, default=25, metavar="1..200")
    parser.add_argument("--task", help="exact local queue ID")
    parser.add_argument(
        "--kind",
        choices=["fixture", "text", "python"],
        help="assignment type for enqueue",
    )
    parser.add_argument(
        "--project-id", help="bind enqueue to an exact Station project ID"
    )
    parser.add_argument("--slot", type=int, choices=(1, 2), help="Mini worker number")
    opts = parser.parse_args(args)
    if opts.command in (
        "start",
        "install",
        "configure",
        "seal",
        "dispatch",
        "fixture",
        "text",
        "mini",
        "prepare-mini",
        "reset",
        "local",
        "enqueue",
        "plan",
    ):
        require_storage(ROOT)
    if opts.model is not None and opts.command != "local":
        parser.error("--model requires local")
    if opts.command in ("local", "recover-local"):
        if (
            not opts.confirm
            or not opts.task
            or opts.allow_network
            or opts.project_id
            or opts.slot
            or opts.kind
        ):
            parser.error("Use --task ID --confirm for a local job")
        import local_gpu

        Machine(ROOT)
        if opts.command == "recover-local":
            return local_gpu.recover(ROOT, opts.task)
        if not opts.model:
            parser.error("local requires --model FILE")
        return local_gpu.run(
            ROOT,
            opts.task,
            opts.model.resolve(strict=True),
            observe=lambda payload: rust("observe", ROOT, data=[payload])[0],
        )
    if opts.slot and opts.command not in ("mini", "stop-mini", "recover-mini"):
        parser.error("--slot requires mini, stop-mini or recover-mini")
    if opts.project_id is not None and (
        opts.command != "enqueue" or not opts.project_id
    ):
        parser.error("--project-id requires enqueue and a project")
    if opts.command == "sync" and not opts.task:
        parser.error("sync requires --task ID")
    if opts.command in ("cancel", "dispatch") and (not opts.task or not opts.confirm):
        parser.error("use --task ID --confirm")
    if opts.command == "enqueue" and not opts.kind:
        parser.error("specify --kind fixture, python or text")
    if opts.command != "enqueue" and opts.kind:
        parser.error("--kind requires enqueue")
    if opts.task is not None and opts.command not in (
        "queue",
        "sync",
        "dispatch",
        "cancel",
        "mini",
    ):
        parser.error("unexpected --task")
    if opts.daily_limit is not None and opts.command != "budget":
        parser.error("Use budget --daily-limit N")
    if not 1 <= opts.count <= 200:
        parser.error("count must be 1..200")
    c = opts.command
    if c == "telemetry":
        return telemetry()
    if c == "runtimes":
        with Machine(ROOT).lock():
            return runtime_watch.check(ROOT, BIN, opts.confirm)
    if c == "reconcile":
        return meter.reconcile(ROOT, read_event(64 * 1024))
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
        meter.finish(
            ROOT, attempt, answer.get("usage"), True, answer.get("reported_cost")
        )
        return answer
    if c == "doctor":
        return doctor()
    if c == "dashboard":
        try:
            import ui
        except ModuleNotFoundError as exc:
            if exc.name not in ("tkinter", "_tkinter"):
                raise
            # Fedora splits Tk from Python. Only use an already installed
            # managed interpreter, without project discovery or downloads.
            hint = "Dashboard requires Tk. Install python3-tkinter (Fedora) or python3-tk (Debian/Ubuntu)."
            try:
                python = subprocess.check_output(
                    [
                        shutil.which("uv") or str(Path.home() / ".local/bin/uv"),
                        "--offline",
                        "--no-config",
                        "python",
                        "find",
                        "--managed-python",
                        ">=3.11",
                    ],
                    cwd="/",
                    text=True,
                    timeout=5,
                    stderr=subprocess.DEVNULL,
                ).strip()
                subprocess.run(
                    [python, "-I", "-B", "-c", "import tkinter"],
                    check=True,
                    timeout=5,
                    stderr=subprocess.DEVNULL,
                )
            except (OSError, subprocess.SubprocessError):
                raise RuntimeError(hint) from None
            os.execv(
                python,
                [
                    python,
                    "-I",
                    "-B",
                    "-c",
                    "import runpy,sys; sys.path.insert(0,sys.argv.pop(1)); runpy.run_module('control',run_name='__main__')",
                    str(Path(__file__).resolve().parent),
                    "dashboard",
                ],
            )

        def dashboard_command(args):
            # Even opening the queue or manager lock can create files.
            if args[0] in ("usage", "queue", "resume"):
                require_storage(ROOT)
            return json.dumps(commands(args), indent=2)

        ui.show(dashboard_command)
        return
    vm = Machine(ROOT)
    if c == "prepare-mini":
        if not opts.kernel or not opts.confirm:
            parser.error("prepare-mini requires --kernel FILE --confirm")
        return mini.prepare(opts.kernel)
    if c == "stop-mini":
        return mini.stop(opts.slot or 1)
    if c == "recover-mini":
        return mini.recover(ROOT, rust, opts.slot or 1)
    if c == "mini":
        if not opts.confirm:
            parser.error(
                "mini --confirm runs Python from stdin or a queued --task inside software Linux"
            )
        if opts.allow_network:
            parser.error("Mini has no network")
        gate.check_allowed(ROOT, c)
        source = None if opts.task else sys.stdin.buffer.read(65537).decode("utf-8")
        if source is not None and (not source.strip() or len(source.encode()) > 65536):
            raise ValueError("Supply 1..65536 bytes of Python")
        return mini.dispatch(
            vm,
            ROOT,
            opts.task,
            source,
            opts.confirm,
            lambda session, job, task: deliver(session, job, task, None),
            slot=opts.slot or 1,
        )
    if c == "balance":
        from elastic import monitor

        return monitor(vm, rust)
    if c == "stop":
        with vm.lock():
            _require_boot(vm, expected_boot)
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
    if c == "sync-pending":
        return station.pending(ROOT, opts.count)
    if c == "sync":
        return station.sync(ROOT, opts.task)
    if c == "queue":
        return assignments.recent(ROOT, opts.count, opts.task)
    if c == "cancel":
        return assignments.finish(ROOT, opts.task, "cancelled")
    gate.check_allowed(ROOT, c)
    goal = ""
    if c == "text" or (c == "enqueue" and opts.kind == "text"):
        goal = sys.stdin.read(4097).strip()
    if c == "enqueue" and opts.kind == "python":
        goal = sys.stdin.buffer.read(65537).decode("utf-8")
    if opts.project_id:
        station.request(opts.project_id)
    with vm.lock():
        gate.check_allowed(ROOT, c)
        if c == "enqueue":
            return assignments.enqueue(ROOT, opts.kind, goal, opts.project_id)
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
            capacity = min(128, cpu_count())
            if opts.cpus is None:
                opts.cpus = min(4, capacity)
            if not 1 <= opts.cpus <= capacity:
                raise ValueError(
                    "Requested CPUs outside the allowed range for CPU affinity and quota"
                )
            if vm.active.exists():
                raise RuntimeError("Reset previous session first")
            if not doctor()["ready"]:
                raise RuntimeError("Run doctor first")
            if opts.extra_gib * 1024 > usable() - 12288:
                raise RuntimeError("Insufficient safe capacity")
            return vm.start(BIN, opts.allow_network, opts.extra_gib * 1024, opts.cpus)
        _require_boot(vm, expected_boot)
        if not vm.active.exists():
            raise RuntimeError("No guest session")
        session = vm.session()
        if session.is_symlink():
            raise ValueError("unexpected session link")
        if c == "recover":
            if vm.status():
                raise RuntimeError("Stop guest first")
            receipt = rust("recover", session)
            reconciled = assignments.reconcile(ROOT, session)
            if reconciled:
                notification = station.notify(ROOT, reconciled)
                if notification:
                    receipt["station"] = notification
            return receipt
        if c == "reset":
            if not opts.confirm or vm.status():
                raise RuntimeError(
                    "Stop guest and use --confirm to discard its writable disk"
                )
            rust("recover", session)
            assignments.reconcile(ROOT, session)
            require_storage(session)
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
    return deliver(session, job, opts.task, cid)


def deliver(session, job, task, cid):
    # Release control lock so emergency stop remains available during a turn.
    from events import record

    try:
        if cid is None:
            result = rust("mini", session, data=job, timeout=90)
            evidence = json.loads((session / (job["id"] + ".json")).read_text())
            result.update(evidence)
            result["backend"] = "linux-tcg"
        else:
            result = rust("send", session, cid, data=job, timeout=130)
    except Exception:
        if task:
            try:
                assignments.finish(ROOT, task, "review")
                notification = station.notify(ROOT, task)
                if notification and notification.get("pending"):
                    print(notification["retry"], file=sys.stderr)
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
    if task:
        try:
            result["assignment"] = assignments.finish(
                ROOT, task, "completed" if result.get("exit", 0) == 0 else "review"
            )
        except (RuntimeError, ValueError):
            result["assignment"] = {
                "id": task,
                "message": "Check ledger before retrying",
            }
    try:
        result["notice"] = rust(
            "observe",
            ROOT,
            data=[
                record(
                    job["id"],
                    1,
                    "verified_done"
                    if result.get("exit", 0) == 0
                    else "unknown_failure",
                    "artifact available"
                    if result.get("exit", 0) == 0
                    else "Python returned a nonzero exit code",
                )
            ],
        )[0]
    except (RuntimeError, OSError, subprocess.SubprocessError):
        result["notice"] = {
            "action": "unavailable",
            "message": "Job completed. Check saved evidence before retrying.",
        }
    if task:
        notification = station.notify(ROOT, task)
        if notification:
            result["station"] = notification
    return result


if __name__ == "__main__":
    os.umask(0o077)
    try:
        answer = commands(sys.argv[1:])
        if answer is not None:
            print(json.dumps(answer, indent=2))
    except (RuntimeError, ValueError, OSError, subprocess.SubprocessError) as e:
        sys.exit(str(e))
