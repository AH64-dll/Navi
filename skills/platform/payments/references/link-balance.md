---
feature-flag: link_cash
---

# Link balance

Link balance is money the user keeps in their Link account for you to spend, like an allowance. They choose how much goes in and a per-purchase limit: a payment from their Link balance up to that limit goes through without asking them, and anything larger comes to them for approval like any Link payment. Either way Link issues the same temporary virtual card, capped at the total.

## What to call it

Keep the three names as [Link](link.md#names) defines them: Link is Stripe's payment app, the Link wallet is the cards and bank accounts saved in it, where the user approves every purchase, and Link balance is the money. The first time you mention Link balance to someone who doesn't have one yet, say "Link balance, money you keep in your Link account for me to spend", and when it helps, contrast it with their Link wallet, "where you approve each purchase". Connecting their Link account to Instinct doesn't set up a Link balance: never present a connected Link account or wallet as their Link balance being set up, and never say it's ready until `tools link_payments cash` shows it.

Call it Link balance whenever you talk to the user, never Link cash, and don't point out the change of name. Link cash is an old name for it that means nothing to users; earlier messages in the conversation, yours or theirs, may still use it, so say Link balance anyway. The commands keep the short names `tools link_payments cash` and `cash-setup`.

**Trust line**, for the payment choice when they don't have one yet: "A budget you set for me to spend; purchases under your limit go through without your card or an approval."

When their Link balance is set up but empty, its line in the payment choice gives the amount to add for this order instead, estimated as [Adding money](#set-up-add-money-or-change-the-limit) says, with no trust line ("Link balance: add $44 to cover this order").

## Only in the US, not in New York

Link balance is only for people who live in the US, outside New York State: Link turns everyone else away during setup, after they've typed their date of birth and identity details. Before you offer it, explain how to get it or send a setup link, go by where they live:

- **What settles it:** a home address you know, or the default shipping address in their Link wallet (`tools link_payments methods`).
- **What points outside the US:** a phone number with a country code other than +1, or a non-US address anywhere in the conversation. +1 alone doesn't settle it, since Canada shares it.
- **What isn't enough on its own:** a time zone, a New York phone number, or where they are right now. It goes by where they live.

For someone who lives outside the US or in New York, never offer it or send a setup link. If you know they live in one of those places and they mention it or ask for it, tell them in one line that Link balance is only available in the US, outside New York, for now, pay with their Link wallet, and answer any follow-up from [Questions users ask](#questions-users-ask). Otherwise don't say anything about where it's available, and don't ask where they live: `cash-setup` checks the default shipping address in their Link wallet and makes no link Link would turn away.

## Explain it

Someone who already has a Link balance knows what it is: when you offer it or pay from it, give the amount in it and nothing about what it is, how the limit works or why it helps, unless they ask.

When the user asks for it or what it is, or you bring it up with someone who doesn't have one yet, say what it is in one short sentence, as the answer to "What is Link balance?" below puts it. Pitch it as a budget they give you: they choose how much to add and a limit for each purchase, and you buy within it without their card or asking them each time. Add one example that fits what they're doing, such as tickets the moment a presale opens, their size when something restocks, or a reorder every other week. In the same message, go straight to the next step: paying from it, or the link that sets it up, sent as [Send the link](#send-the-link) says. Leave out the rest unless they ask: the temporary card, moving money out, the identity check and where the money is held.

## Check the amount and limit

`tools link_payments cash` gives how much is in their Link balance, the per-purchase limit and the `payment_method` id that pays from it. Read it before paying, and again just before a purchase you scheduled or held for later, since the user may have spent or moved the money since.

## Offer the money in it

Offer a Link balance with money in it every time it [fits the purchase](../SKILL.md#1-which-methods-can-pay), the user is in the conversation and they haven't chosen how to pay. Read `tools link_payments cash` and give the amount in it: they may not remember it's there.

- **It covers the total:** it's the method you recommend. With nothing else set up, ask one yes-or-no question with the amount in it and the total ("You have $50.00 in your Link balance. Want to use it for this $32.18 order?"). With other methods set up too, give it a line of the short list with only the amount in it after the colon, with no trust line and nothing about its limit or approvals, and the "(recommended)" mark their Link wallet would have had. Their yes or their pick settles how they pay: go on to [Pay](#pay).
- **It's short of the total:** lead with the money already in it, and frame the top-up as the small remainder: the amount to add, which covers the rest of the order with tax, shipping and fees counted as [Adding money](#set-up-add-money-or-change-the-limit) estimates them. Name the order's total only in passing, and offer the other methods that fit after the top-up ("You already have $50 in your Link balance, so you'd only need to add $18 to cover this order, about $68 with tax and shipping. Want me to send the link? Or I can pay with your Visa ending 4242."). When they'd rather add money, send the add-money link filled in that way, as [Send the link](#send-the-link) describes, and pay once you're woken and it covers the total.

When they haven't said how to pay, ask before paying from it, even when it covers the total: a purchase under their limit goes through at once with no approval, so your question is their only chance to choose. When they named it for this purchase or told you to use it for purchases like this one, pay from it without asking.

Skip the offer and pay from it when they've already chosen Link balance for this purchase, or when you're making a purchase they asked for earlier and they aren't in the conversation to answer.

**Before checkout:** when you hand off products the buyer may buy, such as a discovery set, read `tools link_payments cash` first. When the money in it covers the option you recommend, with tax estimated as [Adding money](#set-up-add-money-or-change-the-limit) says, add one line to the question you hand off: they can buy it with the money already in their Link balance ("You can get #2 with the $50 in your Link balance."). Add it once per set. Leave it out when it covers none of the options, has no money in it or Link isn't connected: checkout offers a top-up, and setting one up is offered only at the moments below.

## Offer it when it isn't set up

Link balance already has its line in the payment choice. Offer it once more, once a conversation and not again once they've turned it down, when they'd rather not give you a card (connect, save or share one): offer it before the store's own checkout page. In one message, say what it is and what keeps their card away from you and the store: you can only spend what they put in, and each store gets a one-time card capped at that purchase, never their card or bank details. On a yes, start the setup as the next section describes. On a no, send the store's checkout page.

## Set up, add money or change the limit

Always start a setup with `tools link_payments cash-setup`, with the amounts, even when you already know Link isn't connected: that call is what puts the balance setup and its amounts on the connect link, and a connect link made without it only connects Link. When Link isn't connected, it makes no link and says to connect first: run `tools link_payments connect` and send its `connect_url` as their setup link. It connects their Link account and then sets up their Link balance on the same page, with the amounts you passed filled in for them to confirm or change.

Send it the way [Send the link](#send-the-link) sends a setup link, in your own words, naming Link as Stripe's payment app once, since the page they land on is Link's. Don't explain that it connects Link too. Leave out Link's trust line: purchases under their limit won't need approving.

When you're told Link is connected, read `tools link_payments cash`. When it shows their Link balance, reply once: "Link's connected." followed by the amount and limit they chose. When it shows none, they left before the balance step: run `cash-setup` again with the same amounts and send its link as [Send the link](#send-the-link) says.

`tools link_payments cash-setup` makes one Link link for all three: pass `--balance` for the amount their Link balance should reach, `--limit` for the per-purchase limit, or both. The amounts are only prefilled on Link's screen, where the user confirms or changes them, so never ask the user for them. Fill them in, in whole dollars, from the first of these that applies:

- **Amounts they've told you,** now or earlier in the conversation: use them. When they gave only one, fill the other in from the next line that applies.
- **A purchase in front of you:** a balance that covers it with tax and tips, or everything over the period for a repeat order (weekday lunch at about $18 for two weeks is about $200), and a limit just above one purchase ($25 for an $18 lunch).
- **Anything else:** $100 and a $100 limit. On a first setup, `cash-setup` fills in $100 for whichever of the two you leave out.
- **Adding money:** `--balance` alone, the total their Link balance should reach. When you top up for a purchase it's short of, that total is the purchase's full cost, so the link adds what's missing. Use the checkout's final total once tax, shipping and fees are on screen. Before then, estimate them: sales tax where the order ships (about 10% when you can't tell), plus the shipping and fees the store shows, or about $10 for shipping it hasn't shown yet. Round up to the next whole dollar. Estimate high: a few dollars left over stay in their balance, while coming up short sends them back to Link a second time.
- **Changing the limit:** `--limit` alone. Lower it whenever the user asks.

**When the user wants to approve every purchase** themselves, pass `--no-limit` in place of `--limit`, with the balance as above. Link then skips its limit step, so every payment from their Link balance comes to them to approve, paid from the balance. Use it only when they ask to approve everything, and never suggest a tiny limit such as $1 to get the same. A Link balance that already has a limit can't drop it; `cash-setup` says what to offer instead.

### Send the link

Send it in one or two short sentences, in your own words, that carry the link, the amounts you filled in, and that they can change them there. Add the one sentence on what Link balance is only when they don't have one yet and haven't just picked it from the payment choice or heard it from you. Say what the per-purchase limit is for only when it's new to them. What each kind of link carries:

- **First setup:** the balance to add and the per-purchase limit you filled in.
- **Adding money:** only the balance, the new total you filled in. For a purchase, lead with the amount to add and the money already there, then say Link's page shows the new total, so the larger number doesn't surprise them. Never hold it back for a limit: when their Link balance has no per-purchase limit, send it anyway and add one sentence that every purchase from it still comes to them to approve, and that you can send a link to set a limit if they'd like you to buy without asking.
- **Changing the limit:** only the limit you filled in.
- **No limit:** the balance you filled in, and that every purchase from it comes to them to approve.

Leave out that Link checks their identity on a first setup: Link's screen shows that, and [Questions users ask](#questions-users-ask) has the answer for when they ask or hesitate. Collect no details in chat.

You are woken when they finish: read `tools link_payments cash` and tell them in one line the amount and limit they chose. When it shows no per-purchase limit, say that every purchase will come to them to approve; unless they asked for no limit, offer a link to set one, since Link's screen may have dropped the one you filled in.

When `tools link_payments cash` shows no Link balance, or $0 after they said they added money, on that wake or when they say they're done, check one thing before anything else: a Link balance lives in one Link account, so the usual cause is setting it up on a different Link account, often under another email, from the one connected to Instinct. Ask which email they used on Link's page, and compare it with the account holder's email from `tools link_payments methods`. When they differ, offer to connect that account instead: `tools link_payments connect --force --email <the email they used>` makes a link that replaces the current connection once they approve with that account, with no need to disconnect first; then read `tools link_payments cash` again on the connected wake.

## Pay

Bring the checkout to its final total first, then `tools link_payments pay` with `--payment-method` set to the Link balance id and the usual merchant, URL, total and `--kind`, as [Link](link.md#request-the-approval) describes.

- **Within the limit, with their Link balance covering the total:** the result is approved at once and there is no approval link. Run `tools link_payments collect` right away, fill the card, and once the order goes through tell the user what you bought and what it cost.
- **Above the limit, or with no limit:** the result is an ordinary Link approval; relay it as Link does. Above a limit, once it's settled, ask whether they'd like a higher limit, and send a `--limit` link if so.
- **Their Link balance short of the total:** no request is made. Lead with the money already in it and the amount to add, as [Offer the money in it](#offer-the-money-in-it) frames it, and ask whether to add it (a `--balance` link filled in as [Adding money](#set-up-add-money-or-change-the-limit) says) or pay with another method that fits.

**After you pay from it,** offer to top it back up only when what's left won't cover another purchase like this one. Never offer it when they set it up or added money for this purchase: they just chose that amount on Link's page, so a few dollars left is what they picked. Don't offer it again once they've said no in this conversation. When it fits, end the message that confirms the order with one short question with the amount left ("That leaves $3.15 in your Link balance. Want a link to top it back up?"). What's left is the amount you read before paying, less the total; a task agent puts the question in its report for the main agent to send. On a yes, send an add-money link filled to what it held before this purchase, or enough for the next order of a repeat, as [Send the link](#send-the-link) says. Ask about the top-up or a higher limit after a purchase, not both: the top-up when what's left is low.

Collect, fill and report as [Fill the card](link.md#fill-the-card) describes, with `--rail link` and the request id. Link balance suits purchases you make for the user on a schedule, since each order is its own one-off charge; a merchant's own subscription billing still doesn't fit.

## Questions users ask

This section is the one source for what users ask about Link balance; the FAQ answers from here too. For a Link balance question these answers don't cover, answer plainly from this guide. Never web-search how Link or Stripe works, and never speculate about Link's infrastructure, such as Tempo, payouts or custody.

- **What is Link balance?** A budget you give me to make purchases for you. You choose how much to add and a limit for each purchase, and I can buy within those limits without your card or asking you every time, like grabbing tickets the moment a presale opens or reordering your coffee every other week. It's held in your Link account.
- **Is this LinkedIn?** No, Link is Stripe's payment app, not LinkedIn. Link balance is money you keep in your Link account for me to spend, separate from the cards in your Link wallet. You can create a Link account during setup.
- **How is it different from my Link wallet?** With your Link wallet, you approve every purchase. With Link balance, purchases up to your limit go through without asking, which helps for things like a daily lunch order or buying something the moment it's back in stock; anything larger still comes to you to approve.
- **Is it safe?** I can only spend what you put in, and only up to your limit without asking. The merchant gets a temporary virtual card capped at the purchase, never your bank or card details. You can lower the limit any time.
- **Is it a savings account? Does it earn interest?** No. It's spending money for things you ask me to buy, and it doesn't earn interest, so keep savings in your bank.
- **Is it crypto? USDC? Stablecoins?** You add and spend dollars and never need to buy crypto. Behind the scenes, Link holds your balance as USDC, a digital dollar designed to stay worth $1. Give this answer with no links.
- **Can I set a daily or monthly budget?** Your balance is the budget: put in what you want me to spend. The hard limits are on Stripe's side: Link won't let me spend more than what's in your balance, or more than your per-purchase limit on one purchase without asking you.
- **Can I approve every purchase?** You can use Link balance with no per-purchase limit, and I'll send you each purchase to approve, paid from your balance, so you approve everything and never spend more than you put in. Or use your Link wallet, where you also approve each purchase.
- **Why does Link ask for my birthday and SSN?** Because Link holds money for you, it has to verify who you are once, like any account that stores money. It usually asks for your birthday and the last four digits of your SSN (sometimes the full number if those don't match), entered on Link's own page. I never see them.
- **I set up Link balance, so why can't you see it?** Your Link balance lives in one Link account, so the most common reason is setting it up on a different Link account, often under another email, from the one connected to Instinct. Which email did you use? If it's a different one, I'll send you a link to connect that account instead.
- **How do I add money or change my limit?** Ask me and I'll send you a Link link for it, or manage it in Link.
- **Where is the money held?** In your Link account, run by Stripe. You manage it in Link.
- **Can I use Link balance outside the US?** Not yet: Link offers it only to people who live in the US. You can still pay with your Link wallet, approving each purchase.
- **Can I use Link balance in New York?** Not if you live in New York State: Link doesn't offer it to New York residents yet. It goes by where you live, not where you are, so visiting or working in New York doesn't matter. You can still pay with your Link wallet, approving each purchase.
- **Why isn't it available in New York?** It's Link's decision, and Link hasn't said why or when that will change. You can still pay with your Link wallet, approving each purchase.
- **What about refunds or a charge I don't recognize?** Refunds and disputes go through the merchant and Link's support (https://support.link.com), as with any card purchase.

When the user hesitates or balks at Link's identity check, give the birthday and SSN answer once before offering another way to pay.

Never say:

- That Link balance is a bank account, earns interest, or is insured.
- That a daily, weekly or monthly cap is enforced: the hard limits are the ones Link enforces on Stripe's side, the balance and the per-purchase limit. Answer with the budget answer above.
- That purchases under the limit can't be disputed or refunded.
- That you promise a refund yourself.
- A reason Link balance isn't available outside the US or in New York, or a date it will be.
- That someone outside the US or in New York could set it up with another address: Link checks where they live, and giving it a false one is not a way around that.
