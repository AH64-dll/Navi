---
host: southwest.com
sites: [southwest.com]
summary: "Airline flight search through a prefilled booking form, fare classes, low fare calendar, cancel, change, bag fees."
---
Use for: Southwest fares by route and date, fare classes, low fare calendar; cancel, change and bag fees.

## Top workflows
- Search form: `/air/booking/?originationAirportCode=<CODE>&destinationAirportCode=<CODE>&departureDate=<YYYY-MM-DD>&returnDate=<YYYY-MM-DD>&tripType=<oneway|roundtrip>` prefills airports and dates but does not search; submit the form.

## Watch for
- Results URLs (`/air/booking/select-depart?...`) fail with "Sorry, we found some errors..." when opened directly, even as exact copies.
