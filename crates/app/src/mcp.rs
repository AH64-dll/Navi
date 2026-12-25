//! Stdout-pure MCP JSON-RPC 2.0 server (`anu-bot mcp`) for legal IDE connections
//! (Cursor, Antigravity, Claude Code, OpenCode, Windsurf).

use anyhow::Result;
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

use anu_core::db::Store;

pub async fn run_mcp_stdio(store: Store) -> Result<()> {
    let stdin = BufReader::new(tokio::io::stdin());
    let mut stdout = tokio::io::stdout();
    let mut lines = stdin.lines();

    while let Some(line) = lines.next_line().await? {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(req) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        // JSON-RPC notifications have no `id` and must not emit a response.
        let Some(id) = req.get("id").cloned() else {
            continue;
        };
        let method = req["method"].as_str().unwrap_or("");
        let result = match method {
            "initialize" => json!({
                "protocolVersion": "2024-11-05",
                "capabilities": { "tools": {} },
                "serverInfo": { "name": "anu-bot", "version": env!("CARGO_PKG_VERSION") }
            }),
            "tools/list" => json!({
                "tools": [
                    {
                        "name": "anu_search_memory",
                        "description": "Search the user's Anu Bot private memories (secrets automatically excluded).",
                        "inputSchema": {
                            "type": "object",
                            "properties": { "query": { "type": "string" } },
                            "required": ["query"]
                        }
                    },
                    {
                        "name": "anu_list_schedules",
                        "description": "List Anu Bot active routines and watchers.",
                        "inputSchema": { "type": "object", "properties": {} }
                    }
                ]
            }),
            "tools/call" => {
                let name = req["params"]["name"].as_str().unwrap_or("");
                match name {
                    "anu_search_memory" => {
                        let q = req["params"]["arguments"]["query"].as_str().unwrap_or("");
                        let hits = store.search_memories(q, 5).unwrap_or_default();
                        json!({
                            "content": [{ "type": "text", "text": serde_json::to_string_pretty(&hits).unwrap_or_default() }]
                        })
                    }
                    "anu_list_schedules" => {
                        let routines = store.list_routines().unwrap_or_default();
                        json!({
                            "content": [{ "type": "text", "text": serde_json::to_string_pretty(&routines).unwrap_or_default() }]
                        })
                    }
                    _ => json!({
                        "isError": true,
                        "content": [{ "type": "text", "text": format!("Unknown tool '{name}'") }]
                    }),
                }
            }
            _ => json!({}),
        };

        let resp = json!({ "jsonrpc": "2.0", "id": id, "result": result });
        let mut out = serde_json::to_string(&resp)?;
        out.push('\n');
        stdout.write_all(out.as_bytes()).await?;
        stdout.flush().await?;
    }
    Ok(())
}
