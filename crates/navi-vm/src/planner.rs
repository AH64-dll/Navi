use anyhow::{Context, Result, bail};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde_json::{Value, json};

const WINDOW: i64 = 300;
const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS planner_events(
 id TEXT PRIMARY KEY, job TEXT NOT NULL, kind TEXT NOT NULL, reason TEXT NOT NULL,
 ts INTEGER NOT NULL, day INTEGER NOT NULL, action TEXT NOT NULL, planner_call INTEGER NOT NULL, result TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS planner_inbox ON planner_events(ts) WHERE action IN ('pending','human_review','template_notice');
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
    process(db, std::slice::from_ref(event), now, Some(max_calls)).map(|mut rows| rows.remove(0))
}

/// A batch is always local. Only the single-event planner can reserve a turn.
pub fn observe(db: &mut Connection, events: &[Value], now: i64) -> Result<Vec<Value>> {
    anyhow::ensure!(
        (1..=256).contains(&events.len()),
        "expected 1 to 256 events"
    );
    process(db, events, now, None)
}

fn process(
    db: &mut Connection,
    events: &[Value],
    now: i64,
    limit: Option<u32>,
) -> Result<Vec<Value>> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    tx.execute_batch(SCHEMA)?;
    let results = events
        .iter()
        .map(|event| one(&tx, event, now, limit))
        .collect::<Result<Vec<_>>>()?;
    tx.commit()?;
    Ok(results)
}

fn one(tx: &Connection, event: &Value, now: i64, limit: Option<u32>) -> Result<Value> {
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
    let stored = tx
        .prepare_cached(
            "SELECT action,job=?2 AND kind=?3 AND reason=?4 FROM planner_events WHERE id=?1",
        )?
        .query_row(params![id, job, kind, reason], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?))
        })
        .optional()?;
    if let Some((state, same)) = stored {
        anyhow::ensure!(same, "event ID already used with different contents");
        if state != "pending" || limit.is_none() {
            return Ok(json!({"action":"duplicate"}));
        }
        // This exact local request is being promoted by an explicit planner invocation.
        tx.execute("DELETE FROM planner_events WHERE id=?1", params![id])?;
    }
    let day = now.div_euclid(86_400);
    let action = match kind {
        "heartbeat" => "state_only",
        "verified_done" => "template_notice",
        "approval" => "human_review",
        _ => {
            let repeated=tx.prepare_cached(
                "SELECT 1 FROM planner_events WHERE kind=?1 AND job=?2 AND reason=?3 AND ts BETWEEN ?4 AND ?5 AND (action='planner' OR (?6 AND action='pending')) LIMIT 1"
            )?.exists(params![kind,job,reason,now.saturating_sub(if kind=="unknown_failure"{WINDOW}else{30}),now,limit.is_none()])?;
            if repeated {
                "coalesced"
            } else if let Some(cap) = limit {
                let calls: u32 = tx.query_row(
                    "SELECT COUNT(*) FROM planner_events WHERE day=?1 AND planner_call=1",
                    params![day],
                    |r| r.get(0),
                )?;
                if calls >= cap {
                    "human_review"
                } else {
                    "planner"
                }
            } else {
                "pending"
            }
        }
    };
    let mut result = json!({"action":action});
    if action == "planner" {
        result["input"] = planner_input(id, job, kind, reason);
        result["request"] = serde_json::from_str(&crate::decision::decide_event(
            &json!({"kind":kind,"reason":clip(reason,256)}),
        )?)?;
    }
    tx.prepare_cached("INSERT INTO planner_events VALUES (?,?,?,?,?,?,?,?,?)")?
        .execute(params![
            id,
            job,
            kind,
            reason,
            now,
            day,
            action,
            action == "planner",
            json!({"action":action}).to_string()
        ])?;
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
