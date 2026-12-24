/**
 * apps/api/src/domain/auth/login.ts — sign in, sign out, and the link-free password reset.
 *
 * The whole module is written around one asymmetry: **every failure looks the same from the
 * outside.** A wrong password, an unknown address, a disabled account and a locked account all
 * return `invalid_credentials`; a reset request for an address we have never seen returns the
 * same "we sent a code if that address exists" as one for a real account. Anything else turns
 * the login form into an account-enumeration oracle, and in this market the account address IS
 * the customer's business address.
 *
 * The two counters that actually stop a guess (architecture §7.1 "rate-limited per IP and per
 * account with progressive delay"):
 *   - `users.failed_login_count` + `users.locked_until` — the per-ACCOUNT lock, in the database
 *     so it survives a restart and applies across every web instance.
 *   - the per-IP gate, which lives in the HTTP layer (`http/middleware/rateLimit.ts`) because it
 *     is about a transport property this module cannot see.
 *
 * Reset is a 6-digit CODE, mailed and typed (decision A9, UX §4.9). Three rules make a 20-bit
 * secret safe: it expires in `CODE_TTL_MINUTES`, it allows `MAX_CODE_ATTEMPTS` guesses, and
 * requesting a new one INVALIDATES the old — so the guessable space never accumulates.
 * A successful reset revokes every session (a reset is what you do when you fear a compromise;
 * leaving the attacker's cookie alive would defeat the point).
 */
import { randomBytes } from 'node:crypto';
import type { Db, Tx } from '../../db/pool.ts';
import type { Clock } from '../../lib/clock.ts';
import {
  codeHash, digestsMatch, hashPassword, isCodeShaped, mintCode, mintSessionId, sessionKey,
  verifyPassword, MIN_PASSWORD_LENGTH,
} from '../../lib/secrets.ts';
import { audit } from '../audit/log.ts';
import { createSession, findMembership, findUserByEmail, membershipIn, revokeAllSessions, type AuthUser } from './identity.ts';

/** Progressive lock: this many consecutive failures, then a lockout that grows with the count. */
export const LOCK_THRESHOLD = 5;
export const CODE_TTL_MINUTES = 10;
export const MAX_CODE_ATTEMPTS = 5;
/** A reset request is bounded per account so the form cannot be used to mail-bomb an owner. */
export const RESET_REQUEST_MIN_INTERVAL_SECONDS = 60;

/** 1 min, 2, 4, 8 … capped at an hour. Long enough to be useless to a script, short enough to survive. */
export function lockoutMs(failedCount: number): number {
  const over = Math.max(0, failedCount - LOCK_THRESHOLD);
  return Math.min(60_000 * 2 ** over, 3_600_000);
}

export type LoginResult =
  | { ok: true; sessionId: string; userId: string; tenantId: string }
  | { ok: false; reason: 'invalid_credentials' | 'no_tenant' };

export type LoginInput = {
  email: string;
  password: string;
  ip?: string | null;
  userAgent?: string | null;
};

/**
 * `join` runs after the password is proved and before the session exists, on the same transaction: accepting an invitation with
 * an existing account IS a sign-in, so it goes through these three steps and not through a second copy of them. It returns the
 * business to land in, or `null` to refuse (nothing is written for the invitation; the attempt count is still cleared).
 */
export async function login(
  db: Db, clock: Clock, input: LoginInput, join?: (tx: Tx, user: AuthUser) => Promise<string | null>,
): Promise<LoginResult> {
  const at = clock.now();

  // 1. Take an attempt BEFORE looking at the password. Counting after the check let any number of parallel guesses through on
  // the same old count; here the row update queues them, and the one that reaches the threshold locks out the rest.
  const claim = await db.withSystem(async (tx) => {
    const user = await findUserByEmail(tx, input.email);
    if (!user) return { user: null, attempt: null };
    const r = await tx.query<{ n: number; password_hash: string }>(
      `UPDATE users SET failed_login_count = failed_login_count + 1
        WHERE id = $1 AND status = 'active' AND (locked_until IS NULL OR locked_until <= $2)
        RETURNING failed_login_count AS n, password_hash`, [user.id, at]);
    const row = r.rows[0];
    if (!row) return { user, attempt: null };
    const lockUntil = row.n >= LOCK_THRESHOLD ? new Date(at.getTime() + lockoutMs(row.n)) : null;
    await tx.query(`UPDATE users SET locked_until = $2 WHERE id = $1`, [user.id, lockUntil]);
    return { user, attempt: { n: row.n, locked: lockUntil !== null, hash: row.password_hash } };
  });

  // 2. Outside any transaction (argon2 is slow by design and must not hold a connection), and always once: an unknown, locked or
  // disabled account costs the same time as a wrong password, so the clock does not say which addresses exist.
  const matches = await verifyPassword(input.password, claim.attempt?.hash ?? await dummyHash());

  return db.withSystem(async (tx) => {
    const { user, attempt } = claim;
    if (!user) {
      await audit(tx, {
        tenantId: null, action: 'auth.login_failed', decision: 'denied', actorType: 'user',
        actorEmail: input.email.trim(), detail: { reason: 'unknown_user' },
      });
      return { ok: false, reason: 'invalid_credentials' };
    }
    const denied = (detail: Record<string, unknown>) => audit(tx, {
      tenantId: null, action: 'auth.login_failed', decision: 'denied', actorType: 'user',
      actorUserId: user.id, actorEmail: user.email, detail,
    });
    if (!attempt) {
      await denied({ reason: user.status !== 'active' ? 'disabled' : 'locked' });
      return { ok: false, reason: 'invalid_credentials' };
    }
    if (!matches) {
      await denied({ reason: 'bad_password', failedLoginCount: attempt.n, locked: attempt.locked });
      return { ok: false, reason: 'invalid_credentials' };
    }

    // The password that was right a moment ago must still be the password: a reset in between has just ended every session.
    const cleared = await tx.query(
      `UPDATE users SET failed_login_count = 0, locked_until = NULL WHERE id = $1 AND status = 'active' AND password_hash = $2`,
      [user.id, attempt.hash]);
    if (cleared.rowCount === 0) {
      await denied({ reason: 'changed_meanwhile' });
      return { ok: false, reason: 'invalid_credentials' };
    }

    const joined = join ? await join(tx, user) : null;
    const membership = join ? (joined === null ? null : await membershipIn(tx, user.id, joined)) : await findMembership(tx, user.id);
    if (!membership) {
      await denied({ reason: join ? 'invite_not_usable' : 'no_active_tenant' });
      return { ok: false, reason: 'no_tenant' };
    }

    const sessionId = mintSessionId();
    await createSession(tx, {
      sessionKey: sessionKey(sessionId), userId: user.id, tenantId: membership.tenantId, at,
      ip: input.ip ?? null, userAgent: input.userAgent ?? null,
    });
    await tx.query(`UPDATE users SET last_login_at = $2 WHERE id = $1`, [user.id, at]);
    await audit(tx, {
      tenantId: membership.tenantId, action: 'auth.login', decision: 'accepted', actorType: 'user',
      actorUserId: user.id, actorEmail: user.email, detail: {},
    });

    return { ok: true, sessionId, userId: user.id, tenantId: membership.tenantId };
  });
}

/**
 * A real argon2id digest of a value nobody knows, computed once and reused, so an unknown
 * address costs the same verify as a known one. A hand-written constant would not do: argon2
 * rejects a malformed digest in microseconds, which would restore exactly the timing difference
 * this exists to remove. It is not a credential and cannot authenticate anything — the
 * comparison's result is discarded.
 */
let dummyHashPromise: Promise<string> | null = null;
const dummyHash = (): Promise<string> => {
  dummyHashPromise ??= hashPassword(randomBytes(32).toString('base64url'));
  return dummyHashPromise;
};

// ---------------------------------------------------------------------------------------------
// Password reset — a 6-digit code, never a link (decision A9).
// ---------------------------------------------------------------------------------------------

export type ResetRequest =
  | { issued: true; userId: string; email: string; displayName: string; code: string }
  /** The address is unknown, or a code was issued moments ago. The CALLER answers 200 either way. */
  | { issued: false; reason: 'unknown_user' | 'too_soon' };

/**
 * Issue a reset code. Returns the PLAINTEXT code for the caller to mail; only its hash is
 * stored. The caller must not log it, must not return it in an HTTP response, and must answer
 * the same 200 whether or not one was issued.
 */
export async function requestPasswordReset(
  db: Db, clock: Clock, email: string,
): Promise<ResetRequest> {
  const at = clock.now();
  return db.withSystem(async (tx) => {
    const user = await findUserByEmail(tx, email);
    if (!user || user.status !== 'active') return { issued: false, reason: 'unknown_user' };

    const recent = await tx.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM password_reset_codes
        WHERE user_id = $1 AND used_at IS NULL AND created_at > $2`,
      [user.id, new Date(at.getTime() - RESET_REQUEST_MIN_INTERVAL_SECONDS * 1000)]);
    if (Number(recent.rows[0]?.n ?? '0') > 0) return { issued: false, reason: 'too_soon' };

    // Requesting a new code retires every older one, so the guessable space is always exactly
    // one code wide rather than "every code issued in the last ten minutes".
    await tx.query(
      `UPDATE password_reset_codes SET used_at = $2 WHERE user_id = $1 AND used_at IS NULL`,
      [user.id, at]);

    const code = mintCode();
    await tx.query(
      `INSERT INTO password_reset_codes (user_id, code_hash, expires_at) VALUES ($1,$2,$3)`,
      [user.id, codeHash(code), new Date(at.getTime() + CODE_TTL_MINUTES * 60_000)]);
    await audit(tx, {
      tenantId: null, action: 'auth.reset_requested', decision: 'accepted', actorType: 'user',
      actorUserId: user.id, actorEmail: user.email, detail: {},
    });

    return { issued: true, userId: user.id, email: user.email, displayName: user.displayName, code };
  });
}

export type ResetResult =
  | { ok: true; userId: string; sessionsRevoked: number }
  | { ok: false; reason: 'invalid_code' | 'weak_password' };

export async function confirmPasswordReset(
  db: Db, clock: Clock, input: { email: string; code: string; newPassword: string },
): Promise<ResetResult> {
  const at = clock.now();
  if (input.newPassword.length < MIN_PASSWORD_LENGTH) return { ok: false, reason: 'weak_password' };
  if (!isCodeShaped(input.code)) return { ok: false, reason: 'invalid_code' };

  // Hashing outside the transaction: argon2id is ~100 ms of CPU by design and holding a database
  // connection across it would let a burst of resets exhaust the pool.
  const newHash = await hashPassword(input.newPassword);
  const given = codeHash(input.code);

  return db.withSystem(async (tx) => {
    const user = await findUserByEmail(tx, input.email);
    if (!user) return { ok: false, reason: 'invalid_code' };

    const r = await tx.query<{ id: string; code_hash: string; attempts: number }>(
      `SELECT id, code_hash, attempts FROM password_reset_codes
        WHERE user_id = $1 AND used_at IS NULL AND expires_at > $2
        ORDER BY created_at DESC LIMIT 1`,
      [user.id, at]);
    const row = r.rows[0];
    if (!row) return { ok: false, reason: 'invalid_code' };

    if (row.attempts >= MAX_CODE_ATTEMPTS) {
      // Burn it rather than leaving a code that can be ground down by a slower script.
      await tx.query(`UPDATE password_reset_codes SET used_at = $2 WHERE id = $1`, [row.id, at]);
      return { ok: false, reason: 'invalid_code' };
    }

    if (!digestsMatch(given, row.code_hash)) {
      await tx.query(`UPDATE password_reset_codes SET attempts = attempts + 1 WHERE id = $1`, [row.id]);
      await audit(tx, {
        tenantId: null, action: 'auth.reset_failed', decision: 'denied', actorType: 'user',
        actorUserId: user.id, actorEmail: user.email, detail: { attempts: row.attempts + 1 },
      });
      return { ok: false, reason: 'invalid_code' };
    }

    await tx.query(`UPDATE password_reset_codes SET used_at = $2 WHERE id = $1`, [row.id, at]);
    await tx.query(
      `UPDATE users SET password_hash = $2, failed_login_count = 0, locked_until = NULL WHERE id = $1`,
      [user.id, newHash]);
    // A reset is what an owner does when they fear a compromise. Leaving the other party's
    // cookie alive would make the reset cosmetic.
    const sessionsRevoked = await revokeAllSessions(tx, user.id, at);
    await audit(tx, {
      tenantId: null, action: 'auth.reset_completed', decision: 'accepted', actorType: 'user',
      actorUserId: user.id, actorEmail: user.email, detail: { sessionsRevoked },
    });

    return { ok: true, userId: user.id, sessionsRevoked };
  });
}

/**
 * Provisioning helper: create the owner account for a tenant. Used by the dev seed and by tests.
 *
 * ONE pool, `swenlly_system` (RT4-05, fix round 7B — previously two): `users` is a GLOBAL table
 * only `swenlly_system` may write, and `tenant_members` used to be written via `withTenant()`
 * because `swenlly_app` held INSERT on it. `swenlly_app`'s INSERT is now revoked (`rls.sql`)
 * pending an actual invite route, and `tenant_isolation`'s WITH CHECK for the ones that remain
 * requires the ACTING USER to already be an owner of the target tenant — which the very first
 * membership row for a brand-new tenant, by definition, cannot satisfy (there is no owner yet to
 * satisfy it against). `swenlly_system`'s `system_access` policy (DUAL-class, USING/WITH CHECK
 * true) has no such requirement, matching how tenant creation itself already runs on this pool —
 * provisioning is a PLATFORM operation, not a tenant one, same reasoning `rls.sql`'s own comment
 * gives for `tenants`/`storage_accounts`.
 */
export async function createOwnerUser(
  db: Db, input: { tenantId: string; email: string; displayName: string; password: string },
): Promise<string> {
  const passwordHash = await hashPassword(input.password);
  return db.withSystem(async (tx) => {
    const r = await tx.query<{ id: string }>(
      `INSERT INTO users (email, password_hash, display_name) VALUES ($1::citext,$2,$3)
       ON CONFLICT (email) DO UPDATE SET password_hash = excluded.password_hash
       RETURNING id`,
      [input.email, passwordHash, input.displayName]);
    const userId = r.rows[0]!.id;
    await tx.query(
      `INSERT INTO tenant_members (tenant_id, user_id, role) VALUES ($1,$2,'owner')
       ON CONFLICT DO NOTHING`, [input.tenantId, userId]);
    return userId;
  });
}
