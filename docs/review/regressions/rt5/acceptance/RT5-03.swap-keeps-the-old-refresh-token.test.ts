/**
 * RT5-03 (AI Red Team, pass 5 — **High**) — *connecting a different Google account over an
 * existing one ("החלפת חשבון") retires the old row, tells the owner it was replaced, and keeps
 * that account's refresh token sealed in the vault and LIVE at Google. Forever.*
 *
 * Architecture §1.6, last row, is unambiguous: a swap is "treated as *disconnect-then-connect*:
 * the old account is retired **and its token revoked and destroyed by the same path as §2.5**".
 * `domain/integrations/driveConnect.ts#handleCallback` does the first half (`retireCustomerDrive
 * Account` + an `integration.disconnected` audit row) and none of the second: no
 * `revoke_storage_credential` job is enqueued, `storage_account_secrets` is never deleted, and
 * `POST /revoke` is never called. Compare `#disconnect` a few lines below, which does all three.
 *
 * It is not inert paperwork, because nothing on the credential path checks status either:
 * `driveCredentials.ts#resolveAccessToken` → `getAccountIdentity` reads `id, tenant_id, kind,
 * status` and branches only on `kind`. This test mints a working access token for the
 * swapped-out account after the swap, from the vault, on demand — i.e. Swenlly retains, and can
 * still use, a credential to a Google account the owner believes they detached.
 *
 * Two ordinary product events reach this state, neither of them adversarial:
 *   - the UX §6.6 swap dialog ("זה יחליף את החשבון המחובר כרגע"), and
 *   - an owner double-submitting the connect flow (two authorize round-trips, two callbacks) —
 *     both land as "connected", and the vault quietly holds two live customer credentials.
 * Repeat N times and the vault holds N live refresh tokens for one tenant, all invisible to the
 * settings screen, none of them revocable by any product surface: `#disconnect` resolves exactly
 * one account (`findAnyCustomerDriveAccount`, newest first) and can never reach the others.
 *
 * CORRECTED INVARIANT: after a swap, the previous account holds no vault row, `POST /revoke` has
 * been called for it, and its credential can no longer be resolved.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp, url } from '../../../../../apps/api/test/helpers/db.ts';
import { createTenant } from '../../../../../apps/api/test/helpers/app.ts';
import { signIn, api, type Session } from '../../../../../apps/api/test/helpers/dashboard.ts';
import { createDriveTestApp, type DriveTestApp } from '../../../../../apps/api/test/helpers/driveApp.ts';
import { seedStorageAccounts } from '../../../../../apps/api/test/helpers/files.ts';
import { buildDriveIntegrationPorts } from '../../../../../apps/api/src/composition.ts';
import { createDriveTokenProvider } from '../../../../../apps/api/src/domain/integrations/driveCredentials.ts';

async function callbackQuery(authorizeUrl: string): Promise<string> {
  const res = await fetch(authorizeUrl, { redirect: 'manual' });
  assert.equal(res.status, 302);
  return new URL(res.headers.get('location')!).search;
}

/** A raw `swenlly_secrets` client — the vault has no "count everything" repository helper, and
 *  this is the same test-only escape hatch `acceptance/drive-connect.test.ts` already uses. */
async function vaultRows(t: DriveTestApp): Promise<string[]> {
  const pgMod = await import('pg');
  const client = new pgMod.default.Client({ connectionString: url('swenlly_secrets', t.database) });
  await client.connect();
  try {
    const r = await client.query<{ storage_account_id: string }>(
      `SELECT storage_account_id FROM storage_account_secrets`);
    return r.rows.map((row) => row.storage_account_id);
  } finally { await client.end(); }
}

describe('RT5-03: a swapped-out Google account keeps no credential', () => {
  let t: DriveTestApp; let shop: Awaited<ReturnType<typeof createTenant>>; let owner: Session;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    t = await createDriveTestApp({ label: 'rt5-03' });
    await seedStorageAccounts(t.db);
    shop = await createTenant(t.db, 'rt5three');
    owner = await signIn(t, shop);
  });
  after(async () => { await t?.drop(); });

  it('connecting a second account revokes and destroys the first account\'s refresh token', async () => {
    const connect = async (accountKey: string) => {
      t.server.nextAccount(accountKey, { email: `${accountKey}@gmail.example` });
      const start = await api<{ authorizeUrl: string }>(t, owner, 'POST', '/api/integrations/drive/connect');
      const res = await api(t, owner, 'GET', `/api/integrations/drive/callback${await callbackQuery(start.body.authorizeUrl)}`);
      assert.equal(res.status, 303);
    };

    await connect('first-account');
    const firstId = (await t.db.withTenant(shop.id, (tx) => tx.query<{ id: string }>(
      `SELECT id FROM storage_accounts WHERE tenant_id=$1 AND kind='customer_drive'`, [shop.id]))).rows[0]!.id;
    assert.deepEqual(await vaultRows(t), [firstId], 'setup check: the first account is sealed in the vault');

    const revokesBefore = t.server.requests.filter((r) => r.url.startsWith('/revoke')).length;
    await connect('second-account');
    await t.app.worker.drain();
    const revokesAfter = t.server.requests.filter((r) => r.url.startsWith('/revoke')).length;

    const retired = (await t.db.withTenant(shop.id, (tx) => tx.query<{ status: string }>(
      `SELECT status::text AS status FROM storage_accounts WHERE tenant_id=$1 AND id=$2`,
      [shop.id, firstId]))).rows[0]!;
    assert.equal(retired.status, 'retired', 'setup check: the swap did retire the old row');

    assert.ok(revokesAfter > revokesBefore,
      'the swap never called POST /revoke for the account it just replaced: `handleCallback`\'s '
      + 'swap branch retires the row and audits `integration.disconnected`, but — unlike '
      + '`#disconnect` — it enqueues no `revoke_storage_credential` job, so the grant stays live '
      + 'at Google (architecture §1.6: "revoked and destroyed by the same path as §2.5")');

    assert.ok(!(await vaultRows(t)).includes(firstId),
      'the swapped-out account\'s refresh token is still sealed in `storage_account_secrets` and '
      + 'no product surface can ever reach it again: `#disconnect` resolves only the NEWEST '
      + 'customer_drive row');

    const dip = buildDriveIntegrationPorts(t.config);
    const resolve = createDriveTokenProvider({
      db: t.db, clock: t.clock, kms: dip.kms, oauth: dip.driveOAuth, central: null,
    });
    await assert.rejects(
      () => resolve(firstId),
      'a RETIRED account still mints a working access token on demand: neither '
      + '`resolveAccessToken` nor `getAccountIdentity` looks at `storage_accounts.status`, so '
      + '"retired" is a fact about lane selection only, never about the credential');
  });
});
