import crypto from 'node:crypto';
import pg from 'pg';
import { expect, type APIRequestContext, type Page } from '@playwright/test';

export interface E2ECredentials {
  email: string;
  password: string;
}

export function hasE2EConfig(): boolean {
  return Boolean((process.env.E2E_EMAIL && process.env.E2E_PASSWORD) || process.env.E2E_DATABASE_URL);
}

let cachedCredentials: E2ECredentials | null = null;

/**
 * Use explicitly configured credentials, or register a throwaway account in
 * the isolated E2E database by inserting a registration code (SMTP is never
 * required and reserved test addresses cannot receive mail).
 */
export async function ensureE2EUser(request: APIRequestContext): Promise<E2ECredentials> {
  if (process.env.E2E_EMAIL && process.env.E2E_PASSWORD) {
    return { email: process.env.E2E_EMAIL, password: process.env.E2E_PASSWORD };
  }
  if (cachedCredentials) return cachedCredentials;
  const databaseUrl = process.env.E2E_DATABASE_URL;
  if (!databaseUrl) throw new Error('Set E2E_EMAIL/E2E_PASSWORD or E2E_DATABASE_URL for E2E tests.');
  const stamp = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const email = `e2e-${stamp}@invalid.local`;
  const password = 'E2e!Passw0rd#2026';
  const code = '246810';
  const codeHash = crypto.createHash('sha256').update(`register:${email.toLowerCase()}:${code}`).digest('hex');
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query(
      `INSERT INTO email_codes (email, purpose, code_hash, expires_at)
       VALUES ($1, 'register', $2, now() + interval '10 minutes')`,
      [email, codeHash],
    );
  } finally {
    await client.end();
  }
  const response = await request.post('/api/auth/register', {
    headers: { 'x-360note-csrf': '1' },
    data: { email, displayName: 'E2E 用户', password, emailCode: code, locale: 'zh-CN' },
  });
  expect(response.ok(), `E2E registration failed: ${response.status()} ${await response.text()}`).toBe(true);
  cachedCredentials = { email, password };
  return cachedCredentials;
}

export async function loginViaUI(page: Page, credentials: E2ECredentials): Promise<void> {
  // Keep test selectors stable; production domains still override locale.
  await page.addInitScript(() => {
    try {
      localStorage.setItem('nh-locale', 'zh-CN');
    } catch {
      /* ignore */
    }
  });
  await page.goto('/login');
  await page.locator('input[type=email]').fill(credentials.email);
  await page.locator('input[type=password]').fill(credentials.password);
  await page.locator('button[type=submit]').click();
  await page.waitForURL('**/app');
}

export async function apiJson<T>(request: APIRequestContext, method: 'get' | 'post' | 'patch' | 'put' | 'delete', url: string, data?: unknown): Promise<T> {
  const response = await request.fetch(url, {
    method: method.toUpperCase(),
    headers: { 'x-360note-csrf': '1' },
    ...(data !== undefined ? { data } : {}),
  });
  expect(response.ok(), `${method.toUpperCase()} ${url} failed: ${response.status()} ${await response.text()}`).toBe(true);
  return (await response.json()) as T;
}

export async function personalWorkspaceId(request: APIRequestContext): Promise<string> {
  const me = await apiJson<{ workspaces: Array<{ id: string; kind: string }> }>(request, 'get', '/api/auth/me');
  const workspace = me.workspaces.find((entry) => entry.kind === 'personal') ?? me.workspaces[0];
  if (!workspace) throw new Error('E2E user has no workspace');
  return workspace.id;
}

export async function deleteNoteViaApi(request: APIRequestContext, noteId: string): Promise<void> {
  await apiJson(request, 'delete', `/api/notes/${noteId}`);
  await apiJson(request, 'delete', `/api/notes/${noteId}/permanent`);
}
