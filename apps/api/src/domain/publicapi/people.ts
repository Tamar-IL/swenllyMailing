/** apps/api/src/domain/publicapi/people.ts — one person, by id, as the list shows them. The owner's private note is never part of it. */
import type { Tx } from '../../db/pool.ts';
import { readProfile } from '../people/profile.ts';

export type PersonFacts = {
  id: string; email: string; name: string | null; status: 'ACTIVE' | 'PENDING' | 'UNSUBSCRIBED' | 'BOUNCED';
  createdAt: string; activatedAt: string | null; unsubscribedAt: string | null; groups: { id: string; name: string }[]; fields: Record<string, string>;
};

export async function readPerson(tx: Tx, tenantId: string, id: string): Promise<PersonFacts | null> {
  const r = await tx.query<{ email: string; name: string | null; status: PersonFacts['status']; created_at: Date; activated_at: Date | null; unsubscribed_at: Date | null }>(
    `SELECT email::text AS email, display_name AS name, status::text AS status, created_at, activated_at, unsubscribed_at
       FROM subscribers WHERE tenant_id = $1 AND id = $2 AND NOT is_test`, [tenantId, id]);
  const row = r.rows[0], profile = row ? await readProfile(tx, tenantId, id, false) : null;
  if (!row || !profile) return null;
  return { id, email: row.email, name: row.name, status: row.status, createdAt: row.created_at.toISOString(), activatedAt: row.activated_at?.toISOString() ?? null,
    unsubscribedAt: row.unsubscribed_at?.toISOString() ?? null, groups: profile.groups, fields: profile.fields };
}
