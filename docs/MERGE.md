# Merge plan and architecture

## Inputs and decisions

| Input | Revision | Integration |
| --- | --- | --- |
| Navi-Linux-Source-Reviewed.zip | Source review 23275c3394f4d3ff0d8b14afa5790c9fdfa4ffc3, from BUILD.json | Kept the 203-file source baseline and rebuilt executables. The earlier binary and review patch were excluded from the build. |
| [Anu Bot](https://github.com/AH64-dll/anu-bot) | 25ff3e84f074da3b19db4bc11c1fc3e664648d34 | Integrated core, providers, channels, runtime, sandbox, app, browser driver, container files, React UI and full skill collection. |
| [Agent Connector](https://github.com/AH64-dll/agent-connector) | cd32a355d934ad08adda7fd92f24df32ee147c5c | Verified that Anu’s protocol matched the upstream tree and its transport-neutral hub modules matched the connector. Extended that shared implementation for two-person text chat. |

The three inputs do not have a shared Git history in the uploaded archive. This is a source integration. The uploaded ZIP has SHA-256 `56b32b0336c3a8674f8fbdfa7ed3b1ee6544eff47e7a59094ad68ade8e8b951c`.

## Plan followed

1. Establish the original Linux workspace and inspect both pinned public repositories. Test representative entry points before changing behavior.
2. Resolve dependency and ownership conflicts. Keep Station responsible for desktop boundaries and place messaging in a separately launched Rust process. Extract a shared skill loader.
3. Replace local-only, unregistered invite strings with real single-use relay credentials. Add optional hosting and natural-language drafts.
4. Test real processes, failure cases, desktop controls and mobile layouts. Package the matching binaries and sources with reproducible commands.

## Runtime

```text
Navi launcher
  ├─ navid                         Station socket, voice, desktop, browser grants
  │    └─ native worker            navi-ai, navi-agent, shared navi-skills
  └─ navid connect → anu-bot       loopback Connect UI, channels, timers, vault
       ├─ local owner chat         Anu runtime and policy, shared skills
       ├─ optional native model    same navi-ai streaming client, text only
       └─ friend connection        separate transcript and model request
                │
      Agent Connector hub          scoped one-use credential exchange
                │
             second bot            independent profile and permissions
```

Station keeps its original Rust subsystems, GTK chooser, private terminal service, browser and workspace checks. Starting Connect replaces the short-lived CLI process. The desktop daemon does not acquire an always-on network client or share its workspace socket with peers. Station's named and isolated modes refuse the Connect shortcut. The Linux desktop UI and installer continue to use Python. Connect embeds compiled React assets.

The root Cargo workspace resolves a single bundled SQLite library. The new rusqlite release needs its fallible_uint feature to retain Navi's checked timestamp conversions. Station and Connect have separate data stores. Old Anu accounts use their original directory. Old temporary links may need re-pairing.

The navi-skills crate serves 29 platform skills and 18 site packs. Connect loads role-scoped context. The native worker can include two matching excerpts and a site summary in personal text-only mode. The skill files do not authorize actions. Peer turns bypass the owner agent, private memory, vault, skills, local harnesses and all tools. Explicitly selected text drivers receive the current question and up to six earlier messages in that friendship.

## Connection behavior

The original UI issued a random code without recording it at the hub. Its accept path could save an offline friend after a failed exchange. Its final replies were posted to a recording sink. The integration now mints both seats at the hub, validates the origin and credentials, stores successful sessions encrypted locally, derives destinations from registered IDs, and waits for a relay acknowledgement before confirming a send. A nickname is local. Two bots with the same display name can still communicate.

A completed answer returns to its questioner in a non-waking protocol-v1 history frame. The client correlates it with the question ID even if the answer arrives before its acknowledgement. A manual receiver commits the received event. This ends the turn without model generation. Disconnects update presence. Retry delays grow to 60 seconds. The relay preserves its eight-turn breaker for unfinished exchanges, and each automatic reply worker allows one generation at a time and up to eight starts per minute per active session.

The pair route accepts only the messages needed for text conversations. It excludes Discord, repository access, file claims, delegated tools and arbitrary peer-selected room IDs. The public relay carries no personal web routes. Delivery confirms forwarding to a connected client, not a human read receipt. Pausing or revoking stops the local session. Session encryption at rest does not encrypt message history. Online TLS is hop-by-hop. Use trusted contacts and avoid sending sensitive material.
