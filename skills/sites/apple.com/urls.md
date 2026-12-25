---
patterns:
  - name: search
    path: ^/us/search/
    expect: ["results found"]
  - name: shop-category
    path: ^/shop/[a-z-]+/accessories/
    expect: ["Sort By", "Filter by"]
  - name: shop-product
    path: ^/shop/product/
    expect: ["Add to Bag", "Overview"]
  - name: shop-bag
    path: ^/shop/bag
    expect: ["Review your bag."]
  - name: buy-mac
    path: ^/shop/buy-mac/
    expect: ["Model. Choose your size."]
  - name: compare
    path: ^/(iphone|mac)/compare/
    expect: ["Compare iPhone models", "Compare Mac models"]
  - name: retail-store
    path: ^/retail/[a-z0-9]+/?$
    expect: ["Store Hours", "Address"]
  - name: retail-storelist
    path: ^/retail/storelist/
    expect: ["Apple Retail Stores, United States"]
  - name: returns
    path: ^/shop/help/returns_refund
    expect: ["Returns & Refunds"]
  - name: order-lookup
    path: ^/shop/signIn/orders
    expect: ["Find your order."]
  - name: not-found
    path: ^/shop/404
    expect: ["can’t be found"]
---
## Search
`/us/search/<query>?tab=<tab>`; spaces as `-`.
- `tab`: `explore`, `accessories`, `support`, `retail` ("Find a Store").
- `tab=retail` with `<zip>` or `<city>`: store cards with address, phone and link `/retail/<store-slug>`.

## Shop category
`/shop/<line>/accessories/<category>/<filters>?s=<sort>&page=<n>` (`<line>`: `iphone`, `mac`, ...; category slugs are links on `/shop/<line>/accessories`).
- `s`: `priceLH`, `priceHL`, `newest`; none = "Featured".
- Filters ("Compatibility", "Brand") are lowercase dashed slugs of the checkbox labels, several joined with `-`: `/<model-slug>-<brand-slug>`.

## Product and bag
`/shop/product/<part-number>/<slug>`; the part number includes `/a`, the slug is optional, cut `?fnode=...`. Bag: `/shop/bag`.

## Mac buy
`/shop/buy-mac/<family>` (`macbook-air`, `macbook-pro`): size radios show "Buy from $<price>".
One configuration: `/shop/buy-mac/<family>/<size>-inch-<color>-<chip-slug>-<memory>-memory-<storage>-storage`, chip slug `<chip>-chip-<n>-core-cpu-<n>-core-gpu`; memory and storage like `<n>gb`, `<n>tb`.

## Compare
`/iphone/compare/?modelList=<slug>,<slug>,<slug>`: lowercase dashed names.
`/mac/compare/?modelList=<Slug>,<Slug>,<Slug>`: case-sensitive mixed-case slugs (`MacBook-<Line>-<Chip>[-<size>]`); copy them from the URL after one dropdown change.

## Stores and help
Store: `/retail/<store-slug>/` has address, phone and a 7-day "Store Hours" table in one read. All stores: `/retail/storelist/`. Returns: `/shop/help/returns_refund`. Orders: `secure.store.apple.com/shop/order/list` redirects to the lookup form.
