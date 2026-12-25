#!/usr/bin/env python3
"""Exercise bad stream recovery on navid via an inert temp-only local provider."""
from http.server import HTTPServer, BaseHTTPRequestHandler
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import threading

binary = Path(sys.argv[1]).resolve(strict=True)
events = []

def frame(choice):
    return f"data: {json.dumps({'choices':[choice]})}\n\n".encode()

class Provider(BaseHTTPRequestHandler):
    def do_POST(self):
        assert self.path.endswith("/chat/completions")
        req = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        assert not req.get("tools")
        mode = self.headers["Authorization"].split()[-1]
        events.append(mode)
        args = '{"path":"sentinel.txt","content":"test-only"'
        if mode != "malformed":
            args += "}"
        body = frame({"delta":{"content":"progress","tool_calls":[{"index":0,"id":"fixture","function":{"name":"write","arguments":args}}]}})
        if mode in {"malformed","unexpected"}:
            body += frame({"delta":{},"finish_reason":"tool_calls"}) + b"data: [DONE]\n\n"
        self.send_response(200)
        self.send_header("Content-Type","text/event-stream")
        self.send_header("Content-Length",str(len(body)+(64 if mode=="disconnect" else 0)))
        self.send_header("Connection","close")
        self.end_headers()
        self.wfile.write(body)
        self.wfile.flush()

    def log_message(self,*args):
        pass

with HTTPServer(("127.0.0.1",0),Provider) as server:
    t=threading.Thread(target=server.serve_forever,kwargs={"poll_interval":.05},daemon=True)
    t.start()
    for mode in ["unconfirmed","malformed","disconnect","unexpected"]:
        with tempfile.TemporaryDirectory() as tmp:
            env={"HOME":tmp,"NAVI_DATA_DIR":tmp,
                 "NAVI_LLM_BASE_URL":f"http://127.0.0.1:{server.server_port}",
                 "NAVI_API_KEY":mode,"NAVI_LLM_MODEL":"local-fixture"}
            p=subprocess.run([binary,"worker","agent","--prompt","fixture","--cwd",tmp],env=env,timeout=6,capture_output=True,text=True)
            assert p.returncode!=0,(mode,p)
            assert not (Path(tmp)/"sentinel.txt").exists(),mode
            assert [json.loads(x) for x in p.stdout.splitlines()]==[{"type":"delta","text":"progress"}],(mode,p.stdout)
    server.shutdown()
    t.join(timeout=2)
assert events==["unconfirmed","malformed","disconnect","unexpected"],events
print("PASS: no replay or tool dispatch after EOF without confirmation, malformed tool JSON, truncated HTTP body, or a valid but unsolicited tool response; visible reply remained partial and no false done appeared.")
