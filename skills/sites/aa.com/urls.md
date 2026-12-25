---
patterns:
  - name: flight-results
    path: ^/booking/choose-flights/
    expect: ["Choose flights"]
  - name: flight-status
    path: ^/travelInformation/flights/status/detail
    expect: ["Scheduled"]
  - name: flight-status-form
    path: ^/travelInformation/flights/status/?$
    expect: ["Flight status"]
---
## One-way results
`/booking/search?locale=en_US&pax=<n>&adult=<n>&type=OneWay&searchType=Revenue&cabin=&carriers=ALL&slices=[{"orig":"<FROM>","origNearby":false,"dest":"<TO>","destNearby":false,"date":"<YYYY-MM-DD>"}]`
- `orig`/`dest`: airport codes. `pax` and `adult`: the number of adults.
- The result address is `/booking/choose-flights/1?sid=<id>`; the `sid` is per session and cannot be built.
- Round-trip parameters were not verified.

## Flight status
- `/travelInformation/flights/status`: heading "Flight status", tabs "Flight number" and "Cities", a "Date" list of nearby days.
- `/travelInformation/flights/status/detail?search=AA|<flight number>|<YYYY>,<MM>,<DD>&ref=search`: one flight on one day.
