/**
 * apps/api/src/domain/publicapi/add.ts — adding one person through the API.
 *
 * THERE IS NO SHORTCUT. The person goes through `manualAdd`, the same door as "add one person" on the screen: the owner's
 * statement about where the address came from, the block lists, the plan's limits, one invitation per address, and then a
 * confirmation mail that only the person can answer. Nothing here can say "already agreed", and someone who left, bounced or
 * is blocked is not written to and not brought back, under any spelling of their address (`import/classify.ts`).
 */
import type { Tx } from '../../db/pool.ts';
import { GroupError, lockUsableGroup } from '../groups/service.ts';
import { cleanName, normaliseEmail } from '../import/normalise.ts';
import { ImportError, manualAdd, manualDigest, validateAttestation, type ImportDeps } from '../import/service.ts';
import { invitesOpen } from './invites.ts';
import { fieldDefs, readValues } from '../people/fields.ts';

export type AddResult =
  | { kind: 'invited'; email: string }
  | { kind: 'exists'; id: string; status: 'ACTIVE' | 'PENDING' }
  | { kind: 'left'; id: string; status: 'UNSUBSCRIBED' | 'BOUNCED' }
  | { kind: 'refused'; code: 'not_invitable' | 'invites_paused' | 'account_not_ready' | 'trial_review_pending' | 'plan_limit' };

export async function addPerson(tx: Tx, deps: ImportDeps, input: {
  tenantId: string; userId: string; ownerEmail: string; email: unknown; name: unknown; consent: { attest: unknown; basis: unknown; note: unknown };
  fields: unknown; groupId: string | null; reserveAdd: () => Promise<void>;
}): Promise<AddResult> {
  const attestation = { attest: input.consent.attest, consentBasis: input.consent.basis, consentNote: input.consent.note };
  validateAttestation(attestation);
  const mail = normaliseEmail(typeof input.email === 'string' ? input.email : '');
  if (!mail.ok) throw new ImportError(400, 'invalid_email');
  if (input.name !== undefined && input.name !== null && typeof input.name !== 'string') throw new GroupError(400, 'name_invalid');
  const name = typeof input.name === 'string' ? cleanName(input.name, 100) : null;

  // Somebody the owner already has: the answer is on the owner's own screen, so it costs no probe of the block lists.
  const held = await tx.query<{ id: string; status: 'ACTIVE' | 'PENDING' | 'UNSUBSCRIBED' | 'BOUNCED' }>(
    `SELECT id, status::text AS status FROM subscribers WHERE tenant_id = $1 AND email = $2::citext AND NOT is_test`, [input.tenantId, mail.email]);
  const known = held.rows[0];
  if (known) return known.status === 'ACTIVE' || known.status === 'PENDING' ? { kind: 'exists', id: known.id, status: known.status } : { kind: 'left', id: known.id, status: known.status };

  // One open question to a mailbox: `ruth+1@`, `ruth+2@` … must not be a way to send the same person mail after mail.
  const asked = await tx.query(`SELECT 1 FROM subscribers WHERE tenant_id = $1 AND address_key = address_key($2) AND status = 'PENDING' AND NOT is_test LIMIT 1`, [input.tenantId, mail.email]);
  if ((asked.rowCount ?? 0) > 0) return { kind: 'refused', code: 'not_invitable' };

  const values = readValues(await fieldDefs(tx, input.tenantId), input.fields).filter((v) => v.value !== null);
  let groupName: string | null = null;
  if (input.groupId !== null) {
    await lockUsableGroup(tx, input.tenantId, input.groupId);
    groupName = (await tx.query<{ name: string }>(`SELECT name::text AS name FROM groups WHERE tenant_id = $1 AND id = $2`, [input.tenantId, input.groupId])).rows[0]!.name;
  }
  await input.reserveAdd();
  if (!(await invitesOpen(tx, deps.queue, input.tenantId, deps.clock.now()))) return { kind: 'refused', code: 'invites_paused' };

  // The digest says "this address, and it is new". Anything else (blocked, invited before, our own address) no longer matches,
  // so `manualAdd` refuses, and meters the question like any other look at the block lists.
  const out = await manualAdd(tx, deps, {
    tenantId: input.tenantId, userId: input.userId, ownerEmail: input.ownerEmail,
    body: { ...attestation, email: mail.email, name, reviewDigest: manualDigest(mail.email, name, 'new') },
  });
  if (!out.ok) {
    if (out.reason === 'trial_review_pending') return { kind: 'refused', code: 'trial_review_pending' };
    if (out.reason === 'commit_unavailable') return { kind: 'refused', code: 'account_not_ready' };
    if (out.reason === 'review_changed' || out.reason === 'not_addable') return { kind: 'refused', code: 'not_invitable' };
    return { kind: 'refused', code: 'plan_limit' };
  }
  await tx.query(`UPDATE import_batches SET via_api = true WHERE tenant_id = $1 AND id = $2`, [input.tenantId, out.batch.id]);
  // Written on the list's one row, before the job that creates the person runs: same transaction, same rules as a file's columns.
  if (values.length > 0 || groupName !== null) {
    await tx.query(`UPDATE import_rows SET field_values = $3::jsonb, group_value = $4 WHERE tenant_id = $1 AND batch_id = $2`,
      [input.tenantId, out.batch.id, values.length > 0 ? JSON.stringify(Object.fromEntries(values.map((v) => [v.fieldId, v.value]))) : null, groupName]);
  }
  return { kind: 'invited', email: mail.email };
}
