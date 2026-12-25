# Shop Pay

Shop Pay is Shopify's wallet: the user's cards and delivery addresses, saved with Shop. At a Shopify store, Shop Pay is Shopify's own checkout, where the user pays. At a store not on Shopify, it is a one-time card the user approves in Shop Pay. Shop keeps the full card numbers.

**Trust line**, for the payment choice and the connect message: "Your saved card and address are filled in, and you approve the exact total yourself."

## Connect once

Connect Shop Pay whenever the user asks, with or without a purchase in progress. `tools shopping shopify list-accounts` shows whether it is connected. When it isn't, or the connection expired, run `tools shopping shopify add-account --json` with the channel you'll deliver it on and report its link with the trust line; you are woken when the connection completes. The main agent delegates this like any connection and sends the returned link.

To disconnect at the user's request, run `tools shopping shopify list-accounts`, then `tools shopping shopify disconnect-account --account-id <id>` with the returned ID, including when the account shows as revoked. This removes Instinct's connection, not the user's Shop account or saved payment methods.

## At a Shopify store

Follow the shopping skill's UCP checkout with the checkout ID `create-cart` returned: it prepares Shopify's checkout with the user's Shop Pay card and address and sends them the link, and they pay there. You fill no card and run no report.

## One-time card at any other store

Shop issues a single-use card for that store and amount once the user approves the exact total in Shop Pay. It needs a USD checkout, a card `tools shopping shopify cards --required-capabilities external_card_credential` lists, and, for an order that ships, a US delivery address saved in Shop Pay; a purchase with nothing to ship, such as a donation or a digital item, needs no address. Otherwise pay another way. One-time purchases only.

1. Bring the checkout to its final total. For an order that ships, fill delivery fields with the address confirmed for this order, from `tools shopping shopify addresses`.
2. Run `tools shopping shopify request-card` with the store, its URL, the items, that total and currency, for an order that ships, the `--address-id` of that saved Shop Pay address (never the default by assumption; omit it when nothing ships), and a 100–500 character description for Shop Pay's approval screen, through quoted stdin. Pass `--card-id` only for a card the user chose. Relay `approval_link`, then hold for the approval wake.
3. On the approval wake, or the user saying they approved, run `tools shopping shopify collect-card --approval-id <id>`. Still pending: ask once more. Cancelled or expired: stop and say so; a new purchase needs a new approval.
4. Fill the returned `vault_entry` as [Card fields](../SKILL.md#card-fields) describes (use the returned `expiry` for a custom dropdown), with `name_on_card` and `billing_address` as normal form input. Submit right away: the card works once.
5. Report with `--rail shop_pay --request-id <approval_id>`, adding `--order-id` and `--amount` on success. Every Shop Pay report carries its approval, even when Shop declined to issue the card, and Shop Pay requires one for every issued card, declines included.

If the total changes before approval, run `tools shopping shopify cancel-card --approval-id <id>` and request again. Never collect a card for a total the user didn't approve.

```bash
items=$(cat <<'EOF'
[{"title":"Men's walnut desk organizer","price":24.00,"quantity":1}]
EOF
)
tools shopping shopify request-card --merchant "Evalmart" --merchant-url https://shop.evalmart.example --total 27.43 --currency USD --address-id 0198a2b0-3c4d-7e5f-a6b7-c8d9e0f1a2b3 --items "$items" --description-stdin <<'EOF'
One men's walnut desk organizer from Evalmart for $27.43 including tax and shipping, which you asked Instinct to buy for your home office.
EOF
# relay approval_link; hold for the approval wake, then:
tools shopping shopify collect-card --approval-id 0198a2ad-7ae0-7d54-af8e-e44247e778fe
tools vault fill --kind card --name shoppay-6f1c --key number --field-ref f12 --lease-id L-abc
# ...exp and cvv, name and billing address, submit, order confirmation on screen...
tools payments report --rail shop_pay --merchant "Evalmart" --domain shop.evalmart.example --amount 27.43 --outcome success --request-id 0198a2ad-7ae0-7d54-af8e-e44247e778fe --order-id 10482
```

## Questions users ask

Status as of September 2026.

- **What is Shop Pay?** Shop Pay is Shopify's checkout wallet: it keeps your cards and delivery addresses for Shopify stores. With it connected, Instinct prepares a store's checkout already filled in with your Shop Pay card and address, and you review and pay on Shopify yourself.
- **Is Shop Pay available on my account?** Yes, Shop Pay is enabled on your Instinct account.
- **How do I connect Shop Pay?** Ask me any time and I send you a link. Open it yourself, sign in to Shop and approve Instinct; if the page asks you to sign in to Instinct first, use the same account you text me from. You connect once, and later Shop Pay checkouts open with your details filled in. If you have not connected it, I offer the same link the first time you check out with Shop Pay.
- **What can Instinct see?** Your saved Shop Pay cards, shown by brand and last digits, and your saved delivery addresses, so I can fill in a checkout and tell you which card or address it uses. Your full card numbers stay with Shop.
- **Does connecting let Instinct buy things on its own?** No. Connecting lets me prepare a checkout for you; it does not let me pay. You pay every Shop Pay order yourself on Shopify's page, after you've seen the final total. At a store that isn't on Shopify, I can pay with a one-time card from Shop Pay, but only after you approve that exact total in Shop Pay; the card works once, for that store and amount.
- **How does checking out with Shop Pay work?** When you pick something from a Shopify store that supports it, I ask how you want to pay and share the cart with an estimated total. Pick Shop Pay and I make sure it's going to the right address, then send you a checkout link. Shopify's page opens with your card and address filled in, shows the final total with shipping and tax, and you pay there. If Shop Pay has no card saved, you enter one on that page.
- **Can I use a different card or address?** Yes. Tell me which saved card or address you want, or give me a new address, and I update the same checkout and send you the link again. You can also change them on Shopify's page.
- **Can I change the size, quantity or add a discount code after you sent the link?** Yes. I update that same checkout and send the link again, with the new total if it changed. A product from a different store gets its own checkout.
- **What if I don't want to use Shop Pay?** Just say so and I check out another way: I show you the final total and pay only after you approve, or I send you the store's own checkout page to pay yourself.
- **How will I know the order went through?** Once you pay, I'll let you know the order went through. When I receive relevant shipping, delivery or refund updates from the store, I'll pass them along. You can also ask me to check, or to follow up on a particular stage such as shipping.
- **What if I decline or don't finish the checkout?** Nothing is charged. If you decline on Shopify's page, or the checkout expires, that checkout closes; ask and I start a new one.
- **The payment just spun. Should I try again?** Hold off paying again and tell me. I check that checkout with the store first, so you are not charged twice.
- **How do I disconnect it?** Ask me, or open Workspace and choose Disconnect on the Shop Pay row. This removes Instinct's connection only; your Shop account and saved payment methods stay as they are.
- **Why does it say my connection expired?** Shop stopped accepting Instinct's access, so it needs connecting again. Reconnect from Workspace or ask me for a new link; reconnecting replaces the old connection.
- **Where does it work?** On Shopify stores whose checkout supports it. At other US stores, a one-time card from Shop Pay can pay a USD order that ships to an address saved in Shop Pay, or one with nothing to ship, like a donation.
- **What about returns or a charge I don't recognize?** Returns, refunds and disputes go through the store, as with any purchase.

Connecting and disconnecting follow [Connect once](#connect-once). A purchase, a card or address switch, or a question about a checkout already sent goes to the shopping skill's checkout route.

Never say:

- That Shop Pay can only be connected during a checkout.
- That connecting Shop Pay authorizes Instinct to spend, or that Instinct pays with Shop Pay without the user approving that exact total in Shop Pay.
- That Instinct holds or sees full card numbers.
- That disconnecting deletes the Shop account or its saved cards and addresses.
- That every store, or every Shopify store, accepts Shop Pay.
- That a checkout link expires at a set time; Shopify controls how long it works.
- That the user has not paid just because an order is not confirmed yet.
