# Anu Bot

Anu Bot is a reliable, local-first personal AI assistant built with a single native Rust binary (`anu-bot`) and an embedded React web UI.

## Core Design
- **Gold Core vs. Quarantined Add-ons:** Chat, WhatsApp, Telegram, AI Models, Hybrid Memory, Saved Passwords, Schedules/Watchers, and Safety Rules run inside one lightweight Rust binary (~30–50 MB RAM idle). Heavy features (Browser/Desktop container, Friends' Bots relay, Free Social Data, Cloud Burst) stay off until enabled and cannot crash Core.
- **Zero-Friction Messaging:**
  - **WhatsApp (~15s):** Pure-Rust `whatsapp-rust` client with live browser SVG QR code or 8-character phone pairing code, instant "Just Me" chat binding, `flock` session protection, and anti-ban rate pacing.
  - **Telegram (~25s):** Paste `@BotFather`'s entire reply (token auto-extracted), long-polling starts automatically (zero webhooks/ports), and a 1-tap claim link/QR locks ownership immediately.
- **100% Legal Dual AI Layer:**
  - **API Keys (BYOK):** OpenRouter, Anthropic, OpenAI, Google Gemini, DeepSeek, Groq, and local Ollama (auto-detected from key prefix).
  - **Installed AI Tools:** Legally delegates to local `opencode`, Claude Code, Codex CLI, Gemini CLI, Cursor, and Antigravity via supervised OS process-group CLI/ACP/MCP without ever scraping keys or tokens, with optional automatic backup failover.
- **Friends & Bots:** Imports the red-teamed Agent Connector protocol and hub (`ac1_` 1-paste invite codes, 6 safety rules, 8-turn circuit breaker, server-derived trust tags, and output secret redaction).
- **Locked Execution Ladder:** Linux `bwrap + prlimit` -> rootless Podman/Docker -> Safe Approval Mode, plus pooled plain Playwright (1-Write / N-Read profile leases, lazy X11/noVNC, automatic `SingletonLock` scrubbing, and 10-minute idle auto-hibernate).

## Quick Start

```bash
# 1. Build the embedded web UI
cd web && npm install --ignore-scripts && npm run build && cd ..

# 2. Run Anu Bot (auto-opens the 60-second Setup Wizard in your browser)
cargo run -p anu-bot
```

### Useful CLI Commands
- `anu-bot` — Start server + open Setup Wizard / Chat UI in browser (`--port 7337`, `--no-open`, `--data-dir <path>`).
- `anu-bot doctor` — Run Health Doctor diagnostics with plain-English fixes.
- `anu-bot hub --port 7338` — Run the self-hosted Friends & Bots WebSocket relay.
- `anu-bot mcp` — Run the stdout-pure MCP bridge for Cursor, Antigravity, Claude Code, and OpenCode.
- `anu-bot service install|uninstall` — Enable or remove 1-click Start-on-Login.

## Workspace Layout
- `crates/core` — Single-instance `flock`, ironclad SQLite WAL store (backups, dedupe, transactional outbox, honest crash recovery, FTS5 + pure-Rust cosine memory), encrypted Vault, typed Safety Rules (+ optional CEL), security guards, Health Doctor.
- `crates/brains` — Dual AI providers, hardened subprocess supervisor, backup failover, tool discovery, safe IDE MCP configurator.
- `crates/runtime` — Role-routed Instinct `SKILL.md` loader, `main_agent`/`task_agent` loop, group-chat memory firewall, DST-safe schedules & wake subscriptions with safety check-ins.
- `crates/channels` — WhatsApp (`whatsapp-rust`), Telegram (Smart Paste + 1-tap claim + HTML-to-plain fallback), Email/Calendar, optional Linq/BlueBubbles.
- `crates/sandbox` — Tier 1 `bwrap`/Container/Safe ladder, Tier 2 Playwright + lazy X11/noVNC manager + lock scrubber, Monid Free Social REST, optional Tier 3 cloud traits.
- `crates/peer-protocol` & `crates/peer-hub` — Imported Agent Connector protocol & WebSocket relay.
- `crates/app` — Single `anu-bot` binary with `rust-embed` UI, AG-UI SSE endpoint, and CLI.
- `services/browser-driver` — Plain Playwright 1-Write / N-Read lease worker with domain-pinned blind-fill.
- `docker/desktop-sandbox` — Rootless Podman/Docker image with `SingletonLock` scrubbing and lazy X11/noVNC.
- `web` — Thin TypeScript + React + Vite UI (embedded into `anu-bot`).
- `skills` — Curated Instinct platform skills, 18 site packs (`INDEX.tsv`), Monid social skill, and Arabic assistant skill.

## Verification
```bash
cargo test --workspace
cd services/browser-driver && npm test
cd web && npm run build
```
