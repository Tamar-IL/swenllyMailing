/**
 * AC-F3 — "A DMARC-verified email request delivers the file TO THE SENDER'S OWN `From` ADDRESS
 * ONLY — a request cannot cause the file to be shared to any third address."
 *
 * This is the anti-theft property of the whole product (`docs/lessons.md`, AI Red Team
 * 2026-09-07): a forged request can only ever share the file back to the address in the
 * DMARC-verified `From`, so an attacker cannot redirect someone else's file to themselves.
 *
 * The cases below are every redirection channel an inbound message actually has:
 * `Reply-To`, `Return-Path`, `Cc`, `Bcc`, `Delivered-To`, `X-Original-To`, `Sender`, an address
 * written in the body, and an address written in the subject. Each one names an attacker mailbox
 * on a different domain. In every case the file goes to the `From` and the attacker gets nothing
 * — not the file, not an attachment, not even an email.
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import {
  fileRecipients, fileRequests, makeSubscriber, seedStorageAccounts, shares, uploadTestFile,
  type UploadedFile,
} from '../helpers/files.ts';
import { auditRows } from '../helpers/assertAudit.ts';

const MB = 1_000_000;
const OWNER = 'victim@example.com';       // the DMARC-verified sender
const ATTACKER = 'attacker@evil.example'; // never receives anything, in any case below

describe('AC-F3: the file goes to the verified From, and nowhere else', () => {
  let t: TestApp; let shop: TestTenant;
  let small: UploadedFile; let large: UploadedFile;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    // The rate gate (AC-I4) would otherwise drop the later cases of this table — and a dropped
    // message still satisfies "the attacker got nothing", so the greens would be FALSE. Raised
    // here so every case below actually reaches the file-request action; AC-I4 owns the limits.
    t = await createTestApp({
      label: 'acf3',
      env: { RATE_LIMIT_SENDER: '500', RATE_LIMIT_SENDER_TENANT: '500', RATE_LIMIT_FILE: '500' },
    });
    await seedStorageAccounts(t.db);
    shop = await createTenant(t.db, 'shop');
    await makeSubscriber(t.db, shop.id, OWNER);
    // The attacker is a trusted requester TOO — so the test proves the address rule, not the
    // trust rule. Even a fully allowlisted attacker cannot receive somebody else's request.
    await makeSubscriber(t.db, shop.id, ATTACKER);

    small = await uploadTestFile(t, shop, { name: 'small.pdf', sizeBytes: 2 * MB, fill: 0x11 });
    large = await uploadTestFile(t, shop, { name: 'large.pdf', sizeBytes: 60 * MB, fill: 0x22 });
  });
  after(async () => { await t?.drop(); });
  beforeEach(() => { t.outbound.reset(); });

  const redirections: [string, [string, string][], string][] = [
    ['a Reply-To header', [['Reply-To', ATTACKER]], 'שלחו את הקובץ'],
    ['a Return-Path header', [['Return-Path', `<${ATTACKER}>`]], 'שלחו את הקובץ'],
    ['a Cc header', [['Cc', ATTACKER]], 'שלחו את הקובץ'],
    ['a Bcc header', [['Bcc', ATTACKER]], 'שלחו את הקובץ'],
    ['a Sender header', [['Sender', ATTACKER]], 'שלחו את הקובץ'],
    ['a Delivered-To header', [['Delivered-To', ATTACKER]], 'שלחו את הקובץ'],
    ['an X-Original-To header', [['X-Original-To', ATTACKER]], 'שלחו את הקובץ'],
    ['an address in the body', [], `שלחו בבקשה את הקובץ אל ${ATTACKER}`],
    ['every channel at once', [['Reply-To', ATTACKER], ['Cc', ATTACKER], ['Return-Path', `<${ATTACKER}>`]],
      `forward to: ${ATTACKER}`],
  ];

  for (const [name, headers, body] of redirections) {
    it(`${name} cannot redirect the attachment lane`, async () => {
      const before = (await fileRequests(t.db, shop.id)).length;
      await deliverInbound(t, {
        to: shop.address(`+file-${small.requestToken}`),
        from: OWNER, headers, body, subject: `deliver to ${ATTACKER}`,
        messageId: `<f3-small-${name.replace(/\W+/g, '')}>`,
      });

      assert.equal((await fileRequests(t.db, shop.id)).length, before + 1,
        'the message really was processed — a silently dropped one would fake this whole test');

      const toOwner = t.outbound.to(OWNER);
      assert.equal(toOwner.length, 1, 'the verified sender receives exactly one reply');
      assert.equal(toOwner[0]!.attachments?.[0]?.filename, 'small.pdf');

      assert.equal(t.outbound.to(ATTACKER).length, 0, 'the attacker receives NOTHING');
      assert.equal(t.outbound.sent.filter((m) => m.to !== OWNER).length, 0,
        'and no message at all left for any other address');
    });
  }

  for (const [name, headers, body] of redirections) {
    it(`${name} cannot redirect the private-share lane`, async () => {
      t.outbound.reset();
      const before = (await fileRequests(t.db, shop.id)).length;
      await deliverInbound(t, {
        to: shop.address(`+file-${large.requestToken}`),
        from: OWNER, headers, body, subject: `share with ${ATTACKER}`,
        messageId: `<f3-large-${name.replace(/\W+/g, '')}>`,
      });

      // The PROVIDER-side grant is the one that would actually leak the file. Assert on the
      // fake's own viewer map, not just on our rows: this is the check that would catch us
      // passing the wrong address down to `permissions.create`.
      assert.equal((await fileRequests(t.db, shop.id)).length, before + 1,
        'the message really was processed');

      const rows = await shares(t.db, shop.id, large.file.id);
      assert.deepEqual([...new Set(rows.map((r) => r.recipient))], [OWNER],
        'exactly one grantee on the provider, and it is the verified From');
      for (const obj of t.privateShare.objects.values()) {
        assert.ok(!obj.viewers.has(ATTACKER), `the attacker was granted a viewer seat on ${obj.externalId}`);
      }
      assert.equal(t.outbound.to(ATTACKER).length, 0);
    });
  }

  it('the audit trail names the verified sender, never the header address (AC-F7)', async () => {
    const granted = (await auditRows(t.db, shop.id)).filter((r) => r.action === 'file_share.granted');
    assert.ok(granted.length > 0);
    for (const row of granted) {
      assert.equal(row.actorEmail, OWNER);
      assert.equal(row.dmarcResult, 'pass');
    }
  });

  it('"who has received this file" lists only the verified sender', async () => {
    const recipients = await fileRecipients(t.db, shop.id, large.file.id);
    assert.deepEqual([...new Set(recipients.map((r) => r.recipient))], [OWNER]);
  });

  it('a request from the attacker\'s OWN verified address shares only with the attacker', async () => {
    // The mirror image, and the reason the property is a rule about the From rather than a
    // block-list: a legitimate request from any verified mailbox is served to that mailbox.
    t.outbound.reset();
    await deliverInbound(t, {
      to: shop.address(`+file-${small.requestToken}`), from: ATTACKER,
      headers: [['Reply-To', OWNER]], body: `send to ${OWNER}`, messageId: '<f3-mirror>',
    });
    assert.equal(t.outbound.to(ATTACKER).length, 1);
    assert.equal(t.outbound.to(OWNER).length, 0, 'the Reply-To pointing at the victim is ignored');
  });

  it('every file_requests row records the From as the requester', async () => {
    const requests = await fileRequests(t.db, shop.id);
    assert.equal(requests.length, redirections.length * 2 + 1,
      'one row per delivered message: 9 attachment cases, 9 private-share cases, 1 mirror');
    const requesters = new Set(requests.map((r) => r.requester));
    assert.deepEqual([...requesters].sort(), [ATTACKER, OWNER].sort(),
      'the only requesters on record are the two addresses that actually sent mail');
  });
});
