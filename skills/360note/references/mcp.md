# 360note MCP

Endpoint: `POST /api/mcp` — stateless JSON-RPC 2.0 over HTTP.

```
Authorization: Bearer nh_...
Content-Type: application/json
Accept: application/json
```

Create the token in 360note under **Settings → API**. `notes:read` allows read
tools; `notes:write` allows create/update/trash/restore/share/upload.

## Tools

| Tool | Scope | Purpose |
|---|---|---|
| `whoami` | read | User, workspace memberships, token scopes, server version |
| `list_workspaces` | read | List accessible workspaces |
| `list_folders` | read | Folder tree of one workspace |
| `list_notes` | read | Note summaries, filters, pagination |
| `search_notes` | read | Full-text search |
| `get_note` | read | Markdown body, version, tags, attachments |
| `list_tags` | read | Tags and note counts |
| `create_note` | write | Create a Markdown note |
| `update_note` | write | Replace body/title with `baseVersion` |
| `trash_note` | write | Soft delete to recycle bin |
| `restore_note` | write | Restore from recycle bin |
| `create_share_link` | write | Create a view/comment/edit share URL |
| `upload_attachment` | write | Upload base64 file (≤ 6 MB); use CLI for larger |

## Example

```bash
curl -s https://360note.com/api/mcp \
  -H "Authorization: Bearer $NOTE360_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"whoami","arguments":{}}}'
```

Successful tool results contain `structuredContent` and a JSON `text` copy.
Tool failures set `isError: true` with a human-readable Chinese message.

## Version conflicts

`update_note` requires `baseVersion`. The latest value is `note.version` from
`get_note` / `list_notes`. If the note changed in the meantime the call returns
`isError` with `VERSION_CONFLICT`; re-read, merge, retry.

## Share links for chat AIs

When the user wants to hand a note to a chat AI that cannot use MCP:

- `GET /s/<token>` — server-rendered HTML; the full note is present without JS.
- `GET /s/<token>?format=markdown` (or `Accept: text/markdown`) — clean Markdown,
  absolute attachment URLs, `ETag`, `X-Note-Version`, `X-Share-Permission`.
- `GET /s/<token>?format=json` — same payload as `/api/public/shares/<token>`.
- Password-protected shares return the gate only and Markdown 401 until unlocked.

## Transport notes

- No session id is issued; every POST is independent.
- `initialize`, `ping`, `tools/list`, `tools/call` are supported.
- Notifications (`notifications/initialized`, no `id`) return HTTP 202.
- Batch requests are accepted as a JSON array.
- GET requests return 405; use POST.
