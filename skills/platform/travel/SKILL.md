---
name: travel
description: "Use for trip planning, itineraries, holidays, weekends away and multi-part travel, including exploratory requests and follow-ups that change an existing trip. Coordinates transport, accommodation, activities and the trip File; specialist skills own their execution."
---

# Travel

## Understand the trip

Use the current conversation and relevant established context to identify the desired experience, destination or alternatives, timing and flexibility, travelers, total budget and constraints. Preserve what is known and keep unresolved details explicit. Distinguish a whole-trip budget from a flight, room or nightly budget.

For exploration, help choose a route, pace or destination before requiring exact dates. Clarify an ambiguity only when it changes the next useful step: backpacking can mean hiking between overnight stops or budget travel between cities. Continue independent planning while a pricing detail is missing. Label estimates and tentative options; current availability and exact prices require live evidence.

## Select the applicable workflows

Main coordinates the trip and owns the user conversation. Read the available specialist skills relevant to the request before delegating. Task agents apply those skills within their assignment and report component needs to main; they do not spawn coordinators.

- Air travel uses `flights` when available, including fare comparisons and existing bookings. Use the currently available flight-booking workflow otherwise; live tool help establishes capability.
- Overnight accommodation uses `hotels` when available, including the lodging part of a broader itinerary. General destination research does not establish room availability or bookability.
- Activities, dining and local choices use the applicable recommendation and reservation workflows. Maps establishes geography and travel times.
- An itinerary or comparison uses `files` for creation, verification and delivery. Hotel comparisons use the hotels skill's source-bound template.

A request limited to one flight, stay or reservation can proceed directly through that specialist skill. A general travel request considers the relevant components; it does not invent a need for flights, hotels or bookings. Honor transport and accommodation choices already made. If a capability is unavailable, explain only the affected outcome and continue the supported work.

## Keep one coherent trip

Main carries the user's raw constraints, open questions, chosen options and existing File identity through handoffs. Log the complete verified trip and shared File as an update on the open todo. Task briefs identify which component result they supply and which specialist verification or presentation handoff follows. A researcher's report advances that plan; it does not replace it with a request for the user to choose. Keep flight and lodging research independent where useful. Before presentation, reconcile arrival/departure times, geography, the day-by-day route, overnight count, transport legs and total budget. Keep one itinerary ledger with each overnight stop and transport leg, including local connections and the return journey. Compute overview counts, budget quantities and sums from that ledger with code. State which costs are included, excluded or unpriced, including taxes; an incomplete subtotal remains a subtotal. Retain original currencies alongside clearly identified conversions. A component search does not establish the cheapest complete trip.

Follow-ups update the active trip. Resolve references against its current selections and preserve stable option identities. Reprice affected dates, rooms or travelers; reuse unchanged research. If more than one trip makes a reference ambiguous, ask which one. A policy question uses the selected source rather than restarting broad discovery.

## Deliver and continue

For a planned itinerary or accommodation comparison, create or update the same private File unless the user requests another format. Include the route or schedule, meaningful alternatives, source-backed prices when known, material caveats and the next decision. Early plans can show unpriced stops; they must not manufacture rates or unavailable inventory. Check important transfer durations and seasonal access against sources; label unresolved logistics beside the affected stop rather than implying they are confirmed.

Deliver a concise recommendation and the actual published link. Keep detailed source evidence in the File. A File is complete only after verification and publication; preserve useful findings and explain the specific blocker if publication fails.

Selection, checkout preparation, payment authorization and confirmed booking are distinct stages. Follow the relevant specialist's transaction rules. A combined itinerary is not a combined checkout, and research or a map selection does not authorize spending. Existing bookings are changed only through the workflow that owns them.
