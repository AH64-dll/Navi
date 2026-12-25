---
host: zillow.com
sites: [zillow.com]
summary: "Homes for sale and rent, recently sold, with price, beds and sort in the URL, listing details."
---
Use for: homes for sale or rent and recently sold, by price, beds and sort; listing details.

## Top workflows
- For sale: `/<city>-<st>/?searchQueryState=<URL-encoded JSON>` with `{"filterState":{"price":{"max":<n>},"beds":{"min":<n>},"sort":{"value":"<pricea|priced|days|size>"}}}` (price low, price high, newest, square feet).

## Judging results
- The results list shows about 9 cards at a time and scrolls apart from the page; page scroll does not load more cards.

Prefer URLs over the filter popovers.
