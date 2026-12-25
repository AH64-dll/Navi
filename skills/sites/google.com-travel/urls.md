---
patterns:
  - name: flights-query
    path: ^/travel/flights\?q=
    expect: ["Search results"]
  - name: flights-results
    path: ^/travel/flights/search\?tfs=
    expect: ["Search results"]
---
## Google Flights
`/travel/flights?q=<words>`; Google parses plain English and fills the form. Write dates in words (`December 19 2026`).
- Words in order: `[One way] [nonstop] [business class] [<N> adults] flights from <FROM> to <TO> on <Month D YYYY> [through <Month D YYYY>]`. Keep `from <FROM> to <TO>` in that order.
- `<TO>`/`<FROM>`: airport code or city.
- Filters set by words: `nonstop` → button "Nonstop, Stops, Selected"; `business class` → combobox "Change seating class. Business"; `<N> adults` → "<N> passengers".
- Language and currency follow the browser locale: add `&hl=en&curr=USD` (any ISO currency). English words in `q` parse in any `hl`.
- Lands on: "Search results". An empty "Round trip" form means the words did not parse.
After sort or a click the URL becomes `/travel/flights/search?tfs=<opaque>`; do not edit `tfs` by hand.
