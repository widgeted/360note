/**
 * Node 26 defines a global Web Storage accessor that is unusable without
 * `--localstorage-file`, and Vitest's jsdom environment then skips installing
 * jsdom's real Storage implementation. Install a jsdom Storage instance
 * ourselves so tests behave identically on Node 22 and Node 26+.
 */
import { JSDOM } from 'jsdom';

if (typeof window !== 'undefined') {
  const dom = new JSDOM('', { url: 'http://localhost/' });
  for (const key of ['localStorage', 'sessionStorage'] as const) {
    const storage = dom.window[key];
    const install = (target: object) => {
      try {
        Object.defineProperty(target, key, {
          configurable: true,
          get: () => storage,
        });
      } catch {
        /* ignore read-only host globals */
      }
    };
    install(globalThis);
    if (window !== (globalThis as unknown as Window)) install(window);
  }
}
