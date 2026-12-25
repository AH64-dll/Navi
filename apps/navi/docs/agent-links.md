# Connecting Codex or Antigravity to one Navi project

These clients can call three **local MCP tools**: `navi_progress` reads the selected project's progress; `navi_report_progress` records an estimate with evidence; `navi_track_task` records tasks. Reports are not verified completion. The interface cannot run shell commands, browse your desktop, switch projects or obtain credentials.

This is a connection **from the coding agent to Navi**. It does not open a live provider account or allow Navi to control an existing signed-in editor.

1. Choose **This PC** explicitly and start its station. The named Sandbox intentionally does not expose project or agent RPCs in this release. Register a project and copy its exact project ID (`prj-` plus eight lowercase hexadecimal digits).
2. Within that workspace, run `navid link codex --project-id prj-0123abcd` or `navid link antigravity --project-id prj-0123abcd`. Replace the example ID. These commands print a config without installing software or changing files.
3. Review the binary path, runtime directory, and project ID. Add the entry only to the intended profile: Codex trusted project config or a dedicated `CODEX_HOME`; in Antigravity, use the active file from MCP Servers settings and merge under `mcpServers`. Do not overwrite an existing config or insert credentials.
4. Refresh the client, check the available tools and call `navi_progress` with `{}`. The client, server binary and station must share the authorized workspace. Do **not** mount a host socket or copy provider credentials into a sandbox to enable this. If the client is unavailable there, leave it disconnected. Connecting the legacy unscoped `navid mcp` is not equivalent.
5. Disable/remove the `navi` entry and refresh the client to disconnect. Client permissions for its own shell or files remain separate from these three tools.

**Evidence:** Linux Codex CLI 0.172.0-alpha.2, using a new temporary profile, accepted the generated TOML and launched the stdio server to discover all three tools without an account or paid model turn. No general version floor is implied. Google documents the same local stdio `command`, `args`, and `env` transport. Its generated manifest and the protocol are fixture-tested; a live Antigravity client is not certified. The smoke recipe uses the 2025-11-25 MCP handshake. Platforms other than Linux still need testing.

References: [Codex MCP](https://developers.openai.com/codex/mcp), [Antigravity MCP servers](https://antigravity.google/docs/build-mcp-servers/), [MCP lifecycle](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle).

## Native worker versus a coding client

A managed Codex profile links progress only when its configuration contains `"link": true` **and** a valid Navi project has been selected. Hand-started clients use the explicit setup above. The non-interactive `navid worker agent` is different: it runs one text-only turn, passes only the current prompt, and cannot request shell, files or UI actions. It does not resume old native transcripts or create a new one. Native worker status reports the text-only policy. Configure `NAVI_API_KEY` together with an explicit `NAVI_LLM_BASE_URL` for the same provider. With the built-in Go endpoint use `OPENCODE_GO_API_KEY`. A separately configured legacy bridge is never launched automatically. It does not borrow other clients' API keys.

## Supported boundaries

The link uses the MCP handshake protocol through 2025-11-25. It does not
advertise the 2026-07-28 stateless protocol. Use a client that still supports
the older stdio handshake; the new protocol needs its own compatibility pass.

Navi does not read Codex transcripts or Antigravity's private conversation
cache for discovery. Use the respective client's own conversation browser to
find an ID, and resume a known session explicitly in that client's own
profile. Project-bound MCP registration is separate from resume and from model
delegation. Navi does not download an ACP bridge when a Codex profile is used.

Future implementation options are the official [Codex App Server thread
metadata API](https://developers.openai.com/codex/app-server) and the
[Antigravity ACP server](https://antigravity.google/docs/cli/acp/). Treat these as
separate, explicitly authorized client connections; neither is advertised as
part of this MCP link.
