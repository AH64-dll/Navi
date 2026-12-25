---
patterns:
  - name: file
    path: ^/file/d/[^/]+
    expect: ["Google Drive", "Download"]
  - name: folder
    path: ^/drive/(u/[0-9]+/)?folders/
    expect: ["Google Drive", "My Drive"]
---
## File
`/file/d/<id>/view` (also `/file/d/<id>`). Page title "<file name> - Google Drive"; toolbar with "Download".

## Folder
`/drive/folders/<id>`; with several signed-in accounts, `/drive/u/<n>/folders/<id>` or `?authuser=<n>`.
