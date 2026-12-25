---
patterns:
  - name: search
    path: ^/us/en/search/\?
    expect: ["items for", "Showing results for"]
  - name: product
    path: ^/us/en/p/
    expect: ["How to get it", "Add to bag"]
  - name: bag
    path: ^/us/en/shoppingcart/
    expect: ["Shopping bag"]
  - name: returns
    path: ^/us/en/customer-service/returns-claims/
    expect: ["Return policy"]
  - name: track-info
    path: ^/us/en/customer-service/track-manage-order/
    expect: ["Track and manage your order"]
  - name: order-lookup
    path: ^/us/en/purchases/lookup/
    expect: ["Order number or booking ID"]
  - name: stores
    path: ^/us/en/stores/(\?|$)
    expect: ["Find an IKEA location near you"]
  - name: store
    path: ^/us/en/stores/[a-z-]+/
    expect: ["Opening hours", "Address"]
---
All paths sit under the market prefix `/us/en/`.

## Search
`/us/en/search/?q=<query>&sort=<sort>&filters=<filters>&page=<n>`
- `q`: free text, or an article number (`<nnnnnnnn>` or `<nnn.nnn.nn>`) for one exact result.
- `sort`: `PRICE_LOW_TO_HIGH`, `PRICE_HIGH_TO_LOW`, `RATING`, `NAME_ASCENDING`, `MOST_POPULAR`, `WIDTH`. No `sort` = best match.
- `filters`: `<facet>%3A<value>`; several values of one facet joined by `%7C`, several facets by `%2C`.
  - Price: `f-price-buckets%3APRICE_<min cents>_<max cents>`. Bucket bounds come from the "Price" button and change per query (seen: `PRICE_0_4999`, `PRICE_5000_10000`).
  - Color: `f-colors%3A<code>`. Codes stay the same across queries: White 10156, Black 10139, Beige 10003, Brown 10019, Gray 10028, Green 10033.
  - Stock at the selected store: `f-availability%3AAVAILABLE_IN_STORE`. The store is not in the URL; it is the store in the header.
- `page=<n>`: shows the first 24×<n> results.

## Product
`/us/en/p/<slug>-<8 digits>/`. The slug does not matter: `/us/en/p/-<8 digits>/` redirects to the full URL. A missing or unknown number redirects to `/us/en/cat/products-products/`.

## Stores
List of all US locations: `/us/en/stores/`. One store (hours, address): `/us/en/stores/<city-slug>/` (lowercase, hyphens); an unknown slug redirects to the list.

## Bag and help
Bag: `/us/en/shoppingcart/`. Returns: `/us/en/customer-service/returns-claims/`. Order tracking info: `/us/en/customer-service/track-manage-order/`; lookup form: `/us/en/purchases/lookup/`.
