"""Single-user, host-side GGUF completion for a reviewed text assignment."""

import fcntl
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
import time
import uuid
from contextlib import contextmanager

import assignments
import events
import gate
import monitor
import station

RUNTIME = (
    Path.home() / ".local/share/navi/runtime/llama-b11540/llama-b11540/llama-completion"
)
LOCK = Path.home() / ".local/share/navi/gpu.lock"


class InsufficientHeadroom(RuntimeError):
    """No assignment has been claimed. The caller can recheck later."""


@contextmanager
def exclusive():
    LOCK.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    with os.fdopen(
        os.open(LOCK, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600), "r+"
    ) as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as exc:
            raise RuntimeError("Another local GPU job is active") from exc
        yield lock


def device(model):
    if not model.is_file() or model.suffix.lower() != ".gguf":
        raise ValueError("Supply a trusted local GGUF file")
    with model.open("rb") as f:
        if f.read(4) != b"GGUF":
            raise ValueError("Expected GGUF")
    size = (model.stat().st_size + 1048575) // 1048576
    stats = monitor.sample()
    if stats["pressure"] or monitor.usable(stats) < size + 4096:
        raise InsufficientHeadroom("Insufficient host headroom")
    result = subprocess.run(
        [RUNTIME, "--list-devices"],
        capture_output=True,
        text=True,
        timeout=15,
        check=True,
    )
    candidates = re.findall(
        r"^\s*(Vulkan\d+): NVIDIA .*?\(\d+ MiB, (\d+) MiB free\)",
        result.stdout + result.stderr,
        re.M,
    )
    choices = [
        (int(free), name) for name, free in candidates if int(free) >= size + 1024
    ]
    if not choices:
        raise InsufficientHeadroom(
            "No NVIDIA Vulkan device with model size plus 1 GiB free"
        )
    return max(choices)[1]


def complete(root, model, gpu, prompt, lock):
    # Prompt is never part of the process arguments or a disk-backed cache.
    with os.fdopen(os.memfd_create("navi-prompt"), "w+b") as file:
        file.write(prompt.encode())
        file.seek(0)
        args = [
            RUNTIME,
            "--offline",
            "-m",
            model,
            "-f",
            f"/proc/self/fd/{file.fileno()}",
            "--no-escape",
            "--device",
            gpu,
            "-ngl",
            "12",
            "--split-mode",
            "none",
            "-c",
            "2048",
            "-t",
            str(min(3, monitor.cpu_count())),
            "-n",
            "128",
            "--no-display-prompt",
            "--no-conversation",
            "--no-warmup",
            "--temp",
            "0",
        ]
        env = {
            k: os.environ[k]
            for k in ("PATH", "HOME", "XDG_RUNTIME_DIR")
            if k in os.environ
        }
        with subprocess.Popen(
            args,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            pass_fds=(file.fileno(), lock.fileno()),
            start_new_session=True,
            env=env,
        ) as proc:
            deadline = time.monotonic() + 120
            try:
                while True:
                    gate.check_allowed(root, "local")
                    if time.monotonic() >= deadline:
                        raise RuntimeError("Local inference timeout")
                    try:
                        data, _ = proc.communicate(timeout=0.25)
                        break
                    except subprocess.TimeoutExpired:
                        continue
            finally:
                if proc.poll() is None:
                    try:
                        os.killpg(proc.pid, signal.SIGKILL)
                    except ProcessLookupError:
                        proc.kill()
                    proc.wait()
            if proc.returncode or not data.strip() or len(data) > 65536:
                raise RuntimeError(
                    "Local completion failed or exceeded the output limit"
                )
            return data.decode("utf-8")


def run(root, task, model, observe=None):
    with exclusive() as lock:
        gate.check_allowed(root, "local")
        row = assignments.recent(root, 1, task)
        if (
            row["kind"] != "text"
            or row["state"] != "queued"
            or len(row["goal"].encode()) > 1536
        ):
            raise ValueError("Expected queued text of at most 1536 bytes")
        gpu = device(model)
        gate.check_allowed(root, "local")
        session = root / uuid.uuid4().hex
        session.mkdir(mode=0o700)
        (session / "local").write_text(task)
        _, prompt = assignments.claim(root, task, session.name)
        started = time.monotonic()
        try:
            text = complete(root, model, gpu, prompt, lock)
            artifact = session / "completion.txt"
            with artifact.open("x") as out:
                out.write(text)
                out.flush()
                os.fsync(out.fileno())
        except BaseException:
            assignments.finish(root, task, "review")
            try:
                notification = station.notify(root, task)
                if notification and notification.get("pending"):
                    print(notification["retry"], file=sys.stderr)
            except (RuntimeError, ValueError, OSError):
                pass
            if observe is not None:
                try:
                    observe(
                        events.record(
                            task,
                            1,
                            "unknown_failure",
                            "local GPU job failed, inspect locally",
                        )
                    )
                except (RuntimeError, ValueError, OSError, subprocess.SubprocessError):
                    print(
                        "Local GPU job failed and its notice could not be recorded",
                        file=sys.stderr,
                    )
            raise
        result = assignments.finish(root, task, "completed")
        elapsed_ms = int((time.monotonic() - started) * 1000)
    reply = dict(
        assignment=result,
        backend="host-llama.cpp",
        device=gpu,
        artifact=str(artifact),
        elapsed_ms=elapsed_ms,
        station=station.notify(root, task),
    )
    if observe is not None:
        try:
            reply["notice"] = observe(
                events.record(task, 1, "verified_done", "local completion available")
            )
        except (RuntimeError, ValueError, OSError, subprocess.SubprocessError):
            reply["notice"] = {
                "action": "unavailable",
                "message": "Job completed. Check saved evidence before retrying.",
            }
    return reply


def recover(root, task):
    with exclusive():
        row = assignments.recent(root, 1, task)
        if row["state"] != "claimed" or not re.fullmatch(
            "[a-f0-9]{32}", row["generation"] or ""
        ):
            raise ValueError("No interrupted local job")
        if (root / row["generation"] / "local").read_text() != task:
            raise ValueError("Not a local GPU job")
        result = assignments.finish(root, task, "review")
    notification = station.notify(root, task)
    if notification:
        result["station"] = notification
    return result
