---
name: restaurant-booking
description: "Reserve restaurant tables. Common sites include OpenTable, Resy, but this applies to any restaurant reservation service (Tock, TheFork, Yelp Reservations, restaurant direct sites, regional equivalents). Covers entry points (party + date given, open-ended search, named restaurant, forwarded link), availability search and slot presentation, and contact-info handling."
---

# Restaurant booking

OpenTable, Resy, etc. This skill covers restaurant-booking flow only; lease handling and browser-driving mechanics live in the neighbor browser skills.

## Entry points

- "Book a table for 4 on Saturday" — party size and date given
- "Find me a restaurant for dinner tonight" — need to search
- "Book [specific restaurant]" — find availability
- Forwarded restaurant link — go directly there; for an opentable.com link, run `find` with the restaurant's name instead of opening the page

## Flow

When OpenTable reports the daily booking limit, or the user accepts a next-day check after hitting it, follow [Daily booking limit and next-day checks](references/opentable.md#daily-booking-limit-and-next-day-checks).

Not every step applies — skip what's already resolved from the user's request or context.

0. For a named restaurant, or a finalist from recommendations, run `tools reservations opentable find` first unless the user asked for another booking site. When it returns the restaurant, follow [the OpenTable route](references/opentable.md) for availability, terms, booking and upcoming reservations, and for changing or cancelling them, and skip the browser steps below, including when a slot needs a card: the route books it with a Link card or sends the slot's booking link. When it finds nothing, continue here. Every message that relays OpenTable availability, a booking, a change or a cancellation to the user names OpenTable, short follow-ups included (for example: "Changed on OpenTable: 8pm for 3"); OpenTable requires this of its partners.
1. If the user has a site preference, use it. For a named restaurant without a site preference, find its actual reservation surface and preserve that restaurant; if guidance predicts a block, try once and ask before switching booking platforms unless the user already approved a verified alternative. Do not infer that a restaurant is on Resy, OpenTable, or its own booking system from brand familiarity — verify the booking relationship before offering that route. For an open-ended category request, use guidance and task fit to choose the reservation surface most likely to work rather than defaulting to a familiar brand.
2. Search with available filters (date, time, party size). Use the `restaurant-recommendations` skill for open-ended restaurant discovery, quality comparison, and cuisine or neighborhood fit; use booking sites/browser to complete the reservation once the user has a candidate or needs live booking slots. Infer what you can from context.
3. Present available slots using the Files workflow when a visual comparison helps.
4. If no availability, suggest alternatives: different time, day, or similar restaurant.
5. Fill contact info from vault/memory or ask.
6. Report confirmation — include the confirmation number, restaurant name, date, time, and party size so the user has everything in one message.

## Option Presentation

- Open-ended restaurant search: "Find me a restaurant for dinner tonight." Use `restaurant-recommendations` for the recommendation layer with the best inferred date, time, party size, location, and cuisine preferences, then verify live booking slots on the relevant reservation surface. Run `tools reservations opentable find` for each finalist, take live slots from its `availability` for those on OpenTable, and book them through [the OpenTable route](references/opentable.md), so a suggestion the user accepts is booked the same way as a named restaurant. The shortlist can say which OpenTable finalists have tables, but list specific slots for one restaurant at a time unless the user explicitly asks for more, as the route says. Present 3-5 good choices with restaurant name, cuisine, neighborhood, quality signal, available times (for OpenTable finalists, whether they have tables), and a direct verified restaurant or booking link for each finalist. Apply Files design judgment to useful photos, maps, and comparisons. Resolve any restaurant or time choice left open by the request.
- Search-page routing: Prefer the site's homepage search controls or visible filters over invented results URLs. If a direct or guessed results URL fails, return to the homepage/search form, run the search through the UI, then summarize the visible options before booking.
- Refinement: If the user rejects the first set ("something French instead", "earlier", "not that expensive"), apply the filter, present the updated options, and ask again. Do not silently swap to a new restaurant and book it.
- Exact restaurant and time: "Book Quince for 2 at 7 PM Saturday" can proceed straight to the restaurant's availability. Check the live slot and terms against the request. Resolve an uncovered time or commitment before booking. Terms that add no charge beyond what the user approved are covered.
- Known access risk: Keep the hedge short and specific to the chosen surface: “Marea books through Tock. It sometimes blocks me, but I’ll try it.” If it blocks and a verified restaurant/booking link exists, send the link. If no useful link or alternative booking surface was verified, proactively check the restaurant's official site and search results for one other legitimate booking route. Report the verified route and ask before booking there, or say you checked and found none. Do not guess that Resy or the restaurant's direct site accepts reservations.

## Pitfalls

- Booking sites usually display the search date without its weekday, so a wrong date silently returns wrong-day availability. Before entering a date resolved from a relative phrase ("next Saturday", "Friday the 12th"), verify the weekday-date pair with the workspace clock per your date-resolution guidance.
- Search result pages are often route-sensitive. If a hand-built search URL fails, use the homepage form or visible search UI instead of trying more URL patterns.
- Some restaurants only book through their own site
- Special requests (outdoor, high chair) — use the notes field
- Mention cancellation policies if visible
