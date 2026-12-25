# Handoff

How to hand a draft back to the user. iMessage is the primary surface.

## Default shape (iMessage)

Keep the chrome around the draft lean. Two iMessages:

1. **The draft, standalone.** No quotes, no "here's a draft:" preamble - nothing to strip before pasting. The user long-presses, copies, pastes.
2. **A short second bubble: any thread context they need, plus a light check** - "Look good?" The close is a natural check, not a fixed menu of verbs; the user replies however they would and you read their intent. Name the channel here when it isn't obvious ("Sending Mom on iMessage like usual - look good?"), and when the situation has a real alternative, name it in plain language ("...or want me to push it to Friday?").

When the draft lives in a platform object (a Gmail draft), still put the draft text in this hand-back so the user can read and approve it inline - not everyone can open the link.

## Agent chat (editable fields)

When the conversation is happening in the Instinct app chat and `tools app_chat draft` is available, that's the best hand-back surface there: it renders the draft as an editable field the user tweaks in place and copies cleanly, and their edits ride their next message back to you. Prefer it over pasting the draft into a plain `app_chat send` message. Pass `before` when revising existing text so the user sees a diff, and call it once per part for a multi-part deliverable (e.g. a Subject field and a Body field). If the tool isn't in your current tool help, the user isn't on that surface - fall back to the normal per-channel hand-back above.

## Deeplinks

When you hand back a single draft, you can include a **tappable deeplink** that opens the conversation with the draft pre-filled. These work directly in iMessage (tappable, and the text pre-fills). The exact format is per-channel:

- **WhatsApp**: use `tools links whatsapp --recipient '+<E.164>' --message-stdin`. It owns recipient normalization, exact UTF-8 encoding, length checks, and the branded preview; never hand-build a `wa.me` query string. Omit the recipient to open WhatsApp's contact chooser with the message prefilled.
- **Gmail**: the `permalink` the draft tool returns - see `gmail.md`.

**DMs only**: group chats have no stable deeplink, so fall back to plain copy-paste text for groups.

**Starting a new group**: when the user asks you to start, make, or create a group chat with people, use `tools links group-chat` with each person's number. It returns a link that opens Messages with everyone, you included, and the first message filled in; the user taps send. Never text the other people yourself to start a group.


## Multiple drafts

Choose a review surface from the user's workflow. Keep copy-ready replies intact when reviewing them in conversation. When a collection needs an authored document, use the Files workflow for representation and destination; preserve an explicitly requested or established document workflow.

