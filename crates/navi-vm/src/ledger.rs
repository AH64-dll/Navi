use anyhow::{Context, Result, bail};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::path::Path;
use uuid::Uuid;

pub struct Ledger {
    pub(crate) conn: Connection,
}

fn allowed(from: &str, to: &str) -> bool {
    matches!(
        (from, to),
        ("queued", "starting" | "cancelled")
            | (
                "starting",
                "running" | "failed" | "cancelled" | "interrupted"
            )
            | (
                "running",
                "verifying" | "failed" | "cancelled" | "interrupted"
            )
            | (
                "verifying",
                "completed" | "failed" | "cancelled" | "interrupted"
            )
    )
}

impl Ledger {
    pub fn open(path: &Path) -> Result<Self> {
        let conn = Connection::open(path).context("open ledger")?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.execute_batch("
            CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, payload TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('queued','starting','running','verifying','completed','failed','cancelled','interrupted')));
            CREATE TABLE IF NOT EXISTS audit (seq INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL, job_id TEXT NOT NULL, from_state TEXT, to_state TEXT NOT NULL, note TEXT NOT NULL, at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
            CREATE INDEX IF NOT EXISTS job_history ON audit(job_id,seq);
        ")?;
        Ok(Self { conn })
    }

    pub fn submit(&self, id: &str, payload: &str) -> Result<bool> {
        anyhow::ensure!(
            !id.is_empty()
                && id.len() <= 64
                && id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == 45 || b == 95)
                && payload.len() <= 8192,
            "invalid job id or payload"
        );
        let tx = self.conn.unchecked_transaction()?;
        if tx.execute(
            "INSERT OR IGNORE INTO jobs(id,payload,state) VALUES (?1,?2,'queued')",
            params![id, payload],
        )? == 0
        {
            let existing: Option<String> = tx
                .query_row("SELECT payload FROM jobs WHERE id=?1", params![id], |r| {
                    r.get(0)
                })
                .optional()?;
            match existing {
                Some(p) if p == payload => return Ok(false),
                Some(_) => bail!("job {id} already exists with a different payload"),
                None => bail!("job {id} missing after insert conflict"),
            }
        }
        tx.execute("INSERT INTO audit(event_id,job_id,from_state,to_state,note) VALUES (?1,?2,NULL,'queued','submitted')", params![Uuid::new_v4().to_string(), id])?;
        tx.commit()?;
        Ok(true)
    }

    pub fn transition(&mut self, id: &str, from: &str, to: &str, note: &str) -> Result<()> {
        if !allowed(from, to) {
            bail!("invalid transition {from} -> {to}");
        }
        let tx = self.conn.transaction()?;
        if tx.execute(
            "UPDATE jobs SET state=?1 WHERE id=?2 AND state=?3",
            params![to, id, from],
        )? == 0
        {
            let cur: Option<String> = tx
                .query_row("SELECT state FROM jobs WHERE id=?1", params![id], |r| {
                    r.get(0)
                })
                .optional()?;
            bail!(
                "cannot transition {id} from {from} to {to}; current state: {}",
                cur.as_deref().unwrap_or("<missing>")
            );
        }
        tx.execute(
            "INSERT INTO audit(event_id,job_id,from_state,to_state,note) VALUES (?1,?2,?3,?4,?5)",
            params![Uuid::new_v4().to_string(), id, from, to, note],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn list(&self) -> Result<Value> {
        let mut stmt = self.conn.prepare("SELECT id,state FROM jobs ORDER BY id")?;
        let jobs: Vec<(String, String)> = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        let mut out = Vec::with_capacity(jobs.len());
        for (id, state) in jobs {
            let mut hs = self.conn.prepare(
                "SELECT from_state,to_state,note,at FROM audit WHERE job_id=?1 ORDER BY seq",
            )?;
            let history: Vec<Value> = hs
                .query_map(params![id], |r| {
                    Ok(json!({
                        "from": r.get::<_, Option<String>>(0)?, "to": r.get::<_, String>(1)?,
                        "note": r.get::<_, String>(2)?, "at": r.get::<_, String>(3)?
                    }))
                })?
                .collect::<rusqlite::Result<_>>()?;
            out.push(json!({"id": &id, "state": &state, "history": history}));
        }
        Ok(Value::Array(out))
    }

    /// Must only be called while holding the external supervisor lock.
    pub fn recover(&mut self) -> Result<usize> {
        let tx = self.conn.transaction()?;
        let rows: Vec<(String, String)> = {
            let mut stmt = tx.prepare("SELECT id,state FROM jobs WHERE state IN ('starting','running','verifying') ORDER BY id")?;
            let mapped = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
            mapped.collect::<rusqlite::Result<_>>()?
        };
        let mut count = 0;
        for (id, from) in rows {
            if tx.execute(
                "UPDATE jobs SET state='interrupted' WHERE id=?1 AND state=?2",
                params![id, from],
            )? == 1
            {
                tx.execute("INSERT INTO audit(event_id,job_id,from_state,to_state,note) VALUES (?1,?2,?3,'interrupted','recovered')", params![Uuid::new_v4().to_string(), id, from])?;
                count += 1;
            }
        }
        tx.commit()?;
        Ok(count)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ledger() -> Ledger {
        Ledger::open(Path::new(":memory:")).unwrap()
    }

    fn job(l: &mut Ledger, id: &str, states: &[&str]) {
        l.submit(id, "secret-payload").unwrap();
        let mut from = "queued";
        for &to in states {
            l.transition(id, from, to, "").unwrap();
            from = to;
        }
    }

    #[test]
    fn submit_idempotency_and_lifecycle_history() {
        let mut l = ledger();
        assert!(l.submit("a", "p1").unwrap());
        assert!(!l.submit("a", "p1").unwrap());
        assert!(l.submit("a", "p2").is_err());
        job(
            &mut l,
            "b",
            &["starting", "running", "verifying", "completed"],
        );
        assert!(l.transition("b", "completed", "running", "").is_err());
        assert!(l.transition("b", "queued", "starting", "").is_err());
        let v = l.list().unwrap();
        assert_eq!(v[0]["id"], "a");
        assert_eq!(v[1]["state"], "completed");
        assert_eq!(v[1]["history"].as_array().unwrap().len(), 5);
        assert!(!v.to_string().contains("secret-payload"));
        assert!(v[1].get("payload").is_none());
    }

    #[test]
    fn recover_interrupts_active_jobs_without_retry() {
        let mut l = ledger();
        job(&mut l, "q", &[]);
        job(&mut l, "s", &["starting"]);
        job(&mut l, "r", &["starting", "running"]);
        job(&mut l, "v", &["starting", "running", "verifying"]);
        job(
            &mut l,
            "c",
            &["starting", "running", "verifying", "completed"],
        );
        assert_eq!(l.recover().unwrap(), 3);
        assert_eq!(l.recover().unwrap(), 0);
        let v = l.list().unwrap();
        let state = |id: &str| {
            v.as_array()
                .unwrap()
                .iter()
                .find(|j| j["id"] == id)
                .unwrap()["state"]
                .clone()
        };
        assert_eq!(state("q"), "queued");
        for id in ["s", "r", "v"] {
            assert_eq!(state(id), "interrupted");
        }
        assert_eq!(state("c"), "completed");
        assert!(l.transition("s", "interrupted", "starting", "").is_err());
    }
}
