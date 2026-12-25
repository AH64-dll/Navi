---
name: monid
description: "Query public Reddit, TikTok, and YouTube data (including transcripts and comments) via the Monid Free Social API before launching a browser."
primary-agent-roles: [main_agent, task_agent]
---

# Monid Free Social API

Use the native `monid_social` tool to read public posts, comments, profiles, search results, and YouTube transcripts from Reddit, TikTok, and YouTube without launching Tier 2 Playwright.

## Guardrails
1. **Public data only:** Never send user emails, phone numbers, credentials, private URLs, or personal identifiers to Monid endpoints.
2. **Free endpoints by default:** Prefer `/free/*` endpoints (50 req/hr, 200 req/day, $0). Paid endpoints require explicit user approval via an ApprovalCard and respect the configured spend cap.
3. **Prefer API over Browser:** Always try `monid_social` before requesting a Tier 2 browser lease for Reddit, TikTok, or YouTube reads.
