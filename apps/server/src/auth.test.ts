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

import authPlugin, { requireAuth } from './auth.js';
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
});
