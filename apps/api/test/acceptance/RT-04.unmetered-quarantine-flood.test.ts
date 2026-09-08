/**
 * RT-04 (AI Red Team, Step 4 gate) — **the cheapest inbound traffic is the only unmetered
 * traffic.**
 *
 * The pipeline's stage order is deliberate and correct: ② AUTH GATE runs before ③ RATE GATE, so a
 * spoofed message can never reach tenant data. The side effect nobody costed is that a message
 * that fails the auth gate is never counted against ANY limit — `checkRate` is only reached by a
 * message that already passed DMARC.
 *
 * Every quarantined message still writes: an `inbound_messages` row, an `inbound_quarantine` row,
 * an `audit_log` row, and an anomaly keyed `sender:<sha256 of the CLAIMED From>`. The
 * `anomalies_open_key` index is what turns "a 200-message bomb into ONE dashboard row" (AC-I4) —
 * but it collapses on the scope key, and the attacker chooses the scope key by choosing which
 * address to forge. Vary the forged From and the collapse never happens.
 *
 * So an attacker with no DMARC pass, no token and no relationship to the tenant can, at the cost
 * of sending mail:
 *
 *   - write one `warn` anomaly row per forged address into the owner's dashboard, burying every
 *     real anomaly under names of people who never wrote (AC-D1's "the owner must see it"
 *     becomes "the owner cannot find it"), and
 *   - grow four tables without bound, with the audit log — append-only and, unlike
 *     `inbound_messages`, carrying no `purge_after` — as the one that never comes back.
 *
 * The auth gate is right to refuse. The refusal path needs its own meter.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { anomalies, auditRows } from '../helpers/assertAudit.ts';
import { scenarios } from '../../src/adapters/fakes/scenarios.ts';

/** Well past every limit the app was configured with below. */
const FLOOD = 24;
const TENANT_LIMIT = 5;

describe('RT-04: spoofed mail is unmetered, and floods the owner\'s dashboard', () => {
  let t: TestApp; let shop: TestTenant;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({
      label: 'rt04',
      env: {
        RATE_LIMIT_TENANT: String(TENANT_LIMIT),
        RATE_LIMIT_SENDER: String(TENANT_LIMIT),
        RATE_LIMIT_SENDER_TENANT: String(TENANT_LIMIT),
        RATE_LIMIT_PLATFORM: String(TENANT_LIMIT),
        RATE_WINDOW_SECONDS: '3600',
      },
    });
    shop = await createTenant(t.db, 'shop');

    // One spoofed message per forged victim: no DMARC pass, no token, no relationship.
    for (let i = 0; i < FLOOD; i++) {
      await deliverInbound(t, {
        to: shop.address('+subscribe'), from: `victim-${i}@shop.co.il`, body: 'הצטרפות',
        messageId: `<rt04-${i}@attacker.example>`, scenario: scenarios.dmarcFail(),
      });
    }
  });
  after(async () => { await t?.drop(); });

  it('unauthenticated traffic must be metered by something', async () => {
    const limited = (await auditRows(t.db, shop.id)).filter((r) => r.action === 'inbound.rate_limited');
    assert.ok(limited.length > 0,
      `${FLOOD} spoofed messages passed every limit (all set to ${TENANT_LIMIT}) without one drop: `
      + 'the rate gate sits BEHIND the auth gate, so the cheapest traffic is the only free traffic');
  });

  it('the bomb must collapse into a dashboard the owner can still read', async () => {
    const rows = (await anomalies(t.db)).filter((a) => a.kind === 'inbound.quarantined');
    assert.ok(rows.length < FLOOD / 2,
      `${rows.length} separate quarantine anomalies for one attack: the collapse key is `
      + '`sender:<hash of the CLAIMED From>`, which is the one thing the attacker picks');
  });

  it('and must not grow the append-only audit log without bound', async () => {
    const quarantines = (await auditRows(t.db, shop.id)).filter((r) => r.action === 'inbound.quarantined');
    assert.ok(quarantines.length < FLOOD,
      `${quarantines.length} permanent audit rows written by an unauthenticated sender; `
      + '`audit_log` has no `purge_after` and no retention sweep');
  });
});

// Extra negative case, beyond the red team's own suite (trust-safety-engineer, RT-04): the
// pre-auth METER above is keyed on the claimed sender's DOMAIN, so an attacker who varies the
// domain per message (not just the local part) defeats it — every domain is fresh, every message
// passes the meter. The per-tenant-per-hour CEILING on the quarantine write itself is the
// complementary control that does not care how the attacker varies their claimed identity.
describe('RT-04 (extra): a domain-varying attacker still hits the per-tenant quarantine ceiling', () => {
  let t: TestApp; let shop: TestTenant;
  const CEILING = 6;
  const FLOOD2 = 20;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({
      label: 'rt04b',
      env: {
        // Generous enough that the domain-keyed pre-auth meter never fires on its own here —
        // this test isolates the CEILING, not the domain meter already proven above.
        RATE_LIMIT_TENANT: '500', RATE_LIMIT_SENDER: '500', RATE_LIMIT_SENDER_TENANT: '500',
        RATE_LIMIT_PLATFORM: '500', RATE_WINDOW_SECONDS: '3600',
        QUARANTINE_AUDIT_CEILING: String(CEILING),
      },
    });
    shop = await createTenant(t.db, 'shop');

    for (let i = 0; i < FLOOD2; i++) {
      await deliverInbound(t, {
        to: shop.address('+subscribe'), from: `victim@evil-${i}.example`, body: 'הצטרפות',
        messageId: `<rt04b-${i}@attacker.example>`, scenario: scenarios.dmarcFail(),
      });
    }
  });
  after(async () => { await t?.drop(); });

  it('a fresh claimed domain on every message still cannot buy an unbounded number of quarantine rows', async () => {
    const quarantines = (await auditRows(t.db, shop.id)).filter((r) => r.action === 'inbound.quarantined');
    assert.ok(quarantines.length <= CEILING,
      `${quarantines.length} quarantine audit rows written against a ceiling of ${CEILING} — `
      + 'varying the claimed domain must not buy an unbounded number of permanent rows');
    assert.ok(quarantines.length > 0, 'the ceiling must still allow SOME evidence through, not none');
  });
});
