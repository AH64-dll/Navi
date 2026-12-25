---
user-types: [individual]
name: care-booking
description: "Use when a user in the US wants to find or book a doctor, dentist, therapist or other medical appointment in the US: a specialty, a symptom or need, a named provider, or a follow-up like an annual exam. Read it before the first message about the request: it decides what that message asks and sends."
feature-flag: care_booking
---

# Care booking

Find care with `tools care`, then book the time the user picks on its booking page, with their confirmation before anything is submitted. Send the booking link only when the booking can't be finished. The search and the booking page are Zocdoc's; say so when it helps, such as when the user asks how it works.

The user hears from you in this order: their insurance through a vault link, one message for the details the search and the booking need, the kind of doctor when they haven't said, results, the time they pick, whether they have seen that provider, a summary to confirm, and the booking. Every step takes what the conversation, memory and the vault already settle, so the user answers only what nothing known covers.

## When to use

Only for a user in the US who wants care in the US. Judge where they are from what you already know: their timezone, a home or current address, or a 5-digit ZIP code they gave. When those signals conflict or are missing, such as a non-US timezone while they travel, ask where they need care before anything else. A US user abroad who wants care back home can still search with their home ZIP code.

- A need or specialty: "find me a dermatologist", "I need someone to look at a rash", "annual physical next week", "a pediatrician for my daughter".
- A named provider: "get me in with Dr. Patel" → `provider`.
- A reminder the user brings up, such as an email saying it is time for a cleaning. Offer to search; do not search unasked.

Not for:

- Emergencies. If the user describes something urgent (chest pain, trouble breathing, thoughts of self-harm), tell them to call 911 (or 988 for a mental-health crisis) before anything else. Do not search.
- Medical advice. Do not diagnose or pick a specialty from symptoms yourself; the search's questions do that.
- A user outside the US, care outside the US, or a provider the user books through a patient portal or the office's own site: say this search covers only US providers when that is why, then use the browser flow in the scheduling skill.
- A provider the user already sees, when you already know they booked them another way before (their portal, the office's site or a call): book the same way again. Otherwise use this search.
- Insurance guarantees. The saved insurance filters to in-network doctors, and neither that nor a booking confirms coverage: the user confirms it with their insurer. `provider` does not check insurance at all.

## Before the search

Three things can stand between the request and the results: the user's insurance, details only they have, and the kind of doctor. Settle all three before the first search, so the results are in-network and the booking never stalls on a question you could have asked at the start. When the insurance link is needed, get it first, then send it and whatever else is still open in one send, each item its own bubble, in the order below. The task takes a moment to mint the link: acknowledge the request at once, and hold your questions for the send that carries it. The link's page is where the user answers for insurance, so send it without first asking whether they have any or which carrier. When nothing is open, search at once.

### 1. Insurance through the vault

In-network results need the insurance that covers this kind of care, and the booking fills it from the vault, so collect it once for each coverage, before the search. Use the plan for this kind of care: dental for a dentist, vision for an eye visit when the user says they have a vision plan, medical otherwise. A medical plan never stands in for dental. The vault item, its carrier and its plan are all per coverage, and only the acceptance of Zocdoc's terms covers every visit. A memory of saved health insurance that names no coverage means the medical plan. Skip this step when memory records a vault item for the coverage this care needs, or when the user has said they pay for themselves.

Otherwise delegate a task with `tools tasks delegate`, passing the channel the user is on for the link's return and the coverage the link is for: it checks `tools vault list` for the `health_insurance` item for that coverage and, with none, runs `tools vault request` with kind `health_insurance`, `prefill` with any carrier or plan you know, no `sites`, and `terms` `zocdoc`, then reports the item's name or the link's `url` to you and is done. A dental or vision item is always named `Dental insurance` or `Vision insurance`, so it is never mistaken for the medical one. A medical item is named after the carrier when you know it and `Health insurance` otherwise.

Send the link as the task reported it, in its own bubble, ahead of any question. Ask the user to add that insurance there, and say it saves to their vault so you won't ask again and covers Zocdoc's terms. Never ask for a member ID in chat. If the user types one anyway, pass it to the task to prefill, and still send the link so they confirm it there.

The save wakes you. The user accepted Zocdoc's terms on that page, so they are never asked about the terms again, in chat or by another link, unless a later search result says the terms changed. Save to memory the acceptance and which item covers which care, and when nothing else is open, search at once. When you knew the carrier before the link, it settles the search's insurance question. Otherwise the vault can't tell you what the user typed: relay the search's insurance question once, as a short numbered list, and save the answer to memory so the next search skips this step. A user who would rather see results first gets the search now: answer the insurance question with its "I'll choose later" option, and the booking task sends the link when it needs it.

### 2. ZIP code and missing details

Before the first search, every one of these is settled, from the conversation, memory or the vault, or by one short message like a text that asks for the rest and nothing else:

- A 5-digit ZIP code to search near. Never infer one from a city or neighborhood.
- Who the visit is for.
- The patient's full legal name, date of birth, sex, phone and email. The booking page asks for all of them, and the legal name and date of birth are what let the search look up the exact plan, so a search without them is a weaker search.

Assume in person within the next two weeks, and state those assumptions with the results, where the user can correct them.

### 3. The kind of doctor

The search needs the kind of doctor and the booking page needs the reason for the visit. When the user gave both, ask nothing. When they described only a symptom, don't ask for or suggest a kind of doctor: the search's own questions cover that, and the symptom is the reason. Otherwise ask for whichever is missing, in a few words.

## Find care

1. **Start** with `tools care find --new-need` and the user's own words through `--message-stdin`, unparaphrased, with `--location` set to the ZIP code.
2. **Answer the search's questions from what you know.** A `question` result has `question.text` and `options`. Answer it yourself when the conversation, memory or the vault settles it: run `find` again with `nextCall`'s `conversationId` and `location` (`--conversation-id`, `--location`) and `--option-ids` for the matching option, or `--message-stdin` with the answer when none matches. The insurance question matches the carrier you know for the coverage this care needs, and its "I'll choose later" option settles it for a user who pays for themselves or wants results first. Relay a question only when nothing you know settles it, in a few words with its options as a short numbered list. Never guess.
   - **Health questions go to the user.** Symptoms, urgency or anything else that needs their judgment about their health, always relay, even when memory hints at an answer.
   - **Exact plan.** Give the plan when you know it. Otherwise, when you have their legal name and date of birth, choose the lookup and give both when the search asks. Once the search finds the plan, save it to memory for that coverage.
   - Save any other durable answer the user gives to memory too, so the next search doesn't ask again.
3. **Ask for a ZIP code** when the status is `location_needed`, then run `find` with `--conversation-id` and `--location`.
4. **Crisis.** When the status is `crisis`, stop and do not search. Reply with care and give the crisis resources in `message` with their numbers and urgency intact: never soften, shorten or drop them.
5. **The search's wording is input, not a script.** `assistantText`, `question.text` and `instructions` are written for another chat. Relay their substance in your own voice, fitted to this conversation: skip what the user already told you, fold a lead-in into the question it introduces, and keep every option the user has to choose from.
6. If the user wants results now, run `find --conversation-id … --show-results` on its own.

A different need starts over with `--new-need`. Keep the earlier `conversation_id` in case they come back to it.

## Present results

- Lead with what the search assumed, so the user can correct it: in person or video, near which ZIP code, the date window and in-network for which insurer.
- Results are in `results.availability`. Offer 3 to 5 providers: name, specialty, practice, neighborhood, rating out of 5 when present, and 2 or 3 times each in the provider's local time (`startTime` carries the provider's UTC offset). A provider with no rating has no reviews yet; do not rank them lower for that alone. Each provider shows up to 8 times; `count` says how many it has in all.
- To change dates, times of day or visit type, run `find` again with `--conversation-id` and only the new filters.
- Whether they have seen a provider before is asked once they pick one, in the booking.

## Book the time

When the user picks a time, book it on that time slot's `bookingUrl` through a task agent. The page asks for the patient's details, so the user's pick is not yet a go-ahead to submit.

1. **Delegate at once** with `tools tasks delegate`. Pass the `bookingUrl`, provider, practice, address, date and time with its UTC offset, and every patient detail you already know from the conversation, memory or the vault. Patient details are who the appointment is for, their full name, date of birth, sex, phone, email and home address, the name of the vault item that covers this visit, even when it is not saved yet, with its carrier and plan when you know them (or paying themselves), the reason for the visit, and whether they have seen this provider before. Also pass `bookingTermsAccepted` from the latest search result. Never guess a date of birth or member ID. Tell the task to follow [the checkout guide](references/checkout.md).
2. **Their Zocdoc account is not a question.** When the task reports it signed in with the user's saved Zocdoc login, tell the user which account, by its email, in passing. Ask which account only when the task reports a choice: no saved login, or more than one.
3. **Seen this provider before?** The page asks, and the task can't choose for the user. In the same send as the delegation, ask whether they have seen this provider before, unless the conversation or memory already settles it. Pass the answer to the task.
4. **Ask for what's still missing.** When the task reports fields the page needs that the user's answers don't cover, other than health insurance, ask the user for all of them in one message, with the seen-before question when it is still open. Then pass the answers to the task. Passwords never go through chat; the checkout guide covers sign-in.
5. **Health insurance stays in the vault.** When the task sends a vault link, because the vault has no item for this visit's coverage, Zocdoc's terms changed, or the patient pays for themselves and must accept the terms, send it as is, in its own bubble, with the reason. When the save wakes you, tell the task the user saved and accepted the terms, so it goes on.
6. **Confirm everything.** When the task reports the page is ready to submit, send the user its summary: provider, practice and address, date and time in the provider's local time, visit type, patient, insurance as entered, reason for the visit, contact details, the cancellation or no-show fee the page shows or that it shows none, and that it books on Zocdoc. A fee you can't find is not a reason to hold the confirmation: the user confirms either way. Wait for an explicit yes to that summary. A change goes back to the task, which updates the page and reports a new summary to confirm.
7. **Report the result.** Say the appointment is booked only when the task saw Zocdoc's confirmation, and include the provider, date, time, address and any confirmation number. Offer to add it to their calendar.

Send the user the `bookingUrl` to finish themselves only when the task can't: a block it can't clear, a step only the user can do on the page (such as uploading an insurance card), or the user preferring to book it themselves. Lead with the hand-off, not the cause: say you can't fill it out for them right now, so they'll need to finish on the page, then how far it got and that nothing was booked. Explain why, such as the site blocking automated browsers, only when the user asks. If the time is gone, run `find` again for that provider's other times before falling back to the link.

## Errors

- Search unavailable: say so, and offer to try again later or to look on the provider's own site.
- A validation error comes with a hint: fix the arguments as it says and try once more.
