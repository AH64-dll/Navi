"""Offline check for the Online invite host, using a stand-in tunnel executable.

The helper emits example readiness lines and records the real local relay origin.
No DNS, Cloudflare, system settings, public connections or real profiles are used.
"""
import base64
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request

HELPER = r"""#!/usr/bin/python3
import os, pathlib, signal, sys
assert sys.argv[1:-1] == ["tunnel", "--no-autoupdate", "--protocol", "http2", "--url"]
assert sys.argv[-1].startswith("http://127.0.0.1:")
assert "NAVI_API_KEY" not in os.environ
file = pathlib.Path(__file__).with_name("endpoint")
print("INF | https://navi-test-fixture.trycloudflare.com |", file=sys.stderr, flush=True)
if not file.exists():
    file.touch()
    sys.exit(1)
file.write_text(sys.argv[-1])
print("INF Registered tunnel connection connIndex=0", file=sys.stderr, flush=True)
signal.pause()
"""


def run(binary, root):
    for name in ("anu-bot", "navid"):
        shutil.copy2(binary.with_name(name), root / name)
    (root / "cloudflared").write_text(HELPER)
    (root / "cloudflared").chmod(0o700)
    data = root / "profile"
    env = dict(HOME=str(root), PATH="/usr/bin:/bin", NAVI_API_KEY="private-fixture-only")
    child = subprocess.Popen([root / "navid", "connect", "--port", "0", "--no-open",
                              "--data-dir", data], env=env, cwd=root, stdout=subprocess.DEVNULL)
    try:
        for _ in range(300):
            assert child.poll() is None
            if (data / "runtime.state").exists():
                break
            time.sleep(.05)
        profile = json.loads((data / "runtime.state").read_text())
        base = "http://127.0.0.1:" + str(profile["port"]) + "/api/peers"
        local = urllib.request.build_opener(urllib.request.ProxyHandler({}))

        def call(path, body=None, method=None):
            headers = {"Content-Type": "application/json"}
            if path.startswith(base):
                headers["X-CSRF-Token"] = profile["csrf_token"]
            raw = None if body is None else json.dumps(body).encode()
            req = urllib.request.Request(path, data=raw, headers=headers, method=method)
            with local.open(req, timeout=10) as response:
                return json.load(response)

        args = {"online": True, "label": "Friend"}
        try:
            call(base + "/invite", args)
            raise AssertionError("A URL alone cannot signal readiness")
        except urllib.error.HTTPError as error:
            assert error.code == 502
        assert call(base)["peers"] == []
        invite = call(base + "/invite", args)
        code = invite["invite_code"]
        assert code.startswith("ac1_")
        bundle = json.loads(base64.urlsafe_b64decode(code[4:] + "==="))
        assert bundle["hub_url"] == "https://navi-test-fixture.trycloudflare.com"
        relay = (root / "endpoint").read_text()
        assert relay.startswith("http://127.0.0.1:") and not base.startswith(relay + "/")
        try:
            call(relay + "/api/bootstrap")
            raise AssertionError("Private bootstrap route exposed on relay")
        except urllib.error.HTTPError as error:
            assert error.code == 404
        assert call(relay + "/api/pair/exchange", {"token": bundle["token"]})
        assert call(base + "/" + invite["peer_id"], method="DELETE")["ok"]
        for _ in range(100):
            try:
                with local.open(relay + "/health", timeout=1):
                    pass
            except urllib.error.HTTPError:
                raise
            except (urllib.error.URLError, ConnectionError):
                break
            time.sleep(.05)
        else:
            raise AssertionError("Relay stayed open after revoke")
        print("PASS simulated tunnel startup failure, readiness, isolated relay, real guest exchange and teardown")
    finally:
        if child.poll() is None:
            child.terminate()
            child.wait(10)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as td:
        run(Path(sys.argv[1]).resolve(strict=True), Path(td))
