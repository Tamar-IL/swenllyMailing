/**
 * domain/import/keyring.ts — the HMAC keyring boot interlock (QA B-1 / AppSec M-2).
 *
 * The re-invite tombstones and the platform block list are keyed by HMAC under `CONTACT_HMAC_KEYS`.
 * Dropping a key id that rows still reference makes every lookup under it answer "not found": the
 * people who said "I never asked" would classify `new` and be invited again, silently. So a database
 * that references a key id the config no longer has REFUSES TO START (`ConfigError`, exit 78).
 */
import type { Db } from '../../db/pool.ts';
import type { Clock } from '../../lib/clock.ts';
import { ConfigError } from '../../lib/errors.ts';
import { missingKeyIds, type ContactHmacRing } from '../../lib/contactHmac.ts';

/**
 * Key ids still referenced by a live row. `contact_attempts` is tenant-class under FORCED row
 * security, so a single cross-tenant query (even a SECURITY DEFINER function) sees NOTHING without a
 * tenant set: the check would pass on every database. Each tenant is therefore read under its own
 * context; the platform block list (no row security, no grants) is read through its function.
 */
export async function keyIdsInUse(db: Db, clock: Clock): Promise<string[]> {
  const now = clock.now();
  const ids = new Set<string>();
  const tenants = await db.withSystem(async (tx) => {
    for (const r of (await tx.query<{ key_id: string }>(`SELECT key_id FROM import_hmac_key_ids_in_use($1::timestamptz)`, [now])).rows) ids.add(r.key_id);
    return (await tx.query<{ id: string }>(`SELECT id FROM tenants ORDER BY created_at`)).rows.map((r) => r.id);
  });
  for (const tenantId of tenants) {
    await db.withTenant(tenantId, async (tx) => {
      for (const r of (await tx.query<{ key_id: string }>(
        `SELECT DISTINCT key_id FROM contact_attempts WHERE retain_until >= $1::timestamptz`, [now])).rows) ids.add(r.key_id);
    });
  }
  return [...ids];
}

export async function assertKeyringCoversDatabase(db: Db, ring: ContactHmacRing, clock: Clock): Promise<void> {
  const missing = missingKeyIds(ring, await keyIdsInUse(db, clock));
  if (missing.length > 0) {
    throw new ConfigError(
      `invalid configuration:\n  - CONTACT_HMAC_KEYS no longer has key id(s) ${missing.join(', ')} that the database still references; `
      + 'restore them (addresses that objected or were already invited would be re-invited otherwise)', { issues: ['CONTACT_HMAC_KEYS'] });
  }
}
