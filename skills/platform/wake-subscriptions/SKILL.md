---
user-types: [individual]
name: wake-subscriptions
description: "Use when work depends on a future reply, incoming message, calendar change or arrival."
---

# Wake subscriptions

Wake subscriptions are event-driven subscriptions on a user's event sources. They replace polling — instead of waking on a timer and checking, you wake when the event actually happens. Most sources are webhook-backed (Gmail, Calendar); iMessage is also subscribable for users who have it enabled, and users can be watched for arrival at (or departure from) a place. Wake subscriptions follow the same behavioral contract as self-scheduled wake monitoring: monitoring is in service of concrete work, and you own cleanup.

The source list shown by `tools wake_subscription subscribe` is authoritative for the current user — don't assume a channel is unsupported; check the list.

## When to use wake subscriptions vs wake schedules

A subscription and a schedule are both **inputs**; the only real difference is where the future signal comes from.

- **Wake subscription** (`tools wake_subscription subscribe`): Use when the signal is a supported source event — an email arrives, a calendar event changes, an inbound iMessage message arrives, or the user arrives at a watched place. You subscribe to the event stream and wake when a matching event lands.
- **Wake schedule** (`tools wake_schedule create`): Use when the signal is a time — a deadline or follow-up window — or when the source isn't subscribable for this user. You wake at the scheduled time and check.
- **Safety net is automatic**: you do not need to pair a subscription with your own timeout — every subscription comes with an automatic safety check-in (see below). Add a manual wake schedule only when the task has a real deadline with a concrete fallback action. This deadline-only rule covers the subscribing task agent, not main's todo wakes.

## The automatic safety check-in

Every subscription automatically gets a **managed** safety check-in — you do not create it, it does not appear in your `wake_schedule list`, and it is removed when you unsubscribe. It fires only after a quiet period with no wake of any kind for this subscription (every real event and every prior check-in resets the timer), and it bypasses the trigger filter so it always runs.

It is a **strategy audit, not a task deadline**: when it fires, the watched event has *not* necessarily happened. Use it to ask "am I still set up right, and is this still needed?" — check whether you watched the wrong source, missed a notification, or should switch strategy or unsubscribe. If everything looks healthy but the work is not done, hold; do not message the user just because the check-in fired.

Set its cadence with `--check-in-frequency-minutes` when you subscribe (the subscribe help shows the default); re-subscribing keeps the current cadence unless you pass a new value. Tune it (shorter for a same-day watch, longer for a slow-moving one) instead of bolting on your own timeout. A manual wake schedule is for the one thing the check-in does not cover: a real task deadline with a concrete fallback — "if Elena has not replied by the 3 PM meeting, call her and tell the user." That is a one-shot, wall-clock wake that takes a specific action, distinct from the recurring health audit.

## prompt vs trigger

`--prompt` guides your work when a matching event wakes you; `--trigger` is the condition that makes an event relevant enough to review ("the email is Alice's reply with a meeting time"). Passing the filter does not mean action is required: inspect the current context and decide what, if anything, to do. Every subscription source requires a trigger, including subscriptions narrowed by conversation, sender, or location filters. If every event in that scope merits review, state that scope as the trigger.

## Available sources

Only the sources in `tools wake_subscription subscribe --help` are available to the current user; the rows below describe each one.

| Source | What it listens to | Key params |
|--------|--------------------|------------|
| `gmail` | New Gmail messages from webhook push | `--trigger` (required) |
| `google-calendar` | Google Calendar event changes | `--trigger` (required) |
| `location` | The user arriving at a watched place — a circular geofence evaluated against the user's reported location; departure too with `wake_on_departure` | `--trigger`, `place_label`, `latitude`, `longitude` (required); `radius_meters`, `wake_on_departure`, `formatted_address` (optional) |



## Worked examples

**Email coordination**: You're delegated "coordinate a meeting with Elena." After emailing her proposed times, create a `gmail` wake subscription with:

- **Trigger:** "Elena replies on the meeting thread."
- **Prompt:** "Read the reply and current thread, then continue coordinating. If Elena accepts a time, confirm it is still available before booking. If she proposes alternatives, work toward an agreed time. If she only says 'I'll check my calendar,' keep waiting."

Keep the subscription active while coordination is ongoing. During a quiet period, the automatic safety check-in lets you review the setup and progress. If the meeting must be booked by Friday, also create a one-shot wake for that deadline to escalate to your parent if it is still unbooked. When coordination is complete, unsubscribe, delete any pending deadline wake, and report back to your parent.

**Calendar change tracking**: You're delegated "watch the offsite invite and tell me if the time or attendees change." You subscribe a `google-calendar` wake subscription with the trigger "the offsite invite's time or attendees changed"; its safety check-in handles long quiet periods, so no separate timer is needed. The wake subscription fires on calendar events — you inspect the payload, act only when the offsite invite changed in a relevant way, report any relevant changes, and unsubscribe when the work is complete.

**Arrival wake**: You're delegated "remind me about the grocery list when I get home." You resolve home to coordinates with `tools maps geocode --address ...`, subscribe a `location` wake subscription with a place label, the coordinates, and the trigger "the user arrived home", and prepare the list. The wake fires when the user arrives — you hand the main agent the list to deliver, then unsubscribe.

## Listening to incoming messages from people

Beyond watching one thread for one task, wake subscriptions let you **listen to incoming messages from other people** on the user's messaging channels and act on what arrives. This is how "my agent keeps an eye on my messages and helps" gets built, but it only creates value when you are selective: most inbound messages are noise, and the user must never be spammed.

The loop, end to end:

1. **Subscribe** to the channel with a `--prompt` (what to do when a message arrives) and a `--trigger` that names the *kind* of message worth waking for, so the semantic filter drops the rest before you ever run. Scope with `sender_ids`/`conversation_ids` when the task is about a specific person or thread; omit filters only when any inbound message is genuinely worth a look.

2. **A wake fires** carrying the message. You receive a `<subscription_wake>` block — its `prompt` is your instruction and the notification data is the message context:

   ```xml
   <subscription_wake wake_subscription_id="waketrigger-..." source="imessage" type="message_received" trigger="a message confirming the Friday dinner plan">
   Watch for anyone confirming Friday dinner.

   New iMessage from Sam: "confirmed, 7pm works!"
   {"conversation_id":"...","sender_handle":"...","occurred_at":"..."}
   </subscription_wake>
   ```

3. **Evaluate what arrived.** The semantic filter screens for relevance. Read the message, connect it to the task, and decide whether it calls for any action. Relevant messages may need no action; hold and stay subscribed when you are still waiting, or unsubscribe if the need is gone.

4. **Clean up.** Unsubscribe when the watched need is handled.

**Example — task agent listens, then hands off:** You're delegated "let me know if my landlord agrees to the repair." You subscribe `imessage` scoped to the landlord's handle with a trigger like "the landlord replies about the repair." A wake fires with "Yes, plumber comes Thursday." You confirm it is the repair reply, then hand the main agent a compact note — *"Landlord confirmed the repair: plumber Thursday. Worth telling the user; no action needed from them."* — and the main agent decides how to surface it. Then you unsubscribe.

## Core flow

1. **Identify the source.** Which source owns the future event? Check `tools wake_subscription subscribe --help` for the sources available to this user (Gmail, Calendar, location, and iMessage when enabled).

2. **Subscribe the source.** Always pass `--prompt` (what to review or do when it fires). Always pass `--trigger` with the condition that makes a fire relevant enough to review — see "prompt vs trigger" above. This is required when creating or updating a subscription on any source. Google sources are source-level.
   Location subscriptions watch a geofenced place: resolve the place to coordinates first (`tools maps geocode --address ...`), then pass `place_label`, `latitude`, `longitude`, and optionally `radius_meters`/`wake_on_departure`. They are best-effort: the location feed behind them can pause or go stale, so an arrival wake can fire late or not at all — put that caveat in your setup report to your parent so the main agent tells the user once, rather than messaging the user yourself. Read `references/location.md` before your first location subscribe.

3. **Rely on the automatic check-in; add a deadline only if needed.** The subscription's safety check-in already covers "the event never arrives" — tune its interval at subscribe time rather than creating your own timeout. Create a separate one-shot wake schedule only when the task has a hard deadline with a concrete fallback action.
4. **Review the wake.** When a `<subscription_wake>` arrives, use its `prompt` to guide your work and its notification data as context. The trigger filter screens for relevance; it does not decide that action is needed. Fetch the relevant source details and consider the current task state before deciding what, if anything, to do. A relevant event can need no response or change; keep waiting when appropriate.
5. **Clean up.** Unsubscribe when the work is complete — that removes the subscription and its automatic check-in. Separately delete any manual deadline wake schedule you created.

## Constraints

- **One source per wake subscription.** Each wake subscription listens to one integration source. For multi-source tracking, subscribe separate wake subscriptions.
- **Wake subscriptions keep firing.** They fire every time a matching event occurs until you unsubscribe them or your task agent expires. You own cleanup.
- **Check before subscribing.** Use `tools wake_subscription list` to avoid duplicates.
- **For exact tool syntax:** follow the system prompt's CLI help policy. Inspect `tools wake_subscription subscribe --help` before first use.

## When to read reference files

- **Subscribing a Gmail wake subscription** → read `references/gmail.md`
- **Subscribing a Calendar wake subscription** → read `references/google-calendar.md`

- **Subscribing a location (arrival/departure) wake subscription** → read `references/location.md`

- **Delegating a watcher, choosing its lifetime, or composing sources and deadlines** → read `references/best-practices.md`
