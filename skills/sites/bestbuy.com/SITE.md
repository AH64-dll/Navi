---
host: bestbuy.com
sites: [bestbuy.com]
summary: "Electronics search with sort, brand and price filters in the URL, product specs and reviews, store pickup stock, cart."
---
Use for: electronics by query, sorted or filtered by price and brand; specs and reviews; store pickup stock; cart.

## Top workflows
- Search: `/site/searchpage.jsp?st=<query>&sp=<Price-Low-To-High|Price-High-To-Low|Customer-Rating|Best-Selling|New-Arrivals>&qp=currentprice_facet%3DPrice~<min>+to+<max>`. Add sort and price only when the task asks.
- Stores: `/site/store-locator` lists stores near a city or ZIP typed in its search box. One store's page (address, hours): `stores.bestbuy.com/<store number>`.

## Judging results
- The first read can show cards without prices, or "See price in cart" and "Unavailable". Prices appear on the second read.

Prefer URLs over the filter panel.
