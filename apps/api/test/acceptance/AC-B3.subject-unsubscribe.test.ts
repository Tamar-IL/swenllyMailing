/**
 * AC-B3, the way people really write: "הסר" in the subject and an empty mail, sent to an address that otherwise SUBSCRIBES.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { assertAudited, subscribers } from '../helpers/assertAudit.ts';
import { subscribeAndConfirm } from '../helpers/broadcast.ts';

describe('AC-B3: the word in the subject', { skip: !clusterIsUp() }, () => {
  let t: TestApp, shop: TestTenant;
  before(async () => { t = await createTestApp({ label: 'b3subject' }); shop = await createTenant(t.db, 'shop'); });
  after(async () => { await t.drop(); });

  it('an empty mail with "הסר" as its subject removes them, on the sign-up address too', async () => {
    const who = 'leaver@reader.example';
    await subscribeAndConfirm(t, shop, who);
    await deliverInbound(t, { to: shop.address('+subscribe'), from: who, subject: 'הסר', body: '', messageId: '<s1>' });
    assert.equal((await subscribers(t.db, shop.id)).find((s) => s.email === who)?.status, 'UNSUBSCRIBED');
    await assertAudited(t.db, 'unsubscribe.applied', shop.id);
  });

  it('and a stranger who writes "הצטרפות" only in the subject of the general address is not signed up by it', async () => {
    await deliverInbound(t, { to: shop.address(''), from: 'stranger@reader.example', subject: 'הצטרפות', body: '', messageId: '<s2>' });
    assert.equal((await subscribers(t.db, shop.id)).some((s) => s.email === 'stranger@reader.example'), false);
  });
});
