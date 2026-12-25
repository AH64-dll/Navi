# Hosted web page: create and compose

Use this path only when the current tool catalog exposes `tools file`. Tool availability governs whether this destination is usable; otherwise follow Files recovery. It runs in order: steps 1 to 3 here, then steps 4 to 7 in [check, build and publish](publish.md). Before step 1, read the help for every `tools file` action the path calls in one `tools help` call of its own, and wait for that result before the first `tools file` command.

## 1. Create the File and check out its project

**A new File:** create a private File with a stable operation ID. Its title is the headline of the link preview card, its first words become the readable part of the File's link, and it cannot change later. Write it as the answer to the user's question, not a label: "Three carry-ons under 2 kg" beats "Luggage research". Keep it under about 40 characters, one line at full size; a second thought belongs in the preview description. Create a separate File for alternatives to compare or a distinct deliverable. Create a page of data a tool's data rules keep private, such as the user's bank data, with `--sensitive`, and only when the user asked for it; its title shows on the public link card, so keep amounts and account details out of it.

**A revision:** read the existing File and check out its selected successful revision; preserve its canonical link. Edit it as **Revising the page** in step 3 describes.

Check out the starter into a new absolute workspace directory in the workspace box, such as `/downloads/<slug>`: the project is composed, rendered and photographed there.

Done when the project directory holds the starter's `src/App.tsx` and `src/main.tsx`.

## 2. Gather the photos and the preview image

Follow [Imagery](design/principles.md#imagery) to choose the page's photos. Download each verified photo into the project's `src/photos/` with `curl` in the workspace, and copy any data file you prepared with `tools` in the tools box over with `tools workspace put --path FILE`. The hosted viewer blocks external image URLs, including origins declared in `file.json`, which enables API fetches only. If a photo cannot be retrieved, follow Imagery to choose a suitable replacement.

Choose the link preview image from these photos. Channels that support link previews unfurl the File URL as a public card: the first image fills the card and the WhatsApp square as a halftone behind the title, so pick a photo whose subject reads as a large, simple shape of light and dark, such as a landmark, a product on a plain ground or a landscape. Fine detail, faces, logos and images made of text disappear in the halftone.

Done when every photo the page uses and the preview image are files inside the project.

## 3. Compose the page

Read [Design](design/principles.md), the Instinct design system, and [components](design/components.md), the vocabulary, before writing the page; components names the chart, control and shopping references to read when the page uses them.

Everything comes from `@instinct/files`: the Files components, `FileRouter`, `Routes`, `Route`, `Link`, `NavLink`, and the `DsButton` primitives. The starter's `src/App.tsx` shows the shape: one `FileCard` with `Header` first, groups in the middle and `Closing` last; `src/main.tsx` mounts it inside `FileRouter` and stays the entrypoint. The page shares the viewer card's surface, `--ds-page`; the viewer's shell supplies the Sand ground around it, so never wrap a hosted page in `FileGround`. `src/style.css` holds only page-level rules; do not copy tokens or fonts into the project, the kit ships them. Prefix each new class you write there with a short page name, such as `trip-`, so it cannot match a kit class. Repeat a rule's full selector when a media query overrides it. Dependencies and compiler configuration are pinned; do not install packages, add build scripts/plugins, or import remote code.

```tsx
import { Callout, Caption, Closing, Facts, FileCard, Group, Header, NumberedList, Photos, Row, Rows } from '@instinct/files';
import diningRoom from './photos/dining-room.jpg';

<FileCard>
    <Header title="Cervejaria Ramiro" fact="Sat 19 Sep, 8 pm" intro="A seafood hall that has been packed every night since 1956. Here is how to do it well." />
    <Photos label="The dining room" items={[{ src: diningRoom, alt: "Tables inside the seafood hall" }]} />
    <Caption>{place.photoCredit}</Caption>
    <Group label="The facts">
        <Facts items={place.facts} />
        <Callout title="Closed Mondays" tone="warning">Plan dinner for Tuesday through Sunday.</Callout>
    </Group>
    <Group label="How it goes" heading><NumberedList items={place.steps} /></Group>
    <Group label="Order this" heading><Rows>{place.dishes.map((dish) => <Row key={dish.name} number={dish.number} name={dish.name} detail={dish.description} value={dish.price} valueKnown />)}</Rows></Group>
    <Closing>Hours checked 16 Sep.</Closing>
</FileCard>
```

The example assumes the verified venue photo was saved (in the workspace box) to `src/photos/dining-room.jpg` and its attribution recorded in `place.photoCredit`. Import local image files so both the renderer and hosted compiler include them; a string such as `"src/photos/dining-room.jpg"` is a publish input, not the rendered image URL. For a visual list, pass the imported image to `Row thumbnail={{ src: photo, alt: description }}`. Shopping options and researched shortlists have their own worked examples in [shopping components](design/shopping.md) and [`RecommendationCard`](design/components.md#content).

Links between routes are `Link` or `NavLink` elements; give one the `file-button is-compact` classes when it should look like a control.

Keep each list in one data array and render everything about it from that array. Store each option's number on its entry and show it through a component's `number` prop, so filters and sorts keep it. Compute each count, total, range and "N of M" from the rows in code, such as `` `${place.dishes.length} dishes` ``. When a script prepares the data, print its row count and first and last rows beside their sources before composing. Sort dates and numbers by value, not formatted text.

**Revising the page:** before editing, list what changed: values, removed options, statuses and dates. Rewrite each sentence, list item or data entry that holds an old value as a whole, rather than a fragment inside it. Put a new detail about an item already on the page into that item's entry. Keep each option's number, and give a new option the next unused number. Give a new entry each field its siblings have, taken from the source. After editing, search the source for each old value on that list. Then rewrite any Header, intro, group label, badge, callout, Closing, or link preview photo or description that still describes the old state.

**Responsive behaviour:** apply [Mobile-first pages](design/principles.md#mobile-first-pages) when choosing the composition. The card is fluid up to 1040px. From 768px the kit increases card padding and title size and adds grid columns; page-level layouts still need their own content-aware responsive composition.

**What the viewer already provides:** the trusted viewer shows the File title, sharing and details controls and the Instinct wordmark. Do not add a second logo, a Share button, an access selector, a "Made for" line or a browser frame inside the page. The content heading answers the user's question.

**The viewer sandbox:** the page runs in a sandboxed frame. `alert`, `confirm`, `prompt` and `print` do nothing, forms never submit, browser storage such as `localStorage` throws, and embedded frames and downloads the page creates itself, such as from a Blob, fail. Confirm with a second in-page button or an undo. Handle input with `type="button"` buttons and an Enter key handler. `navigator.clipboard` fails, so copy with `CopyButton`. Show generated content on the page rather than offering it as a download. The frame is as tall as the page, so `100vh`, fixed and sticky positioning follow the page, not the screen. A `<dialog>` opened with `showModal()` stays on screen.

**Honest interaction:** Use React state for temporary controls, `useLocalState` for device-local choices, and `useWakeAgent` for explicit owner actions. Read [File interactions](interactions.md) before adding persistence or an agent action; the built-in shopping button follows that contract. Use `TextLink` for source, menu, map, reservation, and merchant URLs. Opening a reservation page does not book a table. Use conversation replies for static output and viewers without an agent action. Sharing a page does not share device-local selections. Write each button label, hint, status and error from the code behind it, so a hint names only gestures the page handles and an error names its real cause.

**What the project may contain:** include only data the user intends to share. Exclude credentials, `.env`, tool-bridge configuration, internal instructions, and unrelated private context. Include task-relevant source content only within the intended audience; do not bundle raw workspace or integration exports. Use `file.json` to declare external HTTPS API origins, defaulting to none. External services still require CORS; there is no fetch proxy or runtime Instinct API access. Use [File interactions](interactions.md) for temporary and device-local state. No generated application backend, shared persistence, collaboration, live connectors, or AI execution is available.

Done when `src/App.tsx` composes the whole page from local data and imported photos. Continue with [check, build and publish](publish.md).
