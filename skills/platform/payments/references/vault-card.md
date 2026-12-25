# Saved vault card

A card the user saved in their Instinct vault. It pays any checkout, including subscriptions, other currencies and totals past a wallet's limits, and Instinct fills it at checkout after the user confirms the purchase.

**Trust line**, for the payment choice and the save link: "Your card is encrypted in your Instinct vault, and I confirm the total with you before paying."

## Pay

1. `tools vault list --kind card` shows the user's saved cards: name, last four digits, expiry (`exp`, MM/YY) and which fields are filled. Ask which when several could apply.
2. With none, or one missing a field the checkout needs, run `tools vault request --kind card --sites none` with a card name; report the returned URL verbatim with the trust line and wait for the completion wake. A vault card is the user's to reuse at any checkout, so leave it whole: ask for every field of a card new to the vault, and pass only the missing `--fields` of one already there. Never take card details in chat.
3. Confirm the final total with the user, then fill the card as [Card fields](../SKILL.md#card-fields) describes, submit, confirm the order on screen, and report with `--rail card --vault-entry <name>`.

## Questions users ask

- **How is my card stored?** It is encrypted in your Instinct vault. I fill it into a store's checkout without it passing through our conversation, and its real number is entered at the merchant for each purchase.
- **Will you pay without asking?** No. I confirm the purchase and its total with you before paying with a saved card.
- **How do I add, change or remove a card?** Ask me and I send you a secure link to save it, or manage your cards on the Vault page. Never send card details in a message.
- **How does it compare with Link?** With Link, your card stays with Link and each purchase gets a temporary card capped at the amount you approved. A saved card works anywhere, including subscriptions, but its real number reaches the merchant. Neither method eliminates fraud or disputes.
- **What about refunds or a charge I don't recognize?** Refunds and disputes go through the merchant and your card issuer.
