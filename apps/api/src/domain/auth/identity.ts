/**
 * apps/api/src/domain/auth/identity.ts — who is signed in, and which tenant that means.
 *
 * Everything here runs on the SYSTEM pool, and that is a structural fact rather than a
 * convenience: `users`, `sessions` and `password_reset_codes` carry no `tenant_id` at all
 * (data model §2, GLOBAL class), because identity is resolved BEFORE a tenant is known. The
 * tenant link is `tenant_members`, which is dual-scope, so the system role can read it.
 *
 * The direction of the resolution is the security property:
 *
 *     cookie ──▶ sessions ──▶ users ──▶ tenant_members ──▶ tenant_id ──▶ withTenant(...)
 *
 * A tenant id NEVER comes from a request body, a query string, a path parameter or a header. It
 * is derived from the session and nothing else, which is what makes AC-D2's cross-tenant probe a
 * 404 rather than a policy question — there is no code path that could carry B's id into A's
 * transaction (architecture §5, "AC-B1 specifically": tenant comes from the session, never the
 * payload).
 */
import type { Db, Tx } from '../../db/pool.ts';

export type AuthUser = {
  id: string;
  email: string;
  displayName: string;
  status: 'active' | 'disabled';
};

export type AuthPrincipal = {
  user: AuthUser;
  tenantId: string;
  tenantSlug: string;
  role: 'owner' | 'member';
  /** The raw session id's hash — the `sessions` primary key. Never leaves the server. */
  sessionKey: string;
};

type UserRow = { id: string; email: string; display_name: string; status: string };

const toUser = (r: UserRow): AuthUser => ({
  id: r.id, email: r.email, displayName: r.display_name, status: r.status as AuthUser['status'],
});

export async function findUserByEmail(tx: Tx, email: string): Promise<
  (AuthUser & { passwordHash: string; failedLoginCount: number; lockedUntil: Date | null }) | null
> {
  const r = await tx.query<UserRow & {
    password_hash: string; failed_login_count: number; locked_until: Date | null;
  }>(
    `SELECT id, email::text AS email, display_name, status::text AS status,
            password_hash, failed_login_count, locked_until
       FROM users WHERE email = $1::citext`,
    [email.trim()],
  );
  const row = r.rows[0];
  if (!row) return null;
  return {
    ...toUser(row),
    passwordHash: row.password_hash,
    failedLoginCount: row.failed_login_count,
    lockedUntil: row.locked_until,
  };
}

/**
 * The tenant this user administers. One `users` row ↔ one tenant for the MVP (architecture
 * §7.1); the join table exists so seats are additive. If a user is somehow a member of two
 * tenants, the OLDEST membership wins deterministically rather than whichever row the planner
 * returned first — a non-deterministic tenant for a signed-in user is the worst possible bug in
 * this product.
 */
export async function findMembership(
  tx: Tx, userId: string,
): Promise<{ tenantId: string; tenantSlug: string; role: 'owner' | 'member' } | null> {
  const r = await tx.query<{ tenant_id: string; slug: string; role: string }>(
    `SELECT m.tenant_id, t.slug::text AS slug, m.role::text AS role
       FROM tenant_members m
       JOIN tenants t ON t.id = m.tenant_id
      WHERE m.user_id = $1 AND t.status = 'active'
      ORDER BY m.created_at, m.tenant_id
      LIMIT 1`,
    [userId],
  );
  const row = r.rows[0];
  return row ? { tenantId: row.tenant_id, tenantSlug: row.slug, role: row.role as 'owner' | 'member' } : null;
}

export type SessionPolicy = {
  /** Sliding window, refreshed on use. Architecture §7.1: 14 days. */
  slidingDays: number;
  /** Hard cap from creation, never extended. Architecture §7.1: 90 days. */
  absoluteDays: number;
};

export const DEFAULT_SESSION_POLICY: SessionPolicy = { slidingDays: 14, absoluteDays: 90 };

const days = (n: number) => n * 86_400_000;

export async function createSession(
  tx: Tx,
  input: { sessionKey: string; userId: string; at: Date; ip?: string | null; userAgent?: string | null },
  policy: SessionPolicy = DEFAULT_SESSION_POLICY,
): Promise<void> {
  await tx.query(
    `INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, absolute_expires_at, ip, user_agent)
     VALUES ($1,$2,$3,$3,$4,$5,$6,$7)`,
    [
      input.sessionKey, input.userId, input.at,
      new Date(input.at.getTime() + days(policy.slidingDays)),
      new Date(input.at.getTime() + days(policy.absoluteDays)),
      input.ip ?? null, (input.userAgent ?? null)?.slice(0, 400) ?? null,
    ],
  );
}

/**
 * Resolve a session key to a principal, sliding its expiry forward.
 *
 * Two expiries, both checked in SQL so a clock-skewed application server cannot extend a session
 * the database considers dead: `expires_at` is the sliding window and `absolute_expires_at` is
 * the cap the slide may never cross. A revoked row is gone from the result by `revoked_at IS
 * NULL`, which is what makes "sign out everywhere" instant rather than eventual.
 */
export async function resolveSession(
  db: Db, key: string, at: Date, policy: SessionPolicy = DEFAULT_SESSION_POLICY,
): Promise<AuthPrincipal | null> {
  return db.withSystem(async (tx) => {
    const slid = new Date(at.getTime() + days(policy.slidingDays));
    const r = await tx.query<UserRow>(
      `UPDATE sessions s
          SET last_seen_at = $2,
              -- never past the absolute cap, and never backwards on a concurrent request
              expires_at = LEAST(GREATEST(s.expires_at, $3::timestamptz), s.absolute_expires_at)
         FROM users u
        WHERE s.id = $1
          AND s.user_id = u.id
          AND s.revoked_at IS NULL
          AND s.expires_at > $2
          AND s.absolute_expires_at > $2
          AND u.status = 'active'
        RETURNING u.id, u.email::text AS email, u.display_name, u.status::text AS status`,
      [key, at, slid],
    );
    const row = r.rows[0];
    if (!row) return null;

    const membership = await findMembership(tx, row.id);
    // A signed-in user with no active tenant is authenticated but has nothing to be shown. It is
    // not an error state to paper over: every dashboard read is tenant-scoped, so without a
    // tenant there is no query to run.
    if (!membership) return null;

    return {
      user: toUser(row),
      tenantId: membership.tenantId,
      tenantSlug: membership.tenantSlug,
      role: membership.role,
      sessionKey: key,
    };
  });
}

export async function revokeSession(db: Db, key: string, at: Date): Promise<void> {
  await db.withSystem((tx) => tx.query(
    `UPDATE sessions SET revoked_at = $2 WHERE id = $1 AND revoked_at IS NULL`, [key, at]));
}

/** "Sign out everywhere", and what a password change must do. */
export async function revokeAllSessions(tx: Tx, userId: string, at: Date): Promise<number> {
  const r = await tx.query(
    `UPDATE sessions SET revoked_at = $2 WHERE user_id = $1 AND revoked_at IS NULL`, [userId, at]);
  return r.rowCount ?? 0;
}
