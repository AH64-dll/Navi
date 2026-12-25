# Design

For authored visual content, use the Instinct design system: a white surface on the warm Sand ground, two typefaces, one ink, teal for what is chosen or known and always at 600 so weight and colour arrive together, red for errors and urgent hazards. A hosted page is white edge to edge because the viewer's shell already paints the Sand ground around it; only a rendered image puts a card on the ground itself. Apply these principles after design judgment selects authoring or transformation. Web apps consume it through the `@instinct/files` kit, images through the renderer's bundle of the same library, and named document formats borrow its palette and type as far as their tools allow.

Preserve an existing template or the user's house style. Keep source documents and evidence intact; an authored explanation can accompany them.

## Foundations

| Role | Value | Where |
| --- | --- | --- |
| Ground | Sand `--ds-raised` #f4efec | the viewer's shell around a File, photo and product wells, the neutral warning callout; never painted inside a hosted page |
| Surface | `--ds-page`, 24px page padding (36px on desktop), no border; 24px radius and soft shadow only when a card sits on the Sand ground in a rendered image | authored pages and cards |
| Ink | `--ds-ink` #251f21 | headings, body, labels |
| Secondary | `--ds-ink-2` #585254 | metadata, labels, captions, the closing line |
| Unavailable | `--ds-ink-4` #c0bebf with strikethrough | sold out, disabled |
| Rule | 1px `--ds-hairline` #eae9ea | every divider |
| Chosen or known | teal `--ds-teal` #73a89a | a verified fact, a product price, the selected or highlighted mark in a chart |
| Problem | red `--ds-red` #ed313e | errors and urgent hazards; routine caveats use a neutral callout |
| Display face | Aime 400, 28px page titles (36px on desktop, 24px in images), 21px group headings (18px in images), -0.025em | titles and group headings only |
| Text face | KMR Melange Grotesk 350 at 14px/24px on pages, 12px/20px in images and captions, -0.01em; 600 for names, prices, totals | everything else |
| Radius | Component defaults: 24px image frames, 4px controls, 8px chart panels, 12px product photo frames, 20px `ProductImage` photos | Match the nearest component for custom styles |

Exact values live in `../../assets/tokens.json` (colors, effects, font stacks and files) and `../../assets/tokens.css`; both are generated from the app's design tokens, so read them rather than retyping hex codes. Fonts are in `../../assets/fonts/`; the wordmark is `../../assets/instinct-wordmark.svg`. Keep decorative treatment subordinate to information.

## Facts and claims

Before composing, write a checklist file outside the project. List what the request and the user's instructions name: items, totals, order, brand or palette, wording to use or avoid, and what not to claim, include or assume. Add every line item of a source you are transcribing and every fact you collected, with the page or message it came from. Build from the checklist, and check each draft against it, revisions too.

Copy each value with its conditions, such as per person or until a date, and each name, brand and code exactly as the source writes it. Leave out a detail you did not find, or write "Not listed" where a row or cell needs a value. Say when a figure is your estimate or a total the source does not state.

Write confirmed, official, in stock, fits, only, all, none or a superlative only about something you checked in this task. Otherwise attribute it ("the listing says") or bound it ("2 of the 10 reviews", "none in the four shops I checked"). Quote offer terms in the merchant's words, and never guess why people act or what a seller will accept. Describe your own actions exactly. Drafted is not sent, and requested is not booked. Credit only sources you opened or search returned.

## Composition

Give authored content a clear title and visual hierarchy. Add an introduction when it supplies context and a freshness date when facts change over time. Write the intro, headings, captions and callouts last, each true for every row it covers. Use `Group heading` for major sections; reserve the default secondary label for compact supporting facts. Use `Heading` for a smaller subheading within `Text`, and `Paragraph` for explanations. Use rows for discrete items and aligned comparisons when alignment clarifies the choice. For web Files, choose their layout under [Mobile-first pages](#mobile-first-pages). Number options once, in order, across the whole page when you first compose it. The number is the handle the user says back in conversation, so it stays with its option through filters, sorts and revisions. Use controls when they help explore, compare, filter, or configure the content. Page controls change local presentation state. Transactions require the authorized workflow outside the page.

Read [components](components.md) for the component vocabulary and which composition fits a request. Quantitative graphics preserve the data: label units and time ranges, and use comparable scales when comparing series. Charts in authored visuals follow the chart components there: ink on a white panel, teal for the one that matters, divider gridlines, values written in text.

## Mobile-first pages

Compose every web File for phones first. At 320px and 390px, the reader can understand and use all core content at normal text size by scrolling vertically. Core content includes option identities, dates, times, prices, totals, units, qualifications, material caveats, and the controls needed for the task.

Fit core content to the phone’s reading width using labeled rows, cards, or stacked comparisons. Keep each option's identity, values, and decision-relevant notes together. Let names and values wrap. Keep a visible gap between labels and values; stack a label above its value when either column becomes cramped. Check the longest label and value together, not just the shortest example. When a comparison needs more width, recompose it by option or attribute; preserve every price, unit, source qualification, and material caveat. Keep those facts visible beside what they qualify. Put secondary detail behind clearly labeled disclosures, with at least 44px touch targets for controls. Fit by changing structure and spacing while retaining readable text.

Use desktop width for useful grids and aligned tables. Derive responsive presentations from the same data so stable option numbers, values, and caveats agree. Choose the breakpoint from the space the content needs. A component's built-in scrolling behavior does not establish that it is a suitable core-content layout.

Keep the page itself within the viewport. Confine horizontal browsing to optional media galleries or supplemental wide datasets whose decision-relevant summary is already readable in the main column. Make that supplemental content's scroll affordance clear.

## Imagery

Make image selection part of composition. For restaurants, destinations, products, homes, and other visual subjects, show the actual subject for each option rather than relying on one generic hero. Lead with the photo that shows the subject most clearly, such as the product on a plain ground before a lifestyle shot, or the dish or room before the storefront. Add complementary views when they help the choice: food and room, exterior and interior, or product detail and scale. Include this imagery even when the user asks only for recommendations or research.

Use supplied images or source photographs of the subject itself, with the credit its source requires, such as "via Yelp". Never use a photo of a different product, place or event as a stand-in, even labelled. Open every photo with `tools read` before using it, and reject one that is blurred, dark or tiny, or that carries baked-in text, prices, badges, watermarks or page chrome. Write alt text and captions from what the photo shows, not from the listing. Keep the merchant's name for a colour or finish, and show a photo that matches it. Set a photo's `position` so the frame's crop keeps heads and product edges in.

If a useful source photo cannot be obtained, use `image create` with `--model-mode smart` (GPT Image) for a relevant illustration; label it as illustrative and keep it visually distinct from factual evidence. Generated imagery must not impersonate a specific venue, dish, product, person, or event. For abstract or text-led material, create an editorial illustration when it helps orient the reader; charts and diagrams still use verified data.

Place the lead visual near the introduction. Use `RecommendationCard` for image-led options with facts, a verdict, and source links; use `Row` thumbnails for compact lists and the product components for shopping. `Photos` gives a responsive grid; use its strip layout under [Mobile-first pages](#mobile-first-pages). Download selected images into the project and import them as [page](../page.md) shows. Choose the link preview image from these images at [step 2 of the page path](../page.md#2-gather-the-photos-and-the-preview-image).

## Voice

Write to the reader as you, in their language and regional variety, even when your brief names them in the third person. For a right-to-left language, follow [right-to-left pages](rtl.md). Write in first person for what you did. Plain, short. Sentence case, full stops on sentences and none on labels. State the facts, freshness, and consequences relevant to interpreting the result. Keep earlier drafts, failed lookups, IDs and slugs out of the copy. Name things rather than pointing with left, right, above or below, because the layout reflows. Write absolute dates such as Sat 24 Oct rather than today or tomorrow. Recommend only when asked, and then put the pick first and the reason in the intro.
