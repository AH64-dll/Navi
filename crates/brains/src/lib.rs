//! Unified Dual AI Provider layer (`BrainDriver` + `BrainRouter` with automatic backup failover).

pub mod byok;
pub mod discovery;
pub mod harness;
pub mod supervisor;

use std::path::PathBuf;
use std::sync::Arc;

use anyhow::Result;
use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use tokio_util::sync::CancellationToken;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrainToolSpec {
    pub name: String,
    pub description: String,
    pub parameters: serde_json::Value,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BrainToolCall {
    pub id: String,
    pub name: String,
    pub arguments: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrainMessage {
    pub role: String,
    pub content: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tool_calls: Vec<BrainToolCall>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_call_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_name: Option<String>,
}

impl BrainMessage {
    pub fn text(role: impl Into<String>, content: impl Into<String>) -> Self {
        Self {
            role: role.into(),
            content: content.into(),
            tool_calls: Vec::new(),
            tool_call_id: None,
            tool_name: None,
        }
    }

    pub fn assistant_tool_calls(content: impl Into<String>, tool_calls: Vec<BrainToolCall>) -> Self {
        Self {
            role: "assistant".into(),
            content: content.into(),
            tool_calls,
            tool_call_id: None,
            tool_name: None,
        }
    }

    pub fn tool_result(
        tool_call_id: impl Into<String>,
        tool_name: impl Into<String>,
        content: impl Into<String>,
    ) -> Self {
        Self {
            role: "tool".into(),
            content: content.into(),
            tool_calls: Vec::new(),
            tool_call_id: Some(tool_call_id.into()),
            tool_name: Some(tool_name.into()),
        }
    }
}

#[derive(Debug, Clone)]
pub struct BrainTurnRequest {
    pub system_prompt: String,
    pub history: Vec<BrainMessage>,
    pub user_message: String,
    pub tools: Vec<BrainToolSpec>,
    pub workspace_dir: Option<PathBuf>,
    pub timeout_secs: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrainTurnResponse {
    pub text: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tool_calls: Vec<BrainToolCall>,
    pub provider_label: String,
    pub model: String,
    pub latency_ms: u64,
    pub used_backup: bool,
}

#[async_trait]
pub trait BrainDriver: Send + Sync {
    /// Opt in only for plain model calls that cannot access files or run local programs.
    fn supports_peer_text(&self) -> bool { false }
    fn driver_label(&self) -> String;
    async fn chat_turn(
        &self,
        req: &BrainTurnRequest,
        cancel: CancellationToken,
    ) -> Result<BrainTurnResponse>;
    async fn health_probe(&self) -> Result<String>;
}

/// Routes requests to the user's primary AI driver, with automatic failover to the backup AI
/// if the primary times out, expires, or hits rate limits (never fails over on explicit user cancel).
#[derive(Clone)]
pub struct BrainRouter {
    pub primary: Arc<dyn BrainDriver>,
    pub backup: Option<Arc<dyn BrainDriver>>,
}

impl BrainRouter {
    pub fn new(primary: Arc<dyn BrainDriver>, backup: Option<Arc<dyn BrainDriver>>) -> Self {
        Self { primary, backup }
    }

    pub async fn execute(
        &self,
        req: &BrainTurnRequest,
        cancel: CancellationToken,
    ) -> Result<BrainTurnResponse> {
        let deadline = std::time::Instant::now()
            + std::time::Duration::from_secs(req.timeout_secs.max(10));
        match self.primary.chat_turn(req, cancel.clone()).await {
            Ok(resp) => Ok(resp),
            Err(primary_err) => {
                if cancel.is_cancelled() {
                    return Err(primary_err);
                }
                if let Some(ref backup) = self.backup {
                    tracing::warn!(
                        primary = %self.primary.driver_label(),
                        backup = %backup.driver_label(),
                        err = %primary_err,
                        "primary AI failed; failing over to backup AI"
                    );
                    let remaining_secs = deadline
                        .saturating_duration_since(std::time::Instant::now())
                        .as_secs()
                        .max(15);
                    let mut backup_req = req.clone();
                    backup_req.timeout_secs = remaining_secs;
                    match backup.chat_turn(&backup_req, cancel).await {
                        Ok(mut resp) => {
                            resp.used_backup = true;
                            Ok(resp)
                        }
                        Err(backup_err) => anyhow::bail!(
                            "Primary AI ({}) failed: {primary_err}; backup AI ({}) also failed: {backup_err}",
                            self.primary.driver_label(),
                            backup.driver_label()
                        ),
                    }
                } else {
                    Err(primary_err)
                }
            }
        }
    }
}

/// Deterministic local mock driver for tests & unconfigured fallback diagnostics.
pub struct EchoTestDriver {
    pub label: String,
    pub fail_with: Option<String>,
}

#[async_trait]
impl BrainDriver for EchoTestDriver {
    fn supports_peer_text(&self) -> bool { true }
    fn driver_label(&self) -> String {
        self.label.clone()
    }

    async fn chat_turn(
        &self,
        req: &BrainTurnRequest,
        cancel: CancellationToken,
    ) -> Result<BrainTurnResponse> {
        if cancel.is_cancelled() {
            anyhow::bail!("cancelled by user");
        }
        if let Some(ref err) = self.fail_with {
            anyhow::bail!("{err}");
        }
        Ok(BrainTurnResponse {
            text: format!("Echo({}) : {}", self.label, req.user_message),
            tool_calls: Vec::new(),
            provider_label: self.label.clone(),
            model: "test-model".into(),
            latency_ms: 1,
            used_backup: false,
        })
    }

    async fn health_probe(&self) -> Result<String> {
        Ok("ok".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn brain_router_fails_over_to_backup_when_primary_errors() {
        let primary = Arc::new(EchoTestDriver {
            label: "primary".into(),
            fail_with: Some("rate limit 429".into()),
        });
        let backup = Arc::new(EchoTestDriver {
            label: "backup".into(),
            fail_with: None,
        });
        let router = BrainRouter::new(primary, Some(backup));
        let req = BrainTurnRequest {
            system_prompt: String::new(),
            history: Vec::new(),
            user_message: "hello".into(),
            tools: Vec::new(),
            workspace_dir: None,
            timeout_secs: 10,
        };
        let resp = router.execute(&req, CancellationToken::new()).await.unwrap();
        assert!(resp.used_backup);
        assert!(resp.text.contains("backup"));
    }
}

pub mod navi;
