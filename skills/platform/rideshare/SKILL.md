---
name: rideshare
description: "Request rides. Common services include Uber, Lyft, but this applies to any rideshare service worldwide (Bolt, Grab, Ola, Curb, Cabify, regional equivalents). Covers entry points (destination known, both endpoints, minimal info), pickup/dest/ride-type selection, surge pricing handling, and driver-info handoff. This flow uses the browser."
---

# Rideshare

Uber, Lyft, etc. This skill covers rideshare flow only; lease handling and browser-driving mechanics live in the neighbor browser skills.

## Entry points

- "Get me an Uber to the airport" — destination known
- "I need a ride from [A] to [B]" — both endpoints known
- "Call me a Lyft" — minimal info, need to figure out destination

## Flow

Not every step applies — skip what's already resolved from the user's request or context.

1. Navigate to the rideshare app/site.
2. Set pickup location. If not specified, check the user's current location from context/memory. Confirm the pickup spot.
3. Set destination.
4. Screenshot the ride options: ride type (standard, XL, comfort, etc.), price, estimated arrival time. Let the user pick.
5. If surge pricing is active, flag it explicitly — "Prices are 1.5x right now, want to wait or go ahead?"
6. Confirm the ride request.
7. Once matched, capture the driver info: name, car make/model/color, license plate, ETA.
8. If the app provides a pickup PIN, capture it.

**REQUIRED**: Your final user-facing confirmation message MUST include every detail you captured — driver name, car description, license plate, ETA, and pickup PIN (when available). List them verbatim, not summarized. A message like "UberX confirmed, $28" is insufficient; the user needs the operational details to find their car.

## Common pitfalls

- Rideshare apps are heavily optimized for native mobile — the web versions may be limited or different
- Surge pricing can change between screenshot and confirmation — note the price shown
- Payment method selection — the user may have multiple saved methods, confirm which one
- Scheduled rides (for later) vs immediate rides — clarify if the user says "tomorrow morning"
- Airport pickups may have specific pickup zones — check if the app shows this
