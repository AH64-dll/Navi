---
host: resy.com
sites: [resy.com]
summary: "Restaurant search with date, time and seats in the URL; slot buttons on result cards and venue pages."
capabilities: []
---
Use for: restaurant slots by city, date, time and seats; one venue's slots by name.

## Top workflows
- Slots, many venues: `/cities/<city-slug>/search?date=<YYYY-MM-DD>&seats=<n>&time=<HHMM>&query=<query>`. One read gives slot buttons for 20 venues.
- Slots, one venue: `/cities/<city-slug>/venues/<venue-slug>?date=<YYYY-MM-DD>&seats=<n>`. All slots for that day.

## Judging results
- Slot buttons read "<time> <seating>". No slots: "Sorry, we don't currently have any tables available for <n>." and a "Notify" button.

Prefer URLs over the pickers.
