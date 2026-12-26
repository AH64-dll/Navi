"""Dispatch a finite owner-selected list. No worker can extend this list."""

import argparse
import time
from pathlib import Path

import assignments
import gate
import monitor


def fixture(command, task):
    monitor.check_automated_io()
    boot = command(["start"])
    uid = boot["uuid"]
    try:
        if boot["network"]:
            raise RuntimeError("Expected offline guest")
        time.sleep(45)
        monitor.check_automated_io()
        receipt = command(["dispatch", "--task", task, "--confirm"], expected_boot=uid)
    finally:
        command(["stop"], expected_boot=uid)
    if receipt.get("assignment", {}).get("state") == "completed":
        command(["reset", "--confirm"], expected_boot=uid)
    return receipt


def run(root, args, command):
    parser = argparse.ArgumentParser(prog="navid vm batch", allow_abbrev=False)
    parser.add_argument("--confirm", action="store_true", required=True)
    parser.add_argument("--task", action="append", required=True)
    parser.add_argument("--model", type=Path)
    opts = parser.parse_args(args)
    if (
        len(opts.task) > 32
        or len(set(opts.task)) != len(opts.task)
        or not all(opts.task)
    ):
        parser.error("Supply 1..32 distinct reviewed task IDs")
    gate.check_allowed(root, "dispatch")
    jobs = []
    for task in opts.task:
        row = assignments.recent(root, 1, task)
        if row["state"] != "queued" or row["kind"] not in ("fixture", "python", "text"):
            raise ValueError("Every selected task must be queued")
        if row["kind"] == "text" and (
            not opts.model
            or not opts.model.is_file()
            or len(row["goal"].encode()) > 1536
        ):
            raise ValueError("Text needs --model FILE and at most 1536 bytes")
        jobs.append((task, row["kind"]))
    receipts = []
    for task, kind in jobs:
        gate.check_allowed(root, "dispatch")
        if kind == "fixture":
            result = fixture(command, task)
        else:
            cmd = (
                ["mini"] if kind == "python" else ["local", "--model", str(opts.model)]
            )
            result = command([*cmd, "--task", task, "--confirm"])
        state = result.get("assignment", {}).get("state", "review")
        receipts.append(
            dict(id=task, kind=kind, state=state, artifact=result.get("artifact"))
        )
        if state != "completed":
            break
    return {"receipts": receipts, "remaining": len(jobs) - len(receipts)}
