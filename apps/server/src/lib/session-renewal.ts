import type { Queryable } from '../db.js';
import { query } from '../db.js';
import { config } from '../config.js';

/** How often a live session may refresh its activity stamp (and renew). */
export const SESSION_TOUCH_INTERVAL_MS = 5 * 60 * 1000;

/**
 * Renewal window: a session is renewed once less than a quarter of its
 * lifetime remains. For the default 30 days that is 7 days, so an actively
 * used session rolls forward roughly every three weeks instead of dying on
 * a fixed calendar date.
 */
export function sessionRenewalWindowMs(): number {
  return Math.max(1, Math.floor(config.sessionDays / 4)) * 24 * 60 * 60 * 1000;
}

export interface RenewableSession {
  expires_at: Date;
  last_seen_at: Date | null;
}

/**
 * Decide — from data already loaded for this request — whether the session
 * should be renewed right now. The decision must stay equivalent to the SQL
 * guard in {@link touchSession}: the same "activity is older than the touch
 * interval" condition, because the browser cookie is only re-issued when this
 * returns true and a drifted decision would let the cookie expire before the
 * database row.
 */
export function shouldRenewSession(session: RenewableSession, now = Date.now()): boolean {
  const lastSeen = session.last_seen_at ? new Date(session.last_seen_at).getTime() : 0;
  const activityStale = lastSeen <= now - SESSION_TOUCH_INTERVAL_MS;
  const expiringSoon = new Date(session.expires_at).getTime() - now <= sessionRenewalWindowMs();
  return activityStale && expiringSoon;
}

/**
 * Sliding session renewal (ADR 011).
 *
 * A session used to expire a fixed `sessionDays` after login and nothing ever
 * moved that date. An actively editing browser therefore hit its expiry
 * mid-keystroke: every request started returning 401, the SPA confirmed the
 * session was gone and bounced the editor to the login page — a silent
 * sign-out in the middle of an edit (incident 2026-12-09, 0.3.5).
 *
 * Renewal rides the activity heartbeat that already exists: at most one write
 * per session per 5 minutes, on the dedicated auth pool so a busy main pool
 * can never turn into a sign-out. Expiry is pushed to `sessionDays` from now
 * only when the session is close to running out; an idle session is never
 * touched and still expires exactly as before, so the security posture
 * ("signed out after 30 idle days") is unchanged.
 */
export async function touchSession(sessionId: string, client?: Queryable): Promise<void> {
  const now = Date.now();
  const renewBefore = new Date(now + sessionRenewalWindowMs());
  const renewedTo = new Date(now + config.sessionDays * 24 * 60 * 60 * 1000);
  await query(
    `UPDATE sessions
        SET last_seen_at = now(),
            expires_at = CASE WHEN expires_at < $2 THEN $3 ELSE expires_at END
      WHERE id = $1
        AND revoked_at IS NULL
        AND last_seen_at < now() - interval '5 minutes'`,
    [sessionId, renewBefore, renewedTo],
    client,
  ).catch(() => {
    /* activity stamping must never fail a request */
  });
}
