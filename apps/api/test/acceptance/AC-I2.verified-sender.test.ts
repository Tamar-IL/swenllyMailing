/**
 * AC-I2, through the LIVE adapter and the real webhook: signed raw email in, database rows out.
 * The rest of the suite uses the fake provider's parsed form, which the live adapter never trusts.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createMailgunInbound } from '../../src/adapters/mailgun/inbound.ts';
import {
  createTenant, createTestApp, TEST_AUTHSERV_ID, TEST_SIGNING_KEY, type TestApp, type TestTenant,
} from '../helpers/app.ts';
import { postInbound } from '../helpers/inbound.ts';
import { quarantined, subscribers } from '../helpers/assertAudit.ts';
import { fakeDns, mimeWebhook, signedMail, type MailSpec } from '../helpers/signedMail.ts';

describe('AC-I2: the live adapter verifies the sender itself', () => {
  let t: TestApp; let shop: TestTenant;
  before(async () => {
    t = await createTestApp({
      label: 'aci2v',
      inboundMail: createMailgunInbound({
        signingKey: TEST_SIGNING_KEY, authservId: TEST_AUTHSERV_ID, maxSkewSeconds: 300, resolver: fakeDns(),
      }),
    });
    shop = await createTenant(t.db, 'shop');
  });
  after(async () => { await t?.drop(); });

  const send = async (suffix: string, spec: Partial<MailSpec>) => {
    const recipient = shop.address(suffix);
    const mime = await signedMail({ to: recipient, ...spec });
    const res = await postInbound(t, mimeWebhook({ mime, recipient, signingKey: TEST_SIGNING_KEY }),
      `${t.app.inboundWebhookPath}/mime`);
    assert.equal(res.statusCode, 200);
    await t.app.worker.drain();
  };
  const statuses = async (): Promise<string[]> =>
    (await subscribers(t.db, shop.id)).map((s) => (s as { status: string }).status);

  it('a forged sender creates no subscriber, gets no mail, and is recorded as refused', async () => {
    await send('+subscribe', { signAs: 'attacker.example' });
    await send('+subscribe', { signAs: null });
    assert.deepEqual(await statuses(), []);
    assert.deepEqual(t.outbound.sent, []);
    assert.equal((await quarantined(t.db)).length, 2);
  });

  it('hostile bytes are stored, never answered with a 500', async () => {
    const before = (await quarantined(t.db)).length;
    await send('+subscribe', { signAs: null, body: 'a\0b', subject: 'x\0=?utf-16le?B?ANg=?=', prepend: ['X-Odd: a\0b'] });
    assert.equal((await quarantined(t.db)).length, before + 1);
  });

  it('a signed request subscribes, and a signed "כן" confirms', async () => {
    await send('+subscribe', { body: 'הצטרפות' });
    assert.deepEqual((await statuses()).map((s) => s.toLowerCase()), ['pending']);
    const confirmTo = t.outbound.sent.at(-1)!.replyTo;
    const suffix = confirmTo.slice(confirmTo.indexOf('+'), confirmTo.indexOf('@'));

    await send(suffix, { signAs: 'attacker.example', body: 'כן' });
    assert.deepEqual((await statuses()).map((s) => s.toLowerCase()), ['pending'], 'a forged "כן" must not confirm');

    await send(suffix, { body: 'כן\r\n\r\n\u202bבתאריך יום ד׳, 23 בדצמ׳ 2026 ב-10:00 מאת \u202ashop\u202c\u200f <\u202aa@b.co\u202c\u200f>:\u202c\r\n\r\n> \u202bלאשר?\u202c' });
    assert.deepEqual((await statuses()).map((s) => s.toLowerCase()), ['active']);
  });
});
