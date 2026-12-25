//! Quarantined Optional Add-ons (strictly off by default):
//! - Monid Free Social REST API (`/free/*` default, public-data-only guard, spend cap)
//! - Tier 3 Cloud Burst config & trait (E2B, exe.dev, Browserbase, Browser Use Cloud)
//! - Local MCP / Optional Composio MCP bridge metadata.

use std::sync::LazyLock;
use std::time::Duration;

use anyhow::{Context, Result};
use regex::Regex;
use serde::{Deserialize, Serialize};

use anu_core::security::{contains_secret, validate_public_https_url};

const MONID_BASE: &str = "https://api.monid.ai/v1";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MonidConfig {
    pub enabled: bool,
    pub free_only: bool,
    pub monthly_spend_cap_usd: f64,
    pub api_key: Option<String>,
}

impl Default for MonidConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            free_only: true,
            monthly_spend_cap_usd: 0.0,
            api_key: None,
        }
    }
}

pub struct MonidClient {
    config: MonidConfig,
    http: reqwest::Client,
}

impl MonidClient {
    pub fn new(config: MonidConfig) -> Self {
        Self {
            config,
            http: reqwest::Client::builder()
                .timeout(Duration::from_secs(20))
                .build()
                .unwrap_or_else(|_| reqwest::Client::new()),
        }
    }

    /// Calls a Monid social endpoint directly from Rust with strict PII & `/free/*` guardrails.
    pub async fn run_endpoint(
        &self,
        endpoint: &str,
        params: &serde_json::Value,
    ) -> Result<serde_json::Value> {
        if !self.config.enabled {
            anyhow::bail!("Monid Free Social Data add-on is turned off. Enable it in + Add-ons.");
        }
        let ep = endpoint.trim();
        if self.config.free_only && !ep.starts_with("/free/") {
            anyhow::bail!(
                "Blocked paid Monid endpoint '{ep}': Free-Only mode is enabled (only /free/* endpoints allowed)."
            );
        }

        // Public-data-only guardrail: never transmit emails, phone numbers, or secrets!
        let serialized = serde_json::to_string(params)?;
        ensure_public_social_payload(&serialized)?;

        let target = format!("{MONID_BASE}/run");
        validate_public_https_url(&target)?;

        let mut req = self.http.post(&target).json(&serde_json::json!({
            "endpoint": ep,
            "params": params
        }));
        if let Some(ref key) = self.config.api_key
            && !key.trim().is_empty()
        {
            req = req.bearer_auth(key.trim());
        }

        let resp = req.send().await.context("Monid API request failed")?;
        if !resp.status().is_success() {
            anyhow::bail!("Monid returned HTTP {}", resp.status().as_u16());
        }
        Ok(resp.json().await?)
    }
}

/// Rejects payloads containing secrets, personal email addresses, or phone numbers before leaving the host.
pub fn ensure_public_social_payload(serialized: &str) -> Result<()> {
    static EMAIL_RE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}").expect("valid email regex")
    });
    static PHONE_RE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)[\s.-]?|\d{2,4}[\s.-])\d{3,4}[\s.-]\d{3,4}")
            .expect("valid phone regex")
    });
    if contains_secret(serialized) {
        anyhow::bail!("Refused to send payload containing a detected secret to external social API.");
    }
    if EMAIL_RE.is_match(serialized) {
        anyhow::bail!("Refused to send personal email address to public social API.");
    }
    if PHONE_RE.is_match(serialized) {
        anyhow::bail!("Refused to send personal phone number to public social API.");
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AddonDescriptor {
    pub id: String,
    pub name: String,
    pub description: String,
    pub enabled: bool,
    pub status: String,
    pub config: serde_json::Value,
}

pub fn default_addons() -> Vec<AddonDescriptor> {
    vec![
        AddonDescriptor {
            id: "browser_desktop".into(),
            name: "Browser & Desktop Engine".into(),
            description: "Private sandboxed browser with watch-live and take-control view. Auto-sleeps to 0 MB when idle.".into(),
            enabled: false,
            status: "hibernated".into(),
            config: serde_json::json!({ "idle_hibernate_mins": 10 }),
        },
        AddonDescriptor {
            id: "monid_social".into(),
            name: "Free Social Data (Reddit, TikTok, YouTube)".into(),
            description: "Read public posts, comments, and YouTube transcripts fast without opening a browser ($0 free tier).".into(),
            enabled: false,
            status: "off".into(),
            config: serde_json::json!({ "free_only": true, "spend_cap_usd": 0.0 }),
        },
        AddonDescriptor {
            id: "email_calendar".into(),
            name: "Email & Calendar".into(),
            description: "Connect Gmail/IMAP and Google Calendar with ask-before-sending protection.".into(),
            enabled: false,
            status: "off".into(),
            config: serde_json::json!({ "triage_only_agent_mail": false }),
        },
        AddonDescriptor {
            id: "mcp_apps".into(),
            name: "App Integrations (Local Plugins & Optional Composio)".into(),
            description: "Connect extra apps and local developer tools safely.".into(),
            enabled: false,
            status: "off".into(),
            config: serde_json::json!({ "composio_enabled": false }),
        },
        AddonDescriptor {
            id: "cloud_burst".into(),
            name: "Cloud Sandbox Burst (Optional)".into(),
            description: "Run heavy browser or code tasks in the cloud (E2B, exe.dev, or Browserbase) when on a low-RAM machine.".into(),
            enabled: false,
            status: "off".into(),
            config: serde_json::json!({ "provider": "none" }),
        },
        AddonDescriptor {
            id: "imessage".into(),
            name: "iMessage Bridge (Optional)".into(),
            description: "Connect iMessage via Linq (no Mac needed, free up to 20 contacts) or self-hosted BlueBubbles.".into(),
            enabled: false,
            status: "off".into(),
            config: serde_json::json!({ "provider": "linq" }),
        },
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn monid_blocks_paid_endpoints_and_pii_by_default() {
        let client = MonidClient::new(MonidConfig {
            enabled: true,
            free_only: true,
            monthly_spend_cap_usd: 0.0,
            api_key: None,
        });
        assert!(
            client
                .run_endpoint("/paid/linkedin/profile", &serde_json::json!({"q": "rust"}))
                .await
                .is_err()
        );
        assert!(
            ensure_public_social_payload(r#"{"query":"user@private.com"}"#).is_err()
        );
        assert!(
            ensure_public_social_payload(r#"{"query":"rust async programming"}"#).is_ok()
        );
    }
}
