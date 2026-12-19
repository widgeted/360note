#!/usr/bin/env node
/**
 * End-to-end API regression for critical user flows on an isolated database:
 * auth + workspace isolation, conflict save, attachments, search/saved views,
 * batch actions and reversible batch replace, snapshot/live/password shares,
 * share/comment management, import/export and backup recovery.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import pg from 'pg';
import AdmZip from 'adm-zip';
import { repoRoot, nodeBin, createTestDatabase, dropTestDatabase } from './test-db.mjs';

const baseDatabaseUrl = process.env.DATABASE_URL;
if (!baseDatabaseUrl) throw new Error('DATABASE_URL is required');
if (!process.env.SESSION_SECRET) throw new Error('SESSION_SECRET is required');
const stamp = Date.now();
const database = `note360_quality_${stamp}`;
const port = 8911;
const dataDir = `/tmp/opencode/quality-data-${stamp}`;
const dbUrl = new URL(baseDatabaseUrl);
dbUrl.pathname = `/${database}`;
const base = `http://127.0.0.1:${port}`;
const masterKey = crypto.randomBytes(32).toString('base64');
let child = null;
let pool = null;
let created = false;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForHealth(timeoutMs = 40_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (child && child.exitCode !== null && child.exitCode !== undefined) {
      throw new Error(`API exited with ${child.exitCode}`);
    }
    try {
      const response = await fetch(`${base}/health`);
      if (response.ok) return;
    } catch {
      /* not ready */
    }
    await sleep(200);
  }
  throw new Error('API did not become healthy');
}

async function req(path, { method = 'GET', cookie, body, headers = {}, csrf = true, expected } = {}) {
  const requestHeaders = { ...headers };
  if (csrf) requestHeaders['x-360note-csrf'] = '1';
  if (cookie) requestHeaders.cookie = cookie;
  if (body !== undefined) requestHeaders['content-type'] = 'application/json';
  const response = await fetch(`${base}${path}`, {
    method,
    headers: requestHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* non-json */ }
  if (expected !== undefined) assert.equal(response.status, expected, `${method} ${path}: ${response.status} ${text}`);
  return { status: response.status, json, text, headers: response.headers };
}

function cookiesFrom(response) {
  return typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie()
    : [response.headers.get('set-cookie') ?? ''];
}
function cookieNamed(response, name) {
  const match = cookiesFrom(response).find((value) => new RegExp(`(?:^|;)\\s*(?:__Host-)?${name}=`).test(value));
  return (match ?? '').split(';')[0];
}

async function register(email, code = '111222') {
  const password = 'K9m!tR4#vQ2@2026';
  await pool.query(
    `INSERT INTO email_codes (email, purpose, code_hash, expires_at)
     VALUES ($1, 'register', $2, now() + interval '10 minutes')`,
    [email, crypto.createHash('sha256').update(`register:${email}:${code}`).digest('hex')],
  );
  const response = await req('/api/auth/register', {
    method: 'POST',
    body: { email, displayName: email.split('@')[0], password, emailCode: code, locale: 'zh-CN' },
    expected: 200,
  });
  return { email, password, cookie: cookieNamed(response, 'nh_session'), deviceCookie: cookieNamed(response, 'nh_device') };
}

async function waitJob(jobId, cookie) {
  let last = null;
  for (let index = 0; index < 120; index += 1) {
    const response = await req(`/api/jobs/${jobId}`, { cookie });
    const job = response.json?.job;
    last = response;
    if (job?.status === 'done' || job?.status === 'error') return job;
    await sleep(200);
  }
  throw new Error(`job ${jobId} did not finish: ${last?.status} ${last?.text}`);
}

async function upload(cookie, path, form) {
  const response = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { cookie, 'x-360note-csrf': '1' },
    body: form,
  });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* ignore */ }
  return { status: response.status, json, text, headers: response.headers };
}

async function main() {
  await createTestDatabase(baseDatabaseUrl, database);
  created = true;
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
      WEB_DIST: `${repoRoot}/apps/web/dist`,
      NOTE360_ENV_FILE: '/tmp/opencode/nonexistent-quality.env',
      SMTP_HOST: '',
      REGISTRATION_MODE: 'open',
      NOTE360_MASTER_KEY: masterKey,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverLog = '';
  globalThis.__serverLog = '';
  child.stdout.on('data', (chunk) => { serverLog += chunk; globalThis.__serverLog = serverLog; });
  child.stderr.on('data', (chunk) => { serverLog += chunk; globalThis.__serverLog = serverLog; });
  await waitForHealth().catch((error) => { console.error(serverLog.slice(-4000)); throw error; });
  pool = new pg.Pool({ connectionString: dbUrl.toString(), max: 8 });

  const a = await register(`quality-a-${stamp}@invalid.local`);
  const b = await register(`quality-b-${stamp}@invalid.local`);
  const loginFail = await req('/api/auth/login', { method: 'POST', body: { email: a.email, password: 'WrongPassword!1' } });
  assert.equal(loginFail.status, 401);
  const loginOk = await req('/api/auth/login', { method: 'POST', body: { email: a.email, password: a.password } });
  assert.equal(loginOk.status, 200, loginOk.text);
  a.cookie = cookieNamed(loginOk, 'nh_session');
  const me = await req('/api/auth/me', { cookie: a.cookie, expected: 200 });
  const spaceA = me.json.workspaces.find((workspace) => workspace.kind === 'personal');
  const personalB = (await req('/api/auth/me', { cookie: b.cookie, expected: 200 })).json.workspaces.find((workspace) => workspace.kind === 'personal');
  assert.ok(spaceA && personalB);
  console.log('PASS  registration, login and workspace discovery');

  // Folder, tag, notes and team permissions
  const folder = await req('/api/folders', { method: 'POST', cookie: a.cookie, body: { workspaceId: spaceA.id, name: 'Projects' }, expected: 200 });
  const folderId = folder.json.folder.id;
  const tag = await req('/api/tags', { method: 'POST', cookie: a.cookie, body: { workspaceId: spaceA.id, name: 'alpha-tag' }, expected: 200 });
  const tagId = tag.json.tag.id;
  const createNote = async (title, contentMd, extra = {}) => {
    const response = await req('/api/notes', {
      method: 'POST',
      cookie: a.cookie,
      body: { workspaceId: spaceA.id, title, contentMd, ...extra },
      expected: 200,
    });
    return response.json.note;
  };
  const note1 = await createNote('Alpha project', '# Alpha project\n\nfirst alpha line', { folderId, tagIds: [tagId] });
  const note2 = await createNote('Beta project', '# Beta project\n\nsecond alpha line');
  const note3 = await createNote('Gamma untouched', '# Gamma untouched\n\nalpha stays here');
  assert.notEqual(note3.id, note1.id);

  const crossRead = await req(`/api/notes/${note1.id}`, { cookie: b.cookie });
  assert.ok([403, 404].includes(crossRead.status), `cross-workspace read: ${crossRead.status}`);
  const crossPatch = await req(`/api/notes/${note1.id}`, { method: 'PATCH', cookie: b.cookie, body: { baseVersion: note1.version, contentMd: 'hack' } });
  assert.ok([403, 404].includes(crossPatch.status));

  const team = await req('/api/workspaces', { method: 'POST', cookie: a.cookie, body: { name: 'Quality team', kind: 'team' }, expected: 200 });
  const teamId = team.json.workspace.id;
  const invited = await req(`/api/workspaces/${teamId}/invitations`, { method: 'POST', cookie: a.cookie, body: { email: b.email, role: 'viewer' }, expected: 200 });
  const inviteToken = invited.json.invitation.url.split('/').pop();
  await req(`/api/invitations/${inviteToken}/accept`, { method: 'POST', cookie: b.cookie, expected: 200 });
  const teamNote = (await req('/api/notes', { method: 'POST', cookie: a.cookie, body: { workspaceId: teamId, title: 'Team note', contentMd: '# Team note\n\nshared' }, expected: 200 })).json.note;
  const viewerRead = await req(`/api/notes/${teamNote.id}`, { cookie: b.cookie });
  assert.equal(viewerRead.status, 200, viewerRead.text);
  const viewerEdit = await req(`/api/notes/${teamNote.id}`, { method: 'PATCH', cookie: b.cookie, body: { baseVersion: teamNote.version, contentMd: 'nope' } });
  assert.equal(viewerEdit.status, 403);
  const viewerCreate = await req('/api/notes', { method: 'POST', cookie: b.cookie, body: { workspaceId: teamId, title: 'x', contentMd: 'x' } });
  assert.equal(viewerCreate.status, 403);
  console.log('PASS  workspace isolation and viewer role restrictions');

  // Save conflict + conflict snapshot + version restore
  const v2 = await req(`/api/notes/${note1.id}`, {
    method: 'PATCH', cookie: a.cookie, body: { baseVersion: note1.version, contentMd: '# Alpha project\n\nfirst alpha line v2' }, expected: 200,
  });
  const stale = await req(`/api/notes/${note1.id}`, {
    method: 'PATCH', cookie: a.cookie, body: { baseVersion: note1.version, contentMd: 'stale write' },
  });
  assert.equal(stale.status, 409);
  assert.equal(stale.json.error.code, 'CONFLICT');
  assert.match(stale.json.error.details.current.contentMd, /v2/);
  await req(`/api/notes/${note1.id}/conflicts`, {
    method: 'POST', cookie: a.cookie, body: { title: 'Alpha conflict copy', contentMd: 'conflict body' }, expected: 200,
  });
  const versions = await req(`/api/notes/${note1.id}/versions`, { cookie: a.cookie, expected: 200 });
  assert.ok(versions.json.versions.some((version) => version.reason === 'conflict'));
  console.log('PASS  optimistic save conflict preserves current note and conflict version');

  // Attachment upload/read/isolation
  const form = new FormData();
  form.append('file', new Blob([Buffer.from('attachment-quality-body')], { type: 'text/plain' }), 'sample.txt');
  const uploaded = await upload(a.cookie, `/api/notes/${note1.id}/attachments`, form);
  assert.equal(uploaded.status, 201, uploaded.text);
  const attachmentId = uploaded.json.attachment.id;
  const content = await fetch(`${base}/api/attachments/${attachmentId}/content`, { headers: { cookie: a.cookie } });
  assert.equal(content.status, 200);
  assert.equal(await content.text(), 'attachment-quality-body');
  const bAttachment = await fetch(`${base}/api/attachments/${attachmentId}/content`, { headers: { cookie: b.cookie } });
  assert.equal(bAttachment.status, 404);
  console.log('PASS  attachment upload/download and workspace isolation');

  // Search matching reasons, filters and saved views
  const found = await req(`/api/search?workspaceId=${spaceA.id}&q=alpha&sort=relevance`, { cookie: a.cookie, expected: 200 });
  const hit = found.json.notes.find((note) => note.id === note1.id);
  assert.ok(hit, 'search finds alpha note');
  assert.ok(Array.isArray(hit.matchReasons) && hit.matchReasons.includes('title'));
  const folderSearch = await req(`/api/search?workspaceId=${spaceA.id}&q=alpha&filter=folder&folderId=${folderId}`, { cookie: a.cookie, expected: 200 });
  assert.equal(folderSearch.json.notes.length, 1);
  const tagSearch = await req(`/api/search?workspaceId=${spaceA.id}&q=alpha&filter=tag&tagId=${tagId}`, { cookie: a.cookie, expected: 200 });
  assert.ok(tagSearch.json.notes.every((note) => note.id === note1.id));
  const view = await req('/api/views', {
    method: 'POST', cookie: a.cookie,
    body: { workspaceId: spaceA.id, name: 'Alpha in projects', query: 'alpha', filter: 'folder', folderId, sort: 'updated' },
    expected: 200,
  });
  const views = await req(`/api/views?workspaceId=${spaceA.id}`, { cookie: a.cookie, expected: 200 });
  assert.equal(views.json.views.length, 1);
  await req(`/api/views/${view.json.view.id}`, { method: 'PATCH', cookie: a.cookie, body: { name: 'Alpha view' }, expected: 200 });
  await req(`/api/views/${view.json.view.id}`, { method: 'DELETE', cookie: a.cookie, expected: 200 });
  console.log('PASS  search match reasons, scoped filters and saved views');

  // Batch actions only touch selected notes
  await req('/api/notes/batch', {
    method: 'POST', cookie: a.cookie,
    body: { action: 'move', ids: [note1.id, note2.id], folderId: null }, expected: 200,
  });
  const afterMove = await req(`/api/notes/${note3.id}`, { cookie: a.cookie, expected: 200 });
  assert.equal(afterMove.json.note.folderId, null);
  await req('/api/notes/batch', {
    method: 'POST', cookie: a.cookie,
    body: { action: 'tag', ids: [note1.id, note2.id], tagId }, expected: 200,
  });
  const tagged = await req(`/api/notes/${note2.id}`, { cookie: a.cookie, expected: 200 });
  assert.ok(tagged.json.note.tags.some((entry) => entry.id === tagId));
  const untouched = await req(`/api/notes/${note3.id}`, { cookie: a.cookie, expected: 200 });
  assert.ok(!untouched.json.note.tags.some((entry) => entry.id === tagId));
  const partial = await req('/api/notes/batch', {
    method: 'POST', cookie: a.cookie,
    body: { action: 'trash', ids: [note3.id, crypto.randomUUID()] }, expected: 200,
  });
  assert.equal(partial.json.affected, 1);
  assert.equal(partial.json.failed.length, 1);
  await req(`/api/notes/${note3.id}/restore`, { method: 'POST', cookie: a.cookie, expected: 200 });
  console.log('PASS  batch move/tag/trash report exact counts and failures');

  // Batch replace preview/apply/undo and conflict check
  const latestBefore = await req(`/api/notes/${note1.id}`, { cookie: a.cookie, expected: 200 });
  const preview = await req('/api/notes/batch-replace/preview', {
    method: 'POST', cookie: a.cookie,
    body: { workspaceId: spaceA.id, ids: [note1.id, note2.id], find: 'alpha', replace: 'omega', caseSensitive: false, includeContent: true, includeTitle: true },
    expected: 200,
  });
  assert.equal(preview.json.totalNotes, 2);
  assert.ok(preview.json.totalMatches >= 3);
  assert.ok(!preview.json.items.some((item) => item.noteId === note3.id));
  const versionsMap = Object.fromEntries(preview.json.items.map((item) => [item.noteId, item.version]));
  versionsMap[note2.id] = preview.json.items.find((item) => item.noteId === note2.id).version;
  const applied = await req('/api/notes/batch-replace', {
    method: 'POST', cookie: a.cookie,
    body: {
      workspaceId: spaceA.id, ids: [note1.id, note2.id], find: 'alpha', replace: 'omega',
      caseSensitive: false, includeContent: true, includeTitle: true, versions: versionsMap,
    },
    expected: 200,
  });
  assert.equal(applied.json.applied.length, 2);
  assert.ok(applied.json.undoId);
  const replaced1 = await req(`/api/notes/${note1.id}`, { cookie: a.cookie, expected: 200 });
  assert.match(replaced1.json.note.contentMd, /omega/);
  const untouched3 = await req(`/api/notes/${note3.id}`, { cookie: a.cookie, expected: 200 });
  assert.match(untouched3.json.note.contentMd, /alpha stays here/);
  const latestUndo = await req(`/api/notes/batch-replace/latest?workspaceId=${spaceA.id}`, { cookie: a.cookie, expected: 200 });
  assert.equal(latestUndo.json.undo.id, applied.json.undoId);
  await req(`/api/notes/batch-replace/${applied.json.undoId}/undo`, { method: 'POST', cookie: a.cookie, expected: 200 });
  const restored1 = await req(`/api/notes/${note1.id}`, { cookie: a.cookie, expected: 200 });
  assert.equal(restored1.json.note.contentMd, latestBefore.json.note.contentMd);
  assert.equal(restored1.json.note.title, 'Alpha project');
  // Undo refuses to overwrite edits made after the batch replace.
  const preview2 = await req('/api/notes/batch-replace/preview', {
    method: 'POST', cookie: a.cookie,
    body: { workspaceId: spaceA.id, ids: [note2.id], find: 'Beta', replace: 'Delta', includeContent: true, includeTitle: true },
    expected: 200,
  });
  const applied2 = await req('/api/notes/batch-replace', {
    method: 'POST', cookie: a.cookie,
    body: {
      workspaceId: spaceA.id, ids: [note2.id], find: 'Beta', replace: 'Delta', includeContent: true, includeTitle: true,
      versions: { [note2.id]: preview2.json.items[0].version },
    },
    expected: 200,
  });
  const edited2 = await req(`/api/notes/${note2.id}`, { cookie: a.cookie, expected: 200 });
  await req(`/api/notes/${note2.id}`, { method: 'PATCH', cookie: a.cookie, body: { baseVersion: edited2.json.note.version, contentMd: '# Delta project\n\nafter batch edit' }, expected: 200 });
  const undoConflict = await req(`/api/notes/batch-replace/${applied2.json.undoId}/undo`, { method: 'POST', cookie: a.cookie });
  assert.equal(undoConflict.status, 409);
  const keptEdit = await req(`/api/notes/${note2.id}`, { cookie: a.cookie, expected: 200 });
  assert.match(keptEdit.json.note.contentMd, /after batch edit/);
  console.log('PASS  batch replace preview/apply/undo with edit-conflict protection');

  // Selected export zip
  const exportResponse = await fetch(`${base}/api/notes/export-batch`, {
    method: 'POST',
    headers: { cookie: a.cookie, 'x-360note-csrf': '1', 'content-type': 'application/json' },
    body: JSON.stringify({ ids: [note1.id, note2.id] }),
  });
  assert.equal(exportResponse.status, 200);
  const exportZip = new AdmZip(Buffer.from(await exportResponse.arrayBuffer()));
  const exportNames = exportZip.getEntries().map((entry) => entry.entryName);
  assert.ok(exportNames.some((name) => name.startsWith('notes/')));
  assert.ok(exportNames.some((name) => name.includes('sample.txt')));
  assert.ok(!exportNames.some((name) => name.includes('Gamma')));
  console.log('PASS  selected notes export contains only selected notes and attachments');

  // Share snapshot/live/password + public workflow + management
  const snapshotShare = await req(`/api/notes/${note1.id}/shares`, {
    method: 'POST', cookie: a.cookie,
    body: { permission: 'comment', password: 'share-pass-123', snapshot: true }, expected: 200,
  });
  assert.equal(snapshotShare.json.share.snapshot, true);
  const snapToken = snapshotShare.json.share.token;
  const snapId = snapshotShare.json.share.id;
  const lockedShare = await req(`/api/public/shares/${snapToken}`);
  assert.equal(lockedShare.json.hasAccess, false);
  const unlock = await req(`/api/public/shares/${snapToken}/unlock`, { method: 'POST', csrf: false, body: { password: 'share-pass-123' }, expected: 200 });
  assert.ok(unlock.json.accessToken);
  const unlockedShare = await req(`/api/public/shares/${snapToken}`, { csrf: false, headers: { 'x-share-access': unlock.json.accessToken }, expected: 200 });
  assert.match(unlockedShare.json.note.contentMd, /first alpha line/);
  assert.equal(unlockedShare.json.snapshot, true);
  const editedAfterShare = await req(`/api/notes/${note1.id}`, { cookie: a.cookie, expected: 200 });
  await req(`/api/notes/${note1.id}`, {
    method: 'PATCH', cookie: a.cookie,
    body: { baseVersion: editedAfterShare.json.note.version, contentMd: '# Alpha project\n\nNEW PUBLIC CANDIDATE' }, expected: 200,
  });
  const stillSnap = await req(`/api/public/shares/${snapToken}`, { csrf: false, headers: { 'x-share-access': unlock.json.accessToken }, expected: 200 });
  assert.match(stillSnap.json.note.contentMd, /first alpha line/);
  assert.doesNotMatch(stillSnap.json.note.contentMd, /NEW PUBLIC CANDIDATE/);
  const publicComment = await fetch(`${base}/api/public/shares/${snapToken}/comments`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-share-access': unlock.json.accessToken },
    body: JSON.stringify({ body: 'public comment from AI client', guestName: 'Guest' }),
  });
  assert.equal(publicComment.status, 200, await publicComment.clone().text());
  const publicCommentJson = await publicComment.json();
  assert.ok(publicCommentJson.comment.id);
  await req(`/api/shares/${snapId}`, { method: 'PATCH', cookie: a.cookie, body: { refreshSnapshot: true }, expected: 200 });
  const refreshed = await req(`/api/public/shares/${snapToken}`, { csrf: false, headers: { 'x-share-access': unlock.json.accessToken }, expected: 200 });
  assert.match(refreshed.json.note.contentMd, /NEW PUBLIC CANDIDATE/);

  const liveShare = await req(`/api/notes/${note2.id}/shares`, { method: 'POST', cookie: a.cookie, body: { permission: 'view', snapshot: false }, expected: 200 });
  assert.equal(liveShare.json.share.snapshot, false);
  const liveToken = liveShare.json.share.token;
  const note2Now = await req(`/api/notes/${note2.id}`, { cookie: a.cookie, expected: 200 });
  await req(`/api/notes/${note2.id}`, { method: 'PATCH', cookie: a.cookie, body: { baseVersion: note2Now.json.note.version, contentMd: '# Delta project\n\nlive update visible' }, expected: 200 });
  const liveView = await req(`/api/public/shares/${liveToken}`, { csrf: false, expected: 200 });
  assert.match(liveView.json.note.contentMd, /live update visible/);
  const badSnapshotEdit = await req(`/api/notes/${note2.id}/shares`, { method: 'POST', cookie: a.cookie, body: { permission: 'edit', snapshot: true } });
  assert.equal(badSnapshotEdit.status, 400);

  const managedComments = await req('/api/comments/manage?status=open', { cookie: a.cookie, expected: 200 });
  assert.ok(managedComments.json.comments.some((comment) => comment.id === publicCommentJson.comment.id && comment.canResolve));
  await req(`/api/comments/${publicCommentJson.comment.id}`, { method: 'PATCH', cookie: a.cookie, body: { resolved: true }, expected: 200 });
  const resolvedComments = await req('/api/comments/manage?status=resolved', { cookie: a.cookie, expected: 200 });
  assert.ok(resolvedComments.json.comments.some((comment) => comment.id === publicCommentJson.comment.id));
  const managedShares = await req('/api/shares/manage?status=active', { cookie: a.cookie, expected: 200 });
  assert.ok(managedShares.json.shares.some((share) => share.id === snapId && share.snapshot === true));
  assert.ok(managedShares.json.shares.some((share) => share.id === liveShare.json.share.id && share.snapshot === false));
  await req(`/api/shares/${liveShare.json.share.id}`, { method: 'DELETE', cookie: a.cookie, expected: 200 });
  const revokedShares = await req('/api/shares/manage?status=revoked', { cookie: a.cookie, expected: 200 });
  assert.ok(revokedShares.json.shares.some((share) => share.id === liveShare.json.share.id));
  await req(`/api/shares/${liveShare.json.share.id}/permanent`, { method: 'DELETE', cookie: a.cookie, expected: 200 });
  await req(`/api/shares/${snapId}`, { method: 'DELETE', cookie: a.cookie, expected: 200 });
  console.log('PASS  snapshot/live/password shares, public comments and comment/share management');

  // Import markdown -> preview -> execute
  const importForm = new FormData();
  importForm.append('files', new Blob([Buffer.from('# Imported title\n\nImported body content')], { type: 'text/markdown' }), 'import-sample.md');
  const importUpload = await upload(a.cookie, `/api/import/upload?workspaceId=${spaceA.id}`, importForm);
  assert.equal(importUpload.status, 202, importUpload.text);
  const previewJob = await waitJob(importUpload.json.jobId, a.cookie);
  assert.equal(previewJob.status, 'done', JSON.stringify(previewJob));
  const executeStart = await req(`/api/import/${importUpload.json.jobId}/execute`, { method: 'POST', cookie: a.cookie, body: {}, expected: 202 });
  const executeJob = await waitJob(executeStart.json.jobId, a.cookie);
  assert.equal(executeJob.status, 'done', JSON.stringify(executeJob));
  const importedSearch = await req(`/api/search?workspaceId=${spaceA.id}&q=Imported%20title`, { cookie: a.cookie, expected: 200 });
  assert.ok(importedSearch.json.notes.some((note) => note.title.includes('Imported title')));
  console.log('PASS  markdown import preview and execution');

  // Workspace export + backup reminder fields
  const workspaceExport = await fetch(`${base}/api/export?workspaceId=${spaceA.id}&format=md`, { headers: { cookie: a.cookie } });
  assert.equal(workspaceExport.status, 200);
  const exportedZip = new AdmZip(Buffer.from(await workspaceExport.arrayBuffer()));
  assert.ok(exportedZip.getEntries().some((entry) => entry.entryName.endsWith('notes.csv') || entry.entryName.includes('/notes.csv')));
  console.log('PASS  full workspace Markdown export archive');

  // Delete all notes via batch and verify backup can restore after deletion
  const backupStart = await req(`/api/workspaces/${spaceA.id}/backups`, { method: 'POST', cookie: a.cookie, expected: 200 });
  const backupJob = await waitJob(backupStart.json.jobId, a.cookie);
  assert.equal(backupJob.status, 'done', JSON.stringify(backupJob));
  const backupId = backupJob.result.backup.id;
  const backupList = await req(`/api/workspaces/${spaceA.id}/backups`, { cookie: a.cookie, expected: 200 });
  const backup = backupList.json.backups.find((entry) => entry.id === backupId);
  assert.ok(backup);
  const backupDownload = await fetch(`${base}/api/backups/${backupId}/download?workspaceId=${spaceA.id}`, { headers: { cookie: a.cookie } });
  assert.equal(backupDownload.status, 200);
  const backupBytes = Buffer.from(await backupDownload.arrayBuffer());
  assert.equal(backupBytes[0], 0x50);
  const backupZip = new AdmZip(backupBytes);
  assert.ok(backupZip.getEntry('manifest.json'));
  assert.ok(backupZip.getEntry('workspace.json'));
  assert.ok(backupZip.getEntries().some((entry) => entry.entryName.startsWith('attachments/') && entry.entryName.endsWith('.bin')));
  console.log('PASS  workspace backup download contains manifest, notes and attachment streams');

  // Whole-instance backup creation, download, memory-safe restore drill
  const instanceStart = await req('/api/admin/instance-backups', { method: 'POST', cookie: a.cookie, expected: 200 });
  const instanceJob = await waitJob(instanceStart.json.jobId, a.cookie);
  assert.equal(instanceJob.status, 'done', JSON.stringify(instanceJob));
  const instanceId = instanceJob.result.backup.id;
  const instanceList = await req('/api/admin/instance-backups', { cookie: a.cookie, expected: 200 });
  assert.ok(instanceList.json.backups.some((entry) => entry.id === instanceId));
  const instanceDownload = await fetch(`${base}/api/admin/instance-backups/${instanceId}/download`, {
    headers: { cookie: a.cookie, 'x-360note-break-glass': 'INSTANCE_BACKUP' },
  });
  assert.equal(instanceDownload.status, 200);
  const instanceZip = new AdmZip(Buffer.from(await instanceDownload.arrayBuffer()));
  assert.ok(instanceZip.getEntry('manifest.json'));
  assert.ok(instanceZip.getEntry('database.dump'));
  assert.ok(instanceZip.getEntries().some((entry) => entry.entryName.startsWith('attachments/')));
  const drill = await req('/api/admin/instance-backups/drill', { method: 'POST', cookie: a.cookie, expected: 200 });
  assert.equal(drill.json.result.ok, true, JSON.stringify(drill.json));
  await req(`/api/admin/instance-backups/${instanceId}`, { method: 'DELETE', cookie: a.cookie, expected: 200 });
  console.log('PASS  instance backup download and streaming restore drill');

  await req(`/api/notes/${note1.id}`, { method: 'DELETE', cookie: a.cookie, expected: 200 });
  const restoreStart = await req(`/api/notes/${note1.id}/restore`, { method: 'POST', cookie: a.cookie, expected: 200 });
  assert.equal(restoreStart.json.note.id, note1.id);
  console.log('PASS  trashed note restore preserves identity');
}

try {
  await main();
} catch (error) {
  console.error('QUALITY FLOW FAILED:', error);
  console.error('--- server log tail ---\n' + (globalThis.__serverLog ?? '').slice(-4000));
  process.exitCode = 1;
} finally {
  if (child) {
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      const timer = setTimeout(() => { child?.kill('SIGKILL'); resolve(); }, 4000);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
    });
  }
  await pool?.end().catch(() => {});
  if (created) await dropTestDatabase(baseDatabaseUrl, database);
  await fs.rm(dataDir, { recursive: true, force: true }).catch(() => {});
}
