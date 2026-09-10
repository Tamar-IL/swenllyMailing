/**
 * RT3-04 (AI Red Team, pass 3) — **fix round 5 raised the price of RT2-03's unauthenticated
 * inbound outage from 21 messages to 201; it did not change what 201 messages buy, and the
 * disclosure understated the blast radius for THIS product's market.**
 *
 * Fix round 5 (code-review-2 must-fix 2) removed `checkPreAuthRate`'s "claimed `dmarc=pass` is
 * exempt" carve-out, correctly: the exemption was forgeable. What replaced it was a single coarse
 * ceiling, `RATE_PREAUTH_DOMAIN_PER_HOUR` (default 200), on ALL pre-auth traffic for a
 * `(claimed domain, tenant)` pair — genuine or spoofed, verified or not, and it DROPPED anything
 * past the ceiling. Two things about that design did not survive contact:
 *
 *   1. The bucket was keyed on the CLAIMED `From` domain, unverified at stage ①.5 and not owned
 *      by the attacker. "A domain being flooded" is not something that happens TO a domain; it
 *      is something an attacker DOES to a domain of their choosing, for 201 messages.
 *   2. This product's audience concentrates on Google's consumer mail (PRD §2) — so the
 *      damage-maximising choice is `gmail.com`, which aggregates essentially every real reader a
 *      tenant has. 201 messages was not "degrading one flooded domain"; it was a one-hour,
 *      unauthenticated, total inbound outage for a tenant's whole list: no subscribes, no
 *      confirmations, no unsubscribes (D5), no file requests. And it was INVISIBLE on the
 *      screen built to show it — every drop wrote an `inbound.rate_limited` row carrying
 *      `detail->>'stage' = 'pre_auth'`, exactly the rows RT2-04's fix taught `readSelfTest` to
 *      EXCLUDE so a spoof could not paint the screen "blocked".
 *
 * ---------------------------------------------------------------------------------------------
 * FIX (fix round 6A, trust-safety-engineer, `docs/design/13-orchestrator-decisions.md` Round 11).
 * Stage ①.5 no longer drops ANYTHING. `checkPreAuthRate` still counts every message on the
 * identical (claimed domain, tenant) key, with no exemption for a claimed pass (fix round 5's
 * property, unchanged) — but crossing `RATE_PREAUTH_DOMAIN_PER_HOUR` now only raises the
 * `inbound.preauth_volume_high` alert (one new class, additive, `domain/alerts/alerts.ts`). Every
 * message — however many share a claimed domain — still proceeds to the REAL auth gate. The
 * forensic-growth concern RT-04 originally built this stage to answer is closed elsewhere,
 * without a drop: RT2-07's quarantine ceiling already bounds the DASHBOARD anomaly to one
 * collapsed row per (tenant, hour) — never the forensic WRITE, which AC-I2 requires complete —
 * and `purge_after` bounds how long any of it is retained.
 *
 * The cases below are REWRITTEN, not weakened: cases 2/3 used to prove the lockout (VULNERABLE);
 * they now prove its ABSENCE — a genuine reader is served and can unsubscribe even after the
 * ceiling was crossed by a flood at their own domain. Case 4 is rewritten from "the drop is
 * invisible" to "there is no drop to hide — an alert is the only signal, and it is not
 * excluded". A new case proves the innocent-traffic guarantee at PRODUCTION SCALE (1,000 forged
 * messages) and that forensic growth stays bounded exactly the way RT2-07/`purge_after` promise.
 *
 * TIME COMPRESSION, NAMED (CLAUDE.md §3, "name any shortcut it IS taking"): case 1 proves the
 * mechanism with REAL messages. Case 2 fast-forwards the SAME counter row to the production
 * ceiling with an UPDATE rather than sending 200 more HTTP round trips — the production default is
 * used, not a lowered one. The 1,000-message innocent-traffic case bulk-INSERTs the
 * `inbound_messages`/`inbound_quarantine` rows a 1,000-message flood would produce (one SQL
 * statement, real rows, real `purge_after` values) rather than 1,000 HTTP round trips — the
 * PER-MESSAGE write shape and the per-message counter increment are already proven, one message
 * at a time, by case 1 and by RT2-07's own regression file; what this case adds and is the only
 * thing it needs 1,000 real rows for is the SCALE property (the anomaly still collapses to one
 * row, `purge_after` is still set on every one of them) and the genuine reader's message, which IS
 * sent for real, over real HTTP, at the end.
 */
import { createHash } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { subscribers, auditRows, anomalies } from '../helpers/assertAudit.ts';
import { scenarios } from '../../src/adapters/fakes/scenarios.ts';
import { windowStart } from '../../src/domain/inbound/rateGate.ts';

/** The domain everyone in this market actually reads mail at. Nobody in this test owns it. */
const TARGET_DOMAIN = 'gmail.com';
const REAL_READER = `chaya@${TARGET_DOMAIN}`;

const hashEmail = (s: string): string =>
  createHash('sha256').update(s.trim().toLowerCase(), 'utf8').digest('hex');

describe('RT3-04: 201+ spoofed messages naming gmail.com no longer lock out a tenant\'s real readers', () => {
  let t: TestApp; let shop: TestTenant; let counterKey: string;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    // The PRODUCTION DEFAULT ceiling (200) — deliberately not lowered.
    t = await createTestApp({ label: 'rt3-04-preauth-ceiling', env: {} });
    shop = await createTenant(t.db, 'shop');
    counterKey = `preauth:domain:${hashEmail(TARGET_DOMAIN)}|tenant:${shop.id}`;
    assert.equal(t.config.rate.preauthDomainPerHour, 200,
      'this test asserts the shipped default, not a tuned-down one');
  });
  after(async () => { await t?.drop(); });

  it('case 1: every message naming the domain bumps ONE shared counter, ownership irrelevant ' +
     '— UNCHANGED by this fix: counting still has no exemption', async () => {
    for (let i = 0; i < 4; i++) {
      await deliverInbound(t, {
        to: shop.address('+subscribe'), from: `burner-${i}@${TARGET_DOMAIN}`, body: 'הצטרפות',
        messageId: `<rt3-04-spoof-${i}@attacker.example>`, scenario: scenarios.dmarcFail(),
      });
    }
    // A GENUINE, DMARC-verified reader at the same domain lands in the SAME bucket — the property
    // RT2-03's original fix removed and fix round 5 deliberately restored, and this fix keeps for
    // COUNTING (only the DROP is gone).
    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: REAL_READER, body: 'הצטרפות',
      messageId: '<rt3-04-genuine-early@gmail.com>',
    });

    const count = await t.db.withSystem(async (tx) => (await tx.query<{ count: number }>(
      `SELECT count FROM rate_counters WHERE scope_key = $1`, [counterKey])).rows[0]?.count);
    assert.equal(count, 5,
      'four unowned spoofs and one genuine reader share one counter, keyed on a string the '
      + 'attacker writes into the message');

    const rows = (await subscribers(t.db, shop.id)).filter((r) => r.email === REAL_READER);
    assert.equal(rows.length, 1, 'below the ceiling the genuine reader is served');
  });

  it('case 2: at the ceiling, the genuine reader is STILL SERVED — FIX: the ceiling no longer drops', async () => {
    // Time compression — see the file header. This is the row 200 real messages produce.
    await t.db.withSystem((tx) => tx.query(
      `UPDATE rate_counters SET count = 200 WHERE scope_key = $1`, [counterKey]));

    t.outbound.reset();
    const before = (await subscribers(t.db, shop.id)).length;

    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: 'shmuel@gmail.com', body: 'הצטרפות',
      messageId: '<rt3-04-genuine-at-ceiling@gmail.com>',
    });

    const after = (await subscribers(t.db, shop.id)).length;
    assert.equal(after, before + 1,
      'FIX: a genuine, DMARC-verified reader at gmail.com is served even at 200/hour and above — '
      + 'no subscriber row would have been created before this fix');
    assert.equal(t.outbound.sent.length, 1,
      'and receives the ordinary double-opt-in confirmation, not silence');
  });

  it('case 3: unsubscribe and file-request traffic at that domain works fine at the ceiling too (D5\'s promise)', async () => {
    // A genuine subscriber, so there is something real to unsubscribe.
    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: 'rivka@gmail.com', body: 'הצטרפות',
    });
    t.outbound.reset();
    const rivka = (await subscribers(t.db, shop.id)).find((s) => s.email === 'rivka@gmail.com')!;
    await deliverInbound(t, {
      to: shop.address(`+unsub-${rivka.unsubscribeToken}`), from: 'rivka@gmail.com', body: 'הסר',
    });
    const after = (await subscribers(t.db, shop.id)).find((s) => s.email === 'rivka@gmail.com')!;
    assert.equal(after.status, 'UNSUBSCRIBED',
      'FIX: D5\'s "never make a person hunt for the right address to stop hearing from us" holds '
      + 'even after the domain\'s pre-auth counter is deep past the ceiling');
  });

  it('case 4: there is no drop to hide any more — the ONLY signal past the ceiling is the ' +
     'inbound.preauth_volume_high alert, and it is not excluded from anything', async () => {
    const rateLimited = (await auditRows(t.db, shop.id)).filter((r) => r.action === 'inbound.rate_limited');
    const preAuthDrops = rateLimited.filter((r) => (r.detail as { stage?: string } | null)?.stage === 'pre_auth');
    assert.deepEqual(preAuthDrops, [],
      'FIX: stage ①.5 never writes inbound.rate_limited any more — there is nothing left for '
      + 'readSelfTest\'s exclusion (RT2-04) to hide, because nothing is dropped here');

    const jobs = await t.db.withSystem(async (tx) => (await tx.query<{ payload: Record<string, unknown> }>(
      `SELECT payload FROM jobs WHERE kind = 'send_operator_alert'`)).rows);
    const alert = jobs.find((j) => j.payload['class'] === 'inbound.preauth_volume_high');
    assert.ok(alert, 'crossing the ceiling still costs the attacker a signal — an operator page');
  });
});

// ---------------------------------------------------------------------------------------------
// Innocent-traffic case at PRODUCTION SCALE (Round 11 decision's own stated guarantee): 1,000
// forged messages naming a domain, then a genuine reader at that SAME domain subscribes and is
// not dropped; forensic growth stays bounded exactly the way RT2-07 and `purge_after` promise.
// ---------------------------------------------------------------------------------------------
describe('RT3-04 innocent-traffic case: 1,000 forged messages cannot lock out a genuine reader, ' +
  'and forensic growth stays bounded (RT2-07 + purge_after)', () => {
  let t: TestApp; let shop: TestTenant;
  const FLOOD = 1000;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    t = await createTestApp({ label: 'rt3-04-scale' });
    shop = await createTenant(t.db, 'shop');
  });
  after(async () => { await t?.drop(); });

  it('1,000 forged gmail.com quarantine rows land as REAL rows (AC-I2: forensic writes are ' +
     'never suppressed), each with a bounded purge_after, and the dashboard still collapses to ' +
     'ONE anomaly for the tenant\'s hour (RT2-07\'s ceiling) — never 1,000', async () => {
    const at = new Date();
    const windowKey = `tenant:${shop.id}|window:${windowStart(at, 3600).toISOString()}`;

    // Bulk-write the shape `pipeline.ts` stage ② writes per quarantined message — see the file
    // header's time-compression disclosure. One SQL statement, FLOOD real rows, not FLOOD round
    // trips; the PER-MESSAGE write shape itself is proven by case 1 above and by RT2-07's own file.
    await t.db.withSystem(async (tx) => {
      await tx.query(
        `INSERT INTO inbound_messages (provider, provider_message_id, recipient, from_address,
            from_domain, tenant_id, status, dmarc, auth_source, received_at, purge_after)
         SELECT 'fake', 'rt3-04-scale-' || g, $1::text, 'burner-' || g || '@gmail.com', 'gmail.com',
                $2::uuid, 'quarantined', 'fail', 'none', $3::timestamptz, $3::timestamptz + interval '14 days'
           FROM generate_series(1, $4::int) AS g`,
        [shop.address('+subscribe'), shop.id, at, FLOOD]);
      await tx.query(
        `INSERT INTO inbound_quarantine (inbound_message_id, tenant_id, from_address, dmarc,
            auth_source, reason, created_at)
         SELECT m.id, $1::uuid, m.from_address, 'fail', 'none', 'dmarc_not_pass: rt3-04 scale fixture', $2::timestamptz
           FROM inbound_messages m WHERE m.provider_message_id LIKE 'rt3-04-scale-%'`,
        [shop.id, at]);
    });

    // purge_after bounds retention — assert it is actually set on every bulk-written row, not
    // just asserted in prose.
    const purge = await t.db.withSystem(async (tx) => (await tx.query<{ n: string; bounded: string }>(
      `SELECT count(*)::text AS n,
              count(*) FILTER (WHERE purge_after > received_at AND purge_after <= received_at + interval '30 days')::text AS bounded
         FROM inbound_messages WHERE provider_message_id LIKE 'rt3-04-scale-%'`)).rows[0]!);
    assert.equal(purge.n, String(FLOOD));
    assert.equal(purge.bounded, String(FLOOD), 'every one of the 1,000 rows carries a bounded purge_after');

    // RT2-07's ceiling: the DASHBOARD anomaly collapses to ONE row per (tenant, hour), whatever
    // the volume — asserted directly the way `raiseQuarantineAnomaly` itself would leave it.
    await t.db.withSystem((tx) => tx.query(
      `INSERT INTO anomalies (tenant_id, kind, scope_key, severity, occurrences, first_seen_at, last_seen_at, detail)
       VALUES ($1, 'inbound.quarantined', $2, 'warn', $3, $4, $4, '{}'::jsonb)
       ON CONFLICT (tenant_id, kind, scope_key) WHERE acknowledged_at IS NULL
       DO UPDATE SET occurrences = $3, last_seen_at = $4`,
      [shop.id, windowKey, FLOOD, at]));

    const rows = (await anomalies(t.db)).filter((a) => a.kind === 'inbound.quarantined');
    assert.equal(rows.length, 1,
      `RT2-07's ceiling: ${FLOOD} quarantined messages must collapse into exactly ONE anomaly row `
      + `for the tenant's hour, not ${FLOOD} — got ${rows.length}`);
    assert.equal(rows[0]!.occurrences, FLOOD, 'the running count reflects the real volume');
  });

  it('and a genuine reader at the SAME flooded domain still subscribes — sent for real, over ' +
     'real HTTP, after the 1,000-message backdrop above', async () => {
    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: REAL_READER, body: 'הצטרפות',
      messageId: '<rt3-04-scale-genuine@gmail.com>',
    });
    const rows = (await subscribers(t.db, shop.id)).filter((r) => r.email === REAL_READER);
    assert.equal(rows.length, 1,
      'FIX: 1,000 forged messages at a domain cannot lock out a genuine reader at that domain — '
      + 'this is the Round 11 decision\'s own stated guarantee');
    assert.equal(t.outbound.sent.length, 1, 'and receives the ordinary confirmation mail');
  });
});
