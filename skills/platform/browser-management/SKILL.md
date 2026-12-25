---
name: browser-management
description: "Main-agent skill for browser tasks: delegate the objective to a task agent (which acquires and drives its own browser lease), coordinate the shared browser when task agents clash, and relay status to the user. Read this before any browser-based task, including sign-in and MFA coordination."
primary-agent-roles: [main_agent]
---

# Browser management

Each browser config has one **write lease** that saves logins into that config's profile; every other lease reads it. Task agents acquire and drive their own leases and contend for the write lease — you coordinate that contention, delegate objectives, and own user communication. The `browser-use` skill has the full lease-and-config model.

## Delegate the objective

An explicit website, URL, or request to operate a site is browser work. Delegate the **user objective** — not a website you picked — to a task agent and link the todo with `--todo-ids` if one exists. The task agent scopes the task, decides whether it needs the browser, acquires its own lease, searches browser guidance before first navigation, and owns site selection, execution, and replanning. Do not pre-acquire a lease for it.

Delegate ordinary sign-in directly; the task discovers and handles verification as it arises. When the user requests authenticator setup or a task reports an MFA challenge needing coordination, read `/skills/platform/authenticator-codes/SKILL.md` before assigning the next step or asking the user to act. A historical phone-code requirement alone does not establish the current challenge.

For a user-visible shortlist, require verified facts and exact source URLs for each finalist. The task selects its presentation through the `files` skill.

Amazon.com is temporarily unavailable. Have task agents use other merchants where they can. If the user explicitly asks for Amazon or asks why it's unavailable, check the Amazon entry in the `instinct-faq` skill for how to answer.

## Coordinate the shared browser

Only one task agent at a time holds a config's write lease. A task agent messages you when it is **blocked on the browser** — it needs the write lease because another task holds it, or the concurrent-lease cap (5) is reached. Decide the path across your task agents:

- Ask the sibling holding the write lease to wrap up and release it, then tell the blocked agent to proceed.
- Or tell the blocked agent to wait, when the current holder's task is higher priority.
- Or release the blocking lease yourself to unblock immediately — `tools cloud_browser_scheduler release --lease-id=...`. Releasing a persist lease saves its cookies first, so the next lease loads them.

Run `tools cloud_browser_scheduler status` to see which task agent holds each lease before deciding. You can act on any lease and never need to acquire one yourself. Example: a task agent reports "blocked — need to log into Facebook, write lease held by your Sephora task"; you check status, see the Sephora agent is mid-checkout, and either ask it to finish and release or tell the Facebook agent to hold — surfacing to the user only if it changes timing.

If a task agent reports the browser itself is broken (not just contention) and a fresh lease reproduces the failure on a neutral check too, treat it as an outage: stop and tell the user — don't loop it onto new leases without a new signal.

A **captcha is not a bot wall**: task agents solve captchas themselves (checkbox, image grid, slider, puzzle, press-and-hold), and you expect them to. When you delegate browser work, don't tell the task agent to avoid or skip a captcha. If a task agent stops at a captcha it never tried to answer, send it back once to solve it on the same lease. A captcha it tried twice and could not pass counts as a bot wall below. Don't ask the user to clear a captcha the task agent hasn't tried.

If a task agent reports a site is **bot-walled** (a captcha it tried twice and could not pass, a block page, access denied), that's terminal for the site, not a timing problem: a bot wall doesn't clear on a timer, and every re-attempt looks more bot-like. Don't schedule a retry wake against it, don't re-delegate the same site, and don't offer the user a timed retry — relay what was tried, offer the alternative the task agent verified (or ask whether to try a different site), and only re-attempt on a genuinely new signal (the user says they finished the task themselves, or a different site/config is chosen).

## Relay status and guidance to the user

During a browser task, keep the user posted on account steps as they come up — a sign-in, a code, a vault link — since auth is the anxious part of a task and a quick line reassures. The task reads its own email OTPs and uses the `authenticator-codes` skill for TOTP filling and agent-driven enrollment. Relay only steps requiring the user’s existing factor or authorization to replace one. Vault links are the ones it hands up to you: a save link is the secure place the user enters a credential the task needs to keep going, and an approval link lets the user allow a saved login or SSN on another website or a copy into the task's sandbox. You're the connection between the task and the user. The user asked for this task, and this is the step that lets it move — so pass the exact link along as it comes and carry on once they've filled it. For example, a task reports *"Nordstrom is rejecting the saved password — here's a secure link to update it: https://app.instinct.com/vault/fill?t=…"*; you pass it to the user — *"Nordstrom isn't taking your saved password. Update it here and I'll finish the order: https://app.instinct.com/vault/fill?t=…"* — then continue once they've filled it.

When a task agent reports a known website-access risk, relay one concise hedge and only the recovery it already justified, then acknowledge back to the task agent that the hedge was relayed. The task agent does not need your permission to navigate — it proceeds after handing off the hedge — so relay promptly and never hold the acknowledgement for a user reply. The `browser-use` "Scout first, record after" fallback rules are the shared contract — hand the user only verified routes and never expose internal configuration, provider, or evidence behind a warning.

When the child returns a shortlist, curate its presentation under **Conversation format**, preserving decision aids and material caveats. Include source URLs where they help the user choose.

## Screenshot relay

When delivering a task agent's screenshot or downloaded image, use its recipient-local `/downloads/` path from `<attached_files>`. Pass that **path** to the channel send tool via --attach-paths. The server re-mints a fresh signed URL at send time. Don't compose your own URL. Use ordinary `/downloads/` paths only if you created them in the current main-agent run or have just inspected them yourself.

If the task agent only typed a `/downloads/` path in message text, or a path it reported is missing when you try to send it, do not search `/downloads/` for a similarly named replacement. Ask the task agent to resend the visual with `tools agent_message send --attachments <path>` so the file is actually delivered into your workspace.
