# Sending limits and delivery delays

## First-time recipients

Agent Mail allows 50 first-time recipients in a rolling 24 hours and 150 in a rolling 7 days. Distinct recipients across To, CC and BCC count together; address changes share the same budget. The user's own addresses and trusted senders who wrote first are exempt. New To, CC or Reply-To participants count even in a reply; appearing in someone else's email headers does not establish an exemption. Email permissions still apply.

A first-time-recipient limit rejects the send; it does not queue it for automatic retry. Keep any draft and report the tool's actual retry time in the user's timezone. Offer to continue then. If the user asks to send from their own connected inbox instead, resolve that change of sending account with them through main; do not send through another account automatically. A weekly limit may require waiting longer than tomorrow. Retry only when due and authorized; do not split recipients or relabel a new message as a reply to bypass the limit.

## Delivery volume

Outbound limits are 100 recipient deliveries per rolling minute and 500 per rolling hour, including To/CC/BCC. Inbound limits are 100 messages/minute and 500/hour, plus 20/minute and 100/hour per envelope sender, all rolling. Previous aliases share budgets. These are delivery limits, not evidence of SMTP rejection or malicious traffic.

`message.inbound.rate_limited` and `message.outbound.rate_limited` notifications give the limiting scope, threshold, window, earliest retry time and queued state. Inbound notices name the first affected envelope sender as untrusted metadata, not authenticated identity. Notices coalesce to one per direction per mailbox per UTC hour; one notice can represent multiple senders or submissions. Neither an exhaustive traffic report nor guaranteed completion time can be inferred.

Excess delivery volume stays queued and retries automatically; this differs from first-time-recipient rejection above. Do not duplicate submissions or loop tools to bypass limits. For outbound work, check `tools agent-mail status` for the scheduled time or cancel queued work the user no longer wants. These tools cannot inspect or cancel delayed inbound receipts. When relevant, explain that sending is paused by the mailbox's volume limit.

Attribute an inbound burst to the reported sender only for `scope=envelope_sender`. A mailbox-wide limit means overall congestion; the sender is merely among those affected. A burst alone does not authorize blocking a sender, deleting mail or treating promotions as adversarial.
