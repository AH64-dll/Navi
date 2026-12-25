---
patterns:
  - name: rates
    path: ^/reservation/rateListMenu\.mi
    expect: ["Select a Room", "STAY DATES"]
  - name: find-hotels
    path: ^/search/findHotels\.mi
    expect: ["Results"]
---
## One hotel's rates
`/reservation/availabilitySearch.mi?propertyCode=<code>&fromDate=<MM/DD/YYYY>&toDate=<MM/DD/YYYY>&adults=<n>&children=<n>&rooms=<n>`
- `propertyCode`: the 5-letter code at the start of the hotel page slug, `/en-us/hotels/<code>-<hotel-name>/overview/` (lower case there, upper case here).
- Dates: `MM/DD/YYYY`.
- Lands on `/reservation/rateListMenu.mi`: hotel name, address, phone, "STAY DATES (<n> NIGHT)", "ROOMS & GUESTS", "SPECIAL RATES", then "Select a Room and Rate".

## City search
`/search/findHotels.mi?searchType=InCity&destinationAddress.destination=<City, ST>&fromDate=<MM/DD/YYYY>&toDate=<MM/DD/YYYY>&roomCount=<n>&guestCount=<n>`
- Add `useRewardsPoints=true` for points prices.
- Shows "<n> Results" and hotel cards with a nightly price.

## Reviews
`/en-us/hotels/<code>-<hotel-name>/reviews/`.
