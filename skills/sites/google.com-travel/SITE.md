---
host: google.com
sites: [google.com/travel]
summary: "Google Flights search by plain-language URL: stops, cabin class, passengers, flexible dates."
capabilities: [native-tool:flights]
---
Use for: flight fares by route, date, stops, cabin class and passengers.
These notes cover Google Flights only, not Google Hotels (`/travel/hotels`).

## Top workflows
- Search: `/travel/flights?q=<words>`, words in this order: `[One way] [nonstop] [business class] [<N> adults] flights from <FROM> to <TO> on <Month D YYYY> [through <Month D YYYY>]`. Words left out stay Round trip, Any stops, Economy, 1 adult.

## Judging results
- An empty "Round trip" form means the words did not parse.
- The "Cheapest from $<N>" tab gives the lowest fare but does not reorder the list.

Prefer URLs over the forms.
