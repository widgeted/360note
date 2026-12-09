import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAuthStore } from './auth';

const instance = {
  version: '0.3.6',
  registrationMode: 'open' as const,
  aiEnabled: false,
  ocrEnabled: false,
  maxUploadBytes: 1024,
  publicOrigin: 'https://360note.com',
};

const user = {
  id: 'user-1',
  email: 'artist@example.com',
  displayName: 'Artist',
  prefs: {},
} as never;

function json(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  } as Response;
}

const fetchMock = vi.fn();

function seedCachedSession(): void {
  localStorage.setItem('nh-auth-cache', JSON.stringify({ user, workspaces: [], instance }));
  localStorage.setItem('nh-last-user-id', 'user-1');
}

describe('session expiry', () => {
  beforeEach(() => {
    localStorage.clear();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    useAuthStore.setState({
      user: null,
      workspaces: [],
      instance: null,
      status: 'loading',
      error: null,
      sessionExpired: false,
    });
  });

  it('tells a returning user their session expired instead of a silent bounce', async () => {
    seedCachedSession();
    localStorage.setItem('nh-editor-mode:note-1', 'preview');
    fetchMock.mockResolvedValue(json(401, { error: { code: 'UNAUTHORIZED', message: '未登录' } }));

    await useAuthStore.getState().bootstrap();

    const state = useAuthStore.getState();
    expect(state.status).toBe('anonymous');
    expect(state.sessionExpired).toBe(true);
    // The cached identity is gone, but the local work is not.
    expect(localStorage.getItem('nh-auth-cache')).toBeNull();
    expect(localStorage.getItem('nh-editor-mode:note-1')).toBe('preview');
    expect(localStorage.getItem('nh-last-user-id')).toBe('user-1');
  });

  it('does not claim expiry for a browser that was never signed in', async () => {
    fetchMock.mockResolvedValue(json(401, { error: { code: 'UNAUTHORIZED', message: '未登录' } }));

    await useAuthStore.getState().bootstrap();

    expect(useAuthStore.getState().status).toBe('anonymous');
    expect(useAuthStore.getState().sessionExpired).toBe(false);
  });

  it('keeps local drafts through the sign-out and clears the flag on re-login', async () => {
    seedCachedSession();
    localStorage.setItem('nh-editor-mode:note-1', 'preview');

    useAuthStore.getState().expireSession();
    expect(useAuthStore.getState().sessionExpired).toBe(true);
    expect(useAuthStore.getState().status).toBe('anonymous');
    expect(localStorage.getItem('nh-auth-cache')).toBeNull();
    expect(localStorage.getItem('nh-editor-mode:note-1')).toBe('preview');

    fetchMock.mockResolvedValue(json(200, { user, workspaces: [], instance }));
    await useAuthStore.getState().login('artist@example.com', 'pw');

    const state = useAuthStore.getState();
    expect(state.status).toBe('authenticated');
    expect(state.sessionExpired).toBe(false);
    // Same account: the local drafts and queued edits must survive re-login.
    expect(localStorage.getItem('nh-editor-mode:note-1')).toBe('preview');
  });

  it('does not report an explicit sign-out as an expired session', async () => {
    useAuthStore.getState().expireSession();
    fetchMock.mockResolvedValue(json(200, { ok: true }));

    await useAuthStore.getState().logout();

    expect(useAuthStore.getState().status).toBe('anonymous');
    expect(useAuthStore.getState().sessionExpired).toBe(false);
  });
});
