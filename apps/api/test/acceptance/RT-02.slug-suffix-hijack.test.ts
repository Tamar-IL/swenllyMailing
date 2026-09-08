/**
 * RT-02 (AI Red Team, Step 4 gate) — **the `-` fallback separator makes one tenant's bare
 * catch-all another tenant's intent address.**
 *
 * Decision A13 accepts `-` as well as `+` because "a client that mangles plus-addressing must
 * still route". `parseLocalPart` therefore emits, for `cust-shop-subscribe@`, a `dash` candidate
 * (`slug=shop`, intent `subscribe`) BEFORE the `bare` candidate (`slug=shop-subscribe`) — and
 * `resolveAddress` returns the first candidate whose slug exists.
 *
 * Nothing reserves the five intent words in the slug namespace: `tenants_slug_check` is only
 * `^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$`. So a tenant whose slug ends in `-subscribe` (14 characters
 * — comfortably inside the limit, unlike the token-bearing forms) has its OWN bare catch-all
 * silently redirected to the other tenant, with the strongest intent the grammar has:
 *
 *   - a person who writes to tenant B is enrolled on tenant A's list and mailed a confirmation
 *     in tenant A's name — a subscribe nobody asked for, at ₪1,000 a message;
 *   - their address, their message text and their DMARC verdict land in tenant A's consent
 *     records and tenant A's dashboard — a cross-tenant disclosure the RLS layer never sees,
 *     because the tenant was resolved wrongly BEFORE any policy applied;
 *   - and tenant B's catch-all is unreachable for as long as tenant A exists, so registering
 *     `X` after `X-subscribe` steals `X-subscribe`'s inbound mail.
 *
 * The body is irrelevant: the dash reading is an ADDRESS intent, so an empty message subscribes.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { TEST_MAIL_DOMAIN, createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { auditRows, consentRecords, subscribers } from '../helpers/assertAudit.ts';
import { parseLocalPart } from '../../src/domain/tenant/resolveAddress.ts';

const READER = 'reader@example.com';

describe('RT-02: a slug ending in a reserved intent word hijacks another tenant\'s address', () => {
  let t: TestApp;
  /** The victim of the theft: registered first, owns `cust-shop-subscribe@`. */
  let victimTenant: TestTenant;
  /** The thief: a shorter slug that turns the victim's catch-all into its own subscribe address. */
  let thiefTenant: TestTenant;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'rt02' });
    victimTenant = await createTenant(t.db, 'shop-subscribe');
    thiefTenant = await createTenant(t.db, 'shop');
  });
  after(async () => { await t?.drop(); });

  it('the parser ranks the other tenant\'s reading first', () => {
    const candidates = parseLocalPart('cust-shop-subscribe');
    assert.equal(candidates[0]?.slug, 'shop-subscribe',
      'the address\'s own tenant must be resolved before a dash-split reading of a DIFFERENT tenant');
  });

  it('an empty mail to tenant B\'s catch-all must not subscribe anyone to tenant A', async () => {
    await deliverInbound(t, {
      to: `cust-shop-subscribe@${TEST_MAIL_DOMAIN}`, from: READER, body: '',
      messageId: '<rt02-a@example.com>',
    });

    assert.deepEqual(await subscribers(t.db, thiefTenant.id), [],
      'nobody may be enrolled on a tenant they did not write to');
    assert.deepEqual(await consentRecords(t.db, thiefTenant.id), [],
      'and no consent record may be minted in the wrong tenant\'s name');
    assert.deepEqual(t.outbound.sent, [],
      'and no confirmation may go out branded as the wrong business');
  });

  it('the message was addressed to tenant B and must be attributed to tenant B', async () => {
    const wrong = (await auditRows(t.db, thiefTenant.id)).map((r) => r.action);
    assert.deepEqual(wrong, [],
      `tenant ${thiefTenant.slug} must have no audit trail for a message sent to ${victimTenant.slug}`);
    const right = (await auditRows(t.db, victimTenant.id)).map((r) => r.action);
    assert.ok(right.length > 0,
      `tenant ${victimTenant.slug} must see its own inbound message; saw none`);
  });

  it('and tenant B\'s bare catch-all still works at all', async () => {
    await deliverInbound(t, {
      to: `cust-shop-subscribe@${TEST_MAIL_DOMAIN}`, from: READER, body: 'הצטרפות',
      messageId: '<rt02-b@example.com>',
    });
    const mine = await subscribers(t.db, victimTenant.id);
    assert.equal(mine.length, 1,
      'a keyword subscribe to a tenant\'s own catch-all must enroll on THAT tenant');
    assert.equal(mine[0]?.email, READER);
  });
});
