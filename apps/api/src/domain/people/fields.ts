/**
 * apps/api/src/domain/people/fields.ts — the owner's own fields: define, rename, delete, and the values people have.
 *
 * VALUES ARE RECIPIENT PII. They are read on the owner's screens, in the export, and by the send path for the one person a
 * message goes to. No assistant module may import this file (`test/arch/people.test.ts`), and the assistant's database
 * role holds no grant on either table.
 */
import type { Tx } from '../../db/pool.ts';
import { audit, auditRefusalThrottled } from '../audit/log.ts';
import { FIELD_NAME_MAX, fieldKey, fieldKeysIn, isFieldName, RESERVED_FIELD_NAMES, type FieldLookup } from '../design/personalize.ts';
import { GroupError } from '../groups/service.ts';
import { FIELD_KINDS, parseFieldValue, shownValue, type FieldKind } from './values.ts';

export const MAX_FIELDS = 30;
const MAX_ALIASES = 20;

export type FieldDef = { id: string; name: string; kind: FieldKind; aliases: string[] };
export type FieldView = { id: string; name: string; kind: FieldKind; values: number; createdAt: string };

export async function fieldDefs(tx: Tx, tenantId: string): Promise<FieldDef[]> {
  return (await tx.query<FieldDef>(
    `SELECT id, name::text AS name, kind::text AS kind, aliases::text[] AS aliases FROM subscriber_fields WHERE tenant_id = $1 ORDER BY position, id`, [tenantId])).rows;
}

export async function listFields(tx: Tx, tenantId: string): Promise<FieldView[]> {
  const r = await tx.query<{ id: string; name: string; kind: FieldKind; values: string; created_at: Date }>(
    `SELECT f.id, f.name::text AS name, f.kind::text AS kind, f.created_at,
            (SELECT count(*) FROM subscriber_field_values v JOIN subscribers s ON s.tenant_id = v.tenant_id AND s.id = v.subscriber_id
              WHERE v.tenant_id = f.tenant_id AND v.field_id = f.id AND NOT s.is_test)::text AS values
       FROM subscriber_fields f WHERE f.tenant_id = $1 ORDER BY f.position, f.id`, [tenantId]);
  return r.rows.map((x) => ({ id: x.id, name: x.name, kind: x.kind, values: Number(x.values), createdAt: x.created_at.toISOString() }));
}

/** Every key a message may use for one of these fields: the name, and the names it had before. */
export const fieldKeysOf = (defs: readonly FieldDef[]): Set<string> => new Set(defs.flatMap((d) => [d.name, ...d.aliases].map(fieldKey)));
export async function knownFieldKeys(tx: Tx, tenantId: string): Promise<Set<string>> { return fieldKeysOf(await fieldDefs(tx, tenantId)); }

/** `values` holds canonical values by field id. What a message shows is formatted here, once. */
export function lookupFrom(defs: readonly FieldDef[], values: Readonly<Record<string, string>>): FieldLookup {
  const map = new Map<string, string | null>();
  for (const d of defs) for (const name of [...d.aliases, d.name]) map.set(fieldKey(name), shownValue(d.kind, values[d.id] ?? null));
  return (key) => map.get(key);
}

/** One value row `v` in its canonical text. */
export const VALUE_SQL = `coalesce(v.value_text, trim_scale(v.value_num)::text, v.value_date::text)`;
/** Canonical values by subscriber, then by field. Only for the people named. */
export async function valuesOf(tx: Tx, tenantId: string, subscriberIds: readonly string[]): Promise<Map<string, Record<string, string>>> {
  const out = new Map<string, Record<string, string>>();
  if (subscriberIds.length === 0) return out;
  const r = await tx.query<{ subscriber_id: string; field_id: string; value: string }>(
    `SELECT v.subscriber_id, v.field_id, ${VALUE_SQL} AS value FROM subscriber_field_values v WHERE v.tenant_id = $1 AND v.subscriber_id = ANY($2::uuid[])`,
    [tenantId, subscriberIds]);
  for (const x of r.rows) { const o = out.get(x.subscriber_id) ?? {}; o[x.field_id] = x.value; out.set(x.subscriber_id, o); }
  return out;
}

/** The send path: this one person's fields, or `undefined` when the owner has none (no second query then). */
export async function lookupForSubscriber(tx: Tx, tenantId: string, subscriberId: string | null): Promise<FieldLookup | undefined> {
  const defs = await fieldDefs(tx, tenantId);
  if (defs.length === 0) return undefined;
  const values = subscriberId === null ? {} : (await valuesOf(tx, tenantId, [subscriberId])).get(subscriberId) ?? {};
  return lookupFrom(defs, values);
}

/** For a preview: each field as somebody on the list has it, or empty for the reader we know nothing about. */
export async function sampleLookup(tx: Tx, tenantId: string, known: boolean): Promise<FieldLookup> {
  const defs = await fieldDefs(tx, tenantId);
  if (!known || defs.length === 0) return lookupFrom(defs, {});
  const r = await tx.query<{ field_id: string; value: string }>(
    `SELECT f.id AS field_id, v.value FROM subscriber_fields f
      CROSS JOIN LATERAL (SELECT ${VALUE_SQL} AS value FROM subscriber_field_values v WHERE v.tenant_id = f.tenant_id AND v.field_id = f.id ORDER BY v.subscriber_id LIMIT 1) v
      WHERE f.tenant_id = $1`, [tenantId]);
  return lookupFrom(defs, Object.fromEntries(r.rows.map((x) => [x.field_id, x.value])));
}

/** Write canonical values for many people at once. The caller has parsed them; `null` clears. */
export async function writeValues(
  tx: Tx, tenantId: string, rows: readonly { subscriberId: string; fieldId: string; kind: FieldKind; value: string | null }[], at: Date,
  /** From a public form: only what is still empty is filled, and it is marked as such. */
  opts: { fromForm?: boolean } = {},
): Promise<void> {
  const gone = rows.filter((r) => r.value === null), set = rows.filter((r) => r.value !== null);
  if (gone.length > 0) await tx.query(
    `DELETE FROM subscriber_field_values v USING unnest($2::uuid[], $3::uuid[]) AS x(s, f)
      WHERE v.tenant_id = $1 AND v.subscriber_id = x.s AND v.field_id = x.f`, [tenantId, gone.map((r) => r.subscriberId), gone.map((r) => r.fieldId)]);
  if (set.length > 0) await tx.query(
    `INSERT INTO subscriber_field_values AS v (tenant_id, subscriber_id, field_id, value_text, value_num, value_date, updated_at, from_form)
     SELECT $1, x.s, x.f, CASE WHEN x.k = 'text' THEN x.v END, CASE WHEN x.k = 'number' THEN x.v::numeric END, CASE WHEN x.k = 'date' THEN x.v::date END, $6, $7
       FROM unnest($2::uuid[], $3::uuid[], $4::text[], $5::text[]) AS x(s, f, k, v)
     ON CONFLICT (tenant_id, subscriber_id, field_id) ${opts.fromForm ? 'DO NOTHING' : `DO UPDATE
        SET value_text = EXCLUDED.value_text, value_num = EXCLUDED.value_num, value_date = EXCLUDED.value_date,
            -- The same value again is no change: an automation that starts when the field is set goes by this time.
            updated_at = CASE WHEN (v.value_text, v.value_num, v.value_date) IS DISTINCT FROM (EXCLUDED.value_text, EXCLUDED.value_num, EXCLUDED.value_date) THEN EXCLUDED.updated_at ELSE v.updated_at END`}`,
    [tenantId, set.map((r) => r.subscriberId), set.map((r) => r.fieldId), set.map((r) => r.kind), set.map((r) => r.value), at, opts.fromForm ?? false]);
}

// ---- definitions ---------------------------------------------------------------------------------

function checkFieldName(raw: unknown): string {
  const name = typeof raw === 'string' ? raw.normalize('NFC').replace(/\p{Cf}/gu, '').replace(/\s+/g, ' ').trim() : '';
  if (name === '') throw new GroupError(400, 'field_name_required');
  if ([...name].length > FIELD_NAME_MAX) throw new GroupError(400, 'field_name_too_long', { max: FIELD_NAME_MAX });
  if (!isFieldName(name)) throw new GroupError(400, 'field_name_letters');
  if (RESERVED_FIELD_NAMES.has(fieldKey(name))) throw new GroupError(400, 'field_name_reserved');
  return name;
}
/** Old names count too: a message already written still points at them. */
function checkFree(defs: readonly FieldDef[], name: string, exceptId: string | null): void {
  const key = fieldKey(name);
  for (const d of defs) {
    if (d.id === exceptId) continue;
    if (fieldKey(d.name) === key) throw new GroupError(409, 'field_name_taken');
    if (d.aliases.some((a) => fieldKey(a) === key)) throw new GroupError(409, 'field_name_was', { field: d.name });
  }
}
/** Two tabs adding "city" at once meet here, before the unique index would turn the second into an error page. */
const lockFields = (tx: Tx, tenantId: string): Promise<unknown> => tx.query(`SELECT pg_advisory_xact_lock(hashtext('subscriber_fields:' || $1))`, [tenantId]);

export async function createField(tx: Tx, input: { tenantId: string; userId: string; name: unknown; kind: unknown; at: Date }): Promise<{ id: string }> {
  const name = checkFieldName(input.name);
  if (!FIELD_KINDS.includes(input.kind as FieldKind)) throw new GroupError(400, 'field_kind_required');
  await lockFields(tx, input.tenantId);
  const defs = await fieldDefs(tx, input.tenantId);
  if (defs.length >= MAX_FIELDS) throw new GroupError(409, 'field_limit', { max: MAX_FIELDS });
  checkFree(defs, name, null);
  const r = await tx.query<{ id: string }>(
    `INSERT INTO subscriber_fields (tenant_id, name, kind, position, created_by, created_at)
     VALUES ($1, $2, $3, (SELECT coalesce(max(position) + 1, 0) FROM subscriber_fields WHERE tenant_id = $1), $4, $5) RETURNING id`,
    [input.tenantId, name, input.kind, input.userId, input.at]);
  const id = r.rows[0]!.id;
  await audit(tx, { tenantId: input.tenantId, action: 'subscriber_field.created', decision: 'accepted', actorType: 'user', actorUserId: input.userId,
    subjectType: 'subscriber_field', subjectId: id, at: input.at, detail: { name, kind: input.kind } });
  return { id };
}

export async function renameField(tx: Tx, input: { tenantId: string; userId: string; id: string; name: unknown; at: Date }): Promise<boolean> {
  const name = checkFieldName(input.name);
  await lockFields(tx, input.tenantId);
  const defs = await fieldDefs(tx, input.tenantId);
  const mine = defs.find((d) => d.id === input.id);
  if (!mine) return false;
  checkFree(defs, name, input.id);
  if (mine.name === name) return true;
  const key = fieldKey(name);
  const aliases = [...mine.aliases, mine.name].filter((a, i, all) => fieldKey(a) !== key && all.findIndex((b) => fieldKey(b) === fieldKey(a)) === i);
  if (aliases.length > MAX_ALIASES) throw new GroupError(409, 'field_renamed_too_often');
  await tx.query(`UPDATE subscriber_fields SET name = $3, aliases = $4::text[]::citext[] WHERE tenant_id = $1 AND id = $2`, [input.tenantId, input.id, name, aliases]);
  await audit(tx, { tenantId: input.tenantId, action: 'subscriber_field.renamed', decision: 'accepted', actorType: 'user', actorUserId: input.userId,
    subjectType: 'subscriber_field', subjectId: input.id, at: input.at, detail: { name, was: mine.name } });
  return true;
}

export type FieldUse = {
  /** People who have a value. */
  people: number;
  /** What must change first: a smart group, a message on its way, an automation that is running or paused. */
  blocking: { kind: 'group' | 'broadcast' | 'automation'; id: string; label: string }[];
  /** What will read the fallback from now on: drafts, templates and automations that never ran. */
  affected: { kind: 'broadcast' | 'template' | 'automation'; id: string; label: string }[];
};

export async function fieldUse(tx: Tx, tenantId: string, id: string): Promise<(FieldUse & { name: string }) | null> {
  const def = (await fieldDefs(tx, tenantId)).find((d) => d.id === id);
  if (!def) return null;
  const mine = new Set([def.name, ...def.aliases].map(fieldKey));
  const names = (...texts: (string | null)[]): boolean => texts.some((t) => t !== null && fieldKeysIn(t).some((k) => mine.has(k)));
  const people = Number((await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM subscriber_field_values v JOIN subscribers s ON s.tenant_id = v.tenant_id AND s.id = v.subscriber_id
      WHERE v.tenant_id = $1 AND v.field_id = $2 AND NOT s.is_test`, [tenantId, id])).rows[0]!.n);
  const groups = await tx.query<{ id: string; name: string }>(
    `SELECT id, name::text AS name FROM groups WHERE tenant_id = $1
        AND jsonb_path_exists(rule, '$.conditions[*] ? (@.fieldId == $f)', jsonb_build_object('f', $2::uuid::text)) ORDER BY name`, [tenantId, id]);
  // "Every year on this date" starts from the field itself: without it nobody would ever get in again.
  // So does "when it is set", and a step that writes it would have nothing to write to.
  const starts = await tx.query<{ id: string; name: string }>(
    `SELECT a.id, a.name::text AS name FROM automations a WHERE a.tenant_id = $1
        AND (a.trigger_field = $2 OR EXISTS (SELECT 1 FROM automation_steps x WHERE x.tenant_id = $1 AND x.automation_id = a.id AND x.field_id = $2::text::uuid)) ORDER BY a.name`, [tenantId, id]);
  const b = await tx.query<{ id: string; status: string; subject: string; subject_b: string | null; body_text: string; design: unknown; unfinished: unknown; automation_id: string | null; automation: string | null; automation_status: string | null }>(
    `SELECT b.id, b.status::text AS status, b.subject, b.subject_b, b.body_text, b.design, b.unfinished, a.id AS automation_id, a.name::text AS automation, a.status::text AS automation_status
       FROM broadcasts b LEFT JOIN automations a ON a.tenant_id = b.tenant_id AND a.id = b.automation_id
      WHERE b.tenant_id = $1 AND (b.automation_id IS NOT NULL OR b.status IN ('draft', 'scheduled', 'sending', 'paused'))
        AND (b.subject LIKE '%{%' OR b.subject_b LIKE '%{%' OR b.body_text LIKE '%{%' OR b.design IS NOT NULL OR b.unfinished IS NOT NULL) ORDER BY b.created_at DESC`, [tenantId]);
  const t = await tx.query<{ id: string; name: string; subject: string; body_text: string; design: unknown }>(
    `SELECT id, name::text AS name, subject, body_text, design FROM templates WHERE tenant_id = $1 ORDER BY name`, [tenantId]);
  const out: FieldUse = { people, blocking: [...groups.rows.map((g) => ({ kind: 'group' as const, id: g.id, label: g.name })), ...starts.rows.map((a) => ({ kind: 'automation' as const, id: a.id, label: a.name }))], affected: [] };
  for (const x of b.rows) {
    if (!names(x.subject, x.subject_b, x.body_text, x.design === null ? null : JSON.stringify(x.design), x.unfinished === null ? null : JSON.stringify(x.unfinished))) continue;
    if (x.automation_id) {
      if (out.blocking.some((u) => u.id === x.automation_id)) continue;
      const to = x.automation_status === 'draft' ? out.affected : out.blocking;
      if (!to.some((u) => u.id === x.automation_id)) to.push({ kind: 'automation', id: x.automation_id, label: x.automation! });
    } else (x.status === 'draft' ? out.affected : out.blocking).push({ kind: 'broadcast', id: x.id, label: x.subject });
  }
  for (const x of t.rows) if (names(x.subject, x.body_text, x.design === null ? null : JSON.stringify(x.design))) out.affected.push({ kind: 'template', id: x.id, label: x.name });
  return { name: def.name, ...out };
}

/** Deletes the field with every value in it. `expectedPeople` is the count the owner was shown: more people since then means looking again. */
export async function deleteField(tx: Tx, input: { tenantId: string; userId: string; id: string; expectedPeople: unknown; at: Date }): Promise<{ people: number } | null> {
  await lockFields(tx, input.tenantId);
  const held = await tx.query(`SELECT 1 FROM subscriber_fields WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [input.tenantId, input.id]);
  if ((held.rowCount ?? 0) === 0) return null;
  const use = (await fieldUse(tx, input.tenantId, input.id))!;
  const refuse = async (reason: string, detail: Record<string, unknown>): Promise<never> => {
    await auditRefusalThrottled(tx, { tenantId: input.tenantId, action: 'subscriber_field.refused', decision: 'denied', actorType: 'user', actorUserId: input.userId,
      subjectType: 'subscriber_field', subjectId: input.id, at: input.at, detail: { reason } });
    throw new GroupError(409, reason, detail);
  };
  if (use.blocking.length > 0) await refuse('field_in_use', { blocking: use.blocking });
  if (input.expectedPeople !== use.people) await refuse('review_changed', { people: use.people });
  await tx.query(`DELETE FROM subscriber_fields WHERE tenant_id = $1 AND id = $2`, [input.tenantId, input.id]);
  await audit(tx, { tenantId: input.tenantId, action: 'subscriber_field.deleted', decision: 'accepted', actorType: 'user', actorUserId: input.userId,
    subjectType: 'subscriber_field', subjectId: input.id, at: input.at, detail: { name: use.name, people: use.people } });
  return { people: use.people };
}

/** The owner's typed values for one person, checked against the kinds. Refuses the whole set on the first bad one. */
export function readValues(defs: readonly FieldDef[], raw: unknown): { fieldId: string; kind: FieldKind; name: string; value: string | null }[] {
  if (raw === undefined || raw === null) return [];
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new GroupError(400, 'field_value_invalid');
  return Object.entries(raw as Record<string, unknown>).map(([id, v]) => {
    const d = defs.find((x) => x.id === id);
    if (!d) throw new GroupError(400, 'field_not_found');
    const r = parseFieldValue(d.kind, v);
    if (!r.ok) throw new GroupError(400, 'field_value_invalid', { fieldId: id, problem: r.problem });
    return { fieldId: id, kind: d.kind, name: d.name, value: r.value };
  });
}
