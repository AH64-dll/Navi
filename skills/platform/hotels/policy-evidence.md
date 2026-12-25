# Policy evidence

Use the selected rate's fields together with its conditions. In a quote, `quote.selected_rate` and the quote's own price fields are the current selection. Property details establish address, photos, amenities and general check-in instructions; the selected rate establishes the offered room and its terms. Apply a rate-specific inclusion to that selection. A general description of an amenity's usual price does not negate an inclusion in the selected rate. Mark a conflict only when both statements apply to the same rate, guests, service and dates and make incompatible claims. Describe quotes as offers. Describe a reservation as booked only after confirmation; quote-level hold conditions do not establish that a reservation exists. A special request remains a request until confirmed. If the room name and structured beds conflict, retain both and mark the bed type unconfirmed.

## Scope and applicability

For each decision-relevant policy, retain its exact subject, event and conditions. Keep occupancy requirements separate from check-in rules. Record the quoted check-in rule as one supported fact; assess whether the party meets it separately using the user's details. An adult guest entry establishes neither guardianship nor the party's check-in arrangements. Apply an age-specific rule to each actual age at check-in.

Use three evidence states:

- Supported: an applicable field or clause establishes the conclusion.
- Unconfirmed: no applicable evidence establishes it.
- Conflicting: applicable sources disagree; carry the conflict into the recommendation.

Assess qualitative requirements such as quietness against direct, applicable sources. A high-floor room, brand character or absence of a noise warning is a clue, not confirmation of a quiet stay. Keep fit conditional when the supplied evidence does not establish the requirement.

For children's meals, assess the rate's meal allowance, each child's entitlement and any additional price separately. Calculate totals from the requested number of meals. State specific meal-service dates only when the user or applicable terms establish them; a stay date range alone does not establish which mornings include breakfast. `board_type=room_only` establishes that the rate includes no meals; a separate complimentary child entitlement still needs evidence. `child_meal_evidence` nulls mean structured child data is absent. Before confirming a child's entitlement or an additional charge, quote the applicable policy: it names children, includes the child's age bracket, or explicitly covers every booked guest. Without applicable evidence, record the child's entitlement as unconfirmed.

An allowance for "2 adults only" establishes the adults' entitlement. Keep that supported fact about the adults; put conclusions about each child in their own evidence facts. It does not establish the children's separate entitlement or whether an unused adult allowance transfers to a child. "Additional guests can purchase breakfast" offers a purchase option; it does not establish that each child must purchase it. Report this combination as unconfirmed for the children, with any extra price also unconfirmed. "Not confirmed included" must retain that uncertainty when summarized.

Worked interpretations for children aged 5 and 9:

| Source evidence | Supported conclusion |
|---|---|
| Children under 12 receive breakfast free with this rate | Both children's breakfast is included |
| Breakfast is excluded for all children; ages 5-11 cost CAD 12 each per morning | Both are excluded; CAD 12 each per morning |
| Any room/rate with "breakfast included" includes breakfast for 2 adults only. Additional guests can purchase breakfast directly from the hotel | Adult allowance established; each child's coverage and price unconfirmed, including when a room has one adult and one child |
| Complimentary buffet breakfast, with no guest eligibility policy | Breakfast is offered; eligibility for the actual children is unconfirmed |
| The booker responsible for check-in must be at least 18 | The responsible booker must be at least 18. This clause assigns no separate booker to each room and establishes no minimum age for other guests |
| Guests under 18 must check in with a parent or official guardian | Each minor must be accompanied at check-in by their parent or official guardian. This is an accompaniment rule, not a room-sharing rule. The supplied adults' guardian relationships remain unconfirmed unless the user establishes them |

If inclusion is explicit but a price is absent, preserve the inclusion. If exclusion is explicit but a price is absent, preserve the exclusion and leave price unconfirmed. An unsupported likelihood is still unconfirmed.

## Price and payment

When price or payment is in scope, assess the stay total, payment requirement, collection schedule and separate charges for each selected rate. Derive cross-option claims from those individual findings and name the options they cover. Preserve `payment_interpretation.requirement`: full prepayment, deposit or payment guarantee. Record the payment requirement, stay-charge timing, quoted deposit and quoted due-at-property amount as separate facts. A full prepayment (`pay_now`) charges the rate total at booking. The hotel charges a deposit at a time it chooses before check-in; read the conditions for its amount and any stated schedule, and mark exact timing unconfirmed when they give none. A guarantee holds the card against a no-show and is not charged at booking; the stay is paid to the hotel directly, and conditions may allow no-show or cancellation charges. A damage-deposit schedule establishes when that deposit is collected, not when the stay is charged.

Report a zero fee, deposit or due-at-accommodation value as that quoted amount. `deposit_amount=0` and `due_at_accommodation_amount=0` establish two quoted amounts, not when the stay total is collected. When collection timing is unknown, say so directly; neither zero establishes "nothing due now" or "no prepayment." Inspect every condition for the separate charges that [Price and payment](SKILL.md#5-price-and-payment) puts beside the total. For example, `due_at_accommodation_amount=0` plus a destination fee of unspecified amount means "the quote lists CAD 0 due at the property; a destination fee is also disclosed, but its amount and inclusion are unconfirmed." It does not establish "nothing due at the hotel" or "no fees." Apply this distinction in the task report and the final user-facing answer.

Use `price_reconciliation` for itemization. Keep the provider's total and disclose the exact component difference. The cause of a mismatch remains unconfirmed unless the provider states it; a one-cent difference alone does not establish rounding.

Calculate currency conversions and each proposed trip combination with code from the source amounts. Keep the exchange rate, source, observation time, component prices and computed total with the evidence. Compare each named combination with the budget before describing it as affordable; restrict that conclusion to the combinations calculated. Round only the displayed amounts.

## Cancellation and freshness

When cancellation is in scope, carry every refund tier, amount and deadline from the current selected source. Check the schedule chronologically: different refunds at the same cutoff, currency changes, or a larger refund after an earlier cutoff leave eligibility conflicting. The evidence helper rejects supported claims citing these contradictory tiers. Mark the entire refund promise conflicting, including any full-refund window, rather than recommending it as more generous. Preserve the original tiers for inspection. Convert deadlines with timezone-aware code using the user's IANA timezone, and retain the computed local time and zone label together. For a changed stay, show the previous and current check-in dates, refund cutoffs and penalties side by side. Calculate differences with tools and name the comparison basis. A date-only check-in supplies no arrival instant: use calendar-date comparisons in an explicit common timezone, or report the dates without an offset when that basis is unavailable. Elapsed hours before arrival require a supplied check-in time and timezone. A changed calendar date or identical price alone establishes no policy change or continuity.

Determine freshness by comparing the original `expires_at` with the current time as UTC instants in code. Format the original `observed_at` and `expires_at` in the user's current timezone after that comparison; keep the computed status with those displays. A saved `validity_seconds` describes validity at the original observation, not time remaining now. Rates and their search result can expire separately. Expiry establishes neither a reservation nor a guaranteed checkout lifetime. Keep previous snapshots as historical comparison evidence; a fresh quote establishes current availability and final terms.
