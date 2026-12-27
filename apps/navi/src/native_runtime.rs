//! Native Rust runtime bridge wiring all 8 Navi workspace crates into `navid`.
//!
//! Replaces all legacy Python workers (`opencode_gateway.py`, `opencode_bridge.py`,
//! `opencode_contract.py`, `acp_client.py`, `pi_rpc.py`, `mail.py`, `voice.py`,
//! `desktop.py`, `windows.py`, `persona.py`) with 100% pure Rust execution.

use serde_json::{Value, json};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// Returns a JSON summary of every native Rust subsystem linked into `navid`.
pub fn runtime_status() -> Value {
    let personas = navi_connectors::persona::persona_names();
    let sample_plan = navi_voice::speech_out::plan_speech_output(
        "Navi native Rust runtime is online. All eight crates are linked.",
        "navi",
        "en-GB-RyanNeural",
        "+0%",
        1,
    );
    let mut grants = navi_browser::grants::GrantStore::default();
    let active_grants = grants.list_active(0).len();
    grants.prune_expired(0);

    let router = navi_agent::tool_router::ToolRouter::default();
    let mut scheduler = navi_hands::scheduler::HandScheduler::default();
    let sample_tokens = navi_ai::estimate::estimate_text_tokens(&sample_plan.spoken_text);
    let sample_model = navi_types::ModelRef::new("opencode-go", "deepseek-v4.1-flash");
    let redacted = navi_sandbox::secret_guard::redact_secrets("token=oc_sk_example_1234567890");

    json!({
        "runtime": "navi-rust-workspace",
        "pure_rust": true,
        "version": env!("CARGO_PKG_VERSION"),
        "default_model": sample_model.to_string(),
        "crates": [
            "navi-types",
            "navi-ai",
            "navi-agent",
            "navi-voice",
            "navi-connectors",
            "navi-browser",
            "navi-sandbox",
            "navi-hands",
        ],
        "personas": personas,
        "speech_preview": sample_plan.spoken_text,
        "speech_preview_tokens": sample_tokens,
        "registered_tools": router.definitions().len(),
        "active_browser_grants": active_grants,
        "scheduled_hands": scheduler.due_hands(0).len(),
        "secret_redaction_active": !redacted.contains("oc_sk_example"),
    })
}

/// CLI handler for `navid runtime <subcommand>`.
pub fn cli(args: &[String]) -> crate::Result<()> {
    match args.first().map(String::as_str) {
        None | Some("status") => {
            println!(
                "{}",
                serde_json::to_string_pretty(&runtime_status()).map_err(|e| e.to_string())?
            );
            Ok(())
        }
        Some("persona") => {
            let name = args.get(1).map(String::as_str).unwrap_or("navi");
            let p = navi_connectors::persona::resolve_persona(name);
            println!(
                "{}",
                serde_json::to_string_pretty(&p).map_err(|e| e.to_string())?
            );
            Ok(())
        }
        Some("redact") => {
            let text = args[1..].join(" ");
            println!("{}", navi_sandbox::secret_guard::redact_secrets(&text));
            Ok(())
        }
        Some("audit-verify") => {
            let path = args
                .get(1)
                .ok_or_else(|| "usage: navid runtime audit-verify <path>".to_string())?;
            let count = navi_sandbox::audit_log::verify_chain(Path::new(path))
                .map_err(|e| e.to_string())?;
            println!("{}", json!({"ok": true, "verified_records": count}));
            Ok(())
        }
        Some(other) => Err(format!(
            "Unknown runtime subcommand “{other}”. Try: navid runtime [status|persona <name>|redact <text>|audit-verify <path>]"
        )),
    }
}

/// CLI handler for `navid browser <subcommand>` (ported from `packages/navi/src/cli`).
pub fn browser_cli(args: &[String]) -> crate::Result<()> {
    let cmd = navi_browser::cli::parse_browser_cli_args(args).map_err(|e| e.to_string())?;
    match cmd {
        navi_browser::cli::BrowserCliCommand::Version => {
            println!("navi-browser {}", env!("CARGO_PKG_VERSION"));
            Ok(())
        }
        navi_browser::cli::BrowserCliCommand::Diagnostics { socket_path } => {
            let report = navi_browser::cli::build_diagnostics_report(&socket_path);
            println!(
                "{}",
                serde_json::to_string_pretty(&report).map_err(|e| e.to_string())?
            );
            Ok(())
        }
        navi_browser::cli::BrowserCliCommand::NativeSetup {
            binary_path,
            extension_id,
        } => {
            let manifest = navi_browser::cli::build_chrome_native_manifest(
                "com.navi.station",
                &binary_path,
                &extension_id,
            );
            println!(
                "{}",
                serde_json::to_string_pretty(&manifest).map_err(|e| e.to_string())?
            );
            Ok(())
        }
        navi_browser::cli::BrowserCliCommand::Serve { socket_path } => {
            let _server = navi_browser::transport_socket::SocketTransportServer::bind(&socket_path)
                .map_err(|e| e.to_string())?;
            println!(
                "{}",
                json!({"ok": true, "serving": socket_path.to_string_lossy()})
            );
            Ok(())
        }
    }
}

/// Pure-Rust worker dispatcher (`navid worker <name> [args...]`).
pub fn worker_cli(args: &[String]) -> crate::Result<()> {
    match args.first().map(String::as_str) {
        Some("contract") => {
            println!(
                "{}",
                json!({
                    "ok": true,
                    "compatible": false,
                    "reason": "No active OpenCode bridge compatibility was verified",
                    "runtime": "navi-rust-workspace",
                    "pure_rust": true,
                })
            );
            Ok(())
        }
        Some("bridge") => Err(
            "Bundled OpenCode bridge is unavailable; use an explicitly configured supported client"
                .into(),
        ),
        Some("agent") => run_native_agent_worker(&args[1..]),
        Some("acp") => run_acp_worker(&args[1..]),
        Some("pi-rpc") => run_pi_rpc_worker(&args[1..]),
        Some("desktop") => run_desktop_worker(&args[1..]),
        Some("windows") => run_windows_worker(&args[1..]),
        Some("voice") | Some("hands") => run_standby_worker(args[0].as_str()),
        Some(other) => Err(format!("Unknown native worker “{other}”")),
        None => Err(
            "usage: navid worker <agent|bridge|contract|acp|pi-rpc|desktop|windows|voice|hands>"
                .into(),
        ),
    }
}

fn flag_value<'a>(args: &'a [String], flag: &str) -> Option<&'a str> {
    args.windows(2)
        .find(|w| w[0] == flag)
        .map(|w| w[1].as_str())
}

/// Stream only visible text, never reasoning or partial tool arguments.
struct TextStreamingClient<W> {
    http: navi_ai::http_client::LlmHttpClient,
    out: W,
    references: String,
}

impl<W: Write> navi_agent::agent_loop::ModelClient for TextStreamingClient<W> {
    fn complete(
        &mut self,
        system: &str,
        messages: &[navi_types::Message],
        tools: &[navi_types::ToolDefinition],
    ) -> navi_types::NaviResult<navi_types::Message> {
        let system = format!("{system}{}", self.references);
        let mut output = Ok(());
        let message =
            self.http
                .complete_streaming(Some(&system), messages, tools, &mut |event| {
                    if output.is_ok() {
                        output = write_text_delta(&mut self.out, event);
                    }
                })?;
        // A detected output write failure invalidates this turn.
        output?;
        Ok(message)
    }
}

fn write_text_delta(out: &mut impl Write, event: &navi_types::StreamEvent) -> std::io::Result<()> {
    if let navi_types::StreamEvent::TextDelta { delta, .. } = event {
        writeln!(out, "{}", json!({"type":"delta","text":delta}))?;
        out.flush()?;
    }
    Ok(())
}

const OPENCODE_GO_ENDPOINT: &str = "https://opencode.ai/zen/go/v1";

fn native_provider_key(
    base_url: &str,
    explicit: Option<String>,
    provider: Option<String>,
) -> Option<String> {
    explicit.filter(|s| !s.trim().is_empty()).or_else(|| {
        if base_url.trim_end_matches('/') == OPENCODE_GO_ENDPOINT {
            provider.filter(|s| !s.trim().is_empty())
        } else {
            None
        }
    })
}

struct WorkerAsk<'a> {
    prompt: &'a str,
    model_hint: Option<&'a str>,
}

// Parse argv once. Text is never split, re-tokenized as flags, or passed to a shell.
fn worker_ask(args: &[String]) -> crate::Result<WorkerAsk<'_>> {
    let mut i = 0;
    let mut positional = None;
    let mut explicit = None;
    let mut model_hint = None;
    if args.first().is_some_and(|s| s == "ask") {
        i = 1;
        if let Some(arg) = args.get(i)
            && !matches!(
                arg.as_str(),
                "--prompt"
                    | "--stream"
                    | "--model"
                    | "--agent"
                    | "--directory"
                    | "--cwd"
                    | "--attachment"
            )
        {
            positional = Some(arg.as_str());
            i += 1;
        }
    } else if !args
        .first()
        .is_some_and(|s| s == "--prompt" || s.starts_with("--prompt="))
    {
        return Err("Usage: navid worker agent ask <text> [--stream] or --prompt <text>".into());
    }
    while let Some(flag) = args.get(i) {
        i += 1;
        if let Some(text) = flag.strip_prefix("--prompt=") {
            if explicit.replace(text).is_some() {
                return Err("Duplicate --prompt".into());
            }
            continue;
        }
        match flag.as_str() {
            "--stream" => {}
            "--attachment" => {
                return Err("Native text-only mode does not read attachment files".into());
            }
            "--prompt" | "--model" | "--agent" | "--directory" | "--cwd" => {
                let value = args
                    .get(i)
                    .filter(|v| !v.starts_with("--"))
                    .ok_or_else(|| format!("Missing value for {flag}"))?
                    .as_str();
                i += 1;
                match flag.as_str() {
                    "--prompt" => {
                        if explicit.replace(value).is_some() {
                            return Err("Duplicate --prompt".into());
                        }
                    }
                    "--model" => {
                        if model_hint.replace(value).is_some() {
                            return Err("Duplicate --model".into());
                        }
                    }
                    _ => {} // Compatibility hints do not grant access to agents or files.
                }
            }
            _ => return Err("Unsupported native text-worker option".into()),
        }
    }
    let prompt = explicit
        .or(positional)
        .filter(|s| !s.trim().is_empty())
        .ok_or("Missing non-empty prompt")?;
    Ok(WorkerAsk { prompt, model_hint })
}

fn worker_model(explicit: Option<String>, hint: Option<&str>) -> crate::Result<String> {
    const DEFAULT: &str = "deepseek-v4.1-flash";
    if let Some(model) = explicit.filter(|m| !m.trim().is_empty()) {
        return Ok(model);
    }
    match hint {
        None | Some(crate::DEFAULT_ASSISTANT_MODEL)=>Ok(DEFAULT.into()),
        Some(s) if !s.is_empty() && !s.contains('/')=>Ok(s.into()),
        Some(s) if s.strip_prefix("opencode-go/").is_some_and(|m|!m.is_empty() && !m.contains('/'))=>Ok(s["opencode-go/".len()..].into()),
        _=>Err("Set NAVI_LLM_MODEL to the actual model ID for this endpoint; the selected harness alias cannot be translated".into()),
    }
}

fn run_native_agent_worker(args: &[String]) -> crate::Result<()> {
    // The native worker has a single configured endpoint. Listing its model
    // should work offline and must not require a provider key.
    if args.first().map(String::as_str) == Some("models") {
        let model = worker_model(std::env::var("NAVI_LLM_MODEL").ok(), None)?;
        let provider = if std::env::var("NAVI_LLM_BASE_URL").is_ok() && std::env::var("NAVI_LLM_MODEL").is_ok_and(|s| !s.trim().is_empty()) {
            "native"
        } else {
            "opencode-go"
        };
        println!("{}", json!([{"providerID":provider,"id":model,"name":model}]));
        return Ok(());
    }
    if args.first().map(String::as_str) == Some("agents") {
        println!("{}", json!([{"id":"navi-text","name":"navi-text","mode":"primary"}]));
        return Ok(());
    }
    if args.first().map(String::as_str) == Some("status")
        || args.first().map(String::as_str) == Some("health")
    {
        println!(
            "{}",
            json!({
                "ok": true,
                "reachable": true,
                "runtime": "navi-rust-workspace",
                "tool_policy": "text_only",
                "available_tools": [],
                "pure_rust": true,
            })
        );
        return Ok(());
    }
    if args.first().map(String::as_str) == Some("interrupt") {
        // This fresh process has no handle to another worker. The owner
        // can stop a worker it spawned, by killing and reaping that child.
        let error = "Standalone worker interrupt has no supervised target";
        println!(
            "{}",
            json!({"ok": false, "interrupted": false, "error": error})
        );
        return Err(error.into());
    }

    let ask = worker_ask(args)?;
    let model = worker_model(std::env::var("NAVI_LLM_MODEL").ok(), ask.model_hint)?;
    let configured_endpoint = std::env::var("NAVI_LLM_BASE_URL").ok();
    let explicit_key = if configured_endpoint.is_some() {
        std::env::var("NAVI_API_KEY").ok()
    } else {
        None
    };
    let base_url = configured_endpoint.unwrap_or_else(|| OPENCODE_GO_ENDPOINT.to_string());
    let api_key = native_provider_key(&base_url, explicit_key, std::env::var("OPENCODE_GO_API_KEY").ok())
        .ok_or_else(|| {
            let msg = "Configure NAVI_API_KEY together with its NAVI_LLM_BASE_URL. For the default Go endpoint, use OPENCODE_GO_API_KEY.";
            println!("{}", json!({"type":"error","error":msg}));
            msg.to_string()
        })?;

    let endpoint = navi_ai::http_client::LlmEndpointConfig::new(
        navi_ai::http_client::ProviderKind::OpenAiCompat,
        base_url,
        api_key,
        model.clone(),
    );
    let mut client = TextStreamingClient {
        http: navi_ai::http_client::LlmHttpClient::new(endpoint),
        out: std::io::stdout(),
        references: crate::connect::context(ask.prompt),
    };
    let reply = navi_agent::native_harness::run_text_only_worker_turn(&mut client, ask.prompt)
        .map_err(|e| e.to_string())?
        .text_content();
    println!(
        "{}",
        json!({"type":"done","text":reply,"turns":1,"actual_model":{"id":model},"actual_agent":"navi-text"})
    );
    Ok(())
}

fn run_acp_worker(args: &[String]) -> crate::Result<()> {
    let cwd = flag_value(args, "--cwd").map(PathBuf::from);
    let prompt = flag_value(args, "--prompt").unwrap_or("").to_string();
    let sep = args.iter().position(|a| a == "--");
    let cmd_parts = sep.map(|i| &args[i + 1..]).unwrap_or(&[]);
    let Some((executable, cmd_args)) = cmd_parts.split_first() else {
        return Err(
            "usage: navid worker acp --cwd <dir> --prompt <text> -- <exe> [args...]".into(),
        );
    };
    let cfg = navi_connectors::acp_runner::AcpRunConfig {
        executable: executable.clone(),
        args: cmd_args.to_vec(),
        cwd,
        prompt,
        timeout_ms: 180_000,
        auto_approve_read_only: false,
    };
    let outcome = navi_connectors::acp_runner::run_acp_turn(&cfg, &mut |ev| {
        if let Ok(val) = serde_json::to_value(ev) {
            println!("{val}");
        }
    })
    .map_err(|e| e.to_string())?;
    println!(
        "{}",
        json!({
            "type": "done",
            "session_id": outcome.session_id,
            "text": outcome.reply_text,
            "exit_code": outcome.exit_code,
        })
    );
    Ok(())
}

fn pi_session(project: &str, cwd: &Path, model: &str) -> crate::Result<Option<String>> {
    use sha2::{Digest, Sha256};
    use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt};
    let Some(directory) = std::env::var_os("NAVI_PI_SESSION_DIR") else {
        return Ok(None);
    };
    let dir = PathBuf::from(directory);
    if !dir.is_absolute() || project.is_empty() {
        return Err("Pi sessions require an absolute private directory and project".into());
    }
    std::fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&dir)
        .map_err(|e| e.to_string())?;
    let meta = dir.symlink_metadata().map_err(|e| e.to_string())?;
    if !meta.is_dir() || meta.uid() != unsafe { libc::geteuid() } || meta.mode() & 0o077 != 0 {
        return Err("Expected private Pi session directory".into());
    }
    let key = serde_json::to_vec(&(project, cwd, model)).map_err(|e| e.to_string())?;
    let name: String = Sha256::digest(key)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    let path = dir.join(format!("{name}.jsonl"));
    let file = std::fs::OpenOptions::new()
        .append(true)
        .create(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(&path)
        .map_err(|e| e.to_string())?;
    let meta = file.metadata().map_err(|e| e.to_string())?;
    if !meta.is_file()
        || meta.uid() != unsafe { libc::geteuid() }
        || meta.mode() & 0o077 != 0
        || meta.nlink() != 1
    {
        return Err("Expected private Pi session file".into());
    }
    Ok(Some(
        path.into_os_string()
            .into_string()
            .map_err(|_| "Invalid session path")?,
    ))
}

fn run_pi_rpc_worker(args: &[String]) -> crate::Result<()> {
    let mut executable = "pi".to_owned();
    let mut cwd = None;
    let mut prompt = "";
    let mut model = None;
    let mut paths = Vec::new();
    let mut timeout_ms = 180_000u64;
    let mut pairs = args.chunks_exact(2);
    for pair in pairs.by_ref() {
        match pair[0].as_str() {
            "--executable" => executable = pair[1].clone(),
            "--cwd" => cwd = Some(PathBuf::from(&pair[1])),
            "--prompt" => prompt = &pair[1],
            "--model" => model = Some(pair[1].as_str()),
            "--attachment" => paths.push(pair[1].clone()),
            "--timeout-ms" => {
                timeout_ms = pair[1]
                    .parse::<u64>()
                    .map_err(|_| "Invalid Pi deadline")?
                    .min(180_000)
            }
            _ => return Err("Unknown Pi worker option".into()),
        }
    }
    if !pairs.remainder().is_empty() {
        return Err("Missing Pi worker option value".into());
    }
    let prompt = crate::attachment_snapshots::browser_prompt(prompt, &paths).inspect_err(|_| {
        println!("{}", json!({"type":"error","text":"Pi requires a valid small UTF-8 text attachment and bounded prompt"}));
    })?;
    let model = model.ok_or("Pi requires an explicit provider/model")?;
    let managed = std::env::var("NAVI_PI_MANAGED").as_deref() == Ok("1");
    let session = if managed {
        let project = std::env::var("NAVI_PI_PROJECT_ID").map_err(|_| "Missing Pi project")?;
        pi_session(
            &project,
            cwd.as_deref().ok_or("Missing Pi directory")?,
            model,
        )?
    } else {
        None
    };
    let mut launch =
        navi_connectors::pi_rpc::command_for_pi(&executable, model, session.as_deref())
            .map_err(|e| e.to_string())?;
    // The managed input pipe carries only cancellation. EOF means the owner exited.
    let cancelled = || {
        if !managed {
            return false;
        }
        let mut input = libc::pollfd {
            fd: libc::STDIN_FILENO,
            events: libc::POLLIN,
            revents: 0,
        };
        unsafe { libc::poll(&mut input, 1, 0) > 0 }
    };
    launch.remove(0);
    // Pi 0.87.1 has no native MCP switch. Retain command_for_pi's
    // no-tools and no-extensions guards and never retry a failed turn.
    match std::env::var("NAVI_PI_CLI").as_deref() {
        Ok("0.87.1") => launch.push("--no-approve".into()),
        Err(std::env::VarError::NotPresent) => launch.push("--no-mcp".into()),
        _ => return Err("Unsupported NAVI_PI_CLI version".into()),
    }
    let cfg = navi_connectors::pi_rpc_runner::PiRpcRunConfig {
        executable,
        args: launch,
        timeout_ms,
        cwd,
        prompt,
        ..navi_connectors::pi_rpc_runner::PiRpcRunConfig::default()
    };
    let outcome = navi_connectors::pi_rpc_runner::run_pi_rpc_turn_until(
        &cfg,
        &mut |ev| {
            use navi_connectors::pi_rpc::PiEvent;
            let line = match ev {
                PiEvent::TextDelta { delta, .. } => json!({"type": "delta", "text": delta}),
                PiEvent::ThinkingDelta { delta, .. } => json!({"type": "thinking", "text": delta}),
                PiEvent::ToolExecutionStart {
                    tool_call_id,
                    tool_name,
                    arguments,
                } => json!({
                    "type": "tool_start",
                    "id": tool_call_id,
                    "tool": tool_name,
                    "arguments": arguments,
                }),
                PiEvent::ToolExecutionEnd {
                    tool_call_id,
                    tool_name,
                    result,
                    is_error,
                } => json!({
                    "type": "tool_end",
                    "id": tool_call_id,
                    "tool": tool_name,
                    "result": result,
                    "is_error": is_error,
                }),
                PiEvent::AgentEnd { messages } => {
                    json!({"type": "agent_end", "messages": messages.len()})
                }
            };
            println!("{line}");
        },
        &cancelled,
    )
    .map_err(|e| e.to_string())?;
    if outcome.exit_code != 0 || outcome.reply_text.trim().is_empty() {
        return Err("Pi exited without a successful answer".into());
    }
    println!(
        "{}",
        json!({
            "type": "done",
            "text": outcome.reply_text,
            "thinking": outcome.thinking_text,
            "usage": outcome.usage,
            "actual_model": outcome.actual_model,
            "finish": if outcome.truncated {"length"} else {"stop"},
            "truncated": outcome.truncated,
            "warnings": if outcome.truncated {vec!["Pi answer is incomplete due to the model limit"]} else {vec![]},
            "exit_code": outcome.exit_code,
        })
    );
    Ok(())
}

fn run_desktop_worker(args: &[String]) -> crate::Result<()> {
    let intent = args.join(" ");
    if intent.trim().is_empty() {
        return run_standby_worker("desktop");
    }
    let Some(action) = navi_connectors::desktop::parse_desktop_intent(&intent) else {
        return Err(format!("Unrecognized desktop intent: {intent}"));
    };
    let res = navi_connectors::desktop::execute_desktop_action(&action, false)
        .map_err(|e| e.to_string())?;
    println!("{res}");
    Ok(())
}

fn run_windows_worker(args: &[String]) -> crate::Result<()> {
    let windows = navi_connectors::windows::list_windows_live().map_err(|e| e.to_string())?;
    if let Some(query) = args.first() {
        if let Some(win) = navi_connectors::windows::find_matching_window(&windows, query) {
            navi_connectors::windows::focus_window_live(&win.id).map_err(|e| e.to_string())?;
            println!("{}", serde_json::to_string(win).map_err(|e| e.to_string())?);
            return Ok(());
        }
        return Err(format!("No window matching “{query}”"));
    }
    println!(
        "{}",
        serde_json::to_string(&windows).map_err(|e| e.to_string())?
    );
    Ok(())
}

fn run_standby_worker(_name: &str) -> crate::Result<()> {
    loop {
        std::thread::sleep(Duration::from_secs(60));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn runtime_status_wires_all_eight_workspace_crates() {
        let status = runtime_status();
        assert_eq!(status["runtime"], "navi-rust-workspace");
        assert_eq!(status["pure_rust"], true);
        assert_eq!(status["crates"].as_array().map(Vec::len), Some(8));
        assert_eq!(status["secret_redaction_active"], true);
        assert!(
            status["personas"]
                .as_array()
                .is_some_and(|list| !list.is_empty())
        );
    }

    #[test]
    fn native_ai_and_agent_pipeline_integrates_cleanly() {
        let sse_events = navi_ai::sse::parse_sse_stream("data: {\"ok\":true}\n\ndata: [DONE]\n\n");
        assert_eq!(sse_events.len(), 2);
        assert!(navi_ai::sse::is_done_event(&sse_events[1]));

        let parsed = navi_ai::streaming_json::parse_tool_arguments("{\"path\": \"Cargo.toml\"");
        assert_eq!(parsed["path"], "Cargo.toml");
    }

    #[test]
    fn native_sandbox_ssrf_and_audit_log_integrate_cleanly() {
        let policy = navi_sandbox::ssrf_guard::SsrfPolicy::default();
        assert!(navi_sandbox::ssrf_guard::validate_url("http://127.0.0.1:8080/", &policy).is_err());
        assert!(navi_sandbox::ssrf_guard::validate_url("https://example.com/api", &policy).is_ok());

        let dir = std::env::temp_dir().join(format!("navi-runtime-test-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let log_path = dir.join("audit.jsonl");
        let _ = std::fs::remove_file(&log_path);

        let mut log = navi_sandbox::audit_log::AuditLog::open(&log_path).expect("open audit log");
        log.append(1_700_000_000_000, "navid", "boot", "workspace", "ok")
            .expect("append audit record");
        let verified = navi_sandbox::audit_log::verify_chain(&log_path).expect("verify chain");
        assert_eq!(verified, 1);
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod scoped_worker_key_tests {
    use super::*;
    #[test]
    fn provider_specific_key_is_not_reused_for_another_endpoint() {
        assert_eq!(
            native_provider_key(OPENCODE_GO_ENDPOINT, None, Some("go-fixture".into())).as_deref(),
            Some("go-fixture")
        );
        assert_eq!(
            native_provider_key(
                "https://example.invalid/v1",
                None,
                Some("go-fixture".into())
            ),
            None
        );
        assert_eq!(
            native_provider_key(
                "http://localhost:8080/v1",
                Some("local-fixture".into()),
                Some("go-fixture".into())
            )
            .as_deref(),
            Some("local-fixture")
        );
    }
}

#[cfg(test)]
mod worker_argv_tests {
    use super::*;
    fn args(a: &[&str]) -> Vec<String> {
        a.iter().map(|s| s.to_string()).collect()
    }
    #[test]
    fn preserves_unicode_spaces_and_leading_flag_text_as_one_value() {
        let text = "--model ليس أمراً; $HOME  hello\nworld";
        let argv = args(&[
            "ask",
            text,
            "--stream",
            "--model",
            crate::DEFAULT_ASSISTANT_MODEL,
            "--agent",
            "navi",
            "--directory",
            "/tmp/test folder",
        ]);
        let a = worker_ask(&argv).unwrap();
        assert_eq!(a.prompt, text);
        assert_eq!(
            worker_model(None, a.model_hint).unwrap(),
            "deepseek-v4.1-flash"
        );
    }
    #[test]
    fn explicit_prompt_wins_and_is_not_rescanned() {
        let argv = args(&["ask", "one", "--prompt", "a b"]);
        assert_eq!(worker_ask(&argv).unwrap().prompt, "a b");
        let argv = args(&["--prompt=--stream"]);
        assert_eq!(worker_ask(&argv).unwrap().prompt, "--stream");
    }
    #[test]
    fn missing_unsupported_and_ambiguous_forms_are_rejected() {
        for a in [
            &["ask"][..],
            &["ask", "--stream"],
            &["ask", "  "],
            &["--prompt", "--model"],
            &["ask", "hello", "--attachment", "/tmp/f"],
            &["not-an-op", "private"],
            &["ask", "ok", "--invalid"],
        ] {
            assert!(worker_ask(&args(a)).is_err());
        }
        assert!(worker_model(None, Some("unmapped/provider/model")).is_err());
        assert_eq!(
            worker_model(Some("custom/name".into()), Some("other")).unwrap(),
            "custom/name"
        );
    }
}
