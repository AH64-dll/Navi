---
host: opentable.com
sites: [opentable.com]
summary: "Restaurant search with date, time, party size and filters in the URL; slot chips on result cards."
capabilities: [native-tool:opentable]
---
Use for: restaurants by city, cuisine or name with open slots for a date, time and party size.

## Top workflows
- Search: `/s?dateTime=<YYYY-MM-DD>T<HH>%3A<MM>%3A00&covers=<n>&term=<cuisine or name> <city>&sortBy=<web_conversion|rating>` (a city in `term` sets the metro). Slot chips are on the result cards.

Prefer URLs over the date, time and party pickers.
