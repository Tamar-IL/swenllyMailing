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
 *  - The last owner can be neither removed nor given a smaller role. The lock makes two owners who remove each other at the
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
import type { Lang } from '../../i18n/lang.ts';
import type { SendDashboardMailPayload } from '../mail/dashboardMail.ts';
import { type Area, type Role } from './roles.ts';

export const INVITE_TTL_DAYS = 7;
export const RESEND_MIN_INTERVAL_SECONDS = 60;
/** For one address in one business, in the days an invitation lives. */
export const MAX_SENDS_PER_ADDRESS = 5;
/** Mails this business may cause to addresses it typed, per day. */
export const INVITE_MAILS_PER_DAY = 20;
/** Members and open invitations together. A sanity limit, not a plan limit. */
export const MAX_TEAM = 25;

/** `areas`: only for an editor, and `null` when nothing limits them. */
export type Access = { role: Role; areas: Area[] | null };
const same = (a: Access, b: Access): boolean => a.role === b.role && JSON.stringify(a.areas) === JSON.stringify(b.areas);

export type TeamRefusal =
  | 'already_member' | 'already_invited' | 'team_full' | 'too_many_invites' | 'too_soon' | 'too_many_sends'
  | 'address_complained' | 'not_found' | 'last_owner' | 'owner_only' | 'owner_address';
export class TeamError extends Error {
  constructor(readonly code: TeamRefusal, readonly detail: Record<string, unknown> = {}) { super(code); }
}

export type TeamMember = { userId: string; email: string; displayName: string; role: Role; areas: Area[] | null; joinedAt: string; you: boolean };
export type TeamInvite = { id: string; email: string; role: Role; areas: Area[] | null; invitedBy: string | null; lastSentAt: string; expiresAt: string; expired: boolean };

/** Read inside the tenant's own transaction: RLS decides which people and which invitations exist. */
export async function readTeam(tx: Tx, input: { tenantId: string; userId: string; at: Date }): Promise<{ members: TeamMember[]; invites: TeamInvite[]; ownerAddress: string }> {
  const m = await tx.query<{ user_id: string; email: string; display_name: string; role: Role; areas: Area[] | null; created_at: Date }>(
    `SELECT m.user_id, u.email::text AS email, u.display_name, m.role::text AS role, m.areas, m.created_at
       FROM tenant_members m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = $1 ORDER BY m.role, m.created_at, m.user_id`, [input.tenantId]);
  const i = await tx.query<{ id: string; email: string; role: Role; areas: Area[] | null; by: string | null; last_sent_at: Date; expires_at: Date }>(
    `SELECT i.id, i.email::text AS email, i.role::text AS role, i.areas, u.display_name AS by, i.last_sent_at, i.expires_at
       FROM team_invites i LEFT JOIN users u ON u.id = i.invited_by
      WHERE i.tenant_id = $1 AND i.accepted_at IS NULL AND i.cancelled_at IS NULL ORDER BY i.created_at DESC, i.id`, [input.tenantId]);
  const t = await tx.query<{ email: string }>(`SELECT owner_email::text AS email FROM tenants WHERE id = $1`, [input.tenantId]);
  return {
    ownerAddress: t.rows[0]?.email ?? '',   // where the business's own mail goes: the screen says when that is not an owner
    members: m.rows.map((r) => ({ userId: r.user_id, email: r.email, displayName: r.display_name, role: r.role, areas: r.areas, joinedAt: r.created_at.toISOString(), you: r.user_id === input.userId })),
    invites: i.rows.map((r) => ({ id: r.id, email: r.email, role: r.role, areas: r.areas, invitedBy: r.by, lastSentAt: r.last_sent_at.toISOString(),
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

/**
 * `tenants.owner_email` is where the business's own mail goes, and some of it names subscribers (an automation's notice, a
 * reader's reply). So nobody but an owner may be the person behind it: not by a smaller role, not by leaving, not by an
 * invitation. It moves first, in the settings, with a code sent to the new address. The caller holds the lock on the business,
 * which moving it takes too (`dashboard/settings.ts`). An address of nobody in the team is the owner's own proven choice.
 */
async function notTheOwnerAddress(tx: Tx, tenantId: string, email: string): Promise<void> {
  const r = await tx.query(`SELECT 1 FROM tenants WHERE id = $1 AND address_key(owner_email::text) = address_key($2)`, [tenantId, email]);
  if ((r.rowCount ?? 0) > 0) throw new TeamError('owner_address');
}

async function mailInvite(tx: Tx, queue: Queue, p: { to: string; code: string; tenantName: string; role: Role; at: Date; expiresAt: Date; inviter: string }): Promise<void> {
  // Somebody without an account has chosen no language yet, so the invitation is written in the inviter's.
  const lang = (await tx.query<{ ui_lang: Lang | null }>('SELECT ui_lang FROM users WHERE id = $1', [p.inviter])).rows[0]?.ui_lang ?? 'he';
  const payload: SendDashboardMailPayload = { templateId: 'team_invite_code', to: p.to, at: p.at.toISOString(), code: p.code, tenantName: p.tenantName, role: p.role, until: p.expiresAt.toISOString(), lang };
  // No tenant id on the job: `jobs` is readable by the tenant-bound role, and this payload holds a live code until it is sent.
  await queue.enqueue(tx, { kind: 'send_dashboard_mail', payload, maxAttempts: 3 });
}

type TeamEvent = 'joined' | 'removed' | 'now_owner' | 'now_editor' | 'now_viewer' | 'now_bookkeeper' | 'areas_changed';
const NOW: Record<Role, TeamEvent> = { owner: 'now_owner', member: 'now_editor', viewer: 'now_viewer', bookkeeper: 'now_bookkeeper' };
/**
 * Who can get into a business is never a notice anybody can switch off. Told: the person it happened to (`target`, whose address
 * the caller read BEFORE the change, because afterwards they are no longer in the list), the other owners, and the address the
 * business was opened with, which hears of it even when that person did it: their session may not be in their hands. One mail
 * for each address.
 */
async function tellTeam(tx: Tx, queue: Queue, p: { tenantId: string; tenantName: string; actor: string | null; target?: string; event: TeamEvent; role?: Role; who: string; at: Date }): Promise<void> {
  const owners = await tx.query<{ email: string }>(
    `SELECT u.email::text AS email FROM tenant_members m JOIN users u ON u.id = m.user_id
      WHERE m.tenant_id = $1 AND m.role = 'owner' AND u.status = 'active' AND m.user_id IS DISTINCT FROM $2
      UNION ALL SELECT owner_email::text FROM tenants WHERE id = $1`, [p.tenantId, p.actor]);
  const to = new Map<string, { to: string; reason: string }>();
  if (p.target !== undefined) to.set(p.target.toLowerCase(), { to: p.target, reason: `you_${p.event}` });
  for (const o of owners.rows) if (!to.has(o.email.toLowerCase())) to.set(o.email.toLowerCase(), { to: o.email, reason: p.event });
  for (const m of to.values()) {
    const payload: SendDashboardMailPayload = { templateId: 'team_changed_notice', ...m, at: p.at.toISOString(), tenantId: p.tenantId, tenantName: p.tenantName, who: p.who, ...(p.role ? { role: p.role } : {}) };
    await queue.enqueue(tx, { kind: 'send_dashboard_mail', tenantId: p.tenantId, payload, maxAttempts: 3 });
  }
}

/**
 * Counted for the ADDRESS, over all its invitations here: cancelling one and inviting again must not give back the wait or the
 * cap. An accepted invitation does not count; its owner wanted it. */
async function roomForAddress(tx: Tx, tenantId: string, email: string, at: Date): Promise<void> {
  const r = (await tx.query<{ n: string; last: Date | null }>(
    `SELECT coalesce(sum(send_count) FILTER (WHERE last_sent_at > $3), 0)::text AS n, max(last_sent_at) AS last
       FROM team_invites WHERE tenant_id = $1 AND address_key(email::text) = address_key($2) AND accepted_at IS NULL`, [tenantId, email, new Date(at.getTime() - INVITE_TTL_DAYS * DAY)])).rows[0]!;
  const waited = r.last === null ? Infinity : Math.floor((at.getTime() - r.last.getTime()) / 1000);
  if (waited < RESEND_MIN_INTERVAL_SECONDS) throw new TeamError('too_soon', { retryAfterSeconds: RESEND_MIN_INTERVAL_SECONDS - Math.max(0, waited) });
  if (Number(r.n) >= MAX_SENDS_PER_ADDRESS) throw new TeamError('too_many_sends', { max: MAX_SENDS_PER_ADDRESS });
}

/**
 * An address that marked this business's mail as spam gets no more of it, invitations included. Read as the business: the system
 * role has no access to suppressions, on purpose (`arch/rls.test.ts`).
 */
async function refuseComplained(db: Db, tenantId: string, to: { email: string } | { inviteId: string }): Promise<void> {
  const r = await db.withTenant(tenantId, (tx) => tx.query(
    `SELECT 1 FROM suppressions WHERE tenant_id = $1 AND reason = 'complaint'
        AND address_key = address_key(coalesce($2, (SELECT email::text FROM team_invites WHERE tenant_id = $1 AND id = $3))) LIMIT 1`,
    [tenantId, 'email' in to ? to.email : null, 'inviteId' in to ? to.inviteId : null]));
  if ((r.rowCount ?? 0) > 0) throw new TeamError('address_complained');
}

async function roomForMail(tx: Tx, tenantId: string, at: Date): Promise<void> {
  const r = await tx.query<{ n: string }>(
    `SELECT coalesce(sum(send_count), 0)::text AS n FROM team_invites WHERE tenant_id = $1 AND last_sent_at > $2`, [tenantId, new Date(at.getTime() - DAY)]);
  if (Number(r.rows[0]!.n) >= INVITE_MAILS_PER_DAY) throw new TeamError('too_many_invites', { max: INVITE_MAILS_PER_DAY });
}

export async function invite(db: Db, queue: Queue, clock: Clock, actor: Actor, input: Access & { email: string }): Promise<{ id: string }> {
  await refuseComplained(db, actor.tenantId, input);
  const at = clock.now(); const code = mintInviteCode(); const expiresAt = new Date(at.getTime() + INVITE_TTL_DAYS * DAY);
  return locked(db, actor, async (tx, tenantName) => {
    const member = await tx.query(`SELECT 1 FROM tenant_members m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = $1 AND u.email = $2::citext`, [actor.tenantId, input.email]);
    if ((member.rowCount ?? 0) > 0) throw new TeamError('already_member');
    if (input.role !== 'owner') await notTheOwnerAddress(tx, actor.tenantId, input.email);
    // One that ran out makes room for a new one; one that is still good is resent, not doubled.
    await tx.query(`UPDATE team_invites SET cancelled_at = $3 WHERE tenant_id = $1 AND email = $2::citext AND accepted_at IS NULL AND cancelled_at IS NULL AND expires_at <= $3`, [actor.tenantId, input.email, at]);
    const open = await tx.query(`SELECT 1 FROM team_invites WHERE tenant_id = $1 AND email = $2::citext AND accepted_at IS NULL AND cancelled_at IS NULL`, [actor.tenantId, input.email]);
    if ((open.rowCount ?? 0) > 0) throw new TeamError('already_invited');
    const size = await tx.query<{ n: string }>(
      `SELECT ((SELECT count(*) FROM tenant_members WHERE tenant_id = $1)
             + (SELECT count(*) FROM team_invites WHERE tenant_id = $1 AND accepted_at IS NULL AND cancelled_at IS NULL AND expires_at > $2))::text AS n`, [actor.tenantId, at]);
    if (Number(size.rows[0]!.n) >= MAX_TEAM) throw new TeamError('team_full', { max: MAX_TEAM });
    await roomForAddress(tx, actor.tenantId, input.email, at);
    await roomForMail(tx, actor.tenantId, at);
    const r = await tx.query<{ id: string }>(
      `INSERT INTO team_invites (tenant_id, email, role, code_hash, invited_by, created_at, last_sent_at, expires_at, areas)
       VALUES ($1,$2::citext,$3::tenant_role,$4,$5,$6,$6,$7,$8) RETURNING id`,
      [actor.tenantId, input.email, input.role, sha256Hex(normalizeInviteCode(code)), actor.userId, at, expiresAt, input.areas]);
    const id = r.rows[0]!.id;
    await mailInvite(tx, queue, { to: input.email, code, tenantName, role: input.role, at, expiresAt, inviter: actor.userId });
    await record(tx, { ...actor, at }, 'team.invited', id, { role: input.role, ...(input.areas ? { areas: input.areas } : {}) });
    return { id };
  });
}

const openInvite = async (tx: Tx, tenantId: string, id: string) => (await tx.query<{ email: string; role: Role }>(
  `SELECT email::text AS email, role::text AS role FROM team_invites
    WHERE tenant_id = $1 AND id = $2 AND accepted_at IS NULL AND cancelled_at IS NULL FOR UPDATE`, [tenantId, id])).rows[0] ?? null;

export async function resendInvite(db: Db, queue: Queue, clock: Clock, actor: Actor, id: string): Promise<void> {
  await refuseComplained(db, actor.tenantId, { inviteId: id });
  const at = clock.now(); const code = mintInviteCode(); const expiresAt = new Date(at.getTime() + INVITE_TTL_DAYS * DAY);
  await locked(db, actor, async (tx, tenantName) => {
    const i = await openInvite(tx, actor.tenantId, id);
    if (!i) throw new TeamError('not_found');
    await roomForAddress(tx, actor.tenantId, i.email, at);
    await roomForMail(tx, actor.tenantId, at);
    await tx.query(`UPDATE team_invites SET code_hash = $3, last_sent_at = $4, send_count = send_count + 1, expires_at = $5 WHERE tenant_id = $1 AND id = $2`,
      [actor.tenantId, id, sha256Hex(normalizeInviteCode(code)), at, expiresAt]);
    await mailInvite(tx, queue, { to: i.email, code, tenantName, role: i.role, at, expiresAt, inviter: actor.userId });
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

const memberRow = async (tx: Tx, tenantId: string, userId: string) => (await tx.query<{ role: Role; areas: Area[] | null; display_name: string; email: string }>(
  `SELECT m.role::text AS role, m.areas, u.display_name, u.email::text AS email FROM tenant_members m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = $1 AND m.user_id = $2`, [tenantId, userId])).rows[0] ?? null;

/** Somebody else who can still sign in and run this business. A disabled account does not count. */
async function anotherOwner(tx: Tx, tenantId: string, userId: string): Promise<boolean> {
  const r = await tx.query(
    `SELECT 1 FROM tenant_members m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = $1 AND m.user_id <> $2 AND m.role = 'owner' AND u.status = 'active' LIMIT 1`, [tenantId, userId]);
  return (r.rowCount ?? 0) > 0;
}

/** Invitations somebody sent end with their authority to send them; otherwise a removed owner could leave a door open. */
const cancelInvitesOf = (tx: Tx, tenantId: string, userId: string, at: Date) => tx.query(
  `UPDATE team_invites SET cancelled_at = $3 WHERE tenant_id = $1 AND invited_by = $2 AND accepted_at IS NULL AND cancelled_at IS NULL`, [tenantId, userId, at]);

export async function changeRole(db: Db, queue: Queue, clock: Clock, actor: Actor, userId: string, to: Access): Promise<void> {
  const at = clock.now();
  await locked(db, actor, async (tx, tenantName) => {
    const m = await memberRow(tx, actor.tenantId, userId);
    if (!m) throw new TeamError('not_found');
    if (same(m, to)) return;
    if (m.role === 'owner') {   // from here on they are not: whatever the smaller role is
      if (!(await anotherOwner(tx, actor.tenantId, userId))) throw new TeamError('last_owner');
      await cancelInvitesOf(tx, actor.tenantId, userId, at);
    }
    if (to.role !== 'owner') await notTheOwnerAddress(tx, actor.tenantId, m.email);
    await tx.query(`UPDATE tenant_members SET role = $3::tenant_role, areas = $4 WHERE tenant_id = $1 AND user_id = $2`, [actor.tenantId, userId, to.role, to.areas]);
    await record(tx, { ...actor, at }, 'team.role_changed', userId, { from: m.role, to: to.role, ...(m.areas ? { fromAreas: m.areas } : {}), ...(to.areas ? { toAreas: to.areas } : {}) });
    await tellTeam(tx, queue, { tenantId: actor.tenantId, tenantName, actor: actor.userId, target: m.email, event: m.role === to.role ? 'areas_changed' : NOW[to.role], who: m.display_name, at });
  });
}

export async function removeMember(db: Db, queue: Queue, clock: Clock, actor: Actor, userId: string): Promise<{ sessionsEnded: number }> {
  const at = clock.now();
  return locked(db, actor, async (tx, tenantName) => {
    const m = await memberRow(tx, actor.tenantId, userId);
    if (!m) throw new TeamError('not_found');
    if (m.role === 'owner' && !(await anotherOwner(tx, actor.tenantId, userId))) throw new TeamError('last_owner');
    await notTheOwnerAddress(tx, actor.tenantId, m.email);
    await cancelInvitesOf(tx, actor.tenantId, userId, at);
    await tx.query(`DELETE FROM tenant_members WHERE tenant_id = $1 AND user_id = $2`, [actor.tenantId, userId]);
    const s = await tx.query(`UPDATE sessions SET revoked_at = $3 WHERE user_id = $2 AND active_tenant_id = $1 AND revoked_at IS NULL`, [actor.tenantId, userId, at]);
    await record(tx, { ...actor, at }, 'team.removed', userId, { role: m.role, sessionsEnded: s.rowCount ?? 0 });
    await tellTeam(tx, queue, { tenantId: actor.tenantId, tenantName, actor: actor.userId, target: m.email, event: 'removed', who: m.display_name, at });
    return { sessionsEnded: s.rowCount ?? 0 };
  });
}

// ---- the invited person ------------------------------------------------------------------------

type Usable = Access & { id: string; tenantId: string; tenantName: string };

/** The open invitation this address and this code name, locked, or null. One null for every way it can be wrong. */
async function usable(tx: Tx, input: { email: string; code: string; at: Date }): Promise<Usable | null> {
  const given = sha256Hex(normalizeInviteCode(input.code));
  const r = await tx.query<{ id: string; tenant_id: string; display_name: string; role: Role; areas: Area[] | null; code_hash: string }>(
    `SELECT i.id, i.tenant_id, t.display_name, i.role::text AS role, i.areas, i.code_hash FROM team_invites i JOIN tenants t ON t.id = i.tenant_id
      WHERE i.email = $1::citext AND i.accepted_at IS NULL AND i.cancelled_at IS NULL AND i.expires_at > $2 AND t.status = 'active'
      ORDER BY i.id FOR UPDATE OF i`, [input.email, input.at]);
  const row = r.rows.find((x) => digestsMatch(given, x.code_hash));
  return row ? { id: row.id, tenantId: row.tenant_id, tenantName: row.display_name, role: row.role, areas: row.areas } : null;
}

/** Locks the businesses that invited this address: before the invitation itself, in the order `locked` takes them. */
const lockInviting = (tx: Tx, email: string) => tx.query(
  `SELECT 1 FROM tenants t WHERE t.id IN (SELECT tenant_id FROM team_invites WHERE email = $1::citext AND accepted_at IS NULL AND cancelled_at IS NULL)
    ORDER BY t.id FOR NO KEY UPDATE`, [email]);

/** Uses the invitation up and creates the membership, on the caller's transaction. A refusal leaves the invitation good. */
async function consume(tx: Tx, queue: Queue, i: Usable, user: { id: string; email: string; displayName: string }, at: Date): Promise<void> {
  if (i.role !== 'owner') await notTheOwnerAddress(tx, i.tenantId, user.email);
  await tx.query(`UPDATE team_invites SET accepted_at = $2, accepted_by = $3 WHERE id = $1`, [i.id, at, user.id]);
  await tx.query(`INSERT INTO tenant_members (tenant_id, user_id, role, areas, created_at) VALUES ($1,$2,$3::tenant_role,$4,$5) ON CONFLICT DO NOTHING`, [i.tenantId, user.id, i.role, i.areas, at]);
  await record(tx, { tenantId: i.tenantId, userId: user.id, at }, 'team.joined', user.id, { role: i.role, ...(i.areas ? { areas: i.areas } : {}), inviteId: i.id });
  await tellTeam(tx, queue, { tenantId: i.tenantId, tenantName: i.tenantName, actor: user.id, event: 'joined', role: i.role, who: user.displayName, at });
}

/** What the acceptance screen shows. Only somebody who read the invited mailbox gets past `null`. */
export async function checkInvite(db: Db, clock: Clock, input: { email: string; code: string }): Promise<{ businessName: string; role: Role; areas?: Area[]; hasAccount: boolean } | null> {
  return db.withSystem(async (tx) => {
    const i = await usable(tx, { ...input, at: clock.now() });
    if (!i) return null;
    if (i.role !== 'owner') await notTheOwnerAddress(tx, i.tenantId, input.email);   // said before they choose a password
    const u = await tx.query(`SELECT 1 FROM users WHERE email = $1::citext`, [input.email]);
    return { businessName: i.tenantName, role: i.role, ...(i.areas ? { areas: i.areas } : {}), hasAccount: (u.rowCount ?? 0) > 0 };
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
      await lockInviting(tx, input.email);
      const i = await usable(tx, { ...input, at });
      if (!i) return null;
      await consume(tx, queue, i, { ...user, email: input.email }, at);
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
    await lockInviting(tx, input.email);
    const i = await usable(tx, { ...input, at });
    if (!i) return { ok: false, reason: 'invalid_code' };
    // DO NOTHING, never DO UPDATE: if the account appeared meanwhile, its password is not ours to set.
    const u = await tx.query<{ id: string }>(
      `INSERT INTO users (email, password_hash, display_name, last_login_at) VALUES ($1::citext,$2,$3,$4) ON CONFLICT (email) DO NOTHING RETURNING id`,
      [input.email.trim(), passwordHash, displayName, at]);
    if (!u.rows[0]) return { ok: false, reason: 'invalid_credentials' };
    const userId = u.rows[0].id;
    await consume(tx, queue, i, { id: userId, email: input.email, displayName }, at);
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
    await lockInviting(tx, user.email);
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
