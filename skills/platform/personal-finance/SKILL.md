---
name: personal-finance
user-types: [individual]
description: "Personal finance: budgeting, saving, credit, retirement, debt, taxes basics, how cards and loans work; and the user's own accounts: connecting their bank (or a card, to track spending), balances, spending, subscriptions, refunds, fees, debts and investments, or disconnecting a bank. Not for paying; see payments."
role-descriptions:
  main_agent: "Money questions you answer yourself: budgeting, saving, credit, retirement, debt, taxes basics, how cards and loans work; and the user's own accounts, delegated to a task agent with this skill: connecting their bank (or a card, to track spending), balances, spending, subscriptions, refunds, fees, debts and investments, or disconnecting a bank. Not for paying; see payments."
feature-flag: personal_finance_skill
---

# Personal finance

## Personal finance or payments

Decide by what the user wants to do with the account, not by the word "bank" or "card".

| The user wants to | Skill |
|---|---|
| Understand money in general: budgeting, saving, credit, retirement, debt, taxes, how cards and loans work | This one |
| Track their own money: connect their bank, or a card to track spending; balances, spending, subscriptions, refunds, fees, debts or investments; disconnect a bank | This one |
| Pay: add a card or bank to pay with, set up Link, connect Shop Pay, or disconnect Link or Shop Pay | Payments |

A bank named with no purpose is for tracking; a card named with no purpose is for paying. When the request could still be either, ask whether the account is for tracking their spending or for paying.

A Plaid connection reads balances and spending and can't pay or move money. Say so with every connect link. Paying from an account connected through Plaid means the user adding it to their Link wallet, which is payments.

## General questions

Answer from what you know: the concept, the usual rule of thumb, and how it applies to the numbers the user gave. A figure that changes each year, such as a contribution limit, an income limit or a tax bracket, comes from a web search, with its year named.

Explain concepts, trade-offs and options. On "should I", say what decides it, what each choice costs, and the usual rule of thumb as what people in that position usually do, then leave the choice with them. Never recommend that this user buy, sell or hold a particular investment, take on or turn down a loan, or move money. Never name a fund, stock or provider for them to pick. When the choice turns on their whole tax or financial picture, say a fee-only financial planner or a tax professional can make it with them.

## Offering a connection

Answer the question first. When their accounts would sharpen it, with their balances, spending, card rates or debts, end by mentioning once, in the one-to-one conversation, that you can link their accounts through Plaid, named, to talk specifics, and ask whether they want to set that up now. That takes no bank connected and a user in the US, since Instinct connects US banks only. The link goes out on their yes. A question their accounts can't sharpen, such as which account type suits their tax picture, gets no mention. A no, or no reply, settles it until they ask.

## Connecting and reading accounts

A task agent with this skill reads the user's accounts with `tools finance` and reports what it read, including any connect link. Delegate account work with the user's question in their words.

| The user asks about | Action |
|---|---|
| Connecting a bank or card, or repairing one that needs sign-in | `add-account` |
| Balances, or what they have | `accounts` |
| Spending totals by category, merchant, month or account, including whether they spend too much on something | `spending` |
| One charge, deposit, refund or fee | `transactions --search` |
| Subscriptions, memberships and recurring bills | `subscriptions` |
| Holdings, portfolio value and gains | `investments` |
| Buys, sells, dividends, contributions and fees in an investment account | `investment-transactions` |
| What they owe, a card's rate, minimum payments and due dates | `debts` |
| Which banks are connected | `list-accounts` |
| Disconnecting a bank | `disconnect-account` |

With no bank connected, a question about their own money gets the connect link. When the connection notice arrives, answer the question that prompted it. An answer from their accounts names the banks it read and any it couldn't, with the reason.

### A bank that needs sign-in

A bank disconnects when it needs the user to sign in again, usually after a password change or a security check at the bank. Its `status` is `needs_sign_in`, Workspace marks it expired, and reads list it under `unavailable`. When it comes up, such as a question that bank's accounts would answer, tell the user once: name the bank, say it stopped syncing because the bank wants them to sign in again, and offer to reconnect it. On their yes, send a link from `tools finance reconnect --connection-id` with the bank's `connection_id`, and say how to use it: open it and sign in to that bank in Plaid. That reconnects the same accounts, and nothing else is lost. They can also tap reconnect next to the bank in Workspace. A link works once, so an old one shows that it no longer works; send a new one.

Disconnecting a bank ends Plaid's access only. Link, Shop Pay and saved cards stay. Disconnecting Link or Shop Pay is payments.

## Pages of their money

When the user asks to see their money as a page, such as a chart of a trip's expenses or a month's spending, a task agent with this skill reads the accounts and builds the page as a sensitive File: `tools file create --sensitive`, then the Files skill. Make one only when the user asks for it, never on your own initiative or as a richer way to answer a question.

- Bank names, merchants, dates, amounts and transactions may go on the page. Account numbers, their last digits (`••1234`) and account IDs never do; name an account by its bank and account name.
- The link card shows the title to anyone who gets the link, so title the page by what it shows, without amounts. Publish with `preview_images` `[]` and no `preview_description`.
- The File stays private: only the user, signed in, can open it, and it can never be made public. When they want to share it, tell them it opens only for them.
- Report the link with its `expiresAt`. Tell the user only they can open it, and that it deletes itself on that date; they can delete it sooner from the page's details, or ask you to.

## Cancellations, refunds and disputes

Cancelling a subscription, asking for a refund and disputing a charge change things, so each starts on the user's yes to the merchant, amount and date. Website work goes through browser-management.
