import json

_ACTIONS = {"ask", "suggest_fixture", "summarize", "escalate"}


def parse_decision(text: str) -> dict:
    def hook(pairs):
        keys = [k for k, _ in pairs]
        if len(keys) != len(set(keys)):
            raise ValueError("duplicate key")
        return dict(pairs)

    try:
        obj = json.loads(text, object_pairs_hook=hook)
    except (ValueError, TypeError) as e:
        raise ValueError("invalid JSON") from e
    if not isinstance(obj, dict) or set(obj) != {"action", "message"}:
        raise ValueError("invalid shape")
    action, message = obj["action"], obj["message"]
    if not isinstance(action, str) or action not in _ACTIONS:
        raise ValueError("invalid action")
    if not isinstance(message, str) or not message.strip() or len(message) > 800:
        raise ValueError("invalid message")
    if any(ord(c) < 32 or 127 <= ord(c) <= 159 for c in message):
        raise ValueError("control character")
    return {"action": action, "message": message}


def plan(request, timeout=240):
    """One opt-in OpenCode Go call with no working tree or host tools."""
    import os
    import shutil
    import signal
    import subprocess
    import tempfile
    from pathlib import Path

    binary = shutil.which("opencode")
    if not binary:
        raise FileNotFoundError("opencode")
    model = "opencode-go/deepseek-v4.1-flash"
    with tempfile.TemporaryDirectory() as cwd:
        root = Path(cwd)
        env = dict(
            HOME=cwd,
            PATH=os.environ["PATH"],
            XDG_DATA_HOME=str(root / "data"),
            OPENCODE_DISABLE_AUTOUPDATE="true",
            OPENCODE_DISABLE_PROJECT_CONFIG="true",
        )
        env.update(
            {
                k: v
                for k, v in os.environ.items()
                if k.lower()
                in {"http_proxy", "https_proxy", "no_proxy", "ssl_cert_file"}
            }
        )
        profile = (
            Path.home() / ".local/share/navi-opencode-profile/data/opencode/auth.json"
        )
        from profile_status import profile_status

        if not profile_status()["opencode_go_auth_file"]["owner_only_permissions"]:
            raise PermissionError("Private OpenCode Go profile required")
        # Keep the provider's auth file outside the ephemeral session directory.
        folder = root / "data/opencode"
        folder.mkdir(parents=True, mode=0o700)
        (folder / "auth.json").symlink_to(profile)
        env["OPENCODE_CONFIG_CONTENT"] = json.dumps(
            {
                "model": model,
                "small_model": model,
                "enabled_providers": ["opencode-go"],
                "provider": {"opencode-go": {"whitelist": ["deepseek-v4.1-flash"]}},
                "permission": {"*": "deny"},
                "share": "disabled",
                "agent": {
                    "planner": {
                        "mode": "primary",
                        "permission": {"*": "deny"},
                        "prompt": request["system"],
                    }
                },
            }
        )
        p = subprocess.Popen(
            [
                binary,
                "run",
                "--pure",
                "--format",
                "json",
                "--agent",
                "planner",
                "--variant",
                "max",
                "--model",
                model,
            ],
            env=env,
            cwd=cwd,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
        try:
            out, _ = p.communicate(request["user"].encode(), timeout=timeout)
        except subprocess.TimeoutExpired:
            try:
                os.killpg(p.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            p.wait()
            raise TimeoutError("Planner timeout")
        if p.returncode or len(out) > 1048576:
            raise ValueError("Planner unavailable")
        events = [json.loads(line) for line in out.splitlines()]
        if any(e["type"] in ("error", "tool_use") for e in events):
            raise ValueError("Planner refused")
        finishes = [e["part"] for e in events if e["type"] == "step_finish"]
        if len(finishes) != 1 or finishes[0]["reason"] != "stop":
            raise ValueError("Incomplete plan")
        return {
            "decision": parse_decision(
                "".join(e["part"]["text"] for e in events if e["type"] == "text")
            ),
            "reported_cost": finishes[0].get("cost"),
            "usage": finishes[0].get("tokens"),
        }
