"""Run software guests under disposable Navi state. No provider or network required."""

import json
import os
import subprocess
import sys
import tempfile
import time
import uuid
from contextlib import contextmanager
from pathlib import Path

exe = Path(sys.argv[1]).resolve(strict=True)
base = Path.home() / ".local/share/navi/mini"


@contextmanager
def isolated():
    with tempfile.TemporaryDirectory(prefix="navi-mini-e2e-") as tmp:
        home = Path(tmp)
        runtime = home / ".local/share/navi/mini"
        runtime.mkdir(mode=0o700, parents=True)
        for name in ("runtime", "vmlinuz", "base.cpio"):
            if (base / name).exists():
                (runtime / name).symlink_to(base / name)
        env = {"HOME": tmp, "PATH": os.environ["PATH"], "LANG": "C.UTF-8"}

        def cli(*args, payload="", ok=True):
            p = subprocess.run(
                [exe, "vm", *args],
                cwd=tmp,
                input=payload,
                text=True,
                capture_output=True,
                check=False,
                timeout=100,
                env=env,
            )
            if ok:
                assert p.returncode == 0, (args, p.stderr)
                return json.loads(p.stdout)
            assert p.returncode != 0, args
            return p.stderr

        yield home, runtime, env, cli


with isolated() as (home, runtime, env, cli):
    if not cli("doctor")["mini"]["ready"]:
        sys.exit(77)
    token = uuid.uuid4().hex
    (home / "sentinel").write_text(token)
    env["NAVI_QA_SENTINEL"] = token
    source = f"""
import os,socket,json
assert os.getuid()==65534 and os.getgid()==65534
assert not os.path.exists({str(home / "sentinel")!r})
assert 'NAVI_QA_SENTINEL' not in os.environ
assert not os.path.exists('/navi-request')
assert not os.path.exists('/tmp/previous')
open('/tmp/previous','w').write('one guest')
try:
    socket.create_connection(('192.0.2.1',443),timeout=1)
except OSError:pass
else:raise AssertionError('unexpected connectivity')
print(json.dumps(dict(kernel=os.uname().release,uid=os.getuid())))
"""

    def enqueue(code):
        return cli("enqueue", "--kind", "python", payload=code)["id"]

    task = enqueue(source)
    assert cli("pause")["paused"]
    assert "paused" in cli("mini", "--task", task, "--confirm", ok=False)
    assert not cli("resume")["paused"]
    assert cli("queue", "--task", task)["state"] == "queued"
    response = cli("mini", "--task", task, "--confirm")
    assert response["exit"] == 0, response
    assert json.loads(response["output"])["uid"] == 65534
    assert response["assignment"]["state"] == "completed"
    assert response["notice"]["action"] == "template_notice"
    assert Path(response["artifact"]).is_file()
    assert "not queued" in cli("mini", "--task", task, "--confirm", ok=False)
    jobs = cli("list")[response["generation"]]
    assert [i["to"] for i in jobs[0]["history"]] == [
        "queued",
        "starting",
        "running",
        "verifying",
        "completed",
    ]
    print(
        "PASS Mini guest, UID, host file and environment separation, offline, pause, queue, duplicate, ledger, artifact, notice",
        response["kernel"],
        response["elapsed_ms"],
        flush=True,
    )
    failed = enqueue(
        "import os\nassert not os.path.exists('/tmp/previous')\nraise SystemExit(17)"
    )
    reply = cli("mini", "--task", failed, "--confirm")
    assert reply["exit"] == 17 and reply["assignment"]["state"] == "review", reply
    assert cli("list")[reply["generation"]][0]["state"] == "failed"
    assert cli("inbox")[0]["kind"] == "unknown_failure"
    print(
        "PASS clean second boot, nonzero exit, failed ledger, manual review", flush=True
    )
    job = enqueue("import time; time.sleep(20)")
    p = subprocess.Popen(
        [exe, "vm", "mini", "--task", job, "--confirm"],
        cwd=home,
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    try:
        until = time.monotonic() + 20
        while not (runtime / "active").exists() and time.monotonic() < until:
            time.sleep(0.1)
        assert cli("stop-mini")["stop_requested"]
        out, err = p.communicate(timeout=25)
        assert p.returncode != 0 and b"Mini stopped" in err, err
    finally:
        if p.poll() is None:
            p.kill()
            p.wait()
    cli("recover-mini")
    assert not (runtime / "active").exists()
    assert cli("queue", "--task", job)["state"] == "review"
    assert cli("usage")["attempts"] == 0
    print("PASS stop, recovery, no planner calls", flush=True)
