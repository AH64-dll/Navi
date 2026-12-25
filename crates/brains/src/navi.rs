//! Reuse the native Rust worker's explicit OpenAI-compatible endpoint when no
//! provider is selected in Connect. Credentials never enter the browser.
use crate::{BrainDriver, BrainTurnRequest, BrainTurnResponse};
use anyhow::{Result, ensure};
use async_trait::async_trait;
use navi_ai::{
    Message, StopReason,
    http_client::{LlmEndpointConfig, LlmHttpClient, ProviderKind},
};
use std::sync::Arc;
use tokio_util::sync::CancellationToken;

pub struct NativeModel(LlmHttpClient);

impl NativeModel {
    pub fn configured() -> Option<Arc<dyn BrainDriver>> {
        let base = std::env::var("NAVI_LLM_BASE_URL").ok()?;
        let key = std::env::var("NAVI_API_KEY").ok()?;
        let model = std::env::var("NAVI_LLM_MODEL").ok()?;
        if [&base, &key, &model].iter().any(|v| v.trim().is_empty()) {
            return None;
        }
        let mut config = LlmEndpointConfig::new(ProviderKind::OpenAiCompat, base, key, model);
        config.timeout_secs = 40;
        Some(Arc::new(Self(LlmHttpClient::new(config))))
    }
}

#[async_trait]
impl BrainDriver for NativeModel {
    fn driver_label(&self) -> String {
        "Navi native model".into()
    }
    fn supports_peer_text(&self) -> bool {
        true
    }
    async fn chat_turn(
        &self,
        req: &BrainTurnRequest,
        cancel: CancellationToken,
    ) -> Result<BrainTurnResponse> {
        let start = std::time::Instant::now();
        let client = self.0.clone();
        let system = req.system_prompt.clone()
            + "\nThis connection is text-only. Do not claim to have used tools.";
        let mut messages = req
            .history
            .iter()
            .filter_map(|m| match m.role.as_str() {
                "user" => Some(Message::user_text(m.content.clone(), 0)),
                "assistant" => Some(Message::assistant_text(m.content.clone(), 0)),
                _ => None,
            })
            .collect::<Vec<_>>();
        messages.push(Message::user_text(req.user_message.clone(), 0));
        let reply = tokio::select! {
            biased;
            _=cancel.cancelled()=>anyhow::bail!("Cancelled"),
            result=tokio::task::spawn_blocking(move||client.complete(Some(&system),&messages,&[]))=>result??,
        };
        ensure!(
            reply.tool_calls().is_empty()
                && !matches!(
                    reply.stop_reason,
                    Some(StopReason::ToolUse | StopReason::Aborted | StopReason::Error)
                ),
            "Expected a text-only reply"
        );
        Ok(BrainTurnResponse {
            text: reply.text_content(),
            tool_calls: vec![],
            provider_label: self.driver_label(),
            model: self.0.config().model.clone(),
            latency_ms: start.elapsed().as_millis() as u64,
            used_backup: false,
        })
    }
    async fn health_probe(&self) -> Result<String> {
        Ok("Native endpoint configured, connectivity untested".into())
    }
}
