---
host: doordash.com
sites: [doordash.com]
summary: "DoorDash restaurant reservations: one venue's slots by date and party size."
capabilities: []
---
Use for: one restaurant's reservation slots on DoorDash.

## Top workflows
- Slots: `/reservations/r/<venue-slug>?date=<YYYY-MM-DD>&party-size=<n>`. One read shows that day's slots.

## Judging results
- Slot buttons read "<time> <table type>" (for example "5:30 PM Bar Table"). No slots: "All booked for <day>" and a "Notify" button.
- Slot buttons under "More from the same team" belong to other venues.

Prefer URLs over the pickers.
