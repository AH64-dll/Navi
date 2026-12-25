# Lists the owner edits

A `List` is a list the owner keeps on a File's page, such as things to buy, pack or do. You write its rows as data. The owner checks rows off, adds, edits and deletes them on the page, and each edit saves to the File; anyone else sees the list read-only. Use `Rows` for a list the owner only reads, such as search results.

## Make one

Follow [create and compose](page.md) and [check, build and publish](publish.md), with these changes:

- **Compose:** draw each list as `<List collection="<id>" />`, with `checks` for a list the owner checks off. The code holds no rows.
- **Check:** the rows are saved data, not page code, so the snapshot and every local render draw each List empty. Check the page around it.
- **Fill:** after the build, add each Collection, then one Item per row with the Collection as `--parent`. Add every Collection, even an empty one: the owner adds rows only to a list the File holds.
- **See the rows:** once filled, the private preview (`tools file preview`) draws them as a visitor sees them: check circles that cannot be ticked, and no way to add, edit or delete a row. Only the signed-in owner gets those. Its screenshot is your picture of the rows: send it with your report.
- **Photos:** give each product row its photo. Save the product image to your workspace, store it with `add-image`, and set the row's `photo` to `{src, alt}` with that `src`.

```tsx
import { FileCard, Group, Header, List } from '@instinct/files';

export function App() {
    return <FileCard>
        <Header title="Packing for Tahoe" intro="Check things off as they go in the bag." />
        <Group label="Clothes" heading><List collection="clothes" checks /></Group>
        <Group label="Gear" heading><List collection="gear" checks /></Group>
    </FileCard>;
}
```

```bash
tools file add-node --file-id "$file_id" --id clothes --type Collection
tools file add-node --file-id "$file_id" --id gear --type Collection
tools file add-node --file-id "$file_id" --id fleece --parent clothes --type Item --props-stdin <<'EOF_PROPS'
{"title":"Fleece jacket","detail":"Nights drop to 20°F"}
EOF_PROPS
```

Keep each List's collection id when you revise the page: the rows, the owner's included, stay through every build.

Done when `tools file read --file-id "$file_id" --data` shows each Collection with its rows. That read is the proof of the rows: the page draws them from this saved data each time it opens.

Before you report, check that each `collection` id in the page code names a Collection the read shows. A List whose id names no Collection draws empty. Fix the id in the code or the Collection, then build again.

The snapshot and local renders always draw a List empty: that is never a reason to replace it with `Rows`. In the preview, a filled List draws its rows. If it draws empty, the page and the data do not match: fix the id, keep the List.

Report the list as ready: give the rows the read returned in each list, and what you saw of the page around them. Asked for a screenshot of the rows, send the preview's screenshot. If you have no preview, answer with the read.

## A row

| Prop | Shows |
| --- | --- |
| `title` | The row's name; every row has one |
| `detail` | One short line under the title |
| `note` | The owner's note; leave it to them |
| `done` | `true` when checked off |
| `price`, `was` | The price now and before a sale, such as `$135` and `$165` |
| `store` | Where the price is from |
| `rating`, `reviews` | The rating out of 5 and the count of reviews, as numbers |
| `badge` | A word or two, such as `30% off` |
| `url` | The product page |
| `photo`, `photos` | `{src, alt}` with a `src` from `add-image`: the row's photo, and the photos the open row shows |

Any of `price`, `store`, `rating`, `badge`, `photo` or `url` makes the row a product the owner opens to read and write a note; with a `url` it also has the owner's buy button ([shopping actions](interactions.md#shopping-actions)).

## What the owner changed

An owner's edit wakes no agent, so read the list with `tools file read --file-id "$file_id" --data` each time you work on it. A row the owner added has an id that starts with `item-`, a row they deleted is gone, and `done` and `note` hold what they set. Change only the rows the request is about, with `update-node`, and add a row when the owner asks for something that belongs on the list.
