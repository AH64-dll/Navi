# Formatting recipe — how to build a clean Google Doc

A doc that looks considered is built in **two passes**: lay down content + structure with clean HTML import, then run one native `batch-update` finishing pass for the polish HTML can't carry (table shading, borders, fixed widths, pinned headers, image sizing, spacing). Insert images and do the render check last.

This recipe was validated end-to-end; the request shapes and field names are correct as written.

## Design values

For a newly authored document, use Files [design principles](../../files/references/design/principles.md) and its generated tokens. Preserve an existing template or house style. Translate selected RGB channels from 0–255 to the Docs API's 0–1 range. The JSON fragments below illustrate request structure and indices; set color values from those selected tokens rather than introducing a second palette.

`backgroundColor`, `foregroundColor`, border `color`, and paragraph `shading.backgroundColor` are all **OptionalColor** — shaped `{"color":{"rgbColor":{...}}}` (the inner `color` key is required; omit it and the request 400s or no-ops).

## Pass 1 — content + structure (HTML import)

Use `tools google-docs import-html --title ... --html-content-stdin`. Emit **body fragments only** with semantic tags: `<h1>`–`<h3>`, `<p>`, `<table>`, `<ul>`/`<ol>`, `<strong>`/`<em>`, `<a href>`. Native `insertText` inserts literal text and never parses HTML. HTML headings imported through Drive map to matching `HEADING_n` named styles and populate the Docs outline.

Do **not** emit `<!DOCTYPE>`, `<html>`, `<head>`, `<style>`, CSS classes, or inline `style="…"` — Docs discards all of it, and shipping a full HTML document is the #1 cause of ugly API-generated docs. Structure comes from tags; *appearance* comes from pass 2.

For the real `TITLE`/`SUBTITLE` styles, import the title/subtitle as plain `<p>` and promote them in pass 2 (HTML `<h1>` maps to `HEADING_1`, not `TITLE`).

## Pass 2 — finishing (resolve indices, then one native batch)

**Resolve indices first.** After import, call `tools google-docs get` and walk every tab's `documentTab.body.content`: every paragraph and table carries `startIndex`/`endIndex`. Build the complete `tools google-docs batch-update --body-stdin` body from those real indices, include the relevant `tabId` in ranges/locations, and use `writeControl.requiredRevisionId` from the read. Style-only requests don't change text length, so they're safe in any order; put index-shifting inserts (images, footnotes, text) **last** or in a separate batch.

Promote title + subtitle:

```json
{"updateParagraphStyle":{"range":{"startIndex":TS,"endIndex":TE},"paragraphStyle":{"namedStyleType":"TITLE"},"fields":"namedStyleType"}}
{"updateParagraphStyle":{"range":{"startIndex":SS,"endIndex":SE},"paragraphStyle":{"namedStyleType":"SUBTITLE","spaceBelow":{"magnitude":22,"unit":"PT"}},"fields":"namedStyleType,spaceBelow"}}
```

Hierarchy and spacing on headings (gives section separation; `keepWithNext` stops a heading stranding at a page bottom):

```json
{"updateParagraphStyle":{"range":{"startIndex":HS,"endIndex":HE},"paragraphStyle":{"keepWithNext":true,"spaceAbove":{"magnitude":26,"unit":"PT"},"spaceBelow":{"magnitude":9,"unit":"PT"}},"fields":"keepWithNext,spaceAbove,spaceBelow"}}
{"updateTextStyle":{"range":{"startIndex":HS,"endIndex":HE-1},"textStyle":{"bold":true,"foregroundColor":{"color":{"rgbColor":{"red":0.1451,"green":0.1216,"blue":0.1294}}}},"fields":"bold,foregroundColor"}}
```

**Tables** — `updateTableCellStyle` takes `tableRange` **XOR** `tableStartLocation`, never both (setting both 400s). Use `tableRange` with a `tableCellLocation` that nests `tableStartLocation` (the table's start index from `docs get`). One request styles a whole rectangular block via `rowSpan`/`columnSpan`, so the header row is one request (rowIndex 0, columnSpan = ncols) and the data rows are another (rowIndex 1, rowSpan = nrows-1).

Header row — neutral fill, hairline borders, padding, vertical centering:

```json
{"updateTableCellStyle":{"tableRange":{"tableCellLocation":{"tableStartLocation":{"index":TBL},"rowIndex":0,"columnIndex":0},"rowSpan":1,"columnSpan":3},"tableCellStyle":{"backgroundColor":{"color":{"rgbColor":{"red":0.9569,"green":0.9373,"blue":0.9255}}},"contentAlignment":"MIDDLE","paddingTop":{"magnitude":10,"unit":"PT"},"paddingBottom":{"magnitude":10,"unit":"PT"},"paddingLeft":{"magnitude":9,"unit":"PT"},"paddingRight":{"magnitude":9,"unit":"PT"},"borderTop":{"color":{"color":{"rgbColor":{"red":0.9176,"green":0.9137,"blue":0.9176}}},"width":{"magnitude":1,"unit":"PT"},"dashStyle":"SOLID"},"borderBottom":{"color":{"color":{"rgbColor":{"red":0.9176,"green":0.9137,"blue":0.9176}}},"width":{"magnitude":1,"unit":"PT"},"dashStyle":"SOLID"},"borderLeft":{"color":{"color":{"rgbColor":{"red":0.9176,"green":0.9137,"blue":0.9176}}},"width":{"magnitude":1,"unit":"PT"},"dashStyle":"SOLID"},"borderRight":{"color":{"color":{"rgbColor":{"red":0.9176,"green":0.9137,"blue":0.9176}}},"width":{"magnitude":1,"unit":"PT"},"dashStyle":"SOLID"}},"fields":"backgroundColor,contentAlignment,paddingTop,paddingBottom,paddingLeft,paddingRight,borderTop,borderBottom,borderLeft,borderRight"}}
```

Data rows — same hairline borders + ~9pt padding, no fill (rowIndex 1, rowSpan nrows-1). Fixed column widths so cells don't reflow (one request per column; each width ≥ 5pt or it 400s; total ≈ 468pt = 6.5in usable on US Letter):

```json
{"updateTableColumnProperties":{"tableStartLocation":{"index":TBL},"columnIndices":[0],"tableColumnProperties":{"widthType":"FIXED_WIDTH","width":{"magnitude":150,"unit":"PT"}},"fields":"widthType,width"}}
```

Pin the header row on any table that could span a page (it then repeats on each page):

```json
{"pinTableHeaderRows":{"tableStartLocation":{"index":TBL},"pinnedHeaderRowsCount":1}}
```

**Callout / "at a glance" box** — cleanest as a 1×1 table: light fill + a 3pt accent left border + ~13pt padding (zero-width white borders on the other three sides). For an inline pull-quote, instead shade a normal paragraph: `updateParagraphStyle` with `shading.backgroundColor`, `indentStart`/`indentEnd` ~14pt, italic text.

**Interactive checklist** — import as a plain `<ul>`, then convert:

```json
{"createParagraphBullets":{"range":{"startIndex":LS,"endIndex":LE},"bulletPreset":"BULLET_CHECKBOX"}}
```

The field is `bulletPreset` (not `preset`); the boxes are real and toggleable in the Docs UI.

**Named ranges** for sections you'll update later (so a follow-up edit targets the section instead of re-scanning indices):

```json
{"createNamedRange":{"name":"status-dashboard","range":{"startIndex":S,"endIndex":E}}}
```

## Image — sized, with a caption

`insertInlineImage` needs a public URI Google can download (JPEG/PNG/GIF, ≤ 25MP). Set `objectSize` in PT; if you give both width and height it scales to fit preserving aspect ratio, so derive height from the source ratio. US Letter usable width ≈ 468pt.

| Placement | Width (PT) | Height @ 2:1 | @ 3:2 | @ 16:9 |
|-----------|-----------|--------------|-------|--------|
| Full text width | 468 | 234 | 312 | 263 |
| Half width | 228 | 114 | 152 | 128 |

Insert at a paragraph index, with the caption as the following paragraph (centered, italic, 9pt, the selected secondary-text color). If you used a placeholder paragraph, insert the image then delete the placeholder text in the same batch (the delete range accounts for the image's +1 shift). Wikimedia Commons `upload.wikimedia.org/.../*.jpg` URLs work well and are freely reusable — attribute the source in the caption.

## Spacing that reads well

Subtitle `spaceBelow` ~20–22pt; heading `spaceAbove` ~24–26pt / `spaceBelow` ~8–9pt; body `spaceBelow` ~10pt with `lineSpacing` 115; table cell padding ~9–10pt. Never insert empty paragraphs for spacing — they create orphan lines across page breaks. Use paragraph spacing.

## What the API cannot do (don't promise it)

- **No "insert table of contents" request.** The API can read/style an existing `TableOfContents` element but cannot generate one. Rely on the heading hierarchy (it drives the outline pane), or build a static "Contents" list of internal heading links **last**, after Docs has assigned `headingId`s (read them from the doc, then `updateTextStyle` with `textStyle.link.headingId`).
- **No bookmark-creation request.** You can link to an existing `bookmarkId` but can't create the anchor, so bookmark-based internal links aren't buildable from scratch.
- **Footnotes** work but are batch-only and two-step: `createFootnote` inserts the reference and returns a `footnoteId`; then `insertText` into that segment (`segmentId` = the returned id).

## Anti-patterns

- Full HTML document / CSS / inline `style=` (discarded on import).
- Heavy black grid tables — override the default 1pt black border to the selected hairline color.
- Zebra striping every row — shade the header row only.
- Cramped cells (set ≥ 5pt padding, 9–10pt reads comfortably) or columns below the 5pt minimum width.
- Oversized images at native resolution — always set `objectSize`, cap at 468pt full / 228pt half.
- Faking headings with bold body text (breaks the outline and cross-links) — use real `HEADING_n` styles.
- Hand-sizing body text or using multiple accent colors.
- Guessing element indices — resolve them from `docs get` and order inserts back-to-front.
