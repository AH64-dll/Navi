---
host: booking.com
sites: [booking.com]
summary: "Hotel and stay search with filters and price sort in the URL, room prices, cancellation help."
capabilities: [native-tool:hotels]
---
Use for: hotels and stays by city and dates, filtered or sorted by price; room prices; cancellation help.

## Top workflows
- Search: `/searchresults.html?dest_id=<id>&dest_type=city&checkin=<YYYY-MM-DD>&checkout=<YYYY-MM-DD>&group_adults=<N>&no_rooms=<N>&order=price&nflt=<filters>`. Get `<id>` from `/city/<cc>/<city-slug>.html`: the "<N> stars" links carry `dest_id=<id>`.

## Watch for
- `ss=<city>` without `dest_id` shows "0 properties are available in and around this destination" and drops the dates.

Prefer URLs over the search form, date picker and filters.
