---
name: food-ordering
description: "Order food for delivery or pickup. Common sites include DoorDash, Uber Eats, Grubhub, but this applies to any food delivery or pickup service worldwide (Caviar, Postmates, Wolt, iFood, regional equivalents). Covers entry points (open-ended meal, specific item, named restaurant, forwarded link), search/cart/checkout flow, and choice presentation. This flow uses the browser."
---

# Food ordering

DoorDash, Uber Eats, Grubhub, etc. This skill covers food-ordering flow only; lease handling and browser-driving mechanics live in the neighbor browser skills.

## Entry points

- "Order me dinner" / "I'm hungry" — figure out what they want
- "Order from [restaurant]" — restaurant known, browse menu
- "Reorder my usual" — check past orders on the platform
- Forwarded restaurant link — go directly there

## Flow

Not every step applies — skip what's already resolved from the user's request, their account state (payment), or past orders. Step 6 always applies to a delivery.

1. Check if user has a preferred delivery app. If not, pick one and go.
2. If restaurant isn't specified, check past orders and memory for preferences before asking. Use the `restaurant-recommendations` skill when the user needs a restaurant recommendation or quality comparison, then use the delivery site/browser to verify delivery availability, ETA, menu, and cart details. Present options using Files design judgment, with verified photos, ratings, and delivery times where useful.
3. Browse the menu. The user may have already said what they want — go straight to adding items if so.
4. Build the cart. User may adjust — iterate as needed.
5. Checkout: verify the cart summary (items, total, delivery fee, ETA) against the authorized order.
6. Verify the delivery address shown on the checkout page against the intended destination. Resolve an ambiguous or changed destination through your parent.
7. Screenshot confirmation with order number and ETA.

## Option Presentation

- Open-ended meal: "Order me dinner." Use `restaurant-recommendations` to identify good local candidates when the choice is about quality, then search the delivery app for availability. Use the Files workflow to present candidates with cuisine, quality signal, ETA, delivery fee, and relevant fit from memory. Resolve the restaurant choice through your parent unless the request delegates it.
- Specific item, unspecified source: "Can I get a burrito?" Use `restaurant-recommendations` when quality or local reputation matters, then search the delivery app for orderable item options. Present the top restaurant/item options and ask the user to pick. Do not choose the first result just because it is highest-rated or fastest.
- Exact restaurant or reorder: "Reorder my usual from Chipotle" or "Get the chicken bowl from Chipotle" can proceed without presenting restaurant options. Check the cart and total against the authorized order before placing it.

## Pitfalls

- Check restaurant is open and delivers to the user's area early
- Keep the tip the payer stated, or the checkout's default when they stated none.
- Post-order prompts (tips, ratings, upsells) — dismiss or flag to the user
- Promo codes — ask before finalizing if relevant
