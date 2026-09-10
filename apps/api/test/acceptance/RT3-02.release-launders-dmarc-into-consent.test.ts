/**
 * RT3-02 (AI Red Team, pass 3) — **quarantine release writes `request_dmarc = 'pass'` into the
 * legal consent record, and the consent certificate has no idea it was an operator override.**
 *
 * `domain/inbound/release.ts`'s module header made this claim, in these words:
 *
 *   > It is not silent. Every release writes its own audit row (`inbound.quarantine_released`)
 *   > AND permanently marks every subscriber/consent/file-request row it produces
 *   > (`trustBasis: 'operator_release'`, `actorUserId`) — distinguishable from a genuine
 *   > DMARC-verified pass forever, exactly as the brief requires.
 *
 * The claim was TRUE for `audit_log` and FALSE for `consent_records`. Release forced
 * `auth.dmarc = 'pass'` on an in-memory copy of the message and handed it to `dispatch`;
 * `handleSubscribe` passed that verdict straight into `recordRequest`
 * (`domain/consent/records.ts`), which wrote it to `consent_records.request_dmarc`. That column
 * had no `trust_basis`, no `released_by`, and no `actor_user_id` beside it — and
 * `v_consent_proof` (migration 0030), the ONE view B1 ruled the certificate must read, did not
 * join `audit_log`. So the AC-S3 artifact — the thing produced for a regulator under Amendment
 * 40 — asserted a DMARC-verified request for a message the auth gate refused.
 *
 * Worse, the forced `pass` was the exact value the SCHEMA's own control checked:
 * `consent_records_confirmed_has_evidence` (migration 0005) refused a `confirmed` record unless
 * `request_dmarc = 'pass'`. That constraint is the database-level guarantee that unverified
 * consent is unrepresentable. Release did not violate it — it satisfied it, by writing the
 * value the constraint looks for.
 *
 * ---------------------------------------------------------------------------------------------
 * FIX (fix round 6A, trust-safety-engineer, migrations 0161/0162, `docs/design/13-orchestrator-
 * decisions.md` Round 11). `release.ts` no longer forces `auth.dmarc` to `'pass'` at all — the
 * message's REAL verdict (`fail`, in every case below) reaches `consent_records`/`file_requests`
 * unchanged. A new `trust_basis` column (`consent_records`) / `auth_trust_basis`
 * (`file_requests` — `trust_basis` was already taken there by an unrelated enum) records
 * `'operator_release'` instead, together with the releasing user and timestamp. The evidence
 * CHECK (`consent_records_confirmed_has_evidence` / `file_requests`' own CHECK) is WIDENED to
 * accept `trust_basis = 'operator_release'` as its own evidence kind — it is never satisfied by a
 * forged `pass` any more. `v_consent_proof` and `readConsentProof` (`domain/dashboard/
 * subscribers.ts`) render the release, the actor and the timestamp; AC-S4's send-time join and
 * `listApprovals` (the AC-F7 ledger) are unaffected in shape — the point of the fix is that they
 * now have a TRUSTWORTHY value to read, not a different value to read.
 *
 * The cases below are REWRITTEN, not weakened, to assert the CORRECTED contract: `requestDmarc`
 * reads the REAL verdict (`fail`), `trustBasis` reads `operator_release`, and `complete` is true
 * ONLY because the release itself is recorded — never because of a forged pass. AC-S3/AC-S4's own
 * test files are unaffected (not touched here) and stay green, because the ORDINARY path
 * (`trust_basis = 'dmarc_verified'` by default) is byte-for-byte unchanged by this fix.
 * ---------------------------------------------------------------------------------------------
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { scenarios } from '../../src/adapters/fakes/scenarios.ts';

const VICTIM = 'nobody@bank.co.il';

type QuarantineRow = { id: string; quarantineId: string; fromAddress?: string; from_address?: string };
type InboundScreen = { quarantine: QuarantineRow[] };

async function spoofAndFindQuarantineId(
  t: TestApp, session: Session, tenant: TestTenant, messageId: string,
): Promise<string> {
  await deliverInbound(t, {
    to: tenant.address('+subscribe'), from: VICTIM, body: 'הצטרפות',
    messageId, scenario: scenarios.dmarcFail(),
  });
  // RT3-03 fix (this same round): the id an operator's client actually obtains comes FROM the
  // list endpoint, never minted out of band.
  const screen = await api<InboundScreen>(t, session, 'GET', '/api/inbound');
  assert.equal(screen.status, 200);
  const row = screen.body.quarantine[0];
  assert.ok(row, 'the spoofed message must be quarantined and visible (AC-I2)');
  return row.quarantineId;
}

describe('RT3-02: release records the REAL dmarc verdict, and marks itself as the evidence', () => {
  describe('double opt-in — the pending half of the record is honest', () => {
    let t: TestApp; let shop: TestTenant; let session: Session;

    before(async () => {
      assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
      t = await createTestApp({ label: 'rt3-02-double' });
      shop = await createTenant(t.db, 'shop');
      session = await signIn(t, shop);
    });
    after(async () => { await t?.drop(); });

    it('releases a spoofed subscribe and writes the REAL (fail) dmarc verdict, with trust_basis=operator_release', async () => {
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
        trust_basis: string; released_by_user_id: string | null; released_at: Date | null;
      }>(
        `SELECT request_dmarc::text AS request_dmarc, state::text AS state,
                request_from_address::text AS request_from_address,
                trust_basis::text AS trust_basis, released_by_user_id, released_at
           FROM consent_records WHERE email = $1::citext`, [VICTIM])).rows[0]);

      assert.ok(consent, 'the release created a consent record');
      assert.equal(consent!.request_dmarc, 'fail',
        'FIX: the legal proof row records the REAL verdict — the auth gate refused this message, '
        + 'and the row says so, never a forged pass');
      assert.equal(consent!.trust_basis, 'operator_release',
        'FIX: the row carries its own trust-basis column — release is representable WITHOUT '
        + 'rewriting the dmarc result');
      assert.ok(consent!.released_by_user_id, 'the releasing operator is recorded on the row itself');
      assert.ok(consent!.released_at, 'and the release timestamp, separate from requested_at');

      // migration 0161: the schema's OWN evidence CHECK is what makes this representable — assert
      // the column exists rather than only inferring it from the successful write above.
      // `swenlly_system` holds NO GRANT on consent_records at all (data model §3) — information_
      // schema hides columns the connecting role cannot see any privilege on — so this reads
      // through the tenant pool, which does.
      const columns = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns WHERE table_name = 'consent_records'`)).rows
        .map((r) => r.column_name));
      assert.ok(columns.includes('trust_basis') && columns.includes('released_by_user_id')
        && columns.includes('released_at'),
        `FIX CONTRACT: consent_records now carries an operator-release provenance column set. Columns: ${columns.join(', ')}`);
    });

    it('and the platform mails the victim — a third-party message an attacker caused', async () => {
      const to = t.outbound.sent.map((m) => m.to);
      assert.ok(to.includes(VICTIM),
        'the spoofed address receives a confirmation request it never asked for, on one operator click');
    });
  });

  describe('single opt-in — the certificate is COMPLETE, and reads the REAL (fail) verdict, ' +
    'with the release rendered instead of a verified badge', () => {
    let t: TestApp; let shop: TestTenant; let session: Session;

    before(async () => {
      t = await createTestApp({ label: 'rt3-02-single' });
      // D8 keeps this mode support-assisted, but it is a real, supported per-tenant mode
      // (AC-S6) — and it is the mode in which one release produces a finished legal certificate.
      shop = await createTenant(t.db, 'shop', { consentMode: 'single_opt_in' });
      session = await signIn(t, shop);
    });
    after(async () => { await t?.drop(); });

    it('one release produces a `confirmed`, `complete: true`, `requestDmarc: fail`, ' +
      '`trustBasis: operator_release` consent certificate for a spoofed request', async () => {
      const quarantineId = await spoofAndFindQuarantineId(t, session, shop, '<rt3-02-b@attacker.example>');
      const released = await api<{ kind: string }>(
        t, session, 'POST', `/api/inbound/quarantine/${quarantineId}/release`);
      assert.equal(released.body.kind, 'released');
      await t.app.worker.drain();

      const subscriberId = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ id: string }>(
        `SELECT id FROM subscribers WHERE email = $1::citext`, [VICTIM])).rows[0]!.id);

      const res = await api<{
        proof: {
          requestDmarc: string | null; state: string | null; complete: boolean;
          consentRecordId: string | null; trustBasis: string; releasedByUserId: string | null;
          releasedAt: string | null;
        };
      }>(t, session, 'GET', `/api/subscribers/${subscriberId}/consent-proof`);
      assert.equal(res.status, 200);
      const proof = res.body.proof;

      assert.equal(proof.state, 'confirmed');
      assert.equal(proof.requestDmarc, 'fail',
        'FIX: the certificate screen prints the REAL verdict for a DMARC failure, never `pass`');
      assert.equal(proof.trustBasis, 'operator_release',
        'FIX: the certificate renders the OVERRIDE, which is what the reader must see instead of '
        + 'a verified badge');
      assert.ok(proof.releasedByUserId, 'the actor is on the certificate');
      assert.ok(proof.releasedAt, 'and the timestamp is on the certificate');
      assert.equal(proof.complete, true,
        'the `complete` flag UX §5.2 says gates "never send anyway" is true — but ONLY because '
        + 'the release itself is recorded (trustBasis), never because of a forged pass');
    });

    it('the released subscriber is ACTIVE, counted, and mailable — AC-S4\'s consent join treats ' +
      'it as a distinct, operator-released class, not an indistinguishable verified one', async () => {
      const row = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{
        status: string; is_test: boolean;
      }>(`SELECT status::text AS status, is_test FROM subscribers WHERE email = $1::citext`,
        [VICTIM])).rows[0]!);
      assert.equal(row.status, 'ACTIVE');
      assert.equal(row.is_test, false);

      // AC-S4's guard is "a live confirmed consent record exists" — and one does; the join still
      // finds it (release does not break sends), but the row is now LABELLED, not laundered.
      const joinable = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{
        n: string; trust_basis: string;
      }>(`SELECT count(*)::text AS n, min(c.trust_basis::text) AS trust_basis
           FROM subscribers s
           JOIN consent_records c ON c.subscriber_id = s.id
          WHERE s.status = 'ACTIVE' AND c.state = 'confirmed' AND c.revoked_at IS NULL
            AND s.email = $1::citext
          GROUP BY s.id`, [VICTIM])).rows[0]!);
      assert.equal(joinable.n, '1',
        'the spoofed address still satisfies the send-time consent join — release is an audited '
        + 'override, not a block, exactly as designed');
      assert.equal(joinable.trust_basis, 'operator_release',
        'and the join can now tell WHICH class of evidence backs the send, distinct from a real pass');
    });
  });
});
