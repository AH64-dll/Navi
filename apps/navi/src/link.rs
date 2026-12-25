//! The harness link: how a coding harness running in a Navi pane reads and
//! moves the project's completion.
//!
//! Every pane Navi launches carries `NAVI_PROJECT_ID`, `NAVI_SESSION_ID`,
//! `NAVI_HARNESS`, and the station's directories in its environment. Harnesses
//! that speak MCP get this binary registered as a stdio server (`navid mcp`);
//! Pi is told to call `navid progress` from its shell tool. Both paths end in
//! the daemon's `progress_report`, so a model's judgment of "the UI is about
//! 60% done" lands in the graph the moment the model states it.

use crate::{Result, rpc};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::io::{BufRead, Read, Write};
use std::path::{Path, PathBuf};

/// Newest MCP revision this server speaks; older ones it also accepts.
const PROTOCOL: &str = "2025-11-25";
const SUPPORTED: [&str; 4] = ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"];

/// Tool names as Claude Code exposes them, for `--allowedTools`.
const CLAUDE_TOOLS: &str =
    "mcp__navi__navi_progress,mcp__navi__navi_report_progress,mcp__navi__navi_track_task";

/// Server instructions: what the model is told when the link starts.
pub const INSTRUCTIONS: &str = "Navi is the user's desktop station. It tracks how complete this project is, overall and per part, and shows it on screen and by voice. Keep it accurate: after finishing meaningful work, or when asked how far along the project is, call navi_progress to see what is recorded, then navi_report_progress with your honest estimate for each part you assessed and for the whole project. Use navi_track_task when you start, finish, or get blocked on a concrete task. Evidence must name what you checked (files read, tests run, behavior verified). Never inflate: untested or stubbed work is not done.";

/// Instructions for harnesses without MCP, which call the CLI instead.
fn cli_instructions(cli: &str) -> String {
    format!(
        "Navi is the user's desktop station. It tracks how complete this project is, overall and per part. Keep it accurate with your shell tool: after meaningful work, or when asked how far along the project is, run `{cli} progress` to see what is recorded, then report your honest estimate: `{cli} progress report <percent> \"<what you checked>\" --part \"<part>\"` (omit --part for the whole project). For a concrete task: `{cli} progress task <todo|in_progress|done|blocked> \"<task title>\" \"<evidence>\" --part \"<part>\"`. Evidence must name what you checked. Never inflate: untested or stubbed work is not done."
    )
}

/// The project, session, and harness this process runs for, from the pane
/// environment Navi set at launch.
fn context() -> Value {
    let read = |key: &str| std::env::var(key).ok().filter(|value| !value.is_empty());
    json!({
        "project_id": read("NAVI_PROJECT_ID"),
        "session_id": read("NAVI_SESSION_ID"),
        "source": read("NAVI_HARNESS").unwrap_or_else(|| "assistant".into()),
        "cwd": std::env::current_dir().ok().map(|path| path.to_string_lossy().into_owned()),
    })
}

fn station(op: &str, params: Value) -> Result<Value> {
    let reply = rpc(json!({"op": op, "params": params})).map_err(|error| {
        if error == crate::DAEMON_DOWN {
            "Navi is not running, so progress cannot be read or recorded".to_string()
        } else {
            error
        }
    })?;
    if reply["ok"] == true {
        Ok(reply["result"].clone())
    } else {
        Err(reply["error"]
            .as_str()
            .unwrap_or("Navi rejected the request")
            .to_string())
    }
}

/// Models send numbers as `60`, `"60"`, or `"60%"`; all mean sixty percent.
fn number(value: &Value) -> Option<f64> {
    match value {
        Value::Number(number) => number.as_f64(),
        Value::String(text) => text.trim().trim_end_matches('%').trim().parse().ok(),
        _ => None,
    }
}

fn tools(scoped: bool) -> Value {
    let project_argument = json!({"type": "string",
        "description": "Navi project name or id. Only needed when working outside the project's folder."});
    let mut list = json!([
        {
            "name": "navi_progress",
            "title": "Read project progress",
            "description": "Read Navi's completion record for this project: the overall percent and its basis, each part with its percent, and the task checklist. Call it before reporting so your numbers build on what is recorded.",
            "inputSchema": {"type": "object", "properties": {"project": project_argument}, "additionalProperties": false},
            "annotations": {"readOnlyHint": true, "openWorldHint": false}
        },
        {
            "name": "navi_report_progress",
            "title": "Report project progress",
            "description": "Record how complete the whole project, or one part of it, is in your judgment. Omit `part` for the whole project. Name parts by area (\"UI\", \"Voice\", \"Storage\"); a new name creates the part. Evidence must say what you checked. Untested or stubbed work is not done.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "percent": {"type": "number", "minimum": 0, "maximum": 100, "description": "Completion from 0 to 100."},
                    "part": {"type": "string", "description": "Part of the project, such as \"UI\". Omit for the whole project."},
                    "evidence": {"type": "string", "description": "What you checked that supports the number: files read, tests run, behavior verified."},
                    "confidence": {"type": "number", "minimum": 0, "maximum": 1, "description": "How sure you are, from 0 to 1. Default 0.7."},
                    "project": project_argument
                },
                "required": ["percent", "evidence"],
                "additionalProperties": false
            },
            "annotations": {"readOnlyHint": false, "destructiveHint": false, "idempotentHint": false, "openWorldHint": false}
        },
        {
            "name": "navi_track_task",
            "title": "Track a task",
            "description": "Add a task to Navi's checklist or change its state when you start, finish, or get blocked on a concrete piece of work. Tasks match by title; a new title creates the task.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "task": {"type": "string", "description": "Short task title, such as \"Add login form\"."},
                    "state": {"type": "string", "enum": ["todo", "in_progress", "done", "blocked"]},
                    "part": {"type": "string", "description": "Part the task belongs to, such as \"UI\"."},
                    "evidence": {"type": "string", "description": "What happened: the change made, the test that passed, or the blocker."},
                    "percent": {"type": "number", "minimum": 0, "maximum": 100, "description": "Optional completion of this task."},
                    "project": project_argument
                },
                "required": ["task", "state", "evidence"],
                "additionalProperties": false
            },
            "annotations": {"readOnlyHint": false, "destructiveHint": false, "idempotentHint": false, "openWorldHint": false}
        }
    ]);
    if scoped {
        for tool in list.as_array_mut().unwrap() {
            tool["inputSchema"]["properties"]
                .as_object_mut()
                .unwrap()
                .remove("project");
        }
    }
    list
}

fn report_text(result: &Value) -> String {
    let mut text = result["message"].as_str().unwrap_or("Recorded").to_string();
    if let Some(note) = result["note"].as_str() {
        text.push_str(&format!(". {note}"));
    }
    if let Some(summary) = result["summary"].as_str() {
        text.push_str(&format!(". Now: {summary}"));
    }
    text
}

fn tool_error(message: &str) -> Value {
    json!({"content":[{"type":"text","text":message}],"isError":true})
}

fn call_tool(
    params: &Value,
    scope: Option<&str>,
    station: impl Fn(&str, Value) -> Result<Value>,
) -> Value {
    let arguments = &params["arguments"];
    // The scoped link only exposes project-progress tools in the user-chosen station.
    if scope.is_some() {
        let fields: &[&str] = match params["name"].as_str() {
            Some("navi_progress") => &[],
            Some("navi_report_progress") => &["part", "percent", "evidence", "confidence"],
            Some("navi_track_task") => &["task", "state", "part", "evidence", "percent"],
            _ => return tool_error("Unknown scoped progress tool"),
        };
        if (params.get("arguments").is_some() && !arguments.is_object())
            || arguments
                .as_object()
                .is_some_and(|args| args.keys().any(|k| !fields.contains(&k.as_str())))
        {
            return tool_error("Argument outside this project-scoped progress tool");
        }
        let name = params["name"].as_str().unwrap_or_default();
        if name != "navi_progress" {
            let nonempty_text = |field: &str| arguments[field].as_str()
                .is_some_and(|value| !value.trim().is_empty());
            let bounded_number = |field: &str, max: f64| arguments[field].as_f64()
                .is_some_and(|value| (0.0..=max).contains(&value));
            if !nonempty_text("evidence") {
                return tool_error("evidence must be a non-empty string");
            }
            if arguments.get("part").is_some() && !nonempty_text("part") {
                return tool_error("part must be a non-empty string when supplied");
            }
            if (name == "navi_report_progress" || arguments.get("percent").is_some())
                && !bounded_number("percent", 100.0)
            {
                return tool_error("percent must be a JSON number from 0 to 100");
            }
            if arguments.get("confidence").is_some() && !bounded_number("confidence", 1.0) {
                return tool_error("confidence must be a JSON number from 0 to 1");
            }
            if name == "navi_track_task" && (!nonempty_text("task")
                || !matches!(arguments["state"].as_str(), Some("todo" | "in_progress" | "done" | "blocked")))
            {
                return tool_error("task requires a title and one of: todo, in_progress, done, blocked");
            }
        }
    }
    let context = || {
        if let Some(id) = scope {
            return json!({"pinned_project_id":id,"source":std::env::var("NAVI_HARNESS").unwrap_or_else(|_|"assistant".into())});
        }
        let mut request = context();
        if let Some(project) = arguments["project"]
            .as_str()
            .map(str::trim)
            .filter(|name| !name.is_empty())
        {
            request["project_id"] = json!(project);
        }
        request
    };
    let outcome = match params["name"].as_str().unwrap_or_default() {
        "navi_progress" => station("progress_get", context())
            .map(|result| result["text"].as_str().unwrap_or_default().to_string()),
        "navi_report_progress" => {
            let mut request = context();
            request["percent"] = json!(number(&arguments["percent"]));
            request["aspect"] = arguments["part"].clone();
            request["evidence"] = arguments["evidence"].clone();
            if let Some(confidence) = number(&arguments["confidence"]) {
                request["confidence"] = json!(confidence);
            }
            if request["percent"].is_null() {
                Err("percent must be a number from 0 to 100".to_string())
            } else {
                station("progress_report", request).map(|result| report_text(&result))
            }
        }
        "navi_track_task" => {
            let mut request = context();
            request["task"] = arguments["task"].clone();
            request["state"] = arguments["state"].clone();
            request["aspect"] = arguments["part"].clone();
            request["evidence"] = arguments["evidence"].clone();
            if let Some(percent) = number(&arguments["percent"]) {
                request["percent"] = json!(percent);
            }
            station("progress_report", request).map(|result| report_text(&result))
        }
        other => Err(format!("Unknown tool {other}")),
    };
    match outcome {
        Ok(text) => json!({"content": [{"type": "text", "text": text}], "isError": false}),
        Err(error) if scope.is_some() => tool_error(&format!("Selected Navi project: {error}")),
        Err(error) => tool_error(&error),
    }
}

/// One JSON-RPC message in, at most one reply out. Notifications and
/// responses to requests this server never sends get no reply.
fn handle(message: Value, scope: Option<&str>) -> Option<Value> {
    let id = message.get("id").cloned().filter(|id| !id.is_null())?;
    let method = message["method"].as_str()?;
    let result = match method {
        "initialize" => {
            let requested = message["params"]["protocolVersion"]
                .as_str()
                .unwrap_or(PROTOCOL);
            let version = if SUPPORTED.contains(&requested) {
                requested
            } else {
                PROTOCOL
            };
            Ok(json!({
                "protocolVersion": version,
                "capabilities": {"tools": {"listChanged": false}},
                "serverInfo": {"name": "navi", "title": "Navi progress", "version": env!("CARGO_PKG_VERSION")},
                "instructions": INSTRUCTIONS,
            }))
        }
        "ping" => Ok(json!({})),
        "tools/list" => Ok(json!({"tools": tools(scope.is_some())})),
        "tools/call" => Ok(call_tool(&message["params"], scope, station)),
        "resources/list" => Ok(json!({"resources": []})),
        "resources/templates/list" => Ok(json!({"resourceTemplates": []})),
        "prompts/list" => Ok(json!({"prompts": []})),
        _ => Err(json!({"code": -32601, "message": format!("Method not found: {method}")})),
    };
    Some(match result {
        Ok(result) => json!({"jsonrpc": "2.0", "id": id, "result": result}),
        Err(error) => json!({"jsonrpc": "2.0", "id": id, "error": error}),
    })
}

/// `navid mcp`: newline-delimited JSON-RPC 2.0 over stdio.
pub fn mcp(args: &[String]) -> Result<()> {
    let scope = match args {
        [] => None,
        [flag, id] if flag == "--project-id" && valid_project_id(id) => {
            if !std::env::var_os("NAVI_RUNTIME_DIR").is_some_and(|r| Path::new(&r).is_absolute()) {
                return Err(
                    "A project link requires the chosen station's absolute NAVI_RUNTIME_DIR".into(),
                );
            }
            if std::env::var_os("HOME").is_none() {
                return Err("A project link requires HOME for the selected workspace".into());
            }
            Some(id.as_str())
        }
        _ => return Err("Usage: navid mcp [--project-id prj-<8 hex digits>]".into()),
    };
    let mut ready = false;
    let mut initialized = false;
    let mut input = std::io::stdin().lock();
    let mut out = std::io::stdout().lock();
    let mut bytes = Vec::new();
    const MAX_FRAME: u64 = 256 * 1024;
    loop {
        bytes.clear();
        let n = (&mut input)
            .take(MAX_FRAME + 1)
            .read_until(b'\n', &mut bytes)
            .map_err(|e| e.to_string())? as u64;
        if n == 0 {
            return Ok(());
        }
        if n > MAX_FRAME {
            return Err("MCP request exceeds 256 KiB".into());
        }
        if bytes.iter().all(u8::is_ascii_whitespace) {
            continue;
        }
        let mut dispatch = |msg: Value| {
            if scope.is_some() {
                let invalid = |s: &str| {
                    Some(
                        json!({"jsonrpc":"2.0","id":msg.get("id"),"error":{"code":-32600,"message":s}}),
                    )
                };
                if msg["jsonrpc"] != "2.0" || !msg["method"].is_string() {
                    return invalid("Invalid MCP JSON-RPC request");
                }
                let method = msg["method"].as_str().unwrap_or_default();
                let request = msg.get("id");
                if let Some(id) = request
                    && !id.is_string()
                    && !id.is_i64()
                    && !id.is_u64()
                {
                    return Some(json!({
                        "jsonrpc": "2.0", "id": null,
                        "error": {"code": -32600, "message": "Invalid request id"}
                    }));
                }
                if method == "notifications/initialized" && request.is_none() {
                    ready = initialized;
                    return None;
                }
                request?;
                if method == "initialize" {
                    if initialized || !msg["params"]["protocolVersion"].is_string() {
                        return invalid("Invalid initialization");
                    }
                    initialized = true;
                } else if !ready && method != "ping" {
                    return invalid("Initialize the MCP session before using tools");
                }
            }
            handle(msg, scope)
        };
        let replies: Vec<Value> = match serde_json::from_slice::<Value>(&bytes) {
            Ok(Value::Array(batch)) if scope.is_none() => {
                batch.into_iter().filter_map(dispatch).collect()
            }
            Ok(msg) => dispatch(msg).into_iter().collect(),
            Err(_) => vec![
                json!({"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Parse error"}}),
            ],
        };
        for reply in replies {
            writeln!(out, "{reply}").map_err(|e| e.to_string())?;
            out.flush().map_err(|e| e.to_string())?;
        }
    }
}

fn valid_project_id(id: &str) -> bool {
    id.strip_prefix("prj-").is_some_and(|s| {
        s.len() == 8
            && s.bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    })
}

const PROGRESS_USAGE: &str =
    "navid progress                                  show this project's progress
navid progress report <percent> \"<evidence>\" [--part NAME] [--confidence 0-1]
navid progress task <todo|in_progress|done|blocked> \"<title>\" \"<evidence>\" [--part NAME]
Add --project NAME outside the project's folder.";

/// `navid progress …`: the same link for harnesses without MCP.
pub fn progress(args: &[String]) -> Result<()> {
    let mut positional = Vec::new();
    let mut options: BTreeMap<&str, String> = BTreeMap::new();
    let mut index = 0;
    while index < args.len() {
        let arg = args[index].as_str();
        match arg {
            "--part" | "--confidence" | "--project" => {
                let value = args
                    .get(index + 1)
                    .ok_or_else(|| format!("{arg} needs a value\n{PROGRESS_USAGE}"))?;
                options.insert(arg, value.clone());
                index += 2;
            }
            "-h" | "--help" => {
                println!("{PROGRESS_USAGE}");
                return Ok(());
            }
            _ => {
                positional.push(arg.to_string());
                index += 1;
            }
        }
    }
    let mut request = context();
    if let Some(project) = options.get("--project") {
        request["project_id"] = json!(project);
    }
    if let Some(part) = options.get("--part") {
        request["aspect"] = json!(part);
    }
    let output = match positional.first().map(String::as_str) {
        None | Some("show") => station("progress_get", request)?["text"]
            .as_str()
            .unwrap_or_default()
            .to_string(),
        Some("report" | "set") => {
            let percent = positional
                .get(1)
                .and_then(|value| number(&json!(value)))
                .ok_or_else(|| format!("report needs a percent\n{PROGRESS_USAGE}"))?;
            request["percent"] = json!(percent);
            request["evidence"] = json!(positional[2..].join(" "));
            if let Some(confidence) = options.get("--confidence") {
                request["confidence"] = json!(number(&json!(confidence)));
            }
            report_text(&station("progress_report", request)?)
        }
        Some("task") => {
            let state = positional
                .get(1)
                .ok_or_else(|| format!("task needs a state\n{PROGRESS_USAGE}"))?;
            let title = positional
                .get(2)
                .ok_or_else(|| format!("task needs a title\n{PROGRESS_USAGE}"))?;
            request["state"] = json!(state);
            request["task"] = json!(title);
            request["evidence"] = json!(positional[3..].join(" "));
            report_text(&station("progress_report", request)?)
        }
        Some(other) => {
            return Err(format!(
                "Unknown progress command {other}\n{PROGRESS_USAGE}"
            ));
        }
    };
    println!("{output}");
    Ok(())
}

/// TOML basic string for a codex `-c key=value` override.
fn toml_string(text: &str) -> String {
    serde_json::to_string(text).expect("strings serialize")
}

/// What a launch adds so the harness can reach the link: extra argv placed
/// right after the executable, and extra environment.
pub struct Registration {
    pub argv: Vec<String>,
    pub env: BTreeMap<String, String>,
}

/// Build the per-harness registration. `link_env` is the `NAVI_*` set every
/// pane receives; MCP servers get it explicitly because some harnesses start
/// their servers with a scrubbed environment.
pub fn registration(
    adapter: &str,
    exe: &Path,
    link_env: &BTreeMap<String, String>,
    existing_env: &BTreeMap<String, String>,
) -> Registration {
    let exe_text = exe.to_string_lossy().into_owned();
    let mut argv = Vec::new();
    let mut env = BTreeMap::new();
    match adapter {
        "claude" => {
            let config = json!({"mcpServers": {"navi": {
                "type": "stdio", "command": exe_text, "args": ["mcp"], "env": link_env,
            }}});
            // `--mcp-config` and `--allowedTools` are variadic, so each is
            // followed by another option that ends its value list.
            argv.extend([
                "--mcp-config".to_string(),
                config.to_string(),
                "--allowedTools".to_string(),
                CLAUDE_TOOLS.to_string(),
                "--append-system-prompt".to_string(),
                INSTRUCTIONS.to_string(),
            ]);
        }
        "codex" => {
            let Some(project) = link_env
                .get("NAVI_PROJECT_ID")
                .filter(|id| valid_project_id(id))
            else {
                return Registration { argv, env };
            };
            let Some(runtime) = link_env
                .get("NAVI_RUNTIME_DIR")
                .filter(|r| Path::new(r).is_absolute())
            else {
                return Registration { argv, env };
            };
            let scope_env = BTreeMap::from([
                ("NAVI_HARNESS", "codex"),
                ("NAVI_RUNTIME_DIR", runtime.as_str()),
            ]);
            let table = scope_env
                .iter()
                .map(|(key, value)| format!("{key}={}", toml_string(value)))
                .collect::<Vec<_>>()
                .join(",");
            argv.extend([
                "-c".to_string(),
                format!("mcp_servers.navi.command={}", toml_string(&exe_text)),
                "-c".to_string(),
                format!(
                    "mcp_servers.navi.args=[\"mcp\",\"--project-id\",{}]",
                    toml_string(project)
                ),
                "-c".to_string(),
                format!("mcp_servers.navi.env={{{table}}}"),
            ]);
        }
        "opencode" => {
            let mut config: Value = existing_env
                .get("OPENCODE_CONFIG_CONTENT")
                .and_then(|text| serde_json::from_str(text).ok())
                .filter(Value::is_object)
                .unwrap_or_else(|| json!({}));
            if !config["mcp"].is_object() {
                config["mcp"] = json!({});
            }
            config["mcp"]["navi"] = json!({
                "type": "local", "command": [exe_text, "mcp"], "environment": link_env, "enabled": true,
            });
            env.insert("OPENCODE_CONFIG_CONTENT".into(), config.to_string());
        }
        "pi" => {
            let cli = if exe.file_name().and_then(|name| name.to_str()) == Some("navid") {
                "navid".to_string()
            } else {
                exe_text.clone()
            };
            argv.extend(["--append-system-prompt".to_string(), cli_instructions(&cli)]);
        }
        _ => {}
    }
    Registration { argv, env }
}

/// The prompt Navi types into a running harness to ask for an assessment.
/// `previous` names the last estimate and the commits since it, so a
/// reassessment updates the numbers instead of starting over.
pub fn assessment_prompt(adapter: &str, parts: &[String], previous: &str, facts: &str) -> String {
    let parts_line = if parts.is_empty() {
        "Choose 3 to 7 parts that describe this project's areas.".to_string()
    } else {
        format!(
            "Assess these parts (rename or add parts only if they are clearly wrong): {}.",
            parts.join(", ")
        )
    };
    let how = match adapter {
        "codex" | "agy" => {
            "If this workspace explicitly enabled the Navi project progress MCP tools, report only through those tools. If they are unavailable, return the assessment as text; do not use shell commands or search for another agent profile to record it.".to_string()
        }
        "claude" | "opencode" => {
            "Record each part with the navi_report_progress tool (percent, part, evidence), then the whole project without a part. For each part below 100%, add up to three concrete remaining tasks with navi_track_task (state todo, or in_progress/blocked when that is what you saw).".to_string()
        }
        _ => "Record each part with `navid progress report <percent> \"<evidence>\" --part \"<part>\"`, then the whole project without --part. For each part below 100%, add up to three concrete remaining tasks with `navid progress task todo \"<task>\" \"<why>\" --part \"<part>\"`.".to_string(),
    };
    let mut prompt = format!(
        "Navi progress check. Inspect this repository and judge how complete it is against its own goals (README, docs, issues, TODOs, tests). {parts_line} {how} Base every number on what you actually read or ran, keep it short, and do not change any files."
    );
    if !previous.is_empty() {
        prompt.push_str(&format!(" {previous}"));
    }
    if !facts.is_empty() {
        prompt.push_str(&format!(" Scan facts: {facts}"));
    }
    prompt
}

const LINK_USAGE: &str = "navid link [claude|codex|antigravity|opencode|pi] [--project-id prj-<8 hex digits>]   print a setup; no config is changed";

/// This binary's path, for harness configs and pane environments. Linux
/// reports a binary replaced while it runs (an upgrade, a rebuild) as
/// "/path/navid (deleted)"; the replacement at the original path is the one
/// to name, so the marker is dropped when that path still exists.
pub fn navid_path() -> Result<PathBuf> {
    let exe = std::env::current_exe().map_err(|error| error.to_string())?;
    if let Some(original) = exe
        .to_str()
        .and_then(|text| text.strip_suffix(" (deleted)"))
    {
        let original = PathBuf::from(original);
        if original.is_file() {
            return Ok(original);
        }
    }
    Ok(exe)
}

/// Harnesses `navid link` knows how to set up.
pub const LINK_HARNESSES: [&str; 5] = ["claude", "codex", "antigravity", "opencode", "pi"];

/// The one-time setup that links a harness started outside Navi. Panes Navi
/// opens are linked per launch; a harness started by hand needs Navi's MCP
/// server in its own config, and the daemon then resolves the project from
/// the harness's working directory. Returns (title, where the snippet goes,
/// snippet). Nothing is written, so no config changes without the user.
pub fn setup(harness: &str) -> Result<(String, String, String)> {
    setup_for_project(harness, None)
}

fn setup_for_project(harness: &str, project: Option<&str>) -> Result<(String, String, String)> {
    let harness = if harness == "agy" {
        "antigravity"
    } else {
        harness
    };
    if !LINK_HARNESSES.contains(&harness) {
        return Err(format!("Unknown harness {harness}\n{LINK_USAGE}"));
    }
    let exe = navid_path()?;
    let exe_text = exe.to_string_lossy().into_owned();
    // Only directory overrides in effect now; a default install needs none.
    let mut env: BTreeMap<String, String> = ["NAVI_ISOLATED", "NAVI_DATA_DIR", "NAVI_RUNTIME_DIR"]
        .into_iter()
        .filter_map(|key| {
            std::env::var(key)
                .ok()
                .filter(|value| !value.is_empty())
                .map(|value| (key.to_string(), value))
        })
        .collect();
    env.insert("NAVI_HARNESS".to_string(), harness.to_string());
    Ok(match harness {
        "claude" => {
            let flags = env
                .iter()
                .map(|(key, value)| format!("-e {key}={}", shell_word(value)))
                .collect::<Vec<_>>()
                .join(" ");
            (
                "Claude Code".into(),
                "Run once in a terminal, then allow the three tools under permissions.allow in ~/.claude/settings.json.".into(),
                format!(
                    "claude mcp add --scope user navi {flags} -- {} mcp\n\n\"{}\"",
                    shell_word(&exe_text),
                    CLAUDE_TOOLS.replace(',', "\", \"")
                ),
            )
        }
        "codex" | "antigravity" => {
            let id = match project {
                Some(id) if valid_project_id(id) => id,
                Some(_) => return Err(
                    "Use the exact Navi project ID: prj- and eight lowercase hexadecimal digits"
                        .into(),
                ),
                None => "<REPLACE_WITH_PROJECT_ID>",
            };
            let runtime = crate::paths().1;
            if !runtime.is_absolute() {
                return Err("The selected station runtime must be an absolute path".into());
            }
            let link_env = BTreeMap::from([
                ("NAVI_HARNESS", harness),
                (
                    "NAVI_RUNTIME_DIR",
                    runtime.to_str().ok_or("Non-UTF8 runtime path")?,
                ),
            ]);
            if harness == "codex" {
                let table = link_env
                    .iter()
                    .map(|(k, v)| format!("{k} = {}", toml_string(v)))
                    .collect::<Vec<_>>()
                    .join(", ");
                ("Codex".into(),"Review and add only to this workspace's trusted Codex configuration. Replace the project ID before connecting.".into(),format!("[mcp_servers.navi]\ncommand = {}\nargs = [\"mcp\", \"--project-id\", {}]\nenv = {{ {table} }}",toml_string(&exe_text),toml_string(id)))
            } else {
                let config = json!({"mcpServers":{"navi":{"command":exe_text,"args":["mcp","--project-id",id],"env":link_env}}});
                ("Google Antigravity".into(),"Merge into the selected client profile's MCP Servers config. Replace the project ID before connecting; don't overwrite other servers.".into(),config.to_string())
            }
        }
        "opencode" => {
            let config = json!({"mcp": {"navi": {
                "type": "local", "command": [exe_text, "mcp"], "environment": env, "enabled": true,
            }}});
            (
                "OpenCode".into(),
                "Merge into ~/.config/opencode/opencode.json.".into(),
                serde_json::to_string_pretty(&config).unwrap_or_default(),
            )
        }
        _ => {
            let mut cli: Vec<String> = env
                .iter()
                .map(|(key, value)| format!("{key}={}", shell_word(value)))
                .collect();
            cli.push(shell_word(&exe_text));
            (
                "Pi".into(),
                "Pi has no MCP. Add this to the project's AGENTS.md, or ~/.pi/agent/AGENTS.md for every project.".into(),
                cli_instructions(&cli.join(" ")),
            )
        }
    })
}

/// `navid link [harness]`: print `setup` for one harness or all of them.
pub fn link(args: &[String]) -> Result<()> {
    let wanted = args.first().map(String::as_str);
    if matches!(wanted, Some("-h" | "--help")) {
        println!("{LINK_USAGE}");
        return Ok(());
    }
    let project = match args {
        [] | [_] => None,
        [client, flag, id]
            if ["agy", "antigravity", "codex"].contains(&client.as_str())
                && flag == "--project-id" =>
        {
            Some(id.as_str())
        }
        _ => return Err(LINK_USAGE.into()),
    };
    let mut sections = Vec::new();
    for harness in wanted.map_or(LINK_HARNESSES.to_vec(), |name| vec![name]) {
        let (title, place, snippet) = setup_for_project(harness, project)?;
        sections.push(format!("{title}: {place}\n{}", indent(&snippet)));
    }
    println!(
        "{}\n\nCodex and Antigravity links report only for the explicit project ID. Other links use their own setup above.",
        sections.join("\n\n")
    );
    Ok(())
}

fn indent(text: &str) -> String {
    text.lines()
        .map(|line| format!("  {line}"))
        .collect::<Vec<_>>()
        .join("\n")
}

/// Quote for a POSIX shell only when needed.
fn shell_word(text: &str) -> String {
    if !text.is_empty()
        && text
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || "/._-=:,+@".contains(character))
    {
        text.to_string()
    } else {
        format!("'{}'", text.replace('\'', "'\\''"))
    }
}
#[cfg(test)]
mod agent_link_tests {
    use super::*;
    #[test]
    fn rejects_project_switches_and_commands() {
        for args in [
            json!({"project":"other"}),
            json!({"project_id":"other"}),
            json!({"command":"anything"}),
            json!(null),
        ] {
            let r = call_tool(
                &json!({"name":"navi_progress","arguments":args}),
                Some("prj-0123abcd"),
                |_, _| panic!("must not dispatch"),
            );
            assert_eq!(r["isError"], true);
        }
    }
    #[test]
    fn routes_only_bound_project_and_progress_methods() {
        for (tool, op, args) in [
            ("navi_progress", "progress_get", json!({})),
            (
                "navi_report_progress",
                "progress_report",
                json!({"percent":60,"evidence":"tests passed"}),
            ),
            (
                "navi_track_task",
                "progress_report",
                json!({"task":"Test","state":"done","evidence":"tests passed"}),
            ),
        ] {
            let res = call_tool(
                &json!({"name":tool,"arguments":args}),
                Some("prj-0123abcd"),
                |method, args| {
                    assert_eq!(method, op);
                    assert_eq!(args["pinned_project_id"], "prj-0123abcd");
                    for field in ["project", "project_id", "cwd", "session_id"] {
                        assert!(args.get(field).is_none());
                    }
                    Ok(json!({"text":"Fixture","message":"Fixture"}))
                },
            );
            assert_eq!(res["isError"], false);
        }
    }
    #[test]
    fn scoped_registration_does_not_forward_unrelated_env() {
        let exe = Path::new("/tmp/navid");
        let mut vars = BTreeMap::from([
            ("NAVI_RUNTIME_DIR".into(), "/tmp/example".into()),
            ("OTHER_TOKEN".into(), "never-forward".into()),
        ]);
        assert!(
            registration("codex", exe, &vars, &BTreeMap::new())
                .argv
                .is_empty()
        );
        vars.insert("NAVI_PROJECT_ID".into(), "prj-0123abcd".into());
        let args = registration("codex", exe, &vars, &BTreeMap::new())
            .argv
            .join(" ");
        assert!(
            args.contains("--project-id")
                && args.contains("prj-0123abcd")
                && !args.contains("never-forward")
                && !args.contains("OTHER_TOKEN")
        );
    }
}

#[cfg(test)]
mod bound_station_test {
    use super::*;
    use std::process::Command;

    // The managed executor need not allow Unix sockets for this integration level:
    // real route -> actual station dispatcher -> on-disk SQLite, on a disposable HOME.
    #[test]
    fn tools_write_only_the_selected_sqlite_project() {
        const MARKER: &str = "NAVI_MCP_TEST_ROOT";
        if let Some(root) = std::env::var_os(MARKER) {
            let root = PathBuf::from(root);
            assert_eq!(root.parent(), Some(std::env::temp_dir().as_path()));
            assert!(
                root.file_name()
                    .unwrap()
                    .to_string_lossy()
                    .starts_with("navi-scoped-store-")
            );
            assert_eq!(
                std::env::var_os("HOME").map(PathBuf::from),
                Some(root.join("home"))
            );
            assert_eq!(
                std::env::var_os("NAVI_DATA_DIR").map(PathBuf::from),
                Some(root.join("data"))
            );
            assert_eq!(
                std::env::var_os("NAVI_RUNTIME_DIR").map(PathBuf::from),
                Some(root.join("run"))
            );
            assert_eq!(std::env::var("NAVI_ISOLATED").unwrap(), "1");
            let app = crate::App::new().unwrap();
            let a = app
                .add_project("Fixture A", root.join("A").to_str().unwrap())
                .unwrap();
            let id = a["id"].as_str().unwrap();
            let route = |op: &str, props: Value| -> Result<Value> {
                let reply = crate::response(&app, json!({"op":op,"params":props}));
                if reply["ok"] == true {
                    Ok(reply["result"].clone())
                } else {
                    Err(reply["error"].as_str().unwrap_or("refused").into())
                }
            };
            let bogus = if id != "prj-00000000" {
                "prj-00000000"
            } else {
                "prj-00000001"
            };
            let read = json!({"name":"navi_progress","arguments":{}});
            assert_eq!(call_tool(&read, Some(bogus), route)["isError"], true);
            let b = app
                .add_project("Fixture B", root.join("B").to_str().unwrap())
                .unwrap();
            let other = b["id"].as_str().unwrap();
            for request in [
                read.clone(),
                json!({"name":"navi_report_progress","arguments":{"percent":50,"evidence":"Fixture checked."}}),
                json!({"name":"navi_track_task","arguments":{"task":"Only in fixture A","state":"done","evidence":"Fixture checked."}}),
            ] {
                assert_eq!(call_tool(&request, Some(id), route)["isError"], false);
            }
            let own = call_tool(&read, Some(id), route);
            assert!(
                own["content"][0]["text"]
                    .as_str()
                    .unwrap()
                    .contains("Only in fixture A")
            );
            let other_record = call_tool(&read, Some(other), route);
            assert_eq!(other_record["isError"], false);
            assert!(
                !other_record["content"][0]["text"]
                    .as_str()
                    .unwrap()
                    .contains("Only in fixture A")
            );
            app.shutdown();
            return;
        }
        let root = std::env::temp_dir().join(format!("navi-scoped-store-{}", crate::id()));
        std::fs::create_dir(&root).unwrap();
        for sub in ["home", "data", "run", "A", "B", "empty-bin"] {
            std::fs::create_dir(root.join(sub)).unwrap();
        }
        let child = Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "link::bound_station_test::tools_write_only_the_selected_sqlite_project",
                "--nocapture",
            ])
            .env_clear()
            .env(MARKER, &root)
            .env("NAVI_APP_DIR", env!("CARGO_MANIFEST_DIR")) // test-only resource fixture
            .env("HOME", root.join("home"))
            .env("PATH", root.join("empty-bin"))
            .env("NAVI_ISOLATED", "1")
            .env("NAVI_OPENCODE_BRIDGE", "0")
            .env("NAVI_DATA_DIR", root.join("data"))
            .env("NAVI_RUNTIME_DIR", root.join("run"))
            .current_dir(&root)
            .output()
            .unwrap();
        std::fs::remove_dir_all(&root).unwrap();
        assert!(
            child.status.success(),
            "{} {}",
            String::from_utf8_lossy(&child.stdout),
            String::from_utf8_lossy(&child.stderr)
        );
    }
}
