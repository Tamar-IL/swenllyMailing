/**
 * apps/api/src/domain/delivery/storageAccount.ts — architecture §3.1: "one function decides which
 * account, and it is the only new decision" the Drive connection tier adds to the Sharing Engine.
 *
 * Shaped deliberately like `lanes.ts`'s `chooseFor` — a readable decision table, not a chain of
 * ad-hoc checks — so a reviewer can see the whole fallback order in one function.
 */
import type { Tx } from '../../db/pool.ts';
import { findActiveStorageAccount, type StorageAccountRow } from '../../db/repositories/files.ts';
import { findCustomerDriveAccount } from '../../db/repositories/storageAccounts.ts';

export type AccountChoice = {
  account: StorageAccountRow;
  kind: 'customer_drive' | 'central';
  /** Set only when a customer_drive PREFERENCE could not be honoured this time (§3.4). */
  degradedFrom?: 'customer_drive';
  reason: 'tenant_preference' | 'customer_unavailable' | 'default';
  /** UX §5.2's `{ownerDriveEmail}` — carried alongside the account, not re-derived by the caller. */
  ownerDriveEmail?: string;
};

/** R13-3's central lookup, `AND tenant_id IS NULL` already baked into `findActiveStorageAccount`. */
export async function findCentralPrivateShareAccount(tx: Tx): Promise<StorageAccountRow | null> {
  return findActiveStorageAccount(tx, 'gdrive', 'private_share');
}

/**
 * The whole feature's decision, in one place. `settings.fileStorage` is the tenant's PREFERENCE
 * (architecture §3.1) — never a hard requirement, because a dead/absent customer connection must
 * still fall back to a real delivery (§3.4), not to an apology.
 */
export async function resolvePrivateShareAccount(
  tx: Tx, tenantId: string, fileStorage: 'central' | 'customer_drive',
): Promise<AccountChoice | null> {
  if (fileStorage === 'customer_drive') {
    const own = await findCustomerDriveAccount(tx, tenantId); // status='active' ONLY
    if (own) {
      return {
        account: { id: own.id, provider: 'gdrive', rootFolderId: own.rootFolderId },
        kind: 'customer_drive', reason: 'tenant_preference',
        ...(own.accountEmail ? { ownerDriveEmail: own.accountEmail } : {}),
      };
    }
    const central = await findCentralPrivateShareAccount(tx);
    return central
      ? { account: central, kind: 'central', degradedFrom: 'customer_drive', reason: 'customer_unavailable' }
      : null;
  }
  const central = await findCentralPrivateShareAccount(tx);
  return central ? { account: central, kind: 'central', reason: 'default' } : null;
}
