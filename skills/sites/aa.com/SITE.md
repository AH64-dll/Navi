---
host: aa.com
sites: [aa.com]
summary: "American Airlines one-way flight results and flight status by URL."
---
Use for: American Airlines one-way flight results; the status of one flight.

## Top workflows
- One-way results: `/booking/search?locale=en_US&pax=<n>&adult=<n>&type=OneWay&searchType=Revenue&cabin=&carriers=ALL&slices=[{"orig":"<FROM>","origNearby":false,"dest":"<TO>","destNearby":false,"date":"<YYYY-MM-DD>"}]`. It redirects to `/booking/choose-flights/1?sid=<id>`.
- Flight status: `/travelInformation/flights/status/detail?search=AA|<flight number>|<YYYY>,<MM>,<DD>&ref=search`.

## Judging results
- The heading "Choose flights" shows before the flight rows; the rows can take 20+ seconds more.
- Flight rows read "<FROM> <time> <TO> <time> <duration> Nonstop", then one fare per cabin.
- Status pages read "Flight <n> / <date>", a status such as "Arrived at gate", and "Scheduled : <time>" for each airport.

Prefer URLs over the home form.
