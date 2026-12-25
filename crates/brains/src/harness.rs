//! Mode B — 100% Legal Installed AI Tool Drivers (Zero API Key Extraction).
//! Delegates turns via official headless CLI / ACP / MCP interfaces while each tool
//! manages its own authentication and subscription.

use std::path::PathBuf;
use std::time::Duration;

use anyhow::Result;
use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use tokio_util::sync::CancellationToken;

use crate::supervisor::{SupervisedRunSpec, resolve_binary_path, run_supervised_cli};
use crate::{BrainDriver, BrainTurnRequest, BrainTurnResponse};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HarnessKind {
    OpenCode,
    ClaudeCode,
    Codex,
    GeminiCli,
    Cursor,
    Antigravity,
}

impl HarnessKind {
    pub fn id(&self) -> &'static str {
        match self {
            Self::OpenCode => "opencode",
            Self::ClaudeCode => "claude",
            Self::Codex => "codex",
            Self::GeminiCli => "gemini",
            Self::Cursor => "cursor",
            Self::Antigravity => "antigravity",
        }
    }

    pub fn display_name(&self) -> &'static str {
        match self {
            Self::OpenCode => "OpenCode",
            Self::ClaudeCode => "Claude Code",
            Self::Codex => "Codex CLI",
            Self::GeminiCli => "Gemini CLI",
            Self::Cursor => "Cursor Agent",
            Self::Antigravity => "Antigravity (AGY)",
        }
    }

    pub fn candidate_binaries(&self) -> &'static [&'static str] {
        match self {
            Self::OpenCode => &["opencode"],
            Self::ClaudeCode => &["claude"],
            Self::Codex => &["codex"],
            Self::GeminiCli => &["gemini"],
            Self::Cursor => &["cursor-agent"],
            Self::Antigravity => &["agy"],
        }
    }

    pub fn protocol_label(&self) -> &'static str {
        match self {
            Self::OpenCode => "Headless CLI / ACP",
            Self::ClaudeCode => "Stream-JSON CLI",
            Self::Codex => "Headless CLI",
            Self::GeminiCli => "Headless CLI",
            Self::Cursor => "Agent CLI / MCP Bridge",
            Self::Antigravity => "AGY CLI / MCP Bridge",
        }
    }

    pub fn parse(id: &str) -> Option<Self> {
        match id.trim().to_ascii_lowercase().as_str() {
            "opencode" => Some(Self::OpenCode),
            "claude" | "claude_code" | "claude-code" => Some(Self::ClaudeCode),
            "codex" => Some(Self::Codex),
            "gemini" | "gemini_cli" | "gemini-cli" => Some(Self::GeminiCli),
            "cursor" | "cursor-agent" => Some(Self::Cursor),
            "antigravity" | "agy" => Some(Self::Antigravity),
            _ => None,
        }
    }

    pub fn all() -> &'static [Self] {
        &[
            Self::OpenCode,
            Self::ClaudeCode,
            Self::Codex,
            Self::GeminiCli,
            Self::Cursor,
            Self::Antigravity,
        ]
    }
}

#[derive(Debug, Clone)]
pub struct HarnessDriver {
    pub kind: HarnessKind,
    pub binary_path: String,
    pub model: Option<String>,
}

impl HarnessDriver {
    pub fn discover(kind: HarnessKind, model: Option<String>) -> Option<Self> {
        for bin in kind.candidate_binaries() {
            if let Some(path) = resolve_binary_path(bin) {
                return Some(Self {
                    kind,
                    binary_path: path,
                    model,
                });
            }
        }
        None
    }

    fn build_prompt(req: &BrainTurnRequest) -> String {
        let mut buf = String::new();
        if !req.system_prompt.trim().is_empty() {
            buf.push_str(&req.system_prompt);
            buf.push_str("\n\n");
        }
        if !req.history.is_empty() {
            buf.push_str("<conversation_history>\n");
            for m in req.history.iter().rev().take(12).rev() {
                buf.push_str(&format!("{}: {}\n", m.role, m.content));
            }
            buf.push_str("</conversation_history>\n\n");
        }
        buf.push_str(&req.user_message);
        buf
    }

    fn explicit_model(&self) -> Option<&str> {
        self.model
            .as_deref()
            .map(str::trim)
            .filter(|m| !m.is_empty() && *m != "installed-default")
    }

    fn build_spec(&self, prompt: String, cwd: Option<PathBuf>, timeout_secs: u64) -> SupervisedRunSpec {
        let hard = Duration::from_secs(timeout_secs.max(30));
        let first = Duration::from_secs(timeout_secs.clamp(30, 90));
        let model = self.explicit_model().map(str::to_string);
        match self.kind {
            HarnessKind::OpenCode => {
                let mut args = vec!["run".to_string(), "--format".to_string(), "json".to_string()];
                if let Some(m) = model {
                    args.push("-m".into());
                    args.push(m);
                }
                args.push("--".into());
                args.push(prompt);
                SupervisedRunSpec {
                    binary: self.binary_path.clone(),
                    args,
                    stdin_payload: None,
                    cwd,
                    first_byte_timeout: first,
                    hard_timeout: hard,
                }
            }
            HarnessKind::ClaudeCode => {
                let mut args = vec![
                    "-p".to_string(),
                    "--output-format".to_string(),
                    "json".to_string(),
                ];
                if let Some(m) = model {
                    args.push("--model".into());
                    args.push(m);
                }
                // Pass prompt via stdin so private memories never appear in /proc/<pid>/cmdline.
                SupervisedRunSpec {
                    binary: self.binary_path.clone(),
                    args,
                    stdin_payload: Some(prompt),
                    cwd,
                    first_byte_timeout: first,
                    hard_timeout: hard,
                }
            }
            HarnessKind::Codex => {
                let mut args = vec!["exec".to_string(), "--skip-git-repo-check".to_string()];
                if let Some(m) = model {
                    args.push("-m".into());
                    args.push(m);
                }
                args.push("-".into());
                SupervisedRunSpec {
                    binary: self.binary_path.clone(),
                    args,
                    stdin_payload: Some(prompt),
                    cwd,
                    first_byte_timeout: first,
                    hard_timeout: hard,
                }
            }
            HarnessKind::GeminiCli => {
                let mut args = Vec::new();
                if let Some(m) = model {
                    args.push("-m".into());
                    args.push(m);
                }
                args.push("-p".into());
                args.push(prompt);
                SupervisedRunSpec {
                    binary: self.binary_path.clone(),
                    args,
                    stdin_payload: None,
                    cwd,
                    first_byte_timeout: first,
                    hard_timeout: hard,
                }
            }
            HarnessKind::Cursor => {
                let mut args = Vec::new();
                if let Some(m) = model {
                    args.push("--model".into());
                    args.push(m);
                }
                args.push("-p".into());
                args.push(prompt);
                SupervisedRunSpec {
                    binary: self.binary_path.clone(),
                    args,
                    stdin_payload: None,
                    cwd,
                    first_byte_timeout: first,
                    hard_timeout: hard,
                }
            }
            HarnessKind::Antigravity => SupervisedRunSpec {
                binary: self.binary_path.clone(),
                args: vec!["-p".into(), prompt],
                stdin_payload: None,
                cwd,
                first_byte_timeout: first,
                hard_timeout: hard,
            },
        }
    }
}

/// Extracts clean assistant text from structured JSONL (OpenCode `--format json` / Claude JSON)
/// or falls back cleanly to plain stdout. Returns `Err` when Claude reports `is_error: true`.
pub fn extract_harness_text(kind: HarnessKind, raw_stdout: &str) -> Result<String> {
    let trimmed = raw_stdout.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    match kind {
        HarnessKind::OpenCode => {
            // OpenCode `--format json` emits NDJSON events; collect `part.text` ONLY from `type == "text"` events.
            let mut parts = Vec::new();
            let mut saw_json = false;
            for line in trimmed.lines() {
                if let Ok(val) = serde_json::from_str::<serde_json::Value>(line.trim()) {
                    saw_json = true;
                    let ev_type = val.get("type").and_then(|v| v.as_str()).unwrap_or("");
                    if ev_type == "error" {
                        let msg = val
                            .pointer("/error/message")
                            .or_else(|| val.get("message"))
                            .and_then(|v| v.as_str())
                            .unwrap_or("OpenCode returned an error event");
                        anyhow::bail!("{}", anu_core::security::redact_secrets(msg));
                    }
                    if ev_type == "text"
                        && let Some(txt) = val
                            .pointer("/part/text")
                            .or_else(|| val.get("text"))
                            .and_then(|v| v.as_str())
                    {
                        parts.push(txt.to_string());
                    }
                }
            }
            if !parts.is_empty() {
                return Ok(parts.join("").trim().to_string());
            }
            if saw_json {
                return Ok(String::new());
            }
            Ok(trimmed.to_string())
        }
        HarnessKind::ClaudeCode => {
            // Parse full JSON or last JSON line (in case CLI prints a non-JSON prelude warning).
            let parsed = serde_json::from_str::<serde_json::Value>(trimmed).ok().or_else(|| {
                trimmed
                    .lines()
                    .rev()
                    .find_map(|l| serde_json::from_str::<serde_json::Value>(l.trim()).ok())
            });
            if let Some(val) = parsed {
                if val.get("is_error").and_then(|v| v.as_bool()) == Some(true) {
                    let msg = val
                        .get("result")
                        .and_then(|v| v.as_str())
                        .unwrap_or("Claude Code reported an error");
                    anyhow::bail!("{}", anu_core::security::redact_secrets(msg));
                }
                if let Some(res) = val.get("result").and_then(|v| v.as_str()) {
                    return Ok(res.trim().to_string());
                }
            }
            Ok(trimmed.to_string())
        }
        _ => Ok(trimmed.to_string()),
    }
}

#[async_trait]
impl BrainDriver for HarnessDriver {
    fn driver_label(&self) -> String {
        format!("tool:{}", self.kind.id())
    }

    async fn chat_turn(
        &self,
        req: &BrainTurnRequest,
        cancel: CancellationToken,
    ) -> Result<BrainTurnResponse> {
        let prompt = Self::build_prompt(req);
        let spec = self.build_spec(prompt, req.workspace_dir.clone(), req.timeout_secs);
        let out = run_supervised_cli(&spec, cancel).await?;
        if out.exit_code != 0 {
            let detail = if !out.stderr.trim().is_empty() {
                out.stderr.trim()
            } else {
                out.stdout.trim()
            };
            let redacted = anu_core::security::redact_secrets(detail);
            let snippet: String = redacted.chars().take(300).collect();
            anyhow::bail!(
                "{} exited with code {}: {}",
                self.kind.display_name(),
                out.exit_code,
                snippet
            );
        }
        let text = extract_harness_text(self.kind, &out.stdout)?;
        if text.is_empty() {
            anyhow::bail!("{} returned an empty reply", self.kind.display_name());
        }
        Ok(BrainTurnResponse {
            text,
            tool_calls: Vec::new(),
            provider_label: self.kind.display_name().to_string(),
            model: self
                .explicit_model()
                .unwrap_or("default")
                .to_string(),
            latency_ms: out.latency_ms,
            used_backup: false,
        })
    }

    async fn health_probe(&self) -> Result<String> {
        let spec = SupervisedRunSpec {
            binary: self.binary_path.clone(),
            args: vec!["--version".into()],
            stdin_payload: None,
            cwd: None,
            first_byte_timeout: Duration::from_secs(5),
            hard_timeout: Duration::from_secs(8),
        };
        let out = run_supervised_cli(&spec, CancellationToken::new()).await?;
        if out.exit_code != 0 {
            anyhow::bail!(
                "{} probe failed (exit {}): {}",
                self.kind.display_name(),
                out.exit_code,
                anu_core::security::redact_secrets(out.stderr.trim())
            );
        }
        let ver = out.stdout.lines().next().unwrap_or("installed").trim();
        Ok(format!("{} ({ver})", self.kind.display_name()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extract_harness_filters_opencode_types_and_detects_claude_errors() {
        let oc = concat!(
            "{\"type\":\"reasoning\",\"part\":{\"text\":\"secret thought\"}}\n",
            "{\"type\":\"text\",\"part\":{\"text\":\"Hello\"}}\n",
            "{\"type\":\"text\",\"part\":{\"text\":\" world\"}}\n"
        );
        assert_eq!(
            extract_harness_text(HarnessKind::OpenCode, oc).unwrap(),
            "Hello world"
        );

        let claude_err = r#"{"type":"result","is_error":true,"result":"Credit balance is too low"}"#;
        assert!(extract_harness_text(HarnessKind::ClaudeCode, claude_err).is_err());

        let drv = HarnessDriver {
            kind: HarnessKind::OpenCode,
            binary_path: "opencode".into(),
            model: Some("installed-default".into()),
        };
        let spec = drv.build_spec("-bad-flag-prompt".into(), None, 60);
        assert!(!spec.args.contains(&"-m".to_string()));
        assert!(spec.args.contains(&"--".to_string()));
    }
}
