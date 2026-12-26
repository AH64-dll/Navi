#!/usr/bin/python3 -I
"""PID 1 inside the disposable Linux guest only."""

import os
import sys

if os.getpid() != 1 or os.getuid() != 0 or not os.path.isfile("/navi-request"):
    sys.exit("guest only")
import ctypes
import json
import resource
import subprocess

libc = ctypes.CDLL(None)


def restrict():
    os.setgroups([])
    os.setgid(65534)
    os.setuid(65534)
    for key, n in [
        (resource.RLIMIT_CPU, 15),
        (resource.RLIMIT_AS, 128 * 1024 * 1024),
        (resource.RLIMIT_FSIZE, 32768),
        (resource.RLIMIT_NPROC, 16),
        (resource.RLIMIT_NOFILE, 48),
        (resource.RLIMIT_CORE, 0),
    ]:
        resource.setrlimit(key, (n, n))
    if libc.prctl(38, 1, 0, 0, 0) != 0:
        os._exit(126)


try:
    with open("/navi-request") as f:
        request = json.load(f)
    os.unlink("/navi-request")
    with open("/program.py", "x", encoding="utf-8") as p:
        p.write(request["goal"])
    os.chmod("/program.py", 0o444)
    with open("/result", "w+b") as result:
        proc = subprocess.Popen(
            ["/usr/bin/python3", "-I", "-B", "/program.py"],
            preexec_fn=restrict,
            stdin=subprocess.DEVNULL,
            stdout=result,
            stderr=subprocess.STDOUT,
            env={"LANG": "C.UTF-8", "HOME": "/tmp", "PATH": "/usr/bin"},
            cwd="/tmp",
            start_new_session=True,
        )
        try:
            code = proc.wait(timeout=22)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
            code = 124
        result.seek(0)
        output = result.read(32768).decode("utf-8", "replace")
    reply = {
        "id": request["id"],
        "generation": request["generation"],
        "exit": code,
        "output": output,
        "kernel": os.uname().release,
    }
    print(
        "NAVI_REPLY " + json.dumps(reply, ensure_ascii=True, separators=(",", ":")),
        flush=True,
    )
except BaseException as exc:
    print("NAVI_ERROR " + type(exc).__name__ + " " + str(exc)[:180], flush=True)
finally:
    libc.reboot(0x4321FEDC)
    while True:
        os.pause()
