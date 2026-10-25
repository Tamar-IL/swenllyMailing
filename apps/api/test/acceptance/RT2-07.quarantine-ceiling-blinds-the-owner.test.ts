/**
 * RT2-07 (AI Red Team, pass 2) — **the RT-04 quarantine ceiling suppresses the evidence and
 * keeps the noise, and the attacker chooses when it fires.**
 *
 * `checkQuarantineCeiling` bumps ONE counter — `quarantine_ceiling:tenant:<id>`, a fixed hour —
 * and past `QUARANTINE_AUDIT_CEILING` the pipeline stops writing the `inbound_quarantine` row and
 * the `audit_log` row for every later quarantine that hour. The anomaly still bumps.
 *
 * Two consequences, both attacker-controlled:
 *
 *   1. **The ceiling is a switch the attacker flips.** Cheap junk from throwaway domains (each
 *      one a fresh `preauth:domain:` bucket, so stage ①.5 never fires) fills the counter. Every
 *      quarantine for the REST of that hour — including a targeted spoof of the owner, or of a
 *      known subscriber, aimed at a file token — then leaves no quarantine row, no reason, no
 *      recorded auth verdict and no audit entry. §2.8's quarantine tab is the owner's only view of
 *      refused mail, and AC-I2 requires blocked things to be VISIBLE. What survives is an
 *      `inbound_messages` row with a status, which is not the evidence.
 *   2. **The noise it was supposed to cap is not capped.** The anomaly's scope key is still
 *      `sender:<sha256 of the CLAIMED From>` — the attacker's own choice, one row per forged
 *      address, exactly as RT-04 reported. The `anomalies_open_key` collapse never engages. So the
 *      ceiling protects the wrong table: the dashboard still floods, and the forensics do not.
 *
 * A refusal ceiling has to bound the COST of refusing without bounding the RECORD of it. Two
 * mechanisms, not one: collapse the anomaly scope-key cardinality per tenant per window (RT-04's
 * own suggested fix, still not implemented), and keep writing one durable quarantine row per
 * refusal — or, if the row must be dropped, record a counted, non-collapsible
 * `inbound.quarantine_suppressed` marker naming what was suppressed.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { anomalies, auditRows, quarantined } from '../helpers/assertAudit.ts';
import { scenarios } from '../../src/adapters/fakes/scenarios.ts';

const CEILING = 4;
/** The message the attacker actually cares about hiding: a spoof of a real subscriber. */
const TARGET = 'rivka@shop.co.il';

describe('RT2-07: an attacker turns the quarantine log off, then attacks', () => {
  let t: TestApp; let shop: TestTenant;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    t = await createTestApp({
      label: 'rt2-07',
      env: {
        QUARANTINE_AUDIT_CEILING: String(CEILING),
        // Generous, so nothing else drops the flood: this test is about the ceiling alone.
        RATE_LIMIT_TENANT: '10000', RATE_LIMIT_DOMAIN_TENANT: '10000',
        RATE_LIMIT_SENDER: '10000', RATE_LIMIT_SENDER_TENANT: '10000',
        RATE_LIMIT_PLATFORM: '100000', RATE_WINDOW_SECONDS: '3600',
      },
    });
    shop = await createTenant(t.db, 'shop');

    // Step 1 — fill the hour's ceiling with junk. A fresh domain per message, so the per-domain
    // pre-auth meter never engages and every one of these reaches the auth gate to be refused.
    for (let i = 0; i <= CEILING; i++) {
      await deliverInbound(t, {
        to: shop.address('+subscribe'), from: `noise-${i}@throwaway-${i}.example`, body: 'הצטרפות',
        messageId: `<rt2-07-noise-${i}@attacker.example>`, scenario: scenarios.dmarcFail(),
      });
    }

    // Step 2 — the attack the owner needs to be able to see afterwards.
    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: TARGET, body: 'הצטרפות',
      messageId: '<rt2-07-target@attacker.example>', scenario: scenarios.dmarcFail(),
    });
  });
  after(async () => { await t?.drop(); });

  it('the targeted spoof is still recorded as a quarantine the owner can read', async () => {
    const audited = (await auditRows(t.db, shop.id))
      .filter((r) => r.action === 'inbound.quarantined' && r.actorEmail === TARGET);
    assert.equal(audited.length, 1,
      'the refusal that matters must survive a flood the attacker sent in order to bury it');
    assert.ok((await quarantined(t.db)).length > CEILING,
      'a suppressed quarantine leaves the §2.8 tab — the owner\'s only view of refused mail — blank');
  });

  it('the dashboard noise the ceiling was added to bound is actually bounded', async () => {
    const rows = (await anomalies(t.db)).filter((a) => a.kind === 'inbound.quarantined');
    assert.ok(rows.length <= 2,
      `AC-I4 collapses a bomb into ONE row; the attacker still bought ${rows.length} by varying `
      + 'the From, which is the RT-04 finding the ceiling did not address');
  });
});
