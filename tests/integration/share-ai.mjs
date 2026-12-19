#!/usr/bin/env node
/**
 * AI-readable share links against a throwaway database and API process.
 *
 *   - /s/:token renders the full article without JavaScript (chat AIs, crawlers)
 *   - ?format=markdown / Accept: text/markdown returns clean Markdown with
 *     absolute attachment URLs, ETag and permission headers
 *   - ?format=json mirrors the public API
 *   - password shares never leak content into the HTML and require unlock
 *   - edit shares still update through the public API
 *
 * Run as root with production env loaded (server must be built):
 *   sudo bash -c 'set -a; source /etc/360note/360note.env; set +a;
 *     /opt/node22/bin/node tests/integration/share-ai.mjs'
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import pg from 'pg';
import assert from 'node:assert/strict';
import { sha256 } from '../../apps/server/dist/lib/crypto.js';
import { repoRoot, nodeBin, createTestDatabase, dropTestDatabase } from './test-db.mjs';

const baseDatabaseUrl = process.env.DATABASE_URL;
if (!baseDatabaseUrl) throw new Error('DATABASE_URL is required');
const stamp = Date.now();
const database = `note360_share_ai_${stamp}`;
const port = 8894;
const dataDir = `/tmp/opencode/share-ai-data-${stamp}`;
const dbUrl = new URL(baseDatabaseUrl);
dbUrl.pathname = `/${database}`;
const base = `http://127.0.0.1:${port}`;
const email = `share-ai-${stamp}@invalid.local`;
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

async function req(pathname, { method = 'GET', cookie, body, headers = {} } = {}) {
  const requestHeaders = {
    'x-360note-csrf': '1',
    'x-forwarded-for': `198.51.100.${Math.floor(Math.random() * 200) + 20}`,
    ...headers,
  };
  if (cookie) requestHeaders.cookie = cookie;
  if (body !== undefined) requestHeaders['content-type'] = 'application/json';
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers: requestHeaders,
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

function cookieNamed(response, name) {
  const values = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
  const match = values.find((value) => new RegExp(`(?:^|;)\\s*(?:__Host-)?${name}=`).test(value));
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
    body: { email, displayName: 'Share tester', password, emailCode: '111111' },
  });
  assert.equal(response.status, 200, response.text);
  return { ...response.json, cookie: cookieNamed(response, 'nh_session') };
}

async function createNote(cookie, workspaceId, title, contentMd) {
  const response = await req('/api/notes', { method: 'POST', cookie, body: { workspaceId, title, contentMd } });
  assert.equal(response.status, 200, response.text);
  return response.json.note;
}

async function createShare(cookie, noteId, body) {
  const response = await req(`/api/notes/${noteId}/shares`, { method: 'POST', cookie, body });
  assert.equal(response.status, 200, response.text);
  return response.json.share;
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
  const attachmentUuid = '11111111-1111-4111-8111-111111111111';
  const marker = 'AI READABLE SHARE MARKER';
  const note = await createNote(
    account.cookie,
    workspaceId,
    'Share AI note',
    `# Share AI note\n\n${marker}\n\n![pic](/api/attachments/${attachmentUuid}/content)\n`,
  );

  const view = await createShare(account.cookie, note.id, { permission: 'view' });

  const html = await req(`/s/${view.token}`, { headers: { accept: 'text/html' } });
  assert.equal(html.status, 200, html.text);
  assert.match(html.headers.get('content-type') ?? '', /text\/html/);
  assert.match(html.text, new RegExp(marker));
  assert.match(html.text, new RegExp(`/s/${view.token}\\?format=markdown`));
  assert.match(html.text, /data-share-bootstrap="1"/);
  assert.equal(html.headers.get('x-robots-tag'), 'noindex');
  assert.match(html.text, /<title>Share AI note/);
  console.log('PASS  share HTML contains the full note without JavaScript');

  const markdown = await req(`/s/${view.token}?format=markdown`);
  assert.equal(markdown.status, 200, markdown.text);
  assert.match(markdown.headers.get('content-type') ?? '', /text\/markdown/);
  assert.match(markdown.text, /^# Share AI note/m);
  assert.match(markdown.text, new RegExp(marker));
  assert.match(markdown.text, new RegExp(`${base}/api/public/shares/${view.token}/attachments/${attachmentUuid}`));
  assert.equal(markdown.headers.get('x-note-version'), String(note.version));
  assert.equal(markdown.headers.get('x-share-permission'), 'view');
  const etag = markdown.headers.get('etag');
  assert.ok(etag, 'markdown response has an ETag');
  const cached = await req(`/s/${view.token}?format=markdown`, { headers: { 'if-none-match': etag } });
  assert.equal(cached.status, 304);
  const negotiated = await req(`/s/${view.token}`, { headers: { accept: 'text/markdown' } });
  assert.equal(negotiated.status, 200);
  assert.match(negotiated.headers.get('content-type') ?? '', /text\/markdown/);
  assert.match(negotiated.text, new RegExp(marker));
  console.log('PASS  share Markdown representation with absolute URLs, ETag and negotiation');

  const json = await req(`/s/${view.token}?format=json`);
  assert.equal(json.status, 200, json.text);
  assert.equal(json.json.note.id, note.id);
  assert.equal(json.json.permission, 'view');
  console.log('PASS  share JSON representation');

  const edit = await createShare(account.cookie, note.id, { permission: 'edit' });
  const edited = await req(`/api/public/shares/${edit.token}/note`, {
    method: 'PUT',
    body: { contentMd: '# Share AI note\n\nEdited through the share API.\n', baseVersion: note.version, guestName: 'AI' },
  });
  assert.equal(edited.status, 200, edited.text);
  const editedMarkdown = await req(`/s/${edit.token}?format=markdown`);
  assert.match(editedMarkdown.text, /Edited through the share API/);
  console.log('PASS  edit shares update through the public API');

  const lockedNote = await createNote(account.cookie, workspaceId, 'Locked share note', `# Locked share note\n\n${marker}\n`);
  const locked = await createShare(account.cookie, lockedNote.id, { permission: 'view', password: 'secret-pass-123' });
  const lockedHtml = await req(`/s/${locked.token}`, { headers: { accept: 'text/html' } });
  assert.equal(lockedHtml.status, 200);
  assert.ok(!lockedHtml.text.includes(marker), 'password share HTML must not leak content');
  assert.ok(!lockedHtml.text.includes('<title>Locked share note'), 'password share must not leak the title');
  const lockedMarkdown = await req(`/s/${locked.token}?format=markdown`);
  assert.equal(lockedMarkdown.status, 401);
  const unlock = await req(`/api/public/shares/${locked.token}/unlock`, { method: 'POST', body: { password: 'secret-pass-123' } });
  assert.equal(unlock.status, 200, unlock.text);
  const accessToken = unlock.json.accessToken;
  assert.ok(accessToken);
  const unlockedMarkdown = await req(`/s/${locked.token}?format=markdown`, { headers: { 'x-share-access': accessToken } });
  assert.equal(unlockedMarkdown.status, 200, unlockedMarkdown.text);
  assert.match(unlockedMarkdown.text, new RegExp(marker));
  console.log('PASS  password shares stay private until unlocked');

  const missing = await req(`/s/nonexistent-token-123456?format=markdown`);
  assert.equal(missing.status, 404);
  const missingJson = await req(`/s/nonexistent-token-123456?format=json`);
  assert.equal(missingJson.status, 404);
  console.log('PASS  missing shares return 404 for machine formats');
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
      console.error('failed to drop share ai database', error.message);
    }
    await fs.rm(dataDir, { recursive: true, force: true }).catch(() => {});
  });
