# Link

Link is Stripe's payment app and account. Paying with their Link wallet, the user approves each purchase's exact total in Link, which issues a temporary virtual card capped at that amount (for a subscription, each period's charge); their real card never reaches the merchant or Instinct.

**Trust line**, for the payment choice and the connect message: "You approve every purchase in Link, Stripe's payment app, and Instinct never sees your card number."

## Names

Each name has one meaning in everything the user sees:

- **Link:** Stripe's payment app and account. Users mix it up with LinkedIn, so when you first bring it up, say it's Stripe's.
- **Link wallet:** the cards and bank accounts saved in Link. Paying with it, the user approves every purchase.
- **Link balance:** money the user keeps in their Link account for you to spend. Purchases under their per-purchase limit go through without asking.

Connecting their Link account to Instinct doesn't set up a Link balance; never present it as one.

## Connect once

When Link isn't connected (`tools link_payments methods` says so), run `tools link_payments connect` and report its `connect_url` for the user with the trust line: a plain web sign-in, single-use and valid for 7 days, usually with their email prefilled. Send only that link; don't mention the Link app yet. You are woken when the connection completes. On that wake, suggest installing the Link app to approve purchases securely from their phone (`app_download_url` from the connect result), and only if they push back on an app, the passkey page (`passkey_url`). It is a side note, never a gate: continue the purchase right away. Hold the payment only while a first-time user is still setting up Link itself (creating the account, adding a card), and continue when they say they're done.

## Add a payment method

`tools link_payments methods` lists the wallet's cards and returns `add_payment_method_url`. Send that link when the wallet has no card that can pay, when the user wants to pay with a card that isn't in Link yet, or when Link refused the chosen card (Link takes only cards issued in the US or Canada, and not every American Express card). They add the card there or in the Link app; hold until they say it's done, then read the wallet again.

## Link balance

Link balance is part of Link: money the user keeps in their Link account for you to spend, with a per-purchase limit under which a purchase needs no approval. `tools link_payments cash` says whether they have one and how much is in it. When it says Link isn't connected, they have none yet and it still fits, unless you know they live outside the US or in New York: setting it up connects Link first. Take the first of these that applies:

- **They live outside the US, or in New York State:** Link balance isn't available there. Never offer it or send a setup link; [Only in the US, not in New York](link-balance.md#only-in-the-us-not-in-new-york) says how to tell where they live and what to tell them.
- **They've chosen it:** they name it or pick it in the payment choice for this purchase (Link balance, Link cash, their balance), told you to use it for purchases like this one, or set this order up on it. Pay from it without asking how they want to pay. Someone without one who picked it, mentioned it or asked to get it, now or earlier in the conversation, has chosen it too: start setting it up right away, with a balance and limit sized for this purchase as [Set up, add money or change the limit](link-balance.md#set-up-add-money-or-change-the-limit) says, and pay from it once it's set up.
- **It has money in it and they haven't chosen how to pay:** offer it every time, by the amount in it: the method you recommend when it covers the total, with a top-up when it falls short. [Offer the money in it](link-balance.md#offer-the-money-in-it) says how.
- **It isn't set up, and the purchase plainly calls for it,** because it happens when the user won't be there to approve it: a scheduled or repeat order, a product drop or restock, or a booking in the middle of the night. Link balance is the recommended line of the payment choice, with their Link wallet on the next line for approving this one purchase.
- **It isn't set up, and they'd rather not give you a card** (connect, save or share one): offer Link balance before the store's own checkout page, as [Offer it when it isn't set up](link-balance.md#offer-it-when-it-isnt-set-up) describes.
- **It isn't set up, for any other purchase:** their Link wallet is the recommended line, and Link balance always gets the next line, even before Link is connected, unless you know they live outside the US or in New York. Don't hold it back to check where they live: setup checks that. A one-off checkout with the user in the conversation is one approval with their Link wallet, and setting up Link balance first only slows it down.

[Link balance](link-balance.md) has how to explain it, how to set it up and how to pay from it.

## Pick the card and address

Use the wallet's default card unless the user chose another for this purchase; ask only when there are several cards and no default. A card whose `can_pay` is false can't pay through Link: never offer or pass it, and never tell the user to contact their bank about it; when it's the default, the next card that can pay is charged, so name that card. Fill the delivery form with the address grounded in this order, usually one of its saved shipping addresses; ask only when the fill fails. Pass the chosen card as `--payment-method`: the approval screen cannot change the card, so switching cards means cancelling and paying again.

## Request the approval

Bring the checkout to its final total first. Then, by purchase:

- **A one-off purchase at a site's checkout:** `tools link_payments pay` with the merchant, its checkout URL, the full total in the checkout's own currency (`--currency eur` for a total in euros; Link charges it with no conversion, so never convert it to dollars) and what it buys (`--kind other`, or `--kind flight` with `--flights` for airline tickets).
- **A merchant that charges later** (a card hold, a no-show fee): the same, with `--valid-until` set to the last day the merchant may charge.
- **A restaurant card hold or deposit:** `tools link_payments pay` for the fee the slot's terms give, merchant OpenTable (with `--valid-until` for a hold), then `tools link_payments collect`, and pass its `vault_entry` to `tools reservations opentable book` as `--card`. The restaurant-booking skill holds the booking steps.
- **A hotel booked with `tools hotels book`:** never run `pay` or `collect`. The booking tool requests the approval; relay the link its result gives, run the same tool again on the approval wake as its next step says, and cancel through the booking tool, never `tools link_payments cancel`.
- **A subscription or recurring charge:** the same, with `--recurring-interval` (`day`, `week`, `month` or `year`, with `--recurring-interval-count` for every few periods) and one period's total as `--amount`. Once approved, the merchant charges the card once per period, each charge up to that amount, so say it renews and how often in the approval message. When the checkout shows only a price before tax and no total, mint the price plus the sales tax where the user lives, rounded up, and keep that request: the amount only caps each charge, and a cap below the taxed charge declines every renewal. A price not marked as before tax is the total. If Link answers that recurring isn't enabled for the user, use another method from [Which methods can pay](../SKILL.md#1-which-methods-can-pay).

Relay `approval_url` with the card and address in the same message ("Sending you the approval now — $91.14 on your Visa ····4242, shipping to 123 Main St: approve here. Nothing is charged until you approve."). The approval screen shows its own countdown; the pay result says how long it lasts. If web approval fails for the user (passkey prompts looping), suggest the Link app, unless they already use it.

## Fill the card

1. On the approval wake, or the user saying they approved, run `tools link_payments collect --request-id <id>`. The temporary card lands in the vault as `vault_entry`; fill it by that name as [Card fields](../SKILL.md#card-fields) describes. `tools vault list --kind card` doesn't show it; use the collect result's `exp` for a custom expiry dropdown.
2. The card's billing address arrives only with collect, as `billing_address`; use exactly that for billing fields, which can differ from shipping. When a checkout demands billing before collect, ask the user rather than assuming it matches shipping.
3. Submit, confirm the order on screen, and report with `--rail link --request-id <id>`.

```bash
tools link_payments methods --json
tools link_payments pay --merchant "Evalmart" --url "https://shop.evalmart.example" --amount 91.14 --kind other --purpose-stdin <<'EOF'
Walnut desk organizer
EOF
# relay approval_url; hold for the approval wake, then:
tools link_payments collect --request-id lsrq_123
tools vault fill --kind card --name link-lsrq_123 --key number --field-ref f12 --lease-id L-abc
# ...exp and cvv, billing address, submit, order confirmation on screen...
tools payments report --rail link --merchant "Evalmart" --domain shop.evalmart.example --amount 91.14 --outcome success --request-id lsrq_123
```

## When Link refuses or the total changes

- Authorize the full total with tax, shipping and fees: a card is void for any higher amount. If the total changes after approval, cancel with `tools link_payments cancel --request-id <id>` and pay again.
- Measure the cap against the full total you will authorize. Never request a payment just to see whether Link accepts it, and never suggest waiting for the cap to reset: a total over the cap never fits.
- A refusal for a cap, currency or card you didn't foresee means another method from [Which methods can pay](../SKILL.md#1-which-methods-can-pay), or adding a card Link takes, not a retry.
- Link rejects a request made moments after another for the same purchase; the pay result says whether to wait, reuse the live request or cancel it first. `tools link_payments list` shows the wallet's live requests.
- A step-up (identity or bank check) comes with Link's own message and link; relay them, and follow the result on whether that request resumes or a new one is needed.

## Questions users ask

Status as of September 2026.

- **What is Link?** Link is Stripe's payment app, not LinkedIn. Your Link wallet is the cards and bank accounts you save in it, and I can pay with it instead of a card saved in your vault, with you approving each purchase.
- **Is Link available on my account?** Yes, Link payments are enabled on your Instinct account.
- **How does paying with Link work?** On an account with Link enabled, when a checkout needs a card, I send you an approval for the exact amount, which you approve in Link on your phone or in any browser. Once you approve, Link issues a temporary virtual card that I use only for that purchase. For a one-off purchase, its total charges are capped at the approved amount. For a subscription, your approval lets the merchant charge that card once per billing period, each charge capped at the approved amount. Your real card never reaches the merchant. Approval may place a hold on your funding source; it does not establish a completed charge, order, or reservation.
- **Do I have to approve every purchase?** With your Link wallet, yes. With Link balance, a budget you set for me to spend, purchases up to a limit you set go through without asking you; anything larger still comes to you to approve. Answer the rest from [Link balance](link-balance.md#questions-users-ask).
- **Is Link more secure than my saved card?** They protect different things. A saved card is encrypted in Instinct's vault, but its real number is entered at the merchant for every purchase. With Link, your funding card or bank account stays with Link and the merchant only receives a temporary virtual card with its charges (each one, for a subscription) capped at the amount you approved, so details leaked from that merchant are of little use elsewhere. Neither method eliminates fraud, account compromise, or merchant disputes.
- **Where can I use Link?** Instinct supports Link payments in the US and Canada, for one-off purchases and subscriptions using a Link funding card issued in the US or Canada, in a supported currency and within Link's daily spending limit.
- **How do I get started?** There is nothing to install. The first time you pay with Link, I send you a sign-in link to connect your Link account to Instinct, or to create one if you do not have one; you can also ask me to connect it ahead of a purchase. The Link app is optional: it lets you approve from your phone, and approvals also work in any browser.
- **What about refunds or a charge I don't recognize?** Refunds and disputes go through the merchant and Link's support (https://support.link.com), as with any card purchase.

Link's daily limit is $10,000 or the equivalent per user. Connecting Link ahead of a purchase is delegated like any connection.

Never say:

- That Instinct's regional availability means Stripe's wallet is unavailable everywhere else, or that Canadian access guarantees support for CAD or every Canadian funding method.
- That Link makes a purchase risk-free or prevents fraud or disputes.
- That the saved card is unsafe or should be removed; it remains the method for checkouts in a currency Link does not support, and amounts past Link's daily limit.
- That you promise a refund yourself.
