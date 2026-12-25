---
patterns:
  - name: search
    path: ^/s\?
    expect: ["How are Featured results ranked", "restaurants match", "restaurants available"]
  - name: venue
    path: ^/r/[^/?]+
    expect: ["Make a reservation"]
  - name: seating-options
    path: ^/booking/seating-options\?
    expect: ["Available seating options"]
  - name: help-article
    path: ^/s/article/
    expect: ["Diner Help"]
---
## Search
`/s?dateTime=<YYYY-MM-DD>T<HH>%3A<MM>%3A00&covers=<n>&term=<text>&metroId=<id>&sortBy=<sort>&priceBandIds[]=<id>&neighborhoodIds[]=<id>&contextualSearchPromptIds[]=<CUISINE>`
- `dateTime`: local time, 24-hour, URL-encoded colons.
- `covers`: party size, 1–20.
- `term`: free text. With a city in it (`<cuisine> <city>`), the site adds `metroId`, `latitude`, `longitude`. Without a city or `metroId`, the IP metro is used.
- `metroId`: number; copy it from a URL the site made.
- `sortBy`: `web_conversion` (Featured, default), `rating` (Highest Rated), `newest_arrivals` (Newest).
- `priceBandIds[]`: `2` = "$30 and under", `3` = "$31 to $50", `4` = "$50 and over". Repeat for more than one.
- `neighborhoodIds[]`: numeric id; the site adds it to the URL when a neighborhood filter is set. Do not guess ids.
- `contextualSearchPromptIds[]`: cuisine/occasion chip in upper case (for example `<CUISINE>`).
- Page: not in the URL. Use link "Go to the next page".

## Venue
`/r/<slug>?dateTime=<YYYY-MM-DD>T<HH>%3A<MM>%3A00&covers=<n>`
- `slug` comes from result links "View <venue> restaurant details".

## Booking step
`/booking/seating-options?...&dateTime=...&partySize=<n>&rid=<id>...` — made by the site after a slot click.

## Help (host `help.opentable.com`)
`/s/?language=en_US`, article "How do I cancel or modify a reservation?" at `/s/article/How-do-I-view-change-or-cancel-a-reservation?language=en_US`.

## Signed-in only
`/user/dining-dashboard` — redirects to `/authenticate/start` when signed out.
