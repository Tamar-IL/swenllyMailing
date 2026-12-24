/**
 * apps/api/src/domain/people/suggestions.ts — ready-made smart groups with live counts, and the clean-up numbers.
 *
 * A suggestion is a KEY. The server owns the rule behind it and the client owns its name, so nothing the client sends can
 * turn one click into a different rule.
 */
import type { Tx } from '../../db/pool.ts';
import { canonicalJson } from '../../lib/reviewDigest.ts';
import { compileRule, setRule, type Condition, type GroupRule } from '../groups/rules.ts';
import { createGroup, GroupError, type GroupView } from '../groups/service.ts';
import { countByStatus } from './list.ts';
import { fieldDefs, type FieldDef } from './fields.ts';

const one = (c: Condition): GroupRule => ({ match: 'all', conditions: [c] });
/** A date field that says birthday in its name comes first; any other date gets the same offer under its own name. */
const BIRTHDAY = /הולדת|birth/i;
const MAX_DATE_FIELDS = 2;

type Offer = { key: string; rule: GroupRule; field?: { name: string; birthday: boolean } };
function offers(defs: readonly FieldDef[]): Offer[] {
  const dates = defs.filter((d) => d.kind === 'date').sort((a, b) => Number(BIRTHDAY.test(b.name)) - Number(BIRTHDAY.test(a.name))).slice(0, MAX_DATE_FIELDS);
  return [
    ...dates.map((d): Offer => ({ key: `day_week:${d.id}`, rule: one({ kind: 'field', op: 'day_within', fieldId: d.id, value: 7 }), field: { name: d.name, birthday: BIRTHDAY.test(d.name) } })),
    { key: 'new_month', rule: one({ kind: 'joined', op: 'within', days: 30 }) },
    { key: 'asked_files', rule: one({ kind: 'file', op: 'requested', fileId: null }) },
    { key: 'never_asked', rule: one({ kind: 'file', op: 'not_requested', fileId: null }) },
    { key: 'silent', rule: one({ kind: 'activity', op: 'silent', days: 180 }) },
  ];
}

export type Suggestion = { key: string; matching: number; field: { name: string; birthday: boolean } | null; group: { id: string; name: string } | null };
export async function listSuggestions(tx: Tx, tenantId: string, at: Date): Promise<Suggestion[]> {
  const list = offers(await fieldDefs(tx, tenantId));
  const smart = (await tx.query<{ id: string; name: string; rule: GroupRule }>(
    `SELECT id, name::text AS name, rule FROM groups WHERE tenant_id = $1 AND rule IS NOT NULL AND archived_at IS NULL`, [tenantId])).rows;
  const byRule = new Map(smart.map((g) => [canonicalJson(g.rule), { id: g.id, name: g.name }]));
  const out: Suggestion[] = [];
  for (const o of list) {
    const c = compileRule(o.rule, at);
    const r = await tx.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM subscribers s WHERE s.tenant_id = $1 AND $2::timestamptz IS NOT NULL AND s.status = 'ACTIVE' AND NOT s.is_test AND (${c.where})`, [tenantId, at, ...c.params]);
    out.push({ key: o.key, matching: Number(r.rows[0]!.n), field: o.field ?? null, group: byRule.get(canonicalJson(o.rule)) ?? null });
  }
  return out;
}

export async function acceptSuggestion(
  tx: Tx, input: { tenantId: string; userId: string; key: unknown; name: unknown; reserved: readonly string[]; at: Date },
): Promise<{ group: Pick<GroupView, 'id' | 'name'>; created: boolean }> {
  const found = (await listSuggestions(tx, input.tenantId, input.at)).find((s) => s.key === input.key);
  const offer = offers(await fieldDefs(tx, input.tenantId)).find((o) => o.key === input.key);
  if (!found || !offer) throw new GroupError(404, 'suggestion_gone');
  if (found.group) return { group: found.group, created: false };   // a second click opens the group the first one made
  const base = typeof input.name === 'string' ? input.name.trim().slice(0, 36) : '';
  for (let n = 1; ; n++) {
    try {
      const g = await createGroup(tx, { tenantId: input.tenantId, userId: input.userId, name: n === 1 ? base : `${base} ${n}`, reserved: input.reserved, at: input.at });
      await setRule(tx, { tenantId: input.tenantId, userId: input.userId, groupId: g.id, rule: offer.rule, at: input.at });
      return { group: { id: g.id, name: g.name }, created: true };
    } catch (err) {
      if (!(err instanceof GroupError) || err.code !== 'group_name_taken' || n >= 9) throw err;
    }
  }
}

export type Cleanup = {
  active: number;
  /** Asked, and waiting for their own "yes" (not those whose invitation did not leave yet). They leave the list by themselves when the time is up. */
  pending: number; nextExpiry: string | null;
  /** The mailbox refused for good. They get no mail already. */
  bounced: number;
  /** No file request and no mail to our addresses for `days`. NOT "did not read": opens are never measured. */
  silent: number; days: number;
};
export async function readCleanup(tx: Tx, tenantId: string, days: number, at: Date): Promise<Cleanup> {
  const all = await countByStatus(tx, tenantId, { status: null, q: '', conditions: [] }, at);
  const quiet = await countByStatus(tx, tenantId, { status: null, q: '', conditions: [{ kind: 'activity', op: 'silent', days }] }, at);
  const next = await tx.query<{ at: Date | null; n: string }>(`SELECT min(pending_expires_at) AS at, count(*)::text AS n FROM subscribers WHERE tenant_id = $1 AND status = 'PENDING' AND NOT is_test AND invite_due_at IS NULL`, [tenantId]);
  return { active: all.ACTIVE, pending: Number(next.rows[0]?.n ?? '0'), nextExpiry: next.rows[0]?.at?.toISOString() ?? null, bounced: all.BOUNCED, silent: quiet.ACTIVE, days };
}
