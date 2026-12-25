//! Shared application state for the single `anu-bot` binary.

use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use anyhow::Result;
use serde::{Deserialize, Serialize};

use anu_brains::byok::{ByokDriver, ByokProvider, detect_provider_from_key};
use anu_brains::harness::{HarnessDriver, HarnessKind};
use anu_brains::{BrainDriver, BrainRouter};
use anu_channels::telegram::TelegramManager;
use anu_channels::whatsapp::WhatsAppManager;
use anu_core::db::Store;
use anu_core::doctor::{CheckStatus, DoctorCheck, DoctorReport, run_core_diagnostics};
use anu_core::policy::{PolicyEngine, SafetyPreset};
use anu_core::security::{LocalSecurityConfig, redact_secrets};
use anu_runtime::agent::AgentRuntime;
use anu_runtime::skills::SkillRegistry;
use anu_sandbox::tier2::Tier2Manager;

use crate::peer_bridge::PeerBridgeManager;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SavedAiSelection {
    pub kind: String, // "tool" | "api_key"
    pub id: String,
    pub label: String,
    pub provider: Option<String>,
    pub model: Option<String>,
}

#[derive(Clone)]
pub struct AppState {
    pub store: Store,
    pub runtime: AgentRuntime,
    pub telegram: TelegramManager,
    pub whatsapp: WhatsAppManager,
    pub tier2: Tier2Manager,
    pub peers: PeerBridgeManager,
    pub security: LocalSecurityConfig,
    pub active_port: u16,
    pub logs: Arc<Mutex<VecDeque<String>>>,
}

impl AppState {
    pub fn initialize(
        data_dir: PathBuf,
        skills_dir: PathBuf,
        active_port: u16,
        security: LocalSecurityConfig,
    ) -> Result<Self> {
        let store = Store::open(&data_dir)?;
        let recovered = store.recover_interrupted_runs().unwrap_or(0);
        if recovered > 0 {
            tracing::info!(recovered, "marked interrupted runs for user review");
        }

        let preset = store
            .get_setting("safety_preset")
            .ok()
            .flatten()
            .map(|s| SafetyPreset::parse(&s))
            .unwrap_or(SafetyPreset::SafeDefault);

        let tier2 = Tier2Manager::new(&data_dir);
        let skills = Arc::new(SkillRegistry::load_from_dir(&skills_dir));
        let runtime = AgentRuntime::new(
            store.clone(),
            skills,
            PolicyEngine::new(preset),
            data_dir.join("workspace"),
        )
        .with_tier2(tier2.clone());
        let telegram = TelegramManager::new(store.clone(), runtime.clone());
        let whatsapp = WhatsAppManager::new(store.clone(), runtime.clone());
        let peer_name = store
            .get_setting("bot_display_name")
            .ok()
            .flatten()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "Navi".into());
        let peers = PeerBridgeManager::new(store.clone(), runtime.clone(), peer_name);

        let state = Self {
            store,
            runtime,
            telegram,
            whatsapp,
            tier2,
            peers,
            security,
            active_port,
            logs: Arc::new(Mutex::new(VecDeque::with_capacity(200))),
        };
        state.reload_brain_router();
        Ok(state)
    }

    pub fn push_log(&self, line: impl Into<String>) {
        let mut logs = self.logs.lock().unwrap();
        if logs.len() >= 200 {
            logs.pop_front();
        }
        logs.push_back(redact_secrets(&line.into()));
    }

    pub fn recent_logs(&self) -> Vec<String> {
        self.logs.lock().unwrap().iter().cloned().collect()
    }

    pub fn saved_ai(&self, key: &str) -> Option<SavedAiSelection> {
        self.store
            .get_setting(key)
            .ok()
            .flatten()
            .and_then(|raw| serde_json::from_str::<SavedAiSelection>(&raw).ok())
    }

    pub fn build_driver_for(&self, sel: &SavedAiSelection, key_slot: &str) -> Option<Arc<dyn BrainDriver>> {
        let model = sel
            .model
            .clone()
            .filter(|m| !m.trim().is_empty() && m.trim() != "installed-default");
        if sel.kind == "tool" {
            if sel.id == "ollama" {
                return Some(Arc::new(ByokDriver::new(
                    ByokProvider::Ollama,
                    String::new(),
                    model,
                )));
            }
            let kind = HarnessKind::parse(&sel.id)?;
            let drv = HarnessDriver::discover(kind, model)?;
            Some(Arc::new(drv))
        } else {
            let api_key = self
                .store
                .get_encrypted_setting(key_slot)
                .ok()
                .flatten()
                .unwrap_or_default();
            let provider = sel
                .provider
                .as_deref()
                .and_then(ByokProvider::parse)
                .unwrap_or_else(|| detect_provider_from_key(&api_key));
            Some(Arc::new(ByokDriver::new(provider, api_key, model)))
        }
    }

    pub fn reload_brain_router(&self) {
        let primary = self
            .saved_ai("primary_ai")
            .and_then(|sel| self.build_driver_for(&sel, "primary_ai_key"));
        let primary = primary.or_else(anu_brains::navi::NativeModel::configured);
        let backup = self
            .saved_ai("backup_ai")
            .and_then(|sel| self.build_driver_for(&sel, "backup_ai_key"));
        let router = primary.map(|p| BrainRouter::new(p, backup));
        self.runtime.set_router(router);
    }

    pub fn build_doctor_report(&self) -> DoctorReport {
        let ai_check = if let Some(primary) = self.saved_ai("primary_ai") {
            DoctorCheck {
                id: "ai".into(),
                title: "AI Connection".into(),
                status: if self.runtime.has_router() {
                    CheckStatus::Healthy
                } else {
                    CheckStatus::Warn
                },
                summary: format!("Primary AI: {}", primary.label),
                why: "Anu uses your chosen installed AI tool or API key.".into(),
                fix_label: Some("Open Connections".into()),
                fix_command: None,
                fix_action: Some("open_connections".into()),
            }
        } else {
            DoctorCheck {
                id: "ai".into(),
                title: "AI Connection".into(),
                status: CheckStatus::Warn,
                summary: "No AI model selected yet.".into(),
                why: "Pick an installed tool like OpenCode or paste an API key in Setup.".into(),
                fix_label: Some("Run Setup Wizard".into()),
                fix_command: None,
                fix_action: Some("open_wizard".into()),
            }
        };

        let wa = self.whatsapp.status();
        let wa_check = DoctorCheck {
            id: "whatsapp".into(),
            title: "WhatsApp".into(),
            status: match wa.state.as_str() {
                "connected" => CheckStatus::Healthy,
                "error" => CheckStatus::Error,
                _ => CheckStatus::Warn,
            },
            summary: match wa.state.as_str() {
                "connected" => format!(
                    "Connected ({})",
                    wa.phone.as_deref().unwrap_or("linked device")
                ),
                "error" => wa
                    .last_error
                    .clone()
                    .unwrap_or_else(|| "WhatsApp needs relinking.".into()),
                _ => "Not connected yet (optional).".into(),
            },
            why: "Link with a 15-second QR scan or 8-character phone code in Connections.".into(),
            fix_label: if wa.state == "connected" {
                None
            } else {
                Some("Connect WhatsApp".into())
            },
            fix_command: None,
            fix_action: Some("open_connections".into()),
        };

        let tg = self.telegram.status();
        let tg_check = DoctorCheck {
            id: "telegram".into(),
            title: "Telegram".into(),
            status: match tg.state.as_str() {
                "connected" => CheckStatus::Healthy,
                "error" => CheckStatus::Error,
                _ => CheckStatus::Warn,
            },
            summary: match tg.state.as_str() {
                "connected" => format!(
                    "Connected as @{}",
                    tg.bot_username.as_deref().unwrap_or("your_bot")
                ),
                "awaiting_claim" => "Bot token verified — tap Open My Bot in Telegram to finish.".into(),
                "error" => tg
                    .last_error
                    .clone()
                    .unwrap_or_else(|| "Telegram connection issue.".into()),
                _ => "Not connected yet (optional).".into(),
            },
            why: "Telegram uses private long-polling — no ports or webhooks required.".into(),
            fix_label: if tg.state == "connected" {
                None
            } else {
                Some("Connect Telegram".into())
            },
            fix_command: None,
            fix_action: Some("open_connections".into()),
        };

        run_core_diagnostics(&self.store, Some(ai_check), Some(wa_check), Some(tg_check))
    }
}
