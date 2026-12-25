---
patterns:
  - name: marketplace-search
    path: ^/marketplace/[^/]+/search
    expect: ["Marketplace"]
  - name: marketplace-item
    path: ^/marketplace/item/[0-9]+
    expect: ["Message", "Seller", "Listed"]
  - name: business-suite
    path: ^/latest/
    expect: ["Meta Business Suite", "Business Suite"]
---
## Marketplace
- Search: `/marketplace/<city>/search?query=<words>`. `<city>`: slug such as `sanfrancisco`, or a numeric location id from a Marketplace link.
- Category in a city: `/marketplace/<city>/search?category_id=<id>`; named categories also at `/marketplace/category/<name>` (for example `free`, `propertyrentals`).
- Search with no city: `/marketplace/category/search?query=<words>`.
- Listing: `/marketplace/item/<id>/`.
- Signed in: `/marketplace/you/selling` (own listings), `/marketplace/create`.

## Meta Business Suite
Host `business.facebook.com`. Sections take `asset_id=<page-id>` (and often `business_id=<id>`):
- `/latest/home`, `/latest/inbox`, `/latest/insights`, `/latest/content_calendar`, `/latest/monetization`.
- Posts: `/latest/posts/published_posts`, `/latest/posts/active_stories`.
- New reel: `/latest/reels_composer`.
- Ads: `/latest/ad_center/ads_summary`.
