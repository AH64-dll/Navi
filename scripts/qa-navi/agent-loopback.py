"""Connect actual clients to isolated synthetic providers. Never reads user profiles."""

import asyncio
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "crates/navi-vm/python"))
from providers import run

ANSWER = "NAVI_LOOPBACK_OK"


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_POST(self):
        payload = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.server.last_messages = payload.get("messages", [])
        model = payload.get("model")
        self.server.seen.append([self.path, model])
        if model not in ("fake", "navi-local") or self.path not in (
            "/v1/chat/completions",
            "/v1/responses",
        ):
            self.send_error(400)
            return
        self.send_response(200)
        self.send_header("content-type", "text/event-stream")
        self.end_headers()

        def emit(event, data):
            if event:
                self.wfile.write(("event: " + event + "\n").encode())
            self.wfile.write(("data: " + json.dumps(data) + "\n\n").encode())

        if self.path.endswith("responses"):
            item = {
                "type": "message",
                "role": "assistant",
                "id": "msg_123",
                "content": [{"type": "output_text", "text": ANSWER, "annotations": []}],
                "status": "completed",
            }
            response = {
                "id": "resp_123",
                "object": "response",
                "status": "completed",
                "output": [item],
                "model": model,
            }
            for name, fields in [
                (
                    "created",
                    {"response": dict(response, status="in_progress", output=[])},
                ),
                (
                    "output_item.added",
                    {
                        "output_index": 0,
                        "item": dict(item, content=[], status="in_progress"),
                    },
                ),
                (
                    "output_text.delta",
                    {
                        "item_id": item["id"],
                        "output_index": 0,
                        "content_index": 0,
                        "delta": ANSWER,
                    },
                ),
                ("output_item.done", {"output_index": 0, "item": item}),
                ("completed", {"response": response}),
            ]:
                event = "response." + name
                emit(event, dict(type=event, **fields))
        else:
            for delta, finish in [
                ({"role": "assistant", "content": ANSWER}, None),
                ({}, "stop"),
            ]:
                emit(
                    None,
                    {
                        "id": "chatcmpl-fixture",
                        "object": "chat.completion.chunk",
                        "created": 1,
                        "model": model,
                        "choices": [
                            {"index": 0, "delta": delta, "finish_reason": finish}
                        ],
                    },
                )
            self.wfile.write(b"data: [DONE]\n\n")


def guest_roundtrip(navid, env, cwd, call, project, server):
    """The test supervisor dispatches a fixed, reviewed program. No generated code."""
    import uuid

    # The isolated Station must never administer a VM. The host test process
    # runs the packaged VM CLI separately, with its own empty home.
    blocked = subprocess.run(
        [navid, "vm", "doctor"],
        env=env,
        cwd=cwd,
        check=False,
        capture_output=True,
        text=True,
        timeout=10,
    )
    assert blocked.returncode != 0 and "unavailable inside a sandbox" in blocked.stderr
    host = tempfile.TemporaryDirectory()
    host_env = {"HOME": host.name, "LANG": "C.UTF-8", "PATH": os.environ["PATH"]}
    host_cli = os.environ.get("NAVI_TEST_HOST_CLI", navid)
    base = Path.home() / ".local/share/navi/mini"
    mini = Path(host.name) / ".local/share/navi/mini"
    mini.mkdir(mode=0o700, parents=True)
    for part in ("vmlinuz", "base.cpio", "runtime"):
        if (base / part).exists():
            (mini / part).symlink_to(base / part)

    def vm(*args, payload=""):
        proc = subprocess.run(
            [host_cli, "vm", *args],
            cwd=host.name,
            env=host_env,
            input=payload,
            capture_output=True,
            text=True,
            timeout=100,
            check=True,
        )
        return json.loads(proc.stdout)

    if not vm("doctor")["mini"]["ready"]:
        raise RuntimeError("Mini runtime is unavailable")
    key = uuid.uuid4().hex
    source = f"import os\nassert os.getuid()==65534\nprint('receipt-{key}',os.uname().release)"
    task = vm("enqueue", "--kind", "python", payload=source)["id"]
    assert vm("queue", "--task", task)["state"] == "queued"
    result = vm("mini", "--task", task, "--confirm")
    assert result["exit"] == 0 and result["assignment"]["state"] == "completed"
    assert result["notice"]["action"] == "template_notice"
    assert Path(result["artifact"]).is_file()
    assert result["output"].strip() == f"receipt-{key} " + result["kernel"]
    assert vm("list")[result["generation"]][0]["state"] == "completed"
    assert key not in json.dumps(server.last_messages)
    answer = call(
        "command",
        project_id=project["id"],
        harness="pi",
        text="Please acknowledge this verified guest receipt for task "
        + task
        + " "
        + result["output"].strip(),
    )["reply"]
    assert answer["source"] == "pi-rpc" and answer["text"].strip() == ANSWER
    assert any(
        m.get("role") == "user"
        and task in str(m)
        and result["output"].strip() in str(m)
        for m in server.last_messages
    )
    assert not call("status")["busy"] and vm("usage")["attempts"] == 0
    host.cleanup()
    print(
        "PASS test-supervised Station to Mini to Station, unique receipt reached Pi, idle, no planner calls",
        flush=True,
    )


def station_pi(navid, env, cwd, exe, model, guest_server=None):
    import socket
    import time

    runtime = cwd.parent / "runtime"
    fake = Path(__file__).resolve().parents[2] / "crates/navi-vm/tests/fake_agent.py"
    if any(ch.isspace() for ch in str(fake)):
        raise ValueError("The Station ACP command requires a path without spaces")
    env = dict(
        env,
        NAVI_RUNTIME_DIR=str(runtime),
        NAVI_DATA_DIR=str(cwd.parent / "station"),
        NAVI_ISOLATED="1",
        NAVI_ACP_CMD_CLAUDE=f"python3 {fake}",
        NAVI_PI_MODEL=model,
        NAVI_PI_EXECUTABLE=exe,
        NAVI_APP_DIR=str(Path(__file__).resolve().parents[2] / "apps/navi"),
    )

    def call(op, **params):
        with socket.socket(socket.AF_UNIX) as s:
            s.settimeout(45)
            s.connect(str(runtime / "station.sock"))
            s.sendall((json.dumps({"op": op, "params": params}) + "\n").encode())
            result = json.loads(s.makefile("rb").readline())
            assert result["ok"], result.get("error")
            return result["result"]

    with subprocess.Popen(
        [navid, "serve"],
        cwd=cwd,
        env=env,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    ) as proc:
        try:
            for _ in range(150):
                try:
                    call("ping")
                    break
                except (FileNotFoundError, ConnectionRefusedError):
                    time.sleep(0.03)
            project = call("project_add", name="Fixture", path=str(cwd))["project"]
            reply = call(
                "command",
                project_id=project["id"],
                text="Please reply with NAVI_LOOPBACK_OK",
                harness="pi",
            )["reply"]
            assert reply["source"] == "pi-rpc" and reply["text"].strip() == ANSWER, (
                reply["source"],
                len(reply["text"]),
            )
            assert not call("status")["busy"]
            print("PASS Pi station RPC and idle state")
            if guest_server is not None:
                guest_roundtrip(navid, env, cwd, call, project, guest_server)
            reply = call(
                "command",
                project_id=project["id"],
                text="Reply with the test result",
                harness="claude",
            )["reply"]
            assert (
                reply["source"] == "acp:claude"
                and reply["text"].strip() == "Navi test result"
            )
            assert not call("status")["busy"]
            print("PASS Claude route with simulated ACP agent")
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=4)
            except subprocess.TimeoutExpired:
                proc.kill()


def check(client, navid):
    with_mini = client == "pi-mini"
    if with_mini:
        client = "pi"
    exe = shutil.which(client)
    if not exe:
        raise FileNotFoundError(client)
    with (
        tempfile.TemporaryDirectory() as tmp,
        ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server,
    ):
        server.seen = []
        threading.Thread(target=server.serve_forever, daemon=True).start()
        base = "http://127.0.0.1:" + str(server.server_port) + "/v1"
        root = Path(tmp)
        cwd = root / "project"
        cwd.mkdir()
        cfg = root / "client"
        cfg.mkdir(mode=0o700)
        env = {
            "PATH": os.environ["PATH"],
            "HOME": tmp,
            "LANG": "C.UTF-8",
            "NO_PROXY": "127.0.0.1,localhost",
            "XDG_CONFIG_HOME": str(root / "config"),
            "XDG_DATA_HOME": str(root / "data"),
            "XDG_CACHE_HOME": str(root / "cache"),
        }
        model = "offline/fake"
        if client == "codex":
            env.update(CODEX_HOME=str(cfg), CODEX_DISABLE_UPDATE_CHECK="1")
            model = "navi-local"
            (cfg / "config.toml").write_text(f'''model_provider="offline"
model="navi-local"
check_for_update_on_startup=false
[model_providers.offline]
name="Local"
base_url="{base}"
wire_api="responses"
requires_openai_auth=false
''')
        if client == "opencode":
            env.update(
                OPENCODE_DISABLE_AUTOUPDATE="true",
                OPENCODE_DISABLE_MODELS_FETCH="true",
                OPENCODE_DISABLE_DEFAULT_PLUGINS="true",
                OPENCODE_CONFIG_CONTENT=json.dumps(
                    {
                        "enabled_providers": ["offline"],
                        "model": model,
                        "small_model": model,
                        "permission": {"*": "deny"},
                        "provider": {
                            "offline": {
                                "npm": "@ai-sdk/openai-compatible",
                                "name": "offline",
                                "options": {"baseURL": base, "apiKey": "dummy"},
                                "models": {"fake": {"name": "Fake"}},
                            }
                        },
                    }
                ),
            )
        if client == "pi":
            env.update(PI_CODING_AGENT_DIR=str(cfg), PI_OFFLINE="1")
            version = subprocess.run([exe, "--version"], env=env, cwd=cwd, timeout=10,
                                     capture_output=True, text=True, check=True)
            if version.stdout.strip() == "0.87.1":
                env["NAVI_PI_CLI"] = "0.87.1"
            (cfg / "models.json").write_text(
                json.dumps(
                    {
                        "providers": {
                            "offline": {
                                "baseUrl": base,
                                "api": "openai-completions",
                                "apiKey": "dummy",
                                "models": [
                                    {
                                        "id": "fake",
                                        "name": "Local fixture",
                                        "reasoning": False,
                                        "input": ["text"],
                                        "contextWindow": 32000,
                                        "maxTokens": 1024,
                                        "cost": {
                                            "input": 0,
                                            "output": 0,
                                            "cacheRead": 0,
                                            "cacheWrite": 0,
                                        },
                                    }
                                ],
                            }
                        }
                    }
                )
            )
        try:
            if client == "pi":
                p = subprocess.run(
                    [
                        navid,
                        "worker",
                        "pi-rpc",
                        "--executable",
                        exe,
                        "--cwd",
                        str(cwd),
                        "--model",
                        model,
                        "--prompt",
                        "Reply with NAVI_LOOPBACK_OK",
                    ],
                    env=env,
                    cwd=cwd,
                    text=True,
                    capture_output=True,
                    check=False,
                    timeout=45,
                )
                assert p.returncode == 0, p.stderr[-400:]
                reply = json.loads(p.stdout.splitlines()[-1])["text"]
                assert server.seen
                before = len(server.seen)
                station_pi(navid, env, cwd, exe, model, server if with_mini else None)
                assert len(server.seen) > before
            else:
                from unittest.mock import patch

                with patch.dict(os.environ, env, clear=True):
                    reply = asyncio.run(
                        run(
                            client,
                            model,
                            "Reply with NAVI_LOOPBACK_OK",
                            str(cwd),
                            timeout=45,
                        )
                    )
            assert reply.strip() == ANSWER and server.seen, (client, len(reply))
            print("PASS", client, "synthetic model", server.seen, flush=True)
        finally:
            print("requests", client, server.seen, flush=True)
            server.shutdown()


if __name__ == "__main__":
    for client in sys.argv[2:]:
        check(client, str(Path(sys.argv[1]).resolve()))
