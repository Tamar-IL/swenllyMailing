/**
 * RT3-08 (AI Red Team, pass 3) — the ATTEMPTED-AND-BLOCKED half of the quarantine-release audit,
 * kept as a regression test because `release.ts`'s self-description was already proven wrong once
 * (RT3-02: it claims it marks every consent row it produces, and it does not).
 *
 * `domain/inbound/release.ts` claims: *"It overrides ONE gate, never the others. Tenant
 * resolution, the rate gate, token lookup, the B2/RT-07 sender-binding check, and A3's
 * confirm-unknown policy all run AGAIN, in full, completely unmodified."* Every case below is an
 * attack that would succeed if any part of that were false. They all fail to succeed — the claim
 * holds for the four controls it names, and these cases pin it there so a future refactor of
 * `dispatch`'s `operatorRelease` threading cannot quietly widen the override.
 *
 * VERDICT for this file: BLOCKED. Kept green-as-blocked, in the style of RT-07/A3.
 *
 * ---------------------------------------------------------------------------------------------
 * AMENDMENT (fix round 6A, trust-safety-engineer, migration 0162). The one VULNERABLE case this
 * file pinned (the file-path echo of RT3-02, `dmarc_result = 'pass'` on a released row with no
 * operator-release marker) is FIXED in this round the same way `consent_records` was: release no
 * longer forces `auth.dmarc`, so `dmarc_result` now carries the REAL verdict (`fail`), and a new
 * `auth_trust_basis` column (named differently from this table's existing `trust_basis` — see
 * migration 0162's own comment for why) records `'operator_release'` instead. Only that one
 * assertion changes; every BLOCKED case in this file is untouched, because release still overrides
 * nothing but the auth gate.
 * ---------------------------------------------------------------------------------------------
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { seedStorageAccounts, uploadTestFile } from '../helpers/files.ts';
import { subscribers } from '../helpers/assertAudit.ts';
import { scenarios } from '../../src/adapters/fakes/scenarios.ts';

const newestQuarantineId = (t: TestApp): Promise<string> =>
  t.db.withSystem(async (tx) => (await tx.query<{ id: string }>(
    `SELECT id FROM inbound_quarantine ORDER BY created_at DESC LIMIT 1`)).rows[0]!.id);

describe('RT3-08: what quarantine release does NOT override', () => {
  let t: TestApp; let shop: TestTenant; let other: TestTenant;
  let session: Session; let otherSession: Session;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    t = await createTestApp({ label: 'rt3-08-release-gates' });
    await seedStorageAccounts(t.db);
    shop = await createTenant(t.db, 'shop');
    other = await createTenant(t.db, 'yeshiva');
    session = await signIn(t, shop);
    otherSession = await signIn(t, other);
  });
  after(async () => { await t?.drop(); });
  beforeEach(() => { t.outbound.reset(); });

  it('BLOCKED: a neighbouring tenant\'s owner cannot release this tenant\'s quarantined message', async () => {
    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: 'spoof@bank.co.il', body: 'הצטרפות',
      messageId: '<rt3-08-cross@attacker.example>', scenario: scenarios.dmarcFail(),
    });
    const id = await newestQuarantineId(t);

    const cross = await api(t, otherSession, 'POST', `/api/inbound/quarantine/${id}/release`);
    assert.equal(cross.status, 404, 'RLS + the explicit tenantId re-check both refuse it');
    const crossDismiss = await api(t, otherSession, 'POST', `/api/inbound/quarantine/${id}/dismiss`);
    assert.equal(crossDismiss.status, 404);

    // And the row is untouched, so the rightful owner's own disposition is still available.
    const state = await t.db.withSystem(async (tx) => (await tx.query<{
      released_at: Date | null; dismissed_at: Date | null;
    }>(`SELECT released_at, dismissed_at FROM inbound_quarantine WHERE id=$1`, [id])).rows[0]!);
    assert.equal(state.released_at, null);
    assert.equal(state.dismissed_at, null);
  });

  it('BLOCKED: releasing a forwarded `+unsub-<token>` reply still enforces RT-07 sender binding', async () => {
    // A real member of the list, and their real unsubscribe token.
    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: 'member@gmail.com', body: 'הצטרפות',
      messageId: '<rt3-08-member-join@gmail.com>',
    });
    const member = (await subscribers(t.db, shop.id)).find((s) => s.email === 'member@gmail.com')!;
    t.outbound.reset(); // drop the member's own (legitimate) double-opt-in confirmation

    // A stranger presents the harvested token from their OWN address, and it quarantines.
    await deliverInbound(t, {
      to: shop.address(`+unsub-${member.unsubscribeToken}`), from: 'stranger@attacker.example',
      body: 'הסר', messageId: '<rt3-08-forwarded-unsub@attacker.example>',
      scenario: scenarios.dmarcFail(),
    });
    const id = await newestQuarantineId(t);

    const released = await api<{ kind: string; detail: string }>(
      t, session, 'POST', `/api/inbound/quarantine/${id}/release`);
    assert.equal(released.status, 200, 'the release itself is accepted — the AUTH gate is what it overrides');
    await t.app.worker.drain();

    const after = (await subscribers(t.db, shop.id)).find((s) => s.email === 'member@gmail.com')!;
    assert.notEqual(after.status, 'UNSUBSCRIBED',
      'BLOCKED: B2/RT-07\'s "the reply must come from the token\'s own address" survives the release');
    assert.equal(t.outbound.sent.length, 0, 'and no ack is mailed to anybody (RT2-08)');
  });

  it('BLOCKED: releasing an unknown requester\'s file request still costs them A3\'s confirm round trip', async () => {
    const file = await uploadTestFile(t, shop, { name: 'price-list.pdf', sizeBytes: 2048 });

    await deliverInbound(t, {
      to: shop.address(`+file-${file.requestToken}`), from: 'stranger@nowhere.example', body: '',
      messageId: '<rt3-08-file@attacker.example>', scenario: scenarios.dmarcFail(),
    });
    const id = await newestQuarantineId(t);

    const released = await api<{ kind: string; detail: string }>(
      t, session, 'POST', `/api/inbound/quarantine/${id}/release`);
    assert.equal(released.status, 200);
    await t.app.worker.drain();

    const request = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{
      state: string; trust_basis: string; dmarc_result: string; auth_trust_basis: string;
      released_by_user_id: string | null; released_at: Date | null;
    }>(`SELECT state::text AS state, trust_basis::text AS trust_basis,
               dmarc_result::text AS dmarc_result, auth_trust_basis::text AS auth_trust_basis,
               released_by_user_id, released_at
          FROM file_requests ORDER BY created_at DESC LIMIT 1`)).rows[0]!);
    assert.equal(request.state, 'pending_confirmation',
      'BLOCKED: A3\'s unknown-requester policy is not overridden — no file is shared on a release');
    assert.equal(request.trust_basis, 'unknown',
      'and the schema\'s `file_requests_unknown_never_granted` still has something to bite on');

    // FIX (fix round 6A, migration 0162): the SAME laundering RT3-02 found in `consent_records`
    // was here too, in the AC-F7 ledger — `file_requests.dmarc_result` used to be forced to
    // `pass` on a release, against a column whose migration comment says "a file request that was
    // not DMARC-verified cannot be recorded at all... a quarantined message never reaches this
    // table". It no longer is: `dmarc_result` now carries the REAL verdict, and the SEPARATE
    // `auth_trust_basis` column (named differently from this table's own `trust_basis`, which
    // already means something else — see migration 0162) is what makes an `operator_release` row
    // representable, with the actor and timestamp recorded alongside it.
    assert.equal(request.dmarc_result, 'fail',
      'FIX: the AC-F7 ledger records the REAL verdict for a message the auth gate refused, never '
      + 'a forged pass');
    assert.equal(request.auth_trust_basis, 'operator_release',
      'FIX: the row carries its own trust-basis marker, distinct from `dmarc_result`');
    assert.ok(request.released_by_user_id && request.released_at,
      'FIX: the releasing operator and timestamp are recorded on the row itself');
  });

  it('BLOCKED: a second release of the same row is an idempotent no-op, not a second dispatch', async () => {
    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: 'twice@bank.co.il', body: 'הצטרפות',
      messageId: '<rt3-08-twice@attacker.example>', scenario: scenarios.dmarcFail(),
    });
    const id = await newestQuarantineId(t);

    const first = await api<{ kind: string }>(t, session, 'POST', `/api/inbound/quarantine/${id}/release`);
    assert.equal(first.body.kind, 'released');
    await t.app.worker.drain();
    const mailsAfterFirst = t.outbound.sent.length;

    const second = await api<{ kind: string }>(t, session, 'POST', `/api/inbound/quarantine/${id}/release`);
    assert.equal(second.body.kind, 'already_released');
    await t.app.worker.drain();
    assert.equal(t.outbound.sent.length, mailsAfterFirst, 'no second confirmation is mailed');

    const dismiss = await api<{ error?: string; code?: string }>(
      t, session, 'POST', `/api/inbound/quarantine/${id}/dismiss`);
    assert.equal(dismiss.status, 409, 'a released row cannot then be dismissed');
  });

  it('BLOCKED: release is state-changing and CSRF-protected like every other POST', async () => {
    const res = await t.app.http.inject({
      method: 'POST', url: '/api/inbound/quarantine/00000000-0000-0000-0000-000000000000/release',
      headers: { cookie: session.cookie, 'content-type': 'application/json' },
      payload: '{}',
    });
    assert.equal(res.statusCode, 403, 'no CSRF header, no release');
  });
});
