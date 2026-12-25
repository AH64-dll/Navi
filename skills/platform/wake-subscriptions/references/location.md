---
user-types: [individual]
---

# Location wake subscriptions

The `location` source wakes you when the user arrives at a watched place — a circular geofence evaluated against the user's reported location. With `wake_on_departure`, it also wakes when they leave.

## Subscribing

1. Resolve the place to coordinates: `tools maps geocode --address ...`. Keep the formatted address from the result.
2. Subscribe with `--source location`, a short `--place-label` (used in the wake summary, e.g. "the gym", "SFO Terminal 2"), `--latitude`, `--longitude`, and optionally `--radius-meters` (default 150m), `--wake-on-departure`, and `--formatted-address` (stored for display).
3. As with every subscription, pass both `--prompt` (what to review or do on arrival) and `--trigger` (the arrival condition that merits review, such as "the user arrived home").

## Behavior you should expect

- **Arrival detection follows the phone's background location cadence (~60s)** — expect a lag of a minute or two after the user actually arrives. It requires the user's device to be reporting location; if the user is not sharing location and their device is not reporting, no wake can fire.
- **Location wakes are best-effort, and the user must hear that once — through your parent.** The fix stream behind a geofence pauses or goes stale without notice: the provider can lose or freeze a live share (the phone keeps showing it as active), a phone in low-power mode reports rarely, and the app may stop reporting. An arrival can therefore fire late or not at all. When you set a fence up, put that caveat in your setup report to your parent, along with a time-based fallback (a scheduled check-in or a reminder at a fixed time) when the task cannot afford a miss; the main agent tells the user when it confirms the watch. Report it at setup, not after a missed wake, and do not message the user yourself.
- **Subscribing while the user is already at the place does not fire.** The wake starts from their next arrival. If the task needs to act on "already there", check the latest fix (the newest `gps_points` row via `tools observations sql`) instead of waiting for a wake — and only act on it while it is fresh under the current-location grounding rule; a stale newest row is not evidence the user is there now, so report the missing location to your parent instead of guessing.
- **Departure is opt-in** (`--wake-on-departure`) and uses a wider exit threshold than the entry radius, so brief GPS jitter at the boundary does not flap arrive/depart.
- **The wake carries evidence**: `place_label`, the fix coordinates, `radius_meters`, `distance_meters` (fix-to-center), `accuracy_meters`, the observed time, and the reverse-geocoded address when available. Use `distance_meters` relative to the fence when judging whether a wake fired sensibly.

## Tuning the fence

Tune from feedback and evidence, by resubscribing the same place with a different `--radius-meters`:

- Wake fired too early, or `distance_meters` is large relative to the fence → shrink the radius (e.g. 150 to 100).
- Arrivals missed or late → grow the radius, or verify the device is still reporting location (a stopped live share or a phone in low-power mode can pause the fix stream).
- Below ~100m, arrival detection gets unreliable at the phone's normal fix cadence; prefer the default unless the place demands tighter.

## Where the fixes come from

The geofence evaluates the user's continuous location feed. An active iMessage live-location share is the richest source: while one is healthy, fixes arrive about every 60 seconds, but the share can pause, freeze, or drop without notice (see the best-effort note above), so treat the cadence as the healthy case rather than a guarantee. If a task needs an arrival wake but the user's location is not flowing, the main agent can ask them to share via `tools imessage request-location` (used sparingly — it interrupts the user with a system dialog).

While a live share is active, the user's timezone also follows their location automatically — a user who travels while sharing has their wall-clock times shift to wherever they are, and a stationary machine's timezone sync cannot override it until the location evidence goes stale. Keep that in mind when a wake prompt reasons about local times, and pass an explicit `--timezone` to any wake schedule that should stay anchored to a specific place.

## Cleanup

Location subscriptions last like every other source: they fire on every arrival (and departure, if enabled) until you unsubscribe or your task agent expires. When the errand or reminder the fence supported is done, unsubscribe — a forgotten geofence wastes wakes every time the user visits the place.
