"""Build an unprivileged newc initramfs from the distro's Python runtime."""

import errno
import fcntl
import json
import os
import re
import shutil
import stat
import subprocess
import tempfile
import time
from pathlib import Path


def entry(name, data=b"", mode=stat.S_IFREG | 0o444, dev=(0, 0), ino=1):
    name = name.encode() + b"\0"
    fields = (ino, mode, 0, 0, 1, 0, len(data), 0, 0, *dev, len(name), 0)
    header = b"070701" + b"".join(b"%08x" % n for n in fields) + name
    return header + b"\0" * (-len(header) % 4) + data + b"\0" * (-len(data) % 4)


def build(target):
    exe = Path("/usr/bin/python3").resolve(strict=True)
    if not re.fullmatch("python3[.]1[1-4]", exe.name):
        raise RuntimeError("Distro Python 3.11 to 3.14 required")
    std = next(
        (
            base / exe.name
            for base in (Path("/usr/lib64"), Path("/usr/lib"))
            if (base / exe.name / "encodings/__init__.py").is_file()
        ),
        None,
    )
    if std is None:
        raise RuntimeError("Distro Python standard library missing")
    paths = {"usr/bin/python3": exe, "init": Path(__file__).with_name("mini_init.py")}
    for p in std.rglob("*"):
        if p.is_symlink() or p.suffix not in (".so", ".py") or not p.is_file():
            continue
        if {
            "site-packages",
            "dist-packages",
            "test",
            "tests",
            "idlelib",
            "tkinter",
            "ensurepip",
            "venv",
            "turtledemo",
        } & set(p.parts):
            continue
        paths[str(p.relative_to("/"))] = p
    binaries = [str(exe)] + [str(p) for p in paths.values() if p.suffix == ".so"]
    libs = subprocess.check_output(
        ["ldd", *binaries],
        env={"PATH": "/usr/bin:/bin", "LC_ALL": "C"},
        text=True,
        timeout=30,
    )
    for name in set(re.findall(r"\s(/(?:lib|usr/lib)[^\s]+) \(0x", libs)):
        if Path(name).is_file():
            paths[name[1:]] = Path(name)
    dirs = {"dev", "tmp"}
    for name in paths:
        dirs.update(str(d) for d in Path(name).parents if str(d) != ".")
    with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as tmp:
        out = tmp
        for name in sorted(dirs):
            out.write(
                entry(name, mode=stat.S_IFDIR | (0o1777 if name == "tmp" else 0o755))
            )
        for name, dev in [
            ("console", (5, 1)),
            ("null", (1, 3)),
            ("urandom", (1, 9)),
        ]:
            out.write(
                entry(
                    "dev/" + name,
                    mode=stat.S_IFCHR | (0o600 if name == "console" else 0o666),
                    dev=dev,
                )
            )
        for i, (name, p) in enumerate(sorted(paths.items()), 2):
            out.write(entry(name, p.read_bytes(), stat.S_IFREG | 0o555, ino=i))
        out.write(entry("TRAILER!!!", mode=0))
    os.replace(tmp.name, target)


def copy_base(base, dest):
    """Clone an immutable image into a fresh private file before appending a job."""
    if hasattr(fcntl, "FICLONE"):
        try:
            fcntl.ioctl(dest.fileno(), fcntl.FICLONE, base.fileno())
        except OSError as exc:
            if exc.errno not in (
                errno.EOPNOTSUPP,
                errno.ENOTTY,
                errno.EXDEV,
                errno.EINVAL,
                errno.ENOSYS,
            ):
                raise
        else:
            dest.seek(0, os.SEEK_END)
            return
    shutil.copyfileobj(base, dest, 1024 * 1024)


def launch(request):
    """Start a single offline guest with a private initramfs."""
    home = Path.home() / ".local/share/navi/mini"
    bundle = home / "runtime/usr"
    qemu = bundle / "bin/qemu-system-x86_64"
    env = {"PATH": "/usr/bin:/bin", "LANG": "C", "HOME": "/nonexistent"}
    firmware = []
    if qemu.is_file():
        env["LD_LIBRARY_PATH"] = str(bundle / "lib/x86_64-linux-gnu")
        env["QEMU_MODULE_DIR"] = env["LD_LIBRARY_PATH"] + "/qemu"
        firmware = [
            "-L",
            str(bundle / "share/qemu"),
            "-bios",
            str(bundle / "share/seabios/bios-256k.bin"),
        ]
    else:
        qemu = "/usr/bin/qemu-system-x86_64"
    if os.geteuid() == 0:
        raise RuntimeError("Run Navi as a regular user")
    start = time.monotonic()
    with tempfile.TemporaryDirectory(dir=home) as d:
        initrd = Path(d) / "boot"
        with (home / "base.cpio").open("rb") as base, initrd.open("wb") as dest:
            copy_base(base, dest)
            dest.write(b"\0" * (-dest.tell() % 4))
            dest.write(
                entry(
                    "navi-request",
                    json.dumps(request, ensure_ascii=False).encode(),
                    stat.S_IFREG | 0o400,
                )
            )
            dest.write(entry("TRAILER!!!", mode=0))
        args = [
            qemu,
            *firmware,
            "-machine",
            "pc,accel=tcg",
            "-cpu",
            "max",
            "-smp",
            "1",
            "-m",
            "384M",
            "-nodefaults",
            "-no-user-config",
            "-display",
            "none",
            "-monitor",
            "none",
            "-serial",
            "stdio",
            "-nic",
            "none",
            "-no-reboot",
            "-sandbox",
            "on,obsolete=deny,elevateprivileges=deny,spawn=deny,resourcecontrol=deny",
            "-kernel",
            str(home / "vmlinuz"),
            "-initrd",
            str(initrd),
            "-append",
            "console=ttyS0,115200 quiet loglevel=3 panic=1 rdinit=/init random.trust_cpu=on",
        ]
        stop = home / ("stop-" + request["generation"])
        with tempfile.TemporaryFile(dir=d) as serial:
            with subprocess.Popen(
                args,
                stdin=subprocess.DEVNULL,
                stdout=serial,
                stderr=subprocess.STDOUT,
                cwd=d,
                env=env,
            ) as proc:
                try:
                    while proc.poll() is None:
                        if stop.exists():
                            raise RuntimeError("Mini stopped")
                        if time.monotonic() - start > 65:
                            raise TimeoutError("Software guest timed out")
                        if serial.tell() > 1024 * 1024:
                            raise RuntimeError("Guest output limit")
                        time.sleep(0.1)
                finally:
                    if proc.poll() is None:
                        proc.kill()
                        proc.wait()
            serial.seek(0)
            lines = serial.read(1024 * 1024).splitlines()
        hits = [line[11:] for line in lines if line.startswith(b"NAVI_REPLY ")]
        if proc.returncode or len(hits) != 1 or len(hits[0]) > 450000:
            raise RuntimeError(
                "Software guest failed: " + "check kernel, QEMU and Python runtime"
            )
        reply = json.loads(hits[0])
        if (
            reply.get("id") != request["id"]
            or reply.get("generation") != request["generation"]
        ):
            raise ValueError("Unexpected guest receipt")
        reply["elapsed_ms"] = round(1000 * (time.monotonic() - start))
        return {
            k: reply[k]
            for k in ("id", "generation", "exit", "output", "kernel", "elapsed_ms")
        }
