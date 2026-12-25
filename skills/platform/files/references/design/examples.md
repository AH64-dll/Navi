# Reference compositions

Start from the nearest of these and adapt it; do not invent a layout when one fits. The JSON files are complete compositions the renderer accepts as `--spec`, using the same component names and props as `@instinct/files`. For hosted pages, translate their content into JSX in `src/App.tsx` under `FileCard`; replace `ImageFrame` and `ProductImage` layouts with the page components in [layouts](layouts.md), applying [Mobile-first pages](principles.md#mobile-first-pages).

| Example | Kind | Use it for |
| --- | --- | --- |
| `../examples/fact-card.json` | Image | One place, thing or event: a header with one fact, a few facts, the one callout, a closing line |
| `../examples/chart-card.json` | Image | One number over time: the fact in the header, the chart, the value written in text |
| The starter project from `file checkout` | Web app | A starting page composition: `FileCard`, `Header`, groups, `Closing`, routes with `NavLink` |
| The page in [page](../page.md) | Web app | A place or booking: facts, a callout, numbered steps, rows with known values |

`../examples/product-image.json` is the single product as an image: `ProductImage` with photo, short name, optional brand, price and date; for a shortlist as a web app, follow the comparison recipe in [layouts](layouts.md).

Use [layouts](layouts.md) for other content structures. When a request matches none, compose from [components](components.md) following [design](principles.md), and reuse the blocks the examples use rather than inventing new ones.
