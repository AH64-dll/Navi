"""Lifecycle controls for the software-only guest. Never redirects T3 jobs."""

import fcntl
import os
import shutil
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path

from monitor import cpu_count, usable

ROOT = Path.home() / ".local/share/navi/mini"


def ready(stats=None):
    qemu = ROOT / "runtime/usr/bin/qemu-system-x86_64"
    if not qemu.is_file():
        qemu = Path("/usr/bin/qemu-system-x86_64")
    checks = {
        "qemu": os.access(qemu, os.X_OK),
        "kernel": (ROOT / "vmlinuz").is_file(),
        "image": (ROOT / "base.cpio").is_file(),
        "unprivileged": os.getuid() != 0,
        "space": shutil.disk_usage(Path.home()).free > 128 * 1024**2,
        "memory": usable(stats) >= 768,
    }
    return {
        "ready": all(checks.values()),
        "checks": checks,
        "backend": "QEMU TCG",
        "memory_mib": 384,
        "network": False,
    }


@contextmanager
def exclusive(slot=1):
    ROOT.mkdir(mode=0o700, parents=True, exist_ok=True)
    if (
        ROOT.is_symlink()
        or ROOT.stat().st_mode & 0o077
        or ROOT.stat().st_uid != os.getuid()
    ):
        raise PermissionError("Mini requires a private runtime directory")
    with (ROOT / ("lock" if slot == 1 else "lock-2")).open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise RuntimeError("Another Mini guest is active") from None
        yield


def prepare(kernel):
    from mini_image import build

    if not kernel.is_file() or kernel.stat().st_size > 128 * 1024**2:
        raise ValueError("Expected a readable x86-64 Linux kernel")
    with exclusive(), exclusive(2):
        with tempfile.TemporaryDirectory(dir=ROOT) as tmp:
            path = Path(tmp)
            shutil.copyfile(kernel, path / "vmlinuz")
            build(path / "base.cpio")
            for name in ("base.cpio", "vmlinuz"):
                os.replace(path / name, ROOT / name)
    return ready()


def marker_path(slot):
    return ROOT / ("active" if slot == 1 else "active-2")


def stop(slot=1):
    current = marker_path(slot)
    if not current.exists():
        return {"stop_requested": False}
    generation = current.read_text().strip()
    if len(generation) != 32 or any(c not in "0123456789abcdef" for c in generation):
        raise ValueError("Invalid Mini session")
    (ROOT / ("stop-" + generation)).touch()
    return {"stop_requested": True, "generation": generation}


def dispatch(vm, root, task, source, confirmed, invoke, slot=1):
    import uuid

    import assignments
    import gate

    with exclusive(slot):
        if not ready()["ready"]:
            raise RuntimeError("Mini unavailable. See navid vm doctor.")
        marker = marker_path(slot)
        if marker.exists():
            raise RuntimeError("Previous session interrupted. Use recover-mini.")
        with vm.lock():
            gate.check_allowed(root, "mini")
            if marker_path(3 - slot).exists() and (
                usable() < 1536
                or shutil.disk_usage(ROOT).free < 256 * 1024**2
                or cpu_count() < 2
            ):
                raise RuntimeError("Insufficient resources for concurrent Mini guests")
            generation = uuid.uuid4().hex
            session = root / generation
            session.mkdir(mode=0o700)
            (session / "mini").touch()
            tmp = ROOT / ("starting-" + str(slot))
            tmp.write_text(generation)
            os.replace(tmp, marker)
            if task:
                if not confirmed:
                    raise PermissionError("Confirm queued Python execution")
                try:
                    _, source = assignments.claim(root, task, generation, software=True)
                except Exception:
                    marker.unlink(missing_ok=True)
                    raise
            job = dict(
                id=task or uuid.uuid4().hex,
                generation=generation,
                kind="python",
                goal=source,
                deadline=int(time.time()) + 85,
            )
        try:
            receipt = invoke(session, job, task)
        except (KeyboardInterrupt, SystemExit):
            stop(slot)
            raise
        else:
            marker.unlink(missing_ok=True)
            (ROOT / ("stop-" + generation)).unlink(missing_ok=True)
            receipt["slot"] = slot
            return receipt


def recover(root, rust, slot=1):
    import assignments
    import station

    with exclusive(slot):
        marker = marker_path(slot)
        if not marker.exists():
            return {"interrupted": 0}
        name = marker.read_text()
        if len(name) != 32 or any(c not in "0123456789abcdef" for c in name):
            raise ValueError("Invalid session")
        session = root / name
        if session.is_symlink() or not (session / "mini").exists():
            raise ValueError("Invalid session")
        receipt = rust("recover", session)
        task = assignments.reconcile(root, session)
        marker.unlink()
        (ROOT / ("stop-" + name)).unlink(missing_ok=True)
        if task:
            notification = station.notify(root, task)
            if notification:
                receipt["station"] = notification
        return receipt
