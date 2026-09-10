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
 *
 * ---------------------------------------------------------------------------------------------
 * AMENDMENT (2026-09-10, fix round 5, code-review-2 must-fix 2): the pre-auth meter this test
 * exercises used to share `RATE_LIMIT_TENANT` (set to `TENANT_LIMIT` below); must-fix 2 gave it
 * its OWN, separately-configured ceiling (`RATE_PREAUTH_DOMAIN_PER_HOUR`, production default
 * 200) so a coarse, high, platform-wide ceiling would not double as a tight, per-tenant one. This
 * describe block now sets that new field explicitly to keep testing the SAME property (a small
 * flood against one domain trips the meter) — without the override the 24-message flood below
 * would sit well under the production default and prove nothing.
 * ---------------------------------------------------------------------------------------------
 *
 * ---------------------------------------------------------------------------------------------
 * AMENDMENT (fix round 6A, RT3-04, `docs/review/28-red-team-pass3.md`). RT3-04 found that a
 * per-CLAIMED-domain drop ceiling is a lockout weapon in this market (every real reader
 * concentrates on a handful of webmail domains) — the fix removes the DROP at this stage
 * entirely; `checkPreAuthRate` now only counts and, past its threshold, raises
 * `inbound.preauth_volume_high`. **This test's own first assertion is the one that changes**: it
 * used to read "the pre-auth meter DROPS the flood (an `inbound.rate_limited` audit row with
 * `stage: 'pre_auth'`)" — that is FALSE BY DESIGN now, on purpose, for every message at this
 * stage, not only this test's flood. "Metered" is re-proven the way the fix actually meters:
 * every message is still COUNTED on the identical key (unchanged), and crossing
 * `RATE_PREAUTH_DOMAIN_PER_HOUR` (set below to `TENANT_LIMIT`, well under this flood's 24
 * messages) enqueues exactly the `inbound.preauth_volume_high` alert job — proving the refusal
 * path still costs the attacker a signal, even though it no longer costs a drop. This is NOT a
 * silent loosening: the property this file now proves (paged, not dropped) is the Round-11
 * decision (`docs/design/13-orchestrator-decisions.md`), and the STRONGER availability property —
 * a genuine reader at the SAME domain is never locked out by the flood — is proven end to end in
 * `RT3-04.preauth-ceiling-domain-lockout.test.ts`'s amended cases, which this file does not
 * duplicate.
 * ---------------------------------------------------------------------------------------------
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
        // Fix round 5 / must-fix 2: this meter has its OWN ceiling now — see the file amendment.
        RATE_PREAUTH_DOMAIN_PER_HOUR: String(TENANT_LIMIT),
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

  it('unauthenticated traffic must be metered by something — RT3-04: counted and alerted, never dropped', async () => {
    // RT3-04: the pre-auth stage no longer drops (see the file's amendment above), so there is no
    // longer an `inbound.rate_limited` row to look for here — every one of these FLOOD messages
    // still reaches the auth gate and quarantines normally (proved by the next two assertions).
    // "Metered" now means: the shared counter crossed its threshold and paged an operator.
    const jobs = await t.db.withSystem(async (tx) => (await tx.query<{ payload: Record<string, unknown> }>(
      `SELECT payload FROM jobs WHERE kind = 'send_operator_alert'`)).rows);
    const preauthAlerts = jobs.filter((j) => j.payload['class'] === 'inbound.preauth_volume_high');
    assert.equal(preauthAlerts.length, 1,
      `${FLOOD} spoofed messages against a ${TENANT_LIMIT}/hour threshold must raise exactly one `
      + 'inbound.preauth_volume_high alert (window-deduped) — the meter still costs the attacker '
      + 'a signal even though it no longer costs a drop');
  });

  it('the bomb must collapse into a dashboard the owner can still read', async () => {
    const rows = (await anomalies(t.db)).filter((a) => a.kind === 'inbound.quarantined');
    assert.ok(rows.length < FLOOD / 2,
      `${rows.length} separate quarantine anomalies for one attack: the collapse key is `
      + '`sender:<hash of the CLAIMED From>`, which is the one thing the attacker picks');
  });

  it('every quarantine decision still writes its own permanent audit row (RT2-07: forensic ' +
     'writes are NEVER suppressed — AC-I2 requires it) — RT3-04 amendment below explains why ' +
     'this is no longer "< FLOOD"', async () => {
    // AMENDMENT (fix round 6A, RT3-04). This assertion used to read `quarantines.length < FLOOD`
    // — true only as a SIDE EFFECT of the pre-auth stage ALSO dropping some of this flood before
    // it ever reached the auth gate (the old, now-removed ceiling). RT2-07 already decided,
    // explicitly, that forensic writes are never suppressed by volume (AC-I2: every blocked
    // message must stay visible) — this file's own OLD assertion quietly contradicted that
    // decision and only kept passing because a DIFFERENT mechanism (pre-auth dropping) happened
    // to reduce the count. Now that RT3-04 has removed that drop, the contradiction surfaces: with
    // nothing dropped before the auth gate, EVERY one of the FLOOD messages reaches it and
    // quarantines, and RT2-07 says every one of those gets its own permanent audit row. The
    // CORRECTED invariant — unbounded per-message audit growth IS the accepted, disclosed design
    // (AC-I2 requires it; `audit_log` has no `purge_after` by design either, for the legal
    // retention AC-F7 requires) — what actually stays bounded is the DASHBOARD, proven in the
    // next test, not the permanent evidence trail.
    const quarantines = (await auditRows(t.db, shop.id)).filter((r) => r.action === 'inbound.quarantined');
    assert.equal(quarantines.length, FLOOD,
      'FIX (RT3-04): every message in the flood now reaches the auth gate and writes its own '
      + 'permanent audit row — nothing is suppressed pre-auth any more');
  });
});

// Extra case, beyond the red team's own suite (trust-safety-engineer, RT-04, THEN pass 2 / RT2-07):
// the pre-auth METER above is keyed on the claimed sender's DOMAIN, so an attacker who varies the
// domain per message (not just the local part) defeats it — every domain is fresh, every message
// passes the meter and reaches the quarantine decision at stage ②.
//
// AMENDMENT (2026-09-08, Trust & Safety pass 2, RT2-07, `docs/review/23-red-team-pass2.md`). This
// describe block originally asserted that a per-tenant-per-hour CEILING capped the raw number of
// `inbound_quarantine`/`audit_log` rows a domain-varying flood could write (`quarantines.length <=
// CEILING`). The AI red team's pass-2 report (RT2-07) proved that mechanism itself was the
// vulnerability: the SAME "stop writing past N" cap that bounds a 20-message flood at 6 also means
// that cheap noise sent FIRST can fill the ceiling before a targeted spoof of a real subscriber
// arrives, leaving THAT message with no row, no reason, and no recorded auth verdict — exactly the
// evidence AC-I2 requires to stay visible. Proven on paper before touching the fix: with a ceiling
// of 4 and 6 total messages (5 noise + 1 target), RT2-07 requires AT LEAST 5 of the 6 to be
// written — no "keep the first/last N" scheme can do that AND ALSO cap a 20-message flood at 6;
// the two requirements are mathematically incompatible for any mechanism that gates the RAW write
// count. RT2-07 is the newer, authoritative finding about the exact code this test exercises, so
// the fix (`pipeline.ts`, `rateGate.ts`) stops gating the forensic write at all — every quarantine
// decision is now recorded, whatever the volume — and this test is updated, with this disclosure,
// to assert the invariant that actually matters and that the fix preserves: the DASHBOARD stays
// legible. See `docs/lessons.md` and CLAUDE.md §3's "a fix ships with the innocent-traffic case"
// rule for why a test that encodes the wrong mechanism does not get to stay green by leaving the
// hole in place.
describe('RT-04 (extra): a domain-varying attacker cannot flood the owner\'s dashboard', () => {
  let t: TestApp; let shop: TestTenant;
  const CEILING = 6;
  const FLOOD2 = 20;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({
      label: 'rt04b',
      env: {
        // Generous enough that the domain-keyed pre-auth meter never fires on its own here —
        // this test isolates the quarantine stage, not the domain meter already proven above.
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

  it('RT2-07: every quarantine decision is still recorded — evidence is never the thing capped', async () => {
    const quarantines = (await auditRows(t.db, shop.id)).filter((r) => r.action === 'inbound.quarantined');
    assert.equal(quarantines.length, FLOOD2,
      'a fresh claimed domain on every message must not be able to make ANY quarantine invisible '
      + '— AC-I2 requires every blocked message to stay visible, whatever the volume (RT2-07)');
  });

  it('RT2-07: the dashboard still collapses to one row, regardless of how many domains are forged', async () => {
    const rows = (await anomalies(t.db)).filter((a) => a.kind === 'inbound.quarantined');
    assert.equal(rows.length, 1,
      `${rows.length} separate quarantine anomalies for one attack: the scope key must be `
      + '(tenant, hour), not the attacker\'s own claimed sender');
    assert.equal(rows[0]?.occurrences, FLOOD2, 'the running count must reflect every quarantine, not just the capped ones');
  });
});
