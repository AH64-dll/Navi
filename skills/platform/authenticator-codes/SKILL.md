---
user-types: [individual]
name: authenticator-codes
description: "Use when setting up or managing an authenticator, handling an authenticator-app challenge, or coordinating an unresolved MFA step. Ordinary sign-in and accessible email-code flows use browser-use authentication guidance."
primary-agent-roles: [main_agent, task_agent]
---

# Authenticator codes

Complete the user's original task after authentication. Use ordinary browser tools and Vault tools throughout; setup does not require a separate capture feature or a user-operated setup wizard.

## Main-agent delegation

For authenticator setup or an MFA challenge that needs coordination, delegate the authorized outcome; the task agent classifies the actual challenge and owns the browser/Vault operations below. A previous phone approval or manually relayed code is context for that challenge, not a standing instruction to relay every future MFA challenge. Do not impose an extra approval before independent enrollment already authorized by the user.

Apply the states below when assigning work and reporting progress. Ask only for the concrete step the task cannot perform, identifying the service, intended account, delivery method and what the user's action will unblock. Never promise to forward every MFA challenge before inspecting it. Do not promise that a first manual code will be the last until independent enrollment succeeds.

## Determine the current state

Track the service's enrollment and Vault's setup separately. The user having an authenticator on their phone does not mean Vault has its setup key. A populated Vault field does not prove the service accepted enrollment. Classify from the current page, matching Vault metadata and observed confirmation; treat unknown state as unknown. Reclassify after each completed step or resumed session.

| Observed state | Task action | Completion or next state |
| --- | --- | --- |
| Already signed into the intended account | Continue the original task. If authenticator setup was requested, inspect security settings without signing out. | Deliver the requested result; handle enrollment separately if still needed. |
| Password required; matching Vault password exists | Fill that account's password. For SSO, use the identity provider's matching login. | Inspect the resulting page; successful password submission is not proof of completed sign-in. |
| Password required; matching password missing | Mint a `tools vault request` link for the password, with `--sites` set to the site, and report it to your parent. Do not speculate about cross-site password reuse. | Once saved, resume the same sign-in without asking the user to repeat their original request. |
| Authenticator challenge; matching Vault setup exists | Generate and fill `totp_code` using the procedure below. | Service acceptance confirms the key works for this account; continue the original task. |
| Authenticator challenge; Vault setup missing | Inspect offered alternative verification methods. Use an accessible authorized email inbox if available. If the only usable method is the user's existing phone authenticator, ask the parent for one current code. | After initial access, inspect enrollment options for future use. The supplied code is transient and cannot create a Vault setup. |
| Authenticator not enrolled, or the site requires first-time enrollment | Follow enrollment below within the user's authorized setup scope. | Save the setup, then confirm enrollment at the service. |
| Setup saved; enrollment confirmation pending or interrupted | Inspect the service's current state. Complete the confirmation if pending; if already active, verify with a generated code when challenged. | Mark the workflow ready only after observed acceptance. Preserve a possibly active key while resolving uncertainty. |
| Code rejected | Check account, challenge issuer, method and input layout; follow the bounded retry below. | Acceptance resumes the task. A second rejection requires diagnosis or another available sign-in method, not an MFA reset. |
| Service only offers replacement, recovery or an admin-controlled setup | Follow the phone-access boundary below. Continue the original task through existing access when possible. | Report the specific setup limitation separately from whether the original task succeeded. |

Match the Vault item to the issuer of the actual challenge. An SSO provider's MFA uses the provider's login; a service's additional MFA after SSO uses the service's login. Do not infer the issuer from how sign-in started or infer TOTP from six digits alone.

## Verification outside Vault TOTP

Read email codes through an available authorized inbox. SMS codes sent to the user's personal phone require the user to relay the current code; the hosted Instinct texting line does not expose their personal text inbox. Push approvals and hardware keys require the corresponding user action unless an available authorized tool can perform it. Recovery codes are a separate method, not authenticator setup keys. Never store any of these transient codes in `totp`.

Inspect available alternatives without asking permission to view them. Do not trigger a reset or recovery while inspecting. If the user must act, preserve the browser position and ask once for the smallest necessary action. On their reply, resume directly; if their code expired, explain that and request a fresh one. Do not repeatedly resend codes or reminders without a reason.

Report completion of the original task and authenticator readiness accurately. Enrollment confirmation supports future TOTP use; it does not guarantee the service will never request another phone, email or device check. Verify a fresh sign-in when requested without discarding the only working session before setup is confirmed.

## Task-agent sign-in

1. Follow the browser-use authentication reference: check the existing session, intended account, and actual service or SSO provider domain. Distinguish an authenticator-app code from email/SMS codes, recovery codes, push approval, or a security key. Six digits alone does not identify TOTP.
2. List Vault logins and select the intended account. A populated `totp` field means a setup key is stored; it does not prove that the service accepted enrollment.
3. Find the challenge input. Fill with `tools vault fill` using `kind=login`, the matching entry name, and `key=totp_code`. Pass `field_ref` for one input, or `field_refs` containing all six/eight digit-box refs in order. One code fills the whole group. Never request or fill the stored `totp` key itself.
4. Submit promptly unless the page auto-submits, then verify successful authentication and account identity. Continue the original task.

The tool waits out a nearly expired code before filling. If the service rejects it, inspect the account, method and input layout. Clear stale partial input by refilling the full group. If a code may have expired or been used, wait the fill result’s `next_code_in_seconds` plus one second for the next time step and retry once. Repeated fills within one step generate the same code. A second rejection is a setup/account/clock issue to resolve, not a reason to hammer the form or reset MFA.

## Enroll when setup is missing

1. Use an existing authenticated session or complete the site's available sign-in method. If the current authenticator is only on the user's phone, ask the parent for that one current code or a user sign-in. A current code cannot reveal the underlying setup key. Authy does not provide a general seed-export path.
2. Navigate the service's security settings. Prefer adding a separately named authenticator for Instinct when supported. Inspect the actual page and, if needed, the service's current official instructions. Ramp, Carta and SSO providers can expose different enrollment controls; do not assume support from the brand name.
3. Prefer the site’s “Can’t scan?” manual setup key. For QR-only enrollment, obtain the shown QR image or a screenshot with ordinary browser/file tools and decode it with a QR decoder in the workspace box, where screenshots land under `/downloads/` (such as zbarimg or OpenCV); do not guess the key from the visual pattern. A standard QR contains an `otpauth://totp/...` URI. Preserve its algorithm, digit count and period by saving the complete URI. For a manual key, defaults are SHA1, six digits, 30 seconds; if the site specifies other settings, include them in the URI. Vault supports SHA1/SHA256/SHA512, six/eight digits and periods 15–120 seconds. HOTP, proprietary Authy tokens, push approvals and security keys are different methods.
4. Save through `tools vault update` on the existing login (or `tools vault create` with `--sites` set to the service's domain if absent), setting only `fields.totp` to the setup key or URI. Use the command's structured input; keep secrets out of chat, summaries, filenames and ordinary notes. This is the site's enrollment secret obtained during authorized browser work. It may pass through your browser observations and write arguments; Vault returns only metadata.
5. Fill the site's confirmation with `key=totp_code`, submit and verify the service confirms enrollment. For two consecutive confirmation codes, wait for the next period before the second fill. If setup is canceled, explicitly clear the newly added `totp` field with an empty string. If interrupted, inspect the service state on resumption; do not treat the save as confirmation or remove a key that may already be active.
6. Resume the original task. Report that future authenticator challenges can be handled and describe any remaining user action without including secrets.

## Preserve the user's phone access

Adding an authenticator within an authorized setup task can proceed agentically. If the only path resets/replaces the existing authenticator, disables MFA, or uses account recovery, explain the concrete effect and obtain authorization for that change. Do not replace a working Vault key just to troubleshoot a failed code.

A standard TOTP seed can be shared by Authy on the phone and Vault. When a site permits only one seed, coordinate enrollment of the same setup QR on the user's phone before completing replacement. A new, independently registered authenticator needs no phone scan. Never promise the phone remains usable after a seed reset without verifying how the site handles its authenticators.

An organization may prohibit additional authenticators or require admin approval; report that specific blocker.
