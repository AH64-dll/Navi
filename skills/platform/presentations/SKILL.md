---
name: presentations
description: Create, edit, render, verify, and export editable presentation decks. Use when the user asks for a deck, slide deck, presentation, PowerPoint, PPT, Google Slides, or .pptx deliverable.
---

# Presentations

Use this skill when the user asks for a deck, slide deck, presentation,
PowerPoint, PPT, Google Slides, or `.pptx` deliverable.

The skill should guide deck work, not depend on private copied runtime code.
Use only the presentation, file, rendering, connected-app, and image-generation
tooling that is actually available in the current runtime. Do not assume helper
scripts, copied API docs, local package names, or vendor-specific presentation
runtimes exist.

## Contract

- Produce an editable presentation whenever the available tools support it.
  Full-slide bitmap images are acceptable only when the user explicitly asks
  for an image-only deliverable or when no editable presentation tool is available.
- Preserve source deck typography, palette, spacing, layout, charts, images,
  placeholders, footers, page markers, speaker notes, comments, and brand
  elements unless the user asks to restyle them.
- Use native editable text, shapes, images, tables, and charts when supported.
  If a chart or diagram must be flattened, record why in the QA notes.
- Use user-provided or verified official assets for logos, app icons, product
  screenshots, customer marks, and other identity-sensitive visuals.
- Do not invent metrics, dates, quotations, logos, screenshots, product UI, or
  source attributions.
- Keep scratch files separate from the final deliverable. Do not modify a
  repository unless the user asked for repository changes.
- Complete delivery under the task reporting contract; the final response section specifies deck QA details.

## Workspace

Use a scratch workspace for substantial deck work, especially when rendering
slides, collecting assets, or preserving QA evidence. Local deck files,
renderers and asset downloads live in the workspace box; keep the deck tree
under `/downloads/` there and hand its paths straight to upload tools.

Recommended layout:

| Path | Purpose |
| --- | --- |
| `source-notes.txt` | facts, claims, data, quotations, and asset provenance |
| `slide-plan.txt` | create-mode slide list, style choices, and object plan |
| `edit-plan.txt` | targeted-edit scope and affected slide list |
| `template-audit.txt` | source deck patterns, preservation rules, and deviations |
| `preview/` | rendered slide images or exported preview deliverables |
| `layout/` | layout or inspection outputs when the runtime provides them |
| `assets/` | generated, downloaded, or extracted working assets |
| `qa/visual-qa.txt` | slide-by-slide visual review evidence |

An explicit user destination always wins for the final deck. If no destination
is given, choose a sensible local `outputs/` path or use the connected app's
normal save location.

Do not promise a local `.pptx` unless a PPTX-capable creation or export path is
available. If only connected Google Slides tools are available, deliver the
saved presentation link and say so. If a requested export format is unavailable, report that blocker before
building a deck that cannot satisfy it.

Use `.txt` for generated scratch prose deliverables. Reserve `.md` for installed
skill/reference files. Do not expose private local scratch paths in the
user-facing deck.

## Mode Router

Choose one mode before authoring:

- `create`: build a new deck from the prompt and source material.
- `template-following`: a source deck supplies the layout, style, or template.
- `targeted-edit`: make bounded edits to an existing deck.

For `template-following` and `targeted-edit`, preserve the source deck's
typography, palette, spacing, layout, charts, images, placeholders, footers,
page markers, speaker notes, comments, and brand chrome unless the user
explicitly asks to restyle.

If the available tools cannot preserve the source deck while making the
requested edit, explain the blocker and offer the closest viable options before
making a low-fidelity substitute.

## Basic Workflow

1. Identify mode, audience, purpose, desired slide count, sources, and output
   destination.
2. Run the reference-discovery gate before choosing a visual style when the
   deck is likely brand-specific.
3. Extract source facts into `source-notes.txt`. Do not invent metrics, dates,
   logos, screenshots, or product UI.
4. Write the mode-specific plan deliverable. Record the slide list, required
   facts/assets, provenance, visual treatment, and editable object types.
5. Build or edit slides with editable elements supported by the available
   presentation tools.
6. Complete the Visual Read-Back Loop, including inspection of the final saved
   or exported deck.
7. Apply the QA Gate before handoff.

## Reference Discovery Gate

Before designing a new deck, check whether the task should be grounded in the
user's or company's existing presentation style.

- If connected storage or work apps are available, search likely reference
  locations first: Google Drive/Slides, shared drives, document libraries,
  project folders, recent attachments, or any other connected service that may
  contain user or company decks.
- Search for existing `.pptx`, Google Slides, templates, brand decks, board
  decks, product updates, sales/customer decks, all-hands, roadmap decks, or
  project/client-specific presentations that match the user, company, audience,
  product, client, or topic.
- Prefer recent, official, and repeatedly used decks over one-off drafts.
- Treat company/client-facing, sales, board, investor, recruiting, all-hands,
  product roadmap, or internal operating-review decks as likely brand-specific
  unless the user clearly asks for an unrelated style.
- Skip or keep the search light when the task is clearly not brand-specific:
  a one-off personal presentation, a generic educational deck, a quick research
  explainer, a prototype/design bake-off, or any case where grounding in
  company style would add friction without improving the result.
- Record where you searched, what you found, which deck/template was used if
  any, or why the default style was chosen. The default style is Instinct's:
  read `/skills/platform/files/references/design/principles.md` for the look, palette and
  type before designing a new deck.

When a strong source deck or template exists, use it as the ideal visual
reference. Inspect the complete deck and route to `template-following` when the
user expects the new deck to inherit that template. When it is only a style
reference, translate its typography, spacing, palette, chart/table treatment,
footers, and page markers into the new deck.

## Visual Read-Back Loop

Every deck must go through the strongest visual read-back loop the
available tooling supports before final delivery. Overflow, clipping, z-order mistakes,
blank overlays, and poor visual hierarchy are usually visible only in rendered
slide images or live slide previews.

1. Render or preview each slide individually, using stable names such as
   `slide-01.png`, `slide-02.png`, and so on when files are produced.
2. For connected Google Slides decks, use slide thumbnails or live previews
   when available. For local deck files, render the final file with an
   available renderer when possible. If no pixel-level render or preview is
   available, perform structural checks, do not claim visual QA passed, and
   report visual verification as unverified.
3. Create a contact sheet or montage when useful for deck-level rhythm, but use
   it only as a navigation aid. A contact sheet cannot prove text fits.
4. Inspect each full-size slide image or live slide preview, one slide at a
   time. If a tool result only proves that a file exists, prints image metadata,
   or shows a path without visible pixels, the slide has not been inspected.
5. Inspect each slide for:
   - text outside its box, cropped at a slide edge, or hidden under another
     object;
   - blank cards, stale placeholders, empty panels, or overlays that cover real
     content;
   - z-order inversions where shapes, images, or charts sit in front of
     readable text;
   - overgrown titles, table cells, captions, data labels, or footers;
   - accidental wrapping, ellipsized words, microtext, or illegible contrast;
   - charts whose labels do not attach to their marks;
   - broken or detached diagram connectors;
   - table rows or columns whose text no longer fits;
   - misaligned repeated elements such as footers, page markers, gutters, and
     card padding;
   - objects that looked acceptable in code or layout metadata but read as
     unbalanced or unfinished in the rendered image.
6. Record the pass in `qa/visual-qa.txt` with one row per slide, not one row
   per issue. Each row should include slide number, render/preview evidence,
   observed pixel evidence, issue severity, fix path when needed, rerender
   evidence, and final status. If only structural checks were possible, record
   the row as visually unverified rather than passed.
7. Fix every blocker and every fix-before-delivery issue, then rerender or
   re-preview the affected slides. Repeat until all visually inspectable slides
   pass, or until any unverified visual state is recorded as a caveat.
8. After exporting or saving the final deck, inspect the exact final deliverable
   again. Confirm that export did not introduce clipping, font fallback, chart,
   table, placeholder, blank-overlay, or z-order issues. For connected decks,
   inspect the saved presentation state or thumbnails. For local files, inspect
   the exported file itself when a renderer is available.

If renderers disagree, treat the user's likely presentation viewer as
authoritative.

## Content Provenance

- Keep `source-notes.txt` as the traceability ledger for facts, claims, data,
  quotations, and assets used in the deck.
- For each source, record a human-readable title, URL or source path,
  publication/source date when available, access date when relevant, and the
  slide or claim it supports.
- Distinguish user-provided material, source-deck content, official external
  sources, licensed assets, and generated assets. For generated assets, record
  that they were generated and the intended use.
- Put audience-appropriate citations in slide footers, speaker notes, or a
  sources appendix when traceability matters.
- Treat logos, app icons, product UI, screenshots, customer marks, and other
  identity assets as provenance-sensitive. Use user-provided, source-deck, or
  verified official assets; otherwise omit them.
- Assume the deliverable reader has not seen the conversation. Do not include
  chat-relative language such as "as requested", "from this thread", "above",
  or "below" unless the user explicitly wants process commentary.

## Create Mode

Define the deck's visual system in `slide-plan.txt` before building:

- Colors: apply the selected source template or Files design principles. Use color to encode hierarchy and meaning consistently.
- Background tone: prefer readable light editorial slide backgrounds when they
  carry the deck well. Dark full-slide backgrounds are allowed when the user
  asks for them, a source template/brand requires them, or the slide has a
  clear rhetorical reason.
- Font families: use user-provided or brand/source fonts when available and
  suitable; otherwise use the Instinct fonts when supported. If unavailable in the target format, use a compatible Office-safe pairing such as `Aptos Display` +
  `Aptos`, `Georgia` + `Aptos`, `Aptos` + `Aptos`, or `Arial` + `Arial`.
- Font sizes: define an explicit role-based scale. Unless the user or brand
  requires otherwise, use cover titles `52-68px`, section titles `44-56px`,
  slide titles `30-40px`, eyebrow/kicker text `12-14px`, section headers
  `20-26px`, body/card prose `18-22px`, KPI/stat numbers `44-72px`,
  chart/table labels and legends `14-16px`, and captions/source notes
  `10-12px`.

Apply the chosen palette, families, and scale consistently. If content does
not fit, rewrite, widen, split, or relayout before shrinking important text.

Create rhythm with layout, scale, charts, tables, diagrams, section spacing,
and accent placement rather than arbitrary style changes. Prefer native chart
objects when supported by the tool. Shape-drawn charts are a fallback only when
native chart tools cannot represent the intended visual clearly.

## Template Following

Template-following is a fidelity-first edit path. When the available tools
support source-deck import, duplication, and object-level edits, inspect every
source slide, map every output slide to a source slide, and edit inherited
objects in place. Do not call it an exact clone unless the tool path actually
preserves the source structure. Do not rebuild mapped slides from blank layouts
unless the runtime cannot preserve the source deck and the user accepts that
tradeoff.

Create or update:

- `template-audit.txt`
- `source-notes.txt`
- `deviation-log.txt`
- a frame/slide map if the runtime supports stable object or slide IDs

The template audit must identify source-deck provenance, preservation rules,
reusable patterns, inherited placeholders, and intentional deviations.

Map each output slide to an inherited source slide and identify element-level
edit targets before modifying the deck. Preserve source typography, palette,
spacing, layout, placeholders, brand chrome, images, crops, tables, and chart
frames unless the user explicitly asks to change them.

Audit structural placeholders, including slide numbers, dates, and footers.
Fill or delete them explicitly when the rendered preview hides them.

If no source slide can support requested content without a rebuild, report the
blocker and the closest viable source-slide options.

## Targeted Edits

Import, open, or copy the supplied deck using the available presentation tool.
Use `edit-plan.txt` for scoped edits.

Preserve the complete deck, slide order, unrelated objects, speaker notes,
comments, layouts, metadata, and theme state. Render or preview before/after
evidence for affected slides.

When editing copied objects in place, use stable anchors from the available
tool's inspection output when it has them. If it does not, rely on slide
number, visible text, object position, and nearby visual context.

## QA Gate

Before final delivery:

- Confirm the deck exists or the connected-app save completed.
- Confirm the deck is non-empty and has the expected slide count.
- Confirm only the final deck and explicitly requested deliverables are
  user-facing.
- Confirm the Visual Read-Back Loop is complete.
- Verify chart values, labels, and visual marks share the same source data.
- Verify material claims and externally sourced assets are traceable through
  `source-notes.txt`, and that citations or notes are present where the
  audience needs them.
- Verify logos, app icons, product UI, screenshots, and customer marks are
  user-provided, official, or otherwise sourced; remove unverified identity
  assets.
- For imported decks, compare before/after renders and preserve inherited
  frames, crops, type, placeholders, and chart/table positions unless
  intentionally changed.

## Final Response

Transfer the final deck as an attachment or return its connected-app link, with a short QA summary,
and any remaining caveats. Do not attach scratch plans, previews, layout
metadata, or temporary assets unless the user asks for them.
