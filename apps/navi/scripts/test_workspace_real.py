"""Optional POSITIVE integration gate; exit 77 means missing capability, never a pass."""

import json
import os
from pathlib import Path
import shutil
import sys
import tempfile
import time

import workspace as w

if __name__ == "__main__":
    pre = w.probe()
    if not pre["ready"]:
        print(json.dumps({"status": "not_run", "reason": pre["reason"]}))
        sys.exit(77)
    if not w.prog("firefox", "firefox-esr"):
        print('{"status":"not_run","reason":"Native Firefox missing"}')
        sys.exit(77)
    binary = Path(
        os.environ.get("NAVI_TEST_BINARY", Path.home() / ".local/share/navi/bin/navid")
    ).resolve()
    if not binary.is_file():
        print('{"status":"not_run","reason":"Compiled Navi station missing"}')
        sys.exit(77)

    def rpc(name, op, params=None):
        r = w.main(["rpc", name, json.dumps({"op": op, "params": params or {}})])
        assert r["ok"], r
        return r["result"]

    def stop(name):
        w.main(["stop", name])
        for _ in range(80):
            if not w.main(["status", name])["ready"]:
                return
            time.sleep(0.05)
        raise RuntimeError("Private station failed to stop")

    with tempfile.TemporaryDirectory(prefix="navi-positive-workspace-") as home:
        os.environ.update(HOME=home, NAVI_TEST_BINARY=str(binary))
        cases = []
        try:
            for name in ("a", "b"):
                result = w.launch(name)
                assert result["ready"] and result["os_sandbox"]
                cases.append((name, result["runtime_dir"]))
            rpc(
                "a",
                "message_save",
                {
                    "id": "fixture-1",
                    "role": "user",
                    "parts": [{"text": "fictional hello"}],
                },
            )
            first = w.practice("a")
            assert not first["returning_fixture_user"] and first["verified"]
            stop("a")
            w.launch("a")
            assert "fictional hello" in json.dumps(rpc("a", "messages"))
            assert "fictional hello" not in json.dumps(rpc("b", "messages"))
            again = w.practice("a")
            other = w.practice("b")
            assert (
                again["returning_fixture_user"] and not other["returning_fixture_user"]
            )
            denied = w.main(["rpc", "a", json.dumps({"op": "create", "params": {}})])
            assert not denied["ok"]
            print(
                json.dumps(
                    {
                        "status": "passed",
                        "cold_ms": first["elapsed_ms"],
                        "reopened_ms": again["elapsed_ms"],
                        "separate_profile_ms": other["elapsed_ms"],
                        "verified": "test cookie after restart and isolated fresh profile",
                    }
                )
            )
        finally:
            for name, rt in cases:
                if w.main(["status", name])["ready"]:
                    stop(name)
                shutil.rmtree(rt, ignore_errors=True)
