/**
 * RT4-08 (AI Red Team, pass 4 — **Medium**) — *the owner's daily digest can never report an
 * operator release: the line is hard-coded to zero.*
 *
 * `domain/digest/read.ts`, in `readDigestInput`:
 *
 *     // RT3-02 coordination seam (fix round 6B item 3; see DigestInput.releasedByOperator's own
 *     // comment) — 0 until trust-safety's `trust_basis` column exists for this file to count from.
 *     releasedByOperator: 0,
 *
 * The column it is waiting for landed in the SAME fix round, three migrations earlier:
 * `consent_records.trust_basis` (`0161`) and `file_requests.auth_trust_basis` (`0162`), plus an
 * `inbound.quarantine_released` audit action that `countWindowEventsByType` could count today
 * without any new query shape at all. `domain/digest/compose.ts` already has the renderer
 * (`releasedByOperatorLine`) and already suppresses the "operated normally" summary when the
 * number is non-zero. Every part of the feature exists except the one line that reads a number.
 *
 * WHY IT IS NOT COSMETIC. `docs/design/13-orchestrator-decisions.md` Round 11, RT3-02, records
 * *"the digest counts treat `operator_release` as a distinct class"* as DONE. And D9's digest is
 * the designed hedge for founder question **F5** — the buyer who is behind the same filter this
 * product routes around and *cannot open the dashboard at all*. For that owner the digest is the
 * only channel there is, and the single most privileged action in the product — an override that
 * writes legal consent evidence for someone who never wrote to them (see RT4-01) — is the one
 * event it is structurally incapable of mentioning. A digest that reports the attacker's
 * quarantine volume honestly and the operator's own overrides as `0` is worse than silence: it
 * reads as a normal day.
 *
 * THE INVARIANT (red at HEAD): a release that happened in the window appears in the digest.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../../../../../apps/api/test/helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../../../../../apps/api/test/helpers/app.ts';
import { api, signIn, type Session } from '../../../../../apps/api/test/helpers/dashboard.ts';
import { deliverInbound } from '../../../../../apps/api/test/helpers/inbound.ts';
import { scenarios } from '../../../../../apps/api/src/adapters/fakes/scenarios.ts';
import { readDigestInput } from '../../../../../apps/api/src/domain/digest/read.ts';
import { composeDigest } from '../../../../../apps/api/src/domain/digest/compose.ts';

describe('RT4-08: the digest reports operator releases', () => {
  let t: TestApp; let shop: TestTenant; let session: Session;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    t = await createTestApp({ label: 'rt4-08' });
    shop = await createTenant(t.db, 'shop');
    session = await signIn(t, shop);
  });
  after(async () => { await t?.drop(); });

  it('a release inside the window is counted and rendered', async () => {
    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: 'nobody@bank.co.il', body: 'הצטרפות',
      messageId: '<rt4-08@attacker.example>', scenario: scenarios.dmarcFail(),
    });
    const screen = await api<{ quarantine: { quarantineId: string }[] }>(t, session, 'GET', '/api/inbound');
    const released = await api<{ kind: string }>(
      t, session, 'POST', `/api/inbound/quarantine/${screen.body.quarantine[0]!.quarantineId}/release`);
    assert.equal(released.body.kind, 'released');
    await t.app.worker.drain();

    const existing = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM consent_records WHERE trust_basis = 'operator_release'`))
      .rows[0]!.n);
    assert.equal(existing, '1', 'setup check: the override really did write a consent record');

    const now = new Date();
    const input = await t.db.withTenant(shop.id, (tx) => readDigestInput(
      tx,
      { start: new Date(now.getTime() - 86_400_000), end: new Date(now.getTime() + 60_000) },
      'https://app.swenlly.test'));

    assert.equal(input.releasedByOperator, 1,
      '`readDigestInput` hard-codes `releasedByOperator: 0` while waiting for a column that '
      + 'shipped three migrations earlier in the same fix round — so the owner\'s only channel '
      + 'under founder question F5 can never mention that an operator overrode the auth gate');

    const mail = composeDigest(input);
    assert.match(mail.lines.join("\n"), /שוחרר/,
      'and the rendered digest actually carries the line `compose.ts` already knows how to write');
  });
});
