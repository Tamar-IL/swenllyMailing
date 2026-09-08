/**
 * AC-F4 — "Files ≤ ~20 MB are delivered as a direct attachment; larger files as a Google Drive
 * private share to the requester's address, openable by a recipient with NO GOOGLE ACCOUNT via
 * email-OTP."
 *
 * WHAT IS CLOSED HERE (the fakes half): the threshold, the lane choice, the private-share call,
 * the reply, the "שוב" recovery path, and A6's rule that the threshold is CONFIG reconciled
 * against the ESP's real capability — never the constant "20 MB", because base64 inflates a file
 * by a third and a 20 MB file is ~27 MB on the wire against a commonly ~10 MB request cap.
 *
 * WHAT IS **NOT** CLOSED, and QA must not claim it: that a recipient with **no Google account**
 * can actually open the share via email-OTP visitor sharing. `research/05 §1` marks that
 * UNCONFIRMED for personal Google accounts; decision record **F2** carries it to the founder and
 * the architecture lists it under §3.4 as live-only. It is a **go/no-go for the email-only lane**
 * and no test in this repository can move it.
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import {
  copies, fileRequests, laneSettings, makeSubscriber, seedStorageAccounts, shares, uploadTestFile,
} from '../helpers/files.ts';
import { scenarios } from '../../src/adapters/fakes/scenarios.ts';

const MB = 1_000_000;
const REQUESTER = 'reader@example.com';
const LIMIT = 15 * MB;   // the ATTACHMENT_MAX_BYTES default (A6) — NOT 20 MB

describe('AC-F4: lane selection by size', () => {
  let t: TestApp; let shop: TestTenant;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({
      label: 'acf4',
      env: { RATE_LIMIT_SENDER: '500', RATE_LIMIT_SENDER_TENANT: '500', RATE_LIMIT_FILE: '500' },
    });
    await seedStorageAccounts(t.db);
    shop = await createTenant(t.db, 'shop');
    await makeSubscriber(t.db, shop.id, REQUESTER);
  });
  after(async () => { await t?.drop(); });
  beforeEach(() => { t.outbound.reset(); });

  async function request(token: string, body = '', id = Math.random().toString(36).slice(2)): Promise<void> {
    await deliverInbound(t, {
      to: shop.address(`+file-${token}`), from: REQUESTER, body, messageId: `<f4-${id}>`,
    });
  }

  it('a file AT the threshold is attached, and the reply is UX §4.4', async () => {
    const file = await uploadTestFile(t, shop, { name: 'exact.pdf', sizeBytes: LIMIT });
    await request(file.requestToken, '', 'exact');

    const mail = t.outbound.to(REQUESTER);
    assert.equal(mail.length, 1);
    assert.equal(mail[0]!.subject, 'הקובץ שביקשתם: exact.pdf');
    assert.ok(mail[0]!.textBody.includes('מצורף להודעה הזו הקובץ שביקשתם:'));
    assert.ok(mail[0]!.textBody.includes('הקובץ נשלח רק לכתובת הזו, שממנה הגיעה הבקשה.'));

    const attachment = mail[0]!.attachments?.[0];
    assert.ok(attachment, '"at or under" includes the boundary itself');
    assert.equal(attachment.content.length, LIMIT);

    assert.equal((await fileRequests(t.db, shop.id)).at(-1)!.laneId, 'attachment');
    assert.deepEqual(await copies(t.db, shop.id, file.file.id), [],
      'the attachment lane never provisions a provider object');
  });

  it('a file ONE BYTE over the threshold goes to the private-share lane, reply per UX §4.5', async () => {
    const file = await uploadTestFile(t, shop, { name: 'over.pdf', sizeBytes: LIMIT + 1 });
    await request(file.requestToken, '', 'over');

    const mail = t.outbound.to(REQUESTER);
    assert.equal(mail.length, 1);
    assert.equal(mail[0]!.subject, 'הקובץ שביקשתם: over.pdf');
    assert.ok(mail[0]!.textBody.includes('גדול מדי לשליחה כקובץ מצורף'));
    assert.ok(mail[0]!.textBody.includes('תגיע לתיבה הזו הודעה מגוגל'));
    assert.ok(mail[0]!.textBody.includes('קוד בן שש ספרות'));
    assert.ok(mail[0]!.textBody.includes('אין צורך בחשבון גוגל'));
    assert.equal((mail[0]!.attachments ?? []).length, 0, 'nothing is attached on this lane');

    // UX §4.5 / §4.0 rule 3: we never mint or paste the link ourselves — it arrives inside
    // Google's OWN notification, on a domain the email-only audience can open by definition.
    assert.ok(!/https?:\/\//.test(mail[0]!.textBody), 'our message contains no link at all');

    const rows = await shares(t.db, shop.id, file.file.id);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.recipient, REQUESTER);
    assert.ok(rows[0]!.permissionId, 'the provider grant really happened');
    assert.equal((await fileRequests(t.db, shop.id)).at(-1)!.laneId, 'private_share');
  });

  it('A6: the threshold is CONFIG, not a constant — a per-tenant override moves it', async () => {
    const small = await createTenant(t.db, 'tinylimit');
    await makeSubscriber(t.db, small.id, REQUESTER);
    await t.db.withSystem((tx) => tx.query(
      `UPDATE tenants SET attachment_max_bytes = $2 WHERE id = $1`, [small.id, MB]));

    const settings = await laneSettings(t, small.id);
    assert.equal(settings.attachmentMaxBytes, MB, 'the tenant override is read');

    const bytes = Buffer.alloc(2 * MB, 7);
    const file = await uploadTestFile(t, small, { name: 'twomb.pdf', sizeBytes: bytes.length });
    t.outbound.reset();
    await deliverInbound(t, {
      to: small.address(`+file-${file.requestToken}`), from: REQUESTER, body: '', messageId: '<f4-override>',
    });

    const mail = t.outbound.to(REQUESTER);
    assert.equal(mail.length, 1);
    assert.equal((mail[0]!.attachments ?? []).length, 0,
      '2 MB is under the 15 MB default but OVER this tenant\'s 1 MB ceiling');
    assert.ok(mail[0]!.textBody.includes('גדול מדי לשליחה כקובץ מצורף'));
  });

  it('A6: the ceiling is reconciled against what the ESP will actually accept', async () => {
    // The tenant/config limit says 15 MB; the provider says 5 MB. The smaller one must win, or a
    // "successful" lane choice becomes a PayloadTooLargeError at send time.
    const t2 = await createTestApp({ label: 'acf4cap', scenario: scenarios.attachmentTooLarge(5 * MB) });
    try {
      await seedStorageAccounts(t2.db);
      const capped = await createTenant(t2.db, 'espcap');
      await makeSubscriber(t2.db, capped.id, REQUESTER);
      assert.equal(t2.config.limits.attachmentMaxBytes, LIMIT, 'our own limit is still 15 MB');
      assert.equal(t2.app.ports.outboundMail.senderCapabilities().maxAttachmentBytes, 5 * MB);

      const file = await uploadTestFile(t2, capped, { name: 'tenmb.pdf', sizeBytes: 10 * MB });
      await deliverInbound(t2, {
        to: capped.address(`+file-${file.requestToken}`), from: REQUESTER, body: '',
        messageId: '<f4-espcap>',
      });

      const mail = t2.outbound.to(REQUESTER);
      assert.equal(mail.length, 1);
      assert.equal((mail[0]!.attachments ?? []).length, 0,
        '10 MB is under OUR limit but over the ESP\'s — the private-share lane must be chosen');
      assert.ok(mail[0]!.textBody.includes('גדול מדי לשליחה כקובץ מצורף'));
      assert.equal((await fileRequests(t2.db, capped.id)).at(-1)!.laneId, 'private_share');
    } finally {
      await t2.drop();
    }
  });

  it('UX §4.4: replying "שוב" re-delivers a small file through the private-share lane', async () => {
    const file = await uploadTestFile(t, shop, { name: 'again.pdf', sizeBytes: 2 * MB });
    await request(file.requestToken, '', 'again1');
    assert.ok(t.outbound.to(REQUESTER)[0]!.attachments?.[0], 'first delivery is an attachment');

    t.outbound.reset();
    await request(file.requestToken, 'שוב', 'again2');

    const mail = t.outbound.to(REQUESTER);
    assert.equal(mail.length, 1);
    assert.equal((mail[0]!.attachments ?? []).length, 0);
    assert.ok(mail[0]!.textBody.includes('שיתפנו'), 'the second delivery took the other lane');
    assert.equal((await fileRequests(t.db, shop.id)).at(-1)!.laneId, 'private_share');
  });

  it('the attachment reply\'s Reply-To is the file address, so "שוב" reaches a machine', async () => {
    const file = await uploadTestFile(t, shop, { name: 'replyto.pdf', sizeBytes: MB });
    await request(file.requestToken, '', 'replyto');
    const mail = t.outbound.to(REQUESTER)[0]!;
    assert.equal(mail.replyTo, `cust-shop+file-${file.requestToken}@${t.config.platformMailDomain}`);
  });

  it('with the private-share lane killed, a large file refuses HONESTLY rather than 500ing', async () => {
    const t3 = await createTestApp({ label: 'acf4nops', env: { LANE_PRIVATE_SHARE_ENABLED: 'false' } });
    try {
      await seedStorageAccounts(t3.db);
      const only = await createTenant(t3.db, 'nopsl');
      await makeSubscriber(t3.db, only.id, REQUESTER);
      const file = await uploadTestFile(t3, only, { name: 'nolane.pdf', sizeBytes: 60 * MB });

      await deliverInbound(t3, {
        to: only.address(`+file-${file.requestToken}`), from: REQUESTER, body: '',
        messageId: '<f4-nolane>',
      });

      const mail = t3.outbound.to(REQUESTER);
      assert.equal(mail.length, 1);
      assert.equal(mail[0]!.subject, 'לא הצלחנו לשלוח את הקובץ');
      assert.ok(mail[0]!.textBody.includes('לא הצלחנו להכין את הקובץ למשלוח כרגע.'));
      assert.equal((await fileRequests(t3.db, only.id)).at(-1)!.state, 'denied');
      assert.equal(await t3.db.withTenant(only.id, async (tx) =>
        (await tx.query(`SELECT 1 FROM file_copies WHERE tenant_id=$1`, [only.id])).rowCount), 0,
      'and nothing was provisioned on a provider for a request we refused');
    } finally {
      await t3.drop();
    }
  });
});
