//! Email, Calendar & Optional Triage-Only Agent Mail channel adapter.
//! Enforces PolicyEngine approval before any external email send.

use serde::{Deserialize, Serialize};

use anu_core::policy::{ActionKind, ActionRequest, PolicyDecision, PolicyEngine};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EmailAccountConfig {
    pub provider: String, // "gmail" | "imap" | "agent_mail"
    pub address: String,
    pub imap_host: Option<String>,
    pub smtp_host: Option<String>,
    pub triage_only: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OutboundEmailDraft {
    pub to: String,
    pub subject: String,
    pub body: String,
}

/// Evaluates whether an outbound email may proceed or requires a human ApprovalCard.
pub fn check_email_send_policy(
    policy: &PolicyEngine,
    draft: &OutboundEmailDraft,
    is_group_chat: bool,
) -> PolicyDecision {
    policy.evaluate(&ActionRequest {
        kind: ActionKind::SendExternalEmail,
        target: format!("{} ({})", draft.to, draft.subject),
        estimated_cost_usd: 0.0,
        is_group_chat,
    })
}
