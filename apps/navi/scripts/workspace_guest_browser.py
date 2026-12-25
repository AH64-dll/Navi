"""Guest-only manual Firefox entry. No remote-debugging/agent interface or account inspection."""

import json
import os
from pathlib import Path
import runpy
import selectors
import socket
import socketserver
import subprocess
import sys
import threading
import time


class Connect(socketserver.BaseRequestHandler):
    def handle(self):
        sock = self.request
        try:
            deadline = time.monotonic() + 6
            buf = b""
            while b"\r\n\r\n" not in buf and len(buf) <= 8192:
                before = deadline - time.monotonic()
                if before <= 0:
                    return
                sock.settimeout(before)
                part = sock.recv(1024)
                if not part:
                    return
                buf += part
            head, sep, extra = buf.partition(b"\r\n\r\n")
            if not sep or len(head) > 8192:
                return
            try:
                method, target, ver = (
                    head.split(b"\r\n", 1)[0].decode("ascii").split(" ")
                )
            except (ValueError, UnicodeError):
                return
            path = (
                self.server.routes.get(target.lower())
                if method == "CONNECT" and ver in ("HTTP/1.1", "HTTP/1.0")
                else None
            )
            if not path:
                sock.sendall(b"HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n")
                return
            with socket.socket(socket.AF_UNIX) as peer:
                peer.settimeout(5)
                peer.connect(str(path))
                sock.sendall(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                if extra:
                    peer.sendall(extra)
                with selectors.DefaultSelector() as watch:
                    watch.register(sock, selectors.EVENT_READ, peer)
                    watch.register(peer, selectors.EVENT_READ, sock)
                    until = time.monotonic() + 600
                    while time.monotonic() < until:
                        for key, _ in watch.select(0.5):
                            data = key.fileobj.recv(65536)
                            if not data:
                                return
                            key.data.sendall(data)
        except OSError:
            pass


if __name__ == "__main__":
    proof = json.loads(Path("/run/navi-boundary.json").read_text())
    if (not proof.get("name") or proof["name"] != os.environ.get("NAVI_WORKSPACE_PROFILE")
            or os.environ.get("HOME") != "/home/navi"
            or any(os.readlink("/proc/self/ns/" + ns) == proof["outer"][ns]
                   for ns in ("user", "mnt", "pid", "ipc", "net", "uts"))):
        raise RuntimeError("Refusing to start outside a private browser boundary.")
    names = json.loads(Path("/app/grants.json").read_text())
    exe = sys.argv[1]
    if exe not in (
        "/usr/bin/firefox",
        "/usr/bin/firefox-esr",
        "/bin/firefox",
        "/bin/firefox-esr",
    ):
        raise ValueError("Expected installed Firefox")

    class Server(socketserver.ThreadingTCPServer):
        daemon_threads = True
        allow_reuse_address = True

        def process_request(self, request, address):
            # Bound the thread count before allocating a thread, not in it.
            if not self.slots.acquire(False):
                self.shutdown_request(request)
                return
            try:
                super().process_request(request, address)
            except BaseException:
                self.slots.release()
                raise

        def process_request_thread(self, request, address):
            try:
                super().process_request_thread(request, address)
            finally:
                self.slots.release()

    with Server(("127.0.0.1", 28118), Connect) as proxy:
        proxy.slots = threading.BoundedSemaphore(24)
        proxy.routes = {
            n + ":443": Path("/run/peers") / str(i) for i, n in enumerate(names)
        }
        threading.Thread(target=proxy.serve_forever, daemon=True).start()
        proc = subprocess.Popen(
            [
                exe,
                "--no-remote",
                "--new-instance",
                "--profile",
                "/profile",
                "https://" + names[0] + "/",
            ],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        try:
            if not runpy.run_path("/app/window.py")["visible_window"](proc):
                raise RuntimeError("No visible private browser window")
            print("READY", flush=True)
            sys.exit(proc.wait())
        finally:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(2)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()
