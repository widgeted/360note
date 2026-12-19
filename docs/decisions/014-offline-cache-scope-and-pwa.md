# ADR-014: Offline scope and PWA precache contract

- Status: accepted
- Date: 2026-12-20

## Context

The PWA previously shipped a service worker that failed to precache the app
shell or `offline.html` because its build-time glob dependency was incompatible
with an overridden `minimatch`. The UI claimed offline support, but a cold
offline reload could not boot the app. Caching every attachment would consume
unbounded browser storage and create privacy risks on shared devices.

## Decision

- Precache only the versioned app shell, CSS, fonts, `offline.html`,
  `registerSW.js`, icons and static public assets. Never precache `index.html`
  (it carries server-rendered head/analytics code) or API responses.
- Navigations use NetworkFirst with `offline.html` as the precache fallback.
  API requests remain NetworkOnly.
- Offline note bodies and drafts stay in IndexedDB for the workspace cache and
  recently opened notes; share-image thumbnails are cached on demand with a
  300-entry/30-day cap. Original attachments, uploads, OCR, search index and
  vault spaces are online-only.
- The build is verified by `npm run test:pwa` (precache list, hashed assets,
  offline fallback, manifests, build id) and by the Playwright offline test.
- Offline mode must keep local drafts and queued edits until reconnection;
  destructive cleanup is explicit.

## Consequences

- Cold offline launches and cached-note reading are reliable and testable.
- Large attachments are not promised offline; UI and docs state the boundary.
- Any future offline attachment support requires an explicit storage quota and
  encryption design before changing this ADR.
