---
host: target.com
sites: [target.com]
summary: "Retail search with price sort and filters in the URL, product pages, store stock, cart, returns."
---
Use for: products by query, sorted or filtered by price; product pages; store stock; cart; returns.

## Top workflows
- Search: `/s?searchTerm=<query>`. Add only if the task asks: `&sortBy=<PriceLow|PriceHigh|RatingHigh|bestselling|newest>`, `&minPrice=<n>&maxPrice=<n>`. The sort applies on load; sponsored cards can still sit first.

## Watch for
- The Sort dialog radios do not apply the sort; use `sortBy` in the URL.

Prefer URLs over the Sort and Filter dialogs.
