//! Fail-closed Safety Rules engine.
//! Phase 1 uses compile-time typed Rust presets (zero syntax bugs, 100% deterministic);
//! Phase 3 layers optional CEL (`cel-interpreter`) power-user custom rules on top.

use cel_interpreter::{Context as CelContext, Program, Value as CelValue};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SafetyPreset {
    /// Reads/local memory/free public APIs allowed; external writes, shell, & payments ask first.
    SafeDefault,
    /// Ask before any tool side effect (file writes, shell, browser clicks, external sends).
    AskBeforeActing,
    /// Workspace files & sandboxed shell allowed; external sends, vault, & money still ask/deny.
    TrustedWorkspace,
}

impl SafetyPreset {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::SafeDefault => "safe_default",
            Self::AskBeforeActing => "ask_before_acting",
            Self::TrustedWorkspace => "trusted_workspace",
        }
    }

    pub fn parse(s: &str) -> Self {
        match s {
            "ask_before_acting" => Self::AskBeforeActing,
            "trusted_workspace" => Self::TrustedWorkspace,
            _ => Self::SafeDefault,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ActionKind {
    ReadWorkspace,
    WriteWorkspace,
    RunSandboxShell,
    RunHostShell,
    ReadPublicApi,
    PaidApiCall,
    BrowseRead,
    BrowseAct,
    DesktopAct,
    SendExternalEmail,
    SendPeerMessage,
    SendPeerFile,
    VaultBlindFill,
    FinancialTransfer,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ActionRequest {
    pub kind: ActionKind,
    pub target: String,
    pub estimated_cost_usd: f64,
    pub is_group_chat: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "decision", rename_all = "snake_case")]
pub enum PolicyDecision {
    Allow,
    RequireApproval { reason: String },
    Deny { reason: String },
}

/// Optional power-user CEL custom rule (Phase 3). Any evaluation error fails closed (`Deny`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CelPolicyRule {
    pub name: String,
    /// CEL expression evaluated with `action`, `target`, `cost`, `is_group`.
    /// When expression evaluates to `true`, `effect` applies.
    pub expr: String,
    pub effect: PolicyDecision,
}

pub struct PolicyEngine {
    pub preset: SafetyPreset,
    pub paid_api_budget_usd: f64,
    pub cel_rules: Vec<CelPolicyRule>,
}

impl Default for PolicyEngine {
    fn default() -> Self {
        Self {
            preset: SafetyPreset::SafeDefault,
            paid_api_budget_usd: 0.0,
            cel_rules: Vec::new(),
        }
    }
}

impl PolicyEngine {
    pub fn new(preset: SafetyPreset) -> Self {
        Self {
            preset,
            ..Self::default()
        }
    }

    /// Evaluates an action fail-closed. Hard invariants always win over presets and custom rules.
    pub fn evaluate(&self, req: &ActionRequest) -> PolicyDecision {
        // 1. Hard non-overridable invariants.
        if req.kind == ActionKind::FinancialTransfer {
            return PolicyDecision::Deny {
                reason: "Automatic money transfers are always blocked for your safety.".into(),
            };
        }
        if req.is_group_chat
            && matches!(
                req.kind,
                ActionKind::VaultBlindFill
                    | ActionKind::RunHostShell
                    | ActionKind::SendExternalEmail
                    | ActionKind::SendPeerFile
            )
        {
            return PolicyDecision::Deny {
                reason: "Sensitive actions are never permitted from group chats.".into(),
            };
        }
        if req.kind == ActionKind::PaidApiCall && req.estimated_cost_usd > self.paid_api_budget_usd
        {
            return PolicyDecision::RequireApproval {
                reason: format!(
                    "This paid API call (~${:.3}) exceeds your auto-spend cap (${:.2}).",
                    req.estimated_cost_usd, self.paid_api_budget_usd
                ),
            };
        }

        // 2. Optional Phase 3 CEL custom rules (fail-closed on invalid CEL).
        for rule in &self.cel_rules {
            match eval_cel_rule(rule, req) {
                Ok(true) => return rule.effect.clone(),
                Ok(false) => {}
                Err(e) => {
                    return PolicyDecision::Deny {
                        reason: format!("Custom safety rule '{}' failed closed: {e}", rule.name),
                    };
                }
            }
        }

        // 3. Deterministic typed preset rules.
        match self.preset {
            SafetyPreset::SafeDefault => match req.kind {
                ActionKind::ReadWorkspace
                | ActionKind::ReadPublicApi
                | ActionKind::BrowseRead
                | ActionKind::SendPeerMessage => PolicyDecision::Allow,
                ActionKind::WriteWorkspace | ActionKind::RunSandboxShell => PolicyDecision::Allow,
                ActionKind::RunHostShell => PolicyDecision::RequireApproval {
                    reason: format!("Run command on your computer: {}", req.target),
                },
                ActionKind::BrowseAct | ActionKind::DesktopAct => PolicyDecision::RequireApproval {
                    reason: format!("Interact with live site/desktop: {}", req.target),
                },
                ActionKind::SendExternalEmail => PolicyDecision::RequireApproval {
                    reason: format!("Send email to {}", req.target),
                },
                ActionKind::SendPeerFile => PolicyDecision::RequireApproval {
                    reason: format!("Share file '{}' with friend's bot", req.target),
                },
                ActionKind::VaultBlindFill => PolicyDecision::RequireApproval {
                    reason: format!("Sign in to {} using Saved Passwords", req.target),
                },
                ActionKind::PaidApiCall => PolicyDecision::RequireApproval {
                    reason: format!("Run paid tool call on {}", req.target),
                },
                ActionKind::FinancialTransfer => PolicyDecision::Deny {
                    reason: "Blocked".into(),
                },
            },
            SafetyPreset::AskBeforeActing => match req.kind {
                ActionKind::ReadWorkspace | ActionKind::ReadPublicApi | ActionKind::BrowseRead => {
                    PolicyDecision::Allow
                }
                _ => PolicyDecision::RequireApproval {
                    reason: format!("Confirm action ({:?}) on {}", req.kind, req.target),
                },
            },
            SafetyPreset::TrustedWorkspace => match req.kind {
                ActionKind::ReadWorkspace
                | ActionKind::WriteWorkspace
                | ActionKind::RunSandboxShell
                | ActionKind::ReadPublicApi
                | ActionKind::BrowseRead
                | ActionKind::BrowseAct
                | ActionKind::SendPeerMessage => PolicyDecision::Allow,
                ActionKind::RunHostShell
                | ActionKind::DesktopAct
                | ActionKind::SendExternalEmail
                | ActionKind::SendPeerFile
                | ActionKind::VaultBlindFill
                | ActionKind::PaidApiCall => PolicyDecision::RequireApproval {
                    reason: format!("Confirm external/sensitive action on {}", req.target),
                },
                ActionKind::FinancialTransfer => PolicyDecision::Deny {
                    reason: "Blocked".into(),
                },
            },
        }
    }
}

fn eval_cel_rule(rule: &CelPolicyRule, req: &ActionRequest) -> anyhow::Result<bool> {
    let program =
        Program::compile(&rule.expr).map_err(|e| anyhow::anyhow!("CEL compile error: {e:?}"))?;
    let mut ctx = CelContext::default();
    let action_name = format!("{:?}", req.kind);
    ctx.add_variable("action", action_name)
        .map_err(|e| anyhow::anyhow!("{e:?}"))?;
    ctx.add_variable("target", req.target.clone())
        .map_err(|e| anyhow::anyhow!("{e:?}"))?;
    ctx.add_variable("cost", req.estimated_cost_usd)
        .map_err(|e| anyhow::anyhow!("{e:?}"))?;
    ctx.add_variable("is_group", req.is_group_chat)
        .map_err(|e| anyhow::anyhow!("{e:?}"))?;

    match program.execute(&ctx) {
        Ok(CelValue::Bool(b)) => Ok(b),
        Ok(other) => anyhow::bail!("expected bool from CEL rule, got {other:?}"),
        Err(e) => anyhow::bail!("CEL execution error: {e:?}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn financial_transfers_and_group_vault_always_denied() {
        let engine = PolicyEngine::new(SafetyPreset::TrustedWorkspace);
        assert!(matches!(
            engine.evaluate(&ActionRequest {
                kind: ActionKind::FinancialTransfer,
                target: "bank.com".into(),
                estimated_cost_usd: 10.0,
                is_group_chat: false,
            }),
            PolicyDecision::Deny { .. }
        ));
        assert!(matches!(
            engine.evaluate(&ActionRequest {
                kind: ActionKind::VaultBlindFill,
                target: "github.com".into(),
                estimated_cost_usd: 0.0,
                is_group_chat: true,
            }),
            PolicyDecision::Deny { .. }
        ));
    }

    #[test]
    fn cel_custom_rule_blocks_target_and_fails_closed_on_syntax_error() {
        let mut engine = PolicyEngine::new(SafetyPreset::SafeDefault);
        engine.cel_rules.push(CelPolicyRule {
            name: "block-evil".into(),
            expr: "target.contains('evil.com')".into(),
            effect: PolicyDecision::Deny {
                reason: "blocked by custom rule".into(),
            },
        });
        assert!(matches!(
            engine.evaluate(&ActionRequest {
                kind: ActionKind::BrowseRead,
                target: "https://evil.com/page".into(),
                estimated_cost_usd: 0.0,
                is_group_chat: false,
            }),
            PolicyDecision::Deny { .. }
        ));

        engine.cel_rules.push(CelPolicyRule {
            name: "broken".into(),
            expr: "((( invalid cel".into(),
            effect: PolicyDecision::Allow,
        });
        assert!(matches!(
            engine.evaluate(&ActionRequest {
                kind: ActionKind::ReadWorkspace,
                target: "notes.md".into(),
                estimated_cost_usd: 0.0,
                is_group_chat: false,
            }),
            PolicyDecision::Deny { .. }
        ));
    }
}
