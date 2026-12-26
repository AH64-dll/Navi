"""Read local receipts without spawning a supervisor for each historic boot."""

import os
import sqlite3
import tempfile
from contextlib import closing, contextmanager


@contextmanager
def reader(path):
    if path.is_symlink():
        raise ValueError("Unexpected database link")
    try:
        with closing(
            sqlite3.connect(path.absolute().as_uri() + "?mode=ro", uri=True, timeout=2)
        ) as db:
            db.execute("PRAGMA trusted_schema=OFF")
            db.row_factory = sqlite3.Row
            yield db
    except sqlite3.Error as exc:
        raise RuntimeError(f"Cannot read {path.name}") from exc


def jobs(root):
    for d in root.iterdir():
        if (
            len(d.name) != 32
            or any(c not in "0123456789abcdef" for c in d.name)
            or d.is_symlink()
        ):
            continue
        path = d / "jobs.sqlite"
        if not path.is_file():
            continue
        records = {}
        with reader(path) as db:
            for row in db.execute("""
              SELECT j.id,j.state,a.seq,a.from_state AS "from",a.to_state AS "to",a.note,a.at
              FROM jobs j LEFT JOIN audit a ON a.job_id=j.id ORDER BY j.id,a.seq
            """):
                job = records.setdefault(
                    row["id"], {"id": row["id"], "state": row["state"], "history": []}
                )
                if row["seq"] is not None:
                    job["history"].append(
                        {key: row[key] for key in ("from", "to", "note", "at")}
                    )
        yield d.name, list(records.values())


def inbox(root, limit):
    path = root / "events.sqlite"
    if not path.is_file():
        return []
    with reader(path) as db:
        return [
            dict(row)
            for row in db.execute(
                """
         SELECT id,job,kind,action,datetime(ts,'unixepoch') AS utc
         FROM planner_events WHERE action IN ('pending','human_review','template_notice')
         ORDER BY ts DESC,rowid DESC LIMIT ?
        """,
                (limit,),
            )
        ]


def daily_limit(root, value=None):
    path = root / "planner-limit"
    if value is not None:
        if not 0 <= value <= 20:
            raise ValueError("limit must be between 0 and 20")
        with tempfile.NamedTemporaryFile(dir=root, mode="w", delete=False) as f:
            f.write(str(value))
            f.flush()
            os.fsync(f.fileno())
        os.replace(f.name, path)
    if path.is_symlink():
        raise ValueError("Unexpected policy link")
    try:
        result = int(path.read_text())
    except FileNotFoundError:
        return 20
    if not 0 <= result <= 20:
        raise ValueError("Invalid planner limit")
    return result
