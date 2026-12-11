# 360note CLI

Package: `packages/cli` (`@360note/cli`, Node 22+), zero runtime dependencies.

## Install from this repository

```bash
git clone https://github.com/widgeted/360note.git
cd 360note
npm install
npm run build -w @360note/cli
npm install -g ./packages/cli
```

## Login

Create an API token in 360note → Settings → API, then:

```bash
360note login --token nh_... --url https://360note.com
360note whoami
```

Config is stored at `~/.config/360note/config.json` with mode `0600` (override
the directory with `NOTE360_CONFIG_DIR`). `NOTE360_TOKEN` / `NOTE360_URL` can
also supply credentials for ephemeral CI runs; `360note logout` removes the file.

## Commands

```text
workspace list
folder list --workspace <id>
note list --workspace <id> [--folder <id>] [--filter all|favorites|recent|trash] [--limit 20] [--offset 0] [--sort updated|created|title|opened]
note read <id-or-url> [--json]
note create --workspace <id> --title "..." [--file note.md] [--tags a,b]
note update <id-or-url> --base-version <n> [--file note.md] [--title "..."] [--tags a,b] [--auto]
note delete <id-or-url>
note restore <id-or-url>
search "keyword" --workspace <id> [--limit 20]
upload <note-id> ./image.png
share <note-id> [--permission view|comment|edit] [--password ...] [--expires 2026-12-31T00:00:00Z]
mcp
```

Every command accepts `--json` (or `NOTE360_JSON=1`) for machine-readable output.
`note read` prints only the Markdown body by default, so this works:

```bash
360note note read "$URL" > note.md
$EDITOR note.md
360note note update "$URL" --base-version 12 --file note.md
```

`note update` always sends a full replacement body and requires the version read
immediately before editing. A conflict means the note changed; re-read and merge.

## stdio MCP bridge

Clients that only support local stdio servers can launch:

```bash
360note mcp
```

It forwards JSON-RPC lines to the hosted `POST /api/mcp` endpoint using the
saved token. Example Claude Code config:

```json
{
  "mcpServers": {
    "360note": { "command": "360note", "args": ["mcp"] }
  }
}
```

## Uploads

`upload` uses multipart form data, so large files are streamed by the server
with the normal 25 MB upload limit. It prints a ready-to-paste Markdown snippet.
