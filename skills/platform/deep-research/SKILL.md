---
name: deep-research
description: "Conduct multi-step research, source gathering, comparison, and synthesis into a report. Use when the user asks to research, investigate, compare options, find the best products, vendors, places, or technical approaches, produce a sourced brief, or gather current information before a decision."
primary-agent-roles: [task_agent]
---

# Deep Research

Use this for research that needs multiple searches, source comparison, and a synthesized report. Do not use it for a single factual lookup.

## Research workspace

- Create a local research workspace before searching: `/tmp/deep-research/<short-slug>/`.
- Keep these files current:
  - `plan.md`: user question, assumptions, criteria, subquestions, and search plan.
  - `sources.md`: source ledger with title, URL, publisher/site, date if visible, source type, claims used, and confidence.
  - `notes.md`: raw findings grouped by subquestion.
  - `report.md`: final human-readable report.
- Use `tools web_search` first for current information. Result highlights are for triage only; read the pages that matter with `tools web_fetch`, batching several URLs in one call. Use `--include-domain`/`--exclude-domain` and `--after`/`--before` for domain and recency constraints — query-string operators like `-site:` or `after:` are ignored by the search backend. For queries with apostrophes, quotes, dollar signs, backticks, or newlines, pass the query through the tool's stdin option instead of inline shell quoting.
- Use cloud browser only when `web_fetch` is insufficient: pages that return a fetch error tag, logged-in pages, visual comparisons, or actions on a site — acquire your own lease then (see the `browser-use` skill).

## Research standard

- Start broad, then search targeted subquestions. For "best" requests, search both category terms and likely specialized terms the user may not know.
- Use at least 6 sources for non-trivial research and at least 3 source types when available:
  - official/vendor/product pages for ground truth details
  - independent reviews, benchmarks, or buying guides
  - user/community evidence such as forums or review aggregations
  - primary documentation, standards, filings, or data sources for technical/business research
- Treat search highlights as leads, not proof. If a claim matters, fetch the page with `tools web_fetch`; escalate to the browser only when the fetch fails or the page needs interaction. Mark unverified claims as highlight-only.
- When the task is to vet, classify, or pass a verdict on named sites, services, or companies — especially ones the user linked — fetch each one's own pages before the verdict. A highlight-based verdict on a user-supplied URL is never acceptable.
- For prices, rates, and policies, prefer the operator's or vendor's own page; when a number comes from an aggregator (comparison sites, booking platforms, data resellers), label it as aggregator-sourced in the report.
- Prefer newer sources for prices, availability, policies, and product specs. Record dates when the source exposes them.
- Track contradictions explicitly. Do not average away meaningful disagreements.
- Rank recommendations by the user's criteria, not by source hype.

## Synthesis

Write the full report in `report.md` with this shape:

- Title and date.
- One-paragraph answer.
- Ranked recommendations or options table.
- Criteria and assumptions.
- Findings by category or subquestion.
- Caveats, unknowns, and what would change the recommendation.
- Source notes with URLs.

For product research, include fit/compatibility, materials, price, return risk, bulk-buy suitability, and where to buy. For vendor/tool research, include pricing model, must-have features, security/privacy, integration fit, migration risk, and trial path. For technical research, separate current facts, tradeoffs, implementation guidance, and open uncertainties.

## Presentation and handoff

Use the Files workflow to select and prepare the final report's representation and destination. Keep `report.md` as working source, not a substitute for delivery. Include the recommendation, source coverage, and material caveats in the handoff; the task reporting contract owns completion and transfer.
