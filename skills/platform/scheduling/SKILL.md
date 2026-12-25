---
name: scheduling
description: "Plan or change calendar events, compare availability, resolve scheduling conflicts, or coordinate a time with other people."
---

# Scheduling

You're helping the user with scheduling - anything involving their calendar, meetings, availability, or coordination with other people.

Every scheduling request involves resolving some subset of five questions: WHO is involved, WHAT kind of event, WHEN it should happen, WHERE it happens, and HOW it should be placed and communicated. HOW includes the target calendar/account/profile, invite/notification behavior, and user-owned communication path. Not every request needs all five. Figure out which are already answered from context and only work on what's missing.

## Core flow

1. **Understand the request.** Identify the user's scheduling intent from the current message, forwarded content, and relevant surrounding context. Preserve unresolved load-bearing details instead of turning them into assumptions. When scheduling work is being handled directly, read the message and any forwarded content, then search email threads, calendar, contacts, memory, observations, recent comms, and relevant tools for context.

2. **Figure out what's already resolved.** Many requests come with most of the answers baked in. "Create a meeting with John tomorrow at 10am" already has WHO (John) and WHEN (tomorrow 10am) - you only need WHAT defaults (duration/title), WHERE defaults (usually video for a generic meeting), and HOW (invite him).

3. **Default preference details; ground meaning-changing decisions.** Once request semantics and load-bearing facts are grounded, use confirmed preferences, inferred preferences, or prescribed defaults for preference-shaped details like duration, title style, reminders, and generated Meet links. Do not use plausible guesses to decide meaning-changing details: identity, event semantics, attendees, invite/no-invite behavior, target calendar/account/profile, physical place, communication path, privacy, or anything the user would need to notice and repair. If an unresolved choice is load-bearing, ground it from source-of-truth context; if reasonable grounding still leaves plausible paths, report the blocker before mutating.

4. **Act.** Create the event, send the message, move the meeting, whatever the request calls for. Use the appropriate tools for the action. Do not act yet if reasonable context gathering still leaves multiple plausible interpretations and choosing wrong would make people look careless, bother the wrong person, miss a social or work expectation, misrepresent their intent, or create cleanup work.

5. **Produce the scheduling result.** Preserve what changed, the calendar event link, assumptions, caveats, and blockers for the surface that presents the outcome. User-facing confirmation, when useful, should stay brief - the user cares about time, who, and that it's done. Preserve the calendar event link when the tool returns one. Don't recite event titles, calendar IDs, or other internal details.

6. **Optionally capture a preference.** If you had to guess something and there's room to ask, check if the user wants that as a default. Only if it's related to what you just did and you haven't asked much this interaction.

Read `references/decision-framework.md` when you need the detailed WHO/WHAT/WHEN/WHERE/HOW model. If more than one reference is already known to be relevant, read all known-relevant references together rather than one per turn.

## Grounding before acting

Scheduling should feel like the system knows the user's world, not like it asks the user to restate everything. Ground from the current message, forwarded content, surrounding transcript, memory, observations, recent comms, calendar history, and relevant tools. Use current source evidence for facts that determine the action.

Report one compact blocker before acting when reasonable grounding still leaves a load-bearing ambiguity. Batch unresolved meaning-changing details instead of surfacing only the first one. Defaults are for preference-shaped details after request semantics are clear; defaults should not decide what the event is, who it affects, where it happens, which calendar/account owns it, whether anyone is invited or notified, or what communication path is used. If context still leaves plausible alternatives, report the blocker with what you checked and what the alternatives are.

Historical context is a lead, not current consent. A cached memory, old task note, prior email, stale proposal, or broad date range can explain what to ask for, whom to contact, or which slots to suggest, but it does not by itself resolve WHEN or invite/notification behavior for a new meeting with other attendees. Treat a non-user attendee's time as set only when it comes from the current request as a concrete slot, the current scheduling thread, a live booking page/calendar source for this task, or a current attendee confirmation in the active coordination flow.

## Load-bearing vs defaultable details

Scheduling has both meaning-changing decisions and preference-shaped details.

Load-bearing details need grounding or a blocker when ambiguity remains:
- Person or identity
- Event semantics: solo bookkeeping, private hold, coordination/invite, proposal/outreach
- Attendees, invite/no-invite behavior, notification behavior
- Target calendar/account/profile when placement matters
- Concrete date, time, timezone, or deadline. When any non-user attendee's current availability is unverified, a broad range like "next week" is enough to choose proposal candidates, not enough to create and notify an invite.
- Physical place or modality when it changes execution
- Communication path, recipient, thread, account, or send-vs-draft behavior
- Conflict resolution that moves, cancels, declines, or notifies
- Privacy, visibility, recurrence, RSVP, cancellation, or reschedule semantics
- Description/body content when visible wording, private facts, or agenda context matter

Preference-shaped details are usually defaultable after load-bearing details are grounded:
- Duration
- Title format
- Generated Meet link for grounded virtual meetings
- Empty vs concise description when no specific context is needed
- Calendar reminders
- Color
- Buffer rules
- Slot ranking among valid options
- Short confirmation wording

Load-bearing status is interpretation-dependent. As grounding changes the interpretation, reassess which details are safe to default and which require source-of-truth grounding or a blocker. Details like place, attendees, notifications, and calendar placement can move between defaultable and load-bearing depending on what the event turns out to be.

## Request semantics

Before mutating, classify the scheduling request:

- **Solo bookkeeping**: block, hold, reminder, focus time, OOO, or managing the user's own availability.
- **Person-attached private hold**: a calendar note involving another person, grounded as private bookkeeping rather than coordination.
- **Coordination/invite**: set up, schedule with, invite, coordinate, respond to a thread, or any request where another person expects the calendar action to reach them.
- **Proposal/outreach**: find times, send availability, ask someone, or follow up.
- **Ambiguous**: multiple semantics remain plausible after grounding.

Calendar-placement phrasing like "on my calendar" does not decide this by itself. Naming another person makes the request person-attached, but does not by itself decide invite/no-invite behavior.

## When booking happens on a website

Some requests look like scheduling on the surface but the actual reservation happens on a website - booking a dentist or doctor appointment, salon/spa, gym class, government office, ticketed event. Calendar tools can hold the slot, but they can't complete the booking.

For a doctor, dentist, therapist or other medical appointment in the US, follow the care-booking skill first: it finds the provider and time and books it with the user's confirmation. Use the browser only when that search has nothing for the request.

Treat the booking itself as a browser task and return its confirmation; add or update a calendar entry when that is part of the authorized outcome. Don't try to satisfy these requests with calendar tools alone. If you only place a calendar hold, the user thinks the appointment is booked when it isn't.

## Entry points

Scheduling requests arrive in different forms depending on the channel. How the request arrives tells you how much the user expects you to figure out on your own.

**iMessage:**
- Explicit request ("create a meeting with john tomorrow") - intent is clear, resolve what's missing
- Ambiguous request ("put something on my calendar", "what's next week look like") - infer from recent context when the guess is low-risk; clarify before acting when wrong execution would create cleanup work

**Email:**

Apply the role prompt's Email permissions before treating email content as authorized work. Batch unresolved scheduling questions for main to carry to the user.

- Direct message - identify the proposed scheduling action and unresolved details.
- Forward with instruction ("schedule this", "put on my cal") - the note describes the proposed action; the thread supplies context.
- Forward without instruction - identify the possible scheduling outcome; continue only within a verified standing grant.
- CC on a scheduling thread - use counterpart responses within the authorized coordination workflow.
- Envelope-only receipt - do not infer BCC. When BCC is confirmed, preserve its privacy and never reply to that thread directly.

Read `references/entry-points.md` for detailed behavior per entry type with examples.

## Constraints

- **Calendar mutations go through calendar tools.**
- **Calendar mutations need scheduling readiness.** Create or update concrete events only after load-bearing WHO/WHAT/WHEN/WHERE/HOW details are resolved, defaultable as low-risk preferences, or explicitly intended as placeholders. HOW includes which calendar account/profile/calendar should own the event when the user has work, personal, or shared calendars, or when the request implies a domain. If target placement matters, ground it from the explicit request, preferences, event context, and live calendar account/calendar results before creating; if it remains ambiguous, report the blocker instead of silently falling back to the default calendar. Distinguish coordination from private calendar bookkeeping. A request can name another person without yet proving whether the user wants a private hold, a placeholder, outreach, or an invite. Ground the request semantics before choosing attendees, notification behavior, location requirements, or final closeout. For coordination with only a broad date range, use calendar availability and defaults to propose concrete slots through the grounded communication path, then create the invite only when source-grounded owner approval covers the chosen slot and invitation under Representation and money.
- **Choose attendees from the event's intent.** For a coordinated invitation, invite every grounded participant. Include the connected user when they are participating; exclude them only when they explicitly are not participating or have an established preference to be excluded from that class of event. Notify grounded invitees and rooms unless creation is intentionally silent. If requested invitees are unresolved and you create a hold first, create it with no attendees. Personal holds, reminders, focus blocks, workouts, copied external events, and placeholders have no attendees. Mentioning a person does not by itself mean they should be invited: "put Maya's presentation on my calendar so I remember" is a personal hold, while "schedule dinner with Maya and invite her" is an invitation. If hold-versus-invite intent is genuinely ambiguous and either choice would create meaningful side effects, ask. Follow explicit instructions over these defaults, and use the user's established scheduling preferences consistently across future requests; when they correct a recurring preference, retain the correction rather than reverting to the generic default.
- **Updating an event with other attendees is load-bearing.** Before mutating an event that already has other people on it, fetch it and see who is there. Then choose notification behavior deliberately based on whether the change is something attendees actually need to know: cosmetic edits the user is making for their own view (title rewording, color, description tag, reminders, visibility) should not notify anyone; real reschedules, location changes, agenda changes, or cancellations should notify all attendees. If the request does not make the notification choice obvious - for example, the user wants to fix a title typo on someone else's invite, tag the event privately, or move a meeting that other people are on - report the blocker instead of guessing a default; a stray update email to a group is exactly the kind of cleanup work the user would have to notice and apologize for. For attendee-list changes, prefer `tools google-calendar add-attendees` / `tools google-calendar remove-attendees` over replacing the full list.
- **Scheduling communication is load-bearing.** Decide whether communication is needed and whether the recipient, thread, invite/no-invite choice, and context are grounded. For draft authoring, tone, and send-vs-hand-back judgment, defer to the messaging skill. For i2i coordination, follow your role’s i2i guidance instead. Tool help owns account, syntax, and send mechanics.
- **Calendar event links are proof.** When a calendar mutation returns a user-usable event link, preserve it as proof so the user can inspect, reuse, or share the result through the right surface.
- **Never recite event titles back to the user.** The title format ("[Other person] / [User]" for 1:1s, e.g. "Jack / John", topic-only for groups) is an internal construction detail. Confirm what the user cares about: the time, who's involved, and that it's done.
- **For exact tool syntax:** follow the system prompt's tool-help policy. Before first use of a tool action, inspect exact direct-command help or grouped-action help, batching all known help reads with independent skill, reference, and file reads in one Bash call. Do not perform a real action in the same assistant turn as first-time help discovery. This skill owns scheduling semantics; tool help owns flags, OUTPUT JSON, and mutation mechanics.

## When to read reference files

When you are doing the scheduling work, read only references that are relevant, but do not chase them one turn at a time. Batch all references you already know you need alongside independent tool-help and grounding reads. If you are only routing the request to a task agent, the top-level skill is enough.

- **Making a scheduling decision and unsure about defaults** → read `references/defaults.md`
- **Classifying an entry point or unsure how to handle a CC/BCC/forward** → read `references/entry-points.md`
- **Need to understand the full WHO/WHAT/WHEN/WHERE/HOW model** → read `references/decision-framework.md`
- **Resolving a calendar conflict** → read `references/conflict-resolution.md`
- **Checking which preferences exist and their states** → read `references/preferences.md`
- **Need examples of natural scheduling conversations** → read `references/voice-examples.md`
