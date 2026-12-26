use anyhow::{Context, Result, bail};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde_json::{Value, json};

const WINDOW: i64 = 300;
const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS planner_events(
 id TEXT PRIMARY KEY, job TEXT NOT NULL, kind TEXT NOT NULL, reason TEXT NOT NULL,
 ts INTEGER NOT NULL, day INTEGER NOT NULL, action TEXT NOT NULL, planner_call INTEGER NOT NULL, result TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS planner_day ON planner_events(day, planner_call);
CREATE INDEX IF NOT EXISTS planner_coalesce ON planner_events(kind, job, reason, ts);";

fn field<'a>(v: &'a Value, key: &str) -> Result<&'a str> {
    v.get(key)
        .and_then(Value::as_str)
        .with_context(|| format!("event.{key} must be a string"))
}

fn clip(s: &str, max: usize) -> String {
    let mut end = max.min(s.len());
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    s[..end].to_owned()
}

fn planner_input(id: &str, job: &str, kind: &str, reason: &str) -> Value {
    json!({"id": clip(id, 64), "job": clip(job, 64), "kind": kind, "reason": clip(reason, 256)})
}

pub fn route(db: &mut Connection, event: &Value, now: i64, max_calls: u32) -> Result<Value> {
    let (id, job, kind, reason) = (
        field(event, "id")?,
        field(event, "job")?,
        field(event, "kind")?,
        field(event, "reason")?,
    );
    if !matches!(
        kind,
        "heartbeat" | "verified_done" | "approval" | "user_request" | "unknown_failure"
    ) {
        bail!("unsupported event kind: {kind}");
    }
    anyhow::ensure!(
        id.len() <= 64
            && !id.is_empty()
            && !job.is_empty()
            && job.len() <= 64
            && reason.len() <= 4096,
        "event out of bounds"
    );
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    tx.execute_batch(SCHEMA)?;
    let stored = tx
        .query_row(
            "SELECT result FROM planner_events WHERE id=?1",
            params![id],
            |r| r.get::<_, String>(0),
        )
        .optional()?;
    if stored.is_some() {
        tx.commit()?;
        return Ok(json!({"action":"duplicate"}));
    }
    let day = now.div_euclid(86_400);
    let coalesced = kind == "unknown_failure" && tx.query_row(
        "SELECT 1 FROM planner_events WHERE action='planner' AND kind='unknown_failure' AND job=?1 AND reason=?2 AND ts BETWEEN ?3 AND ?4 LIMIT 1",
        params![job, reason, now.saturating_sub(WINDOW), now], |r| r.get::<_, i64>(0),
    ).optional()?.is_some();
    let calls: i64 = tx.query_row(
        "SELECT COUNT(*) FROM planner_events WHERE day=?1 AND planner_call=1",
        params![day],
        |r| r.get(0),
    )?;
    let wants_planner = matches!(kind, "user_request" | "unknown_failure");
    let action = if coalesced {
        "coalesced"
    } else if wants_planner && calls >= i64::from(max_calls) {
        "human_review"
    } else {
        match kind {
            "heartbeat" => "state_only",
            "verified_done" => "template_notice",
            "approval" => "human_review",
            _ => "planner",
        }
    };
    let mut result = json!({"action":action});
    if action == "planner" {
        result["input"] = planner_input(id, job, kind, reason);
        result["request"] =
            serde_json::from_str(&crate::decision::decide_event(&result["input"])?)?;
    }
    tx.execute(
        "INSERT INTO planner_events VALUES (?,?,?,?,?,?,?,?,?)",
        params![
            id,
            job,
            kind,
            reason,
            now,
            day,
            action,
            action == "planner",
            result.to_string()
        ],
    )?;
    tx.commit()?;
    Ok(result)
}
#[test]
fn guards() {
    let mut c = Connection::open_in_memory().unwrap();
    let mut ev = json!({"id":"a","job":"j","kind":"unknown_failure","reason":"network"});
    for (id, now, expected) in [
        ("a", 1, "planner"),
        ("a", 3, "duplicate"),
        ("b", 12, "coalesced"),
        ("c", 500, "human_review"),
        ("d", 86401, "planner"),
    ] {
        ev["id"] = json!(id);
        assert_eq!(route(&mut c, &ev, now, 1).unwrap()["action"], expected);
    }
}
