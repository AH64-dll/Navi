"""Host-side handoff. A claim is never put back in the queue automatically."""

import sqlite3
import stat
import time
import uuid
from contextlib import closing, contextmanager

import activity

FIXTURE = "Check the local browser fixture"


@contextmanager
def store(root):
    path = root / "assignments.sqlite"
    if path.is_symlink():
        raise ValueError("Unexpected queue link")
    try:
        with closing(sqlite3.connect(path, timeout=2)) as db, db:
            db.row_factory = sqlite3.Row
            db.execute("PRAGMA trusted_schema=OFF")
            db.execute("""CREATE TABLE IF NOT EXISTS assignments(
             id TEXT PRIMARY KEY, kind TEXT NOT NULL, goal TEXT,
             state TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL,
             generation TEXT UNIQUE)""")
            db.execute(
                "CREATE INDEX IF NOT EXISTS assignment_state ON assignments(state,created)"
            )
            db.execute("""CREATE TABLE IF NOT EXISTS station_links(
                id TEXT PRIMARY KEY REFERENCES assignments(id), project TEXT NOT NULL)""")
            db.execute("""CREATE TABLE IF NOT EXISTS station_ack(
                id TEXT PRIMARY KEY REFERENCES station_links(id))""")
            db.execute("BEGIN IMMEDIATE")
            yield db
    except sqlite3.Error as e:
        raise RuntimeError("Cannot update task queue") from e


def enqueue(root, kind, goal, project=None):
    if kind == "fixture":
        goal = FIXTURE
    if (
        kind not in ("fixture", "text", "python")
        or not goal.strip()
        or len(goal.encode()) > (65536 if kind == "python" else 4096)
    ):
        raise ValueError("Invalid task type or size")
    tid = uuid.uuid4().hex
    now = int(time.time())
    with store(root) as db:
        if (
            db.execute(
                "SELECT count(*) FROM assignments WHERE state='queued'"
            ).fetchone()[0]
            >= 256
        ):
            raise ValueError("Queue full")
        db.execute(
            "INSERT INTO assignments VALUES(?,?,?,'queued',?,?,NULL)",
            (tid, kind, goal, now, now),
        )
        result = {"id": tid, "kind": kind, "state": "queued"}
        if project is not None:
            db.execute("INSERT INTO station_links VALUES(?,?)", (tid, project))
            result["project_id"] = project
    return result


@contextmanager
def inspect_queue(root):
    """Read committed work without reserving a writer or initializing a database."""
    path = root / "assignments.sqlite"
    try:
        mode = path.lstat().st_mode
    except FileNotFoundError:
        yield None
        return
    if not stat.S_ISREG(mode):
        raise ValueError("Expected regular assignment database")
    with activity.reader(path) as db:
        yield db


def has_table(db, name):
    return (
        db.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (name,)
        ).fetchone()
        is not None
    )


def recent(root, count, tid=None):
    with inspect_queue(root) as db:
        if db is None:
            if tid is not None:
                raise ValueError("No such assignment")
            return []
        if tid is not None:
            # Queues predating Station links are upgraded only on a real write.
            query = (
                "SELECT * FROM assignments LEFT JOIN station_links USING(id) WHERE id=?"
                if has_table(db, "station_links")
                else "SELECT *,NULL AS project FROM assignments WHERE id=?"
            )
            row = db.execute(query, (tid,)).fetchone()
            if not row:
                raise ValueError("No such assignment")
            return dict(row)
        return [
            dict(row)
            for row in db.execute(
                """
          SELECT id,kind,state,created,updated,generation FROM assignments
          ORDER BY state='queued' DESC,updated DESC,rowid DESC LIMIT ?""",
                (count,),
            )
        ]


def claim(root, tid, generation, software=False):
    with store(root) as db:
        row = db.execute(
            "SELECT kind,goal FROM assignments WHERE id=? AND state='queued'", (tid,)
        ).fetchone()
        if not row:
            raise ValueError("Task is not queued")
        if (row["kind"] == "python") != software:
            raise ValueError("Use mini for Python jobs and dispatch for T3 jobs")
        if db.execute(
            "SELECT 1 FROM assignments WHERE generation=?", (generation,)
        ).fetchone():
            raise ValueError("Guest already assigned. Start a fresh session.")
        db.execute(
            "UPDATE assignments SET state='claimed',generation=?,updated=? WHERE id=?",
            (generation, int(time.time()), tid),
        )
        return row["kind"], row["goal"]


def finish(root, tid, state):
    previous = {"completed": "claimed", "review": "claimed", "cancelled": "queued"}[
        state
    ]
    with store(root) as db:
        changed = db.execute(
            "UPDATE assignments SET state=?,updated=?,goal=NULL WHERE id=? AND state=?",
            (state, int(time.time()), tid, previous),
        )
        if changed.rowcount != 1:
            raise ValueError("Task already claimed or closed")
    return {"id": tid, "state": state}


def reconcile(root, session):
    from activity import reader

    with store(root) as db:
        row = db.execute(
            "SELECT id FROM assignments WHERE generation=? AND state='claimed'",
            (session.name,),
        ).fetchone()
        if row:
            state = "review"
            path = session / "jobs.sqlite"
            if path.is_file():
                with reader(path) as ledger:
                    if ledger.execute(
                        "SELECT 1 FROM jobs WHERE id=? AND state='completed'",
                        (row["id"],),
                    ).fetchone():
                        state = "completed"
            db.execute(
                "UPDATE assignments SET state=?,updated=?,goal=NULL WHERE id=?",
                (state, int(time.time()), row["id"]),
            )
            return row["id"]
    return None
