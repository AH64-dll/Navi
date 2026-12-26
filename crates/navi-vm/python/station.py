"""Relay only assignment metadata to the owner's local Station."""

import json
import os
import socket

import assignments


def request(project, **fields):
    path = os.environ.get("NAVI_STATION_SOCKET")
    if not path:
        raise ValueError("Use navid vm with a running personal Station")
    payload = {"op": "vm_receipt", "params": {"project_id": project, **fields}}
    with socket.socket(socket.AF_UNIX) as client:
        client.settimeout(3)
        client.connect(path)
        client.sendall(json.dumps(payload).encode() + b"\n")
        with client.makefile("rb") as stream:
            reply = json.loads(stream.readline(4096))
    if not isinstance(reply, dict) or not isinstance(reply.get("result"), dict):
        raise ValueError("Station rejected project or assignment")
    result = reply["result"]
    if result.get("project_id") != project or (
        fields and result.get("task_id") != "tsk-vm-" + fields["assignment"]
    ):
        raise ValueError("Station acknowledgement mismatch")
    return result


def sync(root, task):
    with assignments.store(root) as db:
        row = db.execute(
            """SELECT project,state FROM station_links JOIN assignments USING(id)
               WHERE id=?""",
            (task,),
        ).fetchone()
    if not row or row["state"] not in ("completed", "review"):
        raise ValueError("Need a linked completed or review assignment")
    result = request(row["project"], assignment=task, state=row["state"])
    with assignments.store(root) as db:
        db.execute("INSERT OR IGNORE INTO station_ack VALUES(?)", (task,))
    return result


def pending(root, count):
    # A crash after Station commits is safe: the assignment ID is its idempotency key.
    with assignments.store(root) as db:
        tasks = [
            row["id"]
            for row in db.execute(
                """SELECT id FROM station_links JOIN assignments USING(id)
               LEFT JOIN station_ack USING(id)
               WHERE station_ack.id IS NULL AND state IN ('review','completed')
               ORDER BY updated,id LIMIT ?""",
                (count,),
            )
        ]
    delivered, failed = [], []
    for task in tasks:
        try:
            delivered.append(sync(root, task))
        except OSError:
            # Avoid waiting for repeated timeouts against the same socket.
            failed.extend(tasks[len(delivered) + len(failed) :])
            break
        except (RuntimeError, ValueError):
            failed.append(task)
    return {"delivered": delivered, "pending_in_batch": failed}


def notify(root, task):
    try:
        with assignments.store(root) as db:
            linked = db.execute(
                "SELECT 1 FROM station_links WHERE id=?", (task,)
            ).fetchone()
        return sync(root, task) if linked else None
    except (OSError, RuntimeError, ValueError):
        return {"pending": True, "retry": "navid vm sync --task " + task}
