#!/usr/bin/env node
/**
 * PostgreSQL/API integration test against a throwaway database and API process.
 * Covers registration, workspace isolation, notes and a real backup round-trip.
 *
 * Run as root with production env loaded:
 *   sudo bash -c 'set -a; source /etc/360note/360note.env; set +a;
 *     /opt/node22/bin/node tests/integration/postgres-api.mjs'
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
const database = `note360_integration_${stamp}`;
const port = 8898;
const dataDir = `/tmp/opencode/integration-data-${stamp}`;
const dbUrl = new URL(baseDatabaseUrl);
dbUrl.pathname = `/${database}`;
const base = `http://127.0.0.1:${port}`;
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

async function req(path, { method = 'GET', cookie, body, ip, userAgent } = {}) {
  const headers = { 'x-360note-csrf': '1', 'x-forwarded-for': ip ?? `198.51.100.${Math.floor(Math.random() * 200) + 20}` };
  if (cookie) headers.cookie = cookie;
  if (userAgent) headers['user-agent'] = userAgent;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(`${base}${path}`, {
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

async function waitJob(jobId, cookie, timeoutMs = 30_000) {
  const started = Date.now();
  let job = null;
  while (Date.now() - started < timeoutMs) {
    job = await req(`/api/jobs/${jobId}`, { cookie });
    if (job.json?.job?.status === 'done' || job.json?.job?.status === 'error') return job.json.job;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return job?.json?.job ?? null;
}

async function downloadBackup(workspaceId, backupId, cookie) {
  const response = await fetch(`${base}/api/backups/${backupId}/download?workspaceId=${workspaceId}`, {
    headers: { cookie },
  });
  const data = Buffer.from(await response.arrayBuffer());
  return { status: response.status, data, filename: /filename\*=UTF-8''([^;]+)/.exec(response.headers.get('content-disposition') || '')?.[1] };
}

async function uploadBackup(workspaceId, cookie, filename, data) {
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(data)]), filename || 'backup.3nb');
  const response = await fetch(`${base}/api/workspaces/${workspaceId}/backups/upload`, {
    method: 'POST',
    headers: { cookie, 'x-360note-csrf': '1' },
    body: form,
  });
  const text = await response.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* ignore */ }
  return { status: response.status, json, text };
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

async function register(email, code) {
  await pool.query(
    `INSERT INTO email_codes (email, purpose, code_hash, expires_at)
     VALUES ($1, 'register', $2, now() + interval '10 minutes')`,
    [email, sha256(`register:${email}:${code}`)],
  );
  const response = await req('/api/auth/register', {
    method: 'POST',
    body: { email, displayName: email.split('@')[0], password: 'K9m!tR4#vQ2@2026', emailCode: code },
  });
  assert.equal(response.status, 200, response.text);
  return { ...response.json, cookie: cookieNamed(response, 'nh_session'), deviceCookie: cookieNamed(response, 'nh_device') };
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

  const emailA = `int-a-${stamp}@invalid.local`;
  const emailB = `int-b-${stamp}@invalid.local`;
  const a = await register(emailA, '111111');
  const b = await register(emailB, '222222');
  assert.equal(a.firstUser, true);
  assert.equal(b.firstUser, false);

  // Same browser + changed network (mobile/Wi-Fi) must not be reported as a
  // new sign-in. A genuinely new browser still gets one security notification.
  const firstLogin = await req('/api/auth/login', {
    method: 'POST',
    body: { email: emailA, password: 'K9m!tR4#vQ2@2026' },
    cookie: a.deviceCookie,
    ip: '203.0.113.10',
    userAgent: 'IntegrationBrowser/1.0',
  });
  assert.equal(firstLogin.status, 200, firstLogin.text);
  const firstLoginCookie = cookieNamed(firstLogin, 'nh_session');
  const secondLogin = await req('/api/auth/login', {
    method: 'POST',
    body: { email: emailA, password: 'K9m!tR4#vQ2@2026' },
    cookie: a.deviceCookie,
    ip: '203.0.113.99',
    userAgent: 'IntegrationBrowser/1.0',
  });
  assert.equal(secondLogin.status, 200, secondLogin.text);
  const secondLoginCookie = cookieNamed(secondLogin, 'nh_session');
  const quietNotifications = await req('/api/notifications?limit=50', { cookie: secondLoginCookie || firstLoginCookie });
  assert.equal(quietNotifications.status, 200, quietNotifications.text);
  assert.ok(
    !quietNotifications.json.notifications.some((entry) => entry.title === '新的登录活动'),
    'same device with a changed IP must not create a security notification',
  );

  const newDeviceLogin = await req('/api/auth/login', {
    method: 'POST',
    body: { email: emailA, password: 'K9m!tR4#vQ2@2026' },
    ip: '203.0.113.77',
    userAgent: 'IntegrationNewDevice/2.0',
  });
  assert.equal(newDeviceLogin.status, 200, newDeviceLogin.text);
  const newDeviceCookie = cookieNamed(newDeviceLogin, 'nh_session');
  const loudNotifications = await req('/api/notifications?limit=50', { cookie: newDeviceCookie });
  assert.equal(loudNotifications.status, 200, loudNotifications.text);
  assert.equal(
    loudNotifications.json.notifications.filter((entry) => entry.title === '新的登录活动').length,
    1,
    'a genuinely new browser gets exactly one sign-in notification',
  );
  console.log('PASS  sign-in notifications ignore IP changes and only fire for a new browser');
  assert.ok(secondLoginCookie, 'second login returns a session cookie');
  // Signing in on the same browser rotates its session token; keep using the
  // current cookie for the rest of the suite.
  a.cookie = secondLoginCookie;

  const spaceA = a.workspaces.find((workspace) => workspace.kind === 'personal');
  const seeded = await req(`/api/notes?workspaceId=${spaceA.id}`, { cookie: a.cookie });
  assert.equal(seeded.status, 200, seeded.text);
  assert.equal(seeded.json.notes.length, 1, 'new accounts get exactly one welcome note');
  assert.match(seeded.json.notes[0].title, /欢迎|Welcome/);
  const seededNote = await req(`/api/notes/${seeded.json.notes[0].id}`, { cookie: a.cookie });
  assert.match(seededNote.json.note.contentMd, /Markdown/, 'welcome note includes the Markdown reference');
  assert.doesNotMatch(seededNote.json.note.contentMd, /关于 360note 的设计|About the design/, 'design note content must be gone');
  const note = await req('/api/notes', {
    method: 'POST',
    cookie: a.cookie,
    body: { workspaceId: spaceA.id, title: 'Integration note', contentMd: '# Integration\n\nbody', tagNames: ['integration'] },
  });
  assert.equal(note.status, 200, note.text);
  const noteId = note.json.note.id;

  const crossRead = await req(`/api/notes/${noteId}`, { cookie: b.cookie });
  assert.ok([403, 404].includes(crossRead.status), `cross-workspace read returned ${crossRead.status}`);

  const allList = await req(`/api/notes?workspaceId=${spaceA.id}&filter=all`, { cookie: a.cookie });
  assert.equal(allList.status, 200, allList.text);
  const allTotal = allList.json.allTotal;
  assert.ok(allTotal >= 2, `allTotal should include every active note: ${allList.text}`);
  const favoritePatch = await req(`/api/notes/${noteId}`, { method: 'PATCH', cookie: a.cookie, body: { isFavorite: true } });
  assert.equal(favoritePatch.status, 200, favoritePatch.text);
  const favorites = await req(`/api/notes?workspaceId=${spaceA.id}&filter=favorites`, { cookie: a.cookie });
  assert.equal(favorites.status, 200, favorites.text);
  assert.equal(favorites.json.allTotal, allTotal, 'filtered list must keep the independent all-notes total');
  console.log('PASS  all-notes count is independent from the active filter');

  const backupStart = await req(`/api/workspaces/${spaceA.id}/backups`, { method: 'POST', cookie: a.cookie });
  assert.equal(backupStart.status, 200, backupStart.text);
  let job;
  for (let index = 0; index < 80; index += 1) {
    job = await req(`/api/jobs/${backupStart.json.jobId}`, { cookie: a.cookie });
    if (job.json?.job?.status === 'done' || job.json?.job?.status === 'error') break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert.equal(job.json?.job?.status, 'done', JSON.stringify(job.json));
  const backups = await req(`/api/workspaces/${spaceA.id}/backups`, { cookie: a.cookie });
  assert.equal(backups.status, 200);
  assert.ok(backups.json.backups.length >= 1);
  const backup = backups.json.backups[0];
  const preview = await req(`/api/backups/${backup.id}/preview?workspaceId=${spaceA.id}`, { cookie: a.cookie });
  assert.equal(preview.status, 200, preview.text);
  assert.ok(preview.json.preview.counts.notes >= 1);

  const backupAgain = await req(`/api/workspaces/${spaceA.id}/backups`, { method: 'POST', cookie: a.cookie });
  assert.equal(backupAgain.status, 200, backupAgain.text);
  const backupAgainJob = await waitJob(backupAgain.json.jobId, a.cookie);
  assert.equal(backupAgainJob?.status, 'done', JSON.stringify(backupAgainJob));
  const backupsAgain = await req(`/api/workspaces/${spaceA.id}/backups`, { cookie: a.cookie });
  const names = backupsAgain.json.backups.map((entry) => entry.filename);
  assert.equal(new Set(names).size, names.length, 'backup filenames must be unique');
  console.log('PASS  concurrent backup names never collide');

  const shareResponse = await req(`/api/notes/${noteId}/shares`, {
    method: 'POST',
    cookie: a.cookie,
    body: { permission: 'comment' },
  });
  assert.equal(shareResponse.status, 200, shareResponse.text);
  const shareToken = shareResponse.json.share.token;
  const internalComment = await req(`/api/notes/${noteId}/comments`, {
    method: 'POST',
    cookie: a.cookie,
    body: { body: 'INTERNAL-ONLY-COMMENT' },
  });
  assert.equal(internalComment.status, 200, internalComment.text);
  const guestComment = await req(`/api/public/shares/${shareToken}/comments`, {
    method: 'POST',
    body: { body: 'GUEST-COMMENT', guestName: 'Visitor' },
  });
  assert.equal(guestComment.status, 200, guestComment.text);
  const publicShare = await fetch(`${base}/api/public/shares/${shareToken}`);
  const publicBody = await publicShare.json();
  assert.equal(publicShare.status, 200, JSON.stringify(publicBody));
  assert.ok(publicBody.comments.some((comment) => comment.body === 'GUEST-COMMENT'), 'guest comments stay visible');
  assert.ok(!publicBody.comments.some((comment) => comment.body === 'INTERNAL-ONLY-COMMENT'), 'internal comments must not leak to public shares');
  console.log('PASS  public share exposes guest comments only');

  const backupBytes = await downloadBackup(spaceA.id, backup.id, a.cookie);
  assert.equal(backupBytes.status, 200);
  assert.ok(backupBytes.data.length > 100, 'backup download must return the encrypted archive');
  const bSpace = b.workspaces.find((workspace) => workspace.kind === 'personal');
  const crossUpload = await uploadBackup(bSpace.id, b.cookie, `${backup.filename}`, backupBytes.data);
  assert.equal(crossUpload.status, 200, crossUpload.text);
  assert.equal(crossUpload.json.preview.sameWorkspace, false, 'foreign workspace backup must be marked as a merge copy');
  const crossRestore = await req(`/api/backups/uploads/${crossUpload.json.uploadId}/restore`, {
    method: 'POST',
    cookie: b.cookie,
    body: { mode: 'replace' },
  });
  assert.equal(crossRestore.status, 200, crossRestore.text);
  const crossJob = await waitJob(crossRestore.json.jobId, b.cookie);
  assert.equal(crossJob?.status, 'error', 'cross-workspace replace must be rejected');
  assert.match(crossJob?.error || '', /只能替换恢复到备份来源的工作区/);
  console.log('PASS  cross-workspace backup upload cannot replace another workspace');

  // Invitation identity: a known invitee stays bound by user id after an email
  // change, while a different account that later owns the old address cannot
  // see or accept the invitation.
  const team = await req('/api/workspaces', {
    method: 'POST',
    cookie: a.cookie,
    body: { name: 'Integration team', kind: 'team' },
  });
  assert.equal(team.status, 200, team.text);
  const teamId = team.json.workspace.id;

  const invite = await req(`/api/workspaces/${teamId}/invitations`, {
    method: 'POST',
    cookie: a.cookie,
    body: { email: emailB, role: 'editor' },
  });
  assert.equal(invite.status, 200, invite.text);

  const newEmailB = `int-b-moved-${stamp}@invalid.local`;
  await pool.query('UPDATE users SET email = $2 WHERE lower(email) = lower($1)', [emailB, newEmailB]);
  const listedForB = await req('/api/invitations', { cookie: b.cookie });
  assert.equal(listedForB.status, 200, listedForB.text);
  const pendingForB = listedForB.json.invitations.find((entry) => entry.workspaceId === teamId);
  assert.ok(pendingForB?.token, 'invitation must remain visible after the invitee changes email');

  const c = await register(emailB, '444444');
  const listedForC = await req('/api/invitations', { cookie: c.cookie });
  assert.ok(!listedForC.json.invitations.some((entry) => entry.workspaceId === teamId), 'old address must not inherit the invitation');
  const stolen = await req(`/api/invitations/${pendingForB.token}/accept`, { method: 'POST', cookie: c.cookie });
  assert.equal(stolen.status, 403, stolen.text);

  const accepted = await req(`/api/invitations/${pendingForB.token}/accept`, { method: 'POST', cookie: b.cookie });
  assert.equal(accepted.status, 200, accepted.text);
  assert.equal(accepted.json.workspaceId, teamId);
  console.log('PASS  invitations bind to the invitee identity across email changes');

  // Two parallel invitations to the same address yield exactly one pending row.
  const raceEmail = `int-race-${stamp}@invalid.local`;
  const race = await Promise.all([
    req(`/api/workspaces/${teamId}/invitations`, { method: 'POST', cookie: a.cookie, body: { email: raceEmail, role: 'viewer' } }),
    req(`/api/workspaces/${teamId}/invitations`, { method: 'POST', cookie: a.cookie, body: { email: raceEmail, role: 'viewer' } }),
  ]);
  const statuses = race.map((entry) => entry.status).sort();
  assert.deepEqual(statuses, [200, 409], JSON.stringify(race.map((entry) => entry.text)));
  const pendingRows = await pool.query(
    `SELECT count(*)::int AS count FROM workspace_invitations
     WHERE workspace_id = $1 AND lower(email) = lower($2) AND status = 'pending'`,
    [teamId, raceEmail],
  );
  assert.equal(pendingRows.rows[0].count, 1);
  console.log('PASS  concurrent duplicate invitations leave exactly one pending row');

  const cInvite = await req(`/api/workspaces/${teamId}/invitations`, {
    method: 'POST',
    cookie: a.cookie,
    body: { email: emailB, role: 'editor' },
  });
  assert.equal(cInvite.status, 200, cInvite.text);
  const cInbox = await req('/api/invitations', { cookie: c.cookie });
  const cPending = cInbox.json.invitations.find((entry) => entry.workspaceId === teamId);
  assert.ok(cPending?.token, 'invitation token must be visible to the invitee');
  const cAccept = await req(`/api/invitations/${cPending.token}/accept`, { method: 'POST', cookie: c.cookie });
  assert.equal(cAccept.status, 200, cAccept.text);
  const cNote = await req('/api/notes', {
    method: 'POST',
    cookie: c.cookie,
    body: { workspaceId: teamId, title: 'Content from deleted member', contentMd: 'survives account deletion' },
  });
  assert.equal(cNote.status, 200, cNote.text);
  const cDelete = await req('/api/me', {
    method: 'DELETE',
    cookie: c.cookie,
    body: { password: 'K9m!tR4#vQ2@2026', confirm: 'DELETE' },
  });
  assert.equal(cDelete.status, 200, cDelete.text);
  const survived = await req(`/api/notes/${cNote.json.note.id}`, { cookie: a.cookie });
  assert.equal(survived.status, 200, 'notes authored by a deleted member must survive in the owner workspace');
  assert.equal(survived.json.note.createdBy, a.user.id, 'deleted member content is reassigned to the workspace owner');
  console.log('PASS  account deletion preserves content in workspaces owned by others');

  const token = await req('/api/tokens', {
    method: 'POST',
    cookie: a.cookie,
    body: { name: 'integration token', scopes: ['notes:read'] },
  });
  assert.equal(token.status, 200, token.text);
  const bearerRead = await fetch(`${base}/api/notes?workspaceId=${spaceA.id}&filter=all`, {
    headers: { authorization: `Bearer ${token.json.token}`, 'x-360note-csrf': '1' },
  });
  assert.equal(bearerRead.status, 200, 'API token must work before password change');
  const passwordChange = await req('/api/auth/password', {
    method: 'POST',
    cookie: a.cookie,
    body: { currentPassword: 'K9m!tR4#vQ2@2026', newPassword: 'N3w!securePass@2026' },
  });
  assert.equal(passwordChange.status, 200, passwordChange.text);
  const revokedRead = await fetch(`${base}/api/notes?workspaceId=${spaceA.id}&filter=all`, {
    headers: { authorization: `Bearer ${token.json.token}`, 'x-360note-csrf': '1' },
  });
  assert.equal(revokedRead.status, 401, 'password change must revoke API tokens');
  console.log('PASS  password change revokes API tokens');

  const setupWithoutPassword = await req('/api/auth/2fa/setup', { method: 'POST', cookie: a.cookie, body: {} });
  assert.equal(setupWithoutPassword.status, 400, '2FA setup must require re-authentication');
  console.log('PASS  2FA setup requires the current password');

  console.log('PASS  register/login, workspace isolation, notes and backup round-trip');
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
      console.error('failed to drop integration database', error.message);
    }
    await fs.rm(dataDir, { recursive: true, force: true }).catch(() => {});
  });
