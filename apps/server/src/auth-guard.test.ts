import { beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';

const oneMock = vi.fn();
const poolQueryMock = vi.fn();

vi.mock('./db.js', async (importActual) => {
  const actual = await importActual<typeof import('./db.js')>();
  return {
    ...actual,
    one: (...args: Parameters<typeof actual.one>) => oneMock(...args),
    authPool: { query: (...args: Parameters<typeof actual.authPool.query>) => poolQueryMock(...args) },
  };
});

import authPlugin, { hasScope, requireAuth } from './auth.js';
import { AppError } from './lib/errors.js';

function tokenFor(scopes: string[]) {
  oneMock.mockImplementation(async (sql: unknown) => {
    const statement = String(sql);
    if (statement.includes('FROM api_tokens')) {
      return { id: 'token-1', user_id: 'user-1', scopes, expires_at: null, revoked_at: null };
    }
    if (statement.includes('FROM users')) {
      return { id: 'user-1', email: 'a@b.co', deleted_at: null, disabled_at: null };
    }
    return null;
  });
}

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
  app.get('/api/notes/:id', async (request) => ({ ok: true, user: requireAuth(request).user.id }));
  app.post('/api/notes/:id', async () => ({ ok: true }));
  app.get('/api/notes/:id/shares', async () => ({ ok: true }));
  app.post('/api/public/shares/:token/comments', async () => ({ ok: true }));
  app.post('/api/notes/:id/delete', async () => ({ ok: true }));
  await app.ready();
  return app;
}

describe('API token path scope guard', () => {
  beforeEach(() => {
    oneMock.mockReset();
    poolQueryMock.mockReset();
    poolQueryMock.mockResolvedValue({ rowCount: 0, rows: [] });
  });

  it('allows notes reads for a notes:read token', async () => {
    tokenFor(['notes:read']);
    const app = await buildApp();
    const response = await app.inject({
      method: 'GET',
      url: '/api/notes/111',
      headers: { authorization: 'Bearer nh_test' },
    });
    expect(response.statusCode).toBe(200);
    await app.close();
  });

  it('blocks /shares and percent-encoded variants such as %73hares', async () => {
    tokenFor(['notes:read', 'notes:write']);
    const app = await buildApp();
    for (const url of ['/api/notes/111/shares', '/api/notes/111/%73hares', '/api/notes/..%2fshares']) {
      const response = await app.inject({ method: 'GET', url, headers: { authorization: 'Bearer nh_test' } });
      expect(response.statusCode, url).toBe(403);
      expect(response.json().error.code).toBe('TOKEN_SCOPE');
    }
    await app.close();
  });

  it('treats notes:write as including notes:read in responses and guards', async () => {
    tokenFor(['notes:write']);
    const app = await buildApp();
    const read = await app.inject({ method: 'GET', url: '/api/notes/111', headers: { authorization: 'Bearer nh_test' } });
    expect(read.statusCode).toBe(200);
    const write = await app.inject({ method: 'POST', url: '/api/notes/111', headers: { authorization: 'Bearer nh_test' } });
    expect(write.statusCode).toBe(200);
    expect(hasScope({ user: { id: 'user-1' } as never, session: null, tokenId: 't', tokenScopes: ['notes:write'] }, 'notes:read')).toBe(true);
    await app.close();
  });

  it('rejects writes from a read-only token', async () => {
    tokenFor(['notes:read']);
    const app = await buildApp();
    const response = await app.inject({ method: 'POST', url: '/api/notes/111', headers: { authorization: 'Bearer nh_test' } });
    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe('TOKEN_SCOPE');
    await app.close();
  });
});

describe('CSRF guard', () => {
  beforeEach(() => oneMock.mockReset());

  it('exempts public share mutations so documented AI/curl comment and edit calls work', async () => {
    const app = await buildApp();
    const response = await app.inject({ method: 'POST', url: '/api/public/shares/tok/comments', payload: {} });
    expect(response.statusCode).toBe(200);
    await app.close();
  });

  it('still requires the CSRF header for cookie endpoints', async () => {
    const app = await buildApp();
    const response = await app.inject({ method: 'POST', url: '/api/notes/111/delete', payload: {} });
    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe('CSRF_REQUIRED');
    await app.close();
  });

  it('does not treat an invalid bearer header as a CSRF exemption', async () => {
    oneMock.mockResolvedValue(null);
    const app = await buildApp();
    const response = await app.inject({
      method: 'POST',
      url: '/api/notes/111/delete',
      headers: { authorization: 'Bearer not-a-valid-token' },
      payload: {},
    });
    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe('CSRF_REQUIRED');
    await app.close();
  });
});
