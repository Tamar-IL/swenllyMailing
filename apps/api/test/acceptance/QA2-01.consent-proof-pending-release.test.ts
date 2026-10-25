/**
 * QA2-01 — the AC-S3 certificate (`GET /api/subscribers/:id/consent-proof`) goes BLIND to an
 * operator release for the whole time the subscriber is genuinely PENDING under double opt-in
 * (the default, and by far the more common, consent mode — single opt-in is support-assisted,
 * decision D8).
 *
 * Second QA gate (`docs/review/30-qa-2.md`), surface 1 ("quarantine release"). The QA brief's own
 * words for what a single release of a genuine-but-quarantined subscribe must show: "one PENDING
 * subscriber, one confirmation, `trust_basis=operator_release` visible in the certificate JSON
 * with the real DMARC verdict." Driven live over real HTTP with a real session, this is false.
 *
 * ROOT CAUSE: `v_consent_proof` (migration 0161) still joins `consent_records` with
 * `AND c.state = 'confirmed'` — a condition unchanged since migration 0008/0030, written years
 * before `trust_basis` (0161) gave the REQUEST half of a record its own, independently-visible
 * override marker. `readConsentProof` (`domain/dashboard/subscribers.ts`) documents the resulting
 * `LEFT JOIN` miss as "a subscriber with NO confirmed record at all" and defaults `trustBasis` to
 * `'dmarc_verified'` — but a released, still-pending record is NOT "no record at all": it exists,
 * carries `trust_basis = 'operator_release'`, `released_by_user_id` and `released_at` (confirmed
 * directly against the table below), and the view simply never surfaces it because it has not
 * been CONFIRMED yet — a fact that has nothing to do with whether it was RELEASED.
 *
 * Existing coverage did not catch this because every existing HTTP-level assertion on this
 * endpoint (`RT3-02.release-launders-dmarc-into-consent.test.ts`) uses `single_opt_in`, where
 * `confirmSingleOptIn` moves the record straight to `state = 'confirmed'` in the SAME
 * transaction that creates it — the view's `state = 'confirmed'` filter is never exercised in its
 * failing shape. The double-opt-in describe block in that same file ("the pending half of the
 * record is honest") asserts only the raw `consent_records` columns via direct SQL, never this
 * HTTP endpoint — exactly the "proven at the DB layer, not proven through the read path a real
 * owner uses" pattern `24-qa.md` named as the org's own recurring failure mode.
 *
 * PRACTICAL IMPACT: from the moment an operator releases a quarantined subscribe until the
 * subscriber themselves replies "כן" (which may be never — they may ignore it, or the PENDING row
 * may simply expire past its TTL), the owner's own certificate screen for that address shows
 * `trustBasis: 'dmarc_verified'` (the ordinary-path default) with every evidence field null and
 * `complete: false` — indistinguishable from "nothing has happened yet" when in fact a human
 * operator personally let a DMARC-failing message through. This is a legibility/audit-trail gap,
 * not a consent-safety one (the row's REAL trust_basis is correctly stored and enforced by the
 * schema `CHECK`, per RT3-02; no broadcast is ever sent to a PENDING subscriber, AC-S4) — but it
 * is exactly the fact the release feature exists to make visible, and the QA brief's own worked
 * example says it should be visible at this exact moment.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { deliverInbound } from '../helpers/inbound.ts';

const VICTIM = 'yosef.stranger@gmail.example';

type QuarantineRow = { id: string; quarantineId: string };
type InboundScreen = { quarantine: QuarantineRow[] };

describe('QA2-01: consent-proof goes blind to an operator release while double opt-in is still PENDING', () => {
  let t: TestApp; let shop: TestTenant; let session: Session;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    // The bring-up state (shipped default in production; the harness's own default flips it to
    // `true` for convenience elsewhere — see `test/helpers/app.ts`'s `testEnv`): release is the
    // only way this message produces a subscriber/consent row, matching S-3's own release tests.
    t = await createTestApp({ label: 'qa2consentpending', env: { INBOUND_AUTHRESULTS_VERIFIED: 'false' } });
    shop = await createTenant(t.db, 'shop'); // default consent_mode: double_opt_in
    session = await signIn(t, shop);
  });
  after(async () => { await t?.drop(); });

  it('releases a genuine-but-quarantined subscribe, then reads the certificate BEFORE the subscriber confirms', async () => {
    // A real (fake-provider-signed) DMARC-passing subscribe — exactly the QA brief's own worked
    // example ("single release of a genuine-but-quarantined subscribe") — quarantined only
    // because the bring-up interlock is off by default (the shipped state).
    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: VICTIM, body: 'הצטרפות בבקשה', messageId: '<qa2-01@shop>',
    });
    const screen = await api<InboundScreen>(t, session, 'GET', '/api/inbound');
    assert.equal(screen.status, 200);
    const row = screen.body.quarantine.find((r) => true);
    assert.ok(row, 'the genuine subscribe must be quarantined and visible (interlock off by default)');

    const released = await api<{ kind: string; intent: string }>(
      t, session, 'POST', `/api/inbound/quarantine/${row!.quarantineId}/release`);
    assert.equal(released.status, 200);
    assert.equal(released.body.kind, 'released');
    await t.app.worker.drain();

    const subscriberId = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ id: string }>(
      `SELECT id FROM subscribers WHERE email = $1::citext`, [VICTIM])).rows[0]!.id);

    // Ground truth, direct from the table `readConsentProof` is supposed to be reading through
    // `v_consent_proof`: the release DID record everything RT3-02 promises.
    const raw = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{
      state: string; trust_basis: string; released_by_user_id: string | null; released_at: Date | null;
      request_dmarc: string;
    }>(
      `SELECT state::text AS state, trust_basis::text AS trust_basis, released_by_user_id, released_at,
              request_dmarc::text AS request_dmarc
         FROM consent_records WHERE subscriber_id = $1`, [subscriberId])).rows[0]);
    assert.ok(raw, 'the release created a consent_records row');
    assert.equal(raw!.state, 'pending', 'not yet confirmed — the subscriber has not replied "כן" yet');
    assert.equal(raw!.trust_basis, 'operator_release', 'the row itself is correctly marked at the DB level');
    assert.ok(raw!.released_by_user_id && raw!.released_at, 'released-by/at are correctly stored');

    // THE ASSERTION: the certificate the owner actually sees (GET
    // /api/subscribers/:id/consent-proof, AC-S3's one read path, driven exactly as a real
    // dashboard session would) must show the release — RT3-02's own module header promise,
    // and the QA brief's own worked example for this exact surface. This is RED at HEAD: the
    // view hides the row entirely (`trustBasis` reads back the ordinary-path default,
    // `consentRecordId`/`releasedByUserId`/`releasedAt` all read null) because `v_consent_proof`
    // still requires `state = 'confirmed'` to join at all — see the module header above.
    const proof = await api<{
      proof: {
        consentRecordId: string | null; state: string | null; trustBasis: string;
        releasedByUserId: string | null; releasedAt: string | null; requestDmarc: string | null;
        complete: boolean;
      };
    }>(t, session, 'GET', `/api/subscribers/${subscriberId}/consent-proof`);
    assert.equal(proof.status, 200);
    const p = proof.body.proof;

    assert.notEqual(p.consentRecordId, null,
      'the existing PENDING consent_records row must be visible on the certificate — a record '
      + 'that exists and was released is not the same fact as "no record exists at all"');
    assert.equal(p.trustBasis, 'operator_release',
      "the certificate must render the OVERRIDE, per RT3-02's own module header — showing the "
      + "ordinary-path default here is exactly the laundering RT3-02 closed, one state earlier");
    assert.ok(p.releasedByUserId, 'the release actor must be visible on the certificate while pending, not only once confirmed');
    assert.ok(p.releasedAt, 'the release timestamp must be visible on the certificate while pending, not only once confirmed');
    assert.equal(p.requestDmarc, raw!.request_dmarc, 'the certificate must report the REAL verdict, matching the stored row');
    assert.equal(p.complete, false, 'correctly still incomplete — no confirmation half exists yet under double opt-in');
  });
});
