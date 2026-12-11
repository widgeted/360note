# ADR-012: AI agent access through MCP, CLI and a Skill

- Status: accepted
- Date: 2026-12-11

## Context

A direct competitor review (NoteDeep, https://www.notedeep.com) showed that a
note app becomes materially easier for AI to use when it ships three things
together:

1. a hosted **MCP** endpoint with version-safe page tools,
2. a **CLI** with the same commands and `--json` output,
3. a **Skill** that teaches the agent the product's Markdown and update rules.

360note already had a scoped REST API (`notes:read` / `notes:write` bearer
tokens), so the missing piece was protocol and packaging, not storage. The
security posture also had to stay unchanged: tokens are created in the UI,
revocable, scoped and limited to notes endpoints.

## Decision

1. **Hosted, stateless MCP over HTTP** at `POST /api/mcp`, JSON-RPC 2.0, using
   the existing `Authorization: Bearer nh_...` token. No OAuth server, no new
   credential type. `initialize`, `ping`, `tools/list`, `tools/call` and
   notifications are supported; GET returns 405.
2. **Tools are note-centric only**: whoami, list_workspaces, list_folders,
   list_notes, search_notes, get_note, list_tags, create_note, update_note,
   trash_note, restore_note, create_share_link, upload_attachment. No session,
   token, admin, backup or account management tools.
3. **Scope is enforced per tool**, because every MCP call is an HTTP POST and
   the generic method-based token guard cannot distinguish a read tool from a
   write tool. `notes:read` covers read tools; `notes:write` covers mutations.
4. **Version-safe writes**: `update_note` requires the `baseVersion` returned by
   the last read. A stale version is rejected (never force-overwritten), matching
   the web editor's optimistic concurrency rule.
5. **One implementation per side effect**: share creation and attachment storage
   were extracted into services used by both REST and MCP, so permissions,
   password hashing, vault encryption, thumbnails and audit cannot drift.
6. **CLI** (`packages/cli`, zero runtime dependencies) mirrors the tools:
   login/logout, whoami, workspace/folder/note commands, search, upload, share,
   and a `mcp` stdio bridge for clients that cannot speak remote HTTP MCP.
   Every command supports `--json`.
7. **Skill** lives in `skills/360note/SKILL.md` with references for MCP, CLI and
   Markdown. It documents discovery-first ids, version-safe updates, share-link
   capability semantics and the rule that tokens never go into notes.
8. **Discoverability**: `/llms.txt` describes the REST API, MCP endpoint, tool
   list, CLI commands, share-link formats and security boundaries. Settings → API
   shows the MCP endpoint and how to install the CLI/Skill.
9. **Deliberately not adopted** from the competitor: property queries, saved
   graph/kanban views, real-time CRDT collaboration, local directory sync,
   whiteboards, and the custom block ecosystem. They are either niche for our
   audience or large enough to dilute the core editing/search/sharing quality.

## Consequences

- Any MCP client can read and edit notes with a token the user already owns; no
  new server-side secret or third-party dependency is introduced.
- Read-only tokens cannot write through MCP even though the transport is POST.
- Encrypted vault workspaces remain unavailable to API tokens, as before; the
  agent receives a clear “locked” error and must ask the user.
- Share creation via MCP is intentionally limited to `view` / `comment` / `edit`
  with optional password and expiry; the URL is a capability and is returned to
  the user, never logged.
- The CLI ships in the monorepo and is installable from source. Publishing to
  npm can happen later without changing the protocol.
- Tool schemas are generated from Zod, so validation and MCP discovery cannot
  disagree.
