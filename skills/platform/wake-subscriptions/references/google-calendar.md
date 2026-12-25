---
user-types: [individual]
---

# Google Calendar wake subscriptions

## Source

### `google-calendar`
Fires on Google Calendar webhook events.

**Params:** `--trigger` is required. The source fires on every event change across the account's calendars, so the trigger names the change you are waiting for; the semantic filter screens each fire against it before you run.

**Notification data:** `calendar_id`, `event_id`, `summary`, `start`, `end`, `start_date`, `end_date`, `all_day`, `organizer`, `attendees`, `location`, `status`

**Examples:**
```
tools wake_subscription subscribe --source google-calendar --trigger 'The offsite invite changed time or attendees' --prompt-stdin <<'EOF'
Review the offsite change and report any new information the parent needs.
EOF
```
When the wake arrives, inspect the payload and fetch the relevant calendar event. The filter screens for relevance; decide from the current event and task state whether any action is needed. A change the parent already knows about may need no further report.
