/**
 * AC-F7 — "Every share decision is written to the audit log (sender, DMARC result, allowlist/
 * confirm status, file, tenant, timestamp) and is queryable as **'who has received this file'**."
 *
 * Two halves, and they fail differently, so they are tested separately:
 *
 *   - the LOG: one row per decision, carrying all six named fields, append-only, and covering the
 *     refusals too — "nothing happened" is exactly the outcome an owner needs to see and an
 *     auditor needs proved;
 *   - the QUERY: `v_file_recipients`, read under RLS, is the screen in UX §2.7 ("מי קיבל את
 *     הקובץ הזה"), and it must answer across a rotation without the owner knowing rotation exists.
 *
 * The pacing test lives here too, because pacing is the one mechanism whose whole job is to be
 * INVISIBLE in the audit trail: a paced grant must produce no decision row at all until it lands.
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import {
  copies, fileRecipients, makeSubscriber, seedStorageAccounts, shares, uploadTestFile,
} from '../helpers/files.ts';
import { auditRows } from '../helpers/assertAudit.ts';
import { manualClock } from '../../src/lib/clock.ts';
import { scenarios } from '../../src/adapters/fakes/scenarios.ts';
import type { Db } from '../../src/db/pool.ts';

const MB = 1_000_000;
const BIG = 50 * MB;

/**
 * A `customer_drive` `storage_accounts` row, seeded directly exactly as a real OAuth connect
 * callback leaves one (same pattern as `drive-lane-resolution.test.ts`, kept local to this file
 * since this AC only needs it once, to prove `storage_kind` threads the account kind through).
 */
async function seedCustomerDrive(db: Db, tenantId: string): Promise<void> {
  await db.withTenant(tenantId, async (tx) => {
    await tx.query(
      `INSERT INTO storage_accounts (
         provider, kind, display_name, credential_ref, status, tenant_id, external_account_id,
         account_email, granted_scopes, connected_at
       ) VALUES (
         'gdrive', 'customer_drive', 'test customer drive', $1, 'active', $2, $3,
         'owner@customer-drive.example'::citext,
         ARRAY['openid','email','https://www.googleapis.com/auth/drive.file'], now()
       )`,
      [`db:storage_account_secrets/${tenantId}`, tenantId, `sub-${tenantId}`]);
  });
  await db.withSystem((tx) => tx.query(
    `UPDATE tenants SET file_storage='customer_drive' WHERE id=$1`, [tenantId]));
}

describe('AC-F7: every share decision is logged, with all six fields', () => {
  let t: TestApp; let shop: TestTenant;
  let small: Awaited<ReturnType<typeof uploadTestFile>>;
  let big: Awaited<ReturnType<typeof uploadTestFile>>;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({
      label: 'acf7',
      env: { RATE_LIMIT_SENDER: '500', RATE_LIMIT_SENDER_TENANT: '500', RATE_LIMIT_FILE: '500' },
    });
    await seedStorageAccounts(t.db);
    shop = await createTenant(t.db, 'shop');
    await makeSubscriber(t.db, shop.id, 'member@example.com');
    small = await uploadTestFile(t, shop, { name: 'small.pdf', sizeBytes: 2 * MB });
    big = await uploadTestFile(t, shop, { name: 'big.pdf', sizeBytes: BIG });

    // One of each decision the owner can see: a grant on each lane, a confirm, and a refusal.
    await deliverInbound(t, {
      to: shop.address(`+file-${small.requestToken}`), from: 'member@example.com', body: '',
      messageId: '<f7-attach>',
    });
    await deliverInbound(t, {
      to: shop.address(`+file-${big.requestToken}`), from: 'member@example.com', body: '',
      messageId: '<f7-share>',
    });
    await deliverInbound(t, {
      to: shop.address(`+file-${small.requestToken}`), from: 'stranger@elsewhere.example', body: '',
      messageId: '<f7-confirm>',
    });
    await deliverInbound(t, {
      to: shop.address('+file-zzzzzzzzzzzzzzzzzzzzzzzzzz'), from: 'member@example.com', body: '',
      messageId: '<f7-reject>',
    });
  });
  after(async () => { await t?.drop(); });

  it('a grant carries sender, DMARC result, trust basis, file, tenant and timestamp', async () => {
    const row = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{
      actor_email: string; dmarc_result: string; trust_basis: string; file_id: string;
      tenant_id: string; occurred_at: Date; decision: string; detail: Record<string, unknown>;
    }>(
      `SELECT actor_email::text AS actor_email, dmarc_result::text AS dmarc_result, trust_basis,
              file_id, tenant_id, occurred_at, decision, detail
         FROM audit_log
        WHERE tenant_id=$1 AND action='file_share.granted' AND file_id=$2
        ORDER BY occurred_at LIMIT 1`, [shop.id, small.file.id])).rows[0]);

    assert.ok(row, 'the attachment grant must be on the record');
    assert.equal(row.actor_email, 'member@example.com');   // sender
    assert.equal(row.dmarc_result, 'pass');                // DMARC result
    assert.equal(row.trust_basis, 'subscriber');           // allowlist/confirm status
    assert.equal(row.file_id, small.file.id);              // file
    assert.equal(row.tenant_id, shop.id);                  // tenant
    assert.ok(row.occurred_at instanceof Date);            // timestamp
    assert.equal(row.decision, 'granted');
    assert.equal((row.detail as { lane?: string }).lane, 'attachment');
  });

  it('the refusals are logged too — "nothing happened" is the outcome that needs proving', async () => {
    const actions = (await auditRows(t.db, shop.id)).map((r) => r.action);
    for (const expected of [
      'file.uploaded', 'file.lane_prepared', 'file_request.received', 'file_share.granted',
      'file_request.confirm_sent', 'file_request.rejected', 'file_copy.rotated',
    ]) {
      assert.ok(actions.includes(expected), `missing an audit row for ${expected}`);
    }
  });

  it('a confirm-first decision records WHY the file was withheld', async () => {
    const row = (await auditRows(t.db, shop.id)).find((r) => r.action === 'file_request.confirm_sent')!;
    assert.equal(row.decision, 'denied');
    assert.equal(row.actorEmail, 'stranger@elsewhere.example');
    assert.equal(row.dmarcResult, 'pass', 'they WERE verified — they were just unknown');
    assert.equal((row.detail as { policy?: string }).policy, 'confirm');
  });

  it('the log is append-only — a decision cannot be edited or erased', async () => {
    await assert.rejects(
      () => t.db.withTenant(shop.id, (tx) => tx.query(
        `UPDATE audit_log SET decision='denied' WHERE tenant_id=$1 AND action='file_share.granted'`,
        [shop.id])));
    await assert.rejects(
      () => t.db.withTenant(shop.id, (tx) => tx.query(
        `DELETE FROM audit_log WHERE tenant_id=$1`, [shop.id])));
  });

  it('"who has received this file" answers per file, under RLS', async () => {
    const forSmall = await fileRecipients(t.db, shop.id, small.file.id);
    assert.deepEqual(forSmall.map((r) => r.recipient), ['member@example.com']);
    assert.equal(forSmall[0]!.laneId, 'attachment');
    assert.equal(forSmall[0]!.trustBasis, 'subscriber');
    // Regression guard (migration 0217): the attachment lane writes no `file_shares` row, so it
    // has no storage account either — NULL is the truthful answer, same as copy_id/copy_state.
    assert.equal(forSmall[0]!.storageKind, null, 'the attachment lane has no provider object');

    const forBig = await fileRecipients(t.db, shop.id, big.file.id);
    assert.deepEqual(forBig.map((r) => r.recipient), ['member@example.com']);
    assert.equal(forBig[0]!.laneId, 'private_share');
    assert.equal(forBig[0]!.storageKind, 'private_share', 'delivered from the platform account');
  });

  it('a customer-Drive delivery reports its OWN account kind as storage_kind', async () => {
    const driveShop = await createTenant(t.db, 'drivekind');
    await makeSubscriber(t.db, driveShop.id, 'member@example.com');
    await seedCustomerDrive(t.db, driveShop.id);
    const file = await uploadTestFile(t, driveShop, { name: 'onDrive.pdf', sizeBytes: BIG });
    await deliverInbound(t, {
      to: driveShop.address(`+file-${file.requestToken}`), from: 'member@example.com', body: '',
      messageId: '<f7-customer-drive>',
    });

    const recipients = await fileRecipients(t.db, driveShop.id, file.file.id);
    assert.deepEqual(recipients.map((r) => r.recipient), ['member@example.com']);
    assert.equal(recipients[0]!.laneId, 'private_share');
    assert.equal(recipients[0]!.storageKind, 'customer_drive',
      'this tenant delivers from its OWN connected Drive, not the platform account');
  });

  it('the stranger appears as a PENDING request, not as a recipient', async () => {
    const recipients = await fileRecipients(t.db, shop.id, small.file.id);
    assert.ok(!recipients.some((r) => r.recipient === 'stranger@elsewhere.example'),
      'a confirmation request is not a delivery, and the ledger must not imply it was');
  });

  it('another tenant sees none of it', async () => {
    const other = await createTenant(t.db, 'nosy');
    assert.deepEqual(await fileRecipients(t.db, other.id, small.file.id), []);
    assert.deepEqual((await auditRows(t.db, other.id)).filter((r) => r.action.startsWith('file')), []);
  });
});

describe('AC-F7: the ledger answers across a rotation, and rotation is a visible note', () => {
  let t: TestApp; let shop: TestTenant;
  let file: Awaited<ReturnType<typeof uploadTestFile>>;
  const emails = ['r1@x.example', 'r2@x.example', 'r3@x.example'];

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    t = await createTestApp({
      label: 'acf7rot',
      scenario: scenarios.shareCap(2),
      env: { RATE_LIMIT_SENDER: '500', RATE_LIMIT_SENDER_TENANT: '500', RATE_LIMIT_FILE: '500' },
    });
    await seedStorageAccounts(t.db);
    shop = await createTenant(t.db, 'rotshop');
    for (const e of emails) await makeSubscriber(t.db, shop.id, e);
    file = await uploadTestFile(t, shop, { name: 'rotated.pdf', sizeBytes: BIG });
    for (const [i, e] of emails.entries()) {
      await deliverInbound(t, {
        to: shop.address(`+file-${file.requestToken}`), from: e, body: '', messageId: `<f7r-${i}>`,
      });
    }
  });
  after(async () => { await t?.drop(); });

  it('all three recipients are listed, though they are on two different copies', async () => {
    const recipients = await fileRecipients(t.db, shop.id, file.file.id);
    assert.deepEqual(recipients.map((r) => r.recipient).sort(), [...emails].sort());
    assert.equal(new Set(recipients.map((r) => r.copyState)).size, 2, 'across an active and a retired copy');
  });

  it('the rotation carries the `עותק N` note UX §2.7 renders', async () => {
    const rotations = (await auditRows(t.db, shop.id)).filter((r) => r.action === 'file_copy.rotated');
    const ordinals = rotations.map((r) => (r.detail as { copyOrdinal?: number }).copyOrdinal);
    assert.deepEqual(ordinals, [1, 2], 'the first provision is copy 1; the quota rotation is copy 2');
  });

  it('the owner-visible counts match the ledger', async () => {
    const all = await copies(t.db, shop.id, file.file.id);
    const total = all.reduce((n, c) => n + c.shareCount, 0);
    assert.equal(total, emails.length);
    assert.equal((await shares(t.db, shop.id, file.file.id)).length, emails.length);
  });
});

/**
 * §4.2 pacing, on a MANUAL clock. Pacing exists so a burst of queued grants against a FRESH copy
 * is spread rather than blasted — otherwise the rotation just re-triggers the velocity heuristic
 * on the new object and buys nothing. Its correctness property is that it delays, never drops.
 */
describe('AC-F5/§4.2: pacing spreads a burst instead of blasting it, and never loses a request', () => {
  it('the over-pace request is DEFERRED, then delivered when the window moves', async () => {
    const clock = manualClock('2026-09-08T09:00:00.000Z');
    const t = await createTestApp({
      label: 'acf7pace',
      clock,
      env: {
        SHARE_PACE_PER_MINUTE: '2',
        RATE_LIMIT_SENDER: '500', RATE_LIMIT_SENDER_TENANT: '500', RATE_LIMIT_FILE: '500',
      },
    });
    try {
      await seedStorageAccounts(t.db);
      const shop = await createTenant(t.db, 'paced');
      const emails = ['p1@x.example', 'p2@x.example', 'p3@x.example'];
      for (const e of emails) await makeSubscriber(t.db, shop.id, e);
      const file = await uploadTestFile(t, shop, { name: 'paced.pdf', sizeBytes: BIG });

      for (const [i, e] of emails.entries()) {
        await deliverInbound(t, {
          to: shop.address(`+file-${file.requestToken}`), from: e, body: '', messageId: `<f7p-${i}>`,
        });
      }

      // Two landed; the third is paced out to a later `run_after` and is not claimable yet.
      assert.equal((await shares(t.db, shop.id, file.file.id)).length, 2, 'the pace held at 2/minute');
      assert.equal(t.outbound.to(emails[2]!).length, 0, 'and the third requester was told nothing yet');

      const deferred = await t.db.withSystem(async (tx) => (await tx.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM jobs WHERE kind='deliver_file' AND state='queued'`)).rows[0]!.n);
      assert.equal(deferred, '1', 'the request is DEFERRED on jobs.run_after, never dropped');

      // Move the clock past the pacing window and drain again: the third grant lands.
      await clock.advance(61_000);
      await t.app.worker.drain();

      assert.equal((await shares(t.db, shop.id, file.file.id)).length, 3, 'nobody was lost');
      assert.equal(t.outbound.to(emails[2]!).length, 1, 'and the third requester got their file');
      assert.equal(t.outbound.sent.filter((m) => m.subject === 'לא הצלחנו לשלוח את הקובץ').length, 0,
        'pacing must never surface to a recipient as a refusal');
    } finally { await t.drop(); }
  });
});
