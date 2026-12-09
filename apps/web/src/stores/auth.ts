import { create } from 'zustand';
import type { User, Workspace } from '@360note/shared';
import { api, ApiError, isServiceUnavailable } from '../lib/api';
import { getLocale } from '../lib/i18n';
import { clearSensitiveLocalData, setLocalWritesEnabled } from '../lib/offline';
import { applyTheme, type ThemePreference } from '../lib/theme';
import { useAppStore } from './app';

export interface InstanceInfo {
  version: string;
  registrationMode: 'open' | 'invite';
  aiEnabled: boolean;
  ocrEnabled: boolean;
  pdfExportEnabled?: boolean;
  maxUploadBytes: number;
  publicOrigin: string;
}

interface AuthResponse {
  user: User;
  workspaces: Workspace[];
  instance: InstanceInfo;
}

interface RegisterResponse extends AuthResponse {
  recoveryKey: string;
  firstUser: boolean;
}

interface AuthState {
  user: User | null;
  workspaces: Workspace[];
  instance: InstanceInfo | null;
  status: 'loading' | 'authenticated' | 'anonymous';
  error: string | null;
  /**
   * Set when this browser held a session and the server rejected it (expiry,
   * revocation, sign-out in another tab). The login page explains what
   * happened instead of silently swallowing the editor back to a blank form.
   */
  sessionExpired: boolean;
  expireSession: () => void;
  bootstrap: () => Promise<void>;
  login: (email: string, password: string) => Promise<{ twoFactorRequired: boolean; challengeToken?: string }>;
  verifyTwoFactor: (challengeToken: string, code: string) => Promise<void>;
  register: (input: { email: string; displayName: string; password: string; inviteCode?: string; emailCode: string }) => Promise<RegisterResponse>;
  logout: (options?: { clearLocalData?: boolean }) => Promise<void>;
  refresh: () => Promise<void>;
  setUser: (user: User) => void;
  setWorkspaces: (workspaces: Workspace[]) => void;
  clearError: () => void;
}

const AUTH_CACHE_KEY = 'nh-auth-cache';
const LAST_USER_KEY = 'nh-last-user-id';

function cacheAuth(response: AuthResponse): void {
  try {
    localStorage.setItem(AUTH_CACHE_KEY, JSON.stringify(response));
  } catch {
    /* ignore quota/private mode */
  }
}

function readCachedAuth(): AuthResponse | null {
  try {
    const raw = localStorage.getItem(AUTH_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AuthResponse;
    if (!parsed?.user?.id || !Array.isArray(parsed.workspaces)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function clearCachedAuth(): void {
  try {
    localStorage.removeItem(AUTH_CACHE_KEY);
  } catch {
    /* ignore */
  }
}

function applyUserExperience(user: User): void {
  const theme = user.prefs?.theme;
  if (theme === 'light' || theme === 'dark' || theme === 'system') {
    localStorage.setItem('nh-theme', theme);
    applyTheme(theme as ThemePreference, user.prefs?.reduceMotion === true);
  }
}

async function applyAuth(response: AuthResponse): Promise<void> {
  let previousUserId: string | null = null;
  try {
    previousUserId = localStorage.getItem(LAST_USER_KEY);
  } catch {
    /* ignore private mode */
  }
  // A different account must never see the previous account's note bodies,
  // drafts or outbox. This also covers a first login on a shared browser.
  if (!previousUserId || previousUserId !== response.user.id) {
    await clearSensitiveLocalData();
    useAppStore.getState().reset();
  }
  setLocalWritesEnabled(true);
  applyUserExperience(response.user);
  try {
    localStorage.setItem(LAST_USER_KEY, response.user.id);
  } catch {
    /* ignore */
  }
  cacheAuth(response);
}

export const useAuthStore = create<AuthState>((set) => ({
  user: null,
  workspaces: [],
  instance: null,
  status: 'loading',
  error: null,
  sessionExpired: false,

  bootstrap: async () => {
    let lastError: unknown = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const response = await api.get<AuthResponse>('/api/auth/me');
        await applyAuth(response);
        set({ user: response.user, workspaces: response.workspaces, instance: response.instance, status: 'authenticated', error: null, sessionExpired: false });
        return;
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          // Only a browser that still believed it was signed in counts as
          // expired; a first-time visitor is simply anonymous.
          const sessionExpired = readCachedAuth() !== null;
          clearCachedAuth();
          useAppStore.getState().reset();
          set({ user: null, workspaces: [], status: 'anonymous', error: null, sessionExpired });
          return;
        }
        lastError = error;
        // A transient database/gateway failure must not bounce a valid
        // browser session to the login page. Retry a few times first.
        if (isServiceUnavailable(error) && attempt < 2) {
          await new Promise((resolve) => setTimeout(resolve, 700 * (attempt + 1)));
          continue;
        }
        break;
      }
    }
    // Offline/PWA: keep the cached identity so local notes remain available.
    const cached = readCachedAuth();
    if (cached) {
      set({
        user: cached.user,
        workspaces: cached.workspaces,
        instance: cached.instance,
        status: 'authenticated',
        error: 'offline',
      });
    } else {
      set({ status: 'anonymous', error: (lastError as Error | null)?.message });
    }
  },

  login: async (email, password) => {
    set({ error: null });
    const response = await api.post<
      | AuthResponse
      | { twoFactorRequired: true; challengeToken: string }
    >('/api/auth/login', { email, password });
    if ('twoFactorRequired' in response && response.twoFactorRequired) {
      return { twoFactorRequired: true, challengeToken: response.challengeToken };
    }
    await applyAuth(response as AuthResponse);
    set({
      user: (response as AuthResponse).user,
      workspaces: (response as AuthResponse).workspaces,
      instance: (response as AuthResponse).instance,
      status: 'authenticated',
      sessionExpired: false,
    });
    return { twoFactorRequired: false };
  },

  verifyTwoFactor: async (challengeToken, code) => {
    const response = await api.post<AuthResponse>('/api/auth/login/2fa', { challengeToken, code });
    await applyAuth(response);
    set({ user: response.user, workspaces: response.workspaces, instance: response.instance, status: 'authenticated', error: null, sessionExpired: false });
  },

  register: async (input) => {
    const response = await api.post<RegisterResponse>('/api/auth/register', {
      ...input,
      locale: getLocale(),
    });
    await applyAuth(response);
    set({ user: response.user, workspaces: response.workspaces, instance: response.instance, status: 'authenticated', error: null, sessionExpired: false });
    return response;
  },

  logout: async (options) => {
    try {
      await api.post('/api/auth/logout');
    } catch {
      /* clear local state regardless */
    }
    if (options?.clearLocalData) {
      await clearSensitiveLocalData();
      try {
        localStorage.removeItem(LAST_USER_KEY);
      } catch {
        /* ignore */
      }
    } else {
      clearCachedAuth();
    }
    useAppStore.getState().reset();
    set({ user: null, workspaces: [], status: 'anonymous', error: null, sessionExpired: false });
  },

  refresh: async () => {
    try {
      const response = await api.get<AuthResponse>('/api/auth/me');
      await applyAuth(response);
      set({ user: response.user, workspaces: response.workspaces, instance: response.instance, status: 'authenticated', sessionExpired: false });
    } catch {
      /* leave state as is */
    }
  },

  setUser: (user) => {
    set({ user });
  },

  setWorkspaces: (workspaces) => set({ workspaces }),
  clearError: () => set({ error: null }),
  /**
   * The server rejected a session this browser was using. Drop the cached
   * identity and workspace state — but never the local drafts or the outbox,
   * which are exactly what the user needs after signing back in — and flag
   * the login page to explain the interruption.
   */
  expireSession: () => {
    clearCachedAuth();
    useAppStore.getState().reset();
    set({ user: null, workspaces: [], status: 'anonymous', error: null, sessionExpired: true });
  },
}));
