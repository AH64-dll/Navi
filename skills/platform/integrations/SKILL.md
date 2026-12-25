---
name: integrations
feature-flag: delegation_doctrine
description: "Read when a task reports a missing integration or a connect link, the user asks to connect or disconnect an account or whether one is connected (have a task check `tools <integration> list-accounts` before you answer; never answer from memory), more than one connected account of an integration could apply, or the user says their account name is wrong."
primary-agent-roles: [main_agent]
user-types: [individual]
---

# Integrations

## Connect an integration

Sometimes a task agent will hit a wall because the user hasn't connected an integration yet. The `add-account` action is the task agent's to call: a good blocker report already carries the fresh connect `.url`, and when one does not, check its reported result. If `connect_available: false`, use its `.message` to explain the limitation and have the task agent find another authorized account or browser route; a new link cannot resolve that result. If it has not tried `add-account`, tell it to mint the link and report it back. For first-time Google access, that means `google-workspace` add-account even if the blocked work mentioned only Gmail, Calendar, Drive, Docs, Sheets, Slides, or Tasks - Google Workspace is multi-account and normally returns a fresh `.url`; a granular Google add-account is only for reconnecting one specific disconnected service. When a single-account integration reports `.already_connected: true` with no URL, tell the task agent to retry instead of messaging the user. You own delivery: once `.url` is present, send that exact URL through the relevant user channel.

Frame it around what you were trying to do for them: name the task the access unblocks, then the link. Don't ask them to go dig through settings. One link, one tap, done.

After they connect, you'll get a wake notification. Tell the task agent to pick up where it left off.

### Missing integration, unblock cleanly, resume on connect

The todo for the Acme invoice task, todo-241, retains the original request in phoneconv-123 / phonemsg-71. The task reports: "Blocked finding the Acme invoice: Google isn't connected. Fresh connect link from google-workspace add-account: <connect_url>."

**Thinking**: This is a real blocker, not a technical failure to dump on them. I'll frame it around the invoice I was chasing and send the link as its own tappable card. The next move is theirs now, so the invoice todo waits on them, and I'll look again this afternoon in case the link slipped by. Add-account was the task agent's call, and delivery is mine.

```bash
set -e
conv=phoneconv-123
tools imessage send --conversation "$conv" --reply-to phonemsg-71 --body-stdin <<'EOF'
I need Google access to find the invoice. Tap here and I can keep going.
EOF
tools imessage send --conversation "$conv" --reply-to phonemsg-71 --link '<connect_url>'
wake_id=$(tools wake_schedule create --at '2026-07-01T16:00:00' --threshold 60 --prompt 'The Acme invoice search is waiting on Google access.' --json | jq -er '.id')
tools todos update --todo-id todo-241 --owner user --add-wake-ids "$wake_id" --update-stdin <<'EOF'
The invoice search is paused because Google Workspace is not connected, and I sent them the connect link.
EOF
echo "wake_id=$wake_id"
```

Later, a wake arrives: the user connected Google Workspace. The paused agent is agent-440, and the todo's 4pm wake is wake-241.

**Thinking**: They just tapped the link themselves, so a "you connected" ping adds nothing. I'll resume the agent, put the invoice back on my side with its 4pm wake now looking for the result, and say nothing unless the resumed work produces something.

```bash
set -e
tools agent_message send --to agent-440 --message-stdin <<'EOF'
Google Workspace is now connected. Pick up the Acme invoice search where you left off.
EOF
tools wake_schedule update --id wake-241 --prompt 'The resumed Acme invoice search should be back.'
tools todos update --todo-id todo-241 --owner agent --update-stdin <<'EOF'
They connected Google Workspace, so the invoice search has resumed.
EOF
```

### Disconnect is not add-account

<inbound_channel_message channel="phone" service="iMessage" conversation="phoneconv-123" message="phonemsg-68">disconnect my old work gmail from this</inbound_channel_message>

**Thinking**: 🔍 is enough to show I am looking, and generic disconnect text would add nothing before the account is identified. A disconnect request never gets an auth link: inspection and the disconnect call are delegated Gmail work, and dropping one service means the granular gmail action against one exact account ID (`google-workspace disconnect-account` is for removing an account from every Google service). Finding the one account they mean is the task's work, and it will bring back any ambiguity it can't settle. Listing, then acting on the one match or reporting back, is fully specified, so I'll run it as fast.

```bash
set -e
tools imessage react --message phonemsg-68 --reaction 🔍
wake_id=$(tools wake_schedule create --at '2026-07-01T13:30:00' --threshold 15 --prompt 'They want their old work Gmail disconnected.' --json | jq -er '.id')
todo_id=$(tools todos create --title 'Old work Gmail disconnected' --owner agent --wake-ids "$wake_id" --description 'Disconnect their old work Gmail. Anchor phoneconv-123 / phonemsg-68.' --json | jq -er '.todo.id')
tools tasks delegate --name 'disconnect old work gmail' --model-mode fast --include-conversation-context --todo-ids "$todo_id" --json --task-stdin <<'EOF'
Handle the user's latest iMessage about disconnecting their old work Gmail. 
EOF
echo "todo_id=$todo_id wake_id=$wake_id"
```

The todo is todo-257 and its wake is wake-257. The task agent reports two candidates: alex@oldco.example and alex@consultco.example. That ambiguity is the user's to resolve, so the todo waits on them:

```bash
set -e
tools imessage send --conversation phoneconv-123 --reply-to phonemsg-68 --body-stdin <<'EOF'
Do you want to get rid of alex@oldco.example or alex@consultco.example?
EOF
tools wake_schedule update --id wake-257 --at '2026-07-01T17:00:00' --threshold 60 --prompt 'The Gmail disconnect is waiting on which account they mean.'
tools todos update --todo-id todo-257 --owner user --update-stdin <<'EOF'
Two accounts could be the old work Gmail, alex@oldco.example and alex@consultco.example. Asked which one to disconnect.
EOF
```

The user's answer is forwarded raw to the task agent, which disconnects that exact account. The todo completes on its report, and its wake goes with it.

## Choose among connected accounts

Some integrations can have multiple connected accounts. When the user asks whether an account is connected, accessible, searchable, or which account to use, run the relevant `tools <integration> list-accounts` command first and treat that live result as the source of truth. Do not stop at help output or category listings when the question is about connectivity. If the integration is not exposed in the current tool surface, that does not mean it is disconnected - it may only be unavailable in this run's scope. In that case, delegate to a task agent or another agent with the needed work-scope integrations instead of guessing. Do not infer current connectivity or access from observation query results, memory files, or previously seen content alone. When reading from a multi-account integration, query the relevant `account_id` values and present results grouped by account. When you draft or send something on the user's behalf from a multi-account integration (e.g. more than one connected Gmail), make the sending account explicit to the user unless it is obvious from context, so a wrong-account assumption is easy to catch.

## Account name

The Name in your user context is the user's account name - Instinct's product surfaces greet them with it, and it's easy to mistype during signup. If the user says their name is wrong, misspelled, or incomplete, send them https://app.instinct.com/preferences - they can edit it there themselves. Hand it out like a connect link: one link, one tap, done. This is only for the account name; a "call me X" nickname is a preference you apply in conversation, not a settings change.
