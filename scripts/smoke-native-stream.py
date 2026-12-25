#!/usr/bin/env python3
"""Loopback-only real native worker test; no external model, credentials or tools."""
import http.server
import json
import queue
import subprocess
import sys
import tempfile
import threading
from pathlib import Path

release = threading.Event()
transcript = queue.Queue()
failures = []
binary = Path(sys.argv[1]).resolve(strict=True)

class Provider(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        assert self.path == "/chat/completions"
        request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        assert request.get("stream")
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        self.wfile.write(b'data: {"choices":[{"delta":{"reasoning_content":"NOT_FOR_DISPLAY","content":"one"}}]}\n\n')
        self.wfile.flush()
        if not release.wait(5):
            failures.append("first visible delta waited for the tail")
        self.wfile.write(b'data: {"choices":[{"delta":{"content":" two"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
        self.wfile.flush()

    def log_message(self,*args):
        pass

with http.server.HTTPServer(("127.0.0.1",0),Provider) as server, tempfile.TemporaryDirectory() as d:
    runner=threading.Thread(target=server.serve_forever,kwargs={"poll_interval":.05},daemon=True)
    runner.start()
    env={"HOME":d,"NAVI_DATA_DIR":d,"NAVI_API_KEY":"not-a-key","NAVI_LLM_BASE_URL":"http://127.0.0.1:%d"%server.server_port,"NAVI_LLM_MODEL":"localhost-fixture"}
    unrelated=subprocess.run([binary,"worker","agent","interrupt"],env=env,capture_output=True,text=True,timeout=3)
    assert unrelated.returncode != 0 and json.loads(unrelated.stdout)["interrupted"] is False,unrelated
    with subprocess.Popen([binary,"worker","agent","--cwd",d,"--prompt","synthetic local text"],env=env,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True) as p:
        def collect():
            for line in p.stdout:
                transcript.put(line)
        reader=threading.Thread(target=collect,daemon=True)
        reader.start()
        try:
            first=json.loads(transcript.get(timeout=6))
            assert first == {"type":"delta","text":"one"},first
            release.set()
            assert p.wait(timeout=5)==0,p.stderr.read()
            reader.join(timeout=3)
            records=[]
            while not transcript.empty():
                records.append(json.loads(transcript.get_nowait()))
            assert [e["type"] for e in records]==["delta","done"],records
            assert records[0]["text"]==" two" and records[1]["text"]=="one two",records
            assert "NOT_FOR_DISPLAY" not in json.dumps(records)
            assert not failures,failures
        finally:
            release.set()
            if p.poll() is None:
                p.kill()
            p.wait(timeout=3)
            server.shutdown()
            runner.join(timeout=2)
print("PASS: the first user text beat the withheld tail; ordered deltas, single final, no reasoning; standalone interrupt does not claim to stop an unrelated worker.")
