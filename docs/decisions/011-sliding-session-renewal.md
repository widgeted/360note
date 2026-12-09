# ADR-011: Sessions renew on activity instead of dying on a fixed date

- Status: accepted
- Date: 2026-12-09

## Context

A session was created with `expires_at = created_at + SESSION_DAYS` (30 days) and
nothing ever moved that date. On 2026-12-09 a user editing a note was signed out
mid-keystroke: their session (created 2026-11-09T12:06:29Z) reached exactly
30 days at 12:06:29Z, `last_seen_at` was 12:03:59Z, and they signed back in at
12:06:45Z — 16 seconds later. It was the only session in the database whose last
activity fell within its final 10 minutes, so the evidence was unambiguous.

The blast radius is large because the client treats a confirmed 401 as "the
session is gone": `App.tsx` clears the cached identity and the `Protected`
route navigates to `/login`, unmounting the editor. Nothing was logged
server-side — the request simply stopped matching `expires_at > now()` — so a
report like "I was signed out while editing" could not be diagnosed from the
journal.

A second, independent sign-out path existed next to it. `createSession` adopted
sessions that only matched the incoming login by User-Agent + IP (they predate
the device cookie from 0.2.7 and carry no `device_id`) and then revoked every
session carrying the new `device_id` — including the ones it had just adopted.
Two browsers on the same network with the same User-Agent (two profiles of the
same browser, a machine behind a shared egress) therefore signed each other
out. Adoption also poisoned the adopted session for later logins: once it wore
the device id, the next login on that device rotated it away.

## Decision

1. **Sliding renewal on activity.** When a request resolves a session whose
   expiry is within a quarter of its lifetime (`SESSION_DAYS / 4`, 7 days by
   default) *and* whose activity stamp is older than the existing 5-minute
   throttle, push `expires_at` to `SESSION_DAYS` from now. An idle session is
   never touched and still expires exactly as before, so the security posture
   ("signed out after 30 idle days") is unchanged.
2. **The cookie moves with the database.** The same condition re-issues the
   session cookie with a fresh `Max-Age`, so browser and server expiry stay in
   step. Re-issuing on any other condition would either churn cookies on every
   response or let the cookie expire first — the same bug through the other
   door.
3. **One write, not two.** Renewal rides the existing heartbeat statement
   (`lib/session-renewal.ts`), which already ran at most once per session per
   5 minutes on the dedicated `authPool`.
4. **Adoption groups, rotation does not.** Legacy sessions matched by
   User-Agent + IP are still adopted into the device (one row per machine in
   the settings page), but they are marked `adopted_at` and are excluded from
   device rotation. Both statements run as one data-modifying CTE over the
   same snapshot, so adoption can never feed revocation either.
5. **Rejected cookies are logged.** When a request carries a session cookie
   that no longer authenticates, the server records why (`unknown`, `revoked`,
   `expired`, `user-unavailable`) plus the user and expiry — never the token.

## Consequences

- An actively used session can no longer expire mid-edit; the reported
  incident class is closed at the source rather than softened in the UI.
- Renewal is invisible in the settings page: "expires at" simply stays in the
  future for active sessions, and `last_seen_at` still tells when a device was
  last used.
- Adopted sessions that belong to another browser stay alive until they go
  idle for 30 days, at which point they expire normally (their token lives in
  that browser only, and renewal only happens on requests). The settings page
  may group two browsers of one machine into one device row; revoking that row
  signs both out, which matches what the user asked for.
- A sign-out can now be explained from `journalctl`: grep
  `session cookie rejected` for the reason.
