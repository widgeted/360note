#!/usr/bin/env node
/**
 * Session lifecycle against a throwaway database and API process.
 *
 * Guards the two ways a signed-in user could be kicked back to the login
 * page in the middle of an edit:
 *   1. the session (or its cookie) reaching a fixed expiry while in use —
 *      sliding renewal must move both together (ADR 011);
 *   2. a login on this device revoking a session that only matched by
 *      User-Agent + IP — adoption must group it without ever revoking it.
 *
 * Run as root with production env loaded (server must be built):
 *   sudo bash -c 'set -a; source /etc/360note/360note.env; set +a;
 *     /opt/node22/bin/node tests/integration/session-lifecycle.mjs'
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
const database = `note360_session_${stamp}`;
const port = 8898;
const dataDir = `/tmp/opencode/session-data-${stamp}`;
const dbUrl = new URL(baseDatabaseUrl);
dbUrl.pathname = `/${database}`;
const base = `http://127.0.0.1:${port}`;
const email = `session-${stamp}@invalid.local`;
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

function responseCookies(response) {
  return typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie()
    : [response.headers.get('set-cookie') ?? ''];
}

function cookieNamed(response, name) {
  const match = responseCookies(response).find((value) => new RegExp(`(?:^|;)\\s*(?:__Host-)?${name}=`).test(value));
  return (match ?? '').split(';')[0];
}

function hasSessionCookie(response) {
  return responseCookies(response).some((value) => /(?:^|;)\s*(?:__Host-)?nh_session=/.test(value));
}

async function register() {
  await pool.query(
    `INSERT INTO email_codes (email, purpose, code_hash, expires_at)
     VALUES ($1, 'register', $2, now() + interval '10 minutes')`,
    [email, sha256(`register:${email}:111111`)],
  );
  const response = await req('/api/auth/register', {
    method: 'POST',
    body: { email, displayName: 'Session tester', password, emailCode: '111111' },
  });
  assert.equal(response.status, 200, response.text);
  return { ...response.json, cookie: cookieNamed(response, 'nh_session'), deviceCookie: cookieNamed(response, 'nh_device') };
}

async function sessionRow(token) {
  const result = await pool.query(
    'SELECT id, device_id, adopted_at, revoked_at, expires_at, last_seen_at FROM sessions WHERE token_hash = $1',
    [sha256(token)],
  );
  return result.rows[0] ?? null;
}

function tokenOf(cookie) {
  return cookie.slice(cookie.indexOf('=') + 1);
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
  const sessionCookieName = account.cookie.split('=')[0];
  const token = tokenOf(account.cookie);

  // ---------------------------------------------------------------- renewal
  // Push the session to the edge of its lifetime with stale activity, as if
  // the user had been signed in for 30 days and kept working.
  await pool.query(
    `UPDATE sessions SET expires_at = now() + interval '2 days', last_seen_at = now() - interval '10 minutes'
     WHERE token_hash = $1`,
    [sha256(token)],
  );
  const renewed = await req('/api/auth/me', { cookie: account.cookie });
  assert.equal(renewed.status, 200, renewed.text);
  assert.ok(hasSessionCookie(renewed), 'an expiring session must re-issue its cookie in the same response');
  const renewedRow = await sessionRow(token);
  assert.ok(
    renewedRow.expires_at.getTime() > Date.now() + 29 * 86_400_000,
    `expiry must be pushed to SESSION_DAYS ahead, got ${renewedRow.expires_at.toISOString()}`,
  );
  assert.ok(renewedRow.last_seen_at.getTime() > Date.now() - 60_000, 'activity stamp must refresh');
  console.log('PASS  an in-use session is renewed instead of expiring mid-edit');

  // A session with plenty of life left is not touched: no cookie churn.
  await pool.query(
    `UPDATE sessions SET expires_at = now() + interval '25 days', last_seen_at = now() - interval '10 minutes'
     WHERE token_hash = $1`,
    [sha256(token)],
  );
  const untouched = await req('/api/auth/me', { cookie: account.cookie });
  assert.equal(untouched.status, 200, untouched.text);
  assert.ok(!hasSessionCookie(untouched), 'a healthy session must not re-issue its cookie');
  const untouchedRow = await sessionRow(token);
  assert.ok(
    untouchedRow.expires_at.getTime() < Date.now() + 26 * 86_400_000,
    'a healthy session must keep its original expiry',
  );
  console.log('PASS  a healthy session keeps its expiry and its cookie');

  // ------------------------------------------------------- device isolation
  const legacyUA = 'LegacyBrowser/1.0 (compatible; session-lifecycle)';
  const legacyIP = '203.0.113.50';
  const legacyToken = `legacy-${stamp}`;
  await pool.query(
    `INSERT INTO sessions (user_id, token_hash, device_id, user_agent, ip, expires_at)
     VALUES ($1, $2, NULL, $3, $4, now() + interval '20 days')`,
    [account.user.id, sha256(legacyToken), legacyUA, legacyIP],
  );

  // Another browser on the same network with the same User-Agent signs in
  // (no device cookie yet, so it gets a brand new device id).
  const other = await req('/api/auth/login', {
    method: 'POST',
    body: { email, password },
    ip: legacyIP,
    userAgent: legacyUA,
  });
  assert.equal(other.status, 200, other.text);
  const otherDeviceCookie = cookieNamed(other, 'nh_device');
  const adopted = await sessionRow(legacyToken);
  assert.equal(adopted.revoked_at, null, 'adoption must never revoke the matched session');
  assert.ok(adopted.device_id, 'the legacy session must be grouped under the device');
  assert.ok(adopted.adopted_at, 'the legacy session must be marked as adopted');
  const adoptedAuth = await req('/api/auth/me', { cookie: `${sessionCookieName}=${legacyToken}` });
  assert.equal(adoptedAuth.status, 200, 'a browser that only matched by UA+IP must stay signed in');
  console.log('PASS  a UA+IP match is grouped into the device but never signed out');

  // Logging in on that same device again must still not revoke it: the
  // adopted session carries the device id now, so rotation has to skip it.
  const otherAgain = await req('/api/auth/login', {
    method: 'POST',
    body: { email, password },
    cookie: otherDeviceCookie,
    ip: legacyIP,
    userAgent: legacyUA,
  });
  assert.equal(otherAgain.status, 200, otherAgain.text);
  const afterSecondLogin = await sessionRow(legacyToken);
  assert.equal(afterSecondLogin.revoked_at, null, 'a later login on the adopting device must not revoke it');
  const stillAuth = await req('/api/auth/me', { cookie: `${sessionCookieName}=${legacyToken}` });
  assert.equal(stillAuth.status, 200, 'the unrelated browser must survive every login on the other device');
  console.log('PASS  adoption survives later logins on the adopting device');

  // ------------------------------------------------------------- rotation
  // The token a browser rotates away from must stop working, and only that
  // token: rotation is still "one active session per browser".
  const rotatedOut = await req('/api/auth/login', {
    method: 'POST',
    body: { email, password },
    cookie: account.deviceCookie,
    ip: '203.0.113.60',
    userAgent: 'RotatingBrowser/1.0',
  });
  assert.equal(rotatedOut.status, 200, rotatedOut.text);
  const rotatedCookie = cookieNamed(rotatedOut, 'nh_session');
  const again = await req('/api/auth/login', {
    method: 'POST',
    body: { email, password },
    cookie: account.deviceCookie,
    ip: '203.0.113.61',
    userAgent: 'RotatingBrowser/1.0',
  });
  assert.equal(again.status, 200, again.text);
  const stillMine = await req('/api/auth/me', { cookie: rotatedCookie });
  assert.equal(stillMine.status, 401, 'the rotated-away token must stop working');
  const newest = await req('/api/auth/me', { cookie: cookieNamed(again, 'nh_session') });
  assert.equal(newest.status, 200, 'the newest token of the browser must keep working');
  const adoptedStill = await sessionRow(legacyToken);
  assert.equal(adoptedStill.revoked_at, null, 'rotation must leave adopted sessions alone');
  console.log('PASS  device rotation still invalidates the replaced token');

  console.log('PASS  session lifecycle: renewal, cookie, adoption and rotation');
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
      console.error('failed to drop session database', error.message);
    }
    await fs.rm(dataDir, { recursive: true, force: true }).catch(() => {});
  });
