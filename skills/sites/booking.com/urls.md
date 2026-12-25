---
patterns:
  - name: search-results
    path: ^/searchresults(\.[a-z-]+)?\.html\?
    expect: ["properties found", "properties are available"]
  - name: city
    path: ^/city/[a-z]{2}/[^/]+\.html
    expect: ["Search hotels in"]
  - name: hotel
    path: ^/hotel/[a-z]{2}/[^/]+\.html
    expect: ["Availability", "Guest reviews"]
  - name: help-faqs
    path: ^/help/faqs_list/
    expect: ["More help"]
  - name: booking-lookup
    path: ^/help/confirmation_pin_auth
    expect: ["Enter booking details"]
---
## Search results
`/searchresults.html?dest_id=<id>&dest_type=city&checkin=<YYYY-MM-DD>&checkout=<YYYY-MM-DD>&group_adults=<N>&no_rooms=<N>&group_children=<N>&order=price&nflt=<filters>`
- `dest_id`: needed. With only `ss=<city>` the page shows "0 properties are available in and around this destination" and the dates reset. `ss` is not needed when `dest_id` is set.
- Get `dest_id` in one call: `/city/<cc>/<city-slug>.html` (slug = lowercase words joined by `-`). The links "5 stars", "4 stars", ... have `dest_id=<id>&dest_type=city` in the href. A UI search URL also shows it.
- `order=price`: "Sorted by: Price (lowest first)".
- `nflt`: filters joined by `%3B` (`;`), each `<key>%3D<value>`. Verified: `review_score=80` (Very Good: 8+; also 60/70/90), `fc=2` (Free cancellation), `ht_id=204` (Hotels), `mealplan=1` (Breakfast included), `class=<1-5>` (stars). The heading lists them under "Applied filters".
- Drop UI tracking parameters (`label`, `aid`, `ac_meta`, `srpvid`, ...).
- Cards: "Price $<N>" is for all nights and guests shown under it ("<N> nights, <N> adults").

## Property page
`/hotel/<cc>/<slug>.html?checkin=<YYYY-MM-DD>&checkout=<YYYY-MM-DD>&group_adults=<N>&no_rooms=<N>`
- `<slug>` is in the result card href; drop the rest of its query.

## Help (signed out)
- `secure.booking.com/help/faqs_list/31/cancellations`: heading "Cancellations", "More help".
- `secure.booking.com/help/confirmation_pin_auth`: heading "Enter booking details"; textbox "Confirmation number".
