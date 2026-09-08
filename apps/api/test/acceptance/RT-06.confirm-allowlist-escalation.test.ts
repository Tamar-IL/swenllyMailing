/**
 * RT-06 (AI Red Team, Step 4 gate) — **A3's confirm step protects a tenant's files exactly once.**
 *
 * Decision A3's stated value is that it "closes the one hole the share-to-verified-From property
 * does not: a leaked or forwarded `+file-` token". `confirmRequest.ts` completes the loop by
 * calling `addToAllowlist(tx, tenant.id, from, ...)` — an entry scoped to the TENANT, not to the
 * file, and with no expiry — because UX §4.6 says "the step never repeats for them".
 *
 * `evaluateTrust` then returns `allowlist` for that address against EVERY file the tenant owns.
 * So the ladder an attacker climbs is:
 *
 *   1. obtain ONE `+file-` token. The cheapest source is the product itself: a file block is
 *      pasted into a broadcast, so every subscriber's mailbox holds one, and forwarding it is a
 *      normal thing a subscriber does.
 *   2. request that file from their own mailbox, receive the confirmation, reply "כן". This is
 *      the intended flow and it works — they wanted that file.
 *   3. every OTHER token they ever obtain, for files they were never sent, is now served
 *      instantly with `trust_basis = 'allowlist'` and no confirmation at all.
 *
 * Step 3 is the failure. The confirmation the attacker gave was consent to receive ONE named
 * file — `file_request_confirm` interpolates `fileName` and `fileSize` — and it is spent as a
 * standing credential for the tenant's whole library. A3's "confirmed" basis exists precisely so
 * a grant records WHY it happened; laundering it into a permanent `allowlist` throws that away.
 *
 * The narrow fix is a per-file (or at least expiring) allowlist entry; the confirm step then costs
 * the attacker one round trip per file instead of one per lifetime, which is what A3 promises.
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import {
  fileRequests, seedStorageAccounts, uploadTestFile, type UploadedFile,
} from '../helpers/files.ts';

const MB = 1_000_000;
/** Not a subscriber, not allowlisted, not known to the tenant in any way. */
const THIEF = 'thief@evil.example';

describe('RT-06: one confirmed file request becomes a standing pass to every other file', () => {
  let t: TestApp; let shop: TestTenant;
  /** The file whose token leaked first — the innocuous one in every subscriber's mailbox. */
  let pricelist: UploadedFile;
  /** A file the attacker was never sent and never confirmed anything about. */
  let payroll: UploadedFile;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({
      label: 'rt06',
      env: { RATE_LIMIT_SENDER: '500', RATE_LIMIT_SENDER_TENANT: '500', RATE_LIMIT_FILE: '500' },
    });
    await seedStorageAccounts(t.db);
    shop = await createTenant(t.db, 'shop');
    pricelist = await uploadTestFile(t, shop, { name: 'mechiron.pdf', sizeBytes: 2 * MB, fill: 0x11 });
    payroll = await uploadTestFile(t, shop, { name: 'sachar-2026.pdf', sizeBytes: 2 * MB, fill: 0x22 });
  });
  after(async () => { await t?.drop(); });
  beforeEach(() => { t.outbound.reset(); });

  it('step 1-2: the attacker legitimately confirms the ONE file they were offered', async () => {
    await deliverInbound(t, {
      to: shop.address(`+file-${pricelist.requestToken}`), from: THIEF, body: '',
      messageId: '<rt06-ask-1@evil.example>',
    });
    const pending = (await fileRequests(t.db, shop.id)).find((r) => r.requester === THIEF);
    assert.ok(pending, 'A3 must have opened a confirmation request');

    const confirmToken = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ t: string }>(
      `SELECT confirm_token AS t FROM file_requests WHERE tenant_id=$1 AND id=$2`,
      [shop.id, pending.id])).rows[0]!.t);

    // The confirmation mail names ONE file. That is the scope of what is being consented to.
    const ask = t.outbound.to(THIEF).at(-1);
    assert.ok(ask?.textBody.includes('mechiron.pdf'), 'the confirmation names the file it is about');

    t.outbound.reset();
    await deliverInbound(t, {
      to: shop.address(`+confirm-${confirmToken}`), from: THIEF, body: 'כן',
      messageId: '<rt06-confirm@evil.example>',
    });
    assert.equal(t.outbound.to(THIEF).length, 1, 'and they receive that one file');
  });

  it('step 3: a token for a DIFFERENT file is now served with no confirmation at all', async () => {
    await deliverInbound(t, {
      to: shop.address(`+file-${payroll.requestToken}`), from: THIEF, body: '',
      messageId: '<rt06-ask-2@evil.example>',
    });

    const last = (await fileRequests(t.db, shop.id)).at(-1)!;
    assert.equal(last.fileId, payroll.file.id, 'sanity: the second request is about the second file');

    assert.notEqual(last.state, 'granted',
      'a leaked token for a file this address never confirmed must not be served on the strength '
      + 'of a confirmation about a different file');
    // The fix's correct behaviour is A3's intended one for an unknown requester: a confirmation
    // REQUEST goes out (it must name the file, same as test 1's mail does — that is not a leak,
    // it is the point of the confirmation). What must never happen is the FILE itself going out
    // unconfirmed, so the assertion is about an attachment specifically, not about mail existing.
    assert.deepEqual(t.outbound.to(THIEF).flatMap((m) => (m.attachments ?? []).map((a) => a.filename)), [],
      'and above all the second file must not be delivered as an attachment');
  });

  it('the audit trail should not be able to say `allowlist` for an address that only ever confirmed one file', async () => {
    const last = (await fileRequests(t.db, shop.id)).at(-1)!;
    assert.notEqual(last.trustBasis, 'allowlist',
      'A3 records WHY a stranger was served; a per-file `confirmed` must not be laundered into a '
      + 'tenant-wide standing basis');
  });

  // Extra negative case, beyond the red team's own suite (trust-safety-engineer, RT-06): the fix
  // must not overcorrect into "every re-request re-confirms forever" — UX §4.6's promise ("the
  // step never repeats for them") must still hold for the SAME file, just not for every OTHER
  // one. The per-file scoping is the point, not a side effect of removing trust altogether.
  it('a SECOND request for the SAME already-confirmed file is served without asking again', async () => {
    t.outbound.reset();
    await deliverInbound(t, {
      to: shop.address(`+file-${pricelist.requestToken}`), from: THIEF, body: '',
      messageId: '<rt06-ask-again@evil.example>',
    });
    const last = (await fileRequests(t.db, shop.id)).at(-1)!;
    assert.equal(last.fileId, pricelist.file.id);
    assert.equal(last.trustBasis, 'confirmed',
      'the SAME file, previously confirmed, must be recognised without a fresh round trip');
    assert.equal(last.state, 'granted');
    assert.equal(
      t.outbound.to(THIEF).flatMap((m) => (m.attachments ?? []).map((a) => a.filename)).length, 1,
      'and the file itself must actually be delivered this time, not merely re-asked for');
  });
});
