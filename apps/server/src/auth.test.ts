import { beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';

const oneMock = vi.fn();

vi.mock('./db.js', async (importActual) => {
  const actual = await importActual<typeof import('./db.js')>();
  return {
    ...actual,
    one: (...args: Parameters<typeof actual.one>) => oneMock(...args),
    authPool: { query: vi.fn() },
  };
});

import authPlugin, { classifySessionDenial, requireAuth } from './auth.js';
import { authPool } from './db.js';
import { sessionRenewalWindowMs, shouldRenewSession, SESSION_TOUCH_INTERVAL_MS } from './lib/session-renewal.js';
import { AppError } from './lib/errors.js';

async function buildApp() {
  const app = Fastify();
  await app.register(cookie);
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof AppError) {
      return reply.status(error.statusCode).send({ error: { code: error.code, message: error.message } });
    }
    return reply.status(500).send({ error: { code: 'INTERNAL_ERROR', message: 'internal' } });
  });
  await app.register(authPlugin);
  app.get('/api/probe', async (request) => {
    requireAuth(request);
    return { ok: true };
  });
  await app.ready();
  return app;
}

describe('auth resolution during database failure', () => {
  beforeEach(() => {
    oneMock.mockReset();
  });

  it('returns 503 instead of 401 when the pool cannot be checked out', async () => {
    oneMock.mockRejectedValue(new Error('timeout exceeded when trying to connect'));
    const app = await buildApp();
    const response = await app.inject({
      method: 'GET',
      url: '/api/probe',
      headers: { cookie: 'nh_session=fake; __Host-nh_session=fake' },
    });
    expect(response.statusCode).toBe(503);
    expect(response.json().error.code).toBe('SERVICE_UNAVAILABLE');
    await app.close();
  });

  it('still returns 401 when no session cookie is present', async () => {
    const app = await buildApp();
    const response = await app.inject({ method: 'GET', url: '/api/probe' });
    expect(response.statusCode).toBe(401);
    expect(oneMock).not.toHaveBeenCalled();
    await app.close();
  });

  it('returns 401 when the session genuinely does not exist', async () => {
    oneMock.mockResolvedValue(null);
    const app = await buildApp();
    const response = await app.inject({
      method: 'GET',
      url: '/api/probe',
      headers: { cookie: 'nh_session=fake' },
    });
    expect(response.statusCode).toBe(401);
    await app.close();
  });

  it('records why a session cookie was rejected', async () => {
    oneMock.mockResolvedValue(null);
    const app = await buildApp();
    await app.inject({
      method: 'GET',
      url: '/api/probe',
      headers: { cookie: 'nh_session=fake' },
    });
    // First call resolves the session, the second classifies the rejection.
    expect(oneMock).toHaveBeenCalledTimes(2);
    expect(String(oneMock.mock.calls[1][0])).toContain('SELECT user_id, revoked_at, expires_at FROM sessions');
    await app.close();
  });
});

function sessionRow(overrides: Partial<Record<string, unknown>> = {}) {
  const now = Date.now();
  return {
    id: '11111111-1111-1111-1111-111111111111',
    user_id: '22222222-2222-2222-2222-222222222222',
    token_hash: 'hash',
    device_id: null,
    user_agent: '',
    ip: '',
    created_at: new Date(now - 30 * 86_400_000),
    last_seen_at: new Date(now - SESSION_TOUCH_INTERVAL_MS - 1_000),
    expires_at: new Date(now + 2 * 86_400_000),
    revoked_at: null,
    ...overrides,
  };
}

describe('sliding session renewal', () => {
  beforeEach(() => {
    oneMock.mockReset();
    vi.mocked(authPool.query).mockReset();
  });

  it('re-issues the cookie when the session is inside the renewal window', async () => {
    oneMock
      .mockResolvedValueOnce(sessionRow())
      .mockResolvedValueOnce({ id: '22222222-2222-2222-2222-222222222222', deleted_at: null, disabled_at: null });
    const app = await buildApp();
    const response = await app.inject({
      method: 'GET',
      url: '/api/probe',
      headers: { cookie: 'nh_session=live-token' },
    });
    expect(response.statusCode).toBe(200);
    expect(String(response.headers['set-cookie'] ?? '')).toContain('nh_session=live-token');
    const statement = vi
      .mocked(authPool.query)
      .mock.calls.find(([sql]) => String(sql).includes('expires_at = CASE'));
    expect(statement).toBeTruthy();
    const [, params] = statement!;
    expect(params![0]).toBe('11111111-1111-1111-1111-111111111111');
    expect((params![1] as Date).getTime()).toBeGreaterThan(Date.now());
    expect((params![2] as Date).getTime()).toBeGreaterThan((params![1] as Date).getTime());
    await app.close();
  });

  it('does not touch the cookie of a session with plenty of life left', async () => {
    oneMock
      .mockResolvedValueOnce(sessionRow({ expires_at: new Date(Date.now() + 25 * 86_400_000) }))
      .mockResolvedValueOnce({ id: '22222222-2222-2222-2222-222222222222', deleted_at: null, disabled_at: null });
    const app = await buildApp();
    const response = await app.inject({
      method: 'GET',
      url: '/api/probe',
      headers: { cookie: 'nh_session=live-token' },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['set-cookie']).toBeUndefined();
    await app.close();
  });

  it('renews only when the session is close to expiring and the activity stamp is stale', () => {
    const now = Date.now();
    const window = sessionRenewalWindowMs();
    expect(shouldRenewSession({ expires_at: new Date(now + window), last_seen_at: new Date(now - SESSION_TOUCH_INTERVAL_MS) }, now)).toBe(true);
    expect(shouldRenewSession({ expires_at: new Date(now + window * 2), last_seen_at: new Date(now - SESSION_TOUCH_INTERVAL_MS) }, now)).toBe(false);
    expect(shouldRenewSession({ expires_at: new Date(now + window), last_seen_at: new Date(now) }, now)).toBe(false);
    // Renewal must never run past the configured lifetime.
    expect(window).toBeLessThanOrEqual(30 * 86_400_000);
  });
});

describe('session denial classification', () => {
  it('separates expiry from revocation from an unknown cookie', () => {
    const now = Date.now();
    expect(classifySessionDenial(null)).toBe('unknown');
    expect(classifySessionDenial({ revoked_at: new Date(now - 1_000), expires_at: new Date(now + 86_400_000) })).toBe('revoked');
    expect(classifySessionDenial({ revoked_at: null, expires_at: new Date(now - 1_000) })).toBe('expired');
    expect(classifySessionDenial({ revoked_at: null, expires_at: new Date(now + 86_400_000) })).toBe('user-unavailable');
  });
});
