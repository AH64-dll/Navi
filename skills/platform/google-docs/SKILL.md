---
user-types: [individual]
name: google-docs
description: "Create and edit Google Docs with maximum fidelity through the complete native Docs API surface, runtime schema discovery, revision-safe mutations, and preservation of unknown structure."
---

# Google Docs

Use this skill when Google Docs is the selected destination or for a substantive edit to an existing Google Doc. Match the user's writing and document preferences from memory before composing content.

## Editing model

Use the native Docs object model for document editing:

1. **Native Docs API** for exact, structural, revision-safe reads and edits. This is the default.
2. **Drive HTML import** only to bootstrap a new prose-heavy document when import fidelity is acceptable, followed by native finishing edits.

Do not maintain or search for one-tool-per-request wrappers. The stable editing primitive is the whole native `documents.batchUpdate` body; it already supports mixed request variants and passes future fields through unchanged.

Do not edit Google Docs through browser or desktop UI control. If the live API cannot express a requested mutation, report that exact API boundary instead of substituting a UI path.

## Native tools

- `tools google-docs describe-schema` discovers the live API contract without bloating every tool definition.
- `tools google-docs get` returns Google's native Document JSON. It includes all tabs by default.
- `tools google-docs create` sends the complete native `documents.create` body.
- `tools google-docs batch-update` sends the complete native `documents.batchUpdate` body, including `requests`, `writeControl`, and fields added after this skill was written.
- `tools google-docs import-html` creates a document through Drive's HTML conversion. This is convenient but potentially lossy.
- `tools google-docs read` exports HTML for prose-oriented reading, not precise editing.

Select the intended account explicitly when more than one is connected:

```bash
tools google-docs list-accounts
tools google-docs get --account-id user@example.com --document-id DOCUMENT_ID
```

### Discover before using unfamiliar features

Start broad, then fetch only the relevant symbol and its transitive references:

```bash
tools google-docs describe-schema --kind index
tools google-docs describe-schema --kind method --name documents.batchUpdate --include-references
tools google-docs describe-schema --kind schema --name CreateParagraphBulletsRequest --include-references
```

Discovery is advisory: Google may expose preview fields before updating Discovery. A valid provider request the user needs may still be sent through `batch-update`; do not reject it merely because the schema snapshot does not mention it.

### Read before mutation

Call `get` immediately before an index-based mutation. Read the actual:

- `revisionId` for optimistic concurrency;
- `tabs[].tabProperties.tabId` and each tab's structural content;
- paragraph/table `startIndex` and `endIndex` values;
- segment IDs for headers, footers, and footnotes;
- existing named ranges, inline objects, positioned objects, suggestions, and styles that must survive.

Pass query parameters as one JSON object when needed:

```bash
tools google-docs get --document-id DOCUMENT_ID --query '{"suggestionsViewMode":"PREVIEW_SUGGESTIONS_ACCEPTED","includeTabsContent":true}'
```

Indexes are UTF-16 code-unit offsets, not bytes or Unicode code points. Use the provider's returned indexes rather than recomputing them from plain text. Include `tabId` in locations and ranges for tabbed documents.

### Create and edit with whole request bodies

Native blank document:

```bash
tools google-docs create --body '{"title":"Project brief"}'
```

For bodies containing user-visible text, use quoted stdin so the shell cannot reinterpret the content:

```bash
tools google-docs batch-update --document-id DOCUMENT_ID --body-stdin <<'EOF'
{
  "requests": [
    {"insertText":{"location":{"index":1,"tabId":"TAB_ID"},"text":"Launch plan\n"}},
    {"updateParagraphStyle":{"range":{"startIndex":1,"endIndex":13,"tabId":"TAB_ID"},"paragraphStyle":{"namedStyleType":"TITLE"},"fields":"namedStyleType"}}
  ],
  "writeControl":{"requiredRevisionId":"REVISION_ID_FROM_GET"}
}
EOF
```

Use one batch for independent edits based on the same revision. Google validates and applies a batch atomically. Order index-shifting changes from later indexes to earlier indexes, or separate structural insertion from a fresh read and styling pass. Operations that need an ID returned by a reply, such as creating then populating a footnote, require a second batch after reading the first response.

Always use `requiredRevisionId` for preservation-sensitive edits. On a revision conflict, re-read, relocate the intended semantic content, rebuild the batch, and retry once; never replay stale indexes.

## Preserve the document

Patch the smallest possible ranges and fields. Never reconstruct an entire document from exported HTML or plain text to make a local change. Such round trips can silently destroy tabs, comments, suggestions, named styles, equations, chips, links, headers, footers, footnotes, section settings, accessibility metadata, and future elements the client does not understand.

Use precise field masks. Preserve unknown provider fields by passing native JSON through, not decoding into a closed local model. After mutation, call `get` again and verify both the requested delta and nearby untouched structure.

Comments are Drive resources rather than document body requests. Use the Google Drive comment tools for comment creation, replies, and resolution; body edits still use Docs native operations.

## New polished documents

For prose-heavy creation, a two-pass build is efficient:

1. Import clean semantic HTML with `tools google-docs import-html --title ... --html-content-stdin`. Use body fragments only: headings, paragraphs, lists, emphasis, links, and tables. No CSS or full HTML document wrapper.
2. Call native `get`, then apply one native finishing batch for title/subtitle styles, paragraph spacing, table styling, real checkbox bullets, named ranges, and other exact structure.
3. Insert deliberately sized images after structure is stable.
4. Export to PDF, inspect every rendered page visually, fix pagination, and re-read the native structure.

`references/formatting-recipe.md` contains reliable request shapes and sizing guidance.

Prefer a concise living-doc shape: purpose/context, a compact status or decision summary, real headings, short comparison tables where rows and columns help, explicit next actions, sources, and a change log. Create named ranges around sections that will be updated later.

## Completion standard

Before reporting success:

1. Re-read the native document and confirm the requested structural delta.
2. Confirm preservation of adjacent content and important top-level structures.
3. For visual work, export PDF and inspect every rendered page.
4. Return the document link and summarize the concrete edits made.
