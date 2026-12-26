#!/usr/bin/env python3
"""Fake Navi agent: Codex app-server + OpenCode ACP over JSONL stdio."""

import json
import os
import sys
import time

TEXT = "Navi test result"
HANG = os.environ.get("HANG", "").strip()
STREAM_WAIT = os.environ.get("STREAM_WAIT", "").strip()
CANCEL_LOG = os.environ.get("CANCEL_LOG", "").strip()
counts = {"thread": 0, "turn": 0, "session": 0}


def log_cancel(method, params):
    if CANCEL_LOG:
        with open(CANCEL_LOG, "a") as f:
            f.write(json.dumps({"method": method, "params": params}) + "\n")


def out(obj):
    sys.stdout.write(json.dumps(obj, separators=(",", ":")) + "\n")
    sys.stdout.flush()


def reply(rid, result):
    if rid is not None:
        out({"jsonrpc": "2.0", "id": rid, "result": result})


def notify(method, params):
    out({"jsonrpc": "2.0", "method": method, "params": params})


pending = {}

for line in sys.stdin:
    try:
        msg = json.loads(line)
    except Exception:
        continue
    method = msg.get("method")
    if not method:
        continue
    rid = msg.get("id")
    params = msg.get("params") or {}
    if HANG and (HANG.lower() in ("1", "true", "yes", "all", "*") or HANG == method):
        while True:
            time.sleep(3600)
    if method == "initialize":
        if "protocolVersion" in params:
            reply(
                rid,
                {
                    "protocolVersion": 1,
                    "agentCapabilities": {"loadSession": True},
                    "agentInfo": {"name": "fake-agent", "version": "0.0.0"},
                    "authMethods": [],
                },
            )
        else:
            reply(rid, {"userAgent": "fake-agent/0.0.0"})
    elif method == "initialized":
        pass
    elif method == "account/read":
        reply(rid, {"account": None, "requiresOpenaiAuth": True})
    elif method == "thread/start":
        counts["thread"] += 1
        tid = "thread-%d" % counts["thread"]
        reply(
            rid,
            {
                "thread": {"id": tid},
                "model": "test-model",
                "modelProvider": "openai",
                "cwd": params.get("cwd", "/"),
            },
        )
    elif method == "turn/start":
        counts["turn"] += 1
        turn_id = "turn-%d" % counts["turn"]
        thread_id = params.get("threadId", "thread-%d" % max(counts["thread"], 1))
        reply(
            rid,
            {
                "turn": {
                    "id": turn_id,
                    "status": "inProgress",
                    "items": [],
                    "error": None,
                }
            },
        )
        if STREAM_WAIT:
            notify(
                "item/agentMessage/delta",
                {"threadId": thread_id, "turnId": turn_id, "delta": "part-1 "},
            )
            pending["codex"] = (thread_id, turn_id)
            continue
        item = {"type": "agentMessage", "id": turn_id + "-msg", "text": TEXT}
        notify(
            "item/completed", {"threadId": thread_id, "turnId": turn_id, "item": item}
        )
        notify(
            "turn/completed",
            {
                "threadId": thread_id,
                "turn": {
                    "id": turn_id,
                    "status": "completed",
                    "items": [item],
                    "error": None,
                },
            },
        )
    elif method == "turn/interrupt":
        log_cancel(method, params)
        thread_id = params.get("threadId", "thread-1")
        turn_id = params.get("turnId", "turn-1")
        notify(
            "turn/completed",
            {
                "threadId": thread_id,
                "turn": {
                    "id": turn_id,
                    "status": "interrupted",
                    "items": [],
                    "error": None,
                },
            },
        )
        reply(rid, {})
    elif method == "session/new":
        counts["session"] += 1
        sid = "session-%d" % counts["session"]
        reply(
            rid,
            {
                "sessionId": sid,
                "models": {
                    "currentModelId": "test-model",
                    "availableModels": [
                        {"modelId": "test-model", "name": "test-model"}
                    ],
                },
            },
        )
    elif method == "session/set_model":
        reply(rid, {})
    elif method == "session/prompt":
        sid = params.get("sessionId", "session-1")
        if STREAM_WAIT:
            notify(
                "session/update",
                {
                    "sessionId": sid,
                    "update": {
                        "sessionUpdate": "agent_message_chunk",
                        "content": {"type": "text", "text": "part-1 "},
                    },
                },
            )
            pending["acp"] = (rid, sid)
            continue
        notify(
            "session/update",
            {
                "sessionId": sid,
                "update": {
                    "sessionUpdate": "agent_message_chunk",
                    "content": {"type": "text", "text": TEXT},
                },
            },
        )
        reply(rid, {"stopReason": "end_turn"})
    elif method == "session/cancel":
        log_cancel(method, params)
        if "acp" in pending:
            prompt_rid, _ = pending.pop("acp")
            reply(prompt_rid, {"stopReason": "cancelled"})
    elif rid is not None:
        out(
            {
                "jsonrpc": "2.0",
                "id": rid,
                "error": {"code": -32601, "message": "Method not found"},
            }
        )
