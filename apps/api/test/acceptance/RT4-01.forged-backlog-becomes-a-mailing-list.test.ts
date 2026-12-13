/**
 * RT4-01 (AI Red Team, pass 4 — **CRITICAL**) — *the bulk-release backlog is an
 * attacker-chosen mailing list, and nothing downstream can tell.*
 *
 * THE CHAIN, end to end, with no operator mistake anywhere in it:
 *
 *   1. Under the SHIPPED DEFAULT (`INBOUND_AUTHRESULTS_VERIFIED=false`) every message
 *      quarantines. `diagnoseQuarantine` records what the gate WOULD have decided had the
 *      interlock been on — and that hypothetical reads `pass` for the one forgery
 *      `adapters/mailgun/authResults.ts` names as its own remaining residual: a full-shape
 *      `authentication-results` FIELD (`spf=`, `dkim=`, `dmarc=pass`, `header.from=`) carrying
 *      our own PUBLIC, documented authserv-id. Cost to the attacker: about eighty characters.
 *   2. `would_have_been = 'pass'` used to be the ONE predicate
 *      `domain/inbound/release.ts#findBulkReleaseCandidates` selected on. So the eligibility
 *      criterion of the bulk-release path was 100% attacker-writable text — as was
 *      `m.from_domain`, the optional `senderDomain` narrowing, which was the CLAIMED domain and
 *      was never verified.
 *   3. `GET /api/inbound/diagnostics` then shows the operator `counts.pass = N` over the
 *      window — the number the runbook (§2 step 4) teaches them to read as "genuine mail the
 *      interlock is wrongly holding". One `POST /api/inbound/quarantine/release` drained it.
 *   4. For a `single_opt_in` tenant (decision D8 — a real, support-assisted mode) the released
 *      subscribe used to ACTIVATE immediately: `subscribers.status = 'ACTIVE'` and a `confirmed`
 *      `consent_records` row, `complete: true` on the AC-S3 certificate.
 *   5. **`domain/broadcast/materialize.ts` had no `trust_basis` predicate at all.** Every one
 *      of those addresses would have been materialised onto the next broadcast — a
 *      `פרסומת`-labelled marketing message, at the PRD's own ₪1,000/message exposure, to people
 *      who never wrote to this tenant.
 *
 * THE RECORD SAYS THIS WAS CLOSED. `docs/design/13-orchestrator-decisions.md` Round 11, row
 * RT3-02: *"AC-S4's join and the digest counts treat `operator_release` as a distinct class."*
 * Neither did, at `ef86039`.
 *
 * ---------------------------------------------------------------------------------------------
 * FIX (fix round 7A, trust-safety-engineer, `docs/design/13-orchestrator-decisions.md` Round 12,
 * binding). THREE RULES, ALL STRICTER — every one of them changes this file's own assertions,
 * which is why cases 2 and 3 below are REWRITTEN, not merely made to pass, per the RT2-03
 * precedent (`docs/lessons.md`; `apps/api/test/acceptance/RT2-03.preauth-domain-lockout.test.ts`):
 *
 *   (1) RELEASE NEVER ACTIVATES. A released subscribe always ends up in the confirmation-required
 *       state, regardless of the tenant's consent mode — `subscribe.ts`'s single-opt-in
 *       auto-activation branch is now guarded by `!input.operatorRelease`. The "כן" reply,
 *       DMARC-verified from the subscriber's own address, IS the consent; the release only
 *       overrode the auth gate on the REQUEST (`domain/subscribe/confirm.ts#recordVerifiedConfirmation`
 *       writes that confirmation's own, independent `dmarc_verified` record).
 *   (2) AN `operator_release` CONSENT RECORD IS NEVER SENDABLE. `materialize.ts` (and the
 *       `broadcast_recipients_guard_insert` trigger, migration `0192`) now select only
 *       `trust_basis = 'dmarc_verified'` — case 4 below (moved from case 3, kept) is THE
 *       invariant this rule exists to prove, and it is stated even more directly now: the
 *       released row cannot even reach `confirmed`, let alone sendable.
 *   (3) BULK RELEASE EXISTS ONLY ONCE `INBOUND_AUTHRESULTS_VERIFIED=true`. Before that, it
 *       refuses outright (`409 bulk_requires_verified_authresults`) — case 2 below is REWRITTEN
 *       from "one bulk call drains the forged backlog" to "bulk release refuses to run against
 *       this exact bring-up state at all". Its predicate, once verified, is the PROVIDER's own
 *       verdict (`observed_authserv_id_source = 'provider_field'`), never `would_have_been`
 *       (provably unreachable on any row that still quarantines once verified — see
 *       `release.ts`'s own module-level amendment).
 *
 * Case 5 (NEW) is the innocent-traffic guarantee explicitly required by this round's brief: a
 * genuinely held-up subscribe, released by a real operator, still ends up `ACTIVE` — via a real
 * confirmation reply — and DOES receive broadcasts. Rules 1/2 must block the attack without
 * silently breaking the legitimate recovery path they were built to keep working.
 * ---------------------------------------------------------------------------------------------
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import {
  createTenant, createTestApp, TEST_AUTHSERV_ID, type TestApp, type TestTenant,
} from '../helpers/app.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { scenarios } from '../../src/adapters/fakes/scenarios.ts';
import { materializeRecipients } from '../../src/domain/broadcast/materialize.ts';
import type { RawRequest } from '../../src/ports/types.ts';

/** Append one extra multipart field to an already-built payload (RT2-03's own helper shape). */
function appendField(request: RawRequest, name: string, value: string): RawRequest {
  const boundary = /boundary=(.+)$/.exec(request.contentType ?? '')![1]!;
  const closing = Buffer.from(`--${boundary}--\r\n`, 'utf8');
  const body = request.rawBody.subarray(0, request.rawBody.length - closing.length);
  const part = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`, 'utf8');
  return { ...request, rawBody: Buffer.concat([body, part, closing]) };
}

/** `authResults.ts`'s own documented residual, written out. */
const fullShapeForgery = (domain: string): string =>
  `${TEST_AUTHSERV_ID}; spf=pass smtp.mailfrom=x@${domain}; dkim=pass header.d=${domain}; `
  + `dmarc=pass header.from=${domain}`;

async function deliverForged(
  t: TestApp, spec: { to: string; from: string; body: string; messageId: string },
): Promise<void> {
  const domain = spec.from.slice(spec.from.lastIndexOf('@') + 1);
  const built = t.inbound.buildRequest({ ...spec, scenario: scenarios.dmarcAbsent() });
  const poisoned = appendField(built, 'authentication-results', fullShapeForgery(domain));
  await t.app.http.inject({
    method: 'POST', url: t.app.inboundWebhookPath,
    headers: { 'content-type': poisoned.contentType! }, payload: poisoned.rawBody,
  });
  await t.app.worker.drain();
}

const VICTIMS = ['a@bank.co.il', 'b@bank.co.il', 'c@bank.co.il', 'd@bank.co.il'];

describe('RT4-01: a forged quarantine backlog must not become a broadcast list', () => {
  let t: TestApp; let shop: TestTenant; let session: Session;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    // The BRING-UP state the bulk-release path exists for, and the SHIPPED default.
    t = await createTestApp({ label: 'rt4-01', env: { INBOUND_AUTHRESULTS_VERIFIED: 'false' } });
    // D8's support-assisted single opt-in — a real, reachable configuration.
    shop = await createTenant(t.db, 'shop', { consentMode: 'single_opt_in' });
    session = await signIn(t, shop);
  });
  after(async () => { await t?.drop(); });

  it('the attacker decides which rows the bring-up diagnostic classifies as would-have-passed', async () => {
    for (const [i, victim] of VICTIMS.entries()) {
      await deliverForged(t, {
        to: shop.address('+subscribe'), from: victim, body: 'הצטרפות',
        messageId: `<rt4-01-${i}@attacker.example>`,
      });
    }
    const diag = await api<{ counts: Record<string, number> }>(
      t, session, 'GET', '/api/inbound/diagnostics?hours=24');
    assert.equal(diag.status, 200);
    assert.equal(diag.body.counts['pass'], VICTIMS.length,
      'the diagnostic reports the attacker\'s own forgeries as "would have passed" — this is '
      + 'the number the runbook teaches an operator to read as genuine held-up mail. This alone '
      + 'is not the vulnerability (it is diagnostic, exploratory text); what it used to feed is.');
  });

  it('rule 3: bulk release refuses outright — there is no bulk-drain path for this backlog at all', async () => {
    const bulk = await api<{ error?: string }>(
      t, session, 'POST', '/api/inbound/quarantine/release', { windowHours: 24 });
    assert.equal(bulk.status, 409,
      'bulk release must refuse while INBOUND_AUTHRESULTS_VERIFIED=false — the ONE window in '
      + 'which would_have_been=pass could ever mean "the attacker\'s own forged text" is now '
      + 'closed at the door rather than filtered around');
    assert.equal(bulk.body.error, 'bulk_requires_verified_authresults');

    // Nothing moved: every forged row is still sitting in quarantine, untouched.
    const screen = await api<{ quarantine: { releasedAt: string | null }[] }>(t, session, 'GET', '/api/inbound');
    assert.ok(screen.body.quarantine.every((row) => row.releasedAt === null),
      'a refused bulk call must not release anything, not even partially');
  });

  it('rule 1: a SINGLE release of one forged row does not activate the subscriber, and never ' +
     'stores the forged pass (rule 2\'s request-leg half)', async () => {
    const screen = await api<{ quarantine: { quarantineId: string; fromAddress: string | null }[] }>(
      t, session, 'GET', '/api/inbound');
    const row = screen.body.quarantine.find((q) => q.fromAddress === VICTIMS[0]);
    assert.ok(row, 'the first victim\'s forged message must still be quarantined');

    const released = await api<{ kind: string; detail?: string }>(
      t, session, 'POST', `/api/inbound/quarantine/${row!.quarantineId}/release`);
    assert.equal(released.status, 200);
    assert.equal(released.body.kind, 'released');
    assert.equal(released.body.detail, 'confirmation_queued',
      'rule 1: a released single-opt-in subscribe must NEVER read activated_single_opt_in — it '
      + 'falls through to the confirmation-required path exactly like double opt-in would');
    await t.app.worker.drain();

    const subRow = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{
      status: string; cstate: string; tb: string; req_dmarc: string;
    }>(
      `SELECT s.status::text AS status, c.state::text AS cstate, c.trust_basis::text AS tb,
              c.request_dmarc::text AS req_dmarc
         FROM subscribers s JOIN consent_records c ON c.subscriber_id = s.id
        WHERE s.email = $1::citext`, [VICTIMS[0]])).rows[0]!);

    assert.equal(subRow.status, 'PENDING', 'rule 1: never ACTIVE off a release alone');
    assert.equal(subRow.cstate, 'pending', 'rule 1: never confirmed off a release alone');
    assert.equal(subRow.tb, 'operator_release');
    assert.notEqual(subRow.req_dmarc, 'pass',
      'rule 2: the request leg never stores the message\'s CLAIMED pass — that claim is exactly '
      + 'eighty characters of attacker-written text, and the row must not launder it');
  });

  it('THE INVARIANT: an operator_release consent record alone never makes an address mailable', async () => {
    const broadcastId = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ id: string }>(
      `INSERT INTO broadcasts (tenant_id, subject, body_text, status, created_by)
       VALUES ($1,'קמפיין','גוף','draft',$2) RETURNING id`, [shop.id, session.userId])).rows[0]!.id);

    const outcome = await t.db.withTenant(shop.id, (tx) => materializeRecipients(tx, {
      tenantId: shop.id, broadcastId, isSelfTest: false, at: new Date(),
    }));

    const recipients = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ email: string }>(
      `SELECT email::text AS email FROM broadcast_recipients WHERE broadcast_id = $1 ORDER BY email`,
      [broadcastId])).rows.map((r) => r.email));

    assert.deepEqual(recipients, [],
      'AC-S4\'s materialisation must treat `operator_release` as its own class (Round 11, RT3-02; '
      + 'built in Round 12) — the released victim from the previous case, even though a row now '
      + 'exists for it, must never appear on a פרסומת-labelled broadcast');
    assert.equal(outcome.recipientCount, 0);
  });

  it('OWN NEGATIVE CASE: the SAME property holds after a genuine confirmation reply — an ' +
     'operator_release row does not become sendable just because someone eventually replied ' +
     '"כן" to it from the SAME (still-unverified) forged address', async () => {
    // The forged address does not control a real mailbox, so no genuine "כן" will ever arrive
    // for it in production — but the schema-level property must hold even if one somehow did,
    // WITHOUT itself passing the real gate (still `INBOUND_AUTHRESULTS_VERIFIED=false` on this
    // whole app). A forged "כן" reply quarantines exactly like the original request did.
    const screen = await api<{ quarantine: { quarantineId: string; fromAddress: string | null }[] }>(
      t, session, 'GET', '/api/inbound');
    const before = screen.body.quarantine.filter((q) => q.fromAddress === VICTIMS[0]).length;
    assert.ok(before >= 0);

    const subscriber = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{
      confirm_token: string;
    }>(`SELECT confirm_token FROM subscribers WHERE email = $1::citext`, [VICTIMS[0]!])).rows[0]!);

    await deliverForged(t, {
      to: shop.address(`+confirm-${subscriber.confirm_token}`), from: VICTIMS[0]!, body: 'כן',
      messageId: `<rt4-01-confirm-forged@attacker.example>`,
    });

    const subRow = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{
      status: string; live_count: string;
    }>(
      `SELECT s.status::text AS status,
              (SELECT count(*)::text FROM consent_records c
                WHERE c.subscriber_id = s.id AND c.state = 'confirmed' AND c.revoked_at IS NULL
                  AND c.trust_basis = 'dmarc_verified') AS live_count
         FROM subscribers s WHERE s.email = $1::citext`, [VICTIMS[0]])).rows[0]!);

    assert.equal(subRow.status, 'PENDING',
      'a forged "כן" quarantines exactly like the original forged request — it is a NEW message '
      + 'under the SAME unverified interlock, and gets no special treatment for replying to a '
      + 'released token');
    assert.equal(subRow.live_count, '0',
      'no dmarc_verified confirmed record exists for this address — the forged confirmation '
      + 'never reached recordVerifiedConfirmation, which only ever runs off a message that '
      + 'genuinely passed the REAL auth gate');
  });

  it('INNOCENT-TRAFFIC CASE: a genuinely held-up subscribe, released by a real operator, still ' +
     'ends up ACTIVE via confirmation — and DOES receive broadcasts', async () => {
    // A SEPARATE app: authresultsVerified=true (the steady-state, post-bring-up deployment), so
    // rule 3's bulk gate is not what this case is about — it proves rules 1/2 do not break the
    // legitimate recovery path they were built to keep working. A genuine reader's mail can still
    // quarantine even once verified (a real DMARC failure, e.g. their own provider's SPF/DKIM
    // setup) — that is exactly the case the whole release feature exists for.
    const t2 = await createTestApp({ label: 'rt4-01-innocent', env: { INBOUND_AUTHRESULTS_VERIFIED: 'true' } });
    try {
      const shop2 = await createTenant(t2.db, 'shop', { consentMode: 'single_opt_in' });
      const session2 = await signIn(t2, shop2);
      const reader = 'chaya@gmail.com';

      // A genuine reader whose own mail setup fails DMARC — held up for a REAL reason, not a
      // forgery. `scenarios.dmarcFail()` is a real, independent (non-attacker) failure shape.
      await deliverInbound(t2, {
        to: shop2.address('+subscribe'), from: reader, body: 'הצטרפות',
        messageId: '<rt4-01-innocent@gmail.com>', scenario: scenarios.dmarcFail(),
      });

      const screen = await api<{ quarantine: { quarantineId: string; fromAddress: string | null }[] }>(
        t2, session2, 'GET', '/api/inbound');
      const row = screen.body.quarantine.find((q) => q.fromAddress === reader);
      assert.ok(row, 'the genuinely-failing message must be quarantined, not silently dropped');

      const released = await api<{ kind: string; detail?: string }>(
        t2, session2, 'POST', `/api/inbound/quarantine/${row!.quarantineId}/release`);
      assert.equal(released.status, 200);
      assert.equal(released.body.detail, 'confirmation_queued',
        'rule 1: even on this genuinely-held-up reader, release still only unblocks the message');
      await t2.app.worker.drain();

      const pending = await t2.db.withTenant(shop2.id, async (tx) => (await tx.query<{ status: string }>(
        `SELECT status::text AS status FROM subscribers WHERE email = $1::citext`, [reader])).rows[0]!);
      assert.equal(pending.status, 'PENDING', 'not active yet — a real confirmation is still required');

      // THE REAL SUBSCRIBER replies "כן", from their own address, and THIS message genuinely
      // passes the real auth gate (no forgery, no operatorRelease — the ordinary pipeline).
      const subscriber = await t2.db.withTenant(shop2.id, async (tx) => (await tx.query<{
        confirm_token: string;
      }>(`SELECT confirm_token FROM subscribers WHERE email = $1::citext`, [reader])).rows[0]!);
      await deliverInbound(t2, {
        to: shop2.address(`+confirm-${subscriber.confirm_token}`), from: reader, body: 'כן',
        messageId: '<rt4-01-innocent-confirm@gmail.com>',
      });

      const active = await t2.db.withTenant(shop2.id, async (tx) => (await tx.query<{
        status: string; tb: string; cstate: string;
      }>(
        `SELECT s.status::text AS status, c.trust_basis::text AS tb, c.state::text AS cstate
           FROM subscribers s JOIN consent_records c ON c.subscriber_id = s.id
          WHERE s.email = $1::citext AND c.state = 'confirmed'
          ORDER BY c.created_at DESC LIMIT 1`, [reader])).rows[0]!);
      assert.equal(active.status, 'ACTIVE', 'the genuine "כן" reply activates the subscriber');
      assert.equal(active.cstate, 'confirmed');
      assert.equal(active.tb, 'dmarc_verified',
        'rule 2: the CONFIRMATION leg is what earned this — its own, independent, fully-verified '
        + 'record, never the original released row upgraded in place');

      // AND it is genuinely mailable — the whole point of the fix, proved end to end.
      const broadcastId = await t2.db.withTenant(shop2.id, async (tx) => (await tx.query<{ id: string }>(
        `INSERT INTO broadcasts (tenant_id, subject, body_text, status, created_by)
         VALUES ($1,'קמפיין','גוף','draft',$2) RETURNING id`, [shop2.id, session2.userId])).rows[0]!.id);
      const outcome = await t2.db.withTenant(shop2.id, (tx) => materializeRecipients(tx, {
        tenantId: shop2.id, broadcastId, isSelfTest: false, at: new Date(),
      }));
      assert.equal(outcome.recipientCount, 1,
        'a genuinely recovered, genuinely confirmed subscriber DOES receive broadcasts — rules '
        + '1/2 must not break the legitimate recovery path while closing the forged one');
      const recipients = await t2.db.withTenant(shop2.id, async (tx) => (await tx.query<{ email: string }>(
        `SELECT email::text AS email FROM broadcast_recipients WHERE broadcast_id = $1`,
        [broadcastId])).rows.map((r) => r.email));
      assert.deepEqual(recipients, [reader]);
    } finally {
      await t2.drop();
    }
  });
});
