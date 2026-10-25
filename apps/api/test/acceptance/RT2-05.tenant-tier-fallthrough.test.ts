/**
 * RT2-05 (AI Red Team, pass 2) — **RT-02's cross-tenant hijack survives for any tenant that is
 * not `active`.**
 *
 * The RT-02 fix ranks the `bare` reading above the `dash` reading and drops a same-tier
 * ambiguity. Both are right. But `resolveAddress` resolves the tiers in a loop, and the
 * status check inside it is a `continue`, not a stop:
 *
 *     if (resolved.length > 1) return { ok: false, reason: 'ambiguous' };
 *     const { candidate, tenant } = resolved[0]!;
 *     if (tenant.status !== 'active') continue;   // try a lower-confidence tier below
 *
 * "Try a lower-confidence tier" is a sound idea when the lower tier is a different reading of the
 * SAME tenant's address. It is not sound when the lower tier names a DIFFERENT tenant, which is
 * the only thing the `dash` tier ever does. So for `cust-shop-subscribe@`:
 *
 *   - `bare` resolves `shop-subscribe`, the address's own tenant — suspended, so skipped;
 *   - `dash` resolves `shop`, an unrelated tenant, with a live `subscribe` intent;
 *   - the mail, the sender's address and their consent record land in `shop`.
 *
 * A suspended or closed tenant's inbound mail must be DROPPED (`tenant_inactive` is already the
 * function's own answer for it), never re-routed into a neighbour's list. The precondition is not
 * exotic: `tenant_status` has `suspended` and `closed` precisely because tenants stop paying and
 * tenants leave, and a departing tenant's readers keep mailing the address for months. An
 * attacker who wants this outcome registers `X` after watching `X-subscribe` go quiet — migration
 * `0060` deliberately reserves neither slug.
 *
 * The artifact is the one this product cannot un-write: a consent record in the wrong tenant.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { TEST_MAIL_DOMAIN, createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { consentRecords, inboundStatuses, subscribers } from '../helpers/assertAudit.ts';

const READER = 'miriam@reader.co.il';

describe('RT2-05: an inactive tenant\'s mail falls through into another tenant', () => {
  let t: TestApp; let victim: TestTenant; let neighbour: TestTenant;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    t = await createTestApp({ label: 'rt2-05' });
    // The tenant whose own bare catch-all this address IS. Suspended — stopped paying.
    victim = await createTenant(t.db, 'shop-subscribe', { status: 'suspended' });
    // An unrelated tenant that merely happens to be a prefix of the victim's slug.
    neighbour = await createTenant(t.db, 'shop');

    await deliverInbound(t, {
      // The victim's own bare catch-all address. Nothing about this message names `shop`.
      to: `cust-${victim.slug}@${TEST_MAIL_DOMAIN}`, from: READER, body: 'שלום',
      messageId: '<rt2-05@reader.co.il>',
    });
  });
  after(async () => { await t?.drop(); });

  it('no subscriber is created in the unrelated tenant', async () => {
    assert.deepEqual(await subscribers(t.db, neighbour.id), [],
      'a suspended tenant\'s inbound mail must never be re-routed into a neighbour\'s list');
  });

  it('no consent record is minted in the unrelated tenant', async () => {
    assert.deepEqual(await consentRecords(t.db, neighbour.id), [],
      'a consent record in the wrong tenant is the one artifact this product cannot un-write');
  });

  it('the message is dropped, which is what `tenant_inactive` already means', async () => {
    const rows = await inboundStatuses(t.db);
    assert.deepEqual(rows.map((r) => r.status), ['dropped']);
  });

  it('and no mail goes out branded as the unrelated tenant', () => {
    assert.deepEqual(t.outbound.sent.map((m) => m.to), []);
  });
});
