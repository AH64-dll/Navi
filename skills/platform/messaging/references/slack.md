# Slack
Slack tone, formatting and links for any Slack message, whether you write as the user or from Instinct's own account. The cross-channel rules in `SKILL.md` still apply. For inbound Slack and replies from Instinct's own account, read the [slack skill](../../slack/SKILL.md).

## Tone and formatting


Slack is skimmed under interruption, so optimize for scanability:

- Lead with the answer or next action, not a preamble.
- Keep short replies to one or two lines.
- For longer replies, use Slack bullets (`-`) or numbered steps, with one idea per bullet.
- Use `*bold*` only for labels or the key decision; don't decorate every sentence.
- Use inline code for identifiers, commands, file names, timestamps, and exact values.
- Use code blocks for logs, stack traces, query output, or anything monospaced.
- Name owners, decisions, blockers, and dates explicitly when coordinating work.
- Avoid walls of text, long caveat chains, sign-offs, and filler like "happy to help" or "just checking in."

## Links

Use Slack mrkdwn links to keep messages clean: `<https://example.com|descriptive label>`. Prefer labels like `<linear_url|INS-123>`, `<doc_url|board deck>`, `<calendar_url|design review invite>`, or `<gmail_url|customer thread>` over pasting long raw URLs. Include the raw URL only when the label would hide information the user needs to inspect, or when Slack/link formatting is not accepted by the target tool.

Slack renders previews natively, so include user-usable links in the message body rather than as a separate `link` field the way iMessage needs. For multiple links, put each on its own bullet with a descriptive label.
