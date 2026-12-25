---
host: drive.google.com
sites: [drive.google.com]
summary: "Google Drive files and folders by id. Native tool first when Google is connected."
capabilities: [native-tool:google-drive, signin:optional]
---
Use for: a shared Drive file's preview or a folder's file list by link.

## Top workflows
- Google connected: use `tools google-drive` with the file or folder id from the link. It lists and reads files without the browser.
- Browser, when Google is not connected or the tool cannot open the file: file `/file/d/<id>/view`, folder `/drive/folders/<id>`.

Prefer URLs over the Drive search box.
