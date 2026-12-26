"""Exercise the current Station daemon with no personal state or vendor account."""

import json
import socket
import subprocess
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from test_station import BINARY, ROOT


class StationFixture(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        self.runtime = self.folder / "runtime"
        self.data = self.folder / "data"
        requests = self.requests = []

        class Reject(BaseHTTPRequestHandler):
            def do_POST(self):
                requests.append(self.path)
                self.send_error(403)

            def log_message(self, *args):
                pass

        http = ThreadingHTTPServer(("127.0.0.1", 0), Reject)
        self.addCleanup(http.server_close)
        http.timeout = 0.1
        threading.Thread(target=lambda: http.serve_forever(0.05), daemon=True).start()
        self.addCleanup(http.shutdown)
        self.environment = {
            "HOME": str(self.folder),
            "PATH": "/usr/bin:/bin",
            "LANG": "C.UTF-8",
            "NAVI_APP_DIR": str(ROOT),
            "NAVI_ISOLATED": "1",
            "NAVI_RUNTIME_DIR": str(self.runtime),
            "NAVI_DATA_DIR": str(self.folder / "data"),
            "NAVI_OPENCODE_URL": f"http://127.0.0.1:{http.server_port}",
            "NAVI_OPENCODE_AUTOSPAWN": "0",
        }
        self.environment.update(self.worker_env)
        self.addCleanup(self.stop)
        self.start()
        project = self.folder / "project"
        project.mkdir()
        self.project = self.call(
            "project_add", {"path": str(project), "name": "Fixture"}
        )["result"]["project"]

    def posts(self, suffix):
        return [p for p in self.requests if p.endswith(suffix)]

    def start(self):
        self.process = subprocess.Popen(
            [str(BINARY), "serve"],
            env=self.environment,
            cwd=self.folder,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        for _ in range(150):
            try:
                self.call("ping")
                return
            except OSError:
                time.sleep(0.02)
        self.fail("Station failed to start")

    def stop(self):
        if self.process.poll() is None:
            self.process.terminate()
            try:
                self.process.wait(timeout=3)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait()

    def call(self, op, params=None, timeout=10):
        params = dict(params or {})
        if op == "command":
            params.setdefault("project_id", self.project["id"])
        with socket.socket(socket.AF_UNIX) as conn:
            conn.settimeout(timeout)
            conn.connect(str(self.runtime / "station.sock"))
            conn.sendall((json.dumps({"op": op, "params": params}) + "\n").encode())
            return json.loads(conn.makefile("rb").readline())
