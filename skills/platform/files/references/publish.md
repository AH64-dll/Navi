# Hosted web page: check, build and publish

Steps 4 to 7 of the hosted page path; steps 1 to 3 are in [create and compose](page.md).

## 4. Check the page

Apply Visual verification. Inspect every route at 320px, 390px, and 1280px using the [local renderer](rendering.md#screenshotting-a-web-app); reuse current screenshots only when the source has not changed. At each size, read through the complete route against [Mobile-first pages](design/principles.md#mobile-first-pages), then check complete images and useful hierarchy. Check additional widths when a breakpoint or wrapping problem appears. Finish when every route passes at all three sizes; repair and rerender failed views.

Interactions are checked in the private preview after the build, in step 5.

## 5. Build

Build the project directory with a stable operation ID. Build returns the result as soon as the build succeeds or fails, usually within a few seconds, so no sleep or status call is needed. A build still QUEUED or RUNNING after 30 seconds returns as it stands; check that build's `status` until it finishes. A build is private and does not change the published site. Use diagnostic output to repair failures; never claim publication after a failed build.
Request `file preview` for the successful revision and open it using the browser-use skill. Complete the step 4 checks on this revision before publishing, then exercise each interaction: expansion, controls, keyboard focus, filter resets and empty states, direct routes, and back/forward. Scroll through every photo group and inspect lazy-loaded images, crops, captions, and card widths in their displayed state. Click external links and verify the destination opens while the File remains available. Confirm facts, prices, totals, photos, and links against the source and your checklist. Repair defects and recheck the affected views before publication. For saved state or agent actions, also follow [interaction verification](interactions.md#verify). Static screenshots cannot verify interactions. An inaccessible preview or an unchecked view is a remaining blocker. The URL contains a read-only credential that expires after fifteen minutes; request a fresh one when needed. Keep preview credentials internal; use the canonical File URL for delivery.

Done when the build SUCCEEDED and its revision is the one you checked.

## 6. Publish

Publish the successful immutable revision separately, using the returned current generation and a stable operation ID, with `preview_images` and `preview_description` from that built revision:
- `preview_images`: zero, one or four distinct source-relative paths inside the built revision, such as `src/photos/carry-on.jpg`, the step 2 preview image first: it is the only one drawn. Adding or replacing a source image requires another build. Reserve zero images for an explicit user request or a failed image acquisition/generation attempt; report the latter as a limitation rather than treating a text-only preview as complete.
- `preview_description`: the introduction's first sentence, at most 512 UTF-8 bytes; omit it when the page has no introduction.
- Anyone with the link can see the card, its photo and the description, even when the File is PRIVATE. Choose an image and description safe for anyone with the link to see; select `[]` and omit the description when nothing about the File should show before sign-in.
- A sensitive File (`create --sensitive`) always takes `[]` and no description, so its card shows only its title; publish refuses anything more.
- Supply both on every publish, including updates: pass the desired paths again to retain images, `[]` explicitly selects text-only, and omitting the description clears it. These inputs do not inherit the previous publication's choices.

Apply Hosted File access under Representation and money. A conflict means someone changed publication or access: read current state and resolve the conflict rather than blindly overwriting it. If the card cannot be rendered, because an image is missing or unreadable, the publish fails: check the image against the [card image limits](link-preview.md#choosing-the-images), fix it and publish again.

Done when publish returns the canonical URL and the published revision.

## 7. Return the File

Keep PRIVATE for owner-only viewing. A sensitive File is always PRIVATE, and sharing refuses ANYONE_WITH_LINK; return its `expiresAt`, when it deletes itself, with the URL. Use ANYONE_WITH_LINK only when Hosted File access permits it; anyone with the link can then open and forward it without an Instinct account. Return the canonical File URL under the task reporting contract. There are no email/phone invitations, recipient lists, or recipient-agent wakes. Ordinary revisions and builds must never silently change the audience or publish themselves.

Report the returned access and what it exposes: anyone with the link sees the preview card, and the returned access determines who can open the page. A successful page-image check does not verify a channel's preview. Main owns conversation format; current channel help owns how each channel unfurls a link.

## Limits

Source and output archives each allow 100 MiB and 2,000 entries, including directory headers and repeats. Workspace snapshots contain only regular files, so they allow 2,000 authored files. Each owner may run two builds concurrently; compilation ends after five minutes.
