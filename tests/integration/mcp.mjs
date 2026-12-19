#!/usr/bin/env node
/**
 * MCP + CLI integration against a throwaway database and API process.
 *
 * Verifies the AI access surface end to end:
 *   - Bearer tokens can read /api/auth/me, /api/workspaces and /api/mcp
 *   - MCP initialize / tools list / tool calls
 *   - version-safe updates (stale baseVersion is rejected, not overwritten)
 *   - search, tags, share links and base64 attachment upload
 *   - read-only tokens cannot call write tools
 *   - the CLI can login, read, search and update against the same server
 *
 * Run as root with production env loaded (server and CLI must be built):
 *   sudo bash -c 'set -a; source /etc/360note/360note.env; set +a;
 *     /opt/node22/bin/node tests/integration/mcp.mjs'
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';
import assert from 'node:assert/strict';
import { sha256 } from '../../apps/server/dist/lib/crypto.js';
import { repoRoot, nodeBin, createTestDatabase, dropTestDatabase } from './test-db.mjs';

const baseDatabaseUrl = process.env.DATABASE_URL;
if (!baseDatabaseUrl) throw new Error('DATABASE_URL is required');
const stamp = Date.now();
const database = `note360_mcp_${stamp}`;
const port = 8895;
const dataDir = `/tmp/opencode/mcp-data-${stamp}`;
const cliDir = `/tmp/opencode/mcp-cli-${stamp}`;
const dbUrl = new URL(baseDatabaseUrl);
dbUrl.pathname = `/${database}`;
const base = `http://127.0.0.1:${port}`;
const email = `mcp-${stamp}@invalid.local`;
const password = 'K9m!tR4#vQ2@2026';
let child = null;
let pool = null;

async function waitForHealth(timeoutMs = 30_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (child?.exitCode !== null && child?.exitCode !== undefined) throw new Error(`API exited with ${child.exitCode}`);
    try {
      const response = await fetch(`${base}/health`);
      if (response.ok) return;
    } catch {
      /* not ready */
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error('API did not become healthy');
}

async function req(pathname, { method = 'GET', cookie, body, token } = {}) {
  const headers = { 'x-360note-csrf': '1', 'x-forwarded-for': `198.51.100.${Math.floor(Math.random() * 200) + 20}` };
  if (cookie) headers.cookie = cookie;
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* ignore */
  }
  return { status: response.status, json, text, headers: response.headers };
}

function responseCookies(response) {
  return typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie()
    : [response.headers.get('set-cookie') ?? ''];
}

function cookieNamed(response, name) {
  const match = responseCookies(response).find((value) => new RegExp(`(?:^|;)\\s*(?:__Host-)?${name}=`).test(value));
  return (match ?? '').split(';')[0];
}

async function register() {
  await pool.query(
    `INSERT INTO email_codes (email, purpose, code_hash, expires_at)
     VALUES ($1, 'register', $2, now() + interval '10 minutes')`,
    [email, sha256(`register:${email}:111111`)],
  );
  const response = await req('/api/auth/register', {
    method: 'POST',
    body: { email, displayName: 'MCP tester', password, emailCode: '111111' },
  });
  assert.equal(response.status, 200, response.text);
  return { ...response.json, cookie: cookieNamed(response, 'nh_session') };
}

let rpcId = 0;
async function rpc(token, method, params = {}) {
  rpcId += 1;
  const response = await req('/api/mcp', {
    method: 'POST',
    token,
    body: { jsonrpc: '2.0', id: rpcId, method, params },
  });
  assert.equal(response.status, 200, `MCP ${method}: ${response.text}`);
  return response.json;
}

async function tool(token, name, args = {}) {
  const response = await rpc(token, 'tools/call', { name, arguments: args });
  return response.result;
}

function toolValue(result) {
  if (result.isError) throw new Error(`tool failed: ${result.content?.[0]?.text}`);
  return result.structuredContent ?? JSON.parse(result.content?.[0]?.text ?? '{}');
}

function cli(args, env = {}) {
  return execFileSync(process.execPath, ['packages/cli/dist/index.js', ...args], {
    cwd: repoRoot,
    env: { ...process.env, NOTE360_CONFIG_DIR: cliDir, ...env },
    encoding: 'utf8',
  });
}

async function main() {
  await createTestDatabase(baseDatabaseUrl, database);
  child = spawn(nodeBin, ['apps/server/dist/index.js'], {
    cwd: repoRoot,
    env: {
      ...process.env,
      DATABASE_URL: dbUrl.toString(),
      PORT: String(port),
      HOST: '127.0.0.1',
      NODE_ENV: 'production',
      PUBLIC_ORIGIN: base,
      NOTE360_DATA_DIR: dataDir,
      WEB_DIST: repoRoot + '/apps/web/dist',
      NOTE360_ENV_FILE: '/tmp/opencode/nonexistent.env',
      SMTP_HOST: '',
      REGISTRATION_MODE: 'open',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await waitForHealth();
  pool = new pg.Pool({ connectionString: dbUrl.toString(), max: 5 });

  const account = await register();
  const workspaceId = account.workspaces.find((workspace) => workspace.kind === 'personal').id;

  const created = await req('/api/tokens', { method: 'POST', cookie: account.cookie, body: { name: 'MCP test', scopes: ['notes:read', 'notes:write'] } });
  assert.equal(created.status, 200, created.text);
  const token = created.json.token;
  assert.ok(token.startsWith('nh_'), 'token has the expected prefix');

  const readOnly = await req('/api/tokens', { method: 'POST', cookie: account.cookie, body: { name: 'MCP read only', scopes: ['notes:read'] } });
  assert.equal(readOnly.status, 200, readOnly.text);
  const readToken = readOnly.json.token;

  // Token guard additions: whoami and workspace listing are allowed for tokens.
  const me = await req('/api/auth/me', { token });
  assert.equal(me.status, 200, me.text);
  assert.equal(me.json.user.email, email);
  const workspaces = await req('/api/workspaces', { token });
  assert.equal(workspaces.status, 200, workspaces.text);
  assert.ok(workspaces.json.workspaces.some((workspace) => workspace.id === workspaceId));
  const forbidden = await req('/api/tokens', { token });
  assert.equal(forbidden.status, 403, 'tokens still cannot manage tokens');
  console.log('PASS  tokens can read profile/workspaces but not account settings');

  // MCP handshake + discovery.
  const init = await rpc(token, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  assert.equal(init.result.serverInfo.name, '360note');
  assert.equal(init.result.protocolVersion, '2025-06-18');
  const list = await rpc(token, 'tools/list');
  const names = list.result.tools.map((entry) => entry.name).sort();
  for (const expected of ['whoami', 'list_workspaces', 'list_folders', 'list_notes', 'search_notes', 'get_note', 'create_note', 'update_note', 'trash_note', 'restore_note', 'list_tags', 'create_share_link', 'upload_attachment']) {
    assert.ok(names.includes(expected), `missing tool ${expected}`);
  }
  assert.ok(list.result.tools.every((entry) => entry.inputSchema?.type === 'object'));
  const notification = await req('/api/mcp', { method: 'POST', token, body: { jsonrpc: '2.0', method: 'notifications/initialized' } });
  assert.equal(notification.status, 202);
  console.log('PASS  MCP initialize, tools/list and notifications');

  const who = toolValue(await tool(token, 'whoami'));
  assert.equal(who.user.email, email);
  assert.ok(who.workspaces.some((workspace) => workspace.id === workspaceId));
  const folders = toolValue(await tool(token, 'list_folders', { workspaceId }));
  assert.ok(Array.isArray(folders.folders));
  console.log('PASS  MCP whoami/list_folders');

  const createdNote = toolValue(
    await tool(token, 'create_note', {
      workspaceId,
      title: 'MCP note',
      contentMd: '# MCP note\n\nHello from an agent.\n',
      tagNames: ['ai', 'mcp'],
    }),
  );
  const noteId = createdNote.note.id;
  assert.equal(createdNote.note.version, 1);
  const read = toolValue(await tool(token, 'get_note', { noteId }));
  assert.match(read.note.contentMd, /Hello from an agent/);
  assert.deepEqual(read.note.tags.map((tag) => tag.name).sort(), ['ai', 'mcp']);
  const tags = toolValue(await tool(token, 'list_tags', { workspaceId }));
  assert.ok(tags.tags.some((tag) => tag.name === 'mcp' && tag.noteCount === 1));

  const listed = toolValue(await tool(token, 'list_notes', { workspaceId, q: 'agent' }));
  assert.ok(listed.notes.some((note) => note.id === noteId));
  const searched = toolValue(await tool(token, 'search_notes', { workspaceId, query: 'agent' }));
  assert.ok(searched.notes.some((note) => note.id === noteId));
  console.log('PASS  MCP create/read/list/search/tags');

  const updated = toolValue(
    await tool(token, 'update_note', { noteId, baseVersion: 1, contentMd: '# MCP note\n\nEdited by an agent.\n' }),
  );
  assert.equal(updated.note.version, 2);
  const stale = await tool(token, 'update_note', { noteId, baseVersion: 1, contentMd: '# stale\n' });
  assert.equal(stale.isError, true, 'stale baseVersion must be rejected');
  assert.match(stale.content[0].text, /更新/);
  const reread = toolValue(await tool(token, 'get_note', { noteId }));
  assert.match(reread.note.contentMd, /Edited by an agent/);
  assert.equal(reread.note.version, 2);
  console.log('PASS  MCP update is version safe');

  const share = toolValue(await tool(token, 'create_share_link', { noteId, permission: 'view' }));
  assert.match(share.url, /\/s\/[A-Za-z0-9_-]+$/);
  const publicToken = share.url.split('/s/')[1];
  const publicShare = await req(`/api/public/shares/${publicToken}`);
  assert.equal(publicShare.status, 200, publicShare.text);
  assert.match(publicShare.json.note.contentMd, /Edited by an agent/);
  console.log('PASS  MCP create_share_link produces a readable public share');

  const upload = toolValue(
    await tool(token, 'upload_attachment', {
      noteId,
      filename: 'agent.txt',
      mime: 'text/plain',
      contentBase64: Buffer.from('hello from mcp').toString('base64'),
    }),
  );
  assert.equal(upload.attachment.filename, 'agent.txt');
  assert.ok(upload.attachment.url.startsWith('/api/attachments/'));
  const bytes = await req(upload.attachment.url, { token });
  assert.equal(bytes.status, 200);
  assert.equal(bytes.text, 'hello from mcp');
  console.log('PASS  MCP base64 attachment upload');

  const readTools = await tool(readToken, 'create_note', { workspaceId, title: 'nope' });
  assert.equal(readTools.isError, true, 'read-only token cannot write');
  assert.match(readTools.content[0].text, /notes:write/);
  assert.equal(toolValue(await tool(readToken, 'get_note', { noteId })).note.id, noteId);
  console.log('PASS  read-only token can read but not write');

  const trashed = toolValue(await tool(token, 'trash_note', { noteId }));
  assert.equal(trashed.ok, true);
  const trashList = toolValue(await tool(token, 'list_notes', { workspaceId, filter: 'trash' }));
  assert.ok(trashList.notes.some((note) => note.id === noteId));
  await tool(token, 'restore_note', { noteId });
  const restored = toolValue(await tool(token, 'get_note', { noteId }));
  assert.equal(restored.note.id, noteId);
  console.log('PASS  MCP trash/restore');

  // CLI against the same API.
  await fs.mkdir(cliDir, { recursive: true });
  const login = cli(['login', '--token', token, '--url', base]);
  assert.match(login, /已登录/);
  const whoJson = JSON.parse(cli(['whoami', '--json']));
  assert.equal(whoJson.user.email, email);
  const workspaceJson = JSON.parse(cli(['workspace', 'list', '--json']));
  assert.ok(workspaceJson.workspaces.some((workspace) => workspace.id === workspaceId));
  const readMarkdown = cli(['note', 'read', noteId]);
  assert.match(readMarkdown, /Edited by an agent/);
  const searchJson = JSON.parse(cli(['search', 'agent', '--workspace', workspaceId, '--json']));
  assert.ok(searchJson.notes.some((note) => note.id === noteId));
  const noteFile = path.join(cliDir, 'note.md');
  await fs.writeFile(noteFile, '# MCP note\n\nEdited from the CLI.\n');
  const updatedByCli = cli(['note', 'update', noteId, '--base-version', '2', '--file', noteFile, '--json']);
  assert.equal(JSON.parse(updatedByCli).note.version, 3);
  const shareByCli = cli(['share', noteId, '--permission', 'comment', '--json']);
  assert.match(JSON.parse(shareByCli).url, /\/s\//);
  console.log('PASS  CLI login/read/search/update/share');

  const shared = toolValue(await tool(token, 'get_note', { noteId }));
  assert.match(shared.note.contentMd, /Edited from the CLI/);
  console.log('PASS  MCP + CLI share the same account state');
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (child) {
      child.kill('SIGTERM');
      await new Promise((resolve) => {
        const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 3000);
        child.once('exit', () => { clearTimeout(timer); resolve(); });
      });
    }
    if (pool) await pool.end().catch(() => {});
    try {
      await dropTestDatabase(baseDatabaseUrl, database);
    } catch (error) {
      console.error('failed to drop mcp database', error.message);
    }
    await fs.rm(dataDir, { recursive: true, force: true }).catch(() => {});
    await fs.rm(cliDir, { recursive: true, force: true }).catch(() => {});
  });
