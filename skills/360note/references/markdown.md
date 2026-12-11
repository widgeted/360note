# 360note Markdown

360note stores notes as GitHub-flavoured Markdown (`contentMd`). The rich-text
editor converts to and from this format, so an agent can safely write Markdown.

## Basics

- Headings `#` … `######`, lists, blockquotes, fenced code blocks.
- Bold `**text**`, italic `*text*`, strike `~~text~~`, highlight `<mark>`.
- GFM tables with pipe syntax; keep a header row and separator.
- Links `[label](https://…)`; images `![alt](https://…)`.
- Horizontal rule `---` (surround it with blank lines).

## Wiki links

Link another note by title:

```markdown
See [[Project plan]] and [[Meeting notes|last week's meeting]].
```

The editor resolves these to notes in the same workspace and keeps backlinks.

## Attachments

Upload through the API/CLI/MCP and reference the returned path:

```markdown
![diagram](/api/attachments/<attachment-id>/content)
[report.pdf](/api/attachments/<attachment-id>/content)
```

MCP `upload_attachment` and CLI `upload` return the attachment id, URL and a
ready-to-paste snippet. Do not reference local file paths — the server cannot
read the agent's filesystem.

## Titles

The note title is a separate field. When the body starts with `# Same title`,
360note strips that duplicate heading on save. Prefer passing `title` explicitly
and starting the body with content rather than another H1.

## Versioning

Every content change bumps `version` and creates a history snapshot for manual
edits. Always update with the version from the last read; never overwrite a note
whose version changed underneath you.

## Limits

- Title: 500 characters.
- Body: 2,000,000 characters.
- Tags: 50 per note, 80 characters each.
- Attachment: server limit 25 MB (MCP base64 tool 6 MB).
