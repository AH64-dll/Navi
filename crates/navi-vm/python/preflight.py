import fcntl
import json
import os
import platform
import shutil
import socket
import subprocess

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


def _mem():
    try:
        with open("/proc/meminfo") as f:
            for line in f:
                if line.startswith("MemAvailable:"):
                    return int(line.split()[1]) >= 12 * 1024 * 1024  # KiB
    except (OSError, ValueError):
        pass
    return False


def _disk():
    try:
        return shutil.disk_usage(os.path.expanduser("~")).free >= 64 * GIB
    except OSError:
        return False


def probe():
    checks = {
        "linux_x86_64": platform.system() == "Linux" and platform.machine() == "x86_64",
        "kvm_api_version_12": _kvm(),
        "virsh_session_kvm": _virsh(),
        "vsock": _vsock() and os.access("/dev/vhost-vsock", os.R_OK | os.W_OK),
        "qemu_binaries": all(
            shutil.which(b) for b in ("qemu-system-x86_64", "qemu-img")
        ),
        "mem_available_12gib": _mem(),
        "disk_free_64gib": _disk(),
    }
    return {"ready": all(checks.values()), "checks": checks}


if __name__ == "__main__":
    print(json.dumps(probe()))
