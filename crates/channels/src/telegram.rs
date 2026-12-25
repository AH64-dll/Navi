//! First-class zero-friction Telegram channel:
//! - Smart Paste extractor (accepts entire @BotFather reply paragraph)
//! - Long-polling by default (zero webhooks, zero open ports, zero SSL)
//! - 1-Tap `?start=claim_<token>` auto-owner claim + crisp SVG QR code
//! - HTML mode with automatic plain-text fallback on HTTP 400 (never drops replies)
//! - Typing heartbeat, 8s progress edit, `/stop` cancellation, strict group isolation
//! - Optional 2026 Telegram Managed Bot (`https://t.me/newbot/...`) helper.

use std::sync::{Arc, RwLock};
use std::time::Duration;

use anyhow::{Context, Result};
use regex::Regex;
use serde::{Deserialize, Serialize};
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

use anu_core::db::Store;
use anu_core::lock::generate_random_hex;
use anu_core::security::render_qr_svg;
use anu_runtime::agent::{AgentRuntime, TurnInput, is_cancelled_error};
use anu_runtime::skills::AgentRole;
use anu_runtime::wakes::match_wake_event;

use crate::formatting::{chunk_utf8_safe, escape_telegram_html};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TelegramStatus {
    pub state: String, // "disconnected" | "awaiting_claim" | "connected" | "error"
    pub bot_username: Option<String>,
    pub claim_url: Option<String>,
    pub claim_qr_svg: Option<String>,
    pub owner_id: Option<String>,
    pub managed_bot_url: Option<String>,
    pub last_error: Option<String>,
}

impl Default for TelegramStatus {
    fn default() -> Self {
        Self {
            state: "disconnected".into(),
            bot_username: None,
            claim_url: None,
            claim_qr_svg: None,
            owner_id: None,
            managed_bot_url: None,
            last_error: None,
        }
    }
}

/// Extracts a Telegram Bot API token even when the user pastes @BotFather's entire message!
pub fn extract_telegram_token(raw_input: &str) -> Option<String> {
    let re = Regex::new(r"\b(\d{8,12}:[A-Za-z0-9_-]{30,})\b").ok()?;
    re.captures(raw_input)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_string())
}

/// Builds a 2026 Telegram Managed Bot 1-tap creation deep link when a manager bot is configured.
pub fn build_managed_bot_url(manager_bot: &str, suggested_username: &str, display_name: &str) -> String {
    let mgr = manager_bot.trim().trim_start_matches('@');
    let uname = suggested_username.trim().trim_start_matches('@');
    format!(
        "https://t.me/newbot/{mgr}/{uname}?name={}",
        url::form_urlencoded::byte_serialize(display_name.as_bytes()).collect::<String>()
    )
}

#[derive(Clone)]
pub struct TelegramManager {
    store: Store,
    runtime: AgentRuntime,
    client: reqwest::Client,
    status: Arc<RwLock<TelegramStatus>>,
    claim_secret: Arc<RwLock<Option<String>>>,
    poller_cancel: Arc<RwLock<Option<CancellationToken>>>,
    _poller_task: Arc<RwLock<Option<JoinHandle<()>>>>,
}

impl TelegramManager {
    pub fn new(store: Store, runtime: AgentRuntime) -> Self {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(40))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            store,
            runtime,
            client,
            status: Arc::new(RwLock::new(TelegramStatus::default())),
            claim_secret: Arc::new(RwLock::new(None)),
            poller_cancel: Arc::new(RwLock::new(None)),
            _poller_task: Arc::new(RwLock::new(None)),
        }
    }

    pub fn status(&self) -> TelegramStatus {
        self.status.read().unwrap().clone()
    }

    /// Restores an already-configured Telegram bot automatically on startup.
    pub async fn restore_if_configured(&self) {
        let Ok(Some(token)) = self.store.get_encrypted_setting("telegram_token") else {
            return;
        };
        if token.trim().is_empty() {
            return;
        }
        let owner = self
            .store
            .get_setting("telegram_owner_id")
            .ok()
            .flatten()
            .filter(|s| !s.trim().is_empty());
        let username = self
            .store
            .get_setting("telegram_bot_username")
            .ok()
            .flatten()
            .filter(|s| !s.trim().is_empty());
        {
            let mut st = self.status.write().unwrap();
            st.bot_username = username;
            st.owner_id = owner.clone();
            st.state = if owner.is_some() {
                "connected".into()
            } else {
                "awaiting_claim".into()
            };
        }
        self.start_poller(token);
    }

    /// 25-second onboarding entry point: accepts entire @BotFather message OR raw token.
    pub async fn connect_from_paste(&self, raw_input: &str) -> Result<TelegramStatus> {
        let token = extract_telegram_token(raw_input).ok_or_else(|| {
            anyhow::anyhow!(
                "Could not find a Telegram bot token in what you pasted. Copy BotFather's reply after /newbot and paste it here."
            )
        })?;

        // 1. Live verify via `getMe`
        let me_url = format!("https://api.telegram.org/bot{token}/getMe");
        let resp: serde_json::Value = self
            .client
            .get(&me_url)
            .send()
            .await
            .context("Could not reach Telegram. Check your internet connection.")?
            .json()
            .await
            .context("Unexpected response from Telegram")?;

        if !resp["ok"].as_bool().unwrap_or(false) {
            anyhow::bail!("Telegram rejected that token. Double-check the message from @BotFather.");
        }
        let username = resp["result"]["username"]
            .as_str()
            .ok_or_else(|| anyhow::anyhow!("Bot username missing from Telegram response"))?
            .to_string();

        // 2. Clear any stale webhook so long-polling works cleanly behind home NAT/Wi-Fi.
        let _ = self
            .client
            .post(format!("https://api.telegram.org/bot{token}/deleteWebhook"))
            .json(&serde_json::json!({ "drop_pending_updates": false }))
            .send()
            .await;

        // 3. Register helpful slash menu commands automatically.
        let _ = self
            .client
            .post(format!("https://api.telegram.org/bot{token}/setMyCommands"))
            .json(&serde_json::json!({
                "commands": [
                    { "command": "start", "description": "Connect or wake Anu Bot" },
                    { "command": "stop", "description": "Stop the current reply or task" },
                    { "command": "status", "description": "Check Anu Bot status" },
                    { "command": "reset", "description": "Start a fresh chat context" }
                ]
            }))
            .send()
            .await;

        // 4. Persist encrypted token & mint 1-tap single-use claim URL + QR code.
        self.store.set_encrypted_setting("telegram_token", &token)?;
        self.store.set_setting("telegram_bot_username", &username)?;

        let claim_code = format!("claim_{}", generate_random_hex(12));
        let claim_url = format!("https://t.me/{username}?start={claim_code}");
        let claim_qr_svg = render_qr_svg(&claim_url).ok();

        *self.claim_secret.write().unwrap() = Some(claim_code);
        let owner_existing = self
            .store
            .get_setting("telegram_owner_id")
            .ok()
            .flatten()
            .filter(|s| !s.trim().is_empty());
        {
            let mut st = self.status.write().unwrap();
            st.state = if owner_existing.is_some() {
                "connected".into()
            } else {
                "awaiting_claim".into()
            };
            st.bot_username = Some(username);
            st.claim_url = Some(claim_url);
            st.claim_qr_svg = claim_qr_svg;
            st.owner_id = owner_existing;
            st.last_error = None;
        }

        self.start_poller(token);
        Ok(self.status())
    }

    pub fn disconnect(&self) -> Result<()> {
        if let Some(cancel) = self.poller_cancel.write().unwrap().take() {
            cancel.cancel();
        }
        *self.claim_secret.write().unwrap() = None;
        let _ = self.store.delete_setting("telegram_token");
        let _ = self.store.delete_setting("telegram_owner_id");
        let _ = self.store.delete_setting("telegram_bot_username");
        *self.status.write().unwrap() = TelegramStatus::default();
        Ok(())
    }

    /// Delivers a queued outbox message (e.g. retried reply or background routine notification).
    pub async fn deliver_outbox_message(&self, target_chat_id: &str, text: &str) -> Result<()> {
        let token = self
            .store
            .get_encrypted_setting("telegram_token")?
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| anyhow::anyhow!("Telegram is not connected"))?;
        let chat_id: i64 = target_chat_id
            .trim()
            .parse()
            .context("invalid Telegram chat_id in outbox")?;
        for chunk in chunk_utf8_safe(text, 3900) {
            self.send_html_with_plain_fallback(&token, chat_id, &chunk)
                .await?;
        }
        Ok(())
    }

    /// Returns the owner's private Telegram chat ID if connected.
    pub fn connected_owner_chat_id(&self) -> Option<String> {
        let st = self.status.read().unwrap();
        if st.state == "connected" {
            st.owner_id.clone().filter(|s| !s.trim().is_empty())
        } else {
            None
        }
    }

    fn start_poller(&self, token: String) {
        if let Some(prev) = self.poller_cancel.write().unwrap().take() {
            prev.cancel();
        }
        let cancel = CancellationToken::new();
        *self.poller_cancel.write().unwrap() = Some(cancel.clone());

        let mgr = self.clone();
        let handle = tokio::spawn(async move {
            mgr.poll_loop(token, cancel).await;
        });
        *self._poller_task.write().unwrap() = Some(handle);
    }

    async fn poll_loop(&self, token: String, cancel: CancellationToken) {
        let mut offset: i64 = 0;
        let mut backoff = Duration::from_secs(1);

        loop {
            if cancel.is_cancelled() {
                break;
            }
            let url = format!(
                "https://api.telegram.org/bot{token}/getUpdates?timeout=25&offset={offset}"
            );
            let req_fut = self.client.get(&url).send();
            let resp = tokio::select! {
                _ = cancel.cancelled() => break,
                r = req_fut => r,
            };

            match resp {
                Ok(r) if r.status().as_u16() == 409 => {
                    {
                        let mut st = self.status.write().unwrap();
                        st.state = "error".into();
                        st.last_error = Some(
                            "Another copy of Anu Bot (or another tool) is already using this Telegram bot token (409 Conflict). Stop the other instance to reconnect.".into()
                        );
                    }
                    tokio::time::sleep(Duration::from_secs(10)).await;
                }
                Ok(r) if r.status().is_success() => {
                    backoff = Duration::from_secs(1);
                    if let Ok(val) = r.json::<serde_json::Value>().await
                        && let Some(updates) = val["result"].as_array()
                    {
                        for upd in updates {
                            let uid = upd["update_id"].as_i64().unwrap_or(0);
                            if uid >= offset {
                                offset = uid + 1;
                            }
                            if let Err(e) = self.handle_update(&token, upd).await {
                                tracing::warn!(err = %e, "telegram update error");
                            }
                        }
                    }
                }
                Ok(r) => {
                    tracing::warn!(status = r.status().as_u16(), "telegram getUpdates non-200");
                    tokio::time::sleep(backoff).await;
                    backoff = (backoff * 2).min(Duration::from_secs(30));
                }
                Err(e) => {
                    tracing::warn!(err = %e, "telegram network error, retrying");
                    tokio::time::sleep(backoff).await;
                    backoff = (backoff * 2).min(Duration::from_secs(30));
                }
            }
        }
    }

    async fn handle_update(&self, token: &str, upd: &serde_json::Value) -> Result<()> {
        let uid = upd["update_id"].as_i64().unwrap_or(0).to_string();
        if !self.store.record_channel_update("telegram", &uid)? {
            return Ok(());
        }

        let Some(msg) = upd.get("message") else {
            return Ok(());
        };
        let chat_id = msg["chat"]["id"].as_i64().unwrap_or(0);
        let chat_type = msg["chat"]["type"].as_str().unwrap_or("private");
        let from_id = msg["from"]["id"].as_i64().unwrap_or(0).to_string();
        let is_group = chat_type != "private";

        // Handle voice notes politely instead of silently ignoring!
        if msg.get("voice").is_some() && msg.get("text").is_none() {
            self.send_html_with_plain_fallback(
                token,
                chat_id,
                "I received your voice note! Voice transcription isn't turned on yet — enable it in Connections -> Voice to transcribe voice messages automatically.",
            )
            .await?;
            return Ok(());
        }

        let Some(text) = msg["text"].as_str().map(str::trim).filter(|s| !s.is_empty()) else {
            return Ok(());
        };

        // 1-Tap Auto-Owner Claim: `/start claim_<single_use_token>`
        if let Some(arg) = text.strip_prefix("/start").map(str::trim)
            && !arg.is_empty()
            && !is_group
        {
            let expected = self.claim_secret.read().unwrap().clone();
            if expected.as_deref() == Some(arg) {
                self.store.set_setting("telegram_owner_id", &from_id)?;
                *self.claim_secret.write().unwrap() = None;
                {
                    let mut st = self.status.write().unwrap();
                    st.state = "connected".into();
                    st.owner_id = Some(from_id.clone());
                    st.last_error = None;
                }
                self.send_html_with_plain_fallback(
                    token,
                    chat_id,
                    "Connected! You are now the sole owner of this Anu Bot. Say hi anytime.",
                )
                .await?;
                return Ok(());
            }
        }

        // Ownership enforcement (zero strangers ever get access to private DMs!)
        let owner_id = self.store.get_setting("telegram_owner_id")?.unwrap_or_default();
        if owner_id.is_empty() {
            if !is_group {
                self.send_html_with_plain_fallback(
                    token,
                    chat_id,
                    "Please tap the 'Open My Bot in Telegram' button in Anu Bot Setup to pair this chat securely.",
                )
                .await?;
            }
            return Ok(());
        }

        if !is_group && from_id != owner_id {
            return Ok(());
        }

        // Strict Group Chat Safety: ignore groups unless explicitly mentioned by @bot_username
        let bot_username = self
            .status
            .read()
            .unwrap()
            .bot_username
            .clone()
            .unwrap_or_default();
        if is_group {
            let mention = format!("@{}", bot_username.to_lowercase());
            if bot_username.is_empty() || !text.to_lowercase().contains(&mention) {
                return Ok(());
            }
        }

        let conv_id = if is_group {
            format!("tg_group_{chat_id}")
        } else {
            "main".to_string()
        };
        let chat_scope = if is_group {
            format!("group:tg:{chat_id}")
        } else {
            "private_dm".to_string()
        };

        // Instant `/stop` cancellation
        if text == "/stop" {
            let stopped = self.runtime.cancel_conversation(&conv_id);
            let reply = if stopped {
                "Stopped the current task."
            } else {
                "Nothing is running right now."
            };
            self.send_html_with_plain_fallback(token, chat_id, reply)
                .await?;
            return Ok(());
        }
        if text == "/status" {
            let busy = self.runtime.is_busy(&conv_id);
            let msg = if busy {
                "Anu Bot is online and working on your current request. Send /stop to cancel it."
            } else {
                "Anu Bot is online and ready."
            };
            self.send_html_with_plain_fallback(token, chat_id, msg)
                .await?;
            return Ok(());
        }
        if text == "/reset" {
            let _ = self.runtime.cancel_conversation(&conv_id);
            let _ = self.store.clear_conversation(&conv_id, &chat_scope);
            self.send_html_with_plain_fallback(
                token,
                chat_id,
                "Started a fresh chat context. Your saved memories and passwords are still intact.",
            )
            .await?;
            return Ok(());
        }

        // Fire matching wake subscriptions for owner DMs without blocking the reply.
        if !is_group
            && let Ok(watchers) = match_wake_event(&self.store, "telegram", text)
        {
            for w in watchers {
                self.runtime.spawn_background_task(
                    format!("Watcher triggered: {}", w.name),
                    format!("{}\n\nTriggering Telegram message:\n{text}", w.prompt),
                );
            }
        }

        // Spawn turn execution so poll_loop keeps polling and `/stop` can cancel immediately!
        let mgr = self.clone();
        let tok = token.to_string();
        let user_text = text.to_string();
        let dedupe_base = format!("tg:{chat_id}:{uid}");
        tokio::spawn(async move {
            let typing_cancel = CancellationToken::new();
            {
                let tc = typing_cancel.clone();
                let client = mgr.client.clone();
                let tok_typing = tok.clone();
                tokio::spawn(async move {
                    loop {
                        let _ = client
                            .post(format!(
                                "https://api.telegram.org/bot{tok_typing}/sendChatAction"
                            ))
                            .json(&serde_json::json!({ "chat_id": chat_id, "action": "typing" }))
                            .send()
                            .await;
                        tokio::select! {
                            _ = tc.cancelled() => break,
                            _ = tokio::time::sleep(Duration::from_secs(4)) => {}
                        }
                    }
                });
            }

            let res = mgr
                .runtime
                .run_turn(
                    TurnInput {
                        conversation_id: conv_id,
                        chat_scope,
                        channel: "telegram".into(),
                        user_message: user_text,
                        role: AgentRole::MainAgent,
                    },
                    None,
                )
                .await;
            typing_cancel.cancel();

            let reply = match res {
                Ok(out) => out.reply_text,
                Err(e) if is_cancelled_error(&e) => return,
                Err(e) => format!("I hit a snag: {e}"),
            };

            // Deliver immediately; on transient network failure enqueue in transactional outbox for automatic retry.
            for (idx, chunk) in chunk_utf8_safe(&reply, 3900).into_iter().enumerate() {
                if let Err(err) = mgr
                    .send_html_with_plain_fallback(&tok, chat_id, &chunk)
                    .await
                {
                    tracing::warn!(err = %err, "telegram send failed; queuing in SQLite outbox");
                    let _ = mgr.store.enqueue_outbox(
                        &format!("{dedupe_base}:{idx}"),
                        "telegram",
                        &chat_id.to_string(),
                        &chunk,
                    );
                }
            }
        });
        Ok(())
    }

    /// Sends formatted HTML and automatically retries as plain text on HTTP 400 so NO reply is ever dropped.
    pub async fn send_html_with_plain_fallback(
        &self,
        token: &str,
        chat_id: i64,
        text: &str,
    ) -> Result<()> {
        let url = format!("https://api.telegram.org/bot{token}/sendMessage");
        let escaped = escape_telegram_html(text);
        let resp = self
            .client
            .post(&url)
            .json(&serde_json::json!({
                "chat_id": chat_id,
                "text": escaped,
                "parse_mode": "HTML"
            }))
            .send()
            .await?;

        if resp.status().as_u16() == 400 {
            let fallback = self
                .client
                .post(&url)
                .json(&serde_json::json!({
                    "chat_id": chat_id,
                    "text": text
                }))
                .send()
                .await?;
            if !fallback.status().is_success() {
                anyhow::bail!("Telegram plain fallback failed with HTTP {}", fallback.status().as_u16());
            }
            return Ok(());
        }
        if !resp.status().is_success() {
            anyhow::bail!("Telegram sendMessage failed with HTTP {}", resp.status().as_u16());
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn smart_paste_extracts_token_from_full_botfather_paragraph() {
        let pasted = "Done! Congratulations on your new bot. You will find it at t.me/MyAnuBot.\n\
                      Use this token to access the HTTP API:\n\
                      7123456789:AAH_aBcDeFgHiJkLmNoPqRsTuVwXyZ01234\n\
                      Keep your token secure and store it safely!";
        assert_eq!(
            extract_telegram_token(pasted).as_deref(),
            Some("7123456789:AAH_aBcDeFgHiJkLmNoPqRsTuVwXyZ01234")
        );
        assert!(extract_telegram_token("no token here").is_none());
    }

    #[test]
    fn managed_bot_url_formats_cleanly() {
        let url = build_managed_bot_url("@AnuSetupBot", "amr_anu_bot", "My Anu");
        assert_eq!(url, "https://t.me/newbot/AnuSetupBot/amr_anu_bot?name=My+Anu");
    }
}
