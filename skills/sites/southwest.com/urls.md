---
patterns:
  - name: booking-form
    path: ^/air/booking/(index\.html)?(\?|$)
    expect: ["Book a Flight"]
  - name: select-depart
    path: ^/air/booking/select-depart
    expect: ["Showing"]
  - name: low-fare-calendar-form
    path: ^/air/low-fare-calendar/(\?|$)
    expect: ["Low Fare Calendar"]
  - name: low-fare-calendar
    path: ^/air/low-fare-calendar/select-dates
    expect: ["Shop in", "Low Fare Calendar"]
  - name: cancel
    path: ^/air/cancel-reservation/
    expect: ["Cancel Flight"]
  - name: change
    path: ^/air/change/
    expect: ["Change Flight"]
  - name: manage
    path: ^/air/manage-reservation/
    expect: ["Lookup reservation"]
  - name: fees
    path: ^/html/customer-service/travel-fees\.html
    expect: ["Optional Travel Charges"]
---
## Prefilled search form (start here)
`/air/booking/?originationAirportCode=<CODE>&destinationAirportCode=<CODE>&departureDate=<YYYY-MM-DD>&returnDate=<YYYY-MM-DD>&tripType=<oneway|roundtrip>`
- Fills "Trip type options", "Depart*", "Arrive*", "Depart date" ("<MM>/<DD>") and "Return date". Omit `returnDate` for `oneway`.
- Passengers are NOT prefilled (`adultsCount`/`adultPassengersCount` were ignored); the form stays at 1.
- The form is not submitted; results come only from its "Search flights" button.
- Fare buttons read "Departs <time>, arrives <time>, <stops>, <duration>. <Fare> <N> Dollars ..."; fares are per person, each way.

## Low Fare Calendar (prefilled)
`/air/low-fare-calendar/?originationAirportCode=<CODE>&destinationAirportCode=<CODE>&departureDate=<YYYY-MM-DD>&tripType=<oneway|roundtrip>` (add `returnDate` for round trip).

## Do not build
`/air/booking/select-depart?...` and `/air/low-fare-calendar/select-dates?...` fail when opened directly, even as exact copies.

## Trip pages (signed-out lookup forms)
- `/air/cancel-reservation/`: heading "Cancel Flight".
- `/air/change/`: heading "Change Flight".
- `/air/manage-reservation/`: heading "Lookup reservation".

## Fees
`/html/customer-service/travel-fees.html`: heading "Optional Travel Charges", "For U.S. Mainland travel".
