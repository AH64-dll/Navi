#!/usr/bin/env python3
"""Explicit Linux sandbox launcher. Never falls back to a personal station."""

import argparse
import contextlib
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import signal
import socket
import struct
import stat
import subprocess
import sys
import time

SCRIPT = Path(__file__).resolve().parent
SYS_PATH = "/usr/sbin:/usr/bin:/sbin:/bin"
CLEAN = {"PATH": SYS_PATH, "LANG": "C.UTF-8"}
NS = ("user", "mnt", "pid", "ipc", "net", "uts")


def valid(name):
    if not re.fullmatch("[a-z][a-z0-9-]{0,31}", name) or name in {
        "personal",
        "host",
        "this-pc",
    }:
        raise ValueError(
            "Choose 1–32 lowercase letters, digits or hyphens, starting with a letter."
        )
    return name


def owned(path, create=False, private=True):
    if create:
        try:
            path.mkdir(mode=0o700)
        except FileExistsError:
            pass
    s = path.lstat()
    if (
        not stat.S_ISDIR(s.st_mode)
        or s.st_uid != os.geteuid()
        or s.st_mode & (0o077 if private else 0o022)
    ):
        raise ValueError(f"Refusing shared or untrusted directory: {path}")


@contextlib.contextmanager
def private_file(path, flags):
    fd = os.open(
        path,
        flags | os.O_CREAT | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK,
        0o600,
    )
    try:
        info = os.fstat(fd)
        if (
            not stat.S_ISREG(info.st_mode)
            or info.st_nlink != 1
            or info.st_uid != os.geteuid()
            or info.st_mode & 0o077
        ):
            raise ValueError(f"Refusing an untrusted workspace file: {path.name}")
        yield fd
    finally:
        os.close(fd)


@contextlib.contextmanager
def workspace_lock(path):
    with private_file(path, os.O_RDWR) as fd:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise RuntimeError("A workspace operation is already in progress.") from None
        yield


def profile(name, create=False):
    valid(name)
    h = Path.home()
    if not h.is_absolute() or h.resolve() != h or h == Path("/"):
        raise ValueError("An absolute, non-symlinked home is required.")
    owned(h, private=False)
    base = h / ".navi-workspaces"
    p = base / name
    rr = Path("/tmp") / f"navi-workspaces-{os.geteuid()}"
    runtime = rr / (hashlib.sha256(os.fsencode(base)).hexdigest()[:12] + "-" + name)
    for d in (base, p, p / "home", p / "data", p / "browser", rr, runtime):
        owned(d, create)
    return {
        "name": name,
        "data_dir": str(p / "data"),
        "runtime_dir": str(runtime),
        "home_dir": str(p / "home"),
        "browser_dir": str(p / "browser"),
    }


def prog(*names):
    for n in names:
        for d in ("/usr/bin", "/bin"):
            p = Path(d) / n
            if p.is_file() and os.access(p, os.X_OK):
                return str(p)
    return None


def boundary(bwrap):
    # No host home, /tmp, /run, /etc, devices, desktop buses or network namespace.
    args = [
        bwrap,
        "--clearenv",
        "--unshare-user",
        "--unshare-pid",
        "--unshare-ipc",
        "--unshare-net",
        "--unshare-uts",
        "--disable-userns",
        "--cap-drop",
        "ALL",
        "--new-session",
        "--dir",
        "/usr",
    ]
    for n in ("bin", "sbin", "lib", "lib64", "libexec", "share"):
        p = Path("/usr") / n
        if p.is_dir():
            args.extend(("--ro-bind", str(p), str(p)))
    for n in ("bin", "sbin", "lib", "lib64"):
        p = Path("/") / n
        if p.is_dir():
            args.extend(
                ("--symlink", "usr/" + n, str(p))
                if p.resolve() == (Path("/usr") / n).resolve()
                else ("--ro-bind", str(p), str(p))
            )
    return args + [
        "--proc",
        "/proc",
        "--dev",
        "/dev",
        "--tmpfs",
        "/tmp",
        "--tmpfs",
        "/run",
        "--setenv",
        "PATH",
        SYS_PATH,
        "--setenv",
        "LANG",
        "C.UTF-8",
    ]


def probe():
    exe = prog("bwrap")
    if not exe:
        return {
            "installed": False,
            "ready": False,
            "reason": "bubblewrap is not installed.",
        }
    try:
        res = subprocess.run(
            boundary(exe) + ["--", "/usr/bin/true"],
            capture_output=True,
            env=CLEAN,
            timeout=5,
        )
        reason = res.stderr.decode(errors="replace").strip()[:500]
        return {
            "installed": True,
            "ready": res.returncode == 0,
            "reason": reason if res.returncode else "Isolation preflight passed.",
        }
    except (OSError, subprocess.TimeoutExpired) as e:
        return {"installed": True, "ready": False, "reason": str(e)}


def setup(yes, browser=False):
    if not yes:
        return {
            "installed": bool(prog("bwrap")),
            "ready": False,
            "declined": True,
            "reason": "No download, install or profile creation.",
        }
    result = probe()
    if result["installed"] and (
        not result["ready"]
        or not browser
        or (prog("Xephyr") and prog("firefox", "firefox-esr"))
    ):
        return result
    auth, apt, dnf, pacman = (
        prog("pkexec"),
        prog("apt-get"),
        prog("dnf"),
        prog("pacman"),
    )
    if not auth or not (apt or dnf or pacman):
        raise RuntimeError(
            "Install the distribution's signed bubblewrap package; no download started."
        )
    packages = [] if result["installed"] else ["bubblewrap"]
    if browser:
        if not prog("Xephyr"):
            packages.append(
                "xserver-xephyr"
                if apt
                else "xorg-x11-server-Xephyr"
                if dnf
                else "xorg-server-xephyr"
            )
        if not prog("firefox", "firefox-esr"):
            if (
                apt
                and Path("/etc/os-release").read_text().splitlines().count("ID=debian")
                != 1
            ):
                raise RuntimeError(
                    "Install a native Firefox package first; snap/flatpak wrappers are not supported."
                )
            packages.append("firefox-esr" if apt else "firefox")
    args = (
        [apt, "install", "-y", "--no-install-recommends", *packages]
        if apt
        else [dnf, "install", "-y", "--setopt=install_weak_deps=False", *packages]
        if dnf
        else [pacman, "-S", "--needed", "--noconfirm", *packages]
    )
    env = dict(CLEAN)
    for key in (
        "DISPLAY",
        "XAUTHORITY",
        "WAYLAND_DISPLAY",
        "XDG_RUNTIME_DIR",
        "DBUS_SESSION_BUS_ADDRESS",
    ):
        if key in os.environ:
            env[key] = os.environ[key]
    ret = subprocess.run([auth, *args], env=env, timeout=600, stdout=sys.stderr)
    if ret.returncode:
        raise RuntimeError("Optional package installation was declined or failed.")
    result = probe()
    if browser and result["ready"] and not (prog("Xephyr") and prog("firefox", "firefox-esr")):
        return {**result, "ready": False, "reason": "The optional browser programs are still missing."}
    return result


def require():
    r = probe()
    if not r["ready"]:
        raise RuntimeError(
            "Sandbox unavailable; no fallback to This PC. " + r["reason"]
        )


def rpc(p, req):
    path = Path(p["runtime_dir"]) / "station.sock"
    info = path.lstat()
    if not stat.S_ISSOCK(info.st_mode) or info.st_uid != os.geteuid():
        raise ValueError("Refusing an untrusted workspace endpoint.")
    with socket.socket(socket.AF_UNIX) as s:
        s.settimeout(2)
        s.connect(str(path))
        layout = "iII"  # Linux struct ucred: pid_t, uid_t, gid_t
        creds = s.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize(layout))
        _, uid, _ = struct.unpack(layout, creds)
        if uid != os.geteuid():
            raise ValueError("Workspace endpoint belongs to another user.")
        s.sendall(json.dumps(req).encode() + b"\n")
        with s.makefile("rb") as f:
            line = f.readline(1_048_577)
        if not line.endswith(b"\n") or len(line) > 1_048_576:
            raise ValueError("Invalid workspace reply.")
        reply = json.loads(line)
        if not isinstance(reply, dict):
            raise ValueError("Invalid workspace response.")
        return reply


def station(p):
    try:
        reply = rpc(p, {"op": "ping"})
    except (FileNotFoundError, ConnectionRefusedError, ConnectionResetError, BrokenPipeError):
        return None
    result = reply.get("result")
    if reply.get("ok") is not True or not isinstance(result, dict) or result.get("workspace") != {
        "mode": "sandbox",
        "name": p["name"],
        "os_sandbox": True,
    }:
        raise RuntimeError("Socket does not belong to the selected isolated station.")
    return result


def running(p):
    return station(p) is not None


def station_incarnation(p):
    result = station(p)
    if result is None:
        return None
    boot = result.get("boot_id")
    if not isinstance(boot, str) or not re.fullmatch("[0-9a-f]{16}", boot):
        raise RuntimeError("The workspace could not verify its current station instance.")
    return boot


@contextlib.contextmanager
def proof_fd(name):
    fd = os.memfd_create("navi-boundary", os.MFD_CLOEXEC)
    try:
        os.write(
            fd,
            json.dumps(
                {
                    "name": name,
                    "outer": {n: os.readlink("/proc/self/ns/" + n) for n in NS},
                }
            ).encode(),
        )
        os.lseek(fd, 0, 0)
        yield fd
    finally:
        os.close(fd)


def private_boundary(p, fd):
    bwrap = prog("bwrap")
    if not bwrap:
        raise RuntimeError("The sandbox runtime is no longer available.")
    return boundary(bwrap) + [
        "--dir", "/app",
        "--dir", "/state",
        "--dir", "/home/navi",
        "--ro-bind-data", str(fd), "/run/navi-boundary.json",
        "--setenv", "HOME", "/home/navi",
        "--setenv", "XDG_CONFIG_HOME", "/home/navi/config",
        "--setenv", "XDG_CACHE_HOME", "/home/navi/cache",
        "--setenv", "NAVI_ISOLATED", "1",
        "--setenv", "NAVI_WORKSPACE_PROFILE", p["name"],
        "--chdir", "/home/navi",
    ]


def instance(p, fd):
    # Never give the station a mount containing Firefox account state.
    return private_boundary(p, fd) + [
        "--bind",
        p["home_dir"],
        "/home/navi",
        "--bind",
        p["data_dir"],
        "/state/data",
        "--bind",
        p["runtime_dir"],
        "/state/run",
        "--setenv",
        "XDG_RUNTIME_DIR",
        "/state/run",
        "--setenv",
        "NAVI_DATA_DIR",
        "/state/data",
        "--setenv",
        "NAVI_RUNTIME_DIR",
        "/state/run",
    ]


def describe(p, live):
    return {**p, "mode": "sandbox", "ready": live, "os_sandbox": live}


def launch(name):
    valid(name)
    require()
    binary = Path(
        os.environ.get("NAVI_TEST_BINARY")
        or Path.home() / ".local/share/navi/bin/navid"
    )
    if (
        not binary.is_absolute()
        or binary.name != "navid"
        or not binary.is_file()
        or not os.access(binary, os.X_OK)
    ):
        raise RuntimeError("Install/build navid first.")
    p = profile(name, create=True)
    run = Path(p["runtime_dir"])
    with workspace_lock(run / "launch.lock"):
        if running(p):
            return describe(p, True)
        with (
            private_file(run / "station.log", os.O_APPEND | os.O_WRONLY) as log,
            proof_fd(name) as proof,
        ):
            cmd = instance(p, proof) + [
                "--ro-bind",
                str(binary.resolve()),
                "/app/navid",
                "--",
                "/app/navid",
                "serve",
            ]
            child = subprocess.Popen(
                cmd,
                env=CLEAN,
                start_new_session=True,
                umask=0o077,
                pass_fds=(proof,),
                stdin=subprocess.DEVNULL,
                stdout=log,
                stderr=log,
            )
        try:
            deadline = time.monotonic() + 6
            while time.monotonic() < deadline:
                if child.poll() is not None:
                    raise RuntimeError(
                        "Isolated station exited. See its private station.log."
                    )
                if running(p):
                    return describe(p, True)
                time.sleep(0.04)
            raise RuntimeError(
                "No scoped station acknowledgement; refusing host fallback."
            )
        except BaseException:
            if child.poll() is None:
                child.kill()
            child.wait(timeout=5)
            raise


def practice(name):
    p = profile(name)
    if not running(p):
        raise RuntimeError("Start this workspace first.")
    require()
    ff = prog("firefox", "firefox-esr")
    if not ff:
        raise RuntimeError(
            "Install a system Firefox or Firefox ESR for optional browser practice."
        )
    browser = Path(p["browser_dir"]) / "practice"
    owned(browser, True)
    # This fixture has no access to the manual profile, station DB, or station socket.
    with (
        workspace_lock(Path(p["browser_dir"]) / "practice.lock"),
        proof_fd(name) as proof,
    ):
        cmd = private_boundary(p, proof) + [
            "--die-with-parent",
            "--bind", str(browser), "/state/browser/practice",
            "--ro-bind",
            str(SCRIPT / "workspace_practice.py"),
            "/app/practice.py",
            "--",
            "/usr/bin/python3",
            "-I",
            "/app/practice.py",
            ff,
        ]
        done = subprocess.run(
            cmd, env=CLEAN, pass_fds=(proof,), capture_output=True, timeout=35, umask=0o077
        )
    if done.returncode:
        raise RuntimeError(
            "Sandbox Firefox failed: " + done.stderr.decode(errors="replace")[-350:]
        )
    result = json.loads(done.stdout)
    if result.get("verified") is not True or result.get("opened") != "settings":
        raise RuntimeError("Firefox did not verify the result.")
    return {**result, "name": name, "ready": True, "mode": "sandbox"}


def main(argv=None):
    a = argparse.ArgumentParser(description=__doc__)
    sub = a.add_subparsers(dest="cmd", required=True)
    sub.add_parser("probe")
    setup_cmd = sub.add_parser("setup")
    setup_cmd.add_argument("--yes", action="store_true")
    setup_cmd.add_argument(
        "--browser",
        action="store_true",
        help="Also approve native Firefox and the Xephyr display package.",
    )
    browser_cmd = sub.add_parser("browser")
    browser_cmd.add_argument("name")
    browser_cmd.add_argument("--yes", action="store_true")
    browser_cmd.add_argument(
        "--events",
        action="store_true",
        help="Emit a JSON line when the private window is verified visible, then final JSON on close.",
    )
    browser_cmd.add_argument(
        "--allow-https", action="append", default=[], metavar="EXACT_HOST"
    )
    for cmd in ("sandbox", "status", "stop", "practice"):
        sub.add_parser(cmd).add_argument("name")
    cmd = sub.add_parser("rpc")
    cmd.add_argument("name")
    cmd.add_argument("request")
    args = a.parse_args(argv)
    if args.cmd == "probe":
        return probe()
    if args.cmd == "setup":
        return setup(args.yes, args.browser)
    if args.cmd == "browser":
        if not args.yes:
            raise ValueError(
                "Review the permitted HTTPS hosts, then pass --yes. No connection or browser was opened."
            )
        from workspace_browser import manual

        def cancelled(*_):
            raise InterruptedError("Private browser closed by request.")

        previous = signal.signal(signal.SIGTERM, cancelled)
        try:
            return manual(
                args.name,
                args.allow_https,
                True,
                (lambda v: print(json.dumps(v), flush=True)) if args.events else None,
            )
        finally:
            signal.signal(signal.SIGTERM, previous)
    if args.cmd == "sandbox":
        return launch(args.name)
    if args.cmd == "practice":
        return practice(args.name)
    try:
        p = profile(args.name)
    except FileNotFoundError:
        if args.cmd == "status":
            return {
                "name": args.name,
                "mode": "sandbox",
                "ready": False,
                "os_sandbox": False,
            }
        raise ValueError("Workspace has not been created.") from None
    live = running(p)
    if args.cmd == "status":
        return describe(p, live)
    if not live:
        raise ValueError("Workspace is not running.")
    return rpc(
        p, {"op": "workspace_stop"} if args.cmd == "stop" else json.loads(args.request)
    )


if __name__ == "__main__":
    try:
        data = main()
        print(json.dumps(data))
        sys.exit(
            int(
                sys.argv[1:2] == ["setup"]
                and not (data.get("ready") or data.get("declined"))
            )
        )
    except (RuntimeError, OSError, ValueError, subprocess.SubprocessError) as err:
        print(json.dumps({"ready": False, "error": str(err)}))
        sys.exit(1)
