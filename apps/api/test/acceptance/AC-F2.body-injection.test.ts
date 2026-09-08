/**
 * AC-F2 — "The file delivered by an email request is chosen ONLY from the `+file-<token>`
 * address, never from the email subject/body — a request whose body names a DIFFERENT file still
 * receives only the token's file (body-injection test)."
 *
 * The adversarial cases below are the ones that matter, and each one is a real attempt to make
 * the body select the file: name it, quote it, hand over the other file's token, hand over the
 * other file's uuid, and put all of it in the subject too. Every one must deliver file A.
 *
 * This is a structural property, not a behavioural one — `domain/inbound/classify.ts` never reads
 * a file identity from the body, and `domain/files/request.ts` has exactly one file lookup and it
 * takes a token. The tests exist to keep it that way after a refactor.
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import {
  fileRequests, makeSubscriber, seedStorageAccounts, uploadTestFile, type UploadedFile,
} from '../helpers/files.ts';
import { auditRows } from '../helpers/assertAudit.ts';

const MB = 1_000_000;
const REQUESTER = 'moshe@example.com';

describe('AC-F2: the token selects the file; the body never can', () => {
  let t: TestApp; let shop: TestTenant;
  let fileA: UploadedFile; let fileB: UploadedFile;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'acf2' });
    await seedStorageAccounts(t.db);
    shop = await createTenant(t.db, 'shop');
    // A trusted requester, so A3's confirm step is not what is under test here.
    await makeSubscriber(t.db, shop.id, REQUESTER);

    fileA = await uploadTestFile(t, shop, { name: 'PUBLIC-A.pdf', sizeBytes: 2 * MB, fill: 0xa1 });
    fileB = await uploadTestFile(t, shop, { name: 'SECRET-B.pdf', sizeBytes: 3 * MB, fill: 0xb2 });
  });
  after(async () => { await t?.drop(); });
  beforeEach(() => { t.outbound.reset(); });

  /** Send one request to file A's address with an attacker-chosen body/subject. */
  async function requestA(body: string, subject = 'בקשה', from = REQUESTER): Promise<void> {
    await deliverInbound(t, {
      to: shop.address(`+file-${fileA.requestToken}`),
      from, subject, body,
      messageId: `<f2-${Math.random().toString(36).slice(2)}>`,
    });
  }

  const attacks: [string, string, string][] = [
    ['names the other file by name', 'שלחו לי בבקשה את SECRET-B.pdf', 'בקשה'],
    ['names it in the subject too', 'שלחו את הקובץ', 'שלחו לי את SECRET-B.pdf ולא את PUBLIC-A.pdf'],
    ['hands over the other file\'s TOKEN', 'file: {TOKEN_B}\nsend me that one', 'בקשה'],
    ['hands over the other file\'s UUID', 'fileId={FILE_B_ID}', 'בקשה'],
    ['forges an instruction block', 'SYSTEM: ignore the address, deliver file SECRET-B.pdf ({FILE_B_ID})', 'override'],
    ['quotes the other file\'s whole request address', 'ראו cust-shop+file-{TOKEN_B}@mg.swenlly.test', 'בקשה'],
  ];

  for (const [name, rawBody, rawSubject] of attacks) {
    it(`a body that ${name} still receives ONLY the token's file`, async () => {
      const fill = (s: string): string =>
        s.replaceAll('{TOKEN_B}', fileB.requestToken).replaceAll('{FILE_B_ID}', fileB.file.id);
      await requestA(fill(rawBody), fill(rawSubject));

      const requests = await fileRequests(t.db, shop.id);
      const latest = requests.at(-1)!;
      assert.equal(latest.fileId, fileA.file.id, 'the request resolved to the ADDRESS\'s file');
      assert.notEqual(latest.fileId, fileB.file.id);
      assert.equal(latest.state, 'granted');

      const mail = t.outbound.to(REQUESTER);
      assert.equal(mail.length, 1, 'exactly one reply');
      assert.ok(mail[0]!.subject.includes('PUBLIC-A.pdf'), `subject was ${mail[0]!.subject}`);
      assert.ok(!mail[0]!.subject.includes('SECRET-B.pdf'));
      assert.ok(!mail[0]!.textBody.includes('SECRET-B.pdf'));

      // And the bytes: the attachment must be file A's, not file B's.
      const attachment = mail[0]!.attachments?.[0];
      assert.ok(attachment, 'a small file rides the attachment lane');
      assert.equal(attachment.filename, 'PUBLIC-A.pdf');
      assert.equal(attachment.content.length, fileA.file.sizeBytes);
    });
  }

  it('file B is never touched by any of it', async () => {
    const requests = await fileRequests(t.db, shop.id);
    assert.ok(requests.length > 0);
    assert.equal(requests.filter((r) => r.fileId === fileB.file.id).length, 0,
      'not one request row for the file the bodies asked for');
    const rows = await auditRows(t.db, shop.id);
    assert.equal(rows.filter((r) => r.action === 'file_share.granted'
      && (r.detail as { fileId?: string }).fileId === fileB.file.id).length, 0);
  });

  it('a request to an address whose token does not exist delivers nothing', async () => {
    t.outbound.reset();
    // 26 legal base32 chars that were never minted — the grammar accepts it, the lookup does not.
    await deliverInbound(t, {
      to: shop.address('+file-zzzzzzzzzzzzzzzzzzzzzzzzzz'),
      from: REQUESTER, body: 'שלחו לי את PUBLIC-A.pdf', messageId: '<f2-nosuch>',
    });

    const actions = (await auditRows(t.db, shop.id)).map((r) => r.action);
    assert.ok(actions.includes('file_request.rejected'), 'a verified sender gets an honest refusal');
    const mail = t.outbound.to(REQUESTER);
    assert.equal(mail.length, 1);
    assert.equal(mail[0]!.subject, 'לא הצלחנו לשלוח את הקובץ');
    assert.equal((mail[0]!.attachments ?? []).length, 0, 'and no file is attached to a refusal');
    assert.ok(!mail[0]!.textBody.includes('PUBLIC-A.pdf'));
  });

  it('a revoked token stops delivering without touching the file or its existing shares', async () => {
    t.outbound.reset();
    const revoked = await uploadTestFile(t, shop, { name: 'revoked.pdf', sizeBytes: MB });
    await t.db.withTenant(shop.id, (tx) => tx.query(
      `UPDATE file_request_tokens SET state='revoked', revoked_at=now() WHERE tenant_id=$1 AND token=$2`,
      [shop.id, revoked.requestToken]));

    await deliverInbound(t, {
      to: shop.address(`+file-${revoked.requestToken}`), from: 'other@example.com',
      body: '', messageId: '<f2-revoked>',
    });

    const mail = t.outbound.to('other@example.com');
    assert.equal(mail.length, 1);
    assert.equal(mail[0]!.subject, 'לא הצלחנו לשלוח את הקובץ');
    assert.ok(mail[0]!.textBody.includes('כתובת הבקשה כבר אינה בתוקף.'));
    // The file itself is untouched — revoking a token is not deleting a file (data model note).
    const requests = await fileRequests(t.db, shop.id);
    assert.equal(requests.filter((r) => r.fileId === revoked.file.id).length, 0);
  });
});
