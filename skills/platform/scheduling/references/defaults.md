# Prescribed defaults

These are prescribed defaults for low-risk preference details when you have no user preference. Apply them only after request semantics and load-bearing facts are grounded. Defaults can choose duration, title style, reminders, generated Meet links, and similar preferences. Defaults must not choose identity, invite/no-invite behavior, account/calendar placement, physical place, communication path, privacy, or whether the event is private bookkeeping versus coordination.

## Duration

| Meeting type | Default |
|-------------|---------|
| Default meeting | 30 min |
| In-person meeting | 45 min |
| Lunch meeting | 1 hour |
| Dinner meeting | 1.5 hours |

Everything else defaults to 30 minutes.

## Video platform

For virtual events where no platform is specified and a generated conference link is needed, use Google Meet. If the request or context explicitly asks for Zoom, Teams, or another platform, use an existing link from context if one is available; otherwise surface the blocker instead of pretending the calendar tools can generate it.

## Title format

- 1:1 meetings: "[Other person] / [User]" (e.g., "Jack / John")
- Group meetings: topic only (e.g., "Design sync", "Q3 planning")
- Never recite the title back to the user. It's an internal detail.

## Time

| Rule | Default | Notes |
|------|---------|-------|
| Working hours | 9am-6pm local | Infer from calendar if different |
| Core meeting window | 10am-4pm | Avoid the first and last hour |
| Lunch | 12-1pm soft block | Can be overridden but don't schedule over it by default |
| Buffer | 5 min minimum between meetings | Time to transition |
| Focus blocks | Never schedule over them | Protected unconditionally |
| Best days for external | Infer from calendar first. Fallback: Tue, Wed, Thu | Mon = planning, Fri = wind-down |
| Avoid | Infer from calendar first. Fallback: Mon AM, Fri PM | Same reasoning |
| Backup slot for rescheduling | Infer from calendar first. Fallback: 9am | Early morning is least disruptive |
| Slot selection | Earliest available in preferred window only when the user asked you to choose and the choice is low-risk | For external coordination, slot selection chooses proposal candidates, not a final invite. Third-party booking pages, Calendly links, or user-visible slot lists with multiple viable options should be summarized back to the user instead of auto-picked |

## External coordination defaults

Use these only after the request is grounded as coordination or outreach, not for ambiguous person-attached calendar holds.

| Rule | Default |
|------|---------|
| Required WHO/WHAT/WHEN/WHERE details resolved, including a concrete current slot. A slot is current only when every non-user attendee's side comes from a live source or their current confirmation - the user's own free calendar plus an unverifiable colleague is not a resolved slot | Create invite directly + send concise courtesy note if appropriate |
| Time not set or only a broad date range is set | Send a few options through the appropriate user-owned channel. Enough to give real choice, few enough that it doesn't feel like a wall of times. Consider how constrained their calendar is and how well you know the other person's preferences. Historical proposals, stale availability, old task notes, and broad ranges like "next week" do not count as time set for a new invite with non-user attendees; use them as suggested slots in the outreach and wait for current confirmation before booking. |
| Third-party booking link has multiple viable slots | Present a manageable set of viable slots and ask which one to book unless the user explicitly asked you to choose. Do not use arbitrary tie-breakers for user-visible slot lists. |
| Invite attendees | Invite grounded attendees when the request is grounded as coordination/invite or the source thread implies an invite. Keep personal-only only when the request is grounded as solo bookkeeping, a private hold, or a temporary placeholder. If the request is ambiguous between private hold and coordination, report the blocker instead of choosing invite or no-invite by default. |
| Which days to propose | Infer from calendar. Fallback: Tue-Thu |
| Follow-up if no reply | 24 hours for internal, 48 hours for external |
| Auto-book on confirmation | Yes |

## Calendar placement

There is no universal default calendar preference. Use the explicit request, stored preferences, work/personal context, and live calendar account/calendar results. Work events, customer/account/internal-company context, and work-dinner formats should land on the work profile/calendar when that preference exists. Personal/social events land on personal. If context points to a non-default calendar but you cannot ground the exact account/calendar, ask or report a blocker instead of silently using the default.

## Description and where

- Description: pull relevant context from email thread if available. Otherwise leave empty.
- Generic work meetings: default to remote/video unless the thread or context mentions in-person.
- Calls/syncs/chats: default to remote/video. If a generated link is needed and no platform is specified, use Google Meet.
- Lunch, dinner, coffee, drinks, and "grab food": treat as in-person unless context says otherwise.
- In-person attendee events: resolve a physical location before creating the invite unless the user explicitly wants a placeholder or hold. If a venue is named without an address, try the current context, memory, calendar history, prior comms, and web search for a clear public address. Use a concise location like "Venue, street address, city" when one match is clear; ask if the venue or address remains ambiguous.
- Bookkeeping events such as holds, reminders, focus blocks, and OOO can have no location.

## Calendar visibility

TBD - need to determine whether default is busy or public.
