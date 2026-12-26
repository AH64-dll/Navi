#!/usr/bin/env python3
"""Exercise the compiled scoped MCP bridge and real Navi/SQLite on disposable projects; no accounts."""
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time

def main(binary):
    navid = Path(binary).resolve(strict=True)
    with tempfile.TemporaryDirectory(prefix="navi-link-e2e-") as td:
        root = Path(td)
        for k in ("home","data","run","A","B","empty-bin"):
            (root/k).mkdir(mode=0o700)
        # Do not launch tmux, external harnesses, or any host CLI; the progress database needs none.
        env = dict(HOME=str(root/"home"), PATH=str(root/"empty-bin"), NAVI_ISOLATED="1",
                   NAVI_DATA_DIR=str(root/"data"), NAVI_RUNTIME_DIR=str(root/"run"),
                   NAVI_APP_DIR=str(Path(__file__).resolve().parents[1]),
                   NAVI_HARNESS="codex", NAVI_OPENCODE_BRIDGE="0")
        station = subprocess.Popen([navid,"serve"],cwd=root,env=env,stdin=subprocess.DEVNULL,
                                   stdout=subprocess.DEVNULL,stderr=subprocess.PIPE,text=True)
        def rpc(op, params):
            with socket.socket(socket.AF_UNIX,socket.SOCK_STREAM) as s:
                s.settimeout(5); s.connect(str(root/"run"/"station.sock"))
                s.sendall((json.dumps({"op":op,"params":params})+"\n").encode())
                result=json.loads(s.makefile("rb").readline())
                assert result["ok"], result.get("error")
                return result["result"]
        def mcp(pid, calls):
            init={"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","clientInfo":{"name":"fixture","version":"1"},"capabilities":{}}}
            msgs=[init,{"jsonrpc":"2.0","method":"notifications/initialized"}]+[
                {"jsonrpc":"2.0","id":i,"method":"tools/call","params":{"name":n,"arguments":a}}
                for i,(n,a) in enumerate(calls,2)]
            out=subprocess.run([navid,"mcp","--project-id",pid],input="\n".join(map(json.dumps,msgs))+"\n",cwd=root,env=env,check=True,capture_output=True,text=True,timeout=10)
            return [v["result"] for v in map(json.loads,out.stdout.splitlines())][1:]
        try:
            for _ in range(120):
                if station.poll() is not None: raise RuntimeError("Test station failed: "+station.stderr.read()[:500])
                if (root/"run"/"station.sock").is_socket(): break
                time.sleep(.05)
            a=rpc("project_add",{"name":"Fixture-A","path":str(root/"A")})["project"]["id"]
            # A different ID must be denied even with exactly one project registered.
            wrong="prj-00000000" if a!="prj-00000000" else "prj-00000001"
            missing=mcp(wrong,[("navi_progress",{})])[0]
            assert missing["isError"] and "unavailable" in missing["content"][0]["text"]
            b=rpc("project_add",{"name":"Fixture-B","path":str(root/"B")})["project"]["id"]
            result=mcp(a,[("navi_progress",{}),
                          ("navi_track_task",{"task":"Fixture boundary","state":"done","evidence":"Fixture route checked."}),
                          ("navi_report_progress",{"percent":75,"evidence":"Synthetic fixture validated."}),
                          ("navi_progress",{"project":b}),("navi_progress",{})])
            assert [x["isError"] for x in result]==[False,False,False,True,False], result
            assert "Fixture boundary" in result[-1]["content"][0]["text"]
            other=rpc("progress_get",{"project_id":b})
            assert "Fixture boundary" not in other["text"]
            print(json.dumps({"actualRustBridge":True, "actualStationAndSQLite":True,
                              "toolsReadAndWrite":3, "otherProjectUnchanged":True,
                              "missingBindingRejectedWithOnlyOneProject":True,"liveProviderTurn":False}))
        finally:
            if station.poll() is None:
                station.terminate()
                try: station.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    station.kill();station.wait(timeout=3)

if __name__ == "__main__":
    if len(sys.argv)!=2: raise SystemExit("Usage: test_project_link_station.py /path/to/navid")
    main(sys.argv[1])
