"""Opt-in live check using a trusted local model and two temporary queues."""

import argparse
import multiprocessing
import tempfile
import time
from pathlib import Path

import assignments
import local_gpu


def admit(root, task, model):
    deadline = time.monotonic() + 60
    while True:
        try:
            return local_gpu.run(root, task, model)
        except local_gpu.InsufficientHeadroom:
            if (
                time.monotonic() >= deadline
                or assignments.recent(root, 1, task)["state"] != "queued"
            ):
                raise
            time.sleep(2)


def check(model, first, second):
    active = assignments.enqueue(first, "text", "Count from 1 through 100:")["id"]
    waiting = assignments.enqueue(second, "text", "The capital of France is")["id"]
    blocked = 0
    worker = multiprocessing.get_context("spawn").Process(
        target=admit, args=(first, active, model)
    )
    worker.start()
    try:
        while worker.is_alive():
            if assignments.recent(first, 1, active)["state"] == "claimed":
                try:
                    with local_gpu.exclusive():
                        break  # the first job has already released its lock
                except RuntimeError:
                    blocked += 1
            time.sleep(0.2)
    finally:
        worker.join()
    if worker.exitcode or not blocked:
        raise RuntimeError("Could not verify overlap with a successful GPU job")
    if assignments.recent(first, 1, active)["state"] != "completed":
        raise RuntimeError("First job did not complete")
    if assignments.recent(second, 1, waiting)["state"] != "queued":
        raise RuntimeError("Waiting job changed")
    result = admit(second, waiting, model)
    if result["assignment"]["state"] != "completed":
        raise RuntimeError("Second job did not complete")
    print(f"{blocked} busy checks, two profiles completed sequentially")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", type=Path, required=True)
    parser.add_argument("--confirm", required=True, action="store_true")
    options = parser.parse_args()
    with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
        check(options.model, Path(a), Path(b))
