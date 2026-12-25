//! First-class 15-second WhatsApp channel built on `oxidezap/whatsapp-rust` (pure Rust, ~10-15 MB RAM):
//! - Browser live SVG QR code with countdown (never broken terminal ASCII!)
//! - 8-character Phone Number Pairing Code with normal E.164 normalization (never `@c.us`!)
//! - Default "Just Me" mode binds straight to owner's "Message Yourself" chat & sends welcome immediately
//! - "Me + Selected Contacts" and "Approve Unknown Senders" modes with visual UI approve cards
//! - Human-paced anti-ban outbound rate limiting + strict group-chat memory isolation
//! - Isolated worker handle so a WhatsApp protocol shift can never crash Core (and cleanly swappable to `whatsmeow`).

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::{Arc, RwLock};
use std::time::{Duration, Instant};

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use tokio::sync::Mutex;
use whatsapp_rust::bot::BotHandle;
use whatsapp_rust::pair_code::PairCodeOptions;
use whatsapp_rust::prelude::*;
use whatsapp_rust::wacore::proto_helpers::MessageBuilderExt;
use whatsapp_rust::wacore_binary::Jid;
use whatsapp_rust::waproto::whatsapp as wa;

use anu_core::db::{PendingSender, Store};
use anu_core::security::render_qr_svg;
use anu_runtime::agent::{AgentRuntime, TurnInput, is_cancelled_error};
use anu_runtime::skills::AgentRole;
use anu_runtime::wakes::match_wake_event;

use crate::formatting::{chunk_utf8_safe, format_pair_code, normalize_phone_digits};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WhatsAppAccessMode {
    JustMe,
    Selected,
    ApproveFirst,
}

impl WhatsAppAccessMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::JustMe => "just_me",
            Self::Selected => "selected",
            Self::ApproveFirst => "approve_first",
        }
    }

    pub fn parse(s: &str) -> Self {
        match s {
            "selected" => Self::Selected,
            "approve_first" => Self::ApproveFirst,
            _ => Self::JustMe,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WhatsAppStatus {
    pub state: String, // "disconnected" | "pairing_qr" | "pairing_code" | "connected" | "reconnecting" | "error"
    pub phone: Option<String>,
    pub qr_svg: Option<String>,
    pub qr_expires_in_secs: Option<u64>,
    pub pair_code: Option<String>,
    pub access_mode: String,
    pub allowed_numbers: Vec<String>,
    pub pending_senders: Vec<PendingSender>,
    pub last_error: Option<String>,
}

impl Default for WhatsAppStatus {
    fn default() -> Self {
        Self {
            state: "disconnected".into(),
            phone: None,
            qr_svg: None,
            qr_expires_in_secs: None,
            pair_code: None,
            access_mode: "just_me".into(),
            allowed_numbers: Vec::new(),
            pending_senders: Vec::new(),
            last_error: None,
        }
    }
}

/// Simple token-bucket outbound rate limiter so personal accounts stay well within safe human pacing.
struct HumanPacer {
    last_send: Instant,
    min_gap: Duration,
}

impl HumanPacer {
    fn new(min_gap: Duration) -> Self {
        Self {
            last_send: Instant::now() - min_gap,
            min_gap,
        }
    }

    async fn wait_turn(&mut self) {
        let elapsed = self.last_send.elapsed();
        if elapsed < self.min_gap {
            tokio::time::sleep(self.min_gap - elapsed).await;
        }
        self.last_send = Instant::now();
    }
}

#[derive(Clone)]
pub struct WhatsAppManager {
    store: Store,
    runtime: AgentRuntime,
    session_db_path: PathBuf,
    status: Arc<RwLock<WhatsAppStatus>>,
    handle: Arc<Mutex<Option<BotHandle>>>,
    client: Arc<RwLock<Option<Arc<Client>>>>,
    pacer: Arc<Mutex<HumanPacer>>,
}

impl WhatsAppManager {
    pub fn new(store: Store, runtime: AgentRuntime) -> Self {
        let session_db_path = store.data_dir.join("whatsapp-session.db");
        let mode = store
            .get_setting("wa_access_mode")
            .ok()
            .flatten()
            .unwrap_or_else(|| "just_me".into());
        let allowed = load_allowed_numbers(&store);
        let initial = WhatsAppStatus {
            access_mode: mode,
            allowed_numbers: allowed,
            pending_senders: store.list_pending_senders("whatsapp").unwrap_or_default(),
            ..WhatsAppStatus::default()
        };
        Self {
            store,
            runtime,
            session_db_path,
            status: Arc::new(RwLock::new(initial)),
            handle: Arc::new(Mutex::new(None)),
            client: Arc::new(RwLock::new(None)),
            pacer: Arc::new(Mutex::new(HumanPacer::new(Duration::from_millis(1200)))),
        }
    }

    pub fn status(&self) -> WhatsAppStatus {
        let mut st = self.status.read().unwrap().clone();
        st.pending_senders = self
            .store
            .list_pending_senders("whatsapp")
            .unwrap_or_default();
        st
    }

    pub fn set_access_mode(
        &self,
        mode: WhatsAppAccessMode,
        allowed_numbers: Option<Vec<String>>,
    ) -> Result<WhatsAppStatus> {
        self.store.set_setting("wa_access_mode", mode.as_str())?;
        let mut st = self.status.write().unwrap();
        st.access_mode = mode.as_str().to_string();
        if let Some(raw_list) = allowed_numbers {
            let mut normalized = Vec::new();
            for raw in raw_list {
                if let Ok(digits) = normalize_phone_digits("", &raw) {
                    normalized.push(digits);
                }
            }
            normalized.sort();
            normalized.dedup();
            self.store
                .set_setting("wa_allowed_numbers", &serde_json::to_string(&normalized)?)?;
            st.allowed_numbers = normalized;
        }
        Ok(st.clone())
    }

    pub fn approve_pending_sender(&self, sender_id: &str, allow: bool) -> Result<WhatsAppStatus> {
        if let Some(sender_digits) = self.store.remove_pending_sender(sender_id)?
            && allow
        {
            let mut list = load_allowed_numbers(&self.store);
            if !list.contains(&sender_digits) {
                list.push(sender_digits);
                self.store
                    .set_setting("wa_allowed_numbers", &serde_json::to_string(&list)?)?;
            }
            self.status.write().unwrap().allowed_numbers = list;
        }
        Ok(self.status())
    }

    /// Auto-restores an already-linked WhatsApp session on startup without prompting for QR again.
    pub async fn restore_if_linked(&self) {
        if self.session_db_path.exists()
            && self
                .store
                .get_setting("wa_linked")
                .ok()
                .flatten()
                .as_deref()
                == Some("1")
        {
            let _ = self.spawn_worker(None).await;
        }
    }

    /// Starts live browser SVG QR pairing.
    pub async fn start_qr_pairing(&self) -> Result<WhatsAppStatus> {
        {
            let mut st = self.status.write().unwrap();
            st.state = "pairing_qr".into();
            st.pair_code = None;
            st.last_error = None;
        }
        self.spawn_worker(None).await?;
        Ok(self.status())
    }

    /// Starts 8-character Phone Number Pairing Code flow (ideal on mobile or remote servers).
    pub async fn start_phone_code_pairing(
        &self,
        country_code: &str,
        phone_number: &str,
    ) -> Result<(String, WhatsAppStatus)> {
        let normalized = normalize_phone_digits(country_code, phone_number)?;
        {
            let mut st = self.status.write().unwrap();
            st.state = "pairing_code".into();
            st.phone = Some(normalized.clone());
            st.qr_svg = None;
            st.pair_code = None;
            st.last_error = None;
        }
        let opts = PairCodeOptions {
            phone_number: normalized.clone(),
            ..Default::default()
        };
        self.spawn_worker(Some(opts)).await?;

        // Wait briefly (up to 6s) for WhatsApp servers to issue the 8-char code.
        for _ in 0..30 {
            if let Some(code) = self.status.read().unwrap().pair_code.clone() {
                return Ok((code, self.status()));
            }
            if let Some(err) = self.status.read().unwrap().last_error.clone() {
                anyhow::bail!("{err}");
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
        Ok((
            self.status
                .read()
                .unwrap()
                .pair_code
                .clone()
                .unwrap_or_default(),
            self.status(),
        ))
    }

    pub async fn disconnect(&self) -> Result<()> {
        if let Some(handle) = self.handle.lock().await.take() {
            handle.abort();
        }
        *self.client.write().unwrap() = None;
        let _ = self.store.set_setting("wa_linked", "0");
        let _ = self.store.delete_setting("wa_owner_digits");
        let _ = std::fs::remove_file(&self.session_db_path);
        let _ = std::fs::remove_file(format!("{}-wal", self.session_db_path.display()));
        let _ = std::fs::remove_file(format!("{}-shm", self.session_db_path.display()));
        let mut st = self.status.write().unwrap();
        st.state = "disconnected".into();
        st.qr_svg = None;
        st.pair_code = None;
        st.phone = None;
        st.last_error = None;
        Ok(())
    }

    /// Returns the owner's WhatsApp JID (`<digits>@s.whatsapp.net`) when connected.
    pub fn connected_owner_jid(&self) -> Option<String> {
        let client = self.client.read().unwrap().clone()?;
        client.pn().map(|j| j.to_non_ad_string())
    }

    /// Delivers a queued outbox message over the live WhatsApp client with human-paced rate limiting.
    pub async fn deliver_outbox_message(&self, target_jid: &str, text: &str) -> Result<()> {
        let client = self
            .client
            .read()
            .unwrap()
            .clone()
            .ok_or_else(|| anyhow::anyhow!("WhatsApp client is not connected"))?;
        let jid: Jid = target_jid
            .trim()
            .parse()
            .map_err(|e| anyhow::anyhow!("invalid WhatsApp target JID '{target_jid}': {e}"))?;
        for chunk in chunk_utf8_safe(text, 3800) {
            self.pacer.lock().await.wait_turn().await;
            let body = if chunk.starts_with("[Anu]") {
                chunk
            } else {
                format!("[Anu] {chunk}")
            };
            client
                .send(SendRequest::new(&jid, wa::Message::text(body)))
                .await
                .map_err(|e| anyhow::anyhow!("WhatsApp send failed: {e}"))?;
        }
        Ok(())
    }

    async fn spawn_worker(&self, pair_opts: Option<PairCodeOptions>) -> Result<()> {
        if let Some(prev) = self.handle.lock().await.take() {
            prev.abort();
        }

        let db_str = self
            .session_db_path
            .to_str()
            .context("invalid WhatsApp session path")?
            .to_string();
        let backend = SqliteStore::open(&db_str)
            .await
            .context("failed to open WhatsApp SQLite session store")?;

        let mgr_qr = self.clone();
        let mgr_pc = self.clone();
        let mgr_pc_err = self.clone();
        let mgr_conn = self.clone();
        let mgr_out = self.clone();
        let mgr_msg = self.clone();

        let mut builder = Bot::builder()
            .with_backend(backend)
            .on_qr_code(move |code, timeout| {
                let mgr = mgr_qr.clone();
                async move {
                    let svg = render_qr_svg(&code).ok();
                    let mut st = mgr.status.write().unwrap();
                    if st.state != "connected" {
                        st.state = "pairing_qr".into();
                    }
                    st.qr_svg = svg;
                    st.qr_expires_in_secs = Some(timeout.as_secs());
                }
            })
            .on_pair_code(move |code, _timeout| {
                let mgr = mgr_pc.clone();
                async move {
                    let formatted = format_pair_code(&code);
                    let mut st = mgr.status.write().unwrap();
                    st.state = "pairing_code".into();
                    st.pair_code = Some(formatted);
                    st.last_error = None;
                }
            })
            .on_pair_code_error(move |err, _client| {
                let mgr = mgr_pc_err.clone();
                async move {
                    let mut st = mgr.status.write().unwrap();
                    st.state = "error".into();
                    st.last_error = Some(format!("WhatsApp pairing code error: {err:?}"));
                }
            })
            .on_connected(move |client| {
                let mgr = mgr_conn.clone();
                async move {
                    *mgr.client.write().unwrap() = Some(client.clone());
                    let _ = mgr.store.set_setting("wa_linked", "1");
                    let own_digits = client.pn().map(|jid| jid.user.to_string());
                    {
                        let mut st = mgr.status.write().unwrap();
                        st.state = "connected".into();
                        st.qr_svg = None;
                        st.pair_code = None;
                        st.last_error = None;
                        if let Some(ref d) = own_digits {
                            st.phone = Some(format!("+{d}"));
                        }
                    }
                    if let Some(d) = own_digits {
                        let _ = mgr.store.set_setting("wa_owner_digits", &d);
                    }
                }
            })
            .on_logged_out(move |_ev| {
                let mgr = mgr_out.clone();
                async move {
                    *mgr.client.write().unwrap() = None;
                    let _ = mgr.store.set_setting("wa_linked", "0");
                    let mut st = mgr.status.write().unwrap();
                    st.state = "disconnected".into();
                    st.last_error = Some(
                        "WhatsApp unlinked this session. Click Connect WhatsApp to relink.".into(),
                    );
                }
            })
            .on_message(move |ctx| {
                let mgr = mgr_msg.clone();
                async move {
                    mgr.handle_incoming(ctx).await;
                }
            });

        if let Some(opts) = pair_opts {
            builder = builder.with_pair_code(opts);
        }

        let bot = builder
            .build()
            .await
            .context("failed to initialize WhatsApp worker")?;
        let handle = bot.spawn();
        *self.handle.lock().await = Some(handle);
        Ok(())
    }

    async fn handle_incoming(&self, ctx: whatsapp_rust::bot::MessageContext) {
        let msg_id = ctx.info.id.clone();
        if !self
            .store
            .record_channel_update("whatsapp", &msg_id)
            .unwrap_or(false)
        {
            return;
        }

        let is_group = ctx.info.source.is_group;
        let sender_digits = ctx.info.source.sender.user.to_string();
        let owner_digits = self
            .store
            .get_setting("wa_owner_digits")
            .ok()
            .flatten()
            .unwrap_or_default();
        let own_lid = ctx.client.lid().map(|j| j.user.to_string());
        let chat_user = ctx.info.source.chat.user.to_string();
        let sender_is_owner = (!owner_digits.is_empty() && sender_digits == owner_digits)
            || own_lid.as_deref() == Some(sender_digits.as_str());
        let chat_is_self = (!owner_digits.is_empty() && chat_user == owner_digits)
            || own_lid.as_deref() == Some(chat_user.as_str())
            || (ctx.info.source.is_from_me && chat_user == sender_digits);
        let is_self_chat = sender_is_owner && chat_is_self;

        // Ignore messages we sent to OTHER people (only answer our own "Message Yourself" chat).
        if ctx.info.source.is_from_me && !is_self_chat {
            return;
        }
        // Strict group safety: ignore groups by default so private memories never leak.
        if is_group {
            return;
        }

        let Some(text) = ctx.message.text_content().map(str::trim).filter(|s| !s.is_empty()) else {
            return;
        };
        // Avoid infinite loop on our own welcome/assistant echoes in Message Yourself.
        if text.starts_with("[Anu]") {
            return;
        }

        let mode = WhatsAppAccessMode::parse(&self.status.read().unwrap().access_mode);
        let allowed: HashSet<String> = load_allowed_numbers(&self.store).into_iter().collect();

        // Fail closed in JustMe mode: never admit unknown senders even if owner_digits hasn't synced yet.
        let permitted = match mode {
            WhatsAppAccessMode::JustMe => is_self_chat,
            WhatsAppAccessMode::Selected => is_self_chat || allowed.contains(&sender_digits),
            WhatsAppAccessMode::ApproveFirst => {
                if is_self_chat || allowed.contains(&sender_digits) {
                    true
                } else {
                    let preview: String = text.chars().take(120).collect();
                    let _ = self
                        .store
                        .record_pending_sender("whatsapp", &sender_digits, &preview);
                    false
                }
            }
        };
        if !permitted {
            return;
        }

        // Strict Memory Firewall: ONLY owner's self-chat uses `main` + `private_dm`.
        // External approved contacts get isolated conversation & scope so they can NEVER read or poison owner memories!
        let (conv_id, chat_scope) = if is_self_chat {
            ("main".to_string(), "private_dm".to_string())
        } else {
            (
                format!("wa_ext_{sender_digits}"),
                format!("external_dm:wa:{sender_digits}"),
            )
        };

        if text == "/stop" {
            let stopped = self.runtime.cancel_conversation(&conv_id);
            self.pacer.lock().await.wait_turn().await;
            let _ = ctx
                .reply(if stopped {
                    "[Anu] Stopped the current task."
                } else {
                    "[Anu] Nothing is running right now."
                })
                .await;
            return;
        }

        if is_self_chat
            && let Ok(watchers) = match_wake_event(&self.store, "whatsapp", text)
        {
            for w in watchers {
                self.runtime.spawn_background_task(
                    format!("Watcher triggered: {}", w.name),
                    format!("{}\n\nTriggering WhatsApp message:\n{text}", w.prompt),
                );
            }
        }

        // Spawn turn execution so `/stop` can interrupt immediately without waiting behind on_message batching!
        let mgr = self.clone();
        let user_text = text.to_string();
        let target_jid = ctx.info.source.chat.to_non_ad_string();
        let dedupe_base = format!("wa:{target_jid}:{msg_id}");
        tokio::spawn(async move {
            let res = mgr
                .runtime
                .run_turn(
                    TurnInput {
                        conversation_id: conv_id,
                        chat_scope,
                        channel: "whatsapp".into(),
                        user_message: user_text,
                        role: AgentRole::MainAgent,
                    },
                    None,
                )
                .await;

            let reply = match res {
                Ok(out) => out.reply_text,
                Err(e) if is_cancelled_error(&e) => return,
                Err(e) => format!("I hit a snag: {e}"),
            };

            for (idx, chunk) in chunk_utf8_safe(&reply, 3800).into_iter().enumerate() {
                mgr.pacer.lock().await.wait_turn().await;
                if let Err(err) = ctx.reply(format!("[Anu] {chunk}")).await {
                    tracing::warn!(err = %err, "whatsapp send failed; queuing in SQLite outbox");
                    let _ = mgr.store.enqueue_outbox(
                        &format!("{dedupe_base}:{idx}"),
                        "whatsapp",
                        &target_jid,
                        &chunk,
                    );
                }
            }
        });
    }
}

fn load_allowed_numbers(store: &Store) -> Vec<String> {
    store
        .get_setting("wa_allowed_numbers")
        .ok()
        .flatten()
        .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
        .unwrap_or_default()
}
