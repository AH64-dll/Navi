---
patterns:
  - name: search
    path: ^/cities/[^/]+/search\?
    expect: ["restaurants near", "venues", "No results for"]
  - name: venue
    path: ^/cities/[^/]+/venues/[^/?]+
    expect: ["Get Directions"]
  - name: help
    path: ^/about-and-help
    expect: ["About & Help"]
---
## Search (slots for many venues, or one venue by name)
`/cities/<city-slug>/search?date=<YYYY-MM-DD>&seats=<n>&time=<HHMM>&query=<query>&facet=<facet>:<value>`
- `city-slug`: lower case, hyphens, state code at end (`<city>-<st>`).
- `date`: ISO date.
- `seats`: party size.
- `time`: 24-hour, no colon (`1900` = 7:00 PM). Each card shows up to 4 slot buttons near this time; for other times change `time`. For another day change `date`.
- `query`: free text (cuisine, dish or restaurant name), URL-encoded.
- `facet=cuisine:<Cuisine>`: title case, in place of `query`.
- `facet=table_area:<Indoor|Outdoor>`: seating filter; works with `query`.

## Venue (one venue's slots and facts)
`/cities/<city-slug>/venues/<venue-slug>?date=<YYYY-MM-DD>&seats=<n>` — slug from the card heading link.
- Shows "Guests", "Date" and "Time" (default "All Day") controls, then slot buttons for the whole day, grouped by service ("Dinner").
- No slots: "Sorry, we don't currently have any tables available for <n>." and "Notify for <service>".
- Also "Need to Know" (policies), "About <venue>", address, "Get Directions".

## Cancel or modify
`/about-and-help` has FAQ "Can I cancel my reservation?". Signed in: `/account/reservations-and-notify` (redirects to `/` when signed out).
