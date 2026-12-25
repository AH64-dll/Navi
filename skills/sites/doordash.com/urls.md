---
patterns:
  - name: reservations
    path: ^/reservations/r/[^/?]+
    expect: ["Party size", "All booked"]
---
## Reservations
`/reservations/r/<venue-slug>?date=<YYYY-MM-DD>&party-size=<n>`
- `party-size`: number; `partySize` also works.
- The page shows "Party size: <n> guests", "Date: <Ddd Mmm D>" and "Time: Anytime" controls, then the slots for the day.
- No slots: "All booked for <Ddd, Mmm D>" and "Set a notify alert to be notified of any last-minute openings."
- "More from the same team" is a carousel of other venues, each with its own slot buttons.

## Phone and address
Under "Things to know": address, phone number and website, on the same page.
