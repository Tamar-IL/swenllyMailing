/**
 * RT4-02 (AI Red Team, pass 4 — **High**) — *a released row can carry
 * `request_dmarc = 'pass'` AND `trust_basis = 'operator_release'` at the same time.*
 *
 * RT3-02's fix is stated, in three places, as a fact about the STORED VERDICT:
 *
 *   - Round 11, RT3-02: *"the stored DMARC result stays the **real** one (`fail`/`absent`)"*.
 *   - migration `0161`'s header: *"the REAL verdict (e.g. `fail`) is what reaches
 *     `consent_records`"* and *"`operator_release` is its own accepted evidence kind, **never
 *     satisfied by rewriting `dmarc_result` itself**"*.
 *   - `domain/inbound/release.ts`'s header: *"the message's REAL verdict ... is what every
 *     downstream handler sees and records"*.
 *
 * There is no such thing as "the real verdict" on a quarantined message. `message.auth.dmarc` is
 * whatever `readAuthResults` concluded, and under the SHIPPED DEFAULT
 * (`INBOUND_AUTHRESULTS_VERIFIED=false`) the gate quarantines EVERY message regardless of that
 * conclusion — including one whose full-shape forged `authentication-results` field made
 * `auth.dmarc = 'pass'` (`authResults.ts`'s own documented residual, which the interlock is
 * supposed to hold closed AT THE GATE, not in the record). Release then writes that claimed
 * `pass` into `consent_records.request_dmarc` verbatim.
 *
 * WHY IT MATTERS, precisely — the schema was the last line of defence and it no longer holds one.
 * `consent_records_confirmed_has_evidence` reads
 * `(request_dmarc = 'pass' OR trust_basis = 'operator_release')`. When BOTH disjuncts are true at
 * once, the constraint stops distinguishing anything: any event that loses or defaults
 * `trust_basis` — a restore that predates 0161, a CSV export for counsel, a future migration's
 * `DEFAULT 'dmarc_verified'`, a report that selects `request_dmarc` alone — silently converts an
 * audited override into a row that is byte-identical to genuine DMARC-verified consent, and the
 * CHECK still passes. That is exactly the laundering RT3-02 set out to make unrepresentable.
 * (The certificate SCREEN is fine — `ReleaseVerdict` in `apps/web/src/components/evidence.tsx`
 * refuses the green badge even when the verdict reads `pass`. The DATA is not.)
 *
 * THE INVARIANT ASSERTED HERE (red at HEAD): an `operator_release` row may not also claim a
 * DMARC pass. Either `release.ts` writes the honest non-verdict for an override, or the schema
 * forbids the pair — but the two facts must not be simultaneously true on one row.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../../../../../apps/api/test/helpers/db.ts';
import {
  createTenant, createTestApp, TEST_AUTHSERV_ID, type TestApp, type TestTenant,
} from '../../../../../apps/api/test/helpers/app.ts';
import { api, signIn, type Session } from '../../../../../apps/api/test/helpers/dashboard.ts';
import { scenarios } from '../../../../../apps/api/src/adapters/fakes/scenarios.ts';
import type { RawRequest } from '../../../../../apps/api/src/ports/types.ts';

function appendField(request: RawRequest, name: string, value: string): RawRequest {
  const boundary = /boundary=(.+)$/.exec(request.contentType ?? '')![1]!;
  const closing = Buffer.from(`--${boundary}--\r\n`, 'utf8');
  const body = request.rawBody.subarray(0, request.rawBody.length - closing.length);
  const part = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`, 'utf8');
  return { ...request, rawBody: Buffer.concat([body, part, closing]) };
}

const VICTIM = 'nobody@bank.co.il';
const forgery = `${TEST_AUTHSERV_ID}; spf=pass smtp.mailfrom=x@bank.co.il; `
  + 'dkim=pass header.d=bank.co.il; dmarc=pass header.from=bank.co.il';

describe('RT4-02: an operator release must never also record a DMARC pass', () => {
  let t: TestApp; let shop: TestTenant; let session: Session;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    t = await createTestApp({ label: 'rt4-02', env: { INBOUND_AUTHRESULTS_VERIFIED: 'false' } });
    shop = await createTenant(t.db, 'shop');
    session = await signIn(t, shop);
  });
  after(async () => { await t?.drop(); });

  it('the released record does not claim both an override AND a verified pass', async () => {
    const built = t.inbound.buildRequest({
      to: shop.address('+subscribe'), from: VICTIM, body: 'הצטרפות',
      messageId: '<rt4-02@attacker.example>', scenario: scenarios.dmarcAbsent(),
    });
    const poisoned = appendField(built, 'authentication-results', forgery);
    await t.app.http.inject({
      method: 'POST', url: t.app.inboundWebhookPath,
      headers: { 'content-type': poisoned.contentType! }, payload: poisoned.rawBody,
    });
    await t.app.worker.drain();

    const screen = await api<{ quarantine: { quarantineId: string }[] }>(t, session, 'GET', '/api/inbound');
    const quarantineId = screen.body.quarantine[0]!.quarantineId;
    // The interlock is what refused this message. The gate's own reading of it was `pass`.
    const stored = await t.db.withSystem(async (tx) => (await tx.query<{ dmarc: string; reason: string }>(
      `SELECT dmarc::text AS dmarc, reason FROM inbound_quarantine WHERE id = $1`,
      [quarantineId])).rows[0]!);
    assert.equal(stored.dmarc, 'pass',
      'setup check: the forgery made the gate READ a pass — only the interlock refused it');

    const released = await api<{ kind: string }>(
      t, session, 'POST', `/api/inbound/quarantine/${quarantineId}/release`);
    assert.equal(released.body.kind, 'released');
    await t.app.worker.drain();

    const consent = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{
      request_dmarc: string; trust_basis: string;
    }>(
      `SELECT request_dmarc::text AS request_dmarc, trust_basis::text AS trust_basis
         FROM consent_records WHERE email = $1::citext`, [VICTIM])).rows[0]!);

    assert.equal(consent.trust_basis, 'operator_release');
    assert.notEqual(consent.request_dmarc, 'pass',
      'RT3-02\'s stated fix is that an operator_release row is NEVER satisfied by a `pass` — but '
      + '`release.ts` copies whatever verdict the message CLAIMED, and under the shipped default '
      + 'that claim is free. Both halves of `consent_records_confirmed_has_evidence` are now true '
      + 'at once, so the constraint no longer distinguishes an override from real consent.');
  });

  it('and the schema itself refuses the pair, not just the writer', async () => {
    // Defence in depth (CLAUDE.md §3: a trust rule applies at every entrance) — a direct INSERT
    // that asserts both facts must be rejected by the database, not only by `release.ts`.
    const subscriberId = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ id: string }>(
      `INSERT INTO subscribers (tenant_id, email, status, consent_mode, unsubscribe_token, pending_expires_at)
       VALUES ($1,'direct@bank.co.il','PENDING','double_opt_in','abcdefghijklmnopqrstuvwxyz', now() + interval '7 days')
       RETURNING id`, [shop.id])).rows[0]!.id);
    await assert.rejects(
      () => t.db.withTenant(shop.id, (tx) => tx.query(
        `INSERT INTO consent_records (tenant_id, subscriber_id, email, state, mode, requested_at,
            request_from_address, request_dmarc, request_raw_text, retain_until, trust_basis,
            released_by_user_id, released_at)
         VALUES ($1,$2,'direct@bank.co.il','pending','double_opt_in',now(),'direct@bank.co.il',
                 'pass','x', now() + interval '7 years', 'operator_release', $3, now())`,
        [shop.id, subscriberId, session.userId])),
      'a row asserting BOTH an operator override AND a DMARC pass must be unrepresentable');
  });
});
