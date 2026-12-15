import { one } from '../db.js';
import { errors } from './errors.js';
import { verifyPassword } from './passwords.js';

export const MAX_FAILED_LOGINS = 10;
export const LOCK_MINUTES = 15;

interface LockableUser {
  id: string;
  password_hash: string;
  failed_logins: number;
  locked_until: Date | null;
}

export function isAccountLocked(user: Pick<LockableUser, 'locked_until'> | null | undefined): boolean {
  return Boolean(user?.locked_until && new Date(user.locked_until).getTime() > Date.now());
}

/** An expired lock resets the failure counter instead of instantly re-locking on the next typo. */
export async function clearExpiredLock(user: Pick<LockableUser, 'id' | 'locked_until'>): Promise<void> {
  if (!user.locked_until) return;
  if (new Date(user.locked_until).getTime() > Date.now()) return;
  await one('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = $1 AND locked_until IS NOT NULL AND locked_until <= now()', [user.id]);
}

/**
 * Count one wrong password. Deliberately never moves an active lock: an
 * attacker with one request every 15 minutes must not be able to keep an
 * account locked forever.
 */
export async function recordPasswordFailure(userId: string): Promise<void> {
  await one(
    `UPDATE users
     SET failed_logins = failed_logins + 1,
         locked_until = CASE
           WHEN locked_until IS NOT NULL AND locked_until > now() THEN locked_until
           WHEN failed_logins + 1 >= 10 THEN now() + interval '15 minutes'
           ELSE locked_until
         END
     WHERE id = $1 RETURNING id`,
    [userId],
  );
}

export async function clearPasswordFailures(userId: string): Promise<void> {
  await one('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = $1 AND (failed_logins <> 0 OR locked_until IS NOT NULL) RETURNING id', [userId]);
}

/**
 * Verify the current account password for a sensitive session action (change
 * password, rotate recovery key, change email, 2FA, delete account). Failures
 * count against the same per-account lockout as login so a stolen session
 * cannot brute-force the password at full request rate.
 */
export async function verifyCurrentPassword(
  user: LockableUser,
  password: string,
  message = '密码不正确',
): Promise<void> {
  if (isAccountLocked(user)) throw errors.tooMany('尝试次数过多，请稍后再试');
  await clearExpiredLock(user);
  const ok = await verifyPassword(password, user.password_hash);
  if (!ok) {
    await recordPasswordFailure(user.id);
    throw errors.badRequest(message);
  }
  if (user.failed_logins || user.locked_until) await clearPasswordFailures(user.id);
}
