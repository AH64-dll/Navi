//! Auto-discovery of installed AI tools and safe IDE MCP configurator (imported from Agent Connector).

use std::path::PathBuf;
use std::process::Command;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio_util::sync::CancellationToken;

use crate::harness::HarnessKind;
use crate::supervisor::{SupervisedRunSpec, resolve_binary_path, run_supervised_cli};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiscoveredTool {
    pub id: String,
    pub name: String,
    pub binary_path: Option<String>,
    pub installed: bool,
    pub ready: bool,
    pub version: Option<String>,
    pub protocol: String,
    pub note: String,
}

/// Async non-blocking tool discovery with 3-second per-tool timeouts so a hung binary
/// can never stall the HTTP server.
pub async fn discover_installed_tools_async() -> Vec<DiscoveredTool> {
    let mut results = Vec::new();
    for kind in HarnessKind::all() {
        let found = kind
            .candidate_binaries()
            .iter()
            .find_map(|bin| resolve_binary_path(bin));

        let (installed, version, ready, note) = match found.as_ref() {
            Some(bin) => {
                let spec = SupervisedRunSpec {
                    binary: bin.clone(),
                    args: vec!["--version".into()],
                    stdin_payload: None,
                    cwd: None,
                    first_byte_timeout: Duration::from_secs(3),
                    hard_timeout: Duration::from_secs(3),
                };
                let ver = run_supervised_cli(&spec, CancellationToken::new())
                    .await
                    .ok()
                    .filter(|o| o.exit_code == 0)
                    .map(|o| {
                        o.stdout
                            .lines()
                            .next()
                            .unwrap_or("")
                            .trim()
                            .to_string()
                    })
                    .filter(|s| !s.is_empty());
                let is_ready = ver.is_some();
                let note = if let Some(ref v) = ver {
                    format!("Detected on this computer ({v}). Uses your existing sign-in legally.")
                } else {
                    "Installed, but version probe did not respond yet. Click Test to verify.".into()
                };
                (true, ver, is_ready, note)
            }
            None => (
                false,
                None,
                false,
                format!("{} is not installed on this computer.", kind.display_name()),
            ),
        };

        results.push(DiscoveredTool {
            id: kind.id().to_string(),
            name: kind.display_name().to_string(),
            binary_path: found,
            installed,
            ready,
            version,
            protocol: kind.protocol_label().to_string(),
            note,
        });
    }

    let ollama_bin = resolve_binary_path("ollama");
    let ollama_up = tokio::task::spawn_blocking(|| {
        std::net::TcpStream::connect_timeout(
            &"127.0.0.1:11434".parse().unwrap(),
            Duration::from_millis(120),
        )
        .is_ok()
    })
    .await
    .unwrap_or(false);

    results.push(DiscoveredTool {
        id: "ollama".into(),
        name: "Local Ollama".into(),
        binary_path: ollama_bin.clone(),
        installed: ollama_bin.is_some() || ollama_up,
        ready: ollama_up,
        version: None,
        protocol: "Local HTTP API".into(),
        note: if ollama_up {
            "Ollama is running locally — free and 100% private.".into()
        } else if ollama_bin.is_some() {
            "Ollama is installed. Start it with `ollama serve` to use offline models.".into()
        } else {
            "Not installed. Optional free offline AI engine.".into()
        },
    });

    results
}

/// Scans PATH and common install locations to show ready-to-use 1-click AI cards in the Setup Wizard.
pub fn discover_installed_tools() -> Vec<DiscoveredTool> {
    let mut results = Vec::new();
    for kind in HarnessKind::all() {
        let found = kind
            .candidate_binaries()
            .iter()
            .find_map(|bin| resolve_binary_path(bin));

        let (installed, version, ready, note) = match found.as_ref() {
            Some(bin) => {
                let ver = Command::new(bin)
                    .arg("--version")
                    .output()
                    .ok()
                    .filter(|o| o.status.success())
                    .map(|o| {
                        String::from_utf8_lossy(&o.stdout)
                            .lines()
                            .next()
                            .unwrap_or("")
                            .trim()
                            .to_string()
                    })
                    .filter(|s| !s.is_empty());
                (
                    true,
                    ver.clone(),
                    true,
                    format!(
                        "Detected on this computer ({}). Uses your existing sign-in legally.",
                        ver.unwrap_or_else(|| "ready".into())
                    ),
                )
            }
            None => (
                false,
                None,
                false,
                format!("{} is not installed on this computer.", kind.display_name()),
            ),
        };

        results.push(DiscoveredTool {
            id: kind.id().to_string(),
            name: kind.display_name().to_string(),
            binary_path: found,
            installed,
            ready,
            version,
            protocol: kind.protocol_label().to_string(),
            note,
        });
    }

    // Also probe local Ollama daemon on 127.0.0.1:11434 (fast non-blocking TCP check).
    let ollama_bin = resolve_binary_path("ollama");
    let ollama_up = std::net::TcpStream::connect_timeout(
        &"127.0.0.1:11434".parse().unwrap(),
        std::time::Duration::from_millis(120),
    )
    .is_ok();
    results.push(DiscoveredTool {
        id: "ollama".into(),
        name: "Local Ollama".into(),
        binary_path: ollama_bin.clone(),
        installed: ollama_bin.is_some() || ollama_up,
        ready: ollama_up,
        version: None,
        protocol: "Local HTTP API".into(),
        note: if ollama_up {
            "Ollama is running locally — free and 100% private.".into()
        } else if ollama_bin.is_some() {
            "Ollama is installed. Start it with `ollama serve` to use offline models.".into()
        } else {
            "Not installed. Optional free offline AI engine.".into()
        },
    });

    results
}

/// Safe idempotent IDE MCP config patching (preserving pre-existing keys & creating `.bak` backups).
pub fn patch_ide_mcp_config(
    config_path: &PathBuf,
    top_key: &str,
    server_name: &str,
    anu_binary: &str,
    opencode_format: bool,
) -> anyhow::Result<Option<PathBuf>> {
    let existing = if config_path.exists() {
        Some(std::fs::read_to_string(config_path)?)
    } else {
        None
    };

    let mut root: serde_json::Value = match existing.as_deref() {
        Some(raw) if !raw.trim().is_empty() => serde_json::from_str(raw)?,
        _ => serde_json::json!({}),
    };
    let root_obj = root
        .as_object_mut()
        .ok_or_else(|| anyhow::anyhow!("IDE config root must be a JSON object"))?;
    if !root_obj.contains_key(top_key) {
        root_obj.insert(top_key.to_string(), serde_json::json!({}));
    }
    let servers = root_obj
        .get_mut(top_key)
        .and_then(|v| v.as_object_mut())
        .ok_or_else(|| anyhow::anyhow!("'{top_key}' must be a JSON object"))?;

    let entry = if opencode_format {
        serde_json::json!({
            "type": "local",
            "command": [anu_binary, "mcp"],
            "enabled": true
        })
    } else {
        serde_json::json!({
            "command": anu_binary,
            "args": ["mcp"]
        })
    };
    servers.insert(server_name.to_string(), entry);

    let backup = if config_path.exists() {
        let bak = config_path.with_extension("json.bak");
        std::fs::copy(config_path, &bak)?;
        Some(bak)
    } else {
        None
    };

    let prev_perms = std::fs::metadata(config_path).ok().map(|m| m.permissions());
    if let Some(parent) = config_path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp = config_path.with_extension(format!(
        "json.{}.{}.tmp",
        std::process::id(),
        anu_core::lock::generate_random_hex(4)
    ));
    std::fs::write(&tmp, serde_json::to_string_pretty(&root)?)?;
    if let Some(perms) = prev_perms {
        let _ = std::fs::set_permissions(&tmp, perms);
    }
    std::fs::rename(&tmp, config_path)?;
    Ok(backup)
}
