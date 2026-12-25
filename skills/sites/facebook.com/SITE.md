---
host: facebook.com
sites: [facebook.com]
summary: "Facebook Marketplace search and listings by URL; Meta Business Suite pages."
capabilities: [signin:optional]
---
Use for: Marketplace listings by city, query or category; one listing; a Page's posts and insights in Meta Business Suite.

## Top workflows
- Marketplace search: `/marketplace/<city>/search?query=<words>`.
- Listing: `/marketplace/item/<id>/`.
- Business Suite: `https://business.facebook.com/latest/<section>?asset_id=<page-id>` (see urls.md).

## Judging results
- `<city>` is a Facebook slug (`sanfrancisco`) or a numeric location id from a Marketplace link.

Prefer URLs over the Marketplace filters.
