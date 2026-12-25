# Gmail
Gmail-specific composing guidance. The cross-channel rules in `SKILL.md` apply. This file covers the Gmail tooling and the draft-as-object hand-back.

## Main agent: delegate the work

User-authored Gmail work is delegated work. Main owns the conversation boundary: apply Acknowledgments, delegate the work, and decide whether the Gmail mutation itself is the visible closeout. The task agent owns recipient/thread/fact/style grounding and applies the representation protocol when judging send versus hand back. Gmail tool help owns exact Gmail mechanics.

## Ground recipient, style, and account

Ground who the recipient is, how the user writes to them, and which account to send from before drafting:

- `tools gmail search --query "from:me to:<recipient>"` and `tools gmail list-recent` surface prior threads and sent mail - the best signal for the relationship and the user's voice with this person.
- `tools gmail list-accounts` for the sender account. This is the channel where the wrong account is most costly, so pick by recipient and context (a work contact from the work account, a personal one from the personal account), not by which account is default.
- `tools gmail list-send-as` is the only source of valid `from` alias values.

## Hand back as a draft object

When review is required, create a Gmail draft and send that draft after approval.

`tools gmail create-draft` returns a `permalink` that opens the draft directly in the right account (it pins the account via an `authuser` query param, so it works regardless of how many Google accounts the user has or their sign-in order). Surface that link in the hand-back as a tappable extra, alongside the draft content - include the text inline too, since not everyone can open the link from where they're reading.
