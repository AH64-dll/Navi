//! Ironclad SQLite WAL store: serialized writer, automatic pre-migration & 7-day rolling backups,
//! channel dedupe, transactional outbox with dead-letter, checkpointed runs, hybrid FTS5 + Rust-vec
//! memory, encrypted Vault storage, schedules/watchers, and Friends & Bots state.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use anyhow::{Context, Result};
use chrono::Utc;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::memory::{
    cosine_similarity, decode_embedding, embed_text, encode_embedding, jaccard_similarity,
};
use crate::security::contains_secret;
use crate::vault::VaultCipher;

const CURRENT_SCHEMA_VERSION: i64 = 2;

#[derive(Clone)]
pub struct Store {
    conn: Arc<Mutex<Connection>>,
    pub db_path: PathBuf,
    pub data_dir: PathBuf,
    vault: Arc<VaultCipher>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatMessage {
    pub id: String,
    pub conversation_id: String,
    pub chat_scope: String,
    pub channel: String,
    pub role: String,
    pub content: String,
    pub card_json: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentRun {
    pub run_id: String,
    pub conversation_id: String,
    pub channel: String,
    pub status: String,
    pub summary: String,
    pub started_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OutboxItem {
    pub id: String,
    pub dedupe_key: String,
    pub channel: String,
    pub target: String,
    pub payload: String,
    pub status: String,
    pub attempts: i64,
    pub last_error: Option<String>,
    pub next_retry_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MemoryRecord {
    pub id: String,
    pub content: String,
    pub category: String,
    pub created_at: String,
    pub score: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultEntryMeta {
    pub id: String,
    pub label: String,
    pub domain: String,
    pub username: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RoutineRecord {
    pub id: String,
    pub name: String,
    pub prompt: String,
    pub schedule_expr: String,
    pub timezone: String,
    pub next_run_epoch: i64,
    pub enabled: bool,
    pub last_run_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WakeSubscription {
    pub id: String,
    pub name: String,
    pub source: String,
    pub filter_expr: String,
    pub prompt: String,
    pub last_event_epoch: i64,
    pub safety_checkin_secs: i64,
    pub next_checkin_epoch: i64,
    pub active: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PeerFriend {
    pub id: String,
    pub name: String,
    pub hub_url: String,
    pub trust_level: String,
    pub paused: bool,
    pub last_seen: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PeerInvite {
    pub id: String,
    pub label: String,
    pub code: String,
    pub trust_level: String,
    pub expires_at: String,
    pub used: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SubBotRecord {
    pub id: String,
    pub name: String,
    pub role: String,
    pub instructions: String,
    pub model: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApprovalRecord {
    pub id: String,
    pub conversation_id: String,
    pub kind: String,
    pub title: String,
    pub detail: String,
    pub status: String,
    pub answer: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PendingSender {
    pub id: String,
    pub channel: String,
    pub sender_key: String,
    pub preview: String,
    pub seen_at: String,
}

impl Store {
    pub fn open(data_dir: &Path) -> Result<Self> {
        std::fs::create_dir_all(data_dir)?;
        std::fs::create_dir_all(data_dir.join("backups"))?;
        let db_path = data_dir.join("anu.db");
        let vault = Arc::new(VaultCipher::open_or_create(data_dir)?);

        let conn = Connection::open(&db_path)
            .with_context(|| format!("failed to open SQLite DB at {}", db_path.display()))?;
        conn.execute_batch(
            "PRAGMA journal_mode=WAL;
             PRAGMA synchronous=NORMAL;
             PRAGMA busy_timeout=10000;
             PRAGMA foreign_keys=ON;",
        )?;

        let store = Self {
            conn: Arc::new(Mutex::new(conn)),
            db_path,
            data_dir: data_dir.to_path_buf(),
            vault,
        };
        store.migrate()?;
        Ok(store)
    }

    fn migrate(&self) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        let current_ver: i64 = conn.query_row("PRAGMA user_version;", [], |r| r.get(0))?;
        if current_ver == CURRENT_SCHEMA_VERSION {
            return Ok(());
        }
        // Create an automatic pre-migration snapshot if DB already existed.
        if current_ver > 0 {
            let bak = self.data_dir.join("backups").join(format!(
                "pre-migrate-v{}-{}.sqlite",
                current_ver,
                Utc::now().timestamp()
            ));
            let escaped = bak.to_string_lossy().replace('\'', "''");
            let _ = conn.execute(&format!("VACUUM INTO '{escaped}'"), []);
        }

        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS messages (
                id TEXT PRIMARY KEY,
                conversation_id TEXT NOT NULL,
                chat_scope TEXT NOT NULL DEFAULT 'private_dm',
                channel TEXT NOT NULL,
                role TEXT NOT NULL,
                content TEXT NOT NULL,
                card_json TEXT,
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, created_at);

            CREATE TABLE IF NOT EXISTS channel_updates (
                channel TEXT NOT NULL,
                update_id TEXT NOT NULL,
                received_at TEXT NOT NULL,
                PRIMARY KEY (channel, update_id)
            );

            CREATE TABLE IF NOT EXISTS outbox (
                id TEXT PRIMARY KEY,
                dedupe_key TEXT NOT NULL UNIQUE,
                channel TEXT NOT NULL,
                target TEXT NOT NULL,
                payload TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'pending',
                attempts INTEGER NOT NULL DEFAULT 0,
                last_error TEXT,
                next_retry_at INTEGER NOT NULL,
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_outbox_pending ON outbox(status, next_retry_at);

            CREATE TABLE IF NOT EXISTS agent_runs (
                run_id TEXT PRIMARY KEY,
                conversation_id TEXT NOT NULL,
                channel TEXT NOT NULL,
                status TEXT NOT NULL,
                summary TEXT NOT NULL,
                started_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS approvals (
                id TEXT PRIMARY KEY,
                conversation_id TEXT NOT NULL,
                kind TEXT NOT NULL,
                title TEXT NOT NULL,
                detail TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'pending',
                answer TEXT,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS memories (
                id TEXT PRIMARY KEY,
                content TEXT NOT NULL,
                category TEXT NOT NULL,
                embedding BLOB NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
                id UNINDEXED,
                content,
                category
            );

            CREATE TABLE IF NOT EXISTS observations (
                id TEXT PRIMARY KEY,
                content TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS vault_entries (
                id TEXT PRIMARY KEY,
                label TEXT NOT NULL,
                domain TEXT NOT NULL,
                username TEXT NOT NULL,
                ciphertext BLOB NOT NULL,
                nonce BLOB NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS routines (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                prompt TEXT NOT NULL,
                schedule_expr TEXT NOT NULL,
                timezone TEXT NOT NULL,
                next_run_epoch INTEGER NOT NULL,
                enabled INTEGER NOT NULL DEFAULT 1,
                last_run_at TEXT
            );

            CREATE TABLE IF NOT EXISTS wake_subscriptions (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                source TEXT NOT NULL,
                filter_expr TEXT NOT NULL,
                prompt TEXT NOT NULL,
                last_event_epoch INTEGER NOT NULL,
                safety_checkin_secs INTEGER NOT NULL DEFAULT 3600,
                next_checkin_epoch INTEGER NOT NULL,
                active INTEGER NOT NULL DEFAULT 1
            );

            CREATE TABLE IF NOT EXISTS peer_friends (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                hub_url TEXT NOT NULL,
                trust_level TEXT NOT NULL,
                paused INTEGER NOT NULL DEFAULT 0,
                last_seen TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS peer_invites (
                id TEXT PRIMARY KEY,
                label TEXT NOT NULL,
                code TEXT NOT NULL,
                trust_level TEXT NOT NULL,
                expires_at TEXT NOT NULL,
                used INTEGER NOT NULL DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS sub_bots (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                role TEXT NOT NULL,
                instructions TEXT NOT NULL DEFAULT '',
                model TEXT
            );

            CREATE TABLE IF NOT EXISTS pending_senders (
                id TEXT PRIMARY KEY,
                channel TEXT NOT NULL,
                sender_key TEXT NOT NULL,
                preview TEXT NOT NULL,
                seen_at TEXT NOT NULL,
                UNIQUE(channel, sender_key)
            );",
        )?;

        if current_ver == 1 {
            // Schema v1 -> v2: add `instructions` column to existing `sub_bots` table.
            let _ = conn.execute(
                "ALTER TABLE sub_bots ADD COLUMN instructions TEXT NOT NULL DEFAULT ''",
                [],
            );
        }

        conn.execute(&format!("PRAGMA user_version = {CURRENT_SCHEMA_VERSION};"), [])?;
        Ok(())
    }

    /// Creates a clean online SQLite backup (`VACUUM INTO`) and prunes backups older than 7 files.
    pub fn create_rolling_backup(&self) -> Result<PathBuf> {
        let dir = self.data_dir.join("backups");
        std::fs::create_dir_all(&dir)?;
        let target = dir.join(format!(
            "anu-{}.sqlite",
            Utc::now().format("%Y%m%d-%H%M%S-%3f")
        ));
        let escaped = target.to_string_lossy().replace('\'', "''");
        {
            let conn = self.conn.lock().unwrap();
            conn.execute(&format!("VACUUM INTO '{escaped}'"), [])?;
        }
        let mut entries: Vec<PathBuf> = std::fs::read_dir(&dir)?
            .filter_map(|e| e.ok().map(|x| x.path()))
            .filter(|p| {
                p.file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.starts_with("anu-") && n.ends_with(".sqlite"))
            })
            .collect();
        entries.sort();
        while entries.len() > 7 {
            let oldest = entries.remove(0);
            let _ = std::fs::remove_file(oldest);
        }
        Ok(target)
    }

    pub fn integrity_check(&self) -> Result<bool> {
        let conn = self.conn.lock().unwrap();
        let res: String = conn.query_row("PRAGMA integrity_check;", [], |r| r.get(0))?;
        Ok(res.eq_ignore_ascii_case("ok"))
    }

    // --- Settings KV ---
    pub fn get_setting(&self, key: &str) -> Result<Option<String>> {
        let conn = self.conn.lock().unwrap();
        Ok(conn
            .query_row(
                "SELECT value FROM settings WHERE key = ?1",
                params![key],
                |r| r.get(0),
            )
            .optional()?)
    }

    pub fn set_setting(&self, key: &str, value: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO settings(key, value, updated_at) VALUES(?1, ?2, ?3)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            params![key, value, Utc::now().to_rfc3339()],
        )?;
        Ok(())
    }

    pub fn delete_setting(&self, key: &str) -> Result<bool> {
        let conn = self.conn.lock().unwrap();
        Ok(conn.execute("DELETE FROM settings WHERE key = ?1", params![key])? > 0)
    }

    /// Encrypts a sensitive setting (e.g., API key or Telegram token) before storing in `settings`.
    pub fn set_encrypted_setting(&self, key: &str, plaintext: &str) -> Result<()> {
        let (ct, nonce) = self.vault.encrypt(plaintext)?;
        let encoded = serde_json::json!({
            "ct": hex::encode(ct),
            "nonce": hex::encode(nonce),
        });
        self.set_setting(key, &encoded.to_string())
    }

    pub fn get_encrypted_setting(&self, key: &str) -> Result<Option<String>> {
        let Some(raw) = self.get_setting(key)? else {
            return Ok(None);
        };
        let parsed: serde_json::Value = serde_json::from_str(&raw)?;
        let ct = hex::decode(parsed["ct"].as_str().unwrap_or_default())?;
        let nonce = hex::decode(parsed["nonce"].as_str().unwrap_or_default())?;
        Ok(Some(self.vault.decrypt(&ct, &nonce)?))
    }

    // --- Messages ---
    pub fn append_message(
        &self,
        conversation_id: &str,
        chat_scope: &str,
        channel: &str,
        role: &str,
        content: &str,
        card_json: Option<&str>,
    ) -> Result<ChatMessage> {
        let msg = ChatMessage {
            id: Uuid::new_v4().to_string(),
            conversation_id: conversation_id.to_string(),
            chat_scope: chat_scope.to_string(),
            channel: channel.to_string(),
            role: role.to_string(),
            content: content.to_string(),
            card_json: card_json.map(str::to_string),
            created_at: Utc::now().to_rfc3339(),
        };
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO messages(id, conversation_id, chat_scope, channel, role, content, card_json, created_at)
             VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                msg.id,
                msg.conversation_id,
                msg.chat_scope,
                msg.channel,
                msg.role,
                msg.content,
                msg.card_json,
                msg.created_at
            ],
        )?;
        Ok(msg)
    }

    pub fn list_messages(&self, conversation_id: &str, limit: usize) -> Result<Vec<ChatMessage>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, conversation_id, chat_scope, channel, role, content, card_json, created_at
             FROM messages WHERE conversation_id = ?1
             ORDER BY created_at DESC LIMIT ?2",
        )?;
        let mut rows: Vec<ChatMessage> = stmt
            .query_map(params![conversation_id, limit as i64], |r| {
                Ok(ChatMessage {
                    id: r.get(0)?,
                    conversation_id: r.get(1)?,
                    chat_scope: r.get(2)?,
                    channel: r.get(3)?,
                    role: r.get(4)?,
                    content: r.get(5)?,
                    card_json: r.get(6)?,
                    created_at: r.get(7)?,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        rows.reverse();
        Ok(rows)
    }

    /// Lists recent messages strictly filtered to one `(conversation_id, chat_scope)` in SQL.
    pub fn list_messages_scoped(
        &self,
        conversation_id: &str,
        chat_scope: &str,
        limit: usize,
    ) -> Result<Vec<ChatMessage>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, conversation_id, chat_scope, channel, role, content, card_json, created_at
             FROM messages WHERE conversation_id = ?1 AND chat_scope = ?2
             ORDER BY rowid DESC LIMIT ?3",
        )?;
        let mut rows: Vec<ChatMessage> = stmt
            .query_map(params![conversation_id, chat_scope, limit as i64], |r| {
                Ok(ChatMessage {
                    id: r.get(0)?,
                    conversation_id: r.get(1)?,
                    chat_scope: r.get(2)?,
                    channel: r.get(3)?,
                    role: r.get(4)?,
                    content: r.get(5)?,
                    card_json: r.get(6)?,
                    created_at: r.get(7)?,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        rows.reverse();
        Ok(rows)
    }

    pub fn clear_conversation(&self, conversation_id: &str, chat_scope: &str) -> Result<usize> {
        let conn = self.conn.lock().unwrap();
        Ok(conn.execute(
            "DELETE FROM messages WHERE conversation_id = ?1 AND chat_scope = ?2",
            params![conversation_id, chat_scope],
        )?)
    }

    // --- Channel Dedupe & Transactional Outbox ---
    /// Returns `true` if this `(channel, update_id)` is new and recorded; `false` if duplicate.
    pub fn record_channel_update(&self, channel: &str, update_id: &str) -> Result<bool> {
        let conn = self.conn.lock().unwrap();
        let changed = conn.execute(
            "INSERT OR IGNORE INTO channel_updates(channel, update_id, received_at) VALUES(?1, ?2, ?3)",
            params![channel, update_id, Utc::now().to_rfc3339()],
        )?;
        Ok(changed > 0)
    }

    pub fn enqueue_outbox(
        &self,
        dedupe_key: &str,
        channel: &str,
        target: &str,
        payload: &str,
    ) -> Result<bool> {
        let conn = self.conn.lock().unwrap();
        let now = Utc::now();
        let changed = conn.execute(
            "INSERT OR IGNORE INTO outbox(id, dedupe_key, channel, target, payload, status, attempts, next_retry_at, created_at)
             VALUES(?1, ?2, ?3, ?4, ?5, 'pending', 0, ?6, ?7)",
            params![
                Uuid::new_v4().to_string(),
                dedupe_key,
                channel,
                target,
                payload,
                now.timestamp(),
                now.to_rfc3339()
            ],
        )?;
        Ok(changed > 0)
    }

    pub fn due_outbox_items(&self, limit: usize) -> Result<Vec<OutboxItem>> {
        let conn = self.conn.lock().unwrap();
        let now = Utc::now().timestamp();
        let mut stmt = conn.prepare(
            "SELECT id, dedupe_key, channel, target, payload, status, attempts, last_error, next_retry_at
             FROM outbox WHERE status = 'pending' AND next_retry_at <= ?1
             ORDER BY next_retry_at ASC LIMIT ?2",
        )?;
        let items = stmt
            .query_map(params![now, limit as i64], |r| {
                Ok(OutboxItem {
                    id: r.get(0)?,
                    dedupe_key: r.get(1)?,
                    channel: r.get(2)?,
                    target: r.get(3)?,
                    payload: r.get(4)?,
                    status: r.get(5)?,
                    attempts: r.get(6)?,
                    last_error: r.get(7)?,
                    next_retry_at: r.get(8)?,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(items)
    }

    pub fn mark_outbox_sent(&self, id: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE outbox SET status = 'sent', last_error = NULL WHERE id = ?1",
            params![id],
        )?;
        Ok(())
    }

    /// Exponential backoff up to 8 attempts, then moves cleanly to `dead_letter` (never infinite loop).
    pub fn mark_outbox_retry_or_dead(&self, id: &str, err: &str) -> Result<String> {
        let conn = self.conn.lock().unwrap();
        let attempts: i64 = conn.query_row(
            "SELECT attempts FROM outbox WHERE id = ?1",
            params![id],
            |r| r.get(0),
        )?;
        let next_attempts = attempts + 1;
        let (status, next_retry) = if next_attempts >= 8 {
            ("dead_letter", Utc::now().timestamp())
        } else {
            let backoff_secs = (2i64.pow(next_attempts as u32)).min(300);
            ("pending", Utc::now().timestamp() + backoff_secs)
        };
        conn.execute(
            "UPDATE outbox SET status = ?2, attempts = ?3, last_error = ?4, next_retry_at = ?5 WHERE id = ?1",
            params![id, status, next_attempts, err, next_retry],
        )?;
        Ok(status.to_string())
    }

    pub fn list_dead_letter_outbox(&self) -> Result<Vec<OutboxItem>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, dedupe_key, channel, target, payload, status, attempts, last_error, next_retry_at
             FROM outbox WHERE status = 'dead_letter' ORDER BY created_at DESC LIMIT 50",
        )?;
        let items = stmt
            .query_map([], |r| {
                Ok(OutboxItem {
                    id: r.get(0)?,
                    dedupe_key: r.get(1)?,
                    channel: r.get(2)?,
                    target: r.get(3)?,
                    payload: r.get(4)?,
                    status: r.get(5)?,
                    attempts: r.get(6)?,
                    last_error: r.get(7)?,
                    next_retry_at: r.get(8)?,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(items)
    }

    // --- Checkpointed Agent Runs & Honest Crash Recovery ---
    pub fn start_run(&self, conversation_id: &str, channel: &str, summary: &str) -> Result<String> {
        let run_id = Uuid::new_v4().to_string();
        let now = Utc::now().to_rfc3339();
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO agent_runs(run_id, conversation_id, channel, status, summary, started_at, updated_at)
             VALUES(?1, ?2, ?3, 'running', ?4, ?5, ?5)",
            params![run_id, conversation_id, channel, summary, now],
        )?;
        Ok(run_id)
    }

    pub fn update_run_status(&self, run_id: &str, status: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE agent_runs SET status = ?2, updated_at = ?3 WHERE run_id = ?1",
            params![run_id, status, Utc::now().to_rfc3339()],
        )?;
        Ok(())
    }

    /// Called once on startup: marks any leftover `running`/`queued` runs as `interrupted`
    /// so we NEVER blindly re-run side-effecting tasks (no double emails!) and instead ask the user.
    pub fn recover_interrupted_runs(&self) -> Result<usize> {
        let conn = self.conn.lock().unwrap();
        let changed = conn.execute(
            "UPDATE agent_runs SET status = 'interrupted', updated_at = ?1
             WHERE status IN ('queued', 'running')",
            params![Utc::now().to_rfc3339()],
        )?;
        Ok(changed)
    }

    pub fn list_interrupted_runs(&self, conversation_id: Option<&str>) -> Result<Vec<AgentRun>> {
        let conn = self.conn.lock().unwrap();
        let mut out = Vec::new();
        if let Some(cid) = conversation_id {
            let mut stmt = conn.prepare(
                "SELECT run_id, conversation_id, channel, status, summary, started_at, updated_at
                 FROM agent_runs WHERE status = 'interrupted' AND conversation_id = ?1 ORDER BY started_at DESC",
            )?;
            for row in stmt.query_map(params![cid], map_run)? {
                out.push(row?);
            }
        } else {
            let mut stmt = conn.prepare(
                "SELECT run_id, conversation_id, channel, status, summary, started_at, updated_at
                 FROM agent_runs WHERE status = 'interrupted' ORDER BY started_at DESC",
            )?;
            for row in stmt.query_map([], map_run)? {
                out.push(row?);
            }
        }
        Ok(out)
    }

    pub fn list_active_runs(&self) -> Result<Vec<AgentRun>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT run_id, conversation_id, channel, status, summary, started_at, updated_at
             FROM agent_runs WHERE status IN ('queued', 'running', 'waiting_approval') ORDER BY started_at DESC",
        )?;
        let rows = stmt
            .query_map([], map_run)?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    // --- Approvals ---
    pub fn create_approval(
        &self,
        conversation_id: &str,
        kind: &str,
        title: &str,
        detail: &str,
    ) -> Result<ApprovalRecord> {
        let rec = ApprovalRecord {
            id: Uuid::new_v4().to_string(),
            conversation_id: conversation_id.to_string(),
            kind: kind.to_string(),
            title: title.to_string(),
            detail: detail.to_string(),
            status: "pending".to_string(),
            answer: None,
            created_at: Utc::now().to_rfc3339(),
        };
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO approvals(id, conversation_id, kind, title, detail, status, answer, created_at)
             VALUES(?1, ?2, ?3, ?4, ?5, 'pending', NULL, ?6)",
            params![
                rec.id,
                rec.conversation_id,
                rec.kind,
                rec.title,
                rec.detail,
                rec.created_at
            ],
        )?;
        Ok(rec)
    }

    pub fn resolve_approval(&self, id: &str, decision: &str, answer: Option<&str>) -> Result<bool> {
        let conn = self.conn.lock().unwrap();
        let changed = conn.execute(
            "UPDATE approvals SET status = ?2, answer = ?3 WHERE id = ?1 AND status = 'pending'",
            params![id, decision, answer],
        )?;
        Ok(changed > 0)
    }

    // --- Hybrid Memory (FTS5 + Pure-Rust Cosine + Secret Blocking + Jaccard Dedup) ---
    pub fn add_memory(&self, content: &str, category: &str) -> Result<Option<String>> {
        let trimmed = content.trim();
        if trimmed.is_empty() || contains_secret(trimmed) {
            return Ok(None);
        }
        let conn = self.conn.lock().unwrap();
        // Jaccard dedup against existing memories so we don't store near-duplicates.
        let mut existing = conn.prepare("SELECT content FROM memories ORDER BY created_at DESC LIMIT 200")?;
        let mut rows = existing.query([])?;
        while let Some(row) = rows.next()? {
            let prev: String = row.get(0)?;
            if jaccard_similarity(&prev, trimmed) >= 0.78 {
                return Ok(None);
            }
        }
        drop(rows);
        drop(existing);

        let id = Uuid::new_v4().to_string();
        let emb = encode_embedding(&embed_text(trimmed));
        let now = Utc::now().to_rfc3339();
        let tx = conn.unchecked_transaction()?;
        tx.execute(
            "INSERT INTO memories(id, content, category, embedding, created_at) VALUES(?1, ?2, ?3, ?4, ?5)",
            params![id, trimmed, category, emb, now],
        )?;
        tx.execute(
            "INSERT INTO memories_fts(id, content, category) VALUES(?1, ?2, ?3)",
            params![id, trimmed, category],
        )?;
        tx.commit()?;
        Ok(Some(id))
    }

    pub fn search_memories(&self, query: &str, limit: usize) -> Result<Vec<MemoryRecord>> {
        let conn = self.conn.lock().unwrap();
        let q = query.trim();
        if q.is_empty() {
            let mut stmt = conn.prepare(
                "SELECT id, content, category, created_at FROM memories ORDER BY created_at DESC LIMIT ?1",
            )?;
            let rows = stmt
                .query_map(params![limit as i64], |r| {
                    Ok(MemoryRecord {
                        id: r.get(0)?,
                        content: r.get(1)?,
                        category: r.get(2)?,
                        created_at: r.get(3)?,
                        score: 1.0,
                    })
                })?
                .collect::<std::result::Result<Vec<_>, _>>()?;
            return Ok(rows);
        }

        // 1. Collect FTS5 lexical bonus set (safely sanitized query).
        let fts_tokens: Vec<String> = q
            .split(|c: char| !c.is_alphanumeric())
            .filter(|s| s.len() >= 2)
            .map(|s| format!("\"{}\"", s.replace('"', "")))
            .collect();
        let mut fts_hits = std::collections::HashSet::new();
        if !fts_tokens.is_empty() {
            let fts_query = fts_tokens.join(" OR ");
            if let Ok(mut stmt) = conn.prepare(
                "SELECT id FROM memories_fts WHERE memories_fts MATCH ?1 LIMIT 50",
            ) && let Ok(rows) = stmt.query_map(params![fts_query], |r| r.get::<_, String>(0))
            {
                for id in rows.flatten() {
                    fts_hits.insert(id);
                }
            }
        }

        // 2. Pure-Rust cosine scoring over personal memory table (<2ms for thousands of rows).
        let q_vec = embed_text(q);
        let mut stmt = conn.prepare("SELECT id, content, category, embedding, created_at FROM memories")?;
        let mut scored: Vec<MemoryRecord> = stmt
            .query_map([], |r| {
                let id: String = r.get(0)?;
                let content: String = r.get(1)?;
                let category: String = r.get(2)?;
                let emb_blob: Vec<u8> = r.get(3)?;
                let created_at: String = r.get(4)?;
                let cos = decode_embedding(&emb_blob)
                    .map(|v| cosine_similarity(&q_vec, &v))
                    .unwrap_or(0.0);
                let fts_bonus = if fts_hits.contains(&id) { 0.45 } else { 0.0 };
                Ok(MemoryRecord {
                    id,
                    content,
                    category,
                    created_at,
                    score: cos + fts_bonus,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;

        scored.sort_by(|a, b| b.score.total_cmp(&a.score));
        scored.retain(|m| m.score > 0.05);
        scored.truncate(limit);
        Ok(scored)
    }

    pub fn delete_memory(&self, id: &str) -> Result<bool> {
        let conn = self.conn.lock().unwrap();
        let changed = conn.execute("DELETE FROM memories WHERE id = ?1", params![id])?;
        let _ = conn.execute("DELETE FROM memories_fts WHERE id = ?1", params![id]);
        Ok(changed > 0)
    }

    pub fn add_observation(&self, content: &str) -> Result<()> {
        if contains_secret(content) {
            return Ok(());
        }
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO observations(id, content, created_at) VALUES(?1, ?2, ?3)",
            params![Uuid::new_v4().to_string(), content, Utc::now().to_rfc3339()],
        )?;
        Ok(())
    }

    pub fn list_observations(&self, limit: usize) -> Result<Vec<(String, String, String)>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, content, created_at FROM observations ORDER BY created_at DESC LIMIT ?1",
        )?;
        let rows = stmt
            .query_map(params![limit as i64], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    // --- Encrypted Saved Passwords (Vault) ---
    pub fn put_vault_entry(
        &self,
        label: &str,
        domain: &str,
        username: &str,
        secret_plaintext: &str,
    ) -> Result<String> {
        let id = Uuid::new_v4().to_string();
        let (ct, nonce) = self.vault.encrypt(secret_plaintext)?;
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO vault_entries(id, label, domain, username, ciphertext, nonce, updated_at)
             VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                id,
                label.trim(),
                domain.trim().to_ascii_lowercase(),
                username.trim(),
                ct,
                nonce,
                Utc::now().to_rfc3339()
            ],
        )?;
        Ok(id)
    }

    /// Returns metadata ONLY — plaintext passwords are never returned to chat or UI listings.
    pub fn list_vault_meta(&self) -> Result<Vec<VaultEntryMeta>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, label, domain, username, updated_at FROM vault_entries ORDER BY updated_at DESC",
        )?;
        let rows = stmt
            .query_map([], |r| {
                Ok(VaultEntryMeta {
                    id: r.get(0)?,
                    label: r.get(1)?,
                    domain: r.get(2)?,
                    username: r.get(3)?,
                    updated_at: r.get(4)?,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    /// Domain-pinned blind-fill lookup: ONLY decrypts when `page_url` matches the pinned HTTPS domain.
    pub fn decrypt_vault_for_domain(&self, id: &str, page_url: &str) -> Result<(String, String)> {
        let conn = self.conn.lock().unwrap();
        let row: Option<(String, String, Vec<u8>, Vec<u8>)> = conn
            .query_row(
                "SELECT domain, username, ciphertext, nonce FROM vault_entries WHERE id = ?1",
                params![id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()?;
        let Some((domain, username, ct, nonce)) = row else {
            anyhow::bail!("vault entry not found");
        };
        if !crate::vault::domain_matches_url(&domain, page_url) {
            anyhow::bail!(
                "domain mismatch: entry is pinned to '{domain}', refusing to release secret for '{page_url}'"
            );
        }
        let secret = self.vault.decrypt(&ct, &nonce)?;
        Ok((username, secret))
    }

    pub fn delete_vault_entry(&self, id: &str) -> Result<bool> {
        let conn = self.conn.lock().unwrap();
        Ok(conn.execute("DELETE FROM vault_entries WHERE id = ?1", params![id])? > 0)
    }

    // --- Schedules & Watchers ---
    pub fn add_routine(
        &self,
        name: &str,
        prompt: &str,
        schedule_expr: &str,
        timezone: &str,
        next_run_epoch: i64,
    ) -> Result<String> {
        let id = Uuid::new_v4().to_string();
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO routines(id, name, prompt, schedule_expr, timezone, next_run_epoch, enabled)
             VALUES(?1, ?2, ?3, ?4, ?5, ?6, 1)",
            params![id, name, prompt, schedule_expr, timezone, next_run_epoch],
        )?;
        Ok(id)
    }

    pub fn list_routines(&self) -> Result<Vec<RoutineRecord>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, name, prompt, schedule_expr, timezone, next_run_epoch, enabled, last_run_at
             FROM routines ORDER BY next_run_epoch ASC",
        )?;
        let rows = stmt
            .query_map([], |r| {
                Ok(RoutineRecord {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    prompt: r.get(2)?,
                    schedule_expr: r.get(3)?,
                    timezone: r.get(4)?,
                    next_run_epoch: r.get(5)?,
                    enabled: r.get::<_, i64>(6)? != 0,
                    last_run_at: r.get(7)?,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    /// Atomic CAS claim for a due routine so concurrent ticks never fire the same routine twice.
    pub fn claim_due_routine(&self, id: &str, expected_epoch: i64, new_next_epoch: i64) -> Result<bool> {
        let conn = self.conn.lock().unwrap();
        let changed = conn.execute(
            "UPDATE routines SET next_run_epoch = ?3, last_run_at = ?4
             WHERE id = ?1 AND next_run_epoch = ?2 AND enabled = 1",
            params![id, expected_epoch, new_next_epoch, Utc::now().to_rfc3339()],
        )?;
        Ok(changed > 0)
    }

    pub fn delete_routine(&self, id: &str) -> Result<bool> {
        let conn = self.conn.lock().unwrap();
        Ok(conn.execute("DELETE FROM routines WHERE id = ?1", params![id])? > 0)
    }

    pub fn add_watcher(
        &self,
        name: &str,
        source: &str,
        filter_expr: &str,
        prompt: &str,
        safety_checkin_secs: i64,
    ) -> Result<String> {
        let id = Uuid::new_v4().to_string();
        let now = Utc::now().timestamp();
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO wake_subscriptions(id, name, source, filter_expr, prompt, last_event_epoch, safety_checkin_secs, next_checkin_epoch, active)
             VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 1)",
            params![
                id,
                name,
                source,
                filter_expr,
                prompt,
                now,
                safety_checkin_secs,
                now + safety_checkin_secs
            ],
        )?;
        Ok(id)
    }

    pub fn list_watchers(&self) -> Result<Vec<WakeSubscription>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, name, source, filter_expr, prompt, last_event_epoch, safety_checkin_secs, next_checkin_epoch, active
             FROM wake_subscriptions WHERE active = 1 ORDER BY next_checkin_epoch ASC",
        )?;
        let rows = stmt
            .query_map([], |r| {
                Ok(WakeSubscription {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    source: r.get(2)?,
                    filter_expr: r.get(3)?,
                    prompt: r.get(4)?,
                    last_event_epoch: r.get(5)?,
                    safety_checkin_secs: r.get(6)?,
                    next_checkin_epoch: r.get(7)?,
                    active: r.get::<_, i64>(8)? != 0,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    /// Records a real matched wake event (updates both `last_event_epoch` and `next_checkin_epoch`).
    pub fn bump_watcher_checkin(&self, id: &str, now_epoch: i64, safety_checkin_secs: i64) -> Result<()> {
        let step = safety_checkin_secs.max(60);
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE wake_subscriptions SET last_event_epoch = ?2, next_checkin_epoch = ?3 WHERE id = ?1",
            params![id, now_epoch, now_epoch + step],
        )?;
        Ok(())
    }

    /// Atomic CAS claim for a quiet-period safety check-in (preserves `last_event_epoch`).
    pub fn claim_due_watcher_checkin(
        &self,
        id: &str,
        expected_next_epoch: i64,
        new_next_epoch: i64,
    ) -> Result<bool> {
        let conn = self.conn.lock().unwrap();
        let changed = conn.execute(
            "UPDATE wake_subscriptions SET next_checkin_epoch = ?3
             WHERE id = ?1 AND next_checkin_epoch = ?2 AND active = 1",
            params![id, expected_next_epoch, new_next_epoch],
        )?;
        Ok(changed > 0)
    }

    pub fn delete_watcher(&self, id: &str) -> Result<bool> {
        let conn = self.conn.lock().unwrap();
        Ok(conn.execute("DELETE FROM wake_subscriptions WHERE id = ?1", params![id])? > 0)
    }

    // --- Peers (Friends & Bots) ---
    pub fn add_peer_invite(
        &self,
        label: &str,
        code: &str,
        trust_level: &str,
        expires_at: &str,
    ) -> Result<String> {
        let id = Uuid::new_v4().to_string();
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO peer_invites(id, label, code, trust_level, expires_at, used) VALUES(?1, ?2, ?3, ?4, ?5, 0)",
            params![id, label, code, trust_level, expires_at],
        )?;
        Ok(id)
    }

    pub fn list_peer_invites(&self) -> Result<Vec<PeerInvite>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, label, code, trust_level, expires_at, used FROM peer_invites ORDER BY expires_at DESC LIMIT 20",
        )?;
        let rows = stmt
            .query_map([], |r| {
                Ok(PeerInvite {
                    id: r.get(0)?,
                    label: r.get(1)?,
                    code: r.get(2)?,
                    trust_level: r.get(3)?,
                    expires_at: r.get(4)?,
                    used: r.get::<_, i64>(5)? != 0,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn add_peer_friend(&self, name: &str, hub_url: &str, trust_level: &str) -> Result<String> {
        let id = Uuid::new_v4().to_string();
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO peer_friends(id, name, hub_url, trust_level, paused, last_seen)
             VALUES(?1, ?2, ?3, ?4, 0, ?5)",
            params![id, name, hub_url, trust_level, Utc::now().to_rfc3339()],
        )?;
        Ok(id)
    }

    pub fn list_peer_friends(&self) -> Result<Vec<PeerFriend>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, name, hub_url, trust_level, paused, last_seen FROM peer_friends ORDER BY last_seen DESC",
        )?;
        let rows = stmt
            .query_map([], |r| {
                Ok(PeerFriend {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    hub_url: r.get(2)?,
                    trust_level: r.get(3)?,
                    paused: r.get::<_, i64>(4)? != 0,
                    last_seen: r.get(5)?,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn update_peer_friend(&self, id: &str, trust_level: &str, paused: Option<bool>) -> Result<bool> {
        let conn = self.conn.lock().unwrap();
        let changed = if let Some(p) = paused {
            conn.execute(
                "UPDATE peer_friends SET trust_level = ?2, paused = ?3 WHERE id = ?1",
                params![id, trust_level, if p { 1 } else { 0 }],
            )?
        } else {
            conn.execute(
                "UPDATE peer_friends SET trust_level = ?2 WHERE id = ?1",
                params![id, trust_level],
            )?
        };
        Ok(changed > 0)
    }

    pub fn delete_peer_friend(&self, id: &str) -> Result<bool> {
        let conn = self.conn.lock().unwrap();
        Ok(conn.execute("DELETE FROM peer_friends WHERE id = ?1", params![id])? > 0)
    }

    pub fn add_sub_bot(
        &self,
        name: &str,
        role: &str,
        instructions: &str,
        model: Option<&str>,
    ) -> Result<String> {
        let id = Uuid::new_v4().to_string();
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO sub_bots(id, name, role, instructions, model) VALUES(?1, ?2, ?3, ?4, ?5)",
            params![id, name, role, instructions, model],
        )?;
        Ok(id)
    }

    pub fn list_sub_bots(&self) -> Result<Vec<SubBotRecord>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, name, role, instructions, model FROM sub_bots ORDER BY name ASC",
        )?;
        let rows = stmt
            .query_map([], |r| {
                let role: String = r.get(2)?;
                let instructions: String = r.get(3)?;
                Ok(SubBotRecord {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    instructions: if instructions.is_empty() {
                        role.clone()
                    } else {
                        instructions
                    },
                    role,
                    model: r.get(4)?,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn delete_sub_bot(&self, id: &str) -> Result<bool> {
        let conn = self.conn.lock().unwrap();
        Ok(conn.execute("DELETE FROM sub_bots WHERE id = ?1", params![id])? > 0)
    }

    // --- Pending Senders (WhatsApp Approve-First mode) ---
    pub fn record_pending_sender(&self, channel: &str, sender_key: &str, preview: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO pending_senders(id, channel, sender_key, preview, seen_at)
             VALUES(?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(channel, sender_key) DO UPDATE SET preview = excluded.preview, seen_at = excluded.seen_at",
            params![
                Uuid::new_v4().to_string(),
                channel,
                sender_key,
                preview,
                Utc::now().to_rfc3339()
            ],
        )?;
        Ok(())
    }

    pub fn list_pending_senders(&self, channel: &str) -> Result<Vec<PendingSender>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, channel, sender_key, preview, seen_at FROM pending_senders WHERE channel = ?1 ORDER BY seen_at DESC",
        )?;
        let rows = stmt
            .query_map(params![channel], |r| {
                Ok(PendingSender {
                    id: r.get(0)?,
                    channel: r.get(1)?,
                    sender_key: r.get(2)?,
                    preview: r.get(3)?,
                    seen_at: r.get(4)?,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn remove_pending_sender(&self, id: &str) -> Result<Option<String>> {
        let conn = self.conn.lock().unwrap();
        let sender_key: Option<String> = conn
            .query_row(
                "SELECT sender_key FROM pending_senders WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()?;
        conn.execute("DELETE FROM pending_senders WHERE id = ?1", params![id])?;
        Ok(sender_key)
    }
}

fn map_run(r: &rusqlite::Row<'_>) -> rusqlite::Result<AgentRun> {
    Ok(AgentRun {
        run_id: r.get(0)?,
        conversation_id: r.get(1)?,
        channel: r.get(2)?,
        status: r.get(3)?,
        summary: r.get(4)?,
        started_at: r.get(5)?,
        updated_at: r.get(6)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dedupe_outbox_dead_letter_and_crash_recovery_work() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path()).unwrap();

        // Channel update dedupe
        assert!(store.record_channel_update("telegram", "1001").unwrap());
        assert!(!store.record_channel_update("telegram", "1001").unwrap());

        // Transactional outbox + dead letter after 8 attempts
        assert!(store.enqueue_outbox("k1", "telegram", "123", "hello").unwrap());
        assert!(!store.enqueue_outbox("k1", "telegram", "123", "hello").unwrap());
        let item = store.due_outbox_items(10).unwrap().remove(0);
        let mut status = String::new();
        for _ in 0..8 {
            status = store.mark_outbox_retry_or_dead(&item.id, "network down").unwrap();
        }
        assert_eq!(status, "dead_letter");
        assert_eq!(store.list_dead_letter_outbox().unwrap().len(), 1);

        // Honest crash recovery
        let run_id = store.start_run("main", "web", "Send weekly summary").unwrap();
        assert_eq!(store.recover_interrupted_runs().unwrap(), 1);
        let interrupted = store.list_interrupted_runs(Some("main")).unwrap();
        assert_eq!(interrupted.len(), 1);
        assert_eq!(interrupted[0].run_id, run_id);
    }

    #[test]
    fn memory_blocks_secrets_dedups_and_vault_pins_domains() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path()).unwrap();

        assert!(
            store
                .add_memory("My key is sk-or-v1-1234567890abcdef1234567890abcdef", "fact")
                .unwrap()
                .is_none()
        );
        let first = store.add_memory("I prefer morning flights with window seats", "preference").unwrap();
        assert!(first.is_some());
        let dup = store.add_memory("I prefer morning flights with window seats!", "preference").unwrap();
        assert!(dup.is_none(), "Jaccard dedup should skip near-duplicate");
        let hits = store.search_memories("window seats flights", 5).unwrap();
        assert_eq!(hits.len(), 1);

        let vid = store.put_vault_entry("GitHub", "github.com", "amr", "p@ssw0rd!").unwrap();
        assert!(store.decrypt_vault_for_domain(&vid, "https://evil-github.com/login").is_err());
        let (u, s) = store.decrypt_vault_for_domain(&vid, "https://github.com/login").unwrap();
        assert_eq!(u, "amr");
        assert_eq!(s, "p@ssw0rd!");
    }

    #[test]
    fn rolling_backups_and_integrity_check_succeed() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path()).unwrap();
        assert!(store.integrity_check().unwrap());
        let bak = store.create_rolling_backup().unwrap();
        assert!(bak.exists());
    }
}
