"""Lifecycle controls for the software-only guest. Never redirects T3 jobs."""

import fcntl
import os
import shutil
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path

from monitor import usable

ROOT = Path.home() / ".local/share/navi/mini"


def ready():
    qemu = ROOT / "runtime/usr/bin/qemu-system-x86_64"
    if not qemu.is_file():
        qemu = Path("/usr/bin/qemu-system-x86_64")
    checks = {
        "qemu": os.access(qemu, os.X_OK),
        "kernel": (ROOT / "vmlinuz").is_file(),
        "image": (ROOT / "base.cpio").is_file(),
        "unprivileged": os.getuid() != 0,
        "space": shutil.disk_usage(Path.home()).free > 128 * 1024**2,
        "memory": usable() >= 768,
    }
    return {
        "ready": all(checks.values()),
        "checks": checks,
        "backend": "QEMU TCG",
        "memory_mib": 384,
        "network": False,
    }


@contextmanager
def exclusive():
    ROOT.mkdir(mode=0o700, parents=True, exist_ok=True)
    if (
        ROOT.is_symlink()
        or ROOT.stat().st_mode & 0o077
        or ROOT.stat().st_uid != os.getuid()
    ):
        raise PermissionError("Mini requires a private runtime directory")
    with (ROOT / "lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise RuntimeError("Another Mini guest is active") from None
        yield


def prepare(kernel):
    from mini_image import build

    if not kernel.is_file() or kernel.stat().st_size > 128 * 1024**2:
        raise ValueError("Expected a readable x86-64 Linux kernel")
    with exclusive():
        with tempfile.TemporaryDirectory(dir=ROOT) as tmp:
            path = Path(tmp)
            shutil.copyfile(kernel, path / "vmlinuz")
            build(path / "base.cpio")
            for name in ("base.cpio", "vmlinuz"):
                os.replace(path / name, ROOT / name)
    return ready()


def stop():
    current = ROOT / "active"
    if not current.exists():
        return {"stop_requested": False}
    generation = current.read_text().strip()
    if len(generation) != 32 or any(c not in "0123456789abcdef" for c in generation):
        raise ValueError("Invalid Mini session")
    (ROOT / ("stop-" + generation)).touch()
    return {"stop_requested": True, "generation": generation}


def dispatch(vm, root, task, source, confirmed, invoke):
    import uuid

    import assignments
    import gate

    with exclusive():
        if not ready()["ready"]:
            raise RuntimeError("Mini unavailable. See navid vm doctor.")
        marker = ROOT / "active"
        if marker.exists():
            raise RuntimeError("Previous session interrupted. Use recover-mini.")
        with vm.lock():
            gate.check_allowed(root, "mini")
            generation = uuid.uuid4().hex
            session = root / generation
            session.mkdir(mode=0o700)
            (session / "mini").touch()
            marker.write_text(generation)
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
            stop()
            raise
        else:
            marker.unlink(missing_ok=True)
            (ROOT / ("stop-" + generation)).unlink(missing_ok=True)
            return receipt


def recover(root, rust):
    import assignments

    with exclusive():
        marker = ROOT / "active"
        if not marker.exists():
            return {"interrupted": 0}
        name = marker.read_text()
        if len(name) != 32 or any(c not in "0123456789abcdef" for c in name):
            raise ValueError("Invalid session")
        session = root / name
        if session.is_symlink() or not (session / "mini").exists():
            raise ValueError("Invalid session")
        receipt = rust("recover", session)
        assignments.reconcile(root, session)
        marker.unlink()
        (ROOT / ("stop-" + name)).unlink(missing_ok=True)
        return receipt
