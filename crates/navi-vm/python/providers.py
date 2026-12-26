import asyncio
import json
import os
import signal
import sys
import tempfile


class RPC:
    def __init__(self, proc, on_chunk=None):
        self.proc = proc
        self.on_chunk = on_chunk
        self._id = 0
        self.session = self.thread = self.turn = None
        self.done = False
        self._streamed_deltas = False
        self.text = ""

    def _append(self, chunk):
        if not chunk:
            return
        self.text += chunk
        if len(self.text.encode()) > 65536:
            raise ValueError("text too long")
        if self.on_chunk:
            self.on_chunk(chunk)

    async def call(self, method, params=None):
        self._id += 1
        rid = self._id
        line = (
            json.dumps(
                {"jsonrpc": "2.0", "id": rid, "method": method, "params": params}
            )
            + "\n"
        )
        self.proc.stdin.write(line.encode())
        await self.proc.stdin.drain()
        while True:
            line = await self.proc.stdout.readline()
            if not line:
                raise EOFError("connection closed")
            msg = json.loads(line)
            if "method" not in msg and msg.get("id") == rid:
                if "error" in msg:
                    raise RuntimeError("provider rejected request")
                return msg.get("result")
            await self.handle(msg)

    async def notify(self, method, params=None):
        line = json.dumps({"jsonrpc": "2.0", "method": method, "params": params}) + "\n"
        self.proc.stdin.write(line.encode())
        await self.proc.stdin.drain()

    async def handle(self, msg):
        if "id" in msg and "method" in msg:
            await self.send(
                {
                    "jsonrpc": "2.0",
                    "id": msg["id"],
                    "error": {"code": -32601, "message": "Method not found"},
                }
            )
            return
        method, params = msg.get("method"), msg.get("params") or {}
        if (
            method == "session/update"
            and self.session
            and params.get("sessionId") == self.session
        ):
            update = params.get("update") or {}
            if update.get("sessionUpdate") == "agent_message_chunk":
                content = update.get("content") or {}
                if content.get("type") == "text":
                    self._append(content.get("text", ""))
        elif (
            method == "item/agentMessage/delta"
            and self.turn
            and params.get("turnId") == self.turn
        ):
            delta = params.get("delta") or ""
            if delta:
                self._streamed_deltas = True
                self._append(delta)
        elif (
            method == "item/completed"
            and self.turn
            and params.get("turnId") == self.turn
        ):
            item = params.get("item") or {}
            if item.get("type") == "agentMessage" and not self._streamed_deltas:
                self._append(item.get("text", ""))
        elif (
            method == "turn/completed"
            and self.turn
            and params.get("turn", {}).get("id") == self.turn
        ):
            turn = params.get("turn") or {}
            if turn.get("status") != "completed":
                raise RuntimeError(f"turn failed: {turn.get('status')}")
            self.done = True

        if len(self.text.encode()) > 65536:
            raise ValueError("text too long")

    async def send(self, data):
        self.proc.stdin.write((json.dumps(data) + "\n").encode())
        await self.proc.stdin.drain()

    async def finished(self, turn):
        self.turn = turn
        while not self.done:
            line = await self.proc.stdout.readline()
            if not line:
                raise EOFError("connection closed")
            await self.handle(json.loads(line))


async def acp(rpc, model, prompt, cwd):
    init = await rpc.call(
        "initialize", {"protocolVersion": 1, "clientCapabilities": {}}
    )
    s = await rpc.call("session/new", {"cwd": cwd, "mcpServers": []})
    sid = s["sessionId"]
    rpc.session = sid
    # Current ACP clients use configOptions instead of the older models extension.
    config = next(
        (
            item
            for item in s.get("configOptions") or []
            if item.get("category") == "model" or item.get("id") == "model"
        ),
        None,
    )
    if config is not None:
        choices = set()
        for option in config.get("options", []):
            for choice in option.get("options", [option]):
                choices.add(choice.get("value"))
        if model not in choices:
            raise ValueError("requested model unavailable")
        if config.get("currentValue") != model:
            selected = await rpc.call(
                "session/set_config_option",
                {"sessionId": sid, "configId": config["id"], "value": model},
            )
            if not any(
                c.get("id") == config["id"] and c.get("currentValue") == model
                for c in selected.get("configOptions", [])
            ):
                raise ValueError("unconfirmed model selection")
    else:
        models = s.get("models") or init.get("models") or {}
        avail = models.get("availableModels") or models.get("available") or []
        ids = [
            x if isinstance(x, str) else (x.get("modelId") or x.get("id"))
            for x in avail
        ]
        if model not in ids:
            raise ValueError("requested model unavailable")
        await rpc.call("session/set_model", {"sessionId": sid, "modelId": model})
    r = await rpc.call(
        "session/prompt",
        {
            "sessionId": sid,
            "prompt": [{"type": "text", "text": prompt}],
        },
    )
    if r.get("stopReason") != "end_turn":
        raise ValueError("turn incomplete")
    return r


async def codex(rpc, model, prompt, cwd):
    """Run one read-only Codex turn and return the completion event for it."""
    await rpc.call(
        "initialize",
        {
            "clientInfo": {"name": "navi", "title": "Navi", "version": "1.0.0"},
        },
    )
    await rpc.notify("initialized", {})
    thread = await rpc.call(
        "thread/start",
        {
            "model": model,
            "cwd": cwd,
            "approvalPolicy": "never",
            "sandbox": "read-only",
        },
    )
    if thread.get("model") != model:
        raise ValueError("unexpected model")
    thread_id = thread["thread"]["id"]
    rpc.thread = thread_id
    turn = await rpc.call(
        "turn/start",
        {
            "threadId": thread_id,
            "input": [{"type": "text", "text": prompt}],
        },
    )
    turn_id = turn["turn"]["id"]
    rpc.turn = turn_id
    return await rpc.finished(turn_id)


async def cancel(rpc, provider):
    """Send a protocol-level cancellation notice when a session or turn is active."""
    try:
        if provider == "opencode" and rpc.session:
            await rpc.notify("session/cancel", {"sessionId": rpc.session})
            return True
        if provider == "codex" and rpc.thread and rpc.turn:
            await rpc.notify(
                "turn/interrupt",
                {"threadId": rpc.thread, "turnId": rpc.turn},
            )
            return True
    except (BrokenPipeError, ConnectionResetError, OSError):
        return False
    return False


async def run(
    provider,
    model,
    prompt,
    cwd,
    timeout=90,
    *,
    test_cmd=None,
    on_chunk=None,
    cancel_event=None,
    cancel_grace=1.0,
):
    method, command = {
        "codex": (codex, ["codex", "app-server"]),
        "opencode": (acp, ["opencode", "acp"]),
    }[provider]
    if not model or not prompt.strip():
        raise ValueError("explicit model and prompt required")
    proc = await asyncio.create_subprocess_exec(
        *(test_cmd or command),
        cwd=cwd,
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.DEVNULL,
        start_new_session=True,
        limit=262144,
    )
    rpc = RPC(proc, on_chunk=on_chunk)
    turn_task = asyncio.create_task(method(rpc, model, prompt, cwd))
    cancel_task = (
        asyncio.create_task(cancel_event.wait()) if cancel_event is not None else None
    )
    try:
        wait_set = {turn_task} | ({cancel_task} if cancel_task is not None else set())
        done, _ = await asyncio.wait(
            wait_set, timeout=timeout, return_when=asyncio.FIRST_COMPLETED
        )
        if turn_task in done:
            turn_task.result()
        else:
            cancelled = cancel_task is not None and cancel_task in done
            sent = await cancel(rpc, provider)
            if sent and cancel_grace > 0:
                await asyncio.wait({turn_task}, timeout=cancel_grace)
            if not turn_task.done():
                turn_task.cancel()
                try:
                    await turn_task
                except BaseException:
                    pass
            elif not turn_task.cancelled():
                turn_task.exception()
            if cancelled:
                raise asyncio.CancelledError("provider stream cancelled")
            raise TimeoutError("provider timeout")
        if not rpc.text.strip():
            raise ValueError("empty reply")
        return rpc.text
    finally:
        if cancel_task is not None and not cancel_task.done():
            cancel_task.cancel()
        if not turn_task.done():
            turn_task.cancel()
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        await proc.wait()


def guest_main():
    job = json.load(sys.stdin)
    with open("/etc/navi-worker.json") as f:
        profile = json.load(f)
    if profile.get("enable_text") is not True:
        raise PermissionError("text jobs disabled")
    with tempfile.TemporaryDirectory() as cwd:
        answer = asyncio.run(
            run(profile["provider"], profile["model"], job["goal"], cwd)
        )
    print(json.dumps({"text": answer}))
