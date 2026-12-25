---
patterns:
  - name: rentals
    path: ^/[a-z0-9-]+-[a-z]{2}/rentals/
    expect: ["Rental Listings", "rentals available"]
  - name: sold
    path: ^/[a-z0-9-]+-[a-z]{2}/sold/
    expect: ["Recently Sold Homes"]
  - name: for-sale
    path: ^/[a-z0-9-]+-[a-z]{2}/([0-9]+_p/)?(\?|$)
    expect: ["Real Estate & Homes For Sale"]
  - name: home-details
    path: ^/homedetails/[^/]+/[0-9]+_zpid/
    expect: ["Zestimate"]
  - name: building
    path: ^/apartments/[^/]+/[^/]+/[^/]+/
    expect: ["Available units"]
---
## For sale
`/<city>-<st>/` (lower case, hyphens; `<st>` = 2-letter state). Page `<n>`: `/<city>-<st>/<n>_p/` (link "Next page").
Filters: `?searchQueryState=<URL-encoded JSON>` with `{"filterState":{...}}`:
- `price`: `{"min":<n>,"max":<n>}` (dollars). Button shows "$<a>K-$<b>K" or "Up to $<b>K".
- `beds`: `{"min":<n>}`; `baths`: `{"min":<n>}`. Button "<n>+ bd, <n>+ ba".
- `sort`: `{"value":"<v>"}` — `pricea` (Price Low to High), `priced` (Price High to Low), `days` (Newest), `size` (Square Feet).

## Rentals
`/<city>-<st>/rentals/`. With filters, `filterState` must hold all of `{"fr":{"value":true},"fsba":{"value":false},"fsbo":{"value":false},"nc":{"value":false},"cmsn":{"value":false},"auc":{"value":false},"fore":{"value":false}}` plus `"mp":{"max":<n>}` (monthly rent), `"beds":{"min":<n>}`, `"sort":{"value":"paymenta"}` (Payment Low to High).

## Sold
`/<city>-<st>/sold/`.

## Home details
`/homedetails/<address-slug>/<zpid>_zpid/` (card link). Price, beds, baths, "Zestimate®", "Built in <YYYY>", "$<n>/mo HOA", "<n> days on Zillow", "MLS#: <id>".

## Apartment building
`/apartments/<city>-<st>/<name-slug>/<id>/` (many rental cards link here).
