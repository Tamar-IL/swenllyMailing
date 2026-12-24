/**
 * apps/api/src/domain/people/bulk.ts — one action on many people: into a group, out of a group, off the list, or to a file.
 *
 * THE ACTIONS ARE A CLOSED SET, AND NONE OF THEM BRINGS ANYONE BACK. Nothing here writes ACTIVE or PENDING, creates a
 * consent record or lifts a suppression: a person returns to the list only by asking for it themselves.
 *
 * REVIEWED IS COMMITTED. The preview resolves the selection on the server, counts what would change, and returns a digest
 * of the exact people and the exact effect. The commit resolves it again and refuses (`review_changed`) when either moved.
 *
 * LEAVING THE LIST GOES IN SHORT STEPS. 50,000 people in one transaction held every one of their rows for about five seconds:
 * a mailing on its way out, a reader's own "הסר" and a bounce report all write those rows and had to wait, and a bounce
 * report takes the same two rows in the other order. So the review is checked once, and the reviewed people then leave a
 * thousand at a time, each step complete for its people. If a step cannot be finished the answer says how many remain;
 * running it again takes only them.
 */
import type { Tx } from '../../db/pool.ts';
import { digestMatches, reviewDigest } from '../../lib/reviewDigest.ts';
import { audit, auditRefusalThrottled } from '../audit/log.ts';
import { GroupError, lockUsableGroup } from '../groups/service.ts';
import { EXPORT_EN } from '../../i18n/people.en.ts';
import { EXPORT_HE } from '../../i18n/people.he.ts';
import type { Lang } from '../../i18n/lang.ts';
import { fieldDefs } from './fields.ts';
import { readSelection, resolveSelection } from './list.ts';
import type { SubscriberStatus } from '../dashboard/subscribers.ts';

export type BulkAction = 'add_to_group' | 'remove_from_group' | 'unsubscribe';
export type BulkEffect = {
  /** Everyone selected. */
  selected: number;
  /** Who the action changes; the rest already are the way it would leave them. */
  changed: number;
  /** Of the changed, how many receive mail today. */
  active: number;
};
type Resolved = { action: BulkAction; groupId: string | null; ids: string[]; changing: string[]; effect: BulkEffect };

async function resolve(tx: Tx, tenantId: string, body: Record<string, unknown>, at: Date): Promise<Resolved> {
  const action = body['action'];
  if (action !== 'add_to_group' && action !== 'remove_from_group' && action !== 'unsubscribe') throw new GroupError(400, 'bulk_action_invalid');
  let groupId: string | null = null;
  if (action !== 'unsubscribe') {
    const g = body['groupId'];
    if (typeof g !== 'string' || !/^[0-9a-f-]{36}$/i.test(g)) throw new GroupError(400, 'group_required');
    groupId = g.toLowerCase();
    await lockUsableGroup(tx, tenantId, groupId);
  }
  const people = await resolveSelection(tx, tenantId, await readSelection(tx, tenantId, body['selection']), at);
  let changing: { id: string; status: SubscriberStatus }[];
  if (action === 'unsubscribe') changing = people.filter((p) => p.status === 'ACTIVE' || p.status === 'PENDING');
  else {
    const members = new Set((await tx.query<{ id: string }>(`SELECT subscriber_id AS id FROM group_members WHERE tenant_id = $1 AND group_id = $2`, [tenantId, groupId])).rows.map((x) => x.id));
    changing = people.filter((p) => members.has(p.id) === (action === 'remove_from_group'));
  }
  return { action, groupId, ids: people.map((p) => p.id), changing: changing.map((p) => p.id),
    effect: { selected: people.length, changed: changing.length, active: changing.filter((p) => p.status === 'ACTIVE').length } };
}
const digestOf = (r: Resolved): string => reviewDigest('people_bulk', { action: r.action, groupId: r.groupId, ids: r.ids, changing: r.changing, effect: r.effect });

export async function previewBulk(tx: Tx, tenantId: string, body: Record<string, unknown>, at: Date): Promise<{ effect: BulkEffect; reviewDigest: string }> {
  const r = await resolve(tx, tenantId, body, at);
  return { effect: r.effect, reviewDigest: digestOf(r) };
}

export const LEAVE_STEP = 1000;
const LEAVE_TRIES = 4;
/** One tenant transaction per call. */
export type Run = <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
type CommitInput = { tenantId: string; userId: string; userEmail: string; body: Record<string, unknown>; reviewDigest: string; at: Date };
/** `remaining`: reviewed people the action did not get to; `failure` is why. Only leaving the list can stop half way. */
export type BulkOutcome = { ok: true; effect: BulkEffect; remaining: number; failure?: unknown } | { ok: false };

export async function commitBulk(run: Run, input: CommitInput, step = LEAVE_STEP): Promise<BulkOutcome> {
  const first = await run((tx) => commitFirst(tx, input));
  if (!('leaving' in first)) return first;
  const { leaving, selected } = first;
  const gone = { changed: 0, active: 0 };
  let at = 0, failure: unknown;
  for (; at < leaving.length; at += step) {
    try {
      const n = await leaveStep(run, input, leaving.slice(at, at + step));
      gone.changed += n.changed; gone.active += n.active;
    } catch (err) { failure = err; break; }
  }
  if (at === 0 && failure !== undefined) throw failure;
  const remaining = Math.max(leaving.length - at, 0), effect = { selected, ...gone };
  await run((tx) => audit(tx, { tenantId: input.tenantId, action: 'subscribers.bulk_action', decision: 'accepted', actorType: 'user', actorUserId: input.userId, at: input.at,
    detail: { kind: 'unsubscribe', ...effect, ...(remaining > 0 ? { remaining } : {}) } }));
  return { ok: true, effect, remaining, ...(failure !== undefined ? { failure } : {}) };
}

/** Deadlock, lock wait, serialization: someone else was writing the same person. Nothing of the step was kept, so it is safe to repeat. */
const BUSY = new Set(['40P01', '55P03', '40001']);
async function leaveStep(run: Run, input: CommitInput, ids: string[]): Promise<{ changed: number; active: number }> {
  for (let i = 1; ; i++) {
    try {
      return await run(async (tx) => {
        // Never wait long while holding a thousand people.
        await tx.query(`SET LOCAL lock_timeout = '2s'`);
        return unsubscribeMany(tx, input, ids);
      });
    } catch (err) { if (i === LEAVE_TRIES || !BUSY.has((err as { code?: string }).code ?? '')) throw err; }
  }
}

async function commitFirst(tx: Tx, input: CommitInput): Promise<BulkOutcome | { leaving: string[]; selected: number }> {
  const { tenantId, at } = input;
  const r = await resolve(tx, tenantId, input.body, at);
  if (!digestMatches(input.reviewDigest, digestOf(r))) {
    await auditRefusalThrottled(tx, { tenantId, action: 'subscribers.bulk_action', decision: 'denied', actorType: 'user', actorUserId: input.userId, at, detail: { reason: 'review_changed', kind: r.action } });
    return { ok: false };
  }
  if (r.action === 'unsubscribe') return { leaving: r.changing, selected: r.effect.selected };
  if (r.changing.length > 0) {
    if (r.action === 'add_to_group') await tx.query(
      `INSERT INTO group_members (tenant_id, group_id, subscriber_id, source, added_at)
       SELECT $1, $2, x, 'manual', $4 FROM unnest($3::uuid[]) AS x ON CONFLICT DO NOTHING`, [tenantId, r.groupId, r.changing, at]);
    else await tx.query(
      `DELETE FROM group_members WHERE tenant_id = $1 AND group_id = $2 AND subscriber_id = ANY($3::uuid[])`, [tenantId, r.groupId, r.changing]);
  }
  await audit(tx, { tenantId, action: 'subscribers.bulk_action', decision: 'accepted', actorType: 'user', actorUserId: input.userId, at,
    ...(r.groupId ? { subjectType: 'group', subjectId: r.groupId } : {}), detail: { kind: r.action, ...r.effect } });
  return { ok: true, effect: r.effect, remaining: 0 };
}

/**
 * The four writes of `markUnsubscribed`, for many: status, a reversible suppression, the consent revoked, an audit row per
 * person. The one it leaves out is the "you have been removed" mail: the owner is tidying a list, nobody asked, and a
 * mailing to everyone who was just taken off would be the very message they were taken off to stop getting.
 */
async function unsubscribeMany(tx: Tx, input: { tenantId: string; userId: string; userEmail: string; at: Date }, ids: string[]): Promise<{ changed: number; active: number }> {
  // In one order, so two of these never wait for each other; and the status as it was, for an honest count.
  const was = (await tx.query<{ id: string; status: string }>(
    `SELECT id, status::text AS status FROM subscribers WHERE tenant_id = $1 AND id = ANY($2::uuid[]) AND status IN ('ACTIVE', 'PENDING') ORDER BY id FOR NO KEY UPDATE`, [input.tenantId, ids])).rows;
  const moved = (await tx.query<{ id: string; email: string }>(
    `UPDATE subscribers SET status = 'UNSUBSCRIBED', unsubscribed_at = $3 WHERE tenant_id = $1 AND id = ANY($2::uuid[]) AND status IN ('ACTIVE', 'PENDING')
      RETURNING id, email::text AS email`, [input.tenantId, was.map((x) => x.id), input.at])).rows;
  const who = moved.map((m) => m.id), emails = moved.map((m) => m.email);
  await tx.query(
    `INSERT INTO suppressions (tenant_id, email, reason, permanent, source, detail)
     SELECT $1, e::citext, 'unsubscribe', false, 'dashboard', $3::jsonb FROM unnest($2::text[]) AS e ORDER BY e
     ON CONFLICT (tenant_id, email) DO UPDATE
       SET reason = CASE WHEN suppressions.permanent THEN suppressions.reason ELSE 'unsubscribe'::suppression_reason END`,
    [input.tenantId, emails, JSON.stringify({ actorUserId: input.userId, bulk: true })]);
  await tx.query(
    `UPDATE consent_records SET state = 'revoked', revoked_at = $3, revoke_reason = 'unsubscribe'
      WHERE tenant_id = $1 AND subscriber_id = ANY($2::uuid[]) AND revoked_at IS NULL AND state <> 'revoked'`, [input.tenantId, who, input.at]);
  await tx.query(
    `INSERT INTO audit_log (tenant_id, action, decision, actor_type, actor_user_id, actor_email, subscriber_id, detail, occurred_at)
     SELECT $1, 'dashboard.subscriber_unsubscribed', 'granted', 'user', $2, $3, x.id, jsonb_build_object('subject', x.email, 'source', 'dashboard', 'bulk', true), $6
       FROM unnest($4::uuid[], $5::text[]) AS x(id, email)`, [input.tenantId, input.userId, input.userEmail, who, emails, input.at]);
  return { changed: moved.length, active: was.filter((x) => x.status === 'ACTIVE').length };
}

// ---- the file -------------------------------------------------------------------------------------------

/** The owner's own list, to keep or take elsewhere. No token, no internal id and no private note is in it. */
export async function exportPeople(tx: Tx, input: { tenantId: string; userId: string; selection: unknown; at: Date; lang?: Lang }): Promise<{ header: string[]; rows: string[][] }> {
  const all = input.selection === null;
  const ids = all ? null : (await resolveSelection(tx, input.tenantId, await readSelection(tx, input.tenantId, input.selection), input.at)).map((p) => p.id);
  const defs = await fieldDefs(tx, input.tenantId);
  const r = await tx.query<{ email: string; name: string | null; status: string; source: string; joined: string | null; left_on: string | null; groups: string | null; fields: Record<string, string> | null }>(
    `SELECT s.email::text AS email, s.display_name AS name, s.status::text AS status, s.source::text AS source,
            to_char(s.activated_at AT TIME ZONE 'Asia/Jerusalem', 'YYYY-MM-DD') AS joined,
            to_char(s.unsubscribed_at AT TIME ZONE 'Asia/Jerusalem', 'YYYY-MM-DD') AS left_on, gr.names AS groups, fv.fields
       FROM subscribers s
       LEFT JOIN (SELECT gm.subscriber_id, string_agg(g.name::text, ' | ' ORDER BY g.name) AS names FROM group_members gm JOIN groups g ON g.tenant_id = gm.tenant_id AND g.id = gm.group_id
                   WHERE gm.tenant_id = $1 AND g.owner_saved_at IS NOT NULL GROUP BY gm.subscriber_id) gr ON gr.subscriber_id = s.id
       LEFT JOIN (SELECT v.subscriber_id, jsonb_object_agg(v.field_id, coalesce(v.value_text, trim_scale(v.value_num)::text, v.value_date::text)) AS fields
                    FROM subscriber_field_values v WHERE v.tenant_id = $1 GROUP BY v.subscriber_id) fv ON fv.subscriber_id = s.id
      WHERE s.tenant_id = $1 AND NOT s.is_test AND ($2::uuid[] IS NULL OR s.id = ANY($2::uuid[])) ORDER BY s.email`, [input.tenantId, ids]);
  await audit(tx, { tenantId: input.tenantId, action: 'subscribers.exported', decision: 'accepted', actorType: 'user', actorUserId: input.userId, at: input.at,
    detail: { rows: r.rows.length, all } });
  const words = input.lang === 'en' ? EXPORT_EN : EXPORT_HE, h = words.header;
  return {
    header: [h.email, h.name, h.status, h.source, h.joined, h.left, h.groups, ...defs.map((d) => d.name)],
    rows: r.rows.map((x) => [x.email, x.name ?? '', words.status[x.status] ?? x.status, words.source[x.source] ?? x.source, x.joined ?? '', x.left_on ?? '', x.groups ?? '',
      ...defs.map((d) => x.fields?.[d.id] ?? '')]),
  };
}
