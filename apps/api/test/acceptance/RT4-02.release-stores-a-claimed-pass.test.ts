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
import { clusterIsUp } from '../helpers/db.ts';
import {
  createTenant, createTestApp, TEST_AUTHSERV_ID, type TestApp, type TestTenant,
} from '../helpers/app.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { scenarios } from '../../src/adapters/fakes/scenarios.ts';
import type { RawRequest } from '../../src/ports/types.ts';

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

  // OWN NEGATIVE CASE — the CONFIRMATION leg is symmetric with the REQUEST leg, and needed its
  // own fix: `domain/consent/records.ts#confirmRecord` used the same `input.dmarc` verbatim for
  // `confirmation_dmarc` when the CONFIRMATION reply (not the original request) is what gets
  // released. Proven on a deployment where the interlock is already VERIFIED — the request leg is
  // genuinely `dmarc_verified`/`pass`, untouched — and only the confirmation reply needs an
  // override, for a REAL structural reason (a forged domain misalignment) reachable even fully
  // verified, never the bring-up residual RT4-02's first case relies on.
  it('OWN NEGATIVE CASE: releasing a CONFIRMATION reply must not launder a pass there either, ' +
     'and must leave the genuine REQUEST leg untouched', async () => {
    const t2 = await createTestApp({
      label: 'rt4-02-confirmation-leg', env: { INBOUND_AUTHRESULTS_VERIFIED: 'true' },
    });
    try {
      const shop2 = await createTenant(t2.db, 'shop2');
      const session2 = await signIn(t2, shop2);
      const victim2 = 'someone@bank.co.il';

      // A completely genuine request — real pass, no override needed at all.
      await t2.app.http.inject({
        method: 'POST', url: t2.app.inboundWebhookPath,
        ...(() => {
          const built = t2.inbound.buildRequest({
            to: shop2.address('+subscribe'), from: victim2, body: 'הצטרפות',
            messageId: '<rt4-02-confirm-leg-request@bank.co.il>',
          });
          return { headers: { 'content-type': built.contentType! }, payload: built.rawBody };
        })(),
      });
      await t2.app.worker.drain();

      const subscriber = await t2.db.withTenant(shop2.id, async (tx) => (await tx.query<{
        confirm_token: string;
      }>(`SELECT confirm_token FROM subscribers WHERE email = $1::citext`, [victim2])).rows[0]!);

      const before = await t2.db.withTenant(shop2.id, async (tx) => (await tx.query<{
        request_dmarc: string; trust_basis: string;
      }>(`SELECT request_dmarc::text AS request_dmarc, trust_basis::text AS trust_basis
            FROM consent_records WHERE email = $1::citext`, [victim2])).rows[0]!);
      assert.equal(before.request_dmarc, 'pass', 'setup check: the genuine request really passed');
      assert.equal(before.trust_basis, 'dmarc_verified', 'setup check: no override anywhere yet');

      // The "כן" reply forges a domain MISALIGNMENT (header.from=evil.example, while the real
      // From is bank.co.il) — a claimed pass the parser reads, refused by the gate for a REAL
      // structural reason (dmarc_not_aligned), reachable even with the interlock verified.
      const confirmBuilt = t2.inbound.buildRequest({
        to: shop2.address(`+confirm-${subscriber.confirm_token}`), from: victim2, body: 'כן',
        messageId: '<rt4-02-confirm-leg-reply@bank.co.il>', scenario: scenarios.dmarcAbsent(),
      });
      const boundary = /boundary=(.+)$/.exec(confirmBuilt.contentType ?? '')![1]!;
      const closing = Buffer.from(`--${boundary}--\r\n`, 'utf8');
      const bodyBuf = confirmBuilt.rawBody.subarray(0, confirmBuilt.rawBody.length - closing.length);
      const misalignedForgery = `${TEST_AUTHSERV_ID}; spf=pass smtp.mailfrom=x@bank.co.il; `
        + 'dkim=pass header.d=bank.co.il; dmarc=pass header.from=evil.example';
      const part = Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="authentication-results"\r\n\r\n`
        + `${misalignedForgery}\r\n`, 'utf8');
      const poisoned = Buffer.concat([bodyBuf, part, closing]);
      await t2.app.http.inject({
        method: 'POST', url: t2.app.inboundWebhookPath,
        headers: { 'content-type': confirmBuilt.contentType! }, payload: poisoned,
      });
      await t2.app.worker.drain();

      const stored = await t2.db.withSystem(async (tx) => (await tx.query<{ dmarc: string; reason: string }>(
        `SELECT dmarc::text AS dmarc, reason FROM inbound_quarantine
          WHERE inbound_message_id = (SELECT id FROM inbound_messages
                                        WHERE provider_message_id = '<rt4-02-confirm-leg-reply@bank.co.il>')`,
      )).rows[0]!);
      assert.equal(stored.dmarc, 'pass', 'setup check: the gate READ a pass; alignment is what refused it');
      assert.match(stored.reason, /dmarc_not_aligned/);

      const screen2 = await api<{ quarantine: { quarantineId: string; fromAddress: string | null }[] }>(
        t2, session2, 'GET', '/api/inbound');
      const confirmRow = screen2.body.quarantine.find((q) => q.fromAddress === victim2);
      assert.ok(confirmRow, 'the forged confirmation reply must be quarantined and visible');

      const released2 = await api<{ kind: string }>(
        t2, session2, 'POST', `/api/inbound/quarantine/${confirmRow!.quarantineId}/release`);
      assert.equal(released2.body.kind, 'released');
      await t2.app.worker.drain();

      const after = await t2.db.withTenant(shop2.id, async (tx) => (await tx.query<{
        request_dmarc: string; confirmation_dmarc: string | null; trust_basis: string;
      }>(`SELECT request_dmarc::text AS request_dmarc, confirmation_dmarc::text AS confirmation_dmarc,
                 trust_basis::text AS trust_basis
            FROM consent_records WHERE email = $1::citext
            ORDER BY created_at DESC LIMIT 1`, [victim2])).rows[0]!);

      assert.equal(after.trust_basis, 'operator_release',
        'the CONFIRMATION leg is what got released here, and trust_basis is a per-row fact');
      assert.notEqual(after.confirmation_dmarc, 'pass',
        'the confirmation leg must never launder the message\'s CLAIMED pass either — '
        + 'confirmRecord\'s own copy of the honestReleasedVerdict fix');
      assert.equal(after.request_dmarc, 'pass',
        'the ORIGINAL request was genuinely verified and untouched by releasing a LATER message '
        + '— trust_basis is per-row, not per-request-half, but request_dmarc itself must not be '
        + 'retroactively rewritten either direction');
    } finally {
      await t2.drop();
    }
  });
});
