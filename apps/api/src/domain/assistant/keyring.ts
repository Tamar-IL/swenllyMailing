/**
 * domain/assistant/keyring.ts — the provider-id key set's boot interlock (doc 20 section 6.6, mirroring `import/keyring.ts`).
 *
 * `safety_identifier` and `prompt_cache_key` are HMACs under `ASSISTANT_PROVIDER_ID_KEYS[<the conversation's recorded key id>]`, so they
 * stay stable for the conversation's whole life across a rotation (a new key is added and made current: new conversations use it, live
 * ones keep theirs). A key set that DROPS an id an active conversation still records would silently change that owner's ids mid-conversation
 * (a fresh cache line, and OpenAI's abuse attribution split in two), so the process REFUSES TO START instead (`ConfigError`, exit 78).
 * Archived conversations make no calls, so only active ones count; `fake` is what the scripted provider records and is never a real key.
 */
import type { Db } from '../../db/pool.ts';
import { ConfigError } from '../../lib/errors.ts';

export const FAKE_PROVIDER_KEY_ID = 'fake';

/** Pure: the recorded key ids the configured set no longer has (the scripted provider's `fake` aside). */
export function missingProviderKeyIds(keys: Readonly<Record<string, string>>, inUse: readonly string[]): string[] {
  return [...new Set(inUse)].filter((id) => id !== FAKE_PROVIDER_KEY_ID && !(id in keys)).sort();
}

/** NOTE: one transaction per tenant at boot, so boot cost is O(tenants); acceptable at the current scale, revisit with a single system-role read if tenants reach the thousands. */
/** Same tenant-by-tenant read as `import/keyring.ts` (the table is tenant-class under FORCED row security; one cross-tenant query would see nothing). */
export async function providerKeyIdsInUse(db: Db): Promise<string[]> {
  const tenants = await db.withSystem(async (tx) => (await tx.query<{ id: string }>(`SELECT id FROM tenants ORDER BY created_at`)).rows.map((r) => r.id));
  const ids = new Set<string>();
  for (const tenantId of tenants) {
    await db.withTenant(tenantId, async (tx) => {
      for (const r of (await tx.query<{ k: string }>(`SELECT DISTINCT provider_id_key_id AS k FROM assistant_conversations WHERE status = 'active'`)).rows) ids.add(r.k);
    });
  }
  return [...ids];
}

export async function assertProviderIdKeysCoverDatabase(db: Db, keys: Readonly<Record<string, string>>): Promise<void> {
  const missing = missingProviderKeyIds(keys, await providerKeyIdsInUse(db));
  if (missing.length > 0) {
    throw new ConfigError(
      `invalid configuration:\n  - ASSISTANT_PROVIDER_ID_KEYS no longer has key id(s) ${missing.join(', ')} that live assistant conversations still record; `
      + 'restore them (those owners\' provider ids would change mid-conversation otherwise)', { issues: ['ASSISTANT_PROVIDER_ID_KEYS'] });
  }
}
