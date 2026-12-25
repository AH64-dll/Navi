//! Mode A — Direct API Key (BYOK) drivers: OpenRouter, Anthropic, OpenAI, Google Gemini,
//! DeepSeek, Groq, and local Ollama. Includes smart key-prefix auto-detection & live testing.

use std::time::{Duration, Instant};

use anyhow::{Context, Result};
use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use tokio_util::sync::CancellationToken;

use crate::{BrainDriver, BrainToolCall, BrainTurnRequest, BrainTurnResponse};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ByokProvider {
    OpenRouter,
    Anthropic,
    OpenAi,
    Gemini,
    DeepSeek,
    Groq,
    Ollama,
}

impl ByokProvider {
    pub fn id(&self) -> &'static str {
        match self {
            Self::OpenRouter => "openrouter",
            Self::Anthropic => "anthropic",
            Self::OpenAi => "openai",
            Self::Gemini => "gemini",
            Self::DeepSeek => "deepseek",
            Self::Groq => "groq",
            Self::Ollama => "ollama",
        }
    }

    pub fn display_name(&self) -> &'static str {
        match self {
            Self::OpenRouter => "OpenRouter (100+ Models + Free Tier)",
            Self::Anthropic => "Anthropic Claude",
            Self::OpenAi => "OpenAI",
            Self::Gemini => "Google Gemini",
            Self::DeepSeek => "DeepSeek",
            Self::Groq => "Groq",
            Self::Ollama => "Local Ollama (Free, Offline)",
        }
    }

    pub fn default_model(&self) -> &'static str {
        match self {
            Self::OpenRouter => "openrouter/auto",
            Self::Anthropic => "claude-sonnet-4-20250514",
            Self::OpenAi => "gpt-4o-mini",
            Self::Gemini => "gemini-2.5-flash",
            Self::DeepSeek => "deepseek-chat",
            Self::Groq => "llama-3.3-70b-versatile",
            Self::Ollama => "llama3.2",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "openrouter" => Some(Self::OpenRouter),
            "anthropic" => Some(Self::Anthropic),
            "openai" => Some(Self::OpenAi),
            "gemini" | "google" => Some(Self::Gemini),
            "deepseek" => Some(Self::DeepSeek),
            "groq" => Some(Self::Groq),
            "ollama" => Some(Self::Ollama),
            _ => None,
        }
    }
}

/// Auto-detects the API provider from a pasted key prefix so users don't have to pick manually.
pub fn detect_provider_from_key(raw_key: &str) -> ByokProvider {
    let k = raw_key.trim();
    if k.starts_with("sk-or-") {
        ByokProvider::OpenRouter
    } else if k.starts_with("sk-ant-") {
        ByokProvider::Anthropic
    } else if k.starts_with("AIza") {
        ByokProvider::Gemini
    } else if k.starts_with("gsk_") {
        ByokProvider::Groq
    } else if k.starts_with("sk-") {
        ByokProvider::OpenAi
    } else if k.is_empty() || k.eq_ignore_ascii_case("ollama") {
        ByokProvider::Ollama
    } else {
        ByokProvider::OpenRouter
    }
}

#[derive(Debug, Clone)]
pub struct ByokDriver {
    pub provider: ByokProvider,
    pub api_key: String,
    pub model: String,
    pub base_url: Option<String>,
    client: reqwest::Client,
}

impl ByokDriver {
    pub fn new(provider: ByokProvider, api_key: String, model: Option<String>) -> Self {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(90))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            provider,
            api_key,
            model: model
                .filter(|m| !m.trim().is_empty())
                .unwrap_or_else(|| provider.default_model().to_string()),
            base_url: None,
            client,
        }
    }

    fn openai_compat_endpoint(&self) -> String {
        if let Some(ref custom) = self.base_url {
            return custom.clone();
        }
        match self.provider {
            ByokProvider::OpenRouter => "https://openrouter.ai/api/v1/chat/completions".into(),
            ByokProvider::OpenAi => "https://api.openai.com/v1/chat/completions".into(),
            ByokProvider::DeepSeek => "https://api.deepseek.com/v1/chat/completions".into(),
            ByokProvider::Groq => "https://api.groq.com/openai/v1/chat/completions".into(),
            ByokProvider::Ollama => "http://127.0.0.1:11434/v1/chat/completions".into(),
            ByokProvider::Anthropic | ByokProvider::Gemini => String::new(),
        }
    }

    async fn call_openai_compat(&self, req: &BrainTurnRequest) -> Result<(String, Vec<BrainToolCall>)> {
        let mut messages = Vec::new();
        if !req.system_prompt.trim().is_empty() {
            messages.push(serde_json::json!({ "role": "system", "content": req.system_prompt }));
        }
        for m in &req.history {
            if m.role == "tool" {
                messages.push(serde_json::json!({
                    "role": "tool",
                    "tool_call_id": m.tool_call_id.clone().unwrap_or_default(),
                    "content": m.content
                }));
            } else if m.role == "assistant" && !m.tool_calls.is_empty() {
                let wire_calls: Vec<serde_json::Value> = m
                    .tool_calls
                    .iter()
                    .map(|tc| {
                        serde_json::json!({
                            "id": tc.id,
                            "type": "function",
                            "function": {
                                "name": tc.name,
                                "arguments": serde_json::to_string(&tc.arguments).unwrap_or_else(|_| "{}".into())
                            }
                        })
                    })
                    .collect();
                let content_field = if m.content.trim().is_empty() {
                    serde_json::Value::Null
                } else {
                    serde_json::Value::String(m.content.clone())
                };
                messages.push(serde_json::json!({
                    "role": "assistant",
                    "content": content_field,
                    "tool_calls": wire_calls
                }));
            } else {
                messages.push(serde_json::json!({ "role": m.role, "content": m.content }));
            }
        }
        if !req.user_message.is_empty() {
            messages.push(serde_json::json!({ "role": "user", "content": req.user_message }));
        }

        let mut payload = serde_json::json!({
            "model": self.model,
            "messages": messages,
        });
        if !req.tools.is_empty() {
            let tools_wire: Vec<serde_json::Value> = req
                .tools
                .iter()
                .map(|t| {
                    serde_json::json!({
                        "type": "function",
                        "function": {
                            "name": t.name,
                            "description": t.description,
                            "parameters": t.parameters
                        }
                    })
                })
                .collect();
            payload["tools"] = serde_json::Value::Array(tools_wire);
            payload["tool_choice"] = serde_json::Value::String("auto".into());
        }

        let timeout = Duration::from_secs(req.timeout_secs.max(5));
        let mut builder = self
            .client
            .post(self.openai_compat_endpoint())
            .timeout(timeout)
            .json(&payload);

        if self.provider != ByokProvider::Ollama && !self.api_key.trim().is_empty() {
            builder = builder.bearer_auth(self.api_key.trim());
        }
        if self.provider == ByokProvider::OpenRouter {
            builder = builder
                .header("HTTP-Referer", "https://github.com/AH64-dll/anu-bot")
                .header("X-Title", "Anu Bot");
        }

        let resp = builder.send().await.context("AI request failed")?;
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            let redacted = anu_core::security::redact_secrets(&body);
            let snippet: String = redacted.chars().take(240).collect();
            anyhow::bail!(
                "{} returned HTTP {}: {}",
                self.provider.display_name(),
                status.as_u16(),
                snippet
            );
        }

        let val: serde_json::Value = serde_json::from_str(&body).context("invalid JSON response")?;
        parse_openai_response(&val, self.provider.id())
    }

    async fn call_anthropic(&self, req: &BrainTurnRequest) -> Result<(String, Vec<BrainToolCall>)> {
        let mut wire_messages: Vec<(String, Vec<serde_json::Value>)> = Vec::new();
        let push_blocks = |msgs: &mut Vec<(String, Vec<serde_json::Value>)>,
                           role: &str,
                           blocks: Vec<serde_json::Value>| {
            if blocks.is_empty() {
                return;
            }
            if msgs.is_empty() && role != "user" {
                return;
            }
            if let Some(last) = msgs.last_mut()
                && last.0 == role
            {
                last.1.extend(blocks);
            } else {
                msgs.push((role.to_string(), blocks));
            }
        };

        for m in &req.history {
            if m.role == "tool" {
                push_blocks(
                    &mut wire_messages,
                    "user",
                    vec![serde_json::json!({
                        "type": "tool_result",
                        "tool_use_id": m.tool_call_id.clone().unwrap_or_default(),
                        "content": m.content
                    })],
                );
            } else if m.role == "assistant" {
                let mut blocks = Vec::new();
                if !m.content.trim().is_empty() {
                    blocks.push(serde_json::json!({ "type": "text", "text": m.content }));
                }
                for tc in &m.tool_calls {
                    blocks.push(serde_json::json!({
                        "type": "tool_use",
                        "id": tc.id,
                        "name": tc.name,
                        "input": tc.arguments
                    }));
                }
                push_blocks(&mut wire_messages, "assistant", blocks);
            } else {
                push_blocks(
                    &mut wire_messages,
                    "user",
                    vec![serde_json::json!({ "type": "text", "text": m.content })],
                );
            }
        }
        if !req.user_message.is_empty() {
            push_blocks(
                &mut wire_messages,
                "user",
                vec![serde_json::json!({ "type": "text", "text": req.user_message })],
            );
        }

        let formatted: Vec<serde_json::Value> = wire_messages
            .into_iter()
            .map(|(role, content)| serde_json::json!({ "role": role, "content": content }))
            .collect();

        let mut payload = serde_json::json!({
            "model": self.model,
            "max_tokens": 4096,
            "messages": formatted,
        });
        if !req.system_prompt.trim().is_empty() {
            payload["system"] = serde_json::Value::String(req.system_prompt.clone());
        }
        if !req.tools.is_empty() {
            let tools_wire: Vec<serde_json::Value> = req
                .tools
                .iter()
                .map(|t| {
                    serde_json::json!({
                        "name": t.name,
                        "description": t.description,
                        "input_schema": t.parameters
                    })
                })
                .collect();
            payload["tools"] = serde_json::Value::Array(tools_wire);
        }

        let endpoint = self
            .base_url
            .clone()
            .unwrap_or_else(|| "https://api.anthropic.com/v1/messages".into());
        let resp = self
            .client
            .post(endpoint)
            .timeout(Duration::from_secs(req.timeout_secs.max(5)))
            .header("x-api-key", self.api_key.trim())
            .header("anthropic-version", "2023-06-01")
            .json(&payload)
            .send()
            .await
            .context("Anthropic request failed")?;
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            let redacted = anu_core::security::redact_secrets(&body);
            let snippet: String = redacted.chars().take(240).collect();
            anyhow::bail!("Anthropic returned HTTP {}: {}", status.as_u16(), snippet);
        }
        let val: serde_json::Value = serde_json::from_str(&body)?;
        parse_anthropic_response(&val)
    }

    async fn call_gemini(&self, req: &BrainTurnRequest) -> Result<(String, Vec<BrainToolCall>)> {
        if !self
            .model
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
        {
            anyhow::bail!("invalid Gemini model name '{}'", self.model);
        }
        let url = self.base_url.clone().unwrap_or_else(|| {
            format!(
                "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent",
                self.model
            )
        });

        // Use structured systemInstruction + contents (never flat string concat or ?key= in URL).
        let mut contents: Vec<serde_json::Value> = Vec::new();
        for m in &req.history {
            if m.role == "tool" {
                let fn_name = m.tool_name.clone().unwrap_or_else(|| "tool".into());
                contents.push(serde_json::json!({
                    "role": "user",
                    "parts": [{
                        "functionResponse": {
                            "name": fn_name,
                            "response": { "result": m.content }
                        }
                    }]
                }));
            } else if m.role == "assistant" {
                let mut parts = Vec::new();
                if !m.content.trim().is_empty() {
                    parts.push(serde_json::json!({ "text": m.content }));
                }
                for tc in &m.tool_calls {
                    parts.push(serde_json::json!({
                        "functionCall": {
                            "name": tc.name,
                            "args": tc.arguments
                        }
                    }));
                }
                if !parts.is_empty() {
                    contents.push(serde_json::json!({ "role": "model", "parts": parts }));
                }
            } else {
                contents.push(serde_json::json!({
                    "role": "user",
                    "parts": [{ "text": m.content }]
                }));
            }
        }
        if !req.user_message.is_empty() {
            contents.push(serde_json::json!({
                "role": "user",
                "parts": [{ "text": req.user_message }]
            }));
        }

        let mut payload = serde_json::json!({ "contents": contents });
        if !req.system_prompt.trim().is_empty() {
            payload["systemInstruction"] = serde_json::json!({
                "parts": [{ "text": req.system_prompt }]
            });
        }
        if !req.tools.is_empty() {
            let decls: Vec<serde_json::Value> = req
                .tools
                .iter()
                .map(|t| {
                    serde_json::json!({
                        "name": t.name,
                        "description": t.description,
                        "parameters": t.parameters
                    })
                })
                .collect();
            payload["tools"] = serde_json::json!([{ "functionDeclarations": decls }]);
        }

        let resp = self
            .client
            .post(url)
            .timeout(Duration::from_secs(req.timeout_secs.max(5)))
            .header("x-goog-api-key", self.api_key.trim())
            .json(&payload)
            .send()
            .await
            .context("Gemini request failed")?;
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            let redacted = anu_core::security::redact_secrets(&body);
            let snippet: String = redacted.chars().take(240).collect();
            anyhow::bail!(
                "Google Gemini returned HTTP {}: {}",
                status.as_u16(),
                snippet
            );
        }
        let val: serde_json::Value = serde_json::from_str(&body)?;
        parse_gemini_response(&val)
    }
}

fn parse_openai_response(val: &serde_json::Value, provider_id: &str) -> Result<(String, Vec<BrainToolCall>)> {
    let msg = &val["choices"][0]["message"];
    let content_val = &msg["content"];
    let text = if let Some(s) = content_val.as_str() {
        s.trim().to_string()
    } else if let Some(arr) = content_val.as_array() {
        arr.iter()
            .filter_map(|p| p.get("text").and_then(|t| t.as_str()))
            .collect::<Vec<_>>()
            .join("\n")
            .trim()
            .to_string()
    } else {
        String::new()
    };

    let mut tool_calls = Vec::new();
    if let Some(arr) = msg.get("tool_calls").and_then(|v| v.as_array()) {
        for (idx, item) in arr.iter().enumerate() {
            let id = item
                .get("id")
                .and_then(|v| v.as_str())
                .map(str::to_string)
                .unwrap_or_else(|| format!("call_{idx}"));
            let Some(name) = item
                .pointer("/function/name")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            else {
                continue;
            };
            let raw_args = item.pointer("/function/arguments");
            let arguments = match raw_args {
                Some(serde_json::Value::String(s)) if !s.trim().is_empty() => {
                    serde_json::from_str::<serde_json::Value>(s)
                        .unwrap_or_else(|_| serde_json::json!({}))
                }
                Some(v) if v.is_object() => v.clone(),
                _ => serde_json::json!({}),
            };
            tool_calls.push(BrainToolCall {
                id,
                name: name.to_string(),
                arguments,
            });
        }
    }

    if text.is_empty() && tool_calls.is_empty() {
        anyhow::bail!("empty completion returned by {provider_id}");
    }
    Ok((text, tool_calls))
}

fn parse_anthropic_response(val: &serde_json::Value) -> Result<(String, Vec<BrainToolCall>)> {
    let mut texts = Vec::new();
    let mut tool_calls = Vec::new();
    if let Some(arr) = val["content"].as_array() {
        for (idx, block) in arr.iter().enumerate() {
            match block.get("type").and_then(|t| t.as_str()) {
                Some("text") => {
                    if let Some(t) = block.get("text").and_then(|v| v.as_str()) {
                        texts.push(t);
                    }
                }
                Some("tool_use") => {
                    if let Some(name) = block.get("name").and_then(|v| v.as_str()) {
                        let id = block
                            .get("id")
                            .and_then(|v| v.as_str())
                            .map(str::to_string)
                            .unwrap_or_else(|| format!("toolu_{idx}"));
                        let arguments = block
                            .get("input")
                            .cloned()
                            .unwrap_or_else(|| serde_json::json!({}));
                        tool_calls.push(BrainToolCall {
                            id,
                            name: name.to_string(),
                            arguments,
                        });
                    }
                }
                _ => {}
            }
        }
    }
    let text = texts.join("\n").trim().to_string();
    if text.is_empty() && tool_calls.is_empty() {
        anyhow::bail!("empty completion returned by anthropic");
    }
    Ok((text, tool_calls))
}

fn parse_gemini_response(val: &serde_json::Value) -> Result<(String, Vec<BrainToolCall>)> {
    let mut texts = Vec::new();
    let mut tool_calls = Vec::new();
    if let Some(parts) = val["candidates"][0]["content"]["parts"].as_array() {
        for (idx, part) in parts.iter().enumerate() {
            if part.get("thought").and_then(|v| v.as_bool()).unwrap_or(false) {
                continue;
            }
            if let Some(t) = part.get("text").and_then(|v| v.as_str()) {
                texts.push(t);
            }
            if let Some(fc) = part.get("functionCall")
                && let Some(name) = fc.get("name").and_then(|v| v.as_str())
            {
                let arguments = fc
                    .get("args")
                    .cloned()
                    .unwrap_or_else(|| serde_json::json!({}));
                tool_calls.push(BrainToolCall {
                    id: format!("gem_call_{idx}"),
                    name: name.to_string(),
                    arguments,
                });
            }
        }
    }
    let text = texts.join("\n").trim().to_string();
    if text.is_empty() && tool_calls.is_empty() {
        let reason = val["candidates"][0]["finishReason"]
            .as_str()
            .or_else(|| val["promptFeedback"]["blockReason"].as_str())
            .unwrap_or("empty");
        anyhow::bail!("Google Gemini returned no text ({reason})");
    }
    Ok((text, tool_calls))
}

#[async_trait]
impl BrainDriver for ByokDriver {
    fn supports_peer_text(&self) -> bool { true }
    fn driver_label(&self) -> String {
        format!("{}:{}", self.provider.id(), self.model)
    }

    async fn chat_turn(
        &self,
        req: &BrainTurnRequest,
        cancel: CancellationToken,
    ) -> Result<BrainTurnResponse> {
        let started = Instant::now();
        let fut = async {
            match self.provider {
                ByokProvider::Anthropic => self.call_anthropic(req).await,
                ByokProvider::Gemini => self.call_gemini(req).await,
                _ => self.call_openai_compat(req).await,
            }
        };
        let (text, tool_calls) = tokio::select! {
            _ = cancel.cancelled() => anyhow::bail!("cancelled by user"),
            res = fut => res?,
        };
        Ok(BrainTurnResponse {
            text,
            tool_calls,
            provider_label: self.provider.display_name().to_string(),
            model: self.model.clone(),
            latency_ms: started.elapsed().as_millis() as u64,
            used_backup: false,
        })
    }

    async fn health_probe(&self) -> Result<String> {
        let req = BrainTurnRequest {
            system_prompt: "Reply with exactly OK.".into(),
            history: Vec::new(),
            user_message: "Ping".into(),
            tools: Vec::new(),
            workspace_dir: None,
            timeout_secs: 20,
        };
        let resp = self.chat_turn(&req, CancellationToken::new()).await?;
        Ok(format!(
            "{} responded in {}ms",
            self.provider.display_name(),
            resp.latency_ms
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn key_prefix_detector_identifies_all_major_providers() {
        assert_eq!(detect_provider_from_key("sk-or-v1-abc123"), ByokProvider::OpenRouter);
        assert_eq!(detect_provider_from_key("sk-ant-api03-xyz"), ByokProvider::Anthropic);
        assert_eq!(detect_provider_from_key("AIzaSyD123456"), ByokProvider::Gemini);
        assert_eq!(detect_provider_from_key("gsk_123456"), ByokProvider::Groq);
        assert_eq!(detect_provider_from_key("sk-proj-12345"), ByokProvider::OpenAi);
    }

    #[test]
    fn native_tool_call_parsers_handle_openai_anthropic_and_gemini() {
        let openai = serde_json::json!({
            "choices": [{
                "message": {
                    "content": null,
                    "tool_calls": [{
                        "id": "call_1",
                        "type": "function",
                        "function": { "name": "workspace_read_file", "arguments": "{\"path\":\"notes.md\"}" }
                    }]
                }
            }]
        });
        let (t1, c1) = parse_openai_response(&openai, "openai").unwrap();
        assert!(t1.is_empty());
        assert_eq!(c1.len(), 1);
        assert_eq!(c1[0].name, "workspace_read_file");
        assert_eq!(c1[0].arguments["path"], "notes.md");

        let anthropic = serde_json::json!({
            "content": [
                { "type": "text", "text": "Checking file..." },
                { "type": "tool_use", "id": "toolu_9", "name": "sandbox_run_command", "input": { "program": "ls" } }
            ]
        });
        let (t2, c2) = parse_anthropic_response(&anthropic).unwrap();
        assert_eq!(t2, "Checking file...");
        assert_eq!(c2.len(), 1);
        assert_eq!(c2[0].id, "toolu_9");

        let gemini = serde_json::json!({
            "candidates": [{
                "content": {
                    "parts": [
                        { "functionCall": { "name": "browser_open", "args": { "url": "https://example.com" } } }
                    ]
                }
            }]
        });
        let (t3, c3) = parse_gemini_response(&gemini).unwrap();
        assert!(t3.is_empty());
        assert_eq!(c3.len(), 1);
        assert_eq!(c3[0].name, "browser_open");
        assert_eq!(c3[0].arguments["url"], "https://example.com");
    }
}
