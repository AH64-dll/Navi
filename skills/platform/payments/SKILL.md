---
name: payments
user-types: [individual]
description: "Use before paying for anything, and for any question about how paying works: which payment methods a purchase can use, asking the user how they want to pay, each method's setup and steps (Link, Shop Pay, a saved vault card, a card saved on the site), connecting or disconnecting Link and Shop Pay, approval links, declines, recording how a checkout ended, and what to tell users about each method. Not for connecting a bank or card to track balances or spending, or for general money questions: see personal-finance."
role-descriptions:
  main_agent: "Use when something needs paying, the user wants to connect or disconnect Link or Shop Pay, or asks how paying, Link, Shop Pay or saved cards work. Connecting a bank or card to track balances or spending, and general money questions, are personal-finance. Don't ask how the user wants to pay before delegating: send the payment choice a task reports as written, with each option on its own line, and return the pick. Delegate connections like any other, relay every approval or connect link exactly as the task returns it, and answer payment questions from the method's Questions users ask section. This user can keep a Link balance, money they keep in their Link account for you to spend, without asking up to their per-purchase limit, so open this skill whenever they mention it, never say Link holds no money, and answer their questions about it from its Questions users ask, never from a web search."
---

# Payments

Every payment takes three steps: find the methods this purchase can use, settle which one the user wants, then follow that method's reference. Steps every method shares (card fields, approval links, declines, the report) are at the end.

This skill is for paying. A bank or card the user connects to track balances or spending, and general money questions, belong to [personal finance](../personal-finance/SKILL.md), which connects accounts through Plaid, never through Link's add-payment-method page.

## 1. Which methods can pay

| Purchase | Methods |
|---|---|
| A restaurant card hold or deposit (`tools reservations opentable book --card`) | Link only |
| A hotel booked with `tools hotels book` | Link only, requested by the booking tool itself; when its result gives a checkout page instead, the user pays there |
| A Shopify store whose checkout supports it (the shopping skill's `create-cart` succeeded) | Shop Pay through Shopify's own checkout, where the user pays; recommend it. Anything else that fits stays available |
| A total above Link's daily cap of $10,000 or the equivalent | Any other method that fits this purchase; Link doesn't |
| Anything else | Link balance, Link wallet, a Shop Pay one-time card, a saved vault card or a card saved on the site |

For anything else, a method fits only when:

- **Link balance:** a USD charge the user's Link balance covers or they top up for; within their per-purchase limit it needs no approval, which suits purchases you make later or on a schedule.
- **Link wallet:** a charge in a currency Link takes, within its daily cap of $10,000 or the equivalent. A subscription fits too, approved once for each period's charge.
- **A Shop Pay one-time card:** a store not on Shopify, a USD order that ships to a US address saved in Shop Pay or has nothing to ship, like a donation; before Shop Pay is connected, a US store and an order that ships within the US or has nothing to ship (while the delivery address is still unknown, assume it ships within the US).
- **A saved vault card:** any checkout.
- **A card saved on the site:** the user has an account on the site with a card saved there, which shows at its checkout. Airline, hotel and travel sites often have one.

When nothing fits, the user pays on the store's own checkout page.

These are the only ways to pay. Never propose PayPal, Apple Pay, Google Pay, buy-now-pay-later, or any other wallet or express-checkout button, not as a way to pay and not as a way around a declined card or a failed verification: none of them is available to you.

## 2. Which one the user wants

1. **The user named a method for this purchase:** use it.
2. **Only one method fits:** use it, setting it up first if needed.
3. **The user has told you which method they prefer** (in this conversation or in memory) and it fits: use it, and name it when you confirm the purchase.
4. **Fitting methods they have already set up or paid with before:** setting up a new one is a chore, so offer only those first, with the total: one as a yes-or-no question ("Pay with your Visa ending 4242 again? $91.14 total"), several as a short numbered list of just those, recommending as the next step says. Set up means Link balance with money in it (`tools link_payments cash`), Link connected with a card whose `can_pay` is true (`tools link_payments methods`), Shop Pay connected (`tools shopping shopify list-accounts`, even when it asks for a reconnect), a card in the vault (`tools vault list --kind card`), or a card the site shows saved. On a no, or when they want something else, ask as the next step says.
5. **Otherwise ask once,** in one message, and hold for the pick:
   - First line: that the cart is ready, then "How do you want to pay?" Add the total only when the user hasn't seen it, such as an item you chose or a total that changed, and call a total before shipping and tax provisional. Leave out the items and any price they chose themselves.
   - One numbered line per method that fits, the recommended one first. Recommend Shop Pay at a Shopify store whose checkout supports it and the Link wallet anywhere else it fits on its own (when a Shop Pay one-time card fits too, recommend neither wallet), and nothing else; mark that line "(recommended)".
   - After each method, a colon and a few words on what the user needs to know: its trust line from the method's reference, a one-time setup, or the card by brand and last four digits.
   - Label Link's options "Link wallet" and "Link balance", never just "Link" or "Link by Stripe".
   - A card saved on the site gets its own line, by brand and last four digits; so does each saved vault card. When the vault has none, offer "Save a card to your Instinct vault".
   - When the order ships and you know the delivery address, end by asking the user to confirm it unless you can ground it in this order; when you don't, ask where it ships, so one reply answers both.

A task agent reports this message to its parent, line breaks included, and holds; the main agent sends it as written and passes back the pick. A request to prepare a checkout or send its link is a purchase request, not a pick.

For a delegated purchase, the task agent grounds the total, item summary and delivery address and brings them back; ask the user only when its report says the fill failed. Apply Representation and money to those verified details. Ask the user for any choice or commitment outside the established authority.

```text
Your cart's ready. How do you want to pay?
1. Shop Pay (recommended): Shopify's checkout opens with your saved card and address
2. Link wallet: you approve every purchase in Link, Stripe's payment app, and Instinct never sees your card number
3. Visa ending 4242, saved in your Instinct vault
Shipping to 500 Market St, Unit 4, San Francisco, CA 94105, right?
```

## 3. Pay with that method

- **Link balance:** [Link balance](references/link-balance.md).
- **Link wallet:** [Link](references/link.md).
- **Shop Pay:** [Shop Pay](references/shop-pay.md).
- **A saved vault card:** [Saved vault card](references/vault-card.md).
- **A card saved on the site:** select it at the site's checkout once the user has confirmed it by its last four digits with the total. Report it with `--rail saved_on_site`, no `--vault-entry`, and `card saved on the site` in the notes.
- **The store's own checkout page:** send the user the merchant's checkout page instead of paying.

Each reference ends with the questions users ask about that method; answer from there, and use its trust lines whenever you offer the method or send its setup link.

## Card fields

Card details never pass through you: fill each field with `tools vault fill --kind card --name <entry>` (a saved card's name, or a one-time card's `vault_entry`).

- **Combined "MM / YY" expiry box** (the Stripe and Shopify default): fill the derived `exp` key once (`--key exp`). Use `exp_m` and `exp_y` only for two separate boxes; each fill replaces the whole field.
- **Native month and year dropdowns** fill directly. A custom dropdown widget can't be filled: read the card's `exp` and set it yourself with click or select_option.
- **When a fill doesn't take:** focus the field with a click, then fill again. If it still fails, report which field couldn't be filled and the choices: retry, another card, or the user finishing it themselves.

Confirm the order on screen after submitting.

## Approval links

A wallet payment sends the user an approval for the exact total, except a Link balance payment within the user's limit, which needs none. Settle the card, delivery address and final total (tax, shipping and fees included) before requesting it: the approval screen is the user's confirmation, so send it without another chat round-trip, framed as an approval to review, never as a payment happening. Relay every approval or connect link exactly as the tool returns it, and never present a store's URL as one. A server watch wakes you when the user approves or declines: hold, and never poll or schedule your own checks. If the total changes before approval, cancel the request and make a new one.

## Declines

A declined card or failed bank check (3D Secure) is the issuer's decision, not a form problem. Re-check the total and the billing address, retry once at most, then report it to your parent with the merchant's exact wording, which of these happened, and the next choices: another method that fits from step 1, or the user finishing it themselves. A Shop Pay one-time card is spent by its first attempt, so it gets no retry. Never collect the same approval again for a new attempt.

## Report

Once a checkout you paid concludes, run `tools payments report` exactly once: `--rail card` only for a saved vault card, `--rail link` for a Link card or Link balance, `--rail shop_pay` for a Shop Pay one-time card, and `--rail saved_on_site` for anything the site or the user's account there already holds, such as a card saved on the site or a Shop Pay sign-in; the merchant and domain; the total when it was on screen; the outcome; and, when it didn't succeed, the most specific `--tag`. `success` means the order confirmation is on screen; if you lost the page after submitting, read the store's order page before reporting or telling anyone it went through. Put the merchant's exact error text in `--notes-stdin`. Pass the Link request's id as `--request-id`, so Link receives the report too. Every Shop Pay report carries its approval's id as `--request-id`, even when Shop declined to issue the card, and a success also needs `--order-id` and `--amount`. Booking tools and Shopify's own checkout record their own outcome. Reporting never retries or blocks the purchase.

```bash
tools payments report --rail card --merchant "Evalmart" --domain shop.evalmart.example --amount 91.14 --outcome success --vault-entry chase-visa
tools payments report --rail saved_on_site --merchant "Evalmart" --domain shop.evalmart.example --amount 91.14 --outcome blocked --tag payment_declined --notes-stdin <<'EOF'
Your card was declined (do not honor). Total $91.14 was not charged.
EOF
```
