"""Measure launch through first visible text from the packaged Rust worker."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import math
from pathlib import Path
import statistics
import subprocess
import sys
import tempfile
import threading
import time


class Provider(BaseHTTPRequestHandler):
    def do_POST(self):
        req = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        assert req["stream"] and not req.get("tools")
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(b'data: {"choices":[{"delta":{"content":"start"}}]}\n\n')
        self.wfile.flush()
        time.sleep(.06)
        self.wfile.write(b'data: {"choices":[{"delta":{"content":" end"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')

    def log_message(self, *args):
        pass


def summary(values):
    return {"median_ms": round(statistics.median(values), 2),
            "p95_ms": round(sorted(values)[math.ceil(len(values) * .95) - 1], 2)}


def run(binary):
    first, total = [], []
    with ThreadingHTTPServer(("127.0.0.1", 0), Provider) as server, tempfile.TemporaryDirectory() as root:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        env = dict(HOME=root, NAVI_API_KEY="test", NAVI_LLM_MODEL="fixture",
                   NAVI_LLM_BASE_URL=f"http://127.0.0.1:{server.server_port}")
        for i in range(-2, 30):
            start = time.monotonic_ns()
            with subprocess.Popen([binary, "worker", "agent", "ask", "Look up booking.com hotels", "--stream"],
                                  env=env, cwd=root, stdout=subprocess.PIPE, text=True) as proc:
                line = proc.stdout.readline()
                elapsed = (time.monotonic_ns() - start) / 1e6
                assert json.loads(line) == {"type": "delta", "text": "start"}
                events = [json.loads(item) for item in proc.stdout]
                assert proc.wait(5) == 0 and events[-1]["text"] == "start end"
                if i >= 0:
                    first.append(elapsed)
                    total.append((time.monotonic_ns() - start) / 1e6)
        server.shutdown()
    print(json.dumps({"scope": "fresh worker process with loopback SSE and artificial 60 ms tail delay",
                      "warmups": 2, "samples": len(first), "first_text": summary(first), "total": summary(total)}))


if __name__ == "__main__":
    run(Path(sys.argv[1]).resolve(strict=True))
