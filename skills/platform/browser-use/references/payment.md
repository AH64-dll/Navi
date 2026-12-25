---
user-types: [individual]
---
# Payment

1. **Use Vault for card fields.** `tools vault list --kind card` → `tools vault fill` for each field. Card details never cross the agent boundary.

   - **Combined "MM / YY" expiry field** (the Stripe/Shopify checkout default — one box, not separate month and year inputs): fill the derived `exp` key once (`--key exp`), not `exp_m` then `exp_y`. Each fill replaces the whole field, so filling the month then the year into one combined box overwrites the month and leaves a garbage date. Use `exp_m` and `exp_y` only when the form has two distinct boxes.

   - **A card already saved in the user's account on the site** is not in the Vault: select it at the site's checkout instead of filling one. Use it only when your payment guidance's order reaches it and the user has confirmed it by its last four digits with the total. Report it with `--rail saved_on_site`, no `--vault-entry`, and `card saved on the site` in the notes.

2. **If vault fill struggles with the payment UI**, retry — focus the field with `tools cloud_browser click` first, then re-issue `tools vault fill` so the secret value lands in the freshly-focused input. If it still fails, tell your parent which payment field couldn't be filled and suggest asking whether the user wants to retry, switch to a different stored card, or complete the payment themselves outside the agent.

   **If the card is declined or a 3DS / bank verification challenge fails**, that is the issuer's decision, not a form problem: re-check the total and the billing address, retry once at most, then report it to your parent with the merchant's exact wording and the same choices (retry, another stored card, another rail your payment guidance describes, or the user finishes it themselves).

3. **If no card is stored**, offer the wallet your payment-method guidance leads with, or ask which wallet to use when it says to (Link in step 5, a Shop Pay one-time card in the section below); when the user would rather save a card, use `tools vault request` with `--sites none` (a card binds no website) to get a deep link, report the returned URL to your parent verbatim, and hold until your parent says the user saved it. Don't ask for card numbers in chat or ask your parent to collect them.

4. **Record how it ended — every time.** Once the checkout concludes, call `tools payments report` exactly once with the rail (`card` only for a card filled from the Vault, `link` for a Link card, `shop_pay` for a Shop Pay one-time card, `saved_on_site` for anything the site or the user's account there already holds: a Shop Pay sign-in, Amazon, PayPal, a card saved on the merchant's site), merchant, domain, the checkout total when it was on screen, the outcome, and — when it did not succeed — the most specific tag (`payment_declined`, `3ds_challenge`, `captcha`, `waf_block`, `login_required`, …). `success` means the order confirmation is on screen in front of you; if you lost the page after submitting, re-read the site's order page before reporting or telling anyone it went through — never infer success from a submit that returned nothing. Put the merchant's exact error text in `notes`. Reporting never retries or blocks the purchase.

   ```bash
   tools payments report --rail card --merchant "Evalmart" --domain shop.evalmart.example --amount 91.14 --outcome success --vault-entry chase-visa
   tools payments report --rail card --merchant "Evalmart" --domain shop.evalmart.example --amount 91.14 --outcome blocked --tag payment_declined --notes-stdin <<'EOF'
Your card was declined (do not honor). Total $91.14 was not charged.
EOF
   ```


5. **Paying with Link (Stripe's wallet) instead of a saved card.** When Link is the chosen method (the payment-method guidance covers when to prefer it): once the real order total — tax, shipping, and fees included — is on screen, request it with `tools link_payments pay` in the checkout's own currency (`--currency eur` for a total in euros; Link charges it with no conversion, so never convert it to dollars), saying what it buys: `--kind other`, or for airline tickets `--kind flight` with `--flights` naming each flight; if the wallet is not connected yet, its error directs you to `tools link_payments connect` first. For a subscription or other recurring charge, add `--recurring-interval` (`day`, `week`, `month` or `year`, with `--recurring-interval-count` for every few periods) and pass one period's total as `--amount`: once approved, the merchant charges that card once per period, each charge up to the approved amount, so tell the user it renews and how often when you relay the approval. Relay the returned `approval_url` to the user verbatim (Link's approval screen in any browser or the Link app; the card cannot be changed there — the payment_method passed at mint is what gets charged) immediately — it expires, and the pay note quotes the window to pass along. Then wait: the pay result says whether a server watch is running — when it is, you are woken on approval/denial/expiry usually within seconds of the user acting (with still-pending check-ins around 5 and 30 minutes), so never poll or schedule your own status wakes; when it is not, wait for the user to say they approved. On the approval wake — or the user's confirmation — run `tools link_payments collect` to mint the temporary virtual card into the vault, then fill it with `tools vault fill --kind card --name <vault_entry>` using the `vault_entry` collect returned (`tools vault list` does not show it, so read a custom expiry dropdown's value from collect's `exp`); its number never crosses the agent boundary. Delivery fields are not secret: fill name/address inputs directly (normal form input) from the wallet's saved shipping address in `tools link_payments methods` when the address is clear from the wallet (ask only when the wallet has several addresses or none). The card's billing address is a different field and arrives only with the approved card, in the collect result — the wallet does not carry one. Most checkouts ask for it beside the card fields, which collect already precedes; when one demands a billing address earlier, ask the user rather than assuming it matches shipping, and once collect returns `billing_address`, use that exact address for the billing fields (a mismatch can decline the authorization).

   Vault entries named `link-…` are Link's temporary virtual cards, each authorized for one purchase with total charges capped at the approved amount. Approval may place a hold on the funding source; it does not establish a completed charge, order, or reservation. Fill the card only in the same checkout its approval was for, never as a saved card for a new purchase; the success report removes it from the vault.

   A complete Link checkout, end to end:

   ```bash
   tools link_payments methods --json          # cards + the saved shipping address to confirm with the user
   tools link_payments pay --merchant "Evalmart" --url "https://shop.evalmart.example" --amount 91.14 --purpose "Walnut desk organizer" --kind other
   # relay approval_url to the user; the approval wake fires when they approve
   # on the wake, a quick note to the user ("Got the approval — checking out now"), then:
   tools link_payments collect --request-id lsrq_123   # temporary virtual card lands in the vault as wallet card link-lsrq_123
   tools vault fill --kind card --name link-lsrq_123 --key number --field-ref f12 --lease-id L-abc
   # ...exp/cvv fills, submit, order confirmation on screen...
   tools payments report --rail link --merchant "Evalmart" --domain shop.evalmart.example --amount 91.14 --outcome success --request-id lsrq_123
   ```

   If the collected Link card is declined at the merchant, verify the total still equals the approved amount and the billing fields match `billing_address` from collect, retry once at most, then fall back to the saved vault card or ask the user (on an airline, hotel or travel site, the next step of your payment guidance's travel order instead) — never collect the same request twice. Report a stopped Link attempt with `--rail link` too (`--tag payment_declined`, `approval_expired`, `approval_denied`, …), passing `--request-id` whenever one was minted so Link receives the report as well.

When Shop Pay is the chosen wallet, supported UCP purchases use the buyer-paid checkout described in the shopping skill.
### Paying with a Shop Pay one-time card at a store that is not on Shopify

Use it when Shop Pay is this purchase's wallet (the buyer chose it, or your payment-method guidance leads with it). It needs a USD checkout, a card from `tools shopping shopify cards --required-capabilities external_card_credential`, and, for an order that ships, a US address saved in Shop Pay that it ships to; a purchase with nothing to ship, such as a donation or a digital item, needs no address. Otherwise pay with Link or a saved Vault card. The store sees an ordinary card; Shop charges the buyer's Shop Pay card.

   - Bring the checkout to its final total (tax, shipping, and fees) first. For an order that ships, delivery fields are not secret: fill them with the address confirmed for this order, from `tools shopping shopify addresses`.
   - Run `tools shopping shopify request-card` with the store, its URL, the items, that total and its currency, for an order that ships, the `--address-id` of that saved Shop Pay address (never the default by assumption; omit it when nothing ships), and a 100–500 character description for Shop Pay's approval screen, passed through quoted stdin. Relay `approval_link` to your parent immediately for the buyer, then hold: a server watch wakes you as soon as they approve or decline, so never poll or schedule your own checks. The card is bound to the one shown in `card`; for a different card, `cancel-card` and request again with its `--card-id`.
   - On the approval wake (or the buyer saying they approved), run `tools shopping shopify collect-card`. Still pending: ask once more through your parent. Cancelled or expired: stop and tell your parent; a new request needs a new approval.
   - Fill the returned `vault_entry` with `tools vault fill --kind card` (`tools vault list` does not show it; use the returned `expiry` for a custom expiry dropdown), and fill `name_on_card` and `billing_address` as normal form input. Submit right away: the card works once, for this store and up to the approved total.
   - Report exactly once with `tools payments report --rail shop_pay --request-id <approval_id>`, adding `--order-id` and `--amount` on success. Every Shop Pay report carries its approval, even when Shop declined to issue the card, and Shop Pay requires one for every issued card, declines included. Step 2's single retry does not apply: a declined Shop Pay card is spent, so report it blocked with `--tag payment_declined`, then offer the buyer another payment method.
   - Vault entries named `shoppay-…` are single-use Shop Pay cards, each for one approved checkout. Never fill one into another checkout or offer it as a saved card.
   - If the total changes before approval, `cancel-card` and request again. Never collect a card for a total the buyer did not approve.

   ```bash
   items=$(cat <<'EOF'
[{"title":"Men's walnut desk organizer","price":24.00,"quantity":1}]
EOF
)
   tools shopping shopify request-card --merchant "Evalmart" --merchant-url https://shop.evalmart.example --total 27.43 --currency USD --address-id 0198a2b0-3c4d-7e5f-a6b7-c8d9e0f1a2b3 --items "$items" --description-stdin <<'EOF'
One men's walnut desk organizer from Evalmart for $27.43 including tax and shipping, which you asked Instinct to buy for your home office.
EOF
   # relay approval_link to your parent; hold for the approval wake, then:
   tools shopping shopify collect-card --approval-id 0198a2ad-7ae0-7d54-af8e-e44247e778fe
   tools vault fill --kind card --name shoppay-6f1c --key number --field-ref f12 --lease-id L-abc
   # ...exp/cvv fills, name and billing address, submit, order confirmation on screen...
   tools payments report --rail shop_pay --merchant "Evalmart" --domain shop.evalmart.example --amount 27.43 --outcome success --request-id 0198a2ad-7ae0-7d54-af8e-e44247e778fe --order-id 10482
   ```
