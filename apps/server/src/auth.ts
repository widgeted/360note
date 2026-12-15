import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import { config } from './config.js';
import { authPool, isPoolConnectTimeout, one } from './db.js';
import { randomToken, sha256 } from './lib/crypto.js';
import { errors } from './lib/errors.js';
import { shouldRenewSession, touchSession } from './lib/session-renewal.js';
import type { AuthContext, DbSession, DbUser } from './lib/users.js';
import { setRequestIdentity } from './lib/request-context.js';
import { redactUrl } from './lib/log-redact.js';

const COOKIE_NAME = config.env === 'production' ? '__Host-nh_session' : 'nh_session';
const DEVICE_COOKIE_NAME = config.env === 'production' ? '__Host-nh_device' : 'nh_device';

export function setSessionCookie(reply: FastifyReply, token: string): void {
  reply.setCookie(COOKIE_NAME, token, {
    path: '/',
    httpOnly: true,
    secure: config.env === 'production',
    sameSite: 'lax',
    maxAge: config.sessionDays * 24 * 60 * 60,
  });
}

export function clearSessionCookie(reply: FastifyReply): void {
  reply.clearCookie(COOKIE_NAME, {
    path: '/',
    httpOnly: true,
    secure: config.env === 'production',
    sameSite: 'lax',
  });
}

/** Stable browser/device identity, separate from the session token. */
export function ensureDeviceId(request: FastifyRequest, reply: FastifyReply): string {
  const existing = request.cookies?.[DEVICE_COOKIE_NAME];
  const valid = typeof existing === 'string' && /^[A-Za-z0-9_-]{16,128}$/.test(existing);
  const deviceId = valid ? existing : randomToken(16);
  reply.setCookie(DEVICE_COOKIE_NAME, deviceId, {
    path: '/',
    httpOnly: true,
    secure: config.env === 'production',
    sameSite: 'lax',
    maxAge: 2 * 365 * 24 * 60 * 60,
  });
  return deviceId;
}

async function resolveBearer(request: FastifyRequest): Promise<AuthContext | null> {
  const header = request.headers.authorization;
  if (!header?.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  if (!token.startsWith('nh_')) return null;
  const tokenHash = sha256(token);
  const row = await one<{
    id: string;
    user_id: string;
    scopes: string[];
    expires_at: Date | null;
    revoked_at: Date | null;
  }>('SELECT id, user_id, scopes, expires_at, revoked_at FROM api_tokens WHERE token_hash = $1', [tokenHash], authPool);
  if (!row || row.revoked_at || (row.expires_at && row.expires_at < new Date())) return null;
  const user = await one<DbUser>('SELECT * FROM users WHERE id = $1 AND deleted_at IS NULL AND disabled_at IS NULL', [row.user_id], authPool);
  if (!user) return null;
  void authPool
    .query('UPDATE api_tokens SET last_used_at = now() WHERE id = $1 AND (last_used_at IS NULL OR last_used_at < now() - interval \'1 minute\')', [row.id])
    .catch(() => {});
  setRequestIdentity({ userId: user.id });
  return { user, session: null, tokenId: row.id, tokenScopes: row.scopes ?? [] };
}

async function resolveSession(request: FastifyRequest, reply: FastifyReply): Promise<AuthContext | null> {
  const raw = request.cookies[COOKIE_NAME];
  if (!raw) return null;
  const tokenHash = sha256(raw);
  const row = await one<DbSession & { user_id: string }>(
    `SELECT * FROM sessions WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > now()`,
    [tokenHash],
    authPool,
  );
  if (!row) return null;
  const user = await one<DbUser>('SELECT * FROM users WHERE id = $1 AND deleted_at IS NULL AND disabled_at IS NULL', [row.user_id], authPool);
  if (!user) return null;
  // Activity stamp (throttled to one write per session per 5 minutes) and,
  // while the session is close to running out, sliding renewal (ADR 011).
  // The cookie is re-issued under exactly the same condition so the browser
  // lifetime and the database lifetime move together — otherwise the cookie
  // would be the next thing to expire under an active user's hands.
  void touchSession(row.id, authPool);
  if (shouldRenewSession(row)) setSessionCookie(reply, raw);
  setRequestIdentity({ sessionId: row.id, userId: user.id });
  return { user, session: row };
}

/** Why a request carried a session cookie that no longer authenticates. */
export type SessionDenial = 'unknown' | 'revoked' | 'expired' | 'user-unavailable' | 'unavailable';

/**
 * Classify a rejected session row. Kept pure so the sign-out diagnostics can
 * be unit tested; `null` means the cookie does not match any row at all
 * (never issued, already cleaned up, or a foreign cookie).
 */
export function classifySessionDenial(row: { revoked_at: Date | null; expires_at: Date } | null): SessionDenial {
  if (!row) return 'unknown';
  if (row.revoked_at) return 'revoked';
  if (new Date(row.expires_at).getTime() <= Date.now()) return 'expired';
  return 'user-unavailable';
}

/**
 * A rejected session cookie used to fail silently: the client saw a plain 401
 * and the user saw an editor vanish into the login page with no trace left
 * server-side. Record the reason (never the token) so a report of "I was
 * signed out while editing" can be answered from the journal.
 */
async function logSessionDenial(app: FastifyInstance, request: FastifyRequest, raw: string): Promise<void> {
  let reason: SessionDenial = 'unavailable';
  let userId: string | undefined;
  let expiresAt: Date | undefined;
  try {
    const row = await one<{ user_id: string; revoked_at: Date | null; expires_at: Date }>(
      'SELECT user_id, revoked_at, expires_at FROM sessions WHERE token_hash = $1',
      [sha256(raw)],
      authPool,
    );
    reason = classifySessionDenial(row);
    userId = row?.user_id;
    expiresAt = row?.expires_at;
  } catch (error) {
    app.log.error({ error }, 'failed to classify rejected session cookie');
  }
  app.log.warn({ reason, userId, expiresAt, method: request.method, path: redactUrl(request.url) }, 'session cookie rejected');
}

async function resolveAuthWithRetry(request: FastifyRequest, reply: FastifyReply): Promise<AuthContext | null> {
  try {
    return (await resolveBearer(request)) ?? (await resolveSession(request, reply));
  } catch (error) {
    // A busy main pool must not be confused with an invalid session. Retry a
    // pool checkout once; if it still fails, report 503 instead of 401.
    if (!isPoolConnectTimeout(error)) throw error;
    await new Promise((resolve) => setTimeout(resolve, 250));
    return (await resolveBearer(request)) ?? (await resolveSession(request, reply));
  }
}

export default fp(async function authPlugin(app: FastifyInstance) {
  app.addHook('onRequest', async (request, reply) => {
    if (!request.url.startsWith('/api/')) return;
    if (request.method === 'OPTIONS') return;

    if (config.trustProxy) {
      // Fastify trustProxy is configured at the instance level; this is a no-op safety marker.
    }

    try {
      request.auth = await resolveAuthWithRetry(request, reply);
    } catch (error) {
      // Do NOT turn a database/pool failure into 401: the client would wipe a
      // perfectly valid session and kick the user out of the editor.
      app.log.error({ error }, 'failed to resolve authentication');
      throw errors.serviceUnavailable('认证服务暂时不可用，请稍后重试');
    }
    // A cookie that no longer authenticates is the only way a signed-in user
    // gets bounced to the login page. Record why, so "I was signed out while
    // editing" is diagnosable from the journal instead of guesswork.
    const staleCookie = request.cookies[COOKIE_NAME];
    if (!request.auth && staleCookie) await logSessionDenial(app, request, staleCookie);
    const vaultHeader = request.headers['x-360note-vault'];
    if (typeof vaultHeader === 'string' && vaultHeader.length <= 200) {
      setRequestIdentity({ vaultToken: vaultHeader });
    }

    // CSRF: cookie-authenticated mutations require the custom header. Valid
    // Bearer API calls are exempt; public share endpoints authenticate by the
    // capability token in the URL (or a SameSite=Lax cookie) and are exempt so
    // scripts/AI clients can comment and edit as documented.
    const isMutation = !['GET', 'HEAD', 'OPTIONS'].includes(request.method);
    const publicShareEndpoint = request.url.startsWith('/api/public/');
    if (isMutation && !publicShareEndpoint && !request.auth?.tokenId && request.headers['x-360note-csrf'] !== '1') {
      return reply.status(403).send({ error: { code: 'CSRF_REQUIRED', message: '缺少安全请求头' } });
    }

    // Bearer tokens are deliberately limited to the notes API. They cannot
    // manage sessions, tokens, backups, admin settings or account deletion.
    if (request.auth?.tokenId) {
      const rawPath = request.url.split('?')[0];
      // Fastify decodes static path segments after matching (e.g. `%73hares`
      // matches `/shares`). Never make authorization decisions from an
      // un-normalized URL: reject encoded/traversal paths for token calls and
      // run the allow-list against the decoded path.
      let path: string;
      try {
        path = decodeURIComponent(rawPath);
      } catch {
        return reply.status(403).send({ error: { code: 'TOKEN_SCOPE', message: '此 API 令牌无权访问该接口' } });
      }
      if (rawPath.includes('%') || path.includes('..') || path.includes('//')) {
        return reply.status(403).send({ error: { code: 'TOKEN_SCOPE', message: '此 API 令牌无权访问该接口' } });
      }
      const isMcp = path === '/api/mcp';
      const within = (prefix: string) => path === prefix || path.startsWith(`${prefix}/`);
      const allowed =
        isMcp ||
        (path === '/api/auth/me' && request.method === 'GET') ||
        (path === '/api/workspaces' && request.method === 'GET') ||
        within('/api/notes') ||
        within('/api/folders') ||
        within('/api/tags') ||
        within('/api/search') ||
        within('/api/attachments') ||
        within('/api/export');
      if (!allowed || path.includes('/shares')) {
        return reply.status(403).send({ error: { code: 'TOKEN_SCOPE', message: '此 API 令牌无权访问该接口' } });
      }
      // `notes:write` includes reading (the UI and token creation always grant
      // both), so a write token can never act as a read-less credential that
      // still receives note bodies in mutation responses.
      const scopes = request.auth.tokenScopes ?? [];
      const has = (scope: 'notes:read' | 'notes:write') =>
        scopes.includes('*') || scopes.includes(scope) || (scope === 'notes:read' && scopes.includes('notes:write'));
      // Every MCP call is an HTTP POST, so the generic method-based scope check
      // cannot tell a read tool from a write tool. mcp.ts enforces the scope
      // for each tool instead.
      if (!isMcp) {
        const mutation = !['GET', 'HEAD', 'OPTIONS'].includes(request.method);
        const required = mutation ? 'notes:write' : 'notes:read';
        if (!has(required)) {
          return reply.status(403).send({ error: { code: 'TOKEN_SCOPE', message: `此 API 令牌缺少 ${required} 权限` } });
        }
      }
    }
  });
});

export function requireAuth(request: FastifyRequest): AuthContext {
  if (!request.auth) throw errors.unauthorized();
  return request.auth;
}

export function hasScope(auth: AuthContext, scope: 'notes:read' | 'notes:write' | 'admin'): boolean {
  if (!auth.tokenId) return true;
  const scopes = auth.tokenScopes ?? [];
  if (scopes.includes('*')) return true;
  if (scope === 'admin') return false;
  if (scope === 'notes:read') return scopes.includes('notes:read') || scopes.includes('notes:write');
  return scopes.includes('notes:write');
}

export function clientIp(request: FastifyRequest): string {
  const forwarded = request.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) return forwarded.split(',')[0].trim();
  return request.ip || '';
}

export function userAgent(request: FastifyRequest): string {
  return String(request.headers['user-agent'] || '').slice(0, 300);
}

export async function requireScope(request: FastifyRequest, scope: string): Promise<void> {
  const auth = requireAuth(request);
  if (!auth.tokenId) return;
  const row = await one<{ scopes: string[] }>('SELECT scopes FROM api_tokens WHERE id = $1', [auth.tokenId]);
  const scopes = row?.scopes ?? [];
  if (!scopes.includes(scope) && !scopes.includes('*')) {
    throw errors.forbidden('此 API 令牌没有所需权限');
  }
}

export const sessionCookieName = COOKIE_NAME;
