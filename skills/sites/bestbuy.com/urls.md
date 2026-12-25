---
patterns:
  - name: search
    path: ^/site/searchpage\.jsp\?
    expect: ["search results"]
  - name: reviews
    path: ^/product/.+/reviews
    expect: ["Customer Ratings & Reviews"]
  - name: item
    path: ^/product/[^/]+/[A-Z0-9]+(/sku/[0-9]+)?($|\?)
    expect: ["Add to cart", "SKU:"]
  - name: cart
    path: ^/cart
    expect: ["Your Cart"]
  - name: store-locator
    path: ^/site/store-locator
    expect: ["Stores Near"]
  - name: guest-order
    path: ^/profile/ss/guestorderlookup
    expect: ["Find a Guest Order"]
  - name: return-policy
    path: ^/site/help-topics/return-exchange-policy/
    expect: ["Returns and Exchanges"]
---
## Search
`/site/searchpage.jsp?st=<query>&sp=<sort>&qp=<filters>`
- `st`: free text; spaces as `+`.
- `sp`: `Best-Selling`, `Best-Discount`, `Price-Low-To-High`, `Price-High-To-Low`, `Customer-Rating`, `New-Arrivals`. No `sp` = "Best Match". The site may drop `sp` from the URL; the "Sort by:" combobox still shows it.
- `qp`: filters joined by `%5E` (`^`). Each is `<facet>%3D<Label>~<value>`:
  - brand: `brand_facet%3DBrand~<Brand>`; the value must match the filter label exactly, including "™" (a wrong value gives "No results found").
  - custom price: `currentprice_facet%3DPrice~<min>+to+<max>` (whole dollars).
  - price band: `currentprice_facet%3DPrice~%24<min>+-+%24<max>` (band label, e.g. `$<min> - $<max>`).
- The site adds `id=pcat17071`; harmless.

## Item
`/product/<slug>/<id>/sku/<sku>`. `/site/<sku>.p?skuId=<sku>` redirects to `/product/<slug>/<id>`.

## Reviews
`/product/<slug>/<id>/sku/<sku>/reviews`. Star and sort filters do not change the URL.

## Cart
`/cart`.

## Stores and help
`/site/store-locator` ("Stores Near <zip>", preset from IP). Guest order lookup: `/profile/ss/guestorderlookup`. Return policy: `/site/help-topics/return-exchange-policy/pcmcat260800050014.c?id=pcmcat260800050014`.
