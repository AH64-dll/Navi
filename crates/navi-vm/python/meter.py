import sqlite3
import time
import uuid
from contextlib import closing
from pathlib import Path

DB = "usage.sqlite"
SCHEMA = (
    "CREATE TABLE IF NOT EXISTS attempts ("
    "id TEXT PRIMARY KEY, day INTEGER, state TEXT, tokens INTEGER)"
)


def begin(root: Path) -> str:
    rid = uuid.uuid4().hex
    with closing(sqlite3.connect(root / DB)) as cx, cx:
        cx.execute(SCHEMA)
        cx.execute(
            "INSERT INTO attempts (id,day,state,tokens) VALUES (?,?,?,NULL)",
            (rid, int(time.time() // 86400), "pending"),
        )
    return rid


def finish(root: Path, id: str, usage, success: bool) -> None:
    tokens = usage.get("total") if isinstance(usage, dict) else None
    if type(tokens) is not int or not 0 <= tokens <= 10**12:
        tokens = None
    state = "success" if success else "failed"
    with closing(sqlite3.connect(root / DB)) as cx, cx:
        cx.execute(SCHEMA)
        changed = cx.execute(
            "UPDATE attempts SET state=?,tokens=? WHERE id=? AND state='pending'",
            (state, tokens, id),
        )
        if changed.rowcount != 1:
            raise ValueError("attempt is missing or finalized")


def _q(path, sql, args=()):
    if not path.is_file():
        return None
    try:
        with closing(
            sqlite3.connect(path.absolute().as_uri() + "?mode=ro", uri=True)
        ) as c:
            return c.execute(sql, args).fetchone()
    except sqlite3.Error as error:
        raise RuntimeError("usage records unavailable") from error


def report(root: Path):
    today = int(time.time() // 86400)
    u = (
        _q(
            root / "usage.sqlite",
            "SELECT COUNT(*), SUM(state='success'), SUM(state='pending'),"
            " COALESCE(SUM(tokens),0), SUM(state IN ('success','failed') AND tokens IS NULL)"
            " FROM attempts WHERE day=?",
            (today,),
        )
        or (0,) * 5
    )
    r = _q(
        root / "events.sqlite",
        "SELECT COUNT(*) FROM planner_events WHERE day=? AND planner_call=1",
        (today,),
    )
    return {
        "attempts": u[0] or 0,
        "successful": u[1] or 0,
        "unresolved": u[2] or 0,
        "known_tokens": u[3] or 0,
        "unknown_usage": u[4] or 0,
        "reservations": (r[0] if r else 0) or 0,
    }
