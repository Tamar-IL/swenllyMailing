/**
 * GOOGLE_DRIVE_ROOT_FOLDER_ID reaches the central storage account. Before this, provisioning wrote
 * the literal 'root' and ON CONFLICT never updated it, so the operator's required, validated
 * folder was silently replaced by Drive's root (CLAUDE.md §3, "implemented is not wired", applied
 * to a VALUE).
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTestApp, type TestApp } from '../helpers/app.ts';
import { provisionTenant } from '../../src/domain/tenant/provision.ts';
import { resolvePrivateShareAccount } from '../../src/domain/delivery/storageAccount.ts';

describe('provisioning carries the configured Drive root folder to the central account', () => {
  let t: TestApp;
  const webhookForwardUrl = 'https://app.swenlly.test/hooks/inbound/test-inbound-path-secret';
  const input = (slug: string, rootFolderId?: string | null) => ({
    slug, displayName: 'Folder Co', ownerEmail: `owner@${slug}.example`, ownerPassword: 'a-strong-password-123',
    platformMailDomain: t.config.platformMailDomain, webhookForwardUrl,
    ...(rootFolderId !== undefined ? { rootFolderId } : {}),
  });
  const centralRoot = (tenantId: string) => t.db.withTenant(tenantId, async (tx) =>
    (await resolvePrivateShareAccount(tx, tenantId, 'central'))?.account.rootFolderId);

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    t = await createTestApp({ label: 'rootfolder' });
  });
  after(async () => { await t?.drop(); });

  it('writes rootFolderId to the central row, and the engine\'s account ref carries it', async () => {
    const { tenantId } = await provisionTenant(t.db, t.inbound, input('folderco', 'folder-xyz'));
    const row = await t.db.withSystem(async (tx) => (await tx.query<{ root_folder_id: string }>(
      `SELECT root_folder_id FROM storage_accounts
        WHERE provider='gdrive' AND credential_ref='GOOGLE_OAUTH_REFRESH_TOKEN'`)).rows[0]);
    assert.equal(row?.root_folder_id, 'folder-xyz');
    assert.equal(await centralRoot(tenantId), 'folder-xyz');
  });

  it('a changed value takes effect on the next provisioning (ON CONFLICT updates it)', async () => {
    const { tenantId } = await provisionTenant(t.db, t.inbound, input('folderco2', 'folder-two'));
    assert.equal(await centralRoot(tenantId), 'folder-two');
  });

  it('null (fake provider / dev) keeps Drive\'s own root alias', async () => {
    const { tenantId } = await provisionTenant(t.db, t.inbound, input('folderco3', null));
    assert.equal(await centralRoot(tenantId), 'root');
  });
});
