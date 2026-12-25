# Components

The component library for authored pages and images: `import { … } from '@instinct/files'` in a project, the same names as `type` in a renderer spec. Names and props below are the library's; every prop is JSON-serialisable unless marked as a callback.

## Shell

| Component | Props | Use |
| --- | --- | --- |
| `FileGround` | children | The Sand ground for a rendered image that shows a card on the page. Hosted pages never use it; the viewer's shell supplies the ground, and the renderer adds it only when a spec sets `"ground": true`. |
| `FileCard` | `width`: `fluid` (default, grows to 1040px) or `phone` (390px); `lang?`; `dir?` | The white File surface. One per page; it gains the 24px radius and shadow only inside `FileGround`. Without `dir` it takes its direction from its first words. Set `lang` to the page's language, such as `"he"` or `"es-MX"`: the kit then writes its own words, such as badges, legends, empty states and button labels, in English, Spanish, French, German, Italian, Portuguese, Catalan, Dutch, Romanian, Russian, Hebrew or Arabic. |
| `ImageFrame` | `ratio?` (`portrait` 390×480, `square` 390×390, `landscape` 480×360), `footer?`, `lang?`, children | The root for an authored image card: the white card with the Instinct wordmark in its footer, and `footer` saying when the facts were checked. Never on a hosted page. |
| `Header` | `title`, `fact?`, `factKnown?`, `intro?` | Page or card heading. Aime title, optional fact (teal when `factKnown`) and introduction. |
| `Group` | `label`, `heading?` (`true` or a string), children | Every cluster. Set `heading` for a major section: Aime 21px (18px in images). A string `heading` is the section title, with `label` as a small line above it. Omit it for a compact supporting label. |
| `Closing` | children | The last line: when the facts were checked, what has or has not happened. |
| `Wordmark` | `height?` (16) | The Instinct mark. The Files viewer already shows it; use it only inside rendered images. |

## Content

| Component | Props | Use |
| --- | --- | --- |
| `Rows` + `Row` | `Rows`: `numbered?`; `Row`: `number?`, `thumbnail?` `{src, alt}`, `name`, `detail?`, `value?`, `valueKnown?` | Discrete items: an option number, a real photo in a 40px slot, or both with the number first; with neither, text uses the full width. `Rows numbered` numbers its rows in order, so adding or removing one leaves no gap; pass options their own `number` instead, so each keeps its handle. A row's own `number` restarts the count there. 600 name, secondary detail, trailing 600 figure (teal when known). A value wider than two fifths of the row drops under the text. |
| `Facts` | `items: [{label, value}]` | Three to six label/value pairs. The label column is 200px at most and narrows to a fraction of a narrow card. For longer labels or values, choose a stacked composition under [Mobile-first pages](principles.md#mobile-first-pages). |
| `Text` + `Heading` `Paragraph` `Bullets` `KeySentence` `Figure` `Caption` `Rule` `TextLink` | `Heading`: children, `sub?`; `Bullets`: `items`; `Figure`: `src`, `alt`, `caption`, `fit?`; `TextLink`: `href` | Explanatory prose within a section: 600 subheading with optional secondary sub-label, 24px paragraphs, plain-disc bullets, the sentence that matters with a bar, one figure with a sourced caption (the whole image at its own ratio, never wider than its source and at most 600px tall, or a 3:2 crop with `fit="cover"`), a `Caption` for a credit or note under a strip, chart or table, a lone rule. |
| `Callout` | `title`, `tone?`: `note`, `warning`, or `danger`, children | `note` is a quiet side note; `warning` is a neutral Sand panel for cancellation terms, availability caveats, and “Before you choose.” Reserve red `danger` for errors or urgent hazards. Keep caveats beside the option they qualify. |
| `NumberedList` | `items` | Steps, reasons, differences. Plain secondary numbers. |
| `Table` | `caption`, `options: [{number, name}]`, `rows: [{label, values, best?}]` | Things across, attributes down; `best` is the 0-based index of the cell to bold in each row. Columns have a 200px minimum and overflow scrolls on a wide page. On a phone the table stacks one block per option, each value labelled with its row. `ProductTable` adds product column heads. Only rows that differ. |
| `CompareColumns` | `caption`, `items: [{id, number, title, tag?, starred?, photo?}]`, `rows: [{label, values, best?, quiet?}]`, `selected?`, `onSelect?`, `onOpen?`, `openLabel?` | Options side by side on a phone: one snapping column each, headed by a 4:3 photo (or, without one, the option's title in its place) with its number and tag, then a cell per row that labels itself (12px label, 14px value). `best` bolds one value; `quiet` keeps a row's label for assistive tech only, as for a price. A new `selected` scrolls its column to the start and swiping to a column calls `onSelect`, so a map or list can follow along. `onOpen` makes each column head a button; `openLabel` adds a link-style line with a chevron under each title, such as See details. `starred` puts a star in an item's tag to mark the recommended option. |
| `Photos` | `items: [{src, alt}]`, `label`, `title?`, `layout?`: `grid` (default) or `strip`, `bleed?` | Responsive grid with consistent crops; a single photo keeps its own ratio, never wider than its source and at most 600px tall. An explicit strip of several photos shows them at one shared height, each at its natural ratio (a photo wider than 85% of the strip is cropped), scrolls horizontally, and, when it holds more than one photo, rests between the card's text margins on a phone and runs off the trailing edge from 768px, scrolling its photos out to the card's edges either way; a lone photo stays contained, and `bleed` overrides. Tapping a photo opens the [photo viewer](controls.md#photo-viewer) at it, named by `title` (default `label`), so give a strip a short `title` such as the place's name. A strip that overflows carries previous and next arrows for a mouse, 12px in from its visible edges; each disappears at its end. |
| `StripArrows` | `atStart`, `atEnd`, `onPrevious`, `onNext` | The same arrows for a horizontal gallery you build yourself: place it inside a `position: relative` box around the strip, and page the strip one slide at a time from the callbacks. `Photos` and the product components already carry them. |
| `PhotoViewer` | `photos: Photo[]`, `start`, `title`, `detail?`, `onClose` | The [photo viewer](controls.md#photo-viewer) for photos you lay out yourself: mount it from a photo's click at that photo's index and unmount it in `onClose`. `Photos` and the product components already open it. |
| `RecommendationGrid` | children | Responsive grid of recommendation cards: one column on phones, two at page width. |
| `RecommendationCard` | `number`, `title`, `photos?: [{src, alt}]`, `eyebrow?`, `recommended?`, `photoCredit?`, `links?: RecommendationLink[]`, children | Restaurants, destinations, stays, or other researched options. Plain option number, optional neutral “Recommended” label, snapping photo carousel with 4:3 crops and credit, content, and external source links. A single photo keeps its natural ratio. Compose `Facts`, `Text`, and calm `Callout` content inside it. |

Use `eyebrow` for category text; `recommended` supplies the recommendation label.

`Photo` is `{src, alt, fit?, position?, background?}`. `fit` is `contain` or `cover`; `position` is a CSS object-position such as `"50% 40%"`; `background` is a CSS color. Photo lists, row thumbnails, and product components honor these fields; omitted fields use the component defaults.

A custom button or link whose label is text, such as a card that opens a detail, marks that text with `className="file-hover-underline"`: it underlines while the button or link is hovered, as product names, compare-column titles and See details do.

`RecommendationLink` is the exported type `{ label: string; href: string }` used by `RecommendationCard.links`.

For a researched shortlist, use the reusable card instead of inventing a card and photo layout. Here `options` contains verified source data, imported `photos`, stable option numbers, and an explicit `recommended` flag:

```tsx
import { RecommendationCard, RecommendationGrid, Facts, Paragraph, Callout } from '@instinct/files';

<RecommendationGrid>{options.map(option =>
  <RecommendationCard key={option.number} number={option.number} title={option.name}
    eyebrow={option.category} recommended={option.recommended}
    photos={option.photos} photoCredit={option.photoCredit} links={option.links}>
    <Facts items={option.facts} />
    <Paragraph>{option.verdict}</Paragraph>
    {option.caveat && <Callout title="Before you choose" tone="warning">{option.caveat}</Callout>}
  </RecommendationCard>
)}</RecommendationGrid>
```

## More components

Read these when the page uses them:
- **Charts:** `BarChart`, `LineChart`, `Sparklines`, `RangeChart`, `StackedBar` and `DotChart` are in [charts](charts.md).
- **Controls (pages only):** `ButtonLink`, `FileButton`, `ChoiceRow`, `TextField`, `Slider`, `CloseButton` and `CopyButton`, and the photo viewer every photo set opens, are in [controls](controls.md).
- **Shopping:** `Product` and its cards, tiles, tables and dialogs, product photo preparation, product actions and comparison layouts are in [shopping components](shopping.md).
- **Lists (pages only):** `List`, a list the owner edits on the page, is in [lists](../lists.md).
