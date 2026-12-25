//! Built-in Health Doctor: plain-English diagnostics, 1-click fix commands,
//! sandbox preflight probes (including Ubuntu 24.04 AppArmor `bwrap` detection),
//! and auto-redacted Debug Bundle export.

use std::process::Command;

use chrono::Utc;
use serde::{Deserialize, Serialize};

use crate::db::Store;
use crate::security::redact_secrets;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CheckStatus {
    Healthy,
    Warn,
    Error,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DoctorCheck {
    pub id: String,
    pub title: String,
    pub status: CheckStatus,
    pub summary: String,
    pub why: String,
    pub fix_label: Option<String>,
    pub fix_command: Option<String>,
    pub fix_action: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DoctorReport {
    pub overall: CheckStatus,
    pub checked_at: String,
    pub checks: Vec<DoctorCheck>,
}

pub fn run_core_diagnostics(
    store: &Store,
    ai_summary: Option<DoctorCheck>,
    whatsapp_check: Option<DoctorCheck>,
    telegram_check: Option<DoctorCheck>,
) -> DoctorReport {
    let mut checks = Vec::new();

    // 1. Database integrity & backups
    match store.integrity_check() {
        Ok(true) => checks.push(DoctorCheck {
            id: "sqlite".into(),
            title: "Local Storage & Backups".into(),
            status: CheckStatus::Healthy,
            summary: "Database is healthy and ready.".into(),
            why: "Your chats, memories, and saved passwords are stored safely on this device.".into(),
            fix_label: Some("Create Backup Now".into()),
            fix_command: None,
            fix_action: Some("backup_now".into()),
        }),
        Ok(false) | Err(_) => checks.push(DoctorCheck {
            id: "sqlite".into(),
            title: "Local Storage & Backups".into(),
            status: CheckStatus::Error,
            summary: "Database reported an integrity issue.".into(),
            why: "Sudden power loss or disk errors can damage local storage.".into(),
            fix_label: Some("Restore Latest Backup".into()),
            fix_command: None,
            fix_action: None,
        }),
    }

    // 2. Dead-letter outbox check
    let dead = store.list_dead_letter_outbox().map(|v| v.len()).unwrap_or(0);
    if dead > 0 {
        checks.push(DoctorCheck {
            id: "outbox".into(),
            title: "Message Delivery Queue".into(),
            status: CheckStatus::Warn,
            summary: format!("{dead} message(s) could not be delivered after retries."),
            why: "Your network or messaging app was unreachable when Anu tried to send them.".into(),
            fix_label: Some("Check Connections".into()),
            fix_command: None,
            fix_action: Some("open_connections".into()),
        });
    } else {
        checks.push(DoctorCheck {
            id: "outbox".into(),
            title: "Message Delivery Queue".into(),
            status: CheckStatus::Healthy,
            summary: "All queued messages delivered.".into(),
            why: "No stuck or failed outbound messages.".into(),
            fix_label: None,
            fix_command: None,
            fix_action: None,
        });
    }

    // 3. System clock sanity (important for WhatsApp & TLS)
    let year = Utc::now().format("%Y").to_string().parse::<i32>().unwrap_or(2026);
    if year < 2025 {
        checks.push(DoctorCheck {
            id: "clock".into(),
            title: "System Clock Sync".into(),
            status: CheckStatus::Error,
            summary: "Your computer's clock appears out of date.".into(),
            why: "WhatsApp and secure API connections disconnect when system time drifts.".into(),
            fix_label: Some("Sync System Clock".into()),
            fix_command: Some("sudo timedatectl set-ntp true".into()),
            fix_action: None,
        });
    } else {
        checks.push(DoctorCheck {
            id: "clock".into(),
            title: "System Clock Sync".into(),
            status: CheckStatus::Healthy,
            summary: "System clock looks normal.".into(),
            why: "Accurate time keeps WhatsApp and secure connections stable.".into(),
            fix_label: None,
            fix_command: None,
            fix_action: None,
        });
    }

    // 4. Optional AI / Messaging checks passed in from server state
    if let Some(c) = ai_summary {
        checks.push(c);
    }
    if let Some(c) = whatsapp_check {
        checks.push(c);
    }
    if let Some(c) = telegram_check {
        checks.push(c);
    }

    // 5. Private Sandbox Ladder preflight (bwrap + Podman/Docker)
    checks.push(probe_sandbox_ladder());

    let overall = if checks.iter().any(|c| c.status == CheckStatus::Error) {
        CheckStatus::Error
    } else if checks.iter().any(|c| c.status == CheckStatus::Warn) {
        CheckStatus::Warn
    } else {
        CheckStatus::Healthy
    };

    DoctorReport {
        overall,
        checked_at: Utc::now().to_rfc3339(),
        checks,
    }
}

pub fn probe_sandbox_ladder() -> DoctorCheck {
    if cfg!(target_os = "linux") {
        let bwrap_res = Command::new("bwrap")
            .args([
                "--unshare-all",
                "--ro-bind",
                "/usr",
                "/usr",
                "--ro-bind-try",
                "/lib",
                "/lib",
                "--ro-bind-try",
                "/lib64",
                "/lib64",
                "--ro-bind-try",
                "/bin",
                "/bin",
                "--",
                "/usr/bin/true",
            ])
            .output();
        match bwrap_res {
            Ok(out) if out.status.success() => {
                let engine = detect_container_engine();
                return DoctorCheck {
                    id: "sandbox".into(),
                    title: "Private Sandbox & Browser Engine".into(),
                    status: CheckStatus::Healthy,
                    summary: match engine {
                        Some(e) => format!("Built-in private sandbox active; {e} ready for Browser & Desktop."),
                        None => "Built-in private sandbox active (Browser container optional).".into(),
                    },
                    why: "Scripts run isolated from your personal files and passwords.".into(),
                    fix_label: None,
                    fix_command: None,
                    fix_action: None,
                };
            }
            Ok(out) => {
                let stderr = String::from_utf8_lossy(&out.stderr);
                if stderr.contains("uid map") || stderr.contains("Permission denied") {
                    return DoctorCheck {
                        id: "sandbox".into(),
                        title: "Private Sandbox".into(),
                        status: CheckStatus::Warn,
                        summary: "Ubuntu AppArmor is blocking local sandboxes (Safe Approval Mode active).".into(),
                        why: "Ubuntu 24.04+ restricts unprivileged sandboxes by default. Anu automatically fell back to Safe Approval Mode so everything still works.".into(),
                        fix_label: Some("Copy 1-Line Ubuntu Fix".into()),
                        fix_command: Some(
                            "printf 'abi <abi/4.0>,\\ninclude <tunables/global>\\nprofile bwrap /usr/bin/bwrap flags=(unconfined) { userns, }\\n' | sudo tee /etc/apparmor.d/bwrap && sudo systemctl reload apparmor".into()
                        ),
                        fix_action: None,
                    };
                }
            }
            Err(_) => {}
        }
    }

    if let Some(engine) = detect_container_engine() {
        return DoctorCheck {
            id: "sandbox".into(),
            title: "Private Sandbox".into(),
            status: CheckStatus::Healthy,
            summary: format!("Using {engine} container isolation."),
            why: "Container engine is installed and ready for sandboxed tasks and browser sessions.".into(),
            fix_label: None,
            fix_command: None,
            fix_action: None,
        };
    }

    DoctorCheck {
        id: "sandbox".into(),
        title: "Private Sandbox".into(),
        status: CheckStatus::Warn,
        summary: "Running in Safe Approval Mode (optional Browser Engine not installed).".into(),
        why: "Core chat, WhatsApp, Telegram, and memory work normally. Install Podman or Docker only if you want Browser & Desktop automation.".into(),
        fix_label: Some("Install Podman (Optional)".into()),
        fix_command: Some("sudo apt install -y podman bubblewrap".into()),
        fix_action: None,
    }
}

pub fn detect_container_engine() -> Option<&'static str> {
    ["podman", "docker"].into_iter().find(|&bin| {
        Command::new(bin)
            .arg("--version")
            .output()
            .is_ok_and(|o| o.status.success())
    })
}

/// Generates a plain-text, auto-redacted debug bundle safe to share in a bug report.
pub fn build_redacted_debug_bundle(report: &DoctorReport, recent_logs: &[String]) -> String {
    let raw = serde_json::json!({
        "anu_bot_version": env!("CARGO_PKG_VERSION"),
        "os": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "generated_at": Utc::now().to_rfc3339(),
        "doctor": report,
        "recent_logs": recent_logs,
    });
    let pretty = serde_json::to_string_pretty(&raw).unwrap_or_default();
    redact_secrets(&pretty)
}
