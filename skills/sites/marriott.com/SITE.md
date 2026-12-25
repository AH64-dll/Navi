---
host: marriott.com
sites: [marriott.com]
summary: "Marriott hotel rates by property code and dates; city hotel search with prices."
capabilities: []
---
Use for: one hotel's room rates for given dates and guests; Marriott hotels in a city with nightly prices.

## Top workflows
- One hotel: `/reservation/availabilitySearch.mi?propertyCode=<code>&fromDate=<MM/DD/YYYY>&toDate=<MM/DD/YYYY>&adults=<n>&children=<n>&rooms=<n>`.
- City: `/search/findHotels.mi?searchType=InCity&destinationAddress.destination=<City, ST>&fromDate=<MM/DD/YYYY>&toDate=<MM/DD/YYYY>&roomCount=<n>&guestCount=<n>`.

## Judging results
- The hotel search redirects to `/reservation/rateListMenu.mi` with no parameters. Check "STAY DATES" and "<n> Room, <n> Guests" on the page.
- City search shows "0 Results" until the list loads.

Prefer URLs over the search form.
