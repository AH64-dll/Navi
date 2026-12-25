# Scheduling preferences

Every preference the agent tracks for scheduling. Each has a value, a confidence state, and a scope.

## Preference states

| State | What it means | What to do |
|-------|--------------|------------|
| Unknown | No data | Use prescribed defaults only for low-risk preference details; ground or report blockers for load-bearing choices |
| Inferred | Observed but never confirmed | Follow the role prompt's inferred-preference rule. Preserve the distinction between inference and confirmation. |
| Confirmed | User explicitly stated | Apply within authorized work and the preference's scope. Revisit conflicting requirements. |
| Conflicting | New data contradicts existing | Surface it to the user |

## Preference scoping

Preferences can be scoped. More specific scopes override general ones:
- **Global** - applies to all meetings ("always use Meet")
- **Per-person** - applies with a specific person ("phone with the design team")
- **Per-meeting-type** - applies to a type ("60 min for externals")
- **Per-context** - applies in a situation ("in-person for lunch meetings")

## WHO preferences

| Preference | What it captures |
|-----------|-----------------|
| Contact disambiguation | Which "Lisa" they usually mean in context |
| Contact details | Emails, relationship, company |
| Relationship type | Client, teammate, investor, friend - affects tone, priority, defaults |
| Naming conventions | How the user refers to this person |
| Person's timezone | For scheduling across time zones |
| Person's availability patterns | "Lisa prefers mornings" |
| Person's response time | "Lisa replies same day" - affects follow-up timing |
| Person's preferred format | "John prefers phone calls" |
| Recurring cadence | "Lisa every 3 weeks" - enables overdue detection |

## WHAT preferences

| Preference | What it captures | Default |
|-----------|-----------------|---------|
| Title format (1:1) | How to name 1:1 events | "Person / User" |
| Title format (group) | How to name group events | Topic only |
| Duration by type | How long each meeting type runs | See defaults.md |
| Description style | What to put in the event description | Context from email thread |
| Invite behavior | Always invite vs sometimes personal-only | Invite only when coordination/invite semantics and attendee identity are grounded; keep personal-only only when private-hold or solo-bookkeeping semantics are grounded |

## WHERE preferences

| Preference | What it captures | Default |
|-----------|-----------------|---------|
| Modality preference | Remote vs in-person vs phone for a person, meeting type, or context | Remote/video for generic work meetings |
| Video platform | Meet, Zoom, Teams, etc. | Google Meet for generated links |
| Physical location preference | Specific offices, rooms, restaurants, neighborhoods, or venue patterns | Ask or infer from context |
| Venue specificity | Whether the user expects a full address, venue name, room, or TBD hold | Context-dependent |

## WHEN preferences

| Preference | What it captures | Default |
|-----------|-----------------|---------|
| Working hours | When the user's day starts and ends | 9am-6pm |
| Time of day preference | Morning vs afternoon for meetings | 10am-4pm core |
| Buffer between meetings | Gap needed between back-to-back calls | 5 min |
| Focus time blocks | Protected no-meeting times | Never schedule over |
| Lunch block | When lunch is and how protected it is | 12-1pm soft block |
| Day patterns | Which days for which meeting types | Infer from calendar |
| Backup time slot | Where to put rescheduled meetings | Infer, else 9am |
| Slot selection | How to pick from available times | Earliest in window |
| How far in advance | This week vs next week vs further | Context-dependent |
| Conflict priority | Which meetings win when they overlap | External > internal |
| Moveable meetings | Which types can be moved | Standups, syncs, retros |
| Fixed meetings | Which types can't be moved | Client, board, interviews |
| Manager 1:1 priority | Where manager meetings rank | No default - ask |
| Auto-resolve threshold | When to fix conflicts without asking | Ask first, earn autonomy |

## HOW preferences

| Preference | What it captures | Default |
|-----------|-----------------|---------|
| External outreach method | Email options vs direct invite | Context-dependent |
| Number of time options | How many slots to propose | Context-dependent; use 2+ concrete options when comparison helps, not a fixed cap |
| Follow-up timing | How long to wait before nudging | 24hr int, 48hr ext |
| Auto-book on confirmation | Book when they pick a time | Yes |
| Courtesy follow-up | Send "scheduled, see you then" | Yes |
| Outreach sensitivity | Whether to ask before outreach for certain relationships or contexts | Context-dependent |
| How to propose times | Suggest best vs list options | Suggest best |

## META preferences

| Preference | What it captures | Default |
|-----------|-----------------|---------|
| Forward semantics | What a wordless forward means | Explicit standing grant |
| CC behavior | What CC means | Explicit standing grant |
| BCC behavior | What confirmed BCC means | Explicit standing grant |
| Ack verbosity | How much detail in confirmations | Scales with trust |

## Lifecycle

Every preference progresses: unknown → inferred → confirmed.

You learn preferences by observing what the user does and asking small related questions after completing tasks. The system prompt's preference collection framework (not this skill) governs when and how to ask.

## Autonomy grants

Automatic forward, CC and BCC handling follows the role prompt's Email permissions. Verify the explicit standing grant against user evidence; repeated approvals of individual actions do not establish one. Conflict auto-resolution follows Earned trust.

See [Entry points](entry-points.md) for email routing and [Conflict resolution](conflict-resolution.md) for calendar changes.
