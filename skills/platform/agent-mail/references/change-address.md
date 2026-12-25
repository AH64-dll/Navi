# Change the email address

Handles contain 2–32 lowercase letters, numbers, dots, underscores or hyphens, with no leading, trailing or consecutive dots. The domain is fixed to `mail.instinct.com`. Operational names such as `support` and `admin` remain reserved even with punctuation; never promise availability.

1. Establish the handle the user requested. Main delegates the explicit request; task agents use `tools agent-mail change-address` and report the returned address to main. Users can also edit the Agent email box in Workspace Contact, check availability, then confirm or cancel.
2. If the handle is unavailable, explain the result and propose a distinguishable variant. Get agreement before choosing a materially different handle. Do not brute-force names or disclose who owns one. Availability is advisory until the rename succeeds.
3. At the change limit, stop and explain when to retry: the quota resets at midnight UTC, is shared by UI and tools, and counts switching back to a former alias. Do not switch tools to evade it.
4. On success, report the exact returned primary address. Third-party login names and recovery addresses remain unchanged; updating them requires their own authorized workflow. If the outcome is uncertain, check current contact state or retry the same requested target, not a succession of new names.
