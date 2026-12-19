import { defineConfig } from '@playwright/test';

const baseURL = process.env.E2E_BASE_URL || 'http://127.0.0.1:8787';
const host = new URL(baseURL).hostname.toLowerCase();
const productionHosts = new Set(['360note.com', 'www.360note.com', '360biji.com', 'www.360biji.com']);
if (productionHosts.has(host) && process.env.E2E_ALLOW_PRODUCTION !== '1') {
  throw new Error(
    `Refusing to run destructive E2E tests against production (${host}). ` +
      'Use an isolated local/test server (E2E_BASE_URL) or explicitly set E2E_ALLOW_PRODUCTION=1.',
  );
}

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 90_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    serviceWorkers: 'allow',
  },
});
