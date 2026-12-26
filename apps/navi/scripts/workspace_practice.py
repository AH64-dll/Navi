"""Run a fixed, offline browser fixture inside a verified Navi network namespace."""

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import time
import threading

ELEMENT = "element-6066-11e4-a52e-4f735466cecf"
HTML = b"""<!doctype html><meta charset=utf-8><title>Navi practice</title>
<div id="prior"></div><button id="open">Open settings</button><main></main>
<script>
document.querySelector('#prior').textContent=document.cookie.split('; ').includes('practice_user=fictional')?'returning':'new';
document.querySelector('#open').onclick=()=>{
 document.cookie='practice_user=fictional; Max-Age=86400; Path=/; SameSite=Strict';
 document.querySelector('main').innerHTML='<h1 id=opened>Settings open</h1>';
};
</script>"""


class Fixture(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(HTML)))
        self.end_headers()
        self.wfile.write(HTML)

    def log_message(self, *args):
        pass


class Marionette:
    def __init__(self, stream):
        self.stream, self.seq = stream, 0

    def read(self):
        prefix = bytearray()
        while len(prefix) < 9:
            ch = self.stream.read(1)
            if ch == b":":
                break
            if not ch.isdigit():
                raise ValueError("Invalid response length")
            prefix.extend(ch)
        size = int(prefix)
        if not 0 < size <= 1_048_576:
            raise ValueError("Oversized browser response")
        msg = self.stream.read(size)
        if len(msg) != size:
            raise ValueError("Firefox disconnected")
        return json.loads(msg)

    def call(self, method, params=None):
        self.seq += 1
        msg = json.dumps([0, self.seq, "WebDriver:" + method, params or {}]).encode()
        self.stream.write(str(len(msg)).encode() + b":" + msg)
        self.stream.flush()
        reply = self.read()
        if (
            not isinstance(reply, list)
            or len(reply) != 4
            or reply[:2] != [1, self.seq]
            or reply[2] is not None
        ):
            raise ValueError("Firefox did not complete " + method)
        return reply[3]


def main(binary):
    if binary not in {
        "/usr/bin/firefox",
        "/usr/bin/firefox-esr",
        "/bin/firefox",
        "/bin/firefox-esr",
    }:
        raise ValueError("Expected the installed Firefox")
    doc = json.loads(Path("/run/navi-boundary.json").read_text())
    if (
        not doc.get("name")
        or os.environ.get("HOME") != "/home/navi"
        or any(
            os.readlink("/proc/self/ns/" + n) == doc["outer"][n]
            for n in ("user", "mnt", "pid", "ipc", "net", "uts")
        )
    ):
        raise RuntimeError("Browser practice requires a verified sandbox")
    profile = Path("/state/browser/practice")
    profile.mkdir(mode=0o700, exist_ok=True)
    if profile.is_symlink():
        raise ValueError("Refusing linked practice profile")
    fixture = ThreadingHTTPServer(("127.0.0.1", 28841), Fixture)
    threading.Thread(target=fixture.serve_forever, daemon=True).start()
    proc = subprocess.Popen(
        [
            binary,
            "--headless",
            "--no-remote",
            "--profile",
            str(profile),
            "--marionette",
            "about:blank",
        ],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        conn = None
        deadline = time.monotonic() + 17
        while time.monotonic() < deadline and proc.poll() is None:
            try:
                conn = socket.create_connection(("127.0.0.1", 2828), timeout=0.5)
                break
            except OSError:
                time.sleep(0.08)
        if conn is None:
            raise RuntimeError("Firefox did not open its private control channel")
        with conn, conn.makefile("rwb") as stream:
            conn.settimeout(12)
            browser = Marionette(stream)
            if browser.read().get("marionetteProtocol") != 3:
                raise ValueError("Unknown Firefox protocol")
            browser.call("NewSession", {"capabilities": {"alwaysMatch": {}}})
            browser.call("Navigate", {"url": "http://127.0.0.1:28841/"})
            prior = browser.call(
                "FindElement", {"using": "css selector", "value": "#prior"}
            )["value"][ELEMENT]
            persisted = (
                browser.call("GetElementText", {"id": prior})["value"] == "returning"
            )
            start = time.monotonic_ns()
            b = browser.call(
                "FindElement", {"using": "css selector", "value": "#open"}
            )["value"][ELEMENT]
            browser.call("ElementClick", {"id": b})
            h = browser.call(
                "FindElement", {"using": "css selector", "value": "#opened"}
            )["value"][ELEMENT]
            if browser.call("GetElementText", {"id": h})["value"] != "Settings open":
                raise RuntimeError("Browser did not verify opening Settings")
            result = {
                "verified": True,
                "opened": "settings",
                "elapsed_ms": round((time.monotonic_ns() - start) / 1e6, 3),
                "returning_fixture_user": persisted,
            }
            # Ask Firefox to close itself so its cookie DB is flushed for the next run.
            browser.seq += 1
            msg = json.dumps(
                [0, browser.seq, "Marionette:Quit", {"flags": ["eAttemptQuit"]}]
            ).encode()
            stream.write(str(len(msg)).encode() + b":" + msg)
            stream.flush()
            if proc.wait(timeout=5) != 0:
                raise RuntimeError("Firefox did not close cleanly; profile write not confirmed.")
            print(json.dumps(result))
    finally:
        fixture.shutdown()
        fixture.server_close()
        if proc.poll() is None:
            proc.terminate()
        try:
            proc.wait(1)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()


if __name__ == "__main__":
    main(sys.argv[1])
