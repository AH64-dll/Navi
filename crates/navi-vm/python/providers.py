import asyncio
import json
import os
import signal
import sys
import tempfile


class RPC:
    def __init__(self, proc):
        self.proc = proc
        self._id = 0
        self.session = self.turn = None
        self.done = False
        self.text = ""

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
                    self.text += content.get("text", "")
        elif (
            method == "item/completed"
            and self.turn
            and params.get("turnId") == self.turn
        ):
            item = params.get("item") or {}
            if item.get("type") == "agentMessage":
                self.text += item.get("text", "")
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
            await self.handle(json.loads(await self.proc.stdout.readline()))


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
    turn = await rpc.call(
        "turn/start",
        {
            "threadId": thread_id,
            "input": [{"type": "text", "text": prompt}],
        },
    )
    turn_id = turn["turn"]["id"]
    return await rpc.finished(turn_id)


async def run(provider, model, prompt, cwd, timeout=90, *, test_cmd=None):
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
    rpc = RPC(proc)
    try:
        await asyncio.wait_for(method(rpc, model, prompt, cwd), timeout)
        if not rpc.text.strip():
            raise ValueError("empty reply")
        return rpc.text
    finally:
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
