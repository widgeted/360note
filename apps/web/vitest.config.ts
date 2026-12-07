import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // jsdom: DOMPurify's allowlist behaves correctly here (happy-dom strips
    // heading tags), so editor HTML tests run against the real sanitizer.
    environment: 'jsdom',
    exclude: ['dist/**', 'node_modules/**'],
  },
});
