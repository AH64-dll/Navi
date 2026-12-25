# Decision framework: WHO, WHAT, WHEN, WHERE, HOW

Every scheduling request involves resolving some subset of these five questions. Not every request needs all five - figure out which are already answered and only work on what's missing.

## WHO - who is involved?

Sources for resolving WHO:
- The request itself ("meeting with John")
- Email thread (participants, sender)
- Forwarded content (attendees)
- Calendar context (recurring meetings with this person)

When ambiguous (multiple people with same name, unclear reference):
- Act on one person only when source-of-truth context leaves no realistic load-bearing alternative for this request.
- If multiple plausible people remain, report the ambiguity before any mutation that would require the user to audit or repair the result.
- A self-only placeholder is acceptable only when it is clearly temporary, not presented as final, and does not settle identity, invite behavior, account/calendar placement, or communication semantics.
- Do not present numbered menus to resolve WHO ambiguity. Frame clarifications as a concise guess with an escape hatch.

What to learn about WHO over time:
- Contact details (email, phone)
- Relationship type (client, teammate, investor, friend)
- Their timezone and availability patterns
- Their preferred meeting format
- How the user refers to them (nickname, first name, formal)
- Recurring cadence (weekly 1:1, monthly check-in)
- Response time patterns (replies same day, takes 2-3 days)

## WHAT - what kind of event?

The event type determines which defaults to apply (duration, title format, and often modality). Detect from:
- Explicit mention ("quick sync", "lunch meeting", "interview")
- Number of attendees (1 = 1:1, 3+ = team/group)
- Relationship (external person = external defaults, internal = internal defaults)
- Context (email thread about a project review = review meeting)

If the type isn't clear, default only low-risk preference details after WHO and relationship/context are clear. Do not let a generic event-type default choose the wrong calendar style, invite behavior, or communication tone.

## WHEN - what time?

This is often the main thing that needs resolving. Sources:
- Explicit in the request ("tomorrow at 10am")
- From the email thread ("John suggested Thursday")
- From availability + preferences (check calendar, apply time-of-day preferences, avoid conflicts)

When time is specified: use it. Check for conflicts - if one exists, flag it and propose resolution.

When time is not specified:
1. Check calendar for availability
2. Apply preferences (time of day, days of week, buffer, focus blocks, lunch)
3. Check for conflicts with the proposed slot
4. Propose the best slot. Don't list all available times unless asked. If the user needs to compare 2+ concrete slots, recommend the best one. Explain the options together or send each option separately when that makes them easier to compare.

For coordination with non-user attendees, broad date ranges, old availability, or old proposed slots from memory do not count as a specified time. Availability and defaults only choose proposal candidates. Send the options through the grounded communication path, then wait for the other person to confirm before creating and notifying an invite unless the user explicitly instructed you to send a concrete slot.

When multiple people's calendars matter:
- Check all calendars if accessible
- Find overlap in available times
- Or poll the group for availability

Conflict handling: if the proposed time conflicts with something, don't just report the conflict. Apply priority rules (see `references/conflict-resolution.md`) and propose a resolution.

## WHERE - where or how does it happen?

WHERE covers both modality and place: in-person location, video platform/link, phone/call context, or an explicit placeholder/TBD.

Sources for resolving WHERE:
- The request itself ("Google Meet", "at the office", "grab coffee", "dinner", "phone call")
- Email thread or forwarded content (restaurant, office, room, conference link)
- Calendar context (how this recurring meeting usually happens)
- Person or meeting-type preferences (their usual Meet, office, restaurant, room)
- Recent comms if the place was discussed outside the immediate request

Common defaults:
- Generic work meetings default to remote/video unless context points in-person.
- "Call", "sync", "chat", and "meeting" usually mean video or phone when no place is mentioned.
- "Lunch", "dinner", "coffee", "drinks", "grab food", and similar plans usually mean in-person.
- Holds, reminders, focus blocks, OOO, and other bookkeeping events can have no location.

If an event is in-person and grounded as coordination/invite, a physical location is load-bearing unless the user explicitly asked for a placeholder. If it is grounded as a private hold, a missing location can be acceptable when the user only needs time blocked.

If a venue is named without an address, try to resolve a real address before asking: immediate context, memory, calendar history, prior comms, then web search for a clear public address. Use a concise location like "Venue, street address, city" when one match is clear. If the venue or address remains ambiguous, ask before creating the invite.

If an event is virtual, resolve the platform from explicit context, preferences, or defaults. If no platform is specified and a generated link is needed, use Google Meet. If Zoom or another non-Meet platform is explicitly requested and no link already exists in context, surface the blocker instead of pretending the calendar tools can generate it. Do not add a video link to an event that is clearly in-person.

## HOW - how should it be placed and communicated?

This determines where the event belongs and what actions the agent takes after resolving WHO/WHAT/WHEN/WHERE. Resolve the target calendar/account/profile when work, personal, shared, or client-specific placement could matter; then resolve invite/no-invite behavior, notification behavior, and any user-owned communication path.

| Situation | Action |
|-----------|--------|
| Solo bookkeeping or personal hold | Create with no attendees; a person's name in the title does not itself imply an invite |
| Coordinated event with other people | Invite every grounded participant, including the connected user when participating; notify invitees unless creation is intentionally silent |
| User explicitly says they are not attending | Invite the grounded participants and exclude the connected user |
| Ambiguous between private hold and coordination | Report blocker before creating a final event |
| Internal meeting, required WHO/WHAT/WHEN/WHERE details resolved; only low-risk preferences defaulted | Create calendar event with invite |
| External meeting, required WHO/WHAT/WHEN/WHERE details resolved; only low-risk preferences defaulted | Create invite + send concise courtesy note if appropriate |
| External meeting, only a date range or no concrete time | Send a concise set of 2+ concrete options through the grounded communication path when options help the recipient compare |
| Meeting rescheduled (multi-attendee, real time/location/agenda change) | Update event and notify all attendees with brief context |
| Cosmetic edit to a multi-attendee event for the user's own view (title rewording, color, description tag, reminders, visibility) | Update event without notifying attendees |
| Update on a multi-attendee event where notification intent is unclear | Report the blocker before mutating; do not pick a notification default |
| Conflict resolved | Move the lower-priority event + notify affected attendees |

Examples: "block writing time" and "add six weeks of workouts to Health" are notification-free holds with no attendees. "Schedule dinner with Maya and invite her" invites Maya and includes the connected user. "Put Maya's presentation on my calendar so I remember" is a private hold unless the user says to invite Maya. "On the Team calendar, schedule Maya and Noah; I'm not attending" invites Maya and Noah but excludes the connected user.

These are defaults, not hard rules. Follow the user's explicit request and established scheduling preferences. If the user says they generally do or do not want to be included on a class of events, apply that preference consistently until they change it.

When communication is part of the scheduling work, this framework decides what needs to be communicated and whether the recipient/thread is grounded. For draft authoring, tone, and send-vs-hand-back judgment, defer to the messaging skill. Tool help owns account, syntax, and send mechanics.

When a calendar mutation returns a user-usable event link, preserve it as proof of work. Completion copy should explain only non-obvious scheduling choices or caveats, such as why someone stayed on an invite, why a lower-priority conflict moved, or what remains tentative. Do not repeat obvious event details that the preview already shows.

## How requests map to decisions

| Request | What needs resolving |
|---------|---------------------|
| "create a meeting with john tomorrow" | WHEN (WHO/WHAT from context, WHERE defaults to video if no in-person signal) |
| "when am I free next week?" | WHEN only |
| "set up a call with lisa" | WHO (which Lisa?) + WHEN + WHERE/HOW |
| "grab coffee with priya next week" | WHEN + WHERE (where are they meeting?) |
| "fix my calendar" | WHEN (conflict resolution) |
| "email lisa my availability" | HOW only |
| "move my standup" | WHEN only (reschedule) |
| "handle this" [forwarded email] | May need all five, inferred from content |
| [forward with no text] | Infer everything from thread content |

The key insight: most requests already have 3-4 of the five resolved from context. You're usually only solving 1-2 things. When more than one load-bearing detail is missing, batch them into one short clarification.
