"""Optional real-runtime regression. Requires installed Pi, not credentials."""

import json
import os
import subprocess
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


def main():
    import argparse

    parser = argparse.ArgumentParser(
        description="Real Pi RPC against a loopback-only, zero-cost fixture. No external provider calls."
    )
    parser.add_argument(
        "--pi", required=True, help="Path to the actual installed Pi executable"
    )
    parser.add_argument(
        "--navid", required=True, help="Also verify Station using this built daemon"
    )
    args = parser.parse_args()
    requests = []
    fixture = {"status": 200, "hang": False}
    request_started = threading.Event()
    release_hang = threading.Event()

    class API(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            requests.append({"path": self.path, "body": body})
            request_started.set()
            if fixture["hang"]:
                release_hang.wait(timeout=10)
                return
            if fixture["status"] != 200:
                self.send_response(fixture["status"])
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(
                    json.dumps(
                        {
                            "error": {
                                "message": "loopback fixture failure",
                                "type": "rate_limit_error",
                                "code": "rate_limit_exceeded",
                            }
                        }
                    ).encode()
                )
                return
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.end_headers()
            for delta, finish in [
                ({"role": "assistant", "content": "actual Pi, local provider"}, None),
                ({}, "stop"),
            ]:
                item = {
                    "id": "local-test",
                    "object": "chat.completion.chunk",
                    "created": int(time.time()),
                    "model": "fake",
                    "choices": [{"index": 0, "delta": delta, "finish_reason": finish}],
                }
                self.wfile.write(("data: " + json.dumps(item) + "\n\n").encode())
                self.wfile.flush()
            self.wfile.write(
                (
                    "data: "
                    + json.dumps(
                        {
                            "id": "local-test",
                            "object": "chat.completion.chunk",
                            "created": int(time.time()),
                            "model": "fake",
                            "choices": [],
                            "usage": {
                                "prompt_tokens": 10,
                                "completion_tokens": 8,
                                "total_tokens": 18,
                            },
                        }
                    )
                    + "\n\n"
                ).encode()
            )
            self.wfile.write(b"data: [DONE]\n\n")
            self.wfile.flush()

    server = ThreadingHTTPServer(("127.0.0.1", 0), API)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    with tempfile.TemporaryDirectory() as root:
        root = Path(root)
        agent = root / "agent"
        agent.mkdir()
        project = root / "project"
        project.mkdir()
        model = {
            "providers": {
                "offline": {
                    "baseUrl": f"http://127.0.0.1:{server.server_port}/v1",
                    "api": "openai-completions",
                    "apiKey": "offline-test-only",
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
        (agent / "SYSTEM.md").write_text("UNEXPECTED_GLOBAL_SYSTEM_DISCOVERY")
        (agent / "APPEND_SYSTEM.md").write_text("UNEXPECTED_GLOBAL_APPEND_DISCOVERY")
        (project / "AGENTS.md").write_text("UNEXPECTED_PROJECT_CONTEXT_DISCOVERY")
        (agent / "models.json").write_text(json.dumps(model))
        os.environ["PI_CODING_AGENT_DIR"] = str(agent)
        executable = str(Path(args.pi).resolve())
        navid = str(
            Path(args.navid or os.environ["NAVI_TEST_BINARY"]).resolve(strict=True)
        )
        env = {
            "HOME": str(root),
            "PI_CODING_AGENT_DIR": str(agent),
            "PI_OFFLINE": "1",
            "PATH": os.environ["PATH"],
            "NAVI_PI_SESSION_DIR": str(root / "sessions"),
            "NAVI_PI_MANAGED": "1",
            "NAVI_PI_PROJECT_ID": "test",
        }
        version = subprocess.run(
            [executable, "--version"], cwd=project, env=env, timeout=10,
            capture_output=True, text=True, check=True,
        )
        if version.stdout.strip() == "0.87.1":
            env["NAVI_PI_CLI"] = "0.87.1"
        command = [
            navid,
            "worker",
            "pi-rpc",
            "--model",
            "offline/fake",
            "--cwd",
            str(project),
            "--executable",
            executable,
            "--prompt",
            "Reply with the local fixture result.",
        ]

        def invoke(mode):
            request_started.clear()
            args = command + ["--timeout-ms", "3500" if mode == "deadline" else "15000"]
            with subprocess.Popen(
                args,
                env=env,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                cwd=project,
                text=True,
            ) as proc:
                try:
                    assert request_started.wait(timeout=8), "No local Pi request"
                    if mode == "cancel":
                        proc.stdin.write('{"type":"cancel"}\n')
                        proc.stdin.flush()
                    proc.wait(timeout=6)
                    output = proc.stdout.read()
                    if mode == "ok":
                        assert proc.returncode == 0, proc.stderr.read()[-200:]
                        assert (
                            json.loads(output.splitlines()[-1])["text"]
                            == "actual Pi, local provider"
                        )
                    else:
                        assert proc.returncode != 0 and not any(
                            json.loads(l).get("type") == "done"
                            for l in output.splitlines()
                        ), mode
                        error = proc.stderr.read()
                        if mode in ("deadline", "cancel"):
                            assert (
                                "timed out" if mode == "deadline" else "cancelled"
                            ) in error, error
                finally:
                    if proc.poll() is None:
                        proc.kill()
                        proc.wait()

        for i in range(2):
            invoke("ok")
        assert len(requests) == 2, requests
        assert all(r["path"] == "/v1/chat/completions" for r in requests)
        assert all(not r["body"].get("tools") for r in requests)
        assert "You are Navi" in json.dumps(requests[0]["body"]["messages"])
        assert "UNEXPECTED_" not in json.dumps(requests)
        assert len(requests[1]["body"]["messages"]) > len(
            requests[0]["body"]["messages"]
        )
        assert any(
            m.get("role") == "assistant"
            and m.get("content") == "actual Pi, local provider"
            for m in requests[1]["body"]["messages"]
        )
        transcripts = list((root / "sessions").glob("*.jsonl"))
        assert len(transcripts) == 1 and transcripts[0].stat().st_mode & 0o777 == 0o600
        if args.navid:
            os.environ["NAVI_TEST_BINARY"] = str(Path(args.navid).resolve())
            os.environ["NAVI_PI_EXECUTABLE"] = executable
            os.environ["NAVI_PI_MODEL"] = "offline/fake"
            os.environ["NAVI_PI_SESSION_DIR"] = str(root / "station-sessions")
            from station_fixture import StationFixture

            case = StationFixture()
            case.worker_env = {
                key: os.environ[key]
                for key in (
                    "NAVI_PI_MODEL",
                    "NAVI_PI_EXECUTABLE",
                    "NAVI_PI_SESSION_DIR",
                    "PI_CODING_AGENT_DIR",
                )
            }
            case.worker_env.update(PATH=os.environ["PATH"], PI_OFFLINE="1")
            if "NAVI_PI_CLI" in env:
                case.worker_env["NAVI_PI_CLI"] = env["NAVI_PI_CLI"]
            case.setUp()
            try:
                note = root / "fixture.md"
                note.write_text("bounded attachment fixture", encoding="utf-8")
                for _ in range(2):
                    response = case.call(
                        "command",
                        {
                            "text": "what is two plus two",
                            "harness": "pi",
                            "attachments": [{"path": str(note)}],
                        },
                        timeout=30,
                    )
                    assert response["ok"], response
                    answer = response["result"]["reply"]
                    assert answer["text"] == "actual Pi, local provider", answer
                    assert answer["source"] == "pi-rpc" and answer["turn"].startswith(
                        "turn-"
                    ), answer
                    assert (
                        answer["finish"] == "stop" and answer["truncated"] is False
                    ), answer
                    assert answer["actual_model"] == {
                        "providerID": "offline",
                        "id": "fake",
                    }, answer
                    assert (
                        answer["usage"]["tokens"]["input"] == 10
                        and answer["usage"]["tokens"]["output"] == 8
                    ), answer
                    assert "cost" not in answer["usage"], answer
                assert not case.posts("/prompt"), "Unexpected OpenCode fallback"
                assert not case.call("status")["result"]["busy"]
                fixture["hang"] = True
                request_started.clear()
                result = {}

                def station_prompt():
                    result["response"] = case.call(
                        "command",
                        {"text": "what is two plus two", "harness": "pi"},
                        timeout=10,
                    )

                pending = threading.Thread(target=station_prompt)
                pending.start()
                assert request_started.wait(timeout=5), (
                    "Station never reached actual Pi provider"
                )
                assert case.call("cancel")["ok"]
                pending.join(timeout=5)
                assert not pending.is_alive(), "Station did not finish cancellation"
                assert result["response"]["result"]["reply"]["stopped"], result
                assert not case.call("status")["result"]["busy"]
                assert not case.posts("/prompt")
                fixture["hang"] = False
                release_hang.set()
                release_hang.clear()
            finally:
                case.doCleanups()
            assert len(requests) == 5, requests
            assert "bounded attachment fixture" in json.dumps(
                requests[2]["body"]["messages"]
            )
            assert len(requests[3]["body"]["messages"]) > len(
                requests[2]["body"]["messages"]
            )
            assert all(not r["body"].get("tools") for r in requests)
            print(
                "Actual Station daemon + actual Pi round trip, session reuse and hung-provider cancellation passed",
                flush=True,
            )
        success_count = len(requests)
        fixture["status"] = 429
        started = time.monotonic()
        invoke("error")
        assert len(requests) == success_count + 1, "unexpected retry"
        assert time.monotonic() - started < 6
        print("PASS real Pi 429 without retry")
        fixture.update(status=200, hang=True)
        for mode in ("deadline", "cancel"):
            invoke(mode)
            print("PASS hung local request", mode)
        release_hang.set()
    server.shutdown()
    server.server_close()


if __name__ == "__main__":
    main()
