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
  /** As stored: a value this release does not know reaches nothing (`http/editorAccess.ts`). */
  role: string;
  /** An editor's areas; `null` = no limit. */
  areas: readonly string[] | null;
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

export type Membership = { tenantId: string; tenantSlug: string; role: string; areas: readonly string[] | null };
type MembershipRow = { tenant_id: string; slug: string; role: string; areas: string[] | null };
const toMembership = (r: MembershipRow): Membership => ({ tenantId: r.tenant_id, tenantSlug: r.slug, role: r.role, areas: r.areas });

/**
 * Where a person who has just signed in lands: the business of their latest session if they still belong to it, else their
 * oldest membership. Deterministic; the header names the business and offers the others (`/api/businesses`).
 */
export async function findMembership(tx: Tx, userId: string): Promise<Membership | null> {
  const r = await tx.query<MembershipRow>(
    `SELECT m.tenant_id, t.slug::text AS slug, m.role::text AS role, m.areas
       FROM tenant_members m
       JOIN tenants t ON t.id = m.tenant_id
      WHERE m.user_id = $1 AND t.status = 'active'
      ORDER BY m.tenant_id IS NOT DISTINCT FROM (SELECT s.active_tenant_id FROM sessions s
                 WHERE s.user_id = $1 AND s.active_tenant_id IS NOT NULL ORDER BY s.last_seen_at DESC, s.id LIMIT 1) DESC,
               m.created_at, m.tenant_id
      LIMIT 1`,
    [userId],
  );
  return r.rows[0] ? toMembership(r.rows[0]) : null;
}

/** The one question every request asks: does this person belong to this business now? */
export async function membershipIn(tx: Tx, userId: string, tenantId: string): Promise<Membership | null> {
  const r = await tx.query<MembershipRow>(
    `SELECT m.tenant_id, t.slug::text AS slug, m.role::text AS role, m.areas
       FROM tenant_members m JOIN tenants t ON t.id = m.tenant_id
      WHERE m.user_id = $1 AND m.tenant_id = $2 AND t.status = 'active'`, [userId, tenantId]);
  return r.rows[0] ? toMembership(r.rows[0]) : null;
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
  input: { sessionKey: string; userId: string; tenantId: string; at: Date; ip?: string | null; userAgent?: string | null },
  policy: SessionPolicy = DEFAULT_SESSION_POLICY,
): Promise<void> {
  await tx.query(
    `INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, absolute_expires_at, ip, user_agent, active_tenant_id)
     VALUES ($1,$2,$3,$3,$4,$5,$6,$7,$8)`,
    [
      input.sessionKey, input.userId, input.at,
      new Date(input.at.getTime() + days(policy.slidingDays)),
      new Date(input.at.getTime() + days(policy.absoluteDays)),
      input.ip ?? null, (input.userAgent ?? null)?.slice(0, 400) ?? null, input.tenantId,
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
    const r = await tx.query<UserRow & { active_tenant_id: string | null }>(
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
        RETURNING u.id, u.email::text AS email, u.display_name, u.status::text AS status, s.active_tenant_id`,
      [key, at, slid],
    );
    const row = r.rows[0];
    if (!row) return null;

    // The session names the business and this request proves the person still belongs to it. A person who was removed is signed
    // out, never moved to another business of theirs without being told: the next click would land in the wrong place.
    let membership = row.active_tenant_id === null ? null : await membershipIn(tx, row.id, row.active_tenant_id);
    if (row.active_tenant_id === null) {   // a session from before 0380: pinned once
      membership = await findMembership(tx, row.id);
      if (membership) await tx.query(`UPDATE sessions SET active_tenant_id = $2 WHERE id = $1 AND active_tenant_id IS NULL`, [key, membership.tenantId]);
    }
    if (!membership) return null;

    return {
      user: toUser(row),
      tenantId: membership.tenantId,
      tenantSlug: membership.tenantSlug,
      role: membership.role,
      areas: membership.areas,
      sessionKey: key,
    };
  });
}

export async function revokeSession(db: Db, key: string, at: Date): Promise<void> {
  await db.withSystem((tx) => tx.query(
    `UPDATE sessions SET revoked_at = $2 WHERE id = $1 AND revoked_at IS NULL`, [key, at]));
}

/** Move this session to another business of the same person. `null` when they do not belong to it (and nothing changes). */
export async function switchBusiness(tx: Tx, input: { sessionKey: string; userId: string; tenantId: string }): Promise<Membership | null> {
  const to = await membershipIn(tx, input.userId, input.tenantId);
  if (!to) return null;
  const r = await tx.query(`UPDATE sessions SET active_tenant_id = $3 WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL`, [input.sessionKey, input.userId, to.tenantId]);
  return (r.rowCount ?? 0) > 0 ? to : null;
}

/** "Sign out everywhere", and what a password change must do. */
export async function revokeAllSessions(tx: Tx, userId: string, at: Date): Promise<number> {
  const r = await tx.query(
    `UPDATE sessions SET revoked_at = $2 WHERE user_id = $1 AND revoked_at IS NULL`, [userId, at]);
  return r.rowCount ?? 0;
}
