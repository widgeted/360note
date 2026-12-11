---
name: 360note
description: Read, search, create, update and share 360note / 360笔记 notes through the hosted MCP server or the 360note CLI. Use whenever the user asks to save something into 360note, find their notes, update a note, or turn text into a 360note page.
---

# 360note skill

360note is a Markdown-native notebook. You reach it through either:

1. **MCP (preferred)** — remote HTTP MCP at `POST /api/mcp`, JSON-RPC 2.0,
   authenticated with an API token (`Authorization: Bearer nh_...`).
2. **CLI** — `360note ...` commands with the same token, useful for shell
   scripts and local stdio MCP clients (`360note mcp`).

Both use the same account and the same permission model. A token is created in
the app under **Settings → API**. Treat it like a password: never write it into
a note, commit it, or echo it back to the user.

See `references/mcp.md`, `references/cli.md` and `references/markdown.md`.

## First call

Always discover real ids before writing:

- MCP: call `whoami`, then `list_workspaces`. Optionally `list_folders`.
- CLI: `360note whoami`, `360note workspace list`.

Never invent a `workspaceId`, `noteId` or folder id.

## Reading

- MCP `get_note` returns the Markdown body as `note.contentMd`, plus
  `note.version`, tags, folder path and attachments.
- MCP `search_notes` finds notes by title, body, tags, attachment filenames and
  OCR text.
- CLI `360note note read <id-or-url> --json` and `360note search "..." --workspace <id>`.

When the user gives a URL like `https://360note.com/app/note/<uuid>`, the UUID in
it is the note id.

## Writing (version safe)

1. Read the note first and keep `note.version`.
2. Send the **full replacement** Markdown body.
3. Pass that version as `baseVersion`.
4. If the call fails with a version conflict, re-read, merge the user's change
   into the fresh body, and retry. Never force an overwrite with a stale body.

MCP: `update_note({ noteId, baseVersion, contentMd, title?, tagNames? })`.
CLI: `360note note update <id> --base-version <n> --file note.md`.

Create with `create_note` / `360note note create`. Prefer a short, descriptive
title; a leading `# Heading` is also accepted.

## Sharing

Use MCP `create_share_link` / CLI `360note share` when the user wants a link.
Permissions: `view`, `comment`, `edit`. Share links are capability URLs — anyone
with the link can read the note (and comment/edit when allowed). Do not post
them publicly unless the user asks. Password-protected shares require at least
8 characters.

## What not to do

- Do not paste API tokens, recovery keys or vault passwords into notes.
- Do not change unrelated notes, workspaces or tags without being asked.
- Do not silently “fix” formatting across a whole note; preserve the user's
  text, whitespace and custom Markdown unless asked.
- Encrypted (vault) workspaces need the in-browser space password and are not
  available to API tokens. Tell the user instead of retrying.

## Output style

After a write, report the note title, id and new version. After a search,
summarize matches and offer to read one. Keep confirmations short.
