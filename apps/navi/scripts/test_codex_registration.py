#!/usr/bin/env python3
"""Use real Codex to discover Navi's tools, with a temporary empty home; no login or model turn."""
import json
import os
from pathlib import Path
import queue
import shutil
import subprocess
import sys
import tempfile
import threading
import time

def main(binary):
    binary = Path(binary).resolve(strict=True)
    codex = shutil.which("codex")
    if not codex:
        raise SystemExit("SKIP: install Codex CLI to test its real client")
    with tempfile.TemporaryDirectory(prefix="navi-codex-discovery-") as tmp:
        root = Path(tmp)
        home, config, runtime = (root / k for k in ("home", "client", "runtime"))
        for directory in (home, config, runtime):
            directory.mkdir(mode=0o700)
        env = dict(HOME=str(home), CODEX_HOME=str(config), NAVI_RUNTIME_DIR=str(runtime),
                   PATH=os.defpath)
        before = subprocess.check_output([codex, "--version"], env=env, cwd=tmp, text=True)
        rendered = subprocess.check_output([binary, "link", "codex", "--project-id", "prj-0123abcd"],
                                           env=env, cwd=tmp, text=True)
        config.joinpath("config.toml").write_text(
            "\n".join(x[2:] for x in rendered.splitlines() if x.startswith("  ")) + "\n")
        server = json.loads(subprocess.check_output([codex, "mcp", "get", "navi", "--json"],
                                                    env=env, cwd=tmp, text=True))
        assert server["enabled"] and server["transport"]["type"] == "stdio"
        assert server["transport"]["args"] == ["mcp", "--project-id", "prj-0123abcd"]
        assert server["transport"]["env"] == {"NAVI_RUNTIME_DIR": str(runtime), "NAVI_HARNESS": "codex"}
        # Standard packaged client performs local initialization and lists tools, not a model turn.
        proc = subprocess.Popen([codex, "app-server", "--listen", "stdio://"], env=env, cwd=tmp,
                                text=True, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL, bufsize=1)
        messages = queue.Queue()
        def reader():
            for line in proc.stdout:
                try: messages.put(json.loads(line))
                except ValueError: continue
            messages.put(None)
        threading.Thread(target=reader, daemon=True).start()
        def send(message):
            proc.stdin.write(json.dumps(message) + "\n")
            proc.stdin.flush()
        def receive(request_id):
            until = time.monotonic() + 20
            while time.monotonic() < until:
                msg = messages.get(timeout=max(0.01, until - time.monotonic()))
                if msg is None: raise RuntimeError("Codex closed before returning tool inventory")
                if msg.get("id") == request_id: return msg
            raise TimeoutError("Codex tool discovery")
        try:
            send({"id": 1, "method": "initialize", "params": {"clientInfo": {
                "name": "navi_fixture", "title": "Navi fixture", "version": "0.1.0"}, "capabilities": {}}})
            assert "result" in receive(1)
            send({"method": "initialized"})
            send({"id": 2, "method": "mcpServerStatus/list",
                  "params": {"serverName": "navi", "detail": "toolsAndAuthOnly"}})
            reply = receive(2)
            entry = next(s for s in reply["result"]["data"] if s["name"] == "navi")
            tools = sorted(entry["tools"])
            assert tools == ["navi_progress", "navi_report_progress", "navi_track_task"]
            print(json.dumps({"client": before.strip(), "realClientDiscovery": tools,
                              "liveProviderTurn": False, "realAccountUsed": False}))
        finally:
            proc.stdin.close()
            try: proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=3)

if __name__ == "__main__":
    if len(sys.argv) != 2: raise SystemExit("Usage: test_codex_registration.py /path/to/navid")
    main(sys.argv[1])
