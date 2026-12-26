import sqlite3
from datetime import date
from decimal import Decimal, InvalidOperation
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


def finish(root: Path, id: str, usage, success: bool, cost=None) -> None:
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
        if type(cost) in (float, int):
            value = Decimal(str(cost))
            if value.is_finite() and 0 <= value <= 10**6:
                cx.execute(
                    "CREATE TABLE IF NOT EXISTS costs(id TEXT PRIMARY KEY, amount TEXT NOT NULL)"
                )
                cx.execute("INSERT INTO costs VALUES(?,?)", (id, str(value)))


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


def report(root: Path, day=None):
    today = int(time.time() // 86400) if day is None else day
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


def _reconcile_day(root, statement):
    """Compare a single planner-only UTC day without writing statement data."""
    if not isinstance(statement, dict) or set(statement) != {
        "date",
        "requests",
        "tokens",
        "cost",
    }:
        raise ValueError("Expected date, requests, tokens and cost")
    if any(
        type(statement[k]) is not int or not 0 <= statement[k] <= 10**15
        for k in ("requests", "tokens")
    ):
        raise ValueError("Invalid provider totals")
    if not isinstance(statement["date"], str) or not isinstance(statement["cost"], str):
        raise ValueError("Expected ISO date and decimal cost strings")
    when = date.fromisoformat(statement["date"])
    if when.isoformat() != statement["date"]:
        raise ValueError("Use YYYY-MM-DD")
    day = (when - date(1970, 1, 1)).days
    try:
        cost = Decimal(statement["cost"])
    except InvalidOperation as exc:
        raise ValueError("Invalid cost") from exc
    if not cost.is_finite() or not 0 <= cost <= 10**9 or cost.as_tuple().exponent < -18:
        raise ValueError("Invalid cost")
    db = root / DB
    totals = report(root, day)
    amounts = []
    if _q(db, "SELECT 1 FROM sqlite_master WHERE type='table' AND name='costs'"):
        with closing(
            sqlite3.connect(db.absolute().as_uri() + "?mode=ro", uri=True)
        ) as cx:
            amounts = [
                Decimal(row[0])
                for row in cx.execute(
                    "SELECT amount FROM costs JOIN attempts USING(id) WHERE day=?",
                    (day,),
                )
            ]
    gap = totals["attempts"] - len(amounts)
    delta = {
        "requests": statement["requests"] - totals["attempts"],
        "tokens": statement["tokens"] - totals["known_tokens"],
        "cost": str(cost - sum(amounts, Decimal(0))),
    }
    incomplete = (
        gap
        or totals["unknown_usage"]
        or totals["unresolved"]
        or totals["attempts"] != totals["reservations"]
    )
    matches = (
        not delta["requests"] and not delta["tokens"] and not Decimal(delta["cost"])
    )
    return dict(
        date=when.isoformat(),
        local=totals,
        missing_costs=gap,
        provider_minus_local=delta,
        status="incomplete" if incomplete else "match" if matches else "mismatch",
    )


def reconcile(root, statement):
    """Compare one planner-only UTC day or a list of unique UTC days without writing statement data."""
    if isinstance(statement, dict):
        return _reconcile_day(root, statement)
    if not isinstance(statement, list) or not 1 <= len(statement) <= 366:
        raise ValueError("Expected a daily statement object or 1..366 daily records")
    days = [_reconcile_day(root, item) for item in statement]
    dates = [row["date"] for row in days]
    if len(set(dates)) != len(dates):
        raise ValueError("Duplicate date in statement")
    local_keys = (
        "attempts",
        "successful",
        "unresolved",
        "known_tokens",
        "unknown_usage",
        "reservations",
    )
    local_totals = {
        key: sum(row["local"][key] for row in days) for key in local_keys
    }
    statuses = {row["status"] for row in days}
    overall = (
        "incomplete"
        if "incomplete" in statuses
        else "mismatch"
        if "mismatch" in statuses
        else "match"
    )
    return {
        "days": days,
        "day_count": len(days),
        "local": local_totals,
        "missing_costs": sum(row["missing_costs"] for row in days),
        "provider_minus_local": {
            "requests": sum(row["provider_minus_local"]["requests"] for row in days),
            "tokens": sum(row["provider_minus_local"]["tokens"] for row in days),
            "cost": str(
                sum(
                    (Decimal(row["provider_minus_local"]["cost"]) for row in days),
                    Decimal(0),
                )
            ),
        },
        "status": overall,
    }
