---
patterns:
  - name: search
    path: ^/s\?
    expect: ["Filters Menu", "results"]
  - name: item
    path: ^/p/
    expect: ["Add to cart", "About this item"]
  - name: cart
    path: ^/cart
    expect: ["Order summary", "Cart"]
  - name: store-locator
    path: ^/store-locator/find-stores
    expect: ["Find a store"]
  - name: store
    path: ^/sl/
    expect: ["Store Hours"]
  - name: returns
    path: ^/returns
    expect: ["Target Return Policy"]
  - name: help-returns
    path: ^/help/articles/returns-exchanges/
    expect: ["Returns & Exchanges"]
---
## Search
`/s?searchTerm=<query>&sortBy=<sort>&minPrice=<n>&maxPrice=<n>&facetedValue=<code>&Nao=<offset>`
- `searchTerm`: free text; spaces as `+`.
- `sortBy`: `PriceLow`, `PriceHigh`, `RatingHigh` ("Average ratings"), `bestselling`, `newest`, `Featured`, `relevance`.
- `minPrice`, `maxPrice`: whole dollars. A chip "$<min> – $<max>" shows above the results.
- `facetedValue`: opaque code per filter value (brand, "Under $5", type). Copy it from a "Popular filters" link href; do not guess codes.
- `Nao`: result offset, 24 per page (`Nao=24` = page 2).
- The site adds `newSearch=false&moveTo=product-list-grid`; harmless.

## Item
`/p/-/A-<tcin>` works; links look like `/p/<slug>/-/A-<tcin>`. `<tcin>` is the number after `A-`.

## Cart
`/cart`.

## Stores
`/store-locator/find-stores/<zip>`; store page `/sl/<city-slug>/<store-id>`.

## Returns and orders
`/returns` = policy summary. `/help/articles/returns-exchanges/returns` = return FAQ. `/orders` redirects to "Sign in or create account" when signed out.
