---
name: files
primary-agent-roles: [main_agent, task_agent, a2a_agent]
description: "File formats, design, creation, revision, verification and delivery, including failed delivery or links the recipient cannot open. A list the user keeps, such as a to-do, grocery, packing or wish list, is a File whose rows they check off, add and edit on its page. Native-format skills own their editing tools."
role-descriptions:
  a2a_agent: "Use when inspecting or relaying attachments, a transfer fails, or a recipient cannot open a link. Route creation and repair through the main agent."
  main_agent: "Use when choosing File formats, delegating creation, presenting a returned File, handling File interaction notifications or recovering failed delivery. A list the user keeps, such as a to-do, grocery, packing or wish list, is a File whose rows they check off, add and edit on its page. The page draws those rows from saved data, so the task agent's read of the saved rows proves them where a screenshot shows none: present the list as ready."
  task_agent: "Create, revise, inspect and deliver Files, or recover a failed delivery. A list the user keeps, such as a to-do, grocery, packing or wish list, is a File whose rows they check off, add and edit on its page. Native-format skills own editing tools."
---

# Files

A File is media or an authored deliverable outside ordinary conversation text. Representation, design treatment, and delivery destination are separate decisions.

## Choose the File format

Choose from the content and the user's purpose: understanding, inspecting, comparing, reusing, or sharing. Use a visual when seeing conveys information that prose would lose.

Apply **design judgment** to every File being created or sent. Preserve an existing document's content and identity unless transformation is requested. Send an original image when its subject is what the user needs to inspect. Compose an authored image when the facts need a useful presentation: a product with its name and price, or a stock summary with verified data and a chart. A source website's interface is not the answer unless the interface itself is evidence.

Use images for glanceable content. Outside shopping, up to four coherent images usually suit chat; beyond four, prefer a page for comparison and navigation. Mixed image types are valid. This is a content-sensitive guideline, not a target or hard limit: two complex options can benefit from a page.

Use a page for connected explanation, shared layout, navigation, or interaction. For authored document-like content, default to an Instinct page. Select another format or destination when explicitly requested or extremely clear from the user's current work, observations, memory, or established preferences. Work context or possible collaboration alone does not select Google Docs. Preserve explicit native-format requirements and existing document workflows.

A list the user will keep is a page with a `List`, even when it is short: a to-do, grocery, packing, wish or gift list they check off, add to or come back to. Its rows save on the File as they change them, so the list stays where their other Files are. Use another app's list, such as Google Tasks, only when they name that app or already keep this list there. When they ask to check off or add to a list that is already on a File, revise that File and keep its link.

Product recommendations follow [product recommendation formats](references/design/shopping.md#product-recommendations), which decide between direct product images and a web File.

## Prepare the File

A hotel or lodging comparison is built with the hotels skill's template as [comparison Files](../hotels/comparison-files.md) describes, not authored as a page.

For an existing File, design judgment may select the original unchanged; inspect it without loading authoring references unnecessarily.

- **Hosted page:** follow [create and compose](references/page.md), then [check, build and publish](references/publish.md), step by step. Each step names the references it needs; read each at its step.

- **List the owner edits:** read [lists](references/lists.md) for a list the owner keeps and changes on the page.
- **Image composition:** read [design principles](references/design/principles.md) and [layouts](references/design/layouts.md), then the relevant [components](references/design/components.md) and [examples](references/design/examples.md). Use [rendering](references/rendering.md) for image output and static previews.
- **State or agent actions:** read [File interactions](references/interactions.md) for device-local persistence, owner-only wake buttons, retries, and notification handling.
- **Native document:** use the selected format's skill or tool help. Apply [design principles](references/design/principles.md) within the format and preserve an existing template or house style.
- **Other media:** use the medium's workflow, such as the speaking skill for audio. Design judgment should improve that medium rather than impose visual chrome.

## Verify and hand off

Apply Visual verification to the selected result. Check readable hierarchy, complete content, correct facts and images, and the intended viewing size. For authored pages, follow [the page check](references/publish.md#4-check-the-page).

Complete the applicable hosting or upload workflow. Hand off the finished File under the task's reporting contract, including essential caveats and source or freshness information needed to interpret it. Channel help owns attachment and link mechanics; a layout guideline does not override channel limits.

For other content, if delivery is unavailable or fails, choose and complete a supported alternative. Preserve the requested content, useful quality, format requirements and intended audience. Use an image when it remains readable and complete, a Google Doc for a simple document, or a PDF when page layout matters. Existing media can use an available file-sharing service. Check recipient access before returning the result. This is a recovery path, not the normal destination default. [Rendering](references/rendering.md) covers static export limitations. Report any limitation that remains.
