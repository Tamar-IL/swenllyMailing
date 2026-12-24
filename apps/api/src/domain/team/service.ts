/**
 * apps/api/src/domain/team/service.ts — the people who may work in a business, and how they get in.
 *
 * Every write runs on the SYSTEM pool with the tenant id taken from the session (never from a request), under a lock on the
 * business row. `swenlly_app` holds no write on `tenant_members` or `team_invites` (rls.sql), so nothing a tenant-bound query
 * does can add an owner or read an invitation's code.
 *
 *  - The invitation code is shown once, in the mail. Only its hash is stored; a resend retires the older code.
 *  - An owner who invites an address that already has an account here is told exactly what they are told for any other
 *    address. A person who does not hold a valid code learns nothing at all: one refusal, whatever was wrong.
 *  - Accepting with an existing account is a sign-in, so it runs inside `login()` with its attempt limit. An existing
 *    account's password is never set from here.
 *  - The last owner can be neither removed nor turned into an editor. The lock makes two owners who remove each other at the
 *    same moment take turns, and the second is refused.
 *  - Removing a person ends their sessions in this business, and any other session is checked on its next request anyway.
 */
import type { Db, Tx } from '../../db/pool.ts';
import type { Clock } from '../../lib/clock.ts';
import type { Queue } from '../../jobs/queue.ts';
import { digestsMatch, hashPassword, mintInviteCode, mintSessionId, MIN_PASSWORD_LENGTH, normalizeInviteCode, sessionKey, sha256Hex } from '../../lib/secrets.ts';
import { audit } from '../audit/log.ts';
import { cleanLabel } from '../automations/name.ts';
import { createSession } from '../auth/identity.ts';
import { login, type LoginInput } from '../auth/login.ts';
import type { SendDashboardMailPayload } from '../mail/dashboardMail.ts';

export const INVITE_TTL_DAYS = 7;
export const RESEND_MIN_INTERVAL_SECONDS = 60;
export const MAX_SENDS_PER_INVITE = 5;
/** Mails this business may cause to addresses it typed, per day. */
export const INVITE_MAILS_PER_DAY = 20;
/** Members and open invitations together. A sanity limit, not a plan limit. */
export const MAX_TEAM = 25;

export type Role = 'owner' | 'member';
export const isRole = (v: unknown): v is Role => v === 'owner' || v === 'member';

export type TeamRefusal =
  | 'already_member' | 'already_invited' | 'team_full' | 'too_many_invites' | 'too_soon' | 'too_many_sends'
  | 'not_found' | 'last_owner' | 'owner_only';
export class TeamError extends Error {
  constructor(readonly code: TeamRefusal, readonly detail: Record<string, unknown> = {}) { super(code); }
}

export type TeamMember = { userId: string; email: string; displayName: string; role: Role; joinedAt: string; you: boolean };
export type TeamInvite = { id: string; email: string; role: Role; invitedBy: string | null; lastSentAt: string; expiresAt: string; expired: boolean };

/** Read inside the tenant's own transaction: RLS decides which people and which invitations exist. */
export async function readTeam(tx: Tx, input: { tenantId: string; userId: string; at: Date }): Promise<{ members: TeamMember[]; invites: TeamInvite[] }> {
  const m = await tx.query<{ user_id: string; email: string; display_name: string; role: Role; created_at: Date }>(
    `SELECT m.user_id, u.email::text AS email, u.display_name, m.role::text AS role, m.created_at
       FROM tenant_members m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = $1 ORDER BY m.role, m.created_at, m.user_id`, [input.tenantId]);
  const i = await tx.query<{ id: string; email: string; role: Role; by: string | null; last_sent_at: Date; expires_at: Date }>(
    `SELECT i.id, i.email::text AS email, i.role::text AS role, u.display_name AS by, i.last_sent_at, i.expires_at
       FROM team_invites i LEFT JOIN users u ON u.id = i.invited_by
      WHERE i.tenant_id = $1 AND i.accepted_at IS NULL AND i.cancelled_at IS NULL ORDER BY i.created_at DESC, i.id`, [input.tenantId]);
  return {
    members: m.rows.map((r) => ({ userId: r.user_id, email: r.email, displayName: r.display_name, role: r.role, joinedAt: r.created_at.toISOString(), you: r.user_id === input.userId })),
    invites: i.rows.map((r) => ({ id: r.id, email: r.email, role: r.role, invitedBy: r.by, lastSentAt: r.last_sent_at.toISOString(),
      expiresAt: r.expires_at.toISOString(), expired: r.expires_at <= input.at })),
  };
}

type Actor = { tenantId: string; userId: string };
const DAY = 86_400_000;

/** One change to a business's team at a time, by somebody who is still an owner of it at this moment. */
async function locked<T>(db: Db, actor: Actor, fn: (tx: Tx, businessName: string) => Promise<T>): Promise<T> {
  return db.withSystem(async (tx) => {
    const t = await tx.query<{ display_name: string }>(`SELECT display_name FROM tenants WHERE id = $1 AND status = 'active' FOR NO KEY UPDATE`, [actor.tenantId]);
    const me = await tx.query(`SELECT 1 FROM tenant_members WHERE tenant_id = $1 AND user_id = $2 AND role = 'owner'`, [actor.tenantId, actor.userId]);
    if (!t.rows[0] || (me.rowCount ?? 0) === 0) throw new TeamError('owner_only');
    return fn(tx, t.rows[0].display_name);
  });
}

const record = (tx: Tx, a: { tenantId: string; userId: string | null; at: Date }, action: 'team.invited' | 'team.invite_resent' | 'team.invite_cancelled' | 'team.joined' | 'team.role_changed' | 'team.removed', subjectId: string, detail: Record<string, unknown>) =>
  audit(tx, { tenantId: a.tenantId, action, decision: 'accepted', actorType: 'user', actorUserId: a.userId, subjectType: 'team', subjectId, at: a.at, detail });

async function mailInvite(tx: Tx, queue: Queue, p: { to: string; code: string; tenantName: string; role: Role; at: Date; expiresAt: Date }): Promise<void> {
  const payload: SendDashboardMailPayload = { templateId: 'team_invite_code', to: p.to, at: p.at.toISOString(), code: p.code, tenantName: p.tenantName, role: p.role, until: p.expiresAt.toISOString() };
  // No tenant id on the job: `jobs` is readable by the tenant-bound role, and this payload holds a live code until it is sent.
  await queue.enqueue(tx, { kind: 'send_dashboard_mail', payload, maxAttempts: 3 });
}

/** Tell every owner except the one who did it. Who can get into a business is never a notice they can switch off. */
async function tellOwners(tx: Tx, queue: Queue, p: { tenantId: string; tenantName: string; except: string | null; event: 'joined' | 'removed' | 'now_owner' | 'now_editor'; who: string; at: Date }): Promise<void> {
  const owners = await tx.query<{ email: string }>(
    `SELECT u.email::text AS email FROM tenant_members m JOIN users u ON u.id = m.user_id
      WHERE m.tenant_id = $1 AND m.role = 'owner' AND u.status = 'active' AND m.user_id IS DISTINCT FROM $2`, [p.tenantId, p.except]);
  for (const o of owners.rows) {
    const payload: SendDashboardMailPayload = { templateId: 'team_changed_notice', to: o.email, at: p.at.toISOString(), tenantId: p.tenantId, tenantName: p.tenantName, reason: p.event, who: p.who };
    await queue.enqueue(tx, { kind: 'send_dashboard_mail', tenantId: p.tenantId, payload, maxAttempts: 3 });
  }
}

async function roomForMail(tx: Tx, tenantId: string, at: Date): Promise<void> {
  const r = await tx.query<{ n: string }>(
    `SELECT coalesce(sum(send_count), 0)::text AS n FROM team_invites WHERE tenant_id = $1 AND last_sent_at > $2`, [tenantId, new Date(at.getTime() - DAY)]);
  if (Number(r.rows[0]!.n) >= INVITE_MAILS_PER_DAY) throw new TeamError('too_many_invites', { max: INVITE_MAILS_PER_DAY });
}

export async function invite(db: Db, queue: Queue, clock: Clock, actor: Actor, input: { email: string; role: Role }): Promise<{ id: string }> {
  const at = clock.now(); const code = mintInviteCode(); const expiresAt = new Date(at.getTime() + INVITE_TTL_DAYS * DAY);
  return locked(db, actor, async (tx, tenantName) => {
    const member = await tx.query(`SELECT 1 FROM tenant_members m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = $1 AND u.email = $2::citext`, [actor.tenantId, input.email]);
    if ((member.rowCount ?? 0) > 0) throw new TeamError('already_member');
    // One that ran out makes room for a new one; one that is still good is resent, not doubled.
    await tx.query(`UPDATE team_invites SET cancelled_at = $3 WHERE tenant_id = $1 AND email = $2::citext AND accepted_at IS NULL AND cancelled_at IS NULL AND expires_at <= $3`, [actor.tenantId, input.email, at]);
    const open = await tx.query(`SELECT 1 FROM team_invites WHERE tenant_id = $1 AND email = $2::citext AND accepted_at IS NULL AND cancelled_at IS NULL`, [actor.tenantId, input.email]);
    if ((open.rowCount ?? 0) > 0) throw new TeamError('already_invited');
    const size = await tx.query<{ n: string }>(
      `SELECT ((SELECT count(*) FROM tenant_members WHERE tenant_id = $1)
             + (SELECT count(*) FROM team_invites WHERE tenant_id = $1 AND accepted_at IS NULL AND cancelled_at IS NULL AND expires_at > $2))::text AS n`, [actor.tenantId, at]);
    if (Number(size.rows[0]!.n) >= MAX_TEAM) throw new TeamError('team_full', { max: MAX_TEAM });
    await roomForMail(tx, actor.tenantId, at);
    const r = await tx.query<{ id: string }>(
      `INSERT INTO team_invites (tenant_id, email, role, code_hash, invited_by, created_at, last_sent_at, expires_at)
       VALUES ($1,$2::citext,$3::tenant_role,$4,$5,$6,$6,$7) RETURNING id`,
      [actor.tenantId, input.email, input.role, sha256Hex(normalizeInviteCode(code)), actor.userId, at, expiresAt]);
    const id = r.rows[0]!.id;
    await mailInvite(tx, queue, { to: input.email, code, tenantName, role: input.role, at, expiresAt });
    await record(tx, { ...actor, at }, 'team.invited', id, { role: input.role });
    return { id };
  });
}

const openInvite = async (tx: Tx, tenantId: string, id: string) => (await tx.query<{ email: string; role: Role; last_sent_at: Date; send_count: number }>(
  `SELECT email::text AS email, role::text AS role, last_sent_at, send_count FROM team_invites
    WHERE tenant_id = $1 AND id = $2 AND accepted_at IS NULL AND cancelled_at IS NULL FOR UPDATE`, [tenantId, id])).rows[0] ?? null;

export async function resendInvite(db: Db, queue: Queue, clock: Clock, actor: Actor, id: string): Promise<void> {
  const at = clock.now(); const code = mintInviteCode(); const expiresAt = new Date(at.getTime() + INVITE_TTL_DAYS * DAY);
  await locked(db, actor, async (tx, tenantName) => {
    const i = await openInvite(tx, actor.tenantId, id);
    if (!i) throw new TeamError('not_found');
    const waited = Math.floor((at.getTime() - i.last_sent_at.getTime()) / 1000);
    if (waited < RESEND_MIN_INTERVAL_SECONDS) throw new TeamError('too_soon', { retryAfterSeconds: RESEND_MIN_INTERVAL_SECONDS - Math.max(0, waited) });
    if (i.send_count >= MAX_SENDS_PER_INVITE) throw new TeamError('too_many_sends', { max: MAX_SENDS_PER_INVITE });
    await roomForMail(tx, actor.tenantId, at);
    await tx.query(`UPDATE team_invites SET code_hash = $3, last_sent_at = $4, send_count = send_count + 1, expires_at = $5 WHERE tenant_id = $1 AND id = $2`,
      [actor.tenantId, id, sha256Hex(normalizeInviteCode(code)), at, expiresAt]);
    await mailInvite(tx, queue, { to: i.email, code, tenantName, role: i.role, at, expiresAt });
    await record(tx, { ...actor, at }, 'team.invite_resent', id, {});
  });
}

export async function cancelInvite(db: Db, clock: Clock, actor: Actor, id: string): Promise<void> {
  const at = clock.now();
  await locked(db, actor, async (tx) => {
    if (!(await openInvite(tx, actor.tenantId, id))) throw new TeamError('not_found');
    await tx.query(`UPDATE team_invites SET cancelled_at = $3 WHERE tenant_id = $1 AND id = $2`, [actor.tenantId, id, at]);
    await record(tx, { ...actor, at }, 'team.invite_cancelled', id, {});
  });
}

const memberRow = async (tx: Tx, tenantId: string, userId: string) => (await tx.query<{ role: Role; display_name: string; email: string }>(
  `SELECT m.role::text AS role, u.display_name, u.email::text AS email FROM tenant_members m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = $1 AND m.user_id = $2`, [tenantId, userId])).rows[0] ?? null;

/** Somebody else who can still sign in and run this business. A disabled account does not count. */
async function anotherOwner(tx: Tx, tenantId: string, userId: string): Promise<boolean> {
  const r = await tx.query(
    `SELECT 1 FROM tenant_members m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = $1 AND m.user_id <> $2 AND m.role = 'owner' AND u.status = 'active' LIMIT 1`, [tenantId, userId]);
  return (r.rowCount ?? 0) > 0;
}

/** Invitations somebody sent end with their authority to send them; otherwise a removed owner could leave a door open. */
const cancelInvitesOf = (tx: Tx, tenantId: string, userId: string, at: Date) => tx.query(
  `UPDATE team_invites SET cancelled_at = $3 WHERE tenant_id = $1 AND invited_by = $2 AND accepted_at IS NULL AND cancelled_at IS NULL`, [tenantId, userId, at]);

export async function changeRole(db: Db, queue: Queue, clock: Clock, actor: Actor, userId: string, role: Role): Promise<void> {
  const at = clock.now();
  await locked(db, actor, async (tx, tenantName) => {
    const m = await memberRow(tx, actor.tenantId, userId);
    if (!m) throw new TeamError('not_found');
    if (m.role === role) return;
    if (role === 'member') {
      if (!(await anotherOwner(tx, actor.tenantId, userId))) throw new TeamError('last_owner');
      await cancelInvitesOf(tx, actor.tenantId, userId, at);
    }
    await tx.query(`UPDATE tenant_members SET role = $3::tenant_role WHERE tenant_id = $1 AND user_id = $2`, [actor.tenantId, userId, role]);
    await record(tx, { ...actor, at }, 'team.role_changed', userId, { from: m.role, to: role });
    await tellOwners(tx, queue, { tenantId: actor.tenantId, tenantName, except: actor.userId, event: role === 'owner' ? 'now_owner' : 'now_editor', who: m.display_name, at });
  });
}

/** `stillReplyAddress`: replies and notices still go to the mailbox of the person who just left. The screen says so. */
export async function removeMember(db: Db, queue: Queue, clock: Clock, actor: Actor, userId: string): Promise<{ sessionsEnded: number; stillReplyAddress: boolean }> {
  const at = clock.now();
  return locked(db, actor, async (tx, tenantName) => {
    const m = await memberRow(tx, actor.tenantId, userId);
    if (!m) throw new TeamError('not_found');
    if (m.role === 'owner' && !(await anotherOwner(tx, actor.tenantId, userId))) throw new TeamError('last_owner');
    await cancelInvitesOf(tx, actor.tenantId, userId, at);
    await tx.query(`DELETE FROM tenant_members WHERE tenant_id = $1 AND user_id = $2`, [actor.tenantId, userId]);
    const s = await tx.query(`UPDATE sessions SET revoked_at = $3 WHERE user_id = $2 AND active_tenant_id = $1 AND revoked_at IS NULL`, [actor.tenantId, userId, at]);
    const reply = await tx.query(`SELECT 1 FROM tenants WHERE id = $1 AND owner_email = $2::citext`, [actor.tenantId, m.email]);
    await record(tx, { ...actor, at }, 'team.removed', userId, { role: m.role, sessionsEnded: s.rowCount ?? 0 });
    await tellOwners(tx, queue, { tenantId: actor.tenantId, tenantName, except: actor.userId, event: 'removed', who: m.display_name, at });
    return { sessionsEnded: s.rowCount ?? 0, stillReplyAddress: (reply.rowCount ?? 0) > 0 };
  });
}

// ---- the invited person ------------------------------------------------------------------------

type Usable = { id: string; tenantId: string; tenantName: string; role: Role };

/** The open invitation this address and this code name, locked, or null. One null for every way it can be wrong. */
async function usable(tx: Tx, input: { email: string; code: string; at: Date }): Promise<Usable | null> {
  const given = sha256Hex(normalizeInviteCode(input.code));
  const r = await tx.query<{ id: string; tenant_id: string; display_name: string; role: Role; code_hash: string }>(
    `SELECT i.id, i.tenant_id, t.display_name, i.role::text AS role, i.code_hash FROM team_invites i JOIN tenants t ON t.id = i.tenant_id
      WHERE i.email = $1::citext AND i.accepted_at IS NULL AND i.cancelled_at IS NULL AND i.expires_at > $2 AND t.status = 'active'
      ORDER BY i.id FOR UPDATE OF i`, [input.email, input.at]);
  const row = r.rows.find((x) => digestsMatch(given, x.code_hash));
  return row ? { id: row.id, tenantId: row.tenant_id, tenantName: row.display_name, role: row.role } : null;
}

/** Uses the invitation up and creates the membership, on the caller's transaction. */
async function consume(tx: Tx, queue: Queue, i: Usable, user: { id: string; displayName: string }, at: Date): Promise<void> {
  await tx.query(`UPDATE team_invites SET accepted_at = $2, accepted_by = $3 WHERE id = $1`, [i.id, at, user.id]);
  await tx.query(`INSERT INTO tenant_members (tenant_id, user_id, role, created_at) VALUES ($1,$2,$3::tenant_role,$4) ON CONFLICT DO NOTHING`, [i.tenantId, user.id, i.role, at]);
  await record(tx, { tenantId: i.tenantId, userId: user.id, at }, 'team.joined', user.id, { role: i.role, inviteId: i.id });
  await tellOwners(tx, queue, { tenantId: i.tenantId, tenantName: i.tenantName, except: user.id, event: 'joined', who: user.displayName, at });
}

/** What the acceptance screen shows. Only somebody who read the invited mailbox gets past `null`. */
export async function checkInvite(db: Db, clock: Clock, input: { email: string; code: string }): Promise<{ businessName: string; role: Role; hasAccount: boolean } | null> {
  return db.withSystem(async (tx) => {
    const i = await usable(tx, { ...input, at: clock.now() });
    if (!i) return null;
    const u = await tx.query(`SELECT 1 FROM users WHERE email = $1::citext`, [input.email]);
    return { businessName: i.tenantName, role: i.role, hasAccount: (u.rowCount ?? 0) > 0 };
  });
}

export type AcceptResult =
  | { ok: true; sessionId: string; tenantId: string }
  | { ok: false; reason: 'invalid_code' | 'weak_password' | 'name_required' | 'invalid_credentials' };

export async function acceptInvite(
  db: Db, queue: Queue, clock: Clock, input: LoginInput & { code: string; displayName: unknown },
): Promise<AcceptResult> {
  const known = await checkInvite(db, clock, input);
  if (!known) return { ok: false, reason: 'invalid_code' };
  const at = clock.now();

  if (known.hasAccount) {
    const r = await login(db, clock, input, async (tx, user) => {
      const i = await usable(tx, { ...input, at });
      if (!i) return null;
      await consume(tx, queue, i, user, at);
      return i.tenantId;
    });
    if (r.ok) return { ok: true, sessionId: r.sessionId, tenantId: r.tenantId };
    return { ok: false, reason: r.reason === 'no_tenant' ? 'invalid_code' : 'invalid_credentials' };
  }

  const displayName = cleanLabel(input.displayName);
  if (displayName === null) return { ok: false, reason: 'name_required' };
  if (input.password.length < MIN_PASSWORD_LENGTH) return { ok: false, reason: 'weak_password' };
  const passwordHash = await hashPassword(input.password);   // slow by design: before the transaction
  return db.withSystem(async (tx): Promise<AcceptResult> => {
    const i = await usable(tx, { ...input, at });
    if (!i) return { ok: false, reason: 'invalid_code' };
    // DO NOTHING, never DO UPDATE: if the account appeared meanwhile, its password is not ours to set.
    const u = await tx.query<{ id: string }>(
      `INSERT INTO users (email, password_hash, display_name, last_login_at) VALUES ($1::citext,$2,$3,$4) ON CONFLICT (email) DO NOTHING RETURNING id`,
      [input.email.trim(), passwordHash, displayName, at]);
    if (!u.rows[0]) return { ok: false, reason: 'invalid_credentials' };
    const userId = u.rows[0].id;
    await consume(tx, queue, i, { id: userId, displayName }, at);
    const sessionId = mintSessionId();
    await createSession(tx, { sessionKey: sessionKey(sessionId), userId, tenantId: i.tenantId, at, ip: input.ip ?? null, userAgent: input.userAgent ?? null });
    await audit(tx, { tenantId: i.tenantId, action: 'auth.login', decision: 'accepted', actorType: 'user', actorUserId: userId, actorEmail: input.email.trim(), detail: { via: 'invite' } });
    return { ok: true, sessionId, tenantId: i.tenantId };
  });
}

/** A signed-in person adds a business. The address is their own login, so somebody else's code does nothing for them. */
export async function joinBusiness(db: Db, queue: Queue, clock: Clock, user: { id: string; email: string; displayName: string }, code: string): Promise<{ tenantId: string } | null> {
  const at = clock.now();
  return db.withSystem(async (tx) => {
    const i = await usable(tx, { email: user.email, code, at });
    if (!i) return null;
    await consume(tx, queue, i, user, at);
    return { tenantId: i.tenantId };
  });
}

export type Business = { id: string; name: string; role: Role; active: boolean };
/** The person's own businesses. System pool: a tenant-bound transaction can only see one of them. */
export async function listBusinesses(db: Db, userId: string, activeTenantId: string): Promise<Business[]> {
  const r = await db.withSystem((tx) => tx.query<{ id: string; name: string; role: Role }>(
    `SELECT t.id, t.display_name AS name, m.role::text AS role FROM tenant_members m JOIN tenants t ON t.id = m.tenant_id
      WHERE m.user_id = $1 AND t.status = 'active' ORDER BY m.created_at, t.id`, [userId]));
  return r.rows.map((b) => ({ ...b, active: b.id === activeTenantId }));
}
