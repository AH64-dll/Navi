---
user-types: [individual]
---

# Gmail wake subscriptions

## Source

### `gmail`
Fires when Gmail webhook push delivers a new received or sent message, including mail Gmail files into category tabs (Promotions, Social, Updates, Forums). Unsent drafts, spam, and trash never fire.

**Params:** `--trigger` is required. Gmail fires on every message the account receives or sends, so the trigger is the condition that makes a message worth waking for; the semantic filter screens each fire against it before you run.

**Notification data:** `thread_id`, `message_id`, `from`, `from_name`, `subject`, `snippet`, `has_attachments`, `categories` (only on category-tab mail: `promotions`, `social`, `updates`, `forums`)

**Examples:**
```
tools wake_subscription subscribe --source gmail --trigger 'Elena replied on the meeting thread' --prompt-stdin <<'EOF'
Review the reply and current scheduling state; book the meeting when ready, otherwise follow up or keep waiting as appropriate.
EOF
```
When the wake arrives, inspect the payload and fetch the relevant thread or message. The filter screens for relevance; decide from the reply and current task state whether any action is needed. A relevant acknowledgment may simply mean you should keep waiting. Label changes, deletes, archives, and stars are not wake-subscription signals yet.
