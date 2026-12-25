# Shopping components

The product vocabulary for shopping pages and product images; the rest of the kit is in [components](components.md).

## Product recommendations

Send direct product images only for 1–3 product options that can each be judged from one photo, short identity, and price. Each attachment contains exactly one `ProductImage` card for one option. Count product options across the entire recommendation response, including separate message bubbles. Keep each card to the product photo, short name, optional brand, verified variant price, stable option number, and date footer, plus the variant row `ProductImage` derives from a product's `options` and `variants`. Never combine products into a collage, stacked image, or screenshot of a shortlist.

Use a web File for “Let’s buy this” checkout preparation. Interactive product cards, tiles, and details include this single owner-only button with the current product context; follow [File interactions](../interactions.md) and the shopping skill for the handoff.

Use a web File for 4 or more options. Also use a web File, regardless of option count, when the decision needs specifications, explanation, tradeoffs, other supporting details, or multiple photos of any option. A single product can require a web File. These are hard rules for shopping, including when a delivery fallback is needed; if a required web File cannot be hosted, resolve or report that blocker instead of flattening it into images or splitting it into extra image batches.

A list of products the person keeps, such as a wish list, a gift list or things to buy later, is a `List` with product rows ([lists](../lists.md)), whatever its length. The formats above are for choosing among options.

For both direct product images and web Files, follow [product photo preparation](#product-photo-preparation). Aim for continuous photo backgrounds without visible letterbox bands while keeping the product intact. Inspect the actual rendered PNG or web layout before delivery; source-photo inspection alone is insufficient.

## Products

`Product` is `{ number, title, brand?, meta?, price?, note?, photos: Photo[], details?: [{label, value}], merchant?: {name, url}, options?, variants?, selection?, pick?, badge? }`. Numbers are stable handles assigned before any sorting or filtering. A photo frame's corner is concentric with the number tag inside it, so a tag's radius plus its inset equals the frame's. `pick` adds a "My pick" badge beside the number, in the language of `FileCard`'s `lang`; a `ProductImage` shows it only as a dark number tag. Use it only when the user asked for a recommendation. A `badge` is one word, such as Lightest, Cheapest or Sale: it sits over the photo on one line and longer text is cut with an ellipsis. Put the reasoning in `note`, not the badge.

For shopping, map the verified options into `Product` values before composing, so numbers, prices and merchant links come from the source. Each `sourceOptions` entry carries its number and its photos, such as `{ src: hardsideNavy, alt: 'Navy hardside carry-on' }`, imported from a file named after the product and variant:

```tsx
import { ProductCard, type Product } from '@instinct/files';
import hardsideNavy from './photos/hardside-carry-on-navy.jpg';

const products: Product[] = sourceOptions.map((option) => ({
    number: option.number,
    title: option.title,
    brand: option.brand,
    price: option.formattedTotal,
    note: option.explanation,
    photos: option.photos,
    details: option.facts,
    merchant: { name: option.merchantName, url: option.merchantUrl },
    selection: option.selection,
}));

<Group label="Worth a look" heading>{products.map((product) => <ProductCard key={product.number} product={product} />)}</Group>
```

Each `option.selection` carries the verified visible variant choices and identifiers described in [File interactions](../interactions.md#shopping-actions); leave it absent when unknown. Interactive product cards, tiles, and details provide the single owner-only “Let’s buy this” button automatically.

### Variants

A product with colours or sizes carries them as data, and the components render the choice:

- `options: [{ name, values: [{ value, swatch? }] }]` lists each choice in display order, such as `Color` then `Size`. Give every value of a colour option a `swatch`, a CSS colour sampled from the merchant's swatch or photo; that option then renders as round swatches and compact dots. Any other option renders as chips.
- `variants: [{ id?, options: {Color: 'Navy', Size: 'M'}, price?, listPrice?, available?, low?, photos?, url? }]` is one entry per purchasable combination, keyed by those option values. `listPrice` is the pre-sale price, struck through after `price`. `available: false` marks sold out; `low` is how many are left. `photos` are that variant's own photos, usually shared by every size of a colour. `url` is the variant's merchant page.
- `selection` is the starting variant: its `options` name the verified choices, such as the buyer's known size, and `unresolvedOptions` the ones still open.

Everything is optional and nothing is inferred: a product without `options` renders as it always has, and a field the store did not give renders nothing. No stock line appears without `available` or `low`, and no `variantId` is sent without an `id`, so a store page that shows only colours, sizes and prices still works. Photos, price and the merchant link follow the reader's choice once it settles them, falling back to the product's own `photos`, `price` and `merchant.url`.

| Component | Props | Use |
| --- | --- | --- |
| `ProductCard` | `product` | The whole option inline, so a reader never opens a dialog to decide: a `Photos` strip fitted to a bounded height, with the number and badge pinned over it, then name, price, brand, note closing with the merchant citation on its own line, the variant pickers, `details` as facts, and the purchase button. The pickers are colour swatches, size chips and a stock line (“In stock in M”, “Only 2 left in L”, “Sold out in Navy, M”, or “Choose a size to check stock”); a sold-out value stays visible, a slashed swatch or a struck-through chip. One column swipes, drags or scrolls through the strip; from 768px it shows the chosen photo with thumbnails beneath, and the copy sits right. Tapping a photo opens the [photo viewer](controls.md#photo-viewer). Two cards in a row inside a `Group` draw their own rule between them, so do not put a `Rule` there yourself. Use it for a pick or a single recommendation; select a comparison layout under [Mobile-first pages](principles.md#mobile-first-pages). |
| `ProductGrid` | `products` and `expandable?`, or `ProductTile` children | Two tiles across on a phone, more as space allows. Click any product to open its modal without moving the grid. |
| `ProductTile` | `product`, `expandable?` | Uniform square photo frame cropped to the square, identity, and price, with up to five colour dots and “+N” for the rest. A dot switches the tile's photo and price without opening anything; the tile then opens the same modal on that colour, where sizes are chosen. |
| `ProductTable` | `caption`, `products`, `rows: [{label, values, best?}]` | Each product heads a column with its photo, number, badge, name and brand; attributes run underneath. A column head opens its dialog; up to six colour dots switch its photo and price. Columns have a 300px minimum and overflow scrolls on a wide page. On a phone each product stacks into one block under a small head. Follow [Writing a comparison](#writing-a-comparison). |
| `ProductCarousel` | `products`, `label`, `bleed?` | An optional browsing supplement under [Mobile-first pages](principles.md#mobile-first-pages). Tiles in a row, 200px wide on a phone and growing to 320px on a desktop page: drag with a mouse, swipe, or use the keyboard to scroll; click to open details. It rests between the card's text margins on a phone and runs off the trailing edge from 768px, so the row reads as a scroll at either width; `bleed={false}` contains it. |
| `ProductDetail` | `product`, `action?` | From 768px the photos stack down the dialog's own scroll and the copy beside them stays in view as it moves; in one column they run as a dragging, touch and keyboard carousel instead. Then the product note closing with the merchant citation, the variant pickers, facts, and the purchase button. The number and badge pin over the gallery as they do on a card; a photo opens the [photo viewer](controls.md#photo-viewer) rather than gallery controls. Use for dedicated product content. |
| `ProductModal` | `product`, `onClose?`, `action?` | Mount to open a native dialog: the whole screen in one column, a centred card from 768px. Owns backdrop, visible Close button, Escape, focus containment/return, and background scroll lock. Dismisses itself; use `onClose` when the parent also needs to clear its selection. No extra overlay is needed. |
| `ProductImage` | `ratio?` (`portrait` 390×480, `square` 390×390, `landscape` 480×360), `number?`, `pick?`, `title`, `brand?`, `price?`, `photo?: Photo`, `options?`, `variants?`, `selection?`, `footer`, `lang?` | Photo-led product image. Use a short name, optional brand, current price without promo prose, and date alone in `footer` (for example `21 Sep 2026`). Use stable numbers for a shortlist; omit for a standalone product. With the product's `options`, `variants` and `selection`, it adds one variant row read from that data: the colour dots with the pictured colour, `selection`'s, ringed and named, and that colour's size coverage on the right (“M in stock” when the buyer's size is known, otherwise “S–XL” or “XS–XL · XXL sold out”). The price follows that variant, with a sale's list price struck through, and an omitted `photo` falls back to the variant's lead photo. Put rationale, shipping, caveats, and comparisons in a web File. |

### Product photo preparation

Apply this to both web product components and `ProductImage` PNGs sent directly in chat. Keep the product silhouette, accessories, and variant details visible and undistorted. The frames never letterbox: a card or single detail photo takes the column width at its own ratio, and a square frame crops to the square. Your job is to supply a photo that survives that treatment.

1. Download each photo of the exact variant you list, and name the file after the product and variant, such as `stagg-ekg-matte-black.jpg`. If no photo shows that variant, offer a variant a photo shows or drop the option. Prefer a photo close to square, because a grid tile and a comparison head crop it to a square and a far-off ratio loses the most. The overall `ProductImage.ratio` controls the whole card, not its photo area.
2. Check what the square crop takes. A centred product with surplus background survives it; one that fills its source edge to edge loses a spout, a handle or a wheel. Adjust `position` to keep the subject, or pick another photo.
3. In a web File, set `fit: "contain"` only when no crop is acceptable, and then set `background` to the color sampled from the photo's edges so the exposed frame blends. A guessed color, gradient, or textured background leaves a visible seam, which is why contain is the exception and not the default.
4. If neither treatment works, select another merchant photo or compose a layout that preserves the photo's proportions. Preserve product appearance and variant accuracy; do not stretch the photo or generate missing product details to fill the frame.
5. Before delivery, inspect the final PNG at its intended viewing size, or the web File at mobile and desktop widths including the detail modal. Check for bands or seams, cut-off products, distortion, tiny subjects, and badges obscuring details. Adjust and render again until the product is clear and the background treatment looks continuous. If available source photos cannot meet both goals, preserve the product rather than hide damage with a tighter crop.

A `ProductImage` always crops its photo to fill the frame and ignores `fit`, so for a PNG choose a photo that survives the crop. Web example after sampling a uniform `#f4f3ef` background:

```tsx
const photo = { src: '/assets/kettle.jpg', alt: 'Green kettle with walnut handle', fit: 'contain' as const, background: '#f4f3ef' };
<ProductCard product={{ number: 1, title: 'Kettle', price: '$199.95', photos: [photo] }} />
<ProductImage number={1} title="Kettle" price="$199.95" photo={photo} footer="22 Sep 2026" />
```

External links open a separate browser tab. A source link opens the merchant; it does not purchase, reserve, or authorize an action.

### Writing a comparison

Every `ProductTable` cell carries its own label above its value, so each cell is read on its own and each `label` is written to stand alone. Use the same self-contained labels in responsive option groups under [Mobile-first pages](principles.md#mobile-first-pages).

Give `products` in their numbered order and `rows` one entry per attribute, each with one value per product in that same order.

- **Write the label for a reader who sees it once, beside a single value.** "Weight", "Return window", "Warranty". Not "How heavy is it" and not a label that only makes sense read across the row.
- **Do not write a price row.** It comes from `product.price`, so it cannot disagree with the product; a product without one reads as a dash. It carries no visible label, because a teal currency figure says price on its own.
- **Do not write colour or size rows for products with variants.** A “Colors” row and a “Sizes in <colour>” row are read from `options` and `variants`, and the sizes follow each head's dots, naming sold-out sizes for that colour.
- **Label everything else.** A value that is not money does not announce what it measures: "0.9 L" needs "Capacity" above it, and "Yes" is meaningless alone.
- **Do not restate the head.** Name, brand and photo are already in the column.
- **Keep a row parallel.** One unit, one shape, same order of magnitude: `["4.9 lb", "7.5 lb", "6.6 lb"]`, never `["4.9 lb", "about seven and a half", "6.6"]`.
- **Keep values short enough to compare at a glance.** A phrase, not a sentence. Reasoning belongs in the product's `note` or in `Text` beside the table.
- **Only rows that differ.** An attribute with the same value in every column costs a row and settles nothing; put it in `Facts` under the table instead.
- **`best` is the 0-based index of the product that wins that row**, and only where better is defensible and matters to this buyer. Cheapest is not automatically best. Leave it off a row where the values are preferences, such as a colour.
- **Three to six rows**, the ones that decide the purchase.

Use `ProductGrid` for browsing options whose visible tile supplies the decision-relevant context. Tiles show notes and facts only inside their dialog; use `ProductCard` when those qualifications belong beside the option. Apply [Mobile-first pages](principles.md#mobile-first-pages) when choosing a carousel or a comparison layout.

Use [layouts](layouts.md) to select and combine these components.

## Product actions

Interactive cards, tiles, grids, carousels, details, and modals show one “Let’s buy this” button to the owner when `merchant` is supplied. It sends the live selection: a tap before every choice is made still sends, naming the open choices so you ask about them in the conversation, and a sold-out combination shows a disabled “Sold out” button instead. The purchase button sits outside the button that opens details; an item and its modal share delivery and retry state. A `ProductTable` column head opens the same dialog, so a comparison reaches the button through it. `expandable: false` and `ProductImage` remain static. The optional `action` slot on details and modals supports shared or custom controls; omitting it uses the built-in purchase button. Follow [shopping actions](../interactions.md#shopping-actions) for the action schema, verified `selection` context, and notification handoff. The merchant link is a text link on its own line closing the product note, reading as a citation for the claims above it rather than a second button: the purchase button is the only call to action on a product. It takes the note's body size and an arrow marking a new tab. A product with no note carries that citation alone. A tile's copy sits inside the button that opens the dialog, so a tile carries no merchant link.

