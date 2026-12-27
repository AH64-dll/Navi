import fcntl
import json
import os
from pathlib import Path
import platform
import shutil
import socket
import subprocess

import monitor

GIB = 1024**3


def _kvm():
    try:
        fd = os.open("/dev/kvm", os.O_RDWR | os.O_CLOEXEC)
    except OSError:
        return False
    try:
        return fcntl.ioctl(fd, 0xAE00, 0) == 12  # KVM_GET_API_VERSION
    except OSError:
        return False
    finally:
        os.close(fd)


def _virsh():
    try:
        r = subprocess.run(
            ["virsh", "-c", "qemu:///session", "capabilities"],
            capture_output=True,
            text=True,
            timeout=20,
        )
    except (OSError, subprocess.SubprocessError):
        return False
    return r.returncode == 0 and ("type='kvm'" in r.stdout or 'type="kvm"' in r.stdout)


def _vsock():
    try:
        socket.socket(getattr(socket, "AF_VSOCK", 40), socket.SOCK_STREAM).close()
        return True
    except OSError:
        return False


def _mount_healthy(path):
    # ext4 can advertise emergency_ro while statvfs still reports writable.
    try:
        path = Path(path)
        while True:
            try:
                fd = os.open(path, os.O_PATH | os.O_DIRECTORY)
                break
            except FileNotFoundError:
                if path == path.parent or path.is_symlink():
                    return False
                path = path.parent
        try:
            info = Path(f"/proc/self/fdinfo/{fd}").read_text()
            mount_id = next(
                line.split()[1]
                for line in info.splitlines()
                if line.startswith("mnt_id:")
            )
        finally:
            os.close(fd)
        if os.statvfs(path).f_flag & os.ST_RDONLY or not os.access(path, os.W_OK):
            return False
        with open("/proc/self/mountinfo") as mounts:
            for row in mounts:
                if row.split(maxsplit=1)[0] != mount_id:
                    continue
                fs, _, options = row.split(" - ", 1)[1].split()
                if {"ro", "emergency_ro"} & set(options.split(",")):
                    return False
                if fs == "ext4":
                    key = row.split()[2]
                    name = Path("/sys/dev/block", key).resolve(strict=True).name
                    return (
                        Path("/sys/fs/ext4", name, "errors_count").read_text().strip()
                        == "0"
                    )
                return True
    except (OSError, IndexError, ValueError, StopIteration):
        return False
    return False


def require_storage(path):
    if not _mount_healthy(path):
        raise RuntimeError(
            "VM storage unavailable, read-only or reporting filesystem errors. Check the volume before retrying."
        )


def _free_bytes(root):
    try:
        path = os.path.abspath(root or os.path.expanduser("~/.local/share/navi/t3"))
        while True:
            try:
                return shutil.disk_usage(path).free
            except FileNotFoundError:
                parent = os.path.dirname(path)
                if parent == path or os.path.islink(path):
                    return None
                path = parent
    except OSError:
        return None


def _disk(root=None, minimum=64 * GIB):
    free = _free_bytes(root)
    return free is not None and free >= minimum


def probe(root=None, *, stats=None):
    root = root or Path.home() / ".local/share/navi/t3"
    if stats is None:
        stats = monitor.sample()
    # Keep the admission decision and displayed shortfall on one sample.
    free = _free_bytes(root)
    minimum = 64 * GIB
    checks = {
        "linux_x86_64": platform.system() == "Linux" and platform.machine() == "x86_64",
        "kvm_api_version_12": _kvm(),
        "virsh_session_kvm": _virsh(),
        "vsock": _vsock() and os.access("/dev/vhost-vsock", os.R_OK | os.W_OK),
        "qemu_binaries": all(
            shutil.which(b) for b in ("qemu-system-x86_64", "qemu-img")
        ),
        "mem_available_12gib": stats["available_mib"] >= 12288,
        "memory_budget": monitor.usable(stats) >= 12288,
        "storage_healthy": _mount_healthy(root),
        "disk_free_64gib": free is not None and free >= minimum,
    }
    return {
        "ready": all(checks.values()),
        "checks": checks,
        "storage": {
            "vm_free_bytes": free,
            "vm_required_bytes": minimum,
            "vm_shortfall_bytes": None if free is None else max(0, minimum - free),
            "home_free_bytes": _free_bytes(Path.home()),
        },
    }


if __name__ == "__main__":
    print(json.dumps(probe()))
