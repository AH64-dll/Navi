"""Opt-in interactive session: separate X server and authorized, pinned TLS peers only.
No desktop bus, ordinary network interface, agent bridge or host Firefox profile enters the guest.
"""

import contextlib
import ipaddress
import json
import os
from pathlib import Path
from queue import Empty, Queue
import re
import secrets
import selectors
import signal
import socket
import stat
import struct
import subprocess
import tempfile
import sys
import threading
import time

import workspace as ws

MAX_ORIGINS = 8


def allowed_names(names):
    if not 1 <= len(names) <= MAX_ORIGINS:
        raise ValueError("Approve one to eight exact HTTPS hostnames for this session.")
    result = []
    for raw in names:
        name = raw.lower()
        labels = name.split(".")
        if (
            len(name) > 253
            or len(labels) < 2
            or name in result
            or any(
                not re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", x)
                for x in labels
            )
            or name.endswith(
                (
                    ".local",
                    ".localhost",
                    ".internal",
                    ".test",
                    ".invalid",
                    ".onion",
                    ".arpa",
                )
            )
            or not re.fullmatch(r"[a-z][a-z0-9-]*", labels[-1])
        ):
            raise ValueError(
                "Use exact public DNS hostnames only, not URLs, addresses, wildcards or private names."
            )
        result.append(name)
    return result


def resolve_public(name):
    # Resolve once, then connect to these exact numeric IPv4 endpoints, never resolve again.
    values = {
        r[4][0]
        for r in socket.getaddrinfo(name + ".", 443, socket.AF_INET, socket.SOCK_STREAM)
    }
    if not values or any(
        not ipaddress.ip_address(ip).is_global or ipaddress.ip_address(ip).is_multicast
        for ip in values
    ):
        raise ValueError(
            "Approved hostname did not resolve exclusively to public addresses."
        )
    if len(values) > 16:
        raise ValueError("Approved hostname returned too many addresses for a bounded session.")
    return sorted(values)


def resolve_grants(names, profile, boot):
    # The system resolver may not return promptly. It cannot launch the browser
    # or create tunnels; its worker only reports results to this owner.
    result = Queue(maxsize=1)

    def lookup():
        try:
            result.put((True, {name: resolve_public(name) for name in names}))
        except (OSError, ValueError) as error:
            result.put((False, error))

    threading.Thread(target=lookup, daemon=True).start()
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        if ws.station_incarnation(profile) != boot:
            raise RuntimeError("The workspace stopped or changed; grant cancelled.")
        try:
            ok, value = result.get(timeout=0.2)
        except Empty:
            continue
        if not ok:
            raise value
        return value
    raise RuntimeError("The approved names did not resolve in time; no window opened.")


def display_auth(key):
    # Xauthority wildcard family/display, accepted only by this newly created server.
    parts = (b"", b"", b"MIT-MAGIC-COOKIE-1", key)
    return struct.pack("!H", 65535) + b"".join(
        struct.pack("!H", len(x)) + x for x in parts
    )


def copy_streams(left, right, stop, limit=600):
    until = time.monotonic() + limit
    with selectors.DefaultSelector() as watch:
        for a, b in ((left, right), (right, left)):
            a.settimeout(5)
            watch.register(a, selectors.EVENT_READ, b)
        while not stop.is_set() and time.monotonic() < until:
            for key, _ in watch.select(0.4):
                buf = key.fileobj.recv(65536)
                if not buf:
                    return
                key.data.sendall(buf)


class Peer:
    """Forward only to the pinned public peers, stopping active sockets at revocation."""

    def __init__(self, path, ips, stop, slots):
        self.ips, self.stop, self.slots = ips, stop, slots
        self.active_lock = threading.Lock()
        self.active = set()
        self.sock = socket.socket(socket.AF_UNIX)
        try:
            self.sock.bind(str(path))
            path.chmod(0o600)
            self.sock.listen(16)
            self.sock.settimeout(0.3)
            threading.Thread(target=self.serve, daemon=True).start()
        except BaseException:
            self.sock.close()
            raise

    def retain(self, connection):
        with self.active_lock:
            if self.stop.is_set():
                return False
            self.active.add(connection)
            return True

    def forget(self, connection):
        with self.active_lock:
            self.active.discard(connection)

    def close(self):
        self.sock.close()
        with self.active_lock:
            for connection in self.active:
                try:
                    connection.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass
                connection.close()

    def serve(self):
        while not self.stop.is_set():
            try:
                request, _ = self.sock.accept()
            except TimeoutError:
                continue
            except OSError:
                return
            if not self.slots.acquire(False):
                request.close()
                continue
            if not self.retain(request):
                request.close()
                self.slots.release()
                break
            try:
                threading.Thread(target=self.tls, args=(request,), daemon=True).start()
            except RuntimeError:
                self.forget(request)
                request.close()
                self.slots.release()
                break

    def tls(self, request):
        try:
            with request:
                request.settimeout(5)
                # A timed-out partial read is a refusal; TCP packet boundaries
                # must not otherwise affect whether a fragmented header works.
                first = bytearray()
                deadline = time.monotonic() + 5
                while len(first) < 3 and not self.stop.is_set():
                    request.settimeout(max(0.001, deadline - time.monotonic()))
                    chunk = request.recv(3 - len(first))
                    if not chunk:
                        return
                    first.extend(chunk)
                if len(first) != 3 or first[:2] != b"\x16\x03":
                    return
                deadline = time.monotonic() + 5
                for ip in self.ips:
                    if self.stop.is_set() or time.monotonic() >= deadline:
                        return
                    # Resolver output was validated once as numeric IPv4. No
                    # lookup is involved when a connection is opened here.
                    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as remote:
                        if not self.retain(remote):
                            return
                        try:
                            remote.settimeout(min(2, max(0.001, deadline - time.monotonic())))
                            try:
                                remote.connect((ip, 443))
                            except OSError:
                                continue
                            if not self.stop.is_set():
                                remote.sendall(first)
                                copy_streams(request, remote, self.stop)
                            return
                        finally:
                            self.forget(remote)
        except OSError:
            pass
        finally:
            self.forget(request)
            self.slots.release()


@contextlib.contextmanager
def child(cmd, **kw):
    p = subprocess.Popen(
        cmd, stdin=subprocess.DEVNULL, start_new_session=True, umask=0o077, **kw
    )
    try:
        yield p
    finally:
        if p.poll() is None:
            # Kill this worker's group only. Namespace init exits with bubblewrap.
            try:
                os.killpg(p.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            try:
                p.wait(2)
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(p.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                p.wait()


@contextlib.contextmanager
def display(xephyr, auth):
    env = dict(ws.CLEAN)
    # Only the trusted nested display host (never the guest) receives access to the owner's X server.
    for key in ("DISPLAY", "XAUTHORITY", "HOME"):
        if key in os.environ:
            env[key] = os.environ[key]
    if not env.get("DISPLAY"):
        raise ValueError(
            "A local X11 or XWayland display is required for a separate sign-in window."
        )
    r, w = os.pipe()
    try:
        with child(
            [
                sys.executable,
                "-I",
                "-B",
                str(ws.SCRIPT / "workspace_window.py"),
                str(os.getpid()),
                xephyr,
                "-displayfd",
                str(w),
                "-auth",
                str(auth),
                "-nolisten",
                "tcp",
                "-noreset",
                "-screen",
                "1160x760",
                "-title",
                "Navi · Private browser",
            ],
            pass_fds=(w,),
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        ) as proc:
            os.close(w)
            w = -1
            with selectors.DefaultSelector() as watch:
                watch.register(r, selectors.EVENT_READ)
                if not watch.select(9):
                    raise RuntimeError("Separate browser display did not start.")
                raw = os.read(r, 32).strip()
            if not raw.isdigit() or proc.poll() is not None:
                raise RuntimeError(
                    "Separate browser display refused startup; not opening a personal window."
                )
            endpoint = Path("/tmp/.X11-unix") / ("X" + raw.decode("ascii"))
            if (
                not stat.S_ISSOCK(endpoint.lstat().st_mode)
                or endpoint.lstat().st_uid != os.geteuid()
            ):
                raise RuntimeError("Untrusted nested display endpoint.")
            yield endpoint, proc
    finally:
        os.close(r)
        if w >= 0:
            os.close(w)


def wait_window(stream, seconds=22, *, stop=None):
    deadline = time.monotonic() + seconds
    buf = b""
    with selectors.DefaultSelector() as sel:
        sel.register(stream, selectors.EVENT_READ)
        while time.monotonic() < deadline and len(buf) < 16:
            if stop is not None and stop.is_set():
                raise RuntimeError("Workspace stopped while its browser was opening.")
            remaining = max(0, deadline - time.monotonic())
            if not sel.select(min(0.25, remaining)):
                continue
            part = os.read(stream.fileno(), 16 - len(buf))
            if not part:
                break
            buf += part
            if b"\n" in buf:
                break
    if buf != b"READY\n":
        raise RuntimeError(
            "No visible private Firefox window was verified; session closed."
        )


def manual(name, grants, yes, on_ready=None):
    if not yes:
        raise ValueError(
            "Manual sign-in needs explicit per-session --yes after reviewing the HTTPS hosts."
        )
    names = allowed_names(grants)
    ws.require()
    profile = ws.profile(name)
    boot = ws.station_incarnation(profile)
    if boot is None:
        raise RuntimeError("Start this named workspace first.")
    xephyr = ws.prog("Xephyr")
    firefox = ws.prog("firefox", "firefox-esr")
    if not xephyr or not firefox:
        raise RuntimeError(
            "Install the optional nested display and Firefox first: workspace.py setup --browser --yes."
        )
    if not os.environ.get("DISPLAY"):
        raise RuntimeError(
            "No graphical display is available; no network was opened and no credentials were used."
        )
    account = Path(profile["browser_dir"]) / "manual"
    ws.owned(account, True)
    # The guest gets this one browser directory; station DB/runtime, other profiles and real HOME stay out.
    existing = account / "user.js"
    if existing.is_symlink() or (existing.exists() and not existing.is_file()):
        raise ValueError("Refusing an unexpected browser preferences entry.")
    # The lock is outside either browser's bind mount. A failed second
    # launch cannot broaden the first session or contend for its Firefox profile.
    with ws.workspace_lock(Path(profile["browser_dir"]) / "manual.lock"):
        return open_manual(name, names, profile, boot, account, xephyr, firefox, on_ready)


def open_manual(name, names, profile, boot, account, xephyr, firefox, on_ready):
    grants = resolve_grants(names, profile, boot)
    stop = threading.Event()
    with tempfile.TemporaryDirectory(prefix="navi-display-") as tmp:
        folder = Path(tmp)
        auth = folder / "auth"
        auth.write_bytes(display_auth(secrets.token_bytes(16)))
        auth.chmod(0o600)
        peers_dir = folder / "peers"
        peers_dir.mkdir(mode=0o700)
        conf = folder / "grants.json"
        conf.write_text(json.dumps(names))
        prefs = folder / "prefs.js"
        prefs.write_text(
            "\n".join(
                "user_pref(" + json.dumps(k) + ", " + json.dumps(v) + ");"
                for k, v in {
                    "network.proxy.type": 1,
                    "network.proxy.http": "127.0.0.1",
                    "network.proxy.http_port": 28118,
                    "network.proxy.ssl": "127.0.0.1",
                    "network.proxy.ssl_port": 28118,
                    "network.proxy.no_proxies_on": "",
                    "network.trr.mode": 5,
                    "network.dns.disablePrefetch": True,
                    "network.prefetch-next": False,
                    "network.http.speculative-parallel-limit": 0,
                    "media.peerconnection.enabled": False,
                    "identity.fxaccounts.enabled": False,
                    "signon.rememberSignons": False,
                    "browser.aboutwelcome.enabled": False,
                    "browser.shell.checkDefaultBrowser": False,
                }.items()
            )
        )
        peers = []

        def revoke():
            stop.set()
            for peer in peers:
                peer.close()

        def watch_station():
            while not stop.wait(0.4):
                try:
                    if ws.station_incarnation(profile) == boot:
                        continue
                except (OSError, ValueError, RuntimeError):
                    pass
                revoke()
                return

        try:
            with ws.proof_fd(name) as proof, display(xephyr, auth) as (display_sock, display_process):
                if ws.station_incarnation(profile) != boot:
                    raise RuntimeError("Workspace changed before the browser opened.")
                limit = threading.BoundedSemaphore(24)
                for i, ips in enumerate(grants.values()):
                    peers.append(Peer(peers_dir / str(i), ips, stop, limit))
                threading.Thread(target=watch_station, daemon=True).start()
                args = ws.private_boundary(profile, proof) + [
                    "--die-with-parent",
                    "--dir",
                    "/tmp/.X11-unix",
                    "--ro-bind",
                    str(display_sock),
                    "/tmp/.X11-unix/X1",
                    "--ro-bind",
                    str(auth),
                    "/run/xauth",
                    "--ro-bind",
                    str(peers_dir),
                    "/run/peers",
                    "--ro-bind",
                    str(conf),
                    "/app/grants.json",
                    "--ro-bind",
                    str(ws.SCRIPT / "workspace_guest_browser.py"),
                    "/app/browser.py",
                    "--ro-bind",
                    str(ws.SCRIPT / "workspace_window.py"),
                    "/app/window.py",
                    "--bind",
                    str(account),
                    "/profile",
                    "--ro-bind",
                    str(prefs),
                    "/profile/user.js",
                    "--setenv",
                    "DISPLAY",
                    ":1",
                    "--setenv",
                    "XAUTHORITY",
                    "/run/xauth",
                    "--setenv",
                    "GDK_BACKEND",
                    "x11",
                    "--setenv",
                    "MOZ_ENABLE_WAYLAND",
                    "0",
                    "--setenv",
                    "LIBGL_ALWAYS_SOFTWARE",
                    "1",
                ]
                for src in ("/etc/fonts", "/etc/ssl/certs"):
                    if Path(src).is_dir():
                        args.extend(("--ro-bind", src, src))
                args += [
                    "--",
                    "/usr/bin/python3",
                    "-I",
                    "/app/browser.py",
                    firefox,
                ]
                with child(
                    args,
                    env=ws.CLEAN,
                    pass_fds=(proof,),
                    stdout=subprocess.PIPE,
                    stderr=subprocess.DEVNULL,
                ) as guest:
                    try:
                        wait_window(guest.stdout, stop=stop)
                        if stop.is_set():
                            raise RuntimeError("Workspace stopped while its browser was opening.")
                        if on_ready:
                            on_ready(
                                {
                                    "event": "opened",
                                    "mode": "sandbox",
                                    "name": name,
                                    "scope": "manual",
                                    "window_verified": True,
                                }
                            )
                        deadline = time.monotonic() + 1800
                        while (guest.poll() is None and display_process.poll() is None
                               and not stop.is_set() and time.monotonic() < deadline):
                            stop.wait(0.15)
                        if guest.poll() not in (0, None) and not stop.is_set():
                            raise RuntimeError("Private browser exited unsuccessfully.")
                        return {
                            "name": name,
                            "mode": "sandbox",
                            "closed": True,
                            "scope": "manual",
                            "expires": "window close or 30 minutes",
                        }
                    finally:
                        # Revoke before waiting for process teardown.
                        revoke()
        finally:
            revoke()
