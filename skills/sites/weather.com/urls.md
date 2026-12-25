---
patterns:
  - name: today
    path: ^/[a-z]{2}/.+/today/?(\?.*)?$
    expect: ["Today's Outlook", "trouble finding your page"]
  - name: hourly
    path: ^/[a-z]{2}/.+/hourbyhour(/day-[0-9]+)?/?(\?.*)?$
    expect: ["Hourly Forecast", "trouble finding your page"]
  - name: tenday
    path: ^/[a-z]{2}/.+/tenday/?(\?.*)?$
    expect: ["Daily Forecast", "trouble finding your page"]
---
## By coordinates (best entry)
`/weather/<today|hourbyhour|tenday>/l/<lat>,<lon>`
- Redirects to the place page below; works outside the US (lands on the nearest locality).

## Units
`?unit=m` (°C) or `?unit=e` (°F) on any page; kept through the redirect and saved in a cookie for later pages.

## Place pages
- US city: `/us/<state name>/city/<city>/<page>`; slugs are lowercase, full state name with hyphens. Prefer the coordinates redirect.
- Other places: `/<cc>/<area>/locality/<place>/<page>`.
- `<page>`: `today`, `hourbyhour`, `tenday`, `radar`, `allergy`, `air-quality`, `cold-flu`.
- One day of hourly: `/hourbyhour/day-<n>`; `day-1` = today, `day-2` = tomorrow. Each 10-day row links to its `day-<n>`.
- Monthly: `/weather/monthly/l/<location_id>`; the id is a hash, so take the link "Monthly".

## 10-day rows
One link per day: "<Today|Tonight|<Wd> <DD>> <condition> <precip>% <temp>° <temp>°"; the lower number is the low. 15 days.
