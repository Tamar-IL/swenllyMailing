/**
 * RT3-02 (AI Red Team, pass 3) — **quarantine release writes `request_dmarc = 'pass'` into the
 * legal consent record, and the consent certificate has no idea it was an operator override.**
 *
 * `domain/inbound/release.ts`'s module header makes this claim, in these words:
 *
 *   > It is not silent. Every release writes its own audit row (`inbound.quarantine_released`)
 *   > AND permanently marks every subscriber/consent/file-request row it produces
 *   > (`trustBasis: 'operator_release'`, `actorUserId`) — distinguishable from a genuine
 *   > DMARC-verified pass forever, exactly as the brief requires.
 *
 * The claim is TRUE for `audit_log` and FALSE for `consent_records`. Release forces
 * `auth.dmarc = 'pass'` on an in-memory copy of the message and hands it to `dispatch`;
 * `handleSubscribe` passes that verdict straight into `recordRequest`
 * (`domain/consent/records.ts`), which writes it to `consent_records.request_dmarc`. That column
 * has no `trust_basis`, no `released_by`, and no `actor_user_id` beside it — and
 * `v_consent_proof` (migration 0030), the ONE view B1 ruled the certificate must read, does not
 * join `audit_log`. So the AC-S3 artifact — the thing produced for a regulator under Amendment
 * 40 — asserts a DMARC-verified request for a message the auth gate refused.
 *
 * Worse, the forced `pass` is the exact value the SCHEMA's own control checks:
 * `consent_records_confirmed_has_evidence` (migration 0005) refuses a `confirmed` record unless
 * `request_dmarc = 'pass'`. That constraint is the database-level guarantee that unverified
 * consent is unrepresentable. Release does not violate it — it satisfies it, by writing the
 * value the constraint looks for.
 *
 * THREAT MODEL, stated plainly, because this needs an operator click: this is precisely the
 * pressure UX §2.8 named when it forbade an approve action — *"Offering 'I know this address,
 * let it through' would hand the owner a one-click way to defeat AC-I2 under social pressure."*
 * `release.ts` argues it is safe because the row is marked. The rows a REGULATOR sees are not
 * marked. An owner who releases one spoofed subscribe under pressure ("my customer says they
 * signed up and never got the mail") produces evidence that is byte-identical to real consent.
 *
 * SEVERITY: HIGH. Not a privilege escalation — an integrity failure in the one artifact the
 * product exists to be able to produce, plus a defense whose own justification is factually
 * wrong about the code it defends.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { scenarios } from '../../src/adapters/fakes/scenarios.ts';

const VICTIM = 'nobody@bank.co.il';

type QuarantineRow = { id: string; fromAddress?: string; from_address?: string };
type InboundScreen = { quarantine: QuarantineRow[] };

async function spoofAndFindQuarantineId(
  t: TestApp, session: Session, tenant: TestTenant, messageId: string,
): Promise<string> {
  await deliverInbound(t, {
    to: tenant.address('+subscribe'), from: VICTIM, body: 'הצטרפות',
    messageId, scenario: scenarios.dmarcFail(),
  });
  const screen = await api<InboundScreen>(t, session, 'GET', '/api/inbound');
  assert.equal(screen.status, 200);
  const row = screen.body.quarantine[0];
  assert.ok(row, 'the spoofed message must be quarantined and visible (AC-I2)');
  // NOTE: `row.id` is `inbound_messages.id`, NOT the id `/release` wants — see RT3-03, which is
  // the separate finding that the two routes cannot be driven from this screen at all. This test
  // is about what release DOES, so it takes the real quarantine id out of the table directly.
  return t.db.withSystem(async (tx) => (await tx.query<{ id: string }>(
    `SELECT q.id FROM inbound_quarantine q ORDER BY q.created_at DESC LIMIT 1`)).rows[0]!.id);
}

describe('RT3-02: an operator release launders a DMARC failure into the consent certificate', () => {
  describe('double opt-in — the pending half of the record already lies', () => {
    let t: TestApp; let shop: TestTenant; let session: Session;

    before(async () => {
      assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
      t = await createTestApp({ label: 'rt3-02-double' });
      shop = await createTenant(t.db, 'shop');
      session = await signIn(t, shop);
    });
    after(async () => { await t?.drop(); });

    it('releases a spoofed subscribe and writes request_dmarc = pass for a message that failed DMARC', async () => {
      const quarantineId = await spoofAndFindQuarantineId(t, session, shop, '<rt3-02-a@attacker.example>');

      // What the gate actually recorded on arrival, for contrast.
      const recorded = await t.db.withSystem(async (tx) => (await tx.query<{ dmarc: string }>(
        `SELECT dmarc::text AS dmarc FROM inbound_quarantine WHERE id = $1`, [quarantineId])).rows[0]!);
      assert.equal(recorded.dmarc, 'fail', 'the quarantine record honestly says the message failed DMARC');

      const released = await api<{ kind: string }>(
        t, session, 'POST', `/api/inbound/quarantine/${quarantineId}/release`);
      assert.equal(released.status, 200);
      assert.equal(released.body.kind, 'released');
      await t.app.worker.drain();

      const consent = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{
        request_dmarc: string; state: string; request_from_address: string;
      }>(
        `SELECT request_dmarc::text AS request_dmarc, state::text AS state,
                request_from_address::text AS request_from_address
           FROM consent_records WHERE email = $1::citext`, [VICTIM])).rows[0]);

      assert.ok(consent, 'the release created a consent record');
      assert.equal(consent.request_dmarc, 'pass',
        'VULNERABLE: the legal proof row records `pass` for a message the auth gate refused as `fail`');

      // And there is nowhere in the consent record itself that says otherwise.
      const columns = await t.db.withSystem(async (tx) => (await tx.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns WHERE table_name = 'consent_records'`)).rows
        .map((r) => r.column_name));
      assert.ok(!columns.some((c) => /trust|release|actor|operator/i.test(c)),
        'FIX CONTRACT: `consent_records` carries no trust-basis/operator column at all, so nothing '
        + `downstream can tell a released record from a verified one. Columns: ${columns.join(', ')}`);
    });

    it('and the platform mails the victim — a third-party message an attacker caused', async () => {
      const to = t.outbound.sent.map((m) => m.to);
      assert.ok(to.includes(VICTIM),
        'the spoofed address receives a confirmation request it never asked for, on one operator click');
    });
  });

  describe('single opt-in — the certificate is COMPLETE, and reads `pass`', () => {
    let t: TestApp; let shop: TestTenant; let session: Session;

    before(async () => {
      t = await createTestApp({ label: 'rt3-02-single' });
      // D8 keeps this mode support-assisted, but it is a real, supported per-tenant mode
      // (AC-S6) — and it is the mode in which one release produces a finished legal certificate.
      shop = await createTenant(t.db, 'shop', { consentMode: 'single_opt_in' });
      session = await signIn(t, shop);
    });
    after(async () => { await t?.drop(); });

    it('one release produces a `confirmed`, `complete: true` consent certificate for a spoofed request', async () => {
      const quarantineId = await spoofAndFindQuarantineId(t, session, shop, '<rt3-02-b@attacker.example>');
      const released = await api<{ kind: string }>(
        t, session, 'POST', `/api/inbound/quarantine/${quarantineId}/release`);
      assert.equal(released.body.kind, 'released');
      await t.app.worker.drain();

      const subscriberId = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ id: string }>(
        `SELECT id FROM subscribers WHERE email = $1::citext`, [VICTIM])).rows[0]!.id);

      const res = await api<{
        proof: { requestDmarc: string | null; state: string | null; complete: boolean; consentRecordId: string | null };
      }>(t, session, 'GET', `/api/subscribers/${subscriberId}/consent-proof`);
      assert.equal(res.status, 200);
      const proof = { body: res.body.proof };

      assert.equal(proof.body.state, 'confirmed');
      assert.equal(proof.body.requestDmarc, 'pass',
        'VULNERABLE: the certificate screen prints `pass` for a DMARC failure');
      assert.equal(proof.body.complete, true,
        'VULNERABLE: `readConsentProof`\'s `complete` flag — the one signal UX §5.2 says gates '
        + '"never send anyway" — is true for consent that was never given');
      assert.deepEqual(
        Object.keys(proof.body as Record<string, unknown>).filter((k) => /trust|release|operator|actor/i.test(k)),
        [],
        'FIX CONTRACT: the certificate exposes no operator-release provenance whatsoever');
    });

    it('the released subscriber is ACTIVE, counted, and mailable — AC-S4\'s consent join cannot see the override', async () => {
      const row = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{
        status: string; is_test: boolean;
      }>(`SELECT status::text AS status, is_test FROM subscribers WHERE email = $1::citext`,
        [VICTIM])).rows[0]!);
      assert.equal(row.status, 'ACTIVE');
      assert.equal(row.is_test, false);

      // AC-S4's guard is "a live confirmed consent record exists" — and one does.
      const joinable = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ n: string }>(
        `SELECT count(*)::text AS n
           FROM subscribers s
           JOIN consent_records c ON c.subscriber_id = s.id
          WHERE s.status = 'ACTIVE' AND c.state = 'confirmed' AND c.revoked_at IS NULL
            AND s.email = $1::citext`, [VICTIM])).rows[0]!);
      assert.equal(joinable.n, '1',
        'VULNERABLE: the spoofed address satisfies the send-time consent join exactly like a real subscriber');
    });
  });
});
