/**
 * RT2-06 (AI Red Team, pass 2) — **the RT-02 fix moved the hijack, it did not remove it, and
 * migration 0060 deliberately leaves the slug that performs it registerable.**
 *
 * Before the fix: registering slug `X` stole `X-subscribe`'s bare catch-all.
 * After the fix (`bare` outranks `dash`): registering slug `X-subscribe` steals tenant `X`'s
 * A13 DASH-FORM subscribe address, `cust-X-subscribe@`.
 *
 * `0060_reserved_tenant_slugs.sql` is explicit that it declines to reserve the `-subscribe`
 * suffix, on the grounds that "the parser fix already closes [it] completely (proven by RT-02's
 * own end-to-end assertions)". RT-02's assertions prove the OLD direction closed. They say
 * nothing about the new one, because in RT-02's fixture `shop-subscribe` was the honest tenant.
 * Swap the roles — register `shop-subscribe` AFTER `shop`, which every CHECK constraint allows —
 * and mail addressed to `cust-shop-subscribe@` resolves, at the top-ranked `bare` tier, to the
 * newcomer.
 *
 * A13 exists precisely because `cust-shop+subscribe@` does not survive every client ("a client
 * that mangles plus-addressing must still route"), so `cust-shop-subscribe@` is a supported,
 * load-bearing input. Two shapes of the same capture, both measured below:
 *
 *   - with a keyword in the body, the reader is ENROLLED on the newcomer's list, a pending
 *     consent record is minted carrying their raw text and their DMARC verdict, and they are
 *     mailed a confirmation branded `shop-subscribe publishing`. That is RT-02's blast radius,
 *     mirrored: the artifact in the wrong tenant is a consent record;
 *   - with an empty body — what a reader using the address as an INTENT address actually sends —
 *     the message still lands in the newcomer's tenant (`inbound.unhandled`, with the reader's
 *     address in the audit log and the inbound log), and tenant `shop`'s A13 fallback address is
 *     silently dead.
 *
 * Two ways to close it, and 0060's own header rejects only the first:
 *   - forbid the suffix (the collateral cost the migration correctly objects to), or
 *   - refuse a signup whose slug, split at any hyphen, yields an EXISTING tenant plus an intent
 *     word — a signup-time check with no collateral cost at all, which the migration does not
 *     consider.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { TEST_MAIL_DOMAIN, createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { auditRows, consentRecords, subscribers } from '../helpers/assertAudit.ts';

const KEYWORD_READER = 'devora@reader.co.il';
const SILENT_READER = 'chana@reader.co.il';

describe('RT2-06: registering `<victim>-subscribe` captures the victim\'s A13 dash address', () => {
  let t: TestApp; let shop: TestTenant; let newcomer: TestTenant;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    t = await createTestApp({ label: 'rt2-06' });
    shop = await createTenant(t.db, 'shop');                 // the victim, registered FIRST
    newcomer = await createTenant(t.db, 'shop-subscribe');   // registered second, and permitted

    await deliverInbound(t, {
      to: `cust-shop-subscribe@${TEST_MAIL_DOMAIN}`, from: KEYWORD_READER, body: 'הצטרפות',
      messageId: '<rt2-06-keyword@reader.co.il>',
    });
    await deliverInbound(t, {
      to: `cust-shop-subscribe@${TEST_MAIL_DOMAIN}`, from: SILENT_READER, body: '',
      messageId: '<rt2-06-silent@reader.co.il>',
    });
  });
  after(async () => { await t?.drop(); });

  it('the slug that performs the hijack is registerable at all', () => {
    // Stated as its own case because 0060 chose not to forbid it, and that choice is the finding.
    assert.equal(newcomer.slug, 'shop-subscribe');
  });

  it('the reader is enrolled on the tenant they addressed, not on the newcomer\'s list', async () => {
    assert.deepEqual(await subscribers(t.db, newcomer.id), [],
      'a newcomer must not inherit an existing tenant\'s dash-form subscribe traffic');
    assert.equal((await subscribers(t.db, shop.id)).filter((r) => r.email === KEYWORD_READER).length, 1,
      'the A13 dash form of `cust-shop+subscribe@` must still reach tenant `shop`');
  });

  it('no consent record is minted in the newcomer\'s tenant', async () => {
    assert.deepEqual(await consentRecords(t.db, newcomer.id), [],
      'a consent record in the wrong tenant is the artifact this product cannot un-write');
  });

  it('the confirmation is branded by the tenant the reader addressed', () => {
    const sent = t.outbound.sent;
    assert.equal(sent.length, 1, 'exactly one double-opt-in confirmation');
    assert.ok(!(sent[0]!.fromName ?? '').includes(newcomer.displayName),
      `the confirmation must not be branded "${newcomer.displayName}"`);
  });

  it('an empty message does not leak a third party\'s address into the newcomer\'s tenant', async () => {
    const actors = (await auditRows(t.db, newcomer.id)).map((r) => r.actorEmail);
    assert.ok(!actors.includes(SILENT_READER),
      'the reader\'s address, message and DMARC verdict must not land in a tenant they never wrote to');
  });
});
