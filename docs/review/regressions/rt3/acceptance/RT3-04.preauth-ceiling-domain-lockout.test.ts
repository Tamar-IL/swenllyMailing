/**
 * RT3-04 (AI Red Team, pass 3) — **fix round 5 raised the price of RT2-03's unauthenticated
 * inbound outage from 21 messages to 201; it did not change what 201 messages buy, and the
 * disclosure understates the blast radius for THIS product's market.**
 *
 * Fix round 5 (code-review-2 must-fix 2) removed `checkPreAuthRate`'s "claimed `dmarc=pass` is
 * exempt" carve-out, correctly: the exemption was forgeable. What replaced it is a single coarse
 * ceiling, `RATE_PREAUTH_DOMAIN_PER_HOUR` (default 200), on ALL pre-auth traffic for a
 * `(claimed domain, tenant)` pair — genuine or spoofed, verified or not. `rateGate.ts` discloses
 * the cost in these words:
 *
 *   > a legitimate domain being FLOODED ... at more than 10× a normal SENDER's volume in one hour
 *   > is ALSO degraded by this ceiling
 *
 * Two things about that sentence are worth attacking:
 *
 *   1. The bucket is keyed on the CLAIMED `From` domain (`message.fromDomain`), which nothing has
 *      verified at stage ①.5 and which the attacker does not have to own — RT2-03's original
 *      point, unchanged by the fix. So "a domain being flooded" is not a thing that happens TO a
 *      domain; it is a thing an attacker DOES to a domain of their choosing, for 201 messages.
 *   2. "a normal SENDER's volume" is the wrong unit. A domain is not a sender. `docs/research`
 *      and PRD §2 put this product's entire audience on Google's consumer mail — so the domain an
 *      attacker names to maximise damage is `gmail.com`, which aggregates essentially every real
 *      reader a tenant has. 201 messages is not "degrading one flooded domain"; it is a one-hour,
 *      unauthenticated, total inbound outage for a tenant's whole list: no subscribes, no
 *      confirmations, no unsubscribes (D5), no file requests.
 *
 * AND IT IS INVISIBLE ON THE SCREEN BUILT TO SHOW IT. Each drop writes an
 * `inbound.rate_limited` audit row carrying `detail->>'stage' = 'pre_auth'` — exactly the rows
 * RT2-04's fix taught `readSelfTest` to EXCLUDE from the owner's trust narration, so that a spoof
 * could not paint the screen "blocked". Post-fix-round-5 those rows are no longer only spoof
 * noise: they are also where a real outage of genuine traffic is recorded, and the self-test will
 * not mention it.
 *
 * TIME COMPRESSION, NAMED (CLAUDE.md §3, "name any shortcut it IS taking"): case 1 proves the
 * mechanism with REAL messages — one message, one bump, on a domain nobody owns. Case 2 then
 * fast-forwards the SAME counter row to the production ceiling with an UPDATE rather than sending
 * 200 more HTTP round trips. That row is byte-identical to the row 200 messages produce (case 1
 * proves the increment rule and the exact key), and the production default is used, not a lowered
 * one — the shortcut is wall-clock, not semantic.
 */
import { createHash } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { subscribers, auditRows } from '../helpers/assertAudit.ts';
import { scenarios } from '../../src/adapters/fakes/scenarios.ts';

/** The domain everyone in this market actually reads mail at. Nobody in this test owns it. */
const TARGET_DOMAIN = 'gmail.com';
const REAL_READER = `chaya@${TARGET_DOMAIN}`;

const hashEmail = (s: string): string =>
  createHash('sha256').update(s.trim().toLowerCase(), 'utf8').digest('hex');

describe('RT3-04: 201 spoofed messages naming gmail.com close a tenant\'s inbound for an hour', () => {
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

  it('case 1: every message naming the domain bumps ONE shared counter, ownership irrelevant', async () => {
    for (let i = 0; i < 4; i++) {
      await deliverInbound(t, {
        to: shop.address('+subscribe'), from: `burner-${i}@${TARGET_DOMAIN}`, body: 'הצטרפות',
        messageId: `<rt3-04-spoof-${i}@attacker.example>`, scenario: scenarios.dmarcFail(),
      });
    }
    // A GENUINE, DMARC-verified reader at the same domain lands in the SAME bucket — the property
    // RT2-03's original fix removed and fix round 5 deliberately restored.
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
    assert.equal(rows.length, 1, 'below the ceiling the genuine reader is served — RT2-03\'s surviving guarantee');
  });

  it('case 2: at the ceiling, the genuine reader is dropped before the auth gate ever runs', async () => {
    // Time compression — see the file header. This is the row 200 real messages produce.
    await t.db.withSystem((tx) => tx.query(
      `UPDATE rate_counters SET count = 200 WHERE scope_key = $1`, [counterKey]));

    t.outbound.reset();
    const before = (await subscribers(t.db, shop.id)).length;

    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: 'shmuel@gmail.com', body: 'הצטרפות',
      messageId: '<rt3-04-genuine-locked-out@gmail.com>',
    });

    const after = (await subscribers(t.db, shop.id)).length;
    assert.equal(after, before,
      'VULNERABLE: a genuine, DMARC-verified reader at gmail.com is dropped — no subscriber row');
    assert.equal(t.outbound.sent.length, 0,
      'and hears nothing back: no confirmation, no bounce, no explanation (correct for a drop, '
      + 'devastating as the outcome of an attacker\'s 201 messages)');
  });

  it('case 3: unsubscribe and file-request traffic at that domain is dead too (D5\'s promise)', async () => {
    t.outbound.reset();
    await deliverInbound(t, {
      to: shop.address(), from: 'someone@gmail.com', body: 'הסר',
      messageId: '<rt3-04-unsub-locked-out@gmail.com>',
    });
    assert.equal(t.outbound.sent.length, 0,
      'VULNERABLE: "never make a person hunt for the right address to stop hearing from us" (D5) '
      + 'becomes "a person at gmail.com cannot stop hearing from us at all this hour"');
  });

  it('case 4: the drop is recorded ONLY as a `pre_auth` row — the exact rows the self-test screen excludes', async () => {
    const all = await auditRows(t.db, shop.id);
    const rows = all.filter((r) => r.action === 'inbound.rate_limited');
    const preAuth = rows.filter((r) => (r.detail as { stage?: string } | null)?.stage === 'pre_auth');
    assert.ok(preAuth.length >= 2, 'the outage is audited');
    assert.equal(rows.length, preAuth.length,
      'FIX CONTRACT: every one of these carries `stage: pre_auth`, which `readSelfTest` (RT2-04) '
      + 'filters out of the owner\'s trust narration — so the owner\'s own screen will not say '
      + 'their inbound is down');
  });
});
