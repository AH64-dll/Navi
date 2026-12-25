# Wake subscription best practices
## Choosing the right source

Pick the source that owns the future event:

| You want to watch for... | Use source |
|--------------------------|------------|
| Any new Gmail reply or message | `gmail` |
| Any Google Calendar event change | `google-calendar` |
| The user arriving at or leaving a watched place (see `location.md`) | `location` |



Every source subscription requires a `--trigger`: the semantic filter screens source events for relevance. Passing it does not require action. Check the thread, sender, event, and change details against the current task state, then decide whether to act or keep waiting.

## Composing wake subscriptions with wake schedules

These rules cover the subscribing task agent's own schedules, not main's todo wakes.

Do not pair a subscription with your own polling schedule — the automatic managed safety check-in already audits quiet periods (see SKILL.md). Add a manual wake schedule only when the task has a real deadline with a concrete fallback action:

1. Subscribe the wake subscription:

   ```bash
   tools wake_subscription subscribe --source gmail --trigger 'Elena replied on the meeting thread' --prompt-stdin <<'EOF'
   Review the reply and current scheduling state; book the meeting when ready, otherwise follow up or keep waiting as appropriate.
   EOF
   ```

2. If — and only if — the task has a hard deadline, schedule a one-shot deadline wake: `tools wake_schedule create --prompt 'Deadline: if Elena has not replied, ask parent whether to call her' --at '2026-05-26T10:00:00' --threshold 30`

When the wake subscription fires: review the event and current task state, then act or keep waiting as appropriate. Delete the deadline wake schedule only if it is no longer needed.
When the deadline wake fires: verify the state of the thread/event directly, then take the fallback action.

## Avoiding duplicate wake subscriptions

Before subscribing a wake subscription, check `tools wake_subscription list` for an existing wake subscription on the same source for this task. Multiple wake subscriptions on the same source cause duplicate wakes.

## Wake subscription lifecycle

1. **Subscribe** when your work depends on a future event
2. **Check** via `tools wake_subscription list` during progress checks
3. **Unsubscribe** via `tools wake_subscription unsubscribe` when the work is complete or no longer needed
4. Wake subscriptions last until you unsubscribe or your task agent expires — you own cleanup. A forgotten wake subscription wastes agent wakes.

## Finite vs standing watchers

- **Finite watcher** (most monitoring): the watch serves a concrete task that completes — wait for a specific reply, a specific change, a specific event. Review each wake and act as needed; **unsubscribe** and finish when the task is complete or no longer needed. A relevant event alone need not end the watch. This is the default.
- **Standing watcher**: an ongoing, open-ended monitor with no natural completion — e.g. "watch my inbox and tell me about any noteworthy new mail until I say stop."

**Persistence.** Delegate with `--never-expire` when the watch has no deadline or may outlast the default task lifetime shown in `tools tasks delegate --help`. This includes standing watchers and finite watches waiting for an event. A persistent watcher stays visible in `tools tasks list`, so the parent must **reuse** it rather than spawning a new one — do not re-create a watcher you assume disappeared; check `tools tasks list` first. When the watched need ends, the task unsubscribes from obsolete watches and reports results and any remaining work to its parent. The parent deletes the task when no work remains, or retains it for remaining work.
