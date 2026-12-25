# Rendering images

`render/render.mjs` turns a File into a PNG with the same components, tokens and fonts as web apps. It needs Node and a headless Chrome or Chromium (`google-chrome-stable` in the sandbox; set `CHROME_BIN` to point elsewhere). It renders locally; Chrome may fetch only public `https` hosts, local files and data URIs while it draws. Run it in the workspace box. Write specs and projects there too, or copy a spec you wrote in the tools box over with `tools workspace put --path FILE`; write PNGs under `/downloads/`, then open and send them by that path with `tools`.

```bash
node /skills/platform/files/render/render.mjs --list
node /skills/platform/files/render/render.mjs --spec /tmp/card.json --out /downloads/card.png
node /skills/platform/files/render/render.mjs --project /tmp/trip --route /details --out /downloads/details.png
```

`--out` names the PNG to write. The command prints one JSON line with the output path on success and exits non-zero with the reason on failure. `--clips <regions.json>` in its place writes several PNGs from one page in one Chrome: a JSON array of `{"y", "height", "out"}` regions, each with all three, in CSS pixels from the top of the page, such as images stacked at fixed heights; it prints their paths.

## Authored image cards

For an authored card, use `ImageFrame` as the root: the white 390×480 card with 24px corners and the Instinct wordmark in a hairline footer, whose `footer` prop says when the facts were checked. `ProductImage` is already one. `ratio` picks `portrait` 390×480, `square` 390×390 or `landscape` 480×360, and the renderer sizes the output to match. The body clips at the frame's edge, so keep a framed card to what fits; a `FileCard` root instead renders 390px wide at content height for page previews. Shopping delivery follows the [product-image limits](design/shopping.md#product-recommendations): render each product with its own `ProductImage` root, never a content-height export of a product shortlist.

A `--project` render is a page: 390px wide at content height, because the page already has its own surface. To send one route as an image card, put that route's composition inside `ImageFrame` in a `--module`.

## Inputs

- **`--project <dir>`**: a File project laid out like the starter, with `src/App.tsx` exporting `App`. The same project builds as a web app and renders here, so compose once and choose the output afterwards. `--route` picks which route to draw (default `/`); links are inert in the output. Only `react`, `@instinct/files` and the project's own files resolve; images import as data URLs and the project's own stylesheets are inlined. External or literal file image requests and unloaded image elements fail the render; use [bundled photos](page.md#3-compose-the-page) for hosted pages.
- **`--spec <file.json>`**: a composition tree, where `type` is a component name from `--list` or one of a few inert HTML tags (`div`, `span`, `bdi`, `p`, `strong`, `em`, `br`, lists, headings, `img`, `figure`), `props` are its JSON props and `children` are nodes or strings. Raw HTML injection props such as `dangerouslySetInnerHTML` are dropped. `width`, `height` (a number or `auto`) and `ground` (default false; true puts the card on the Sand ground with its shadow) sit at the top level. Image `src` values must be public `https` URLs, local files or data URIs; anything else is dropped.
- **`--module <file.mjs>`**: a JavaScript module whose default export takes the kit (`{ React, renderToStaticMarkup, ...components }`) and returns a React element.

```json
{
  "root": {
    "type": "ImageFrame",
    "props": { "footer": "Hours checked 16 Sep" },
    "children": [{
      "type": "FileCard",
      "props": { "width": "phone" },
      "children": [
        { "type": "Header", "props": { "title": "Cervejaria Ramiro", "fact": "Sat 19 Sep, 8 pm" } },
        { "type": "Group", "props": { "label": "The facts" }, "children": [
          { "type": "Facts", "props": { "items": [{ "label": "Hours", "value": "Tue–Sun 12:00–00:30" }, { "label": "Reservations", "value": "None, take a ticket at the door" }] } }
        ] }
      ]
    }]
  }
}
```

## Screenshotting a web app

The same command draws a File project at any width without building or publishing it, which makes it the iteration loop for a web app: `--project <dir> --route <path> --width 320`, then `--width 390` and `--width 1280`, one PNG per route and width, each opened with `tools read` for [the page check](publish.md#4-check-the-page). It is a static render: links are inert and nothing expands or filters, so use it for layout, type, wrapping and hierarchy, and use the real preview in the browser once for the interactions before publishing.

## Checking the result

Open every PNG with `tools read` and apply Visual verification (it reads workspace paths directly). For shopping delivery, verify that each image contains one product card and that the response respects the product-image limits. Fix the source and render again; the image itself is never edited.

## Static document export

For a layout-preserving PDF, render the project with `--html` to write its static page, then print that HTML with headless Chrome, both in the workspace box. Inspect the PDF pages for clipping, page breaks, and missing content before upload. Use the browser's print options when available to control page size and margins.

A project render still compiles the source. Repair compilation errors before retrying; switching from hosting to local rendering does not bypass broken code. Links, expanding sections, filters, and local state do not become interactive in PNG or PDF output. Expand or reorganize essential content before export. For a simple document, compose a Google Doc through its native workflow instead.
