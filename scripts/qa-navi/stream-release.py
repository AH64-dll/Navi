#!/usr/bin/env python3
"""Check an exact Navi candidate binary with a loopback provider and fresh workspace.

This covers positional ask (the command the station builds), --prompt, real
worker stdout and owner-to-child cancellation. It is not a real daemon Stop
click, actual browser, live-provider performance or external agent testing.
"""
import hashlib
import http.server
import json
from pathlib import Path
import queue
import subprocess
import sys
import tempfile
import threading

binary = Path(sys.argv[1]).resolve(strict=True)
digest = hashlib.file_digest(binary.open("rb"),"sha256").hexdigest()
contexts = {}

class Provider(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        assert self.path.endswith("/chat/completions")
        req = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        marker = self.headers["Authorization"].split()[-1]
        ctx = contexts[marker]
        ctx["requests"].append(req)
        self.send_response(200)
        self.send_header("Content-Type","text/event-stream")
        self.send_header("Connection","close")
        self.end_headers()
        self.wfile.write(b'data: {"choices":[{"delta":{"reasoning_content":"NOT_USER_TEXT","content":"first"}}]}\n\n')
        self.wfile.flush()
        if not ctx["released"].wait(5):
            ctx["errors"].append("tail release timed out")
        try:
            self.wfile.write(b'data: {"choices":[{"delta":{"content":" second"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
            self.wfile.flush()
        except ConnectionError:
            pass

    def log_message(self,*args):
        pass

print("Navi binary sha256:",digest)
with http.server.HTTPServer(("127.0.0.1",0),Provider) as server:
    worker = threading.Thread(target=server.serve_forever,kwargs={"poll_interval":.05},daemon=True)
    worker.start()
    for interface in ["ask","flag","cancel"]:
        with tempfile.TemporaryDirectory(prefix="navi-native-worker-verify-") as d:
            expected = f"check distinct positional or flag prompt ({interface})"
            ctx=contexts[interface]={"requests":[],"released":threading.Event(),"errors":[]}
            env={"HOME":d,"NAVI_DATA_DIR":d,"NAVI_API_KEY":interface,
                 "NAVI_LLM_BASE_URL":f"http://127.0.0.1:{server.server_port}","NAVI_LLM_MODEL":"localhost-fixture"}
            if interface=="flag":
                argv=["--prompt",expected,"--cwd",d]
            else:
                argv=["ask",expected,"--stream","--model","fixture-alias/llm","--agent","fixture","--directory",d]
            lines=queue.Queue()
            with subprocess.Popen([binary,"worker","agent",*argv],env=env,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True) as p:
                def collect():
                    for line in p.stdout:
                        lines.put(json.loads(line))
                reader=threading.Thread(target=collect,daemon=True)
                reader.start()
                try:
                    first=lines.get(timeout=6)
                    assert first=={"type":"delta","text":"first"},first
                    req,=ctx["requests"]
                    assert req.get("stream") and not req.get("tools"),req
                    assert req.get("model") == "localhost-fixture", req
                    prompts=[x.get("content") for x in req["messages"] if x.get("role")=="user"]
                    assert prompts and prompts[-1]==expected,prompts
                    if interface=="cancel":
                        # Reap the actual local child while the provider is held.
                        p.terminate()
                        assert p.wait(timeout=3) < 0
                        ctx["released"].set()
                    else:
                        ctx["released"].set()
                        assert p.wait(timeout=3)==0,p.stderr.read()
                    reader.join(timeout=3)
                    assert not reader.is_alive()
                    remaining=[]
                    while not lines.empty():
                        remaining.append(lines.get_nowait())
                    if interface=="cancel":
                        assert remaining==[],remaining
                    else:
                        assert [r["type"] for r in remaining]==["delta","done"],remaining
                        assert [r["text"] for r in remaining]==[" second","first second"],remaining
                    assert not ctx["errors"],ctx["errors"]
                    assert len(ctx["requests"])==1
                finally:
                    ctx["released"].set()
                    if p.poll() is None:
                        p.kill()
                        p.wait(timeout=3)
    server.shutdown();worker.join(timeout=2)
with tempfile.TemporaryDirectory(prefix="navi-interrupt-verify-") as d:
    p=subprocess.run([binary,"worker","agent","interrupt"],env={"HOME":d,"NAVI_DATA_DIR":d},capture_output=True,text=True,timeout=3)
    result=json.loads(p.stdout)
    assert p.returncode!=0 and result["interrupted"] is False,result
    for args in [["ask"],["--prompt","   "],["ask","test","--attachment","fixture-unused"]]:
        rejected=subprocess.run([binary,"worker","agent",*args],env={"HOME":d,"NAVI_DATA_DIR":d,"NAVI_API_KEY":"unused","NAVI_LLM_BASE_URL":"http://127.0.0.1:1","NAVI_LLM_MODEL":"localhost-fixture"},capture_output=True,text=True,timeout=3)
        assert rejected.returncode != 0, rejected
print("PASS positional ask and --prompt reached the synthetic provider unchanged; native worker advertised no tools; first delta beat the held tail and neither reasoning nor duplicate output appeared.")
print("PASS owned worker process terminated during held response with no late delta/false Done; standalone interrupt with no target did not claim success.")
