---
host: weather.com
sites: [weather.com]
summary: "Weather by location: today, hourly and 10-day forecasts, location picker, units."
capabilities: [native-tool:weather]
---
Use for: today, hourly and 10-day forecasts for a place, in °F or °C.

## Top workflows
- Forecast: `/weather/<today|hourbyhour|tenday>/l/<lat>,<lon>?unit=<e|m>` (`e` = °F, `m` = °C; redirects to the place page).

Prefer URLs over the location search and units menu.
