"""Small GTK client for the Rust daemon's newline-delimited local RPC protocol."""
import json
import os
from pathlib import Path
import socket

COMMAND_TIMEOUT = 1830
MAX_BYTES = 4 * 1024 * 1024


def local_paths(env):
    if env.get("NAVI_ISOLATED") == "1" and not all(env.get(k) for k in ("NAVI_DATA_DIR", "NAVI_RUNTIME_DIR")):
        raise RuntimeError("Isolated station needs explicit private data and runtime directories")
    base = Path(env.get("XDG_RUNTIME_DIR") or f"/tmp/navi-{os.geteuid()}")
    return (Path(env.get("NAVI_DATA_DIR") or Path(env["HOME"]) / ".local/share/navi"),
            Path(env.get("NAVI_RUNTIME_DIR") or base / "navi-station"))


DATA, RUNTIME = local_paths(os.environ)


def rpc(op, params=None, timeout=90):
    """Return the daemon result, never treating a rejected operation as success."""
    payload = (json.dumps({"op": op, "params": {} if params is None else params},
                          ensure_ascii=False, separators=(",", ":"))+"\n").encode()
    if len(payload) > MAX_BYTES:
        raise ValueError("Station request is too large")
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as conn:
        conn.settimeout(timeout)
        conn.connect(str(RUNTIME / "station.sock"))
        conn.sendall(payload)
        with conn.makefile("rb") as stream:
            line = stream.readline(MAX_BYTES+1)
    if len(line) > MAX_BYTES or not line.endswith(b"\n"):
        raise ValueError("Station returned an oversized or incomplete reply")
    reply = json.loads(line)
    if not isinstance(reply, dict) or reply.get("ok") is not True or "result" not in reply:
        detail = reply.get("error") if isinstance(reply, dict) else None
        raise RuntimeError(detail if isinstance(detail,str) else "Station rejected the request")
    return reply["result"]
