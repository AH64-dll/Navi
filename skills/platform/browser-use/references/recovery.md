# Recovery — stuck pages, timeouts, replaced browsers, outages

The server repairs what it can prove is broken; the rest is your judgment.

## The server already recovered — just refresh state

These errors mean recovery ALREADY happened under you. Don't escalate or retry the same refs:

- `"CDP WebSocket reconnected; prior tab/ref state invalidated"` — same browser, reconnected socket; the pages stay open. Run `list-tabs --discover`, read the page you were on, and check whether the interrupted action landed before redoing it (don't re-submit a payment or form that went through). A page still busy may not be listed until it finishes.
- `"...was moved to a fresh browser..."` / `"...was automatically recovered on a fresh browser..."` — the browser was replaced; same `lease_id`.

After a move to a fresh browser: `list-tabs`, re-navigate, redo any unsubmitted work (the error says whether cookies carried over). Tell your parent only if you lost meaningful progress (a filled cart).

## Consecutive timeouts — change approach, don't grind

After two back-to-back deadlines on a responsive page, work the ladder in order — each rung is one attempt, not a loop:

1. **Slow-loading** → `wait-for-selector` on the element you need, then re-read.
2. **A script that legitimately needs >30s** → `execute-js --background`, then poll with `--collect-handle`.
3. **Stuck** → check `read-console`, then re-navigate the same tab to the same URL (in-place reload; login survives).
4. **Still stuck** → a different route: deep link, the site's search form, a fresh tab.

Don't issue the same read a third, fourth, fifth time — prod storms ran 10+ deep and delivered nothing.

## The address is the problem — keep the lease

These errors say the browser is fine and name what failed. None is a reason to replace the lease:

- `[browser_nav_host_not_found]` — the hostname has no DNS record: a typo, a guessed URL, or a site that is gone. Fix the address (check the spelling, or search for the site) and navigate again on the same lease. A new lease cannot open an address that does not exist.
- `[browser_nav_route_failed]` — the address exists or could not be checked, and this browser's network route did not reach it. Do what the message says: it tells you whether this lease has already loaded other pages (then the browser works, and the site is down or not reachable from this browser right now) or whether to load a neutral page first. It is never a page of the site, and never evidence that the user's network is down.
- `[browser_nav_site_certificate_invalid]` — the site answered with a certificate that is not valid for it. Check the address (with or without `www`), or search for the site.

`read_page` and `find` return the same errors when the tab already holds the failure: a click, a redirect or a navigation that timed out left it there. Nothing on that tab is the site's, so don't read it again; navigate it to another address.

## The browser itself is broken — replace the lease

If commands still burn deadlines everywhere after the ladder, the fix is a fresh browser. Decide first whether any live page state matters (an un-submitted order — re-add it later). Release the broken lease and acquire a new one; saved cookies carry over from a persist lease.

```bash
set -e
tools cloud_browser_scheduler release --lease-id=L-7tq2mx4k
new=$(tools cloud_browser_scheduler acquire --task-description 'compare hotel prices' --json | jq -er '.lease_id')
```

**One fresh lease is your retry budget.** If the new browser reproduces the same connection-level failure on both the target and a neutral check (`example.com`), stop — it's an outage. Report it; don't churn more leases. If your parent is coordinating other browser work, message it first: what you tried, the exact repeated error, and that you're replacing the lease.
