# Link previews

Anyone with the link sees the preview card. The returned access determines who can open the page. The server renders the selected card at publication, 1200×630 on a warm sand ground, with a 320×320 square for WhatsApp. Treat it as part of the File: the title is chosen at [create](page.md#1-create-the-file-and-check-out-its-project), the image while [gathering photos](page.md#2-gather-the-photos-and-the-preview-image), and the image and description are passed at [publish](publish.md#6-publish).

## What the card shows

- **Title**: the File's title, set once at `file create` (at most 256 UTF-8 bytes) and fixed for the File's life. It is set at 72px across the top of the card, wraps to at most three lines, and is cut at a word with an ellipsis after that.
- **Photo**: the first image in `preview_images` fills the whole card, and the WhatsApp square, as a halftone: soft sand lines whose weight follows the photo's light and dark areas, behind the title. Only the first image is drawn; any others are checked but not shown.
- **Marks**: the Files icon bottom left and the Instinct wordmark bottom right.
- **Description**: `preview_description`, shown under the title where the channel has room.

## Choosing the images

- PNG, JPEG, WebP or GIF, at most 10 MiB and 16 million pixels per image. Never a URL and never a path outside the project. Download remote photos into the project before `file build`; the server does not fetch anything for the card.
- Prepare an image for every authored page.
- Choose an image with a clear subject, strong contrast between subject and background, and a composition that survives a wide 1200×630 crop and a square crop. Inspect it at the card dimensions. Prefer a photo the page already shows. When none survives both crops, crop another photo of the same subject for the card alone.
- When a suitable source image is unavailable, create one as [Imagery](design/principles.md#imagery) describes. Save the result inside the project before building.

## Access

The card, its photo and the description are visible to anyone who receives the link even when the File is PRIVATE. Choose imagery and a description that are safe to show without opening the page; select `[]` and omit the description when nothing about the File should be shown before sign-in. Keep the authorized audience; access decides who can open the page, never what the card shows.
