# Checkout

Execute the purchase once the product, merchant, and exact variant are resolved within the authorized purchase. That selection may already be established by the request, a variant-specific link, an exact reorder or cart, or [Discovery](discovery.md#exit-criteria-ready-for-checkout). If any product, merchant, or variant choice remains open, resolve it in discovery first. Checkout handles the selected purchase's delivery, payment, and order confirmation. Browser mechanics live in `browser-use` and `browser-management`.

As a task agent, send every question, connection link and payment link to your parent for delivery.

## Choose the checkout route

Carry forward the selected product, merchant, and exact variant. Resolve quantity and delivery needs from the request or past orders; ask only for unresolved purchase details.



Use [Browser checkout](#browser-checkout) unless the buyer chooses the Shop Pay route. The Shop Pay route is [UCP checkout](#ucp-checkout): Shopify's page opens with the buyer's saved Shop Pay card and address, and they confirm there. It needs a Shopify product at a store that supports UCP, and a successful `create-cart` proves both. The buyer's first payment link comes from the route they chose. Work through these steps in order:

1. **Identify the exact variant.** Reuse IDs from discovery with `lookup` or `product`, or match the offer with `search`. The Catalog is the source of truth for the variant's price and availability, even when the merchant's page disagrees: if it marks the chosen variant unavailable, tell the buyer and offer the available variants rather than switching to Browser checkout. The merchant URL is `https://` plus the variant's `seller.domain`, never the store's public website. The Catalog omits many Shopify stores, and a store it omits can still support UCP: take `gid://shopify/ProductVariant/<variant>` from the product page's `variant` parameter or its page data, and use the store's Shopify-served host as the merchant URL, such as its checkout host (`checkout.example.com`) when the storefront runs on its own front end. Done when you hold the exact variant ID and merchant URL. If neither source gives the exact variant, use Browser checkout.
2. **Create the cart.** Call `tools shopping shopify create-cart` with the merchant URL, exact variant IDs, and quantities. Done when you hold the returned checkout ID; keep it for step 4 and create no second cart. When the error suggests the store's Shopify domain, retry once with it. On any other error or a second failure, use Browser checkout without retrying, even if the merchant supports UCP.
3. **Settle how the buyer pays.** Follow the payments skill's [Which one the user wants](/skills/platform/payments/SKILL.md#2-which-one-the-user-wants) with the cart's items and provisional total. Done only when the buyer has picked. A payment method named in your brief is a pick only when the brief quotes the buyer choosing it for this purchase.
4. **Follow the pick.** Shop Pay: continue [UCP checkout](#ucp-checkout) with the checkout ID from step 2. Any other pick: use Browser checkout with that method, starting from the selected product's merchant URL or the buyer's existing browser cart; the cart from step 2 serves only the Shop Pay route.

Cart creation needs no connected Shop account; UCP checkout connects Shop Pay when needed.

For an example of the payment choice, see the payments skill's [Which one the user wants](/skills/platform/payments/SKILL.md#2-which-one-the-user-wants).

Preserve an existing browser cart's items, discounts, shipping choices, and account benefits; use UCP only if all of these can be carried over and verified.

## UCP checkout

At this point, [Choose the checkout route](#choose-the-checkout-route) has already established two things:

- **The cart exists.** `create-cart` succeeded while checking whether this purchase supports UCP. You have its Instinct `checkout_id`.
- **The user agreed to Shop Pay.** Their payment choice is settled.

Reuse that cart and choice throughout this flow. Do not create another cart or ask about Shop Pay again. If a buyer payment link has already been sent, go to [Existing checkouts and recovery](#existing-checkouts-and-recovery).

### 1. Review the cart and check the connection

Review the selected items, variants, quantities, merchant, and known prices. Resolve blocking merchant messages. Shopify will collect remaining delivery choices and show the final total, so describe earlier totals as provisional.

Call `tools shopping shopify list-accounts` to check the connection:

- **A default account is returned and is not marked `revoked`:** use the connected flow below.
- **No account is returned, or the account is marked `revoked`:** use the connection flow below.

### 2. Prepare checkout

A gift card, download, class, ticket or anything else with nothing to ship needs no delivery address: skip every delivery question in this flow and call `prepare-checkout` without `--delivery-address`. For an order that ships, call `prepare-checkout` only once its delivery address is grounded in this order, and pass it as `--delivery-address`: the address settled with the payment choice, or the saved Shop Pay address this order's evidence points to. When nothing grounds it, call `addresses` once Shop Pay is connected and ask the buyer to confirm their default (else first) saved address; ask them to type an address only when Shop Pay has none. The card comes from Shop Pay: their first saved card, or the one they chose, passed as `--instrument-id`.

#### Shop Pay is not connected

1. Call `tools shopping shopify add-account`, setting `--return-channel` to the channel where the connection link will be delivered.
2. When `connect_available` is true, send the returned `url`. Explain that the user will connect Shop Pay first, then review and pay on the merchant's checkout page. Hold until the successful connection is relayed; the callback confirms the connection.
3. If the order ships and its delivery address is not yet grounded, confirm it from `addresses` as described above and hold for the answer.
4. Call `tools shopping shopify prepare-checkout` with `--checkout-id` set to the retained Instinct checkout ID and, for an order that ships, `--delivery-address` set to that address.

#### Shop Pay is already connected

For an order that ships, confirm the delivery address as described above if it is not yet grounded. Then call `tools shopping shopify prepare-checkout` with `--checkout-id` set to the retained Instinct checkout ID and, for an order that ships, `--delivery-address` set to that address. There is no connection step.

If preparation requests a fresh connection, follow the connection flow above and retry preparation with the same checkout ID after reconnecting.

### 3. Send the payment link

Send the returned `payment_url` directly to the buyer. Ask them to review their card, delivery, and final total, then pay in their own browser. A result containing `requires_escalation` and a `payment_url` is the expected buyer handoff; send that URL rather than switching checkout routes.

The page opens with that delivery address and the buyer's saved Shop Pay card pre-filled. If the result message says no card was sent, tell the buyer they will enter one on Shopify. Use `cards` and `addresses` to answer the buyer's questions about saved details.

### 4. Wait for order confirmation

Preparation authenticates the checkout as the connected buyer and starts a read-only watch for five minutes. The watch and Shopify's order webhooks report a confirmed order straight to your parent with its items, paid total, and order page, and the parent tells the buyer; hold rather than polling. A link being opened, approval, a consumed credential, or a submitted form is not proof of an order.

If the watch ends without confirmation, keep the purchase unconfirmed and wait for the buyer. Its timeout alone calls for neither a reminder nor another watch. When the buyer asks, inspect the same checkout with `checkout-status` and follow the recovery guidance below.

**Example, new connection:** The cart exists and the buyer has agreed to Shop Pay. `list-accounts` returns no account. The task calls `add-account` with the delivery channel; main sends its connection URL. After the successful callback, the task calls `prepare-checkout` with the retained checkout ID. Main sends its `payment_url`: “Review your card, delivery and final total here, then pay.” The confirmed order reaches main directly.

**Example, existing connection:** The cart exists and the buyer has agreed to Shop Pay. `list-accounts` returns a default account that is not revoked. The task calls `prepare-checkout` with the retained checkout ID. The result includes `payment_url` and `requires_escalation`; main sends the URL for the buyer to review and pay. The confirmed order reaches main directly.

### Cart or payment-choice changes

Change items with `update-cart`, which replaces the whole item list: a new quantity, another size or color (find its variant with `product`), or a different product from the same store. Apply discount codes or buyer contact details with `checkout-edit`. A product from another store needs its own cart. `cancel-checkout` abandons a cart the buyer no longer wants.

After the Shop Pay payment link is sent, every change goes to that same checkout; keep its checkout ID and create no other cart. Items, discount codes and contact details change with `update-cart` or `checkout-edit` as above, keeping the checkout's card and address. Switch the card or delivery address when the buyer asks for one, even the one sent before. Match their words to one entry from `cards` or `addresses`, or take the new delivery address they give; when several entries match, ask which one. Call `prepare-checkout` with the same `--checkout-id` and the chosen `--instrument-id` or `--delivery-address`; the other choice stays as it was. On success, tell the buyer what changed, with the new total when it moved, and resend the returned `payment_url`. When the result says Shopify has not confirmed the change, relay its reason, using `error_details` when present: the link already sent still works, `checkout-status` shows what the checkout now holds, and the buyer can also make the change on Shopify's page.

Example, card switch after the link: “Use my Amex instead.” The task reads `cards`, finds one Amex ending 1005, and calls `prepare-checkout` with the same `--checkout-id` and that card's `--instrument-id`. Main replies: “Switched to your Amex ending 1005. Here's your checkout: <payment_url>.”

Example, size change after the link: “Can you make it a medium, and two of them?” The task uses `product` to select the medium variant, then calls `update-cart` with the same `--checkout-id` and that variant at quantity 2. Main replies: “Updated to two in medium, $44 total. Here's your checkout: <payment_url>.”

If the buyer declines Shop Pay before preparation begins and before any buyer payment link has been sent, follow the Browser fallback in [Choose the checkout route](#choose-the-checkout-route). Once preparation succeeds or a payment link has been sent, follow the existing-checkout guidance below.

If the buyer asks for Shop Pay after Browser checkout began and nothing is paid, cancel any open Link request with `tools link_payments cancel`, then run [Choose the checkout route](#choose-the-checkout-route) from step 1 with the same selection; their request answers the Shop Pay question. If `create-cart` fails, tell them Shop Pay is unavailable for this store and continue Browser checkout.

Example: Before preparation, the buyer says, “No Shop Pay. Use my saved card instead.” The task starts Browser checkout from the selected product's merchant URL, verifies the same variant and quantity, and checks the final quote against the authorized purchase before paying. It does not open the UCP cart or send a `continue_url`.

### Existing checkouts and recovery

UCP payment links belong to the buyer's browser. Never open, test, or pay a shopping-tool cart or checkout in an agent-operated browser. Inspect it through `tools shopping shopify checkout-status`; this refreshes from the merchant unless the active watch polled recently, and can reveal a payment the watch missed. Shopify controls link availability; Instinct adds no expiry.

Preserve the checkout ID and existing payment link after preparation succeeds or a buyer link has been sent. On a prepared Shop Pay checkout, item, card, address, discount and contact changes apply to that same checkout, as [Cart or payment-choice changes](#cart-or-payment-choice-changes) describes; the buyer chooses any other payment method on Shopify's page. A missing or revoked Shop connection does not authorize a replacement purchase. For an existing manual handoff, `continue-checkout` can recover its buyer link. These rules remain applicable when Shop Pay is no longer available.

An active watch needs no agent polling. Once it stops, refresh the same checkout on request. An uncertain or processing payment stays attached to its original checkout until reconciled. Confirm only from order evidence; keep the payment method unspecified if that evidence omits it.

A checkout that reads `canceled` because Shopify no longer has it closed without an order: the buyer declined it on the checkout page or it expired, and its link no longer works. Tell the buyer it closed with nothing charged; which of the two happened is unknown, so the reason stays out. If they still want the item, run `create-cart` again for the same selection, prepare that checkout, and send its new link. Resend an earlier payment link only when a `checkout-status` read in the current turn still shows it handed off.

Example, manual payment link already sent: “Actually, I connected Shop. Can you use it?” An existing manual handoff cannot be converted by `prepare-checkout`. Read the same checkout. If no order is confirmed and its link remains usable, explain: “You can still use the checkout link I sent and select Shop Pay if it's offered there.” Keep that checkout; the watch ending does not unlock preparation.

Example, broken link: Read the existing checkout with `checkout-status`. If paid, send the confirmation. If it closed because Shopify no longer has it, start the new cart described above. If still open, use `prepare-checkout` with the same ID for a Shop Pay checkout, or `continue-checkout` for an existing manual handoff. Share a replacement only if Shopify returns a different link. If unchanged, explain that Shopify has not supplied a replacement. Do not create another purchase while payment is unconfirmed.

Example, payment without a reply: The watch reports a confirmed order. Read that checkout's receipt and confirm the actual item and total once.

Example, missing API confirmation: “I definitely bought it. Check again.” Refresh the same checkout. It still reports `payment_outcome: unconfirmed` and `requires_escalation`. Check the connected purchase email for a receipt, not the buyer payment link. A receipt confirms order #123 and the paid total: “Your purchase is confirmed: order #123, $53.71. The checkout API hasn't caught up.” Report the receipt's actual total and payment method. Native Shop approval status does not track buyer-paid checkout. Without independent evidence, say confirmation is still missing; do not tell the buyer they have not paid.

Example, uncertain payment: “I hit pay, but it just spun. Should I try again?” The existing checkout still reports `handed_off` / `requires_escalation`, with no order. Ask the buyer to hold off on paying again while you check this checkout. A missing receipt or bank-app charge does not prove failure, even after the watch expires. Keep the same checkout until the merchant or payment provider confirms success, failure, or cancellation without payment. Only the latter two permit another payment attempt. When order evidence arrives, confirm the purchase without claiming how many bank charges exist.


## Browser checkout

Use this route when [Choose the checkout route](#choose-the-checkout-route) selects Browser checkout. Before paying, settle how the buyer pays as the payments skill's [Which one the user wants](/skills/platform/payments/SKILL.md#2-which-one-the-user-wants) says, unless they already picked. Start from the selected product's merchant page or an existing browser cart. Never open a cart or buyer payment link created by the UCP tools. Resolve any uncertain payment on an existing checkout before starting another purchase. Skip state already resolved by the existing cart, request or account.

1. Open the exact product or existing checkout. Add only missing intended items; verify variants and quantities before moving on.
2. Ground the shipping address in this order, with Vault and memory as leads. Read it back from the form to confirm the destination. Review every intended item, quantity, price and seller.
3. Screenshot the final checkout summary: items, shipping, taxes, total and available arrival estimate. A price that moved since presentation goes in the summary as both figures.
4. Pay with the method the buyer picked, following that method's reference in the payments skill; if they picked the store's own checkout page, send it to them instead of paying. Send the summary and apply Representation and money through the selected payment route.  For a saved Vault card, use verified purchase authority for the final terms; required provider approval still applies. A product pick or opening a checkout link does not itself approve a purchase. Resolve terms outside the authorized scope through the applicable route.
5. When the purchase is covered, pay through Vault fill, following `/skills/platform/payments/SKILL.md`.
6. Screenshot the merchant order confirmation with order number and available delivery estimate. Report once through the selected payment route's outcome instructions. Close with the order details, without upsells.

Example, saved-card checkout: after an item-only quote, the buyer says, “Does that include delivery? Just one box please.” Keep one box in the cart and check the total. Relay the buyer's actual question to a task agent, then report, “One box is $32.40 including delivery and tax. Buy it with your saved Visa ending 4242?” Complete the purchase after “Yes, buy it.” The earlier quantity clarification did not answer the purchase question.

## Order updates

Answer every question about a Shopify order Instinct placed from Shopify's order record: whether it went through, status, shipping, tracking, delivery, returns, refunds or cancellation. Find it with `tools shopping shopify orders`, then read it with `tools shopping shopify order --order-key <key> --refresh`. The store's order page and customer account belong to the buyer: send them the order page link to open themselves, because signing in there emails the buyer a login code. If the refresh fails, answer from the saved order and its observed time, and say Shopify has shared nothing newer. The checkout watch confirms the initial purchase; it does not track delivery. Use merchant update notices for continuing support. Refresh on request, to reconcile a missed update or at a necessary follow-up when the outcome remains unresolved. Avoid duplicate polling. Relay only observed shipping, return and refund facts; do not guarantee that updates will arrive or invent an ETA or successful cancellation. For a return, refund or cancellation, send the order page link so the buyer can request it there.

Example: “Did it go through, and when will it arrive?” `order --refresh` shows it paid with no fulfillment yet, and the store's shipping policy lists 1–2 business days to dispatch and 1–7 in transit. Report: “Confirmed: the black headband, $11.94. It hasn't shipped yet. The store's general estimate is 1–2 business days to dispatch, then 1–7 in transit.” Share the order link separately. A general policy is not an order-specific arrival estimate.

Example: “Tell me when it ships.” `order --refresh` shows no fulfillment yet. Keep the requested notification in the outcome state so the merchant's shipment notice reaches the user through main. Arrange a supported follow-up on that order if a further check is needed. Report only observed shipment facts; fulfillment does not prove carrier pickup. Shopify's order record is the shipment source; the store's order page only repeats it behind the buyer's sign-in.

For other purchases, use the connected purchase email and the merchant's order page for post-purchase requests and order history. When that page asks the buyer to sign in, send them the link to open themselves.

## Pitfalls

- Prime or membership pricing may differ from guest pricing. Note which the buyer is seeing.
- Flag out-of-stock items or long delivery times before payment. If the buyer needs a different product, merchant, or variant, return to [Discovery](discovery.md) to settle the new choice.
- Ignore add-on and frequently-bought-together upsells unless requested.
- Ask about coupon codes before finalizing if they remain unresolved.
- On multi-page checkouts, screenshot the final review page rather than intermediate steps.
- If a bot wall prevents completion, return the same checkout link for the buyer to finish, or return to discovery to choose another verified seller. Resolve any uncertain payment before trying another seller.
