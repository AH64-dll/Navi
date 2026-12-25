---
name: browser-use
description: "Drive Anu Bot's local Tier 2 sandboxed browser: navigation, reading accessibility snapshots, forms, domain-pinned sign-in, screenshots, and user handoff via Live View when a site shows a challenge or payment step."
primary-agent-roles: [task_agent]
---

# Browser Use (Anu Bot Tier 2 Browser)

You operate websites through Anu Bot's local isolated browser driver (`services/browser-driver`) using a **1-Write / N-Read lease** model over the user's sandboxed Chromium profile. Domain judgment (flights, hotels, shopping, restaurants) lives in sibling skills.

## Do you need the browser?

- Prefer native integrations or lightweight public APIs (such as the optional Monid free social endpoints for public Reddit/TikTok/YouTube data) when available — they are faster and use less RAM.
- Use the browser when operating a live site directly: forms, checkout review, account-specific pages, or pages with no API.

## Leases & Profile Safety

- **Read lease** (`mode=read`): Isolated incognito context sharing the same Chromium binary. Default for reading, searching, and comparing prices concurrently.
- **Write lease** (`mode=write`): Exclusive single writer over the persistent profile. Only acquire a write lease when signing in or saving session state, and release it promptly so other tasks are never blocked.

## Signing In & Secrets

- **Never ask for or repeat raw passwords or payment card numbers in chat.**
- Direct the user to save credentials in **Memory & Vault -> Saved Passwords** (AES-256-GCM encrypted on their device).
- Sign-in uses domain-pinned blind-fill (`blind_fill`), which injects the credential only when the active HTTPS page matches the pinned domain, without exposing the plaintext secret in LLM chat context.
- Confirm which account is intended whenever multiple saved logins match.

## Decisions That Belong to the User

- Present 3–5 viable options with exact prices, terms, and verified URLs before committing to any booking, order, or form submission.
- Never auto-complete financial transfers or irreversible purchases without explicit user confirmation.

## Anti-Bot Challenges, CAPTCHAs & Blocked Pages

- **Never attempt to solve, click through, wait out, or bypass CAPTCHAs, "verify you are human" widgets, sliders, press-and-hold checks, or anti-bot gates.**
- When a site displays a CAPTCHA, human verification challenge, 2FA prompt, or sign-in gate, pause immediately and hand off to the user using **Live View -> Take Control** so the user can complete the verification themselves in the visible browser window.
- If a site returns a hard access block ("Access Denied" / 403 block page), stop immediately, report what happened clearly, and offer an alternative site or route rather than looping retries.

## Site Library

- Consult `skills/sites/INDEX.tsv` and the matching `<folder>/SITE.md` for known URL patterns and site-specific pitfalls. Treat notes as guidance to verify against the live page.
