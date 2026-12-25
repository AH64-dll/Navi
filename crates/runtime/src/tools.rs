//! Native tool catalog & policy-checked executor for `AgentRuntime` (Mode A BYOK tool-calling loop).
//! Wires workspace files, Tier 1 sandboxed shell, Monid public social API, and Tier 2 Playwright browser.

use std::path::Path;

use anyhow::Result;
use serde_json::{Value, json};

use anu_brains::BrainToolSpec;
use anu_core::db::Store;
use anu_core::policy::{ActionKind, ActionRequest};
use anu_core::security::{
    redact_secrets, resolve_safe_path, resolve_safe_write_path, validate_public_https_url,
};
use anu_sandbox::addons::{MonidClient, MonidConfig};
use anu_sandbox::tier1::run_in_tier1;
use anu_sandbox::tier2::Tier2Manager;

const MAX_TOOL_OUTPUT_CHARS: usize = 16_000;
const MAX_READ_BYTES: u64 = 128 * 1024;

/// Holds per-turn browser lease state so multi-step `browser_open` -> `browser_act` calls reuse one page.
#[derive(Debug, Default)]
pub struct TurnToolState {
    pub browser_lease_id: Option<String>,
    pub browser_lease_mode: Option<String>,
    pub last_browser_url: Option<String>,
}

/// Outcome of executing one native tool call.
pub struct ToolExecutionOutcome {
    pub output: String,
    pub emit_live_view_card: bool,
}

/// Builds the list of native tool schemas exposed to Mode A API models.
/// Sensitive vault tools are omitted entirely outside the owner's private DM.
pub fn native_tool_specs(is_group_chat: bool) -> Vec<BrainToolSpec> {
    let mut tools = vec![
        BrainToolSpec {
            name: "workspace_list_files".into(),
            description: "List files in the Anu workspace directory.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "subdir": {
                        "type": "string",
                        "description": "Optional relative subdirectory inside the workspace."
                    }
                }
            }),
        },
        BrainToolSpec {
            name: "workspace_read_file".into(),
            description: "Read a UTF-8 text file from the Anu workspace directory.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "path": {
                        "type": "string",
                        "description": "Relative file path inside the workspace."
                    }
                },
                "required": ["path"]
            }),
        },
        BrainToolSpec {
            name: "workspace_write_file".into(),
            description: "Create or overwrite a UTF-8 text file inside the Anu workspace directory.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "path": {
                        "type": "string",
                        "description": "Relative file path inside the workspace."
                    },
                    "content": {
                        "type": "string",
                        "description": "File contents to write."
                    }
                },
                "required": ["path", "content"]
            }),
        },
        BrainToolSpec {
            name: "sandbox_run_command".into(),
            description: "Run a command inside the isolated Tier 1 sandbox (no network, no host secrets, workspace mounted at /workspace).".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "program": {
                        "type": "string",
                        "description": "Executable name or path (e.g. 'python3', 'ls', 'sh')."
                    },
                    "args": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Command arguments."
                    }
                },
                "required": ["program"]
            }),
        },
        BrainToolSpec {
            name: "social_fetch".into(),
            description: "Fetch public social data via the Monid Free Social Data add-on (e.g. /free/reddit/search, /free/youtube/transcript). Requires the add-on to be enabled.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "endpoint": {
                        "type": "string",
                        "description": "Monid endpoint path starting with /free/."
                    },
                    "params": {
                        "type": "object",
                        "description": "Public query parameters (never include personal emails, phones, or secrets)."
                    }
                },
                "required": ["endpoint"]
            }),
        },
        BrainToolSpec {
            name: "browser_open".into(),
            description: "Open a public HTTPS URL in the sandboxed Tier 2 browser and return its accessibility snapshot with element refs.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "url": {
                        "type": "string",
                        "description": "Public https:// URL to open."
                    },
                    "writable": {
                        "type": "boolean",
                        "description": "Set true if you intend to click/type/sign-in on this page."
                    }
                },
                "required": ["url"]
            }),
        },
        BrainToolSpec {
            name: "browser_act".into(),
            description: "Interact with the currently open Tier 2 browser page (click, type, press, or scroll) and return the updated accessibility snapshot.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "action": {
                        "type": "string",
                        "enum": ["click", "type", "press", "scroll"],
                        "description": "Interaction kind."
                    },
                    "ref_id": { "type": "string", "description": "Accessibility ref id from browser_open snapshot." },
                    "selector": { "type": "string", "description": "Optional CSS selector fallback." },
                    "text": { "type": "string", "description": "Text to type when action is 'type'." },
                    "key": { "type": "string", "description": "Key name when action is 'press' (e.g. Enter)." },
                    "delta_y": { "type": "number", "description": "Vertical scroll pixels when action is 'scroll'." }
                },
                "required": ["action"]
            }),
        },
        BrainToolSpec {
            name: "browser_screenshot".into(),
            description: "Capture a screenshot of the currently open Tier 2 browser page and refresh Live View.".into(),
            parameters: json!({
                "type": "object",
                "properties": {}
            }),
        },
    ];

    if !is_group_chat {
        tools.push(BrainToolSpec {
            name: "vault_list_entries".into(),
            description: "List Saved Passwords metadata (id, label, domain, username — never plaintext passwords) so you can use browser_blind_fill.".into(),
            parameters: json!({
                "type": "object",
                "properties": {}
            }),
        });
        tools.push(BrainToolSpec {
            name: "browser_blind_fill".into(),
            description: "Fill a saved password directly into a password field in the Tier 2 browser without ever exposing the password to chat or model context.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "vault_id": { "type": "string", "description": "ID from vault_list_entries." },
                    "selector": { "type": "string", "description": "CSS selector of the input field (e.g. input[type='password'])." },
                    "expected_domain": { "type": "string", "description": "Pinned domain of the site (e.g. github.com)." }
                },
                "required": ["vault_id", "selector", "expected_domain"]
            }),
        });
    }

    tools
}

/// Maps a tool call to its fail-closed `ActionRequest` plus human-readable ApprovalCard fields.
pub fn classify_tool_action(
    tool_name: &str,
    args: &Value,
    is_group_chat: bool,
) -> (ActionRequest, String, String) {
    match tool_name {
        "workspace_list_files" => {
            let target = args["subdir"].as_str().unwrap_or(".").to_string();
            (
                ActionRequest {
                    kind: ActionKind::ReadWorkspace,
                    target: target.clone(),
                    estimated_cost_usd: 0.0,
                    is_group_chat,
                },
                "List workspace files".into(),
                format!("workspace_list_files({target})"),
            )
        }
        "workspace_read_file" => {
            let target = args["path"].as_str().unwrap_or("").to_string();
            (
                ActionRequest {
                    kind: ActionKind::ReadWorkspace,
                    target: target.clone(),
                    estimated_cost_usd: 0.0,
                    is_group_chat,
                },
                "Read workspace file".into(),
                format!("workspace_read_file({target})"),
            )
        }
        "workspace_write_file" => {
            let target = args["path"].as_str().unwrap_or("").to_string();
            let bytes = args["content"].as_str().map(str::len).unwrap_or(0);
            (
                ActionRequest {
                    kind: ActionKind::WriteWorkspace,
                    target: target.clone(),
                    estimated_cost_usd: 0.0,
                    is_group_chat,
                },
                format!("Write file '{target}'"),
                format!("workspace_write_file(path={target:?}, bytes={bytes})"),
            )
        }
        "sandbox_run_command" => {
            let prog = args["program"].as_str().unwrap_or("").to_string();
            let argv: Vec<String> = args["args"]
                .as_array()
                .map(|a| {
                    a.iter()
                        .filter_map(|v| v.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default();
            let preview = if argv.is_empty() {
                prog.clone()
            } else {
                format!("{prog} {}", argv.join(" "))
            };
            (
                ActionRequest {
                    kind: ActionKind::RunSandboxShell,
                    target: preview.clone(),
                    estimated_cost_usd: 0.0,
                    is_group_chat,
                },
                "Run sandboxed command".into(),
                preview,
            )
        }
        "social_fetch" => {
            let ep = args["endpoint"].as_str().unwrap_or("").trim().to_string();
            let is_free = ep.starts_with("/free/");
            (
                ActionRequest {
                    kind: if is_free {
                        ActionKind::ReadPublicApi
                    } else {
                        ActionKind::PaidApiCall
                    },
                    target: ep.clone(),
                    estimated_cost_usd: if is_free { 0.0 } else { 0.05 },
                    is_group_chat,
                },
                format!("Fetch social data ({ep})"),
                format!("social_fetch(endpoint={ep:?})"),
            )
        }
        "browser_open" => {
            let url = args["url"].as_str().unwrap_or("").to_string();
            (
                ActionRequest {
                    kind: ActionKind::BrowseRead,
                    target: url.clone(),
                    estimated_cost_usd: 0.0,
                    is_group_chat,
                },
                "Open webpage in sandboxed browser".into(),
                format!("browser_open({url})"),
            )
        }
        "browser_act" => {
            let action = args["action"].as_str().unwrap_or("click");
            let target = args["ref_id"]
                .as_str()
                .or_else(|| args["selector"].as_str())
                .unwrap_or("page");
            let preview = format!("browser_act(action={action}, target={target})");
            (
                ActionRequest {
                    kind: ActionKind::BrowseAct,
                    target: format!("{action}:{target}"),
                    estimated_cost_usd: 0.0,
                    is_group_chat,
                },
                format!("Interact with live webpage ({action})"),
                preview,
            )
        }
        "browser_screenshot" => (
            ActionRequest {
                kind: ActionKind::BrowseRead,
                target: "screenshot".into(),
                estimated_cost_usd: 0.0,
                is_group_chat,
            },
            "Take browser screenshot".into(),
            "browser_screenshot()".into(),
        ),
        "vault_list_entries" => (
            ActionRequest {
                kind: if is_group_chat {
                    ActionKind::VaultBlindFill
                } else {
                    ActionKind::ReadWorkspace
                },
                target: "saved_passwords_metadata".into(),
                estimated_cost_usd: 0.0,
                is_group_chat,
            },
            "List saved password labels".into(),
            "vault_list_entries()".into(),
        ),
        "browser_blind_fill" => {
            let domain = args["expected_domain"].as_str().unwrap_or("").to_string();
            let selector = args["selector"].as_str().unwrap_or("").to_string();
            (
                ActionRequest {
                    kind: ActionKind::VaultBlindFill,
                    target: domain.clone(),
                    estimated_cost_usd: 0.0,
                    is_group_chat,
                },
                format!("Sign in to {domain} using Saved Passwords"),
                format!("browser_blind_fill(domain={domain:?}, selector={selector:?})"),
            )
        }
        other => (
            ActionRequest {
                kind: ActionKind::RunHostShell,
                target: other.to_string(),
                estimated_cost_usd: 0.0,
                is_group_chat,
            },
            format!("Run unknown tool '{other}'"),
            other.to_string(),
        ),
    }
}

/// Borrowed execution context for a single turn's native tool calls.
pub struct ToolExecCtx<'a> {
    pub workspace_dir: &'a Path,
    pub store: &'a Store,
    pub tier2: Option<&'a Tier2Manager>,
    pub owner_tag: &'a str,
    pub is_group_chat: bool,
}

/// Executes an already policy-approved native tool call and redacts secrets from its result.
pub async fn execute_native_tool(
    tool_name: &str,
    args: &Value,
    ctx: &ToolExecCtx<'_>,
    turn_state: &mut TurnToolState,
) -> ToolExecutionOutcome {
    let outcome = match tool_name {
        "workspace_list_files" => exec_workspace_list(ctx.workspace_dir, args),
        "workspace_read_file" => exec_workspace_read(ctx.workspace_dir, args),
        "workspace_write_file" => exec_workspace_write(ctx.workspace_dir, args),
        "sandbox_run_command" => exec_sandbox_shell(ctx.workspace_dir, args).await,
        "social_fetch" => exec_social_fetch(ctx.store, args).await,
        "browser_open" => exec_browser_open(ctx.tier2, turn_state, ctx.owner_tag, args).await,
        "browser_act" => exec_browser_act(ctx.tier2, turn_state, ctx.owner_tag, args).await,
        "browser_screenshot" => exec_browser_screenshot(ctx.tier2, turn_state).await,
        "vault_list_entries" => exec_vault_list(ctx.store, ctx.is_group_chat),
        "browser_blind_fill" => {
            exec_browser_blind_fill(ctx.store, ctx.tier2, turn_state, args, ctx.is_group_chat).await
        }
        other => Err(anyhow::anyhow!("Unknown tool '{other}'")),
    };

    match outcome {
        Ok(mut res) => {
            res.output = truncate_and_redact(&res.output);
            res
        }
        Err(e) => ToolExecutionOutcome {
            output: format!("Tool error: {}", truncate_and_redact(&e.to_string())),
            emit_live_view_card: false,
        },
    }
}

fn truncate_and_redact(raw: &str) -> String {
    let redacted = redact_secrets(raw);
    if redacted.chars().count() <= MAX_TOOL_OUTPUT_CHARS {
        return redacted;
    }
    let clipped: String = redacted.chars().take(MAX_TOOL_OUTPUT_CHARS).collect();
    format!("{clipped}\n... [truncated]")
}

fn exec_workspace_list(workspace_dir: &Path, args: &Value) -> Result<ToolExecutionOutcome> {
    let sub = args["subdir"].as_str().unwrap_or("").trim();
    let target_dir = if sub.is_empty() || sub == "." {
        workspace_dir.to_path_buf()
    } else {
        resolve_safe_path(workspace_dir, sub)?
    };
    let mut entries = Vec::new();
    if target_dir.is_dir() {
        for entry in std::fs::read_dir(&target_dir)?.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            let kind = if entry.path().is_dir() { "dir" } else { "file" };
            entries.push(format!("{kind}\t{name}"));
            if entries.len() >= 200 {
                break;
            }
        }
    }
    entries.sort();
    let output = if entries.is_empty() {
        "(workspace is empty)".into()
    } else {
        entries.join("\n")
    };
    Ok(ToolExecutionOutcome {
        output,
        emit_live_view_card: false,
    })
}

fn exec_workspace_read(workspace_dir: &Path, args: &Value) -> Result<ToolExecutionOutcome> {
    let rel = args["path"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow::anyhow!("missing required 'path'"))?;
    let safe_path = resolve_safe_write_path(workspace_dir, rel)?;
    let meta = std::fs::metadata(&safe_path)?;
    if !meta.is_file() {
        anyhow::bail!("'{rel}' is not a regular file");
    }
    if meta.len() > MAX_READ_BYTES {
        anyhow::bail!("file '{rel}' is too large ({} bytes, limit {} bytes)", meta.len(), MAX_READ_BYTES);
    }
    let text = std::fs::read_to_string(&safe_path)?;
    Ok(ToolExecutionOutcome {
        output: text,
        emit_live_view_card: false,
    })
}

fn exec_workspace_write(workspace_dir: &Path, args: &Value) -> Result<ToolExecutionOutcome> {
    let rel = args["path"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow::anyhow!("missing required 'path'"))?;
    let content = args["content"]
        .as_str()
        .ok_or_else(|| anyhow::anyhow!("missing required 'content'"))?;
    let safe_path = resolve_safe_write_path(workspace_dir, rel)?;
    if let Some(parent) = safe_path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(&safe_path, content.as_bytes())?;
    Ok(ToolExecutionOutcome {
        output: format!("Wrote {} bytes to '{rel}'.", content.len()),
        emit_live_view_card: false,
    })
}

async fn exec_sandbox_shell(workspace_dir: &Path, args: &Value) -> Result<ToolExecutionOutcome> {
    let program = args["program"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow::anyhow!("missing required 'program'"))?;
    let argv: Vec<String> = args["args"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    let res = run_in_tier1(workspace_dir, program, &argv, 30).await?;
    let mut out = format!("exit_code: {}\n", res.exit_code);
    if !res.stdout.trim().is_empty() {
        out.push_str("stdout:\n");
        out.push_str(&res.stdout);
        out.push('\n');
    }
    if !res.stderr.trim().is_empty() {
        out.push_str("stderr:\n");
        out.push_str(&res.stderr);
    }
    Ok(ToolExecutionOutcome {
        output: out.trim().to_string(),
        emit_live_view_card: false,
    })
}

async fn exec_social_fetch(store: &Store, args: &Value) -> Result<ToolExecutionOutcome> {
    let endpoint = args["endpoint"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow::anyhow!("missing required 'endpoint'"))?;
    let params = args
        .get("params")
        .cloned()
        .unwrap_or_else(|| json!({}));

    let mut cfg = MonidConfig::default();
    if store
        .get_setting("addon_monid_social_enabled")
        .ok()
        .flatten()
        .as_deref()
        == Some("1")
    {
        cfg.enabled = true;
    }
    if let Ok(Some(raw)) = store.get_setting("addon:monid_social")
        && let Ok(val) = serde_json::from_str::<Value>(&raw)
    {
        if val["enabled"].as_bool().unwrap_or(false) {
            cfg.enabled = true;
        }
        if let Some(free_only) = val.pointer("/config/free_only").and_then(|v| v.as_bool()) {
            cfg.free_only = free_only;
        }
        if let Some(cap) = val.pointer("/config/spend_cap_usd").and_then(|v| v.as_f64()) {
            cfg.monthly_spend_cap_usd = cap;
        }
    }
    cfg.api_key = store
        .get_encrypted_setting("monid_api_key")
        .ok()
        .flatten()
        .filter(|s| !s.trim().is_empty());

    let client = MonidClient::new(cfg);
    let data = client.run_endpoint(endpoint, &params).await?;
    Ok(ToolExecutionOutcome {
        output: serde_json::to_string_pretty(&data)?,
        emit_live_view_card: false,
    })
}

async fn ensure_browser_lease(
    t2: &Tier2Manager,
    turn_state: &mut TurnToolState,
    owner_tag: &str,
    want_write: bool,
) -> Result<String> {
    let desired_mode = if want_write { "write" } else { "read" };
    if let (Some(id), Some(mode)) = (&turn_state.browser_lease_id, &turn_state.browser_lease_mode) {
        if !want_write || mode == "write" {
            return Ok(id.clone());
        }
        // Upgrade from read lease to write lease cleanly.
        let old = id.clone();
        let _ = t2.release_lease(&old).await;
        turn_state.browser_lease_id = None;
        turn_state.browser_lease_mode = None;
    }

    let lease_id = t2.acquire_lease(desired_mode, owner_tag, 180).await?;
    turn_state.browser_lease_id = Some(lease_id.clone());
    turn_state.browser_lease_mode = Some(desired_mode.to_string());
    if want_write
        && let Some(ref prev_url) = turn_state.last_browser_url
    {
        let _ = t2.navigate(&lease_id, prev_url).await;
    }
    Ok(lease_id)
}

async fn exec_browser_open(
    tier2: Option<&Tier2Manager>,
    turn_state: &mut TurnToolState,
    owner_tag: &str,
    args: &Value,
) -> Result<ToolExecutionOutcome> {
    let Some(t2) = tier2 else {
        anyhow::bail!("Browser & Desktop Engine is not configured in this runtime.");
    };
    let url = args["url"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow::anyhow!("missing required 'url'"))?;
    validate_public_https_url(url)?;

    let writable = args["writable"].as_bool().unwrap_or(false);
    let lease_id = ensure_browser_lease(t2, turn_state, owner_tag, writable).await?;
    let nav = t2.navigate(&lease_id, url).await?;
    let final_url = nav["url"].as_str().unwrap_or(url).to_string();
    turn_state.last_browser_url = Some(final_url.clone());
    let snap = t2.snapshot(&lease_id).await?;
    let title = nav["title"]
        .as_str()
        .or_else(|| snap["title"].as_str())
        .unwrap_or("");
    let tree = snap["snapshot"].as_str().unwrap_or("");
    Ok(ToolExecutionOutcome {
        output: format!("URL: {final_url}\nTitle: {title}\n\nAccessibility Snapshot:\n{tree}"),
        emit_live_view_card: true,
    })
}

async fn exec_browser_act(
    tier2: Option<&Tier2Manager>,
    turn_state: &mut TurnToolState,
    owner_tag: &str,
    args: &Value,
) -> Result<ToolExecutionOutcome> {
    let Some(t2) = tier2 else {
        anyhow::bail!("Browser & Desktop Engine is not configured in this runtime.");
    };
    let lease_id = ensure_browser_lease(t2, turn_state, owner_tag, true).await?;
    let act_res = t2.act(&lease_id, args.clone()).await?;
    let snap = t2.snapshot(&lease_id).await?;
    if let Some(u) = snap["url"].as_str() {
        turn_state.last_browser_url = Some(u.to_string());
    }
    Ok(ToolExecutionOutcome {
        output: format!(
            "Action result: {}\nURL: {}\n\nUpdated Snapshot:\n{}",
            act_res,
            snap["url"].as_str().unwrap_or(""),
            snap["snapshot"].as_str().unwrap_or("")
        ),
        emit_live_view_card: true,
    })
}

async fn exec_browser_screenshot(
    tier2: Option<&Tier2Manager>,
    turn_state: &mut TurnToolState,
) -> Result<ToolExecutionOutcome> {
    let Some(t2) = tier2 else {
        anyhow::bail!("Browser & Desktop Engine is not configured in this runtime.");
    };
    let Some(ref lease_id) = turn_state.browser_lease_id else {
        anyhow::bail!("No open browser page in this turn. Call browser_open first.");
    };
    let shot = t2.screenshot(lease_id).await?;
    let bytes = shot["bytes"].as_u64().unwrap_or(0);
    Ok(ToolExecutionOutcome {
        output: format!("Captured screenshot ({bytes} bytes) and updated Live View."),
        emit_live_view_card: true,
    })
}

fn exec_vault_list(store: &Store, is_group_chat: bool) -> Result<ToolExecutionOutcome> {
    if is_group_chat {
        anyhow::bail!("Saved Passwords are never accessible in group or external chats.");
    }
    let items = store.list_vault_meta()?;
    if items.is_empty() {
        return Ok(ToolExecutionOutcome {
            output: "No saved passwords in Vault.".into(),
            emit_live_view_card: false,
        });
    }
    let lines: Vec<String> = items
        .into_iter()
        .map(|e| format!("id={} label={} domain={} username={}", e.id, e.label, e.domain, e.username))
        .collect();
    Ok(ToolExecutionOutcome {
        output: lines.join("\n"),
        emit_live_view_card: false,
    })
}

async fn exec_browser_blind_fill(
    store: &Store,
    tier2: Option<&Tier2Manager>,
    turn_state: &mut TurnToolState,
    args: &Value,
    is_group_chat: bool,
) -> Result<ToolExecutionOutcome> {
    if is_group_chat {
        anyhow::bail!("Saved Passwords blind-fill is blocked in group or external chats.");
    }
    let Some(t2) = tier2 else {
        anyhow::bail!("Browser & Desktop Engine is not configured in this runtime.");
    };
    let Some(ref lease_id) = turn_state.browser_lease_id else {
        anyhow::bail!("No open browser page in this turn. Call browser_open first.");
    };
    let Some(ref page_url) = turn_state.last_browser_url else {
        anyhow::bail!("Cannot verify page URL for domain-pinned blind-fill.");
    };
    let vault_id = args["vault_id"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow::anyhow!("missing required 'vault_id'"))?;
    let selector = args["selector"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow::anyhow!("missing required 'selector'"))?;
    let expected_domain = args["expected_domain"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow::anyhow!("missing required 'expected_domain'"))?;

    t2.blind_fill_from_vault(store, vault_id, lease_id, page_url, selector, expected_domain)
        .await?;
    Ok(ToolExecutionOutcome {
        output: format!(
            "Blind-filled saved secret for domain '{expected_domain}' into '{selector}' (secret value stayed outside model context)."
        ),
        emit_live_view_card: true,
    })
}
