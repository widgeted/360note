import type { FastifyRequest } from 'fastify';
import { many, one, query } from '../db.js';
import { randomToken, sha256 } from '../lib/crypto.js';
import { config } from '../config.js';
import { clientIp, userAgent } from '../auth.js';
import { clearSessionVaultKeys } from '../lib/vault-session.js';

export async function createSession(
  userId: string,
  request: FastifyRequest,
  deviceId?: string | null,
): Promise<{ id: string; token: string; expiresAt: Date }> {
  const token = randomToken(32);
  const expiresAt = new Date(Date.now() + config.sessionDays * 24 * 60 * 60 * 1000);
  const agent = userAgent(request);
  const ip = clientIp(request);
  if (deviceId) {
    // One active session per browser: the device cookie is shared by every
    // tab, so the token this login replaces can no longer be used.
    //
    // Legacy sessions (created before the device cookie existed) are only
    // identifiable by User-Agent + IP, which is a heuristic — another browser
    // on the same network with the same User-Agent matches it too. Those are
    // adopted into this device instead (the settings page keeps showing one
    // row per machine) and marked with adopted_at so later logins on this
    // device never revoke them: revoking would sign an unrelated browser out
    // in the middle of an edit. Both statements run as one data-modifying CTE
    // over the same snapshot, so `adopted` can never feed `rotated` either —
    // the revocation only sees rows that already carried this device id.
    await query(
      `WITH rotated AS (
         UPDATE sessions SET revoked_at = now()
         WHERE user_id = $1 AND device_id = $2 AND revoked_at IS NULL AND adopted_at IS NULL
         RETURNING id
       ), adopted AS (
         UPDATE sessions SET device_id = $2, adopted_at = now()
         WHERE user_id = $1 AND device_id IS NULL AND user_agent = $3 AND ip = $4 AND revoked_at IS NULL
         RETURNING id
       )
       SELECT (SELECT count(*) FROM rotated) AS rotated, (SELECT count(*) FROM adopted) AS adopted`,
      [userId, deviceId, agent, ip],
    ).catch(() => {});
  }
  const row = await one<{ id: string }>(
    `INSERT INTO sessions (user_id, token_hash, device_id, user_agent, ip, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [userId, sha256(token), deviceId ?? null, agent, ip, expiresAt],
  );
  return { id: row!.id, token, expiresAt };
}

export async function revokeSession(sessionId: string, userId: string): Promise<boolean> {
  const row = await one<{ id: string }>(
    'UPDATE sessions SET revoked_at = now() WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL RETURNING id',
    [sessionId, userId],
  );
  if (row) {
    clearSessionVaultKeys(sessionId);
    await query('DELETE FROM workspace_unlocks WHERE session_id = $1', [sessionId]).catch(() => {});
  }
  return Boolean(row);
}

export async function revokeAllSessions(userId: string, exceptSessionId?: string): Promise<void> {
  const rows = await many<{ id: string }>(
    `UPDATE sessions SET revoked_at = now()
     WHERE user_id = $1 AND revoked_at IS NULL ${exceptSessionId ? 'AND id <> $2' : ''} RETURNING id`,
    exceptSessionId ? [userId, exceptSessionId] : [userId],
  );
  for (const row of rows) clearSessionVaultKeys(row.id);
  if (rows.length) {
    await query('DELETE FROM workspace_unlocks WHERE session_id = ANY($1::uuid[])', [rows.map((row) => row.id)]).catch(() => {});
  }
}

export async function revokeAllApiTokens(userId: string): Promise<void> {
  await query('UPDATE api_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [userId]);
}

interface DeviceSessionRow {
  id: string;
  user_agent: string;
  ip: string;
  created_at: Date;
  last_seen_at: Date;
  expires_at: Date;
  current: boolean;
  session_count: string | number;
}

export async function listSessions(
  userId: string,
  currentSessionId?: string,
  limit = 50,
  offset = 0,
): Promise<{
  sessions: Array<{
    id: string;
    current: boolean;
    userAgent: string;
    ip: string;
    createdAt: string;
    lastSeenAt: string;
    expiresAt: string;
    sessionCount: number;
  }>;
  total: number;
}> {
  const { many } = await import('../db.js');
  const totalRow = await one<{ total: string }>(
    `SELECT count(DISTINCT COALESCE(device_id, user_agent || '|' || ip))::text AS total
     FROM sessions
     WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now()`,
    [userId],
  );
  const rows = await many<DeviceSessionRow>(
    `WITH active AS (
       SELECT *, COALESCE(device_id, user_agent || '|' || ip) AS device_key
       FROM sessions
       WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now()
     )
     SELECT
       (array_agg(id ORDER BY (id = $2) DESC, last_seen_at DESC))[1] AS id,
       (array_agg(user_agent ORDER BY last_seen_at DESC))[1] AS user_agent,
       (array_agg(ip ORDER BY last_seen_at DESC))[1] AS ip,
       min(created_at) AS created_at,
       max(last_seen_at) AS last_seen_at,
       max(expires_at) AS expires_at,
       bool_or(id = $2) AS current,
       count(*)::int AS session_count
     FROM active
     GROUP BY device_key
     ORDER BY max(last_seen_at) DESC
     LIMIT $3 OFFSET $4`,
    [userId, currentSessionId ?? null, limit, offset],
  );
  return {
    sessions: rows.map((row) => ({
      id: row.id,
      current: Boolean(row.current),
      userAgent: row.user_agent,
      ip: row.ip,
      createdAt: row.created_at.toISOString(),
      lastSeenAt: row.last_seen_at.toISOString(),
      expiresAt: row.expires_at.toISOString(),
      sessionCount: Number(row.session_count),
    })),
    total: Number(totalRow?.total ?? 0),
  };
}

export async function revokeDeviceSession(sessionId: string, userId: string): Promise<boolean> {
  const target = await one<{ device_key: string }>(
    `SELECT COALESCE(device_id, user_agent || '|' || ip) AS device_key
     FROM sessions WHERE id = $1 AND user_id = $2`,
    [sessionId, userId],
  );
  if (!target) return false;
  const revoked = await many<{ id: string }>(
    `UPDATE sessions SET revoked_at = now()
     WHERE user_id = $1 AND revoked_at IS NULL
       AND COALESCE(device_id, user_agent || '|' || ip) = $2
     RETURNING id`,
    [userId, target.device_key],
  );
  for (const row of revoked) clearSessionVaultKeys(row.id);
  if (revoked.length) {
    await query('DELETE FROM workspace_unlocks WHERE session_id = ANY($1::uuid[])', [revoked.map((row) => row.id)]).catch(() => {});
  }
  return true;
}

export async function revokeOtherDevices(userId: string, currentSessionId?: string): Promise<void> {
  if (!currentSessionId) {
    await revokeAllSessions(userId);
    return;
  }
  const current = await one<{ device_key: string }>(
    `SELECT COALESCE(device_id, user_agent || '|' || ip) AS device_key
     FROM sessions WHERE id = $1 AND user_id = $2`,
    [currentSessionId, userId],
  );
  if (!current) {
    await revokeAllSessions(userId);
    return;
  }
  await query(
    `UPDATE sessions SET revoked_at = now()
     WHERE user_id = $1 AND revoked_at IS NULL AND id <> $2
       AND COALESCE(device_id, user_agent || '|' || ip) <> $3
     RETURNING id`,
    [userId, currentSessionId, current.device_key],
  );
}

export async function notify(input: {
  userId: string;
  type: string;
  title: string;
  titleEn?: string;
  body?: string | null;
  bodyEn?: string | null;
  link?: string | null;
}): Promise<void> {
  let title = input.title;
  let body = input.body ?? null;
  if (input.titleEn) {
    const recipient = await one<{ prefs: Record<string, unknown> | null }>('SELECT prefs FROM users WHERE id = $1', [input.userId]);
    if (String(recipient?.prefs?.locale ?? '').toLowerCase().startsWith('en')) {
      title = input.titleEn;
      body = input.bodyEn ?? body;
    }
  }
  await one(
    `INSERT INTO notifications (user_id, type, title, body, link) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [input.userId, input.type, title, body, input.link ?? null],
  );
}
