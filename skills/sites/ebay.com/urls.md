---
patterns:
  - name: search
    path: ^/sch/i\.html\?
    expect: ["results for"]
  - name: item
    path: ^/itm/
    expect: ["Shipping, returns, and payments", "Item specifics", "Condition:"]
  - name: returns-info
    path: ^/returns/
    expect: ["Returns Made Simple"]
---
## Search
`/sch/i.html?_nkw=<query>&_sop=<n>&_udlo=<min>&_udhi=<max>&LH_BIN=1&LH_ItemCondition=<code>&_pgn=<n>`
- `_nkw`: free text; spaces as `+`.
- `_sop`: `12` Best Match, `1` Time: ending soonest, `10` Time: newly listed, `15` Price + Shipping: lowest first, `16` highest first, `7` Distance: nearest first.
- `_udlo` / `_udhi`: price min / max in dollars.
- Format: `LH_BIN=1` Buy It Now (link "Buy It Now selected"), `LH_Auction=1` Auction.
- `LH_ItemCondition`: `1000` New, `1500` Open box, `2000` Certified - Refurbished, `2500` Seller refurbished, `3000` Used, `7000` For parts or not working.
- `LH_FS=1` free shipping; `LH_FAST=1` fast delivery.
- Item aspects use their name: `Brand=<Brand>` (copy other aspect names from a filter link href).
- `_pgn`: page number ("Page <n>" in the pager).
- `LH_Sold=1&LH_Complete=1`: sold items.

## Item
`/itm/<item id>`; cut the long query string from result links.

## Cart
"Add to cart" > "Proceed" goes to `cart.payments.ebay.com/?item=iid%3A<item id>%2Cqty%3A1`. Expect "Order summary", "Item (<n>)", "Subtotal", "Go to checkout".

## Help
`https://pages.ebay.com/returns/` ("Returns Made Simple", "How It Works") loads signed out.
