/**
 * AC-I1 — "An email to `cust-<id>+subscribe@` resolves to exactly that customer's tenant; an
 * email to an unknown/unresolvable local-part is dropped and never acted on."
 *
 * Both halves are asserted, and the second half is asserted POSITIVELY: an unresolvable message
 * must leave an audit row saying it was dropped. Without that, a green test would be equally
 * consistent with "the pipeline never ran".
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, TEST_MAIL_DOMAIN, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { auditRows, inboundStatuses, subscribers } from '../helpers/assertAudit.ts';

describe('AC-I1: tenant resolution from the local part', () => {
  let t: TestApp; let shop: TestTenant; let other: TestTenant;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'aci1' });
    shop = await createTenant(t.db, 'shop');
    other = await createTenant(t.db, 'yeshiva');
  });
  after(async () => { await t?.drop(); });

  it('resolves +subscribe@ to exactly that tenant, and to no other', async () => {
    await deliverInbound(t, { to: shop.address('+subscribe'), from: 'reader@example.com', body: '' });

    assert.deepEqual((await subscribers(t.db, shop.id)).map((s) => s.email), ['reader@example.com']);
    assert.deepEqual(await subscribers(t.db, other.id), [], 'the other tenant must see nothing');
  });

  it('A13: resolves the `-` separator form to the same tenant', async () => {
    await deliverInbound(t, { to: `cust-shop-subscribe@${TEST_MAIL_DOMAIN}`, from: 'dash@example.com', body: '' });
    assert.ok((await subscribers(t.db, shop.id)).some((s) => s.email === 'dash@example.com'));
  });

  it('resolves case-insensitively', async () => {
    await deliverInbound(t, { to: `CUST-SHOP+SUBSCRIBE@${TEST_MAIL_DOMAIN}`, from: 'CAPS@Example.com', body: '' });
    assert.ok((await subscribers(t.db, shop.id)).some((s) => s.email === 'caps@example.com'));
  });

  // ---- the unresolvable half ---------------------------------------------------------------
  const unresolvable = [
    ['an unknown tenant slug', `cust-999999+subscribe@${TEST_MAIL_DOMAIN}`],
    ['a local part that is not ours', `postmaster@${TEST_MAIL_DOMAIN}`],
    ['a known tenant with an unknown intent', `cust-shop+nonsense@${TEST_MAIL_DOMAIN}`],
    ['a malformed token', `cust-shop+file-NOTATOKEN@${TEST_MAIL_DOMAIN}`],
    ['a domain we do not own', 'cust-shop+subscribe@mail.attacker.example'],
  ] as const;

  for (const [name, recipient] of unresolvable) {
    it(`drops ${name} — no side effect, and a dropped audit row to prove it`, async () => {
      const before = (await subscribers(t.db, shop.id)).length;
      const sentBefore = t.outbound.sent.length;

      const res = await deliverInbound(t, { to: recipient, from: 'stranger@example.com', body: 'הצטרפות' });

      // The webhook still answers 200: the message was accepted and stored; the ACTION is what
      // did not happen. Answering an error would make the provider retry a message we will
      // always refuse.
      assert.equal(res.statusCode, 200);
      assert.equal((await subscribers(t.db, shop.id)).length, before, 'no subscriber may be created');
      assert.equal(t.outbound.sent.length, sentBefore, 'no mail may be sent — never reply to an unrouted address');

      const rows = await auditRows(t.db, null);
      const dropped = rows.filter((r) => r.action === 'inbound.dropped');
      assert.ok(dropped.length > 0, 'the drop must be recorded, or "nothing happened" is indistinguishable from "nothing ran"');

      const statuses = await inboundStatuses(t.db);
      assert.equal(statuses.find((s) => s.recipient === recipient.toLowerCase())?.status, 'dropped');
    });
  }

  it('drops mail for a suspended tenant without touching its data', async () => {
    const closed = await createTenant(t.db, 'closed-shop', { status: 'suspended' });
    await deliverInbound(t, { to: closed.address('+subscribe'), from: 'reader@example.com', body: '' });
    assert.deepEqual(await subscribers(t.db, closed.id), []);
  });
});
