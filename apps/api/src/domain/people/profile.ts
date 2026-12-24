/**
 * apps/api/src/domain/people/profile.ts — one person: the details the owner may change, and the ones they may not.
 *
 * Name, fields and the private note are the owner's own words about someone. The address, the status and the consent
 * record are not editable anywhere: they are evidence of what that person did.
 */
import type { Tx } from '../../db/pool.ts';
import { audit } from '../audit/log.ts';
import { GroupError } from '../groups/service.ts';
import { fieldDefs, readValues, valuesOf, writeValues } from './fields.ts';

export const NAME_MAX = 100;
export const NOTE_MAX = 2000;

export type Profile = {
  groups: { id: string; name: string; smart: boolean }[];
  fields: Record<string, string>;
  lastSentAt: string | null;
  /** Details typed into a public form and not touched since: `name`, or a field's id. */
  fromForm: string[];
  /** `null` also for a member: the note is the owner's own, and a member is told only that it is not shown to them. */
  note: string | null; noteAt: string | null;
};

export async function readProfile(tx: Tx, tenantId: string, id: string, owner: boolean): Promise<Profile | null> {
  const r = await tx.query<{ owner_note: string | null; owner_note_at: Date | null; last_sent_at: Date | null; from_form: string[]; groups: Profile['groups'] }>(
    `SELECT s.owner_note, s.owner_note_at, s.last_sent_at,
            CASE WHEN s.name_from_form THEN ARRAY['name'] ELSE '{}'::text[] END
              || ARRAY(SELECT v.field_id::text FROM subscriber_field_values v WHERE v.tenant_id = s.tenant_id AND v.subscriber_id = s.id AND v.from_form) AS from_form,
            coalesce((SELECT jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'smart', g.rule IS NOT NULL) ORDER BY g.name)
               FROM group_members m JOIN groups g ON g.tenant_id = m.tenant_id AND g.id = m.group_id
              WHERE m.tenant_id = s.tenant_id AND m.subscriber_id = s.id AND g.owner_saved_at IS NOT NULL AND g.archived_at IS NULL), '[]'::jsonb) AS groups
       FROM subscribers s WHERE s.tenant_id = $1 AND s.id = $2`, [tenantId, id]);
  const row = r.rows[0];
  if (!row) return null;
  return {
    groups: row.groups, fields: (await valuesOf(tx, tenantId, [id])).get(id) ?? {}, fromForm: row.from_form, lastSentAt: row.last_sent_at?.toISOString() ?? null,
    note: owner ? row.owner_note : null, noteAt: owner ? row.owner_note_at?.toISOString() ?? null : null,
  };
}

const oneLine = (s: string): string => s.normalize('NFC').replace(/\p{Cf}/gu, '').replace(/[\p{Cc}\u2028\u2029]/gu, ' ').replace(/\s+/g, ' ').trim();

/** Changes only what the body names. The log says WHICH details changed, not what they said: it outlives the person's row. */
export async function editSubscriber(
  tx: Tx, input: { tenantId: string; userId: string; id: string; body: Record<string, unknown>; at: Date },
): Promise<boolean> {
  const { tenantId, id, body, at } = input;
  const cur = await tx.query<{ name: string | null; note: string | null }>(
    `SELECT display_name AS name, owner_note AS note FROM subscribers WHERE tenant_id = $1 AND id = $2 AND NOT is_test FOR UPDATE`, [tenantId, id]);
  const row = cur.rows[0];
  if (!row) return false;

  let name = row.name, note = row.note;
  if ('name' in body) {
    if (body['name'] !== null && typeof body['name'] !== 'string') throw new GroupError(400, 'name_invalid');
    name = oneLine(body['name'] ?? '') || null;
    if (name !== null && name.length > NAME_MAX) throw new GroupError(400, 'name_too_long', { max: NAME_MAX });
  }
  if ('note' in body) {
    if (body['note'] !== null && typeof body['note'] !== 'string') throw new GroupError(400, 'note_invalid');
    note = (body['note'] ?? '').normalize('NFC').replace(/\r\n?/g, '\n').replace(/[^\P{Cc}\n]/gu, '').trim() || null;
    if (note !== null && note.length > NOTE_MAX) throw new GroupError(400, 'note_too_long', { max: NOTE_MAX });
  }
  const wanted = readValues(await fieldDefs(tx, tenantId), body['fields']);
  const now = (await valuesOf(tx, tenantId, [id])).get(id) ?? {};
  const moved = wanted.filter((w) => (now[w.fieldId] ?? null) !== w.value);

  const changed = [...(name !== row.name ? ['name'] : []), ...(note !== row.note ? ['note'] : [])];
  if (changed.length === 0 && moved.length === 0) return true;
  if (changed.length > 0) await tx.query(
    `UPDATE subscribers SET display_name = $3, owner_note = $4, owner_note_at = CASE WHEN owner_note IS DISTINCT FROM $4 THEN $5::timestamptz ELSE owner_note_at END
      WHERE tenant_id = $1 AND id = $2`, [tenantId, id, name, note, at]);
  await writeValues(tx, tenantId, moved.map((m) => ({ subscriberId: id, fieldId: m.fieldId, kind: m.kind, value: m.value })), at);
  await audit(tx, { tenantId, action: 'subscriber.edited', decision: 'accepted', actorType: 'user', actorUserId: input.userId, subscriberId: id, at,
    detail: { changed, fields: moved.map((m) => m.name) } });
  return true;
}
