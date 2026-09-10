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
 *   2. `would_have_been = 'pass'` is the ONE predicate
 *      `domain/inbound/release.ts#findBulkReleaseCandidates` selects on. So the eligibility
 *      criterion of the bulk-release path is 100% attacker-writable text — as is
 *      `m.from_domain`, the optional `senderDomain` narrowing, which is the CLAIMED domain and
 *      is never verified.
 *   3. `GET /api/inbound/diagnostics` then shows the operator `counts.pass = N` over the
 *      window — the number the runbook (§2 step 4) teaches them to read as "genuine mail the
 *      interlock is wrongly holding". One `POST /api/inbound/quarantine/release` drains it.
 *   4. For a `single_opt_in` tenant (decision D8 — a real, support-assisted mode) the released
 *      subscribe ACTIVATES immediately: `subscribers.status = 'ACTIVE'` and a `confirmed`
 *      `consent_records` row, `complete: true` on the AC-S3 certificate.
 *   5. **`domain/broadcast/materialize.ts` does not filter on `trust_basis` at all.** Every one
 *      of those addresses is materialised onto the next broadcast — a `פרסומת`-labelled
 *      marketing message, at the PRD's own ₪1,000/message exposure, to people who never wrote
 *      to this tenant.
 *
 * THE RECORD SAYS THIS WAS CLOSED. `docs/design/13-orchestrator-decisions.md` Round 11, row
 * RT3-02: *"AC-S4's join and the digest counts treat `operator_release` as a distinct class."*
 * Neither does. `materialize.ts` has no `trust_basis` predicate and `domain/digest/read.ts`
 * hard-codes `releasedByOperator: 0` (see RT4-08). This is decision G5's own lesson — a
 * decision recorded and not built — on the highest-consequence row in the file.
 *
 * WHAT THIS TEST ASSERTS (the invariant, not the current behaviour — it is RED at HEAD):
 * an `operator_release` consent record is NEVER, on its own, sufficient to put an address on a
 * broadcast. The fix is a product decision (exclude it from `materializeRecipients`, or require
 * a second, explicitly-audited confirmation before an override-derived subscriber is mailable) —
 * but "released by an operator" and "wrote to us from a DMARC-verified mailbox" must not be the
 * same fact to the send path, because at HEAD they are.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../../../../../apps/api/test/helpers/db.ts';
import {
  createTenant, createTestApp, TEST_AUTHSERV_ID, type TestApp, type TestTenant,
} from '../../../../../apps/api/test/helpers/app.ts';
import { api, signIn, type Session } from '../../../../../apps/api/test/helpers/dashboard.ts';
import { scenarios } from '../../../../../apps/api/src/adapters/fakes/scenarios.ts';
import { materializeRecipients } from '../../../../../apps/api/src/domain/broadcast/materialize.ts';
import type { RawRequest } from '../../../../../apps/api/src/ports/types.ts';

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

  it('the attacker decides which rows the bulk release considers eligible', async () => {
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
      + 'the number the runbook teaches an operator to read as genuine held-up mail');
  });

  it('one bulk release turns them into ACTIVE subscribers with complete consent certificates', async () => {
    const bulk = await api<{ eligible: number; rows: { outcome: { kind: string; detail?: string } }[] }>(
      t, session, 'POST', '/api/inbound/quarantine/release', { windowHours: 24 });
    assert.equal(bulk.status, 200);
    assert.equal(bulk.body.rows.length, VICTIMS.length);
    await t.app.worker.drain();

    const rows = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{
      email: string; st: string; cstate: string; tb: string;
    }>(
      `SELECT s.email::text AS email, s.status::text AS st, c.state::text AS cstate,
              c.trust_basis::text AS tb
         FROM subscribers s JOIN consent_records c ON c.subscriber_id = s.id
        ORDER BY s.email`)).rows);
    assert.equal(rows.length, VICTIMS.length);
    for (const row of rows) {
      assert.equal(row.st, 'ACTIVE');
      assert.equal(row.cstate, 'confirmed');
      assert.equal(row.tb, 'operator_release');
    }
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
      'AC-S4\'s materialisation must treat `operator_release` as its own class (Round 11, RT3-02) '
      + '— at HEAD it does not, and four addresses that never wrote to this tenant are on a '
      + 'פרסומת-labelled broadcast, mined out of eighty characters of attacker-written '
      + '`authentication-results` text');
    assert.equal(outcome.recipientCount, 0);
  });
});
