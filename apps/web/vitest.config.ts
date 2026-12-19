import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // jsdom: DOMPurify's allowlist behaves correctly here (happy-dom strips
    // heading tags), so editor HTML tests run against the real sanitizer.
    environment: 'jsdom',
    setupFiles: ['./vitest.setup.ts'],
    testTimeout: 20_000,
    exclude: ['dist/**', 'node_modules/**'],
  },
});
