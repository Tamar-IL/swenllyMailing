/**
 * RT3-03 (AI Red Team, pass 3) — **the quarantine-release path cannot be invoked from the only
 * surface that lists quarantined messages. "Implemented is not wired" (CLAUDE.md §3).**
 *
 * S-3 (`docs/review/25-critic.md`) was Fatal-adjacent precisely because *"there is **no route or
 * job that releases a quarantined message**"* — a single wrong `MAILGUN_INBOUND_AUTHSERV_ID`
 * silently drops 100% of inbound mail with no recovery. The perfection round answered it with
 * `POST /api/inbound/quarantine/:id/release|dismiss`, and `docs/progress.md` records S-3 closed.
 *
 * Two independent breaks sat between that route and an operator:
 *
 *   1. **THE ID WAS THE WRONG ID.** `GET /api/inbound`'s `quarantine[]` rows came from
 *      `listQuarantine` (`domain/dashboard/inbound.ts`), whose SELECT read `m.id, ...
 *      FROM inbound_quarantine q JOIN inbound_messages m ON m.id = q.inbound_message_id` — the
 *      row's `id` was `inbound_messages.id`. Both release and dismiss resolve their `:id` through
 *      `findQuarantineById`, which is `SELECT ... FROM inbound_quarantine WHERE id = $1`, i.e.
 *      `inbound_quarantine.id`. The two are different UUIDs from different tables. A client that
 *      did the obvious thing — take the id off the row it is displaying and POST it — got 404
 *      for every single row, forever.
 *
 *   2. **NOTHING CALLS IT.** `apps/web/src/pages/Inbound.tsx` still renders the quarantine tab
 *      with no release/dismiss affordance at all and prints `quarantineNoApprove` ("no approve
 *      action. None.") as its explainer. There is no client for these routes.
 *
 * WHY EVERY EXISTING GATE STAYED GREEN — this is the CLAUDE.md §3 "a gate that has never been
 * observed to fail has not been tested" case, twice over:
 *   - `AC-D2.tenant-isolation.test.ts`'s sweep drove these routes from `seedQuarantine`, which
 *     returned `inbound_quarantine.id` straight out of its own INSERT. It never went through
 *     `GET /api/inbound`, so it could not see the mismatch.
 *   - The release tests constructed their id the same way.
 * Neither gate ever exercised the one path a real operator has.
 *
 * ---------------------------------------------------------------------------------------------
 * FIX (fix round 6A, trust-safety-engineer). ONE ID CONTRACT (`docs/design/13-orchestrator-
 * decisions.md` Round 11, `docs/32-api.md` §8): `listQuarantine` now returns BOTH fields on every
 * row — `id` (`inbound_messages.id`, kept unchanged for backward compatibility with the "all
 * messages" tab, which reuses the same shape) AND the NEW `quarantineId`
 * (`inbound_quarantine.id`) — and `quarantineId` is the ONLY id the release/dismiss/bulk-release
 * routes were ever built to accept; that half of the contract is unchanged. `AC-D2`'s own fixture
 * (`seedQuarantine`) is amended in this same round to obtain its id from `listQuarantine`, exactly
 * like this file, so that gate can no longer mint an id no client can reach.
 *
 * The cases below are REWRITTEN, not weakened: they now prove the id contract is followed (the
 * field the screen hands out for release/dismiss works), and they KEEP a case proving the OLD,
 * wrong field (`id`) still does not work as a release/dismiss argument — so a client that
 * regresses to reading the wrong field fails loudly (404) rather than silently succeeding on the
 * wrong row. Case 5 was originally "no frontend client yet — a separate task"; frontend wiring
 * landed afterward (`Wire quarantine release/dismiss/bulk-release and diagnostics into the
 * Inbound dashboard`), so this case is REWRITTEN to prove the id contract survived the wiring
 * (`quarantineId`, never `id`), rather than asserting no client exists.
 * ---------------------------------------------------------------------------------------------
 *
 * ---------------------------------------------------------------------------------------------
 * AMENDMENT (fix round 7A, RT4-01 rule 3, AI red team pass 4 CRITICAL,
 * `docs/review/31-red-team-pass4.md`; Round 12, binding). The `RT3-03 fix: bulk release` describe
 * block below tested bulk release exactly where it exercised RT4-01's own hole: interlock OFF
 * (the shipped default), predicate `would_have_been = 'pass'` — attacker-writable text. Bulk
 * release now REFUSES outright while `INBOUND_AUTHRESULTS_VERIFIED=false` (`409
 * bulk_requires_verified_authresults`), so neither original case can run as written; both are
 * REWRITTEN, not weakened, to prove the corrected contract: case 1 (tenant isolation) now proves
 * the REFUSAL itself is tenant-blind (touches nobody, whichever tenant asks) — the deeper
 * tenant-isolation property (RLS via `ctx.tenant()`) is unaffected and stays proven by AC-D2's own
 * sweep, untouched here. Case 2 moves to a VERIFIED deployment and proves the REBUILT predicate
 * (`observed_authserv_id_source = 'provider_field'`, never `would_have_been`, which is provably
 * unreachable on any row that still quarantines once verified — see `release.ts`'s own
 * module-level amendment) — a genuinely provider-stamped-but-misaligned message is eligible; a
 * real DMARC failure sitting in the same window is not.
 * ---------------------------------------------------------------------------------------------
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, TEST_AUTHSERV_ID, type TestApp, type TestTenant } from '../helpers/app.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { subscribers } from '../helpers/assertAudit.ts';
import { scenarios } from '../../src/adapters/fakes/scenarios.ts';
import type { RawRequest } from '../../src/ports/types.ts';

/** Append one extra multipart field to an already-built payload (RT2-03's own helper shape,
 *  reused by every RT4 fixture that needs to control the raw `authentication-results` FIELD). */
function appendField(request: RawRequest, name: string, value: string): RawRequest {
  const boundary = /boundary=(.+)$/.exec(request.contentType ?? '')![1]!;
  const closing = Buffer.from(`--${boundary}--\r\n`, 'utf8');
  const body = request.rawBody.subarray(0, request.rawBody.length - closing.length);
  const part = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`, 'utf8');
  return { ...request, rawBody: Buffer.concat([body, part, closing]) };
}

/** RT4-01 rule 3's amendment (this file, this round): a PROVIDER-sourced field whose own
 *  `header.from` MISALIGNS with the real `From:` domain — genuinely `source: 'field'`, matched
 *  authserv-id, but refused by the gate (`dmarc_not_aligned`) even once verified. This is the
 *  shape bulk release's rebuilt predicate (`observed_authserv_id_source = 'provider_field'`) is
 *  actually FOR, once `INBOUND_AUTHRESULTS_VERIFIED=true`. */
async function deliverMisaligned(
  t: TestApp, spec: { to: string; from: string; body: string; messageId: string },
  realDomain: string, claimedDomain: string,
): Promise<void> {
  const built = t.inbound.buildRequest({ ...spec, scenario: scenarios.dmarcAbsent() });
  const forgedField = `${TEST_AUTHSERV_ID}; spf=pass smtp.mailfrom=x@${realDomain}; `
    + `dkim=pass header.d=${realDomain}; dmarc=pass header.from=${claimedDomain}`;
  const poisoned = appendField(built, 'authentication-results', forgedField);
  await t.app.http.inject({
    method: 'POST', url: t.app.inboundWebhookPath,
    headers: { 'content-type': poisoned.contentType! }, payload: poisoned.rawBody,
  });
  await t.app.worker.drain();
}

type InboundScreen = {
  quarantine: { id: string; quarantineId: string; reason: string; fromAddress: string | null }[];
};

describe('RT3-03: the release/dismiss routes are reachable through the id the screen actually hands out', () => {
  let t: TestApp; let shop: TestTenant; let session: Session;
  let listedMessageId: string; let listedQuarantineId: string; let realQuarantineId: string;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    t = await createTestApp({ label: 'rt3-03-wired' });
    shop = await createTenant(t.db, 'shop');
    session = await signIn(t, shop);

    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: 'nobody@bank.co.il', body: 'הצטרפות',
      messageId: '<rt3-03@attacker.example>', scenario: scenarios.dmarcFail(),
    });

    const screen = await api<InboundScreen>(t, session, 'GET', '/api/inbound');
    assert.equal(screen.status, 200);
    assert.equal(screen.body.quarantine.length, 1, 'the message quarantined and is listed (AC-I2)');
    listedMessageId = screen.body.quarantine[0]!.id;
    listedQuarantineId = screen.body.quarantine[0]!.quarantineId;

    realQuarantineId = await t.db.withSystem(async (tx) => (await tx.query<{ id: string }>(
      `SELECT id FROM inbound_quarantine ORDER BY created_at DESC LIMIT 1`)).rows[0]!.id);
  });
  after(async () => { await t?.drop(); });

  it('the list now hands out BOTH ids, and quarantineId is the real inbound_quarantine.id', () => {
    assert.notEqual(listedMessageId, listedQuarantineId,
      'the two ids are still from different tables — `id` stays inbound_messages.id on purpose, '
      + 'for backward compatibility with every other consumer of this row shape');
    assert.equal(listedQuarantineId, realQuarantineId,
      'FIX: quarantineId is exactly the id the release/dismiss routes resolve');
  });

  it('POSTing the OLD field (id, the message id) to /release is still a 404 — the wrong id is ' +
     'still refused, not silently accepted', async () => {
    const res = await api(t, session, 'POST', `/api/inbound/quarantine/${listedMessageId}/release`);
    assert.equal(res.status, 404,
      'a client that regresses to reading `id` instead of `quarantineId` must fail loudly');
  });

  it('POSTing quarantineId — the field the screen actually hands out — to /release succeeds ' +
     '(the end-to-end path: obtain the id FROM the list endpoint, never minted out of band)', async () => {
    const res = await api<{ kind: string }>(
      t, session, 'POST', `/api/inbound/quarantine/${listedQuarantineId}/release`);
    assert.equal(res.status, 200);
    assert.equal(res.body.kind, 'released');
    await t.app.worker.drain();
    const rows = (await subscribers(t.db, shop.id)).filter((r) => r.email === 'nobody@bank.co.il');
    assert.equal(rows.length, 1, 'the release actually ran the pipeline, not just flipped a flag');
  });

  it('and the SAME quarantineId, released once, is idempotent on a second release — proving ' +
     'the list and the release path really are reading and writing the SAME row', async () => {
    const again = await api<{ kind: string }>(
      t, session, 'POST', `/api/inbound/quarantine/${listedQuarantineId}/release`);
    assert.equal(again.status, 200);
    assert.equal(again.body.kind, 'already_released');
  });

  it('and the wired client uses `quarantineId`, never `id`, to call release/dismiss — and the ' +
     'plain-approve prohibition is still stated in words (Round 11: frontend wiring landed, ' +
     '"Wire quarantine release/dismiss/bulk-release and diagnostics into the Inbound dashboard")', () => {
    const page = readFileSync(
      new URL('../../../web/src/pages/Inbound.tsx', import.meta.url), 'utf8');
    // The screen now DOES call both routes (this is the point of wiring them) — but the id
    // contract this whole file is about must still hold: `quarantineId`, never the bare `id`.
    assert.ok(/quarantine\/\$\{[^}]*quarantineId\}\/release/.test(page),
      'the release call must read `quarantineId` off the row, never `id`');
    assert.ok(/quarantine\/\$\{[^}]*quarantineId\}\/dismiss/.test(page),
      'the dismiss call must read `quarantineId` off the row, never `id`');
    // §2.8's own rule survives the wiring: quarantine still carries no PLAIN approve affordance —
    // release is a separate, individually-audited override, never a one-click "trust this
    // address" toggle. The explainer text still says so.
    assert.ok(page.includes('quarantineNoApprove'),
      'the screen still states the no-plain-approve rule');
  });
});

// ---------------------------------------------------------------------------------------------
// RT3-03 fix, item 4's bulk form: `POST /api/inbound/quarantine/release` (no `:id` — a filter).
// Trust-safety's own negative case + innocent-traffic case for the NEW surface this round adds.
// ---------------------------------------------------------------------------------------------
describe('RT3-03 fix: bulk release refuses pre-verification (REWRITTEN in fix round 7A, ' +
  'RT4-01 rule 3 — superseding this describe block\'s original "eligible: 0" shape)', () => {
  let t: TestApp; let shop: TestTenant; let other: TestTenant;
  let session: Session; let otherSession: Session;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    // RT4-01 rule 3: bulk release now refuses OUTRIGHT while the interlock is off — the shape
    // this block used to test (the interlock-off "bring-up mistake" recovery via
    // would_have_been=pass) is exactly the hole that predicate was. Explicit, not the harness's
    // own default (`INBOUND_AUTHRESULTS_VERIFIED: 'true'`), because THIS block's whole point is
    // the pre-verification refusal.
    t = await createTestApp({ label: 'rt3-03-bulk-blocked', env: { INBOUND_AUTHRESULTS_VERIFIED: 'false' } });
    shop = await createTenant(t.db, 'shop');
    other = await createTenant(t.db, 'yeshiva');
    session = await signIn(t, shop);
    otherSession = await signIn(t, other);
  });
  after(async () => { await t?.drop(); });

  it('the pre-verification REFUSAL is tenant-blind: a caller with no rows of its own still gets ' +
     '409, and the other tenant\'s row is untouched either way — there is no longer an ' +
     'eligible-but-empty response for this route to return at all', async () => {
    // A quarantined message for the OTHER tenant — irrelevant to whether THIS call is blocked.
    await deliverInbound(t, {
      to: other.address('+subscribe'), from: 'reader@other-domain.example', body: 'הצטרפות',
      messageId: '<rt3-03-bulk-other@other-domain.example>', scenario: scenarios.dmarcFail(),
    });
    const res = await api<{ error?: string }>(
      t, session, 'POST', '/api/inbound/quarantine/release', { windowHours: 24 });
    assert.equal(res.status, 409);
    assert.equal(res.body.error, 'bulk_requires_verified_authresults');

    // Confirm from the OTHER tenant's own session that its row is still there, untouched.
    const otherScreen = await api<InboundScreen>(t, otherSession, 'GET', '/api/inbound');
    assert.equal(otherScreen.body.quarantine.length, 1,
      'the other tenant\'s quarantined message must be untouched by a bulk call it never made — '
      + 'RLS via ctx.tenant() decides this, never a filter the blocked route could get wrong');
  });

  it('CSRF-protected like every other state-changing POST (checked before the 409 body, ' +
     'so a missing header never even reaches the domain layer)', async () => {
    const res = await t.app.http.inject({
      method: 'POST', url: '/api/inbound/quarantine/release',
      headers: { cookie: session.cookie, 'content-type': 'application/json' },
      payload: '{}',
    });
    assert.equal(res.statusCode, 403, 'no CSRF header, no bulk release');
  });
});

describe('RT3-03 fix: bulk release once VERIFIED, re-predicated in fix round 7A for RT4-01 rule 3', () => {
  let t: TestApp; let shop: TestTenant;
  let session: Session;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    // The harness's own default (`INBOUND_AUTHRESULTS_VERIFIED: 'true'`) is exactly the
    // deployment state this block is about.
    t = await createTestApp({ label: 'rt3-03-bulk-verified' });
    shop = await createTenant(t.db, 'shop');
    session = await signIn(t, shop);
  });
  after(async () => { await t?.drop(); });

  it('only touches rows that are BOTH provider-sourced AND a genuine pass — a real DMARC ' +
     'failure (even one the provider itself, honestly, flagged) is never swept up by mistake ' +
     '(RT4-01 rule 3\'s rebuilt predicate)', async () => {
    // A REAL DMARC failure. The fake's default authMode is still 'field' here (the provider DID
    // stamp this message — it just honestly reported a fail), which is exactly why the
    // predicate needs BOTH conditions: `observed_authserv_id_source='provider_field'` alone is
    // NOT enough — a provider-sourced field can honestly report a fail too.
    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: 'spoof@bank.co.il', body: 'הצטרפות',
      messageId: '<rt3-03-bulk-realfail@attacker.example>', scenario: scenarios.dmarcFail(),
    });
    // A message that WOULD have satisfied the OLD would_have_been=pass predicate (the default
    // scenario, a complete matching-id field) — under `authresultsVerified=true` this simply
    // PASSES for real and is never quarantined at all, which is itself part of the point: the
    // old predicate's "eligible" set is provably empty once verified (`release.ts`'s own
    // module-level amendment). It is delivered here only to prove it never reaches quarantine.
    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: 'chaya@gmail.com', body: 'הצטרפות',
      messageId: '<rt3-03-bulk-wouldpass@gmail.com>',
    });
    // A genuinely PROVIDER-sourced field (matched authserv-id) that still quarantines for a REAL
    // structural reason (domain misalignment, so the stored `dmarc` genuinely reads `pass`) —
    // the shape bulk release now exists to recover.
    await deliverMisaligned(t, {
      to: shop.address('+subscribe'), from: 'devora@bank.co.il', body: 'הצטרפות',
      messageId: '<rt3-03-bulk-misaligned@bank.co.il>',
    }, 'bank.co.il', 'evil.example');

    const preScreen = await api<InboundScreen>(t, session, 'GET', '/api/inbound');
    assert.ok(!preScreen.body.quarantine.some((r) => r.fromAddress === 'chaya@gmail.com'),
      'setup check: the genuinely-verifiable message never quarantined at all once verified');

    const res = await api<{ eligible: number; rows: { quarantineId: string; outcome: { kind: string } }[] }>(
      t, session, 'POST', '/api/inbound/quarantine/release', { windowHours: 24 });
    assert.equal(res.status, 200);
    assert.equal(res.body.eligible, 1,
      'only the provider-sourced, GENUINELY-PASSING-but-misaligned row is eligible — not the '
      + 'provider-sourced FAIL, which is real evidence of a real problem');
    assert.equal(res.body.rows.length, 1);
    assert.equal(res.body.rows[0]!.outcome.kind, 'released');

    const screen = await api<InboundScreen>(t, session, 'GET', '/api/inbound');
    assert.ok(screen.body.quarantine.some((r) => r.fromAddress === 'spoof@bank.co.il'),
      'the real dmarc=fail message must still be quarantined — bulk release never touches it');

    // RT4-01 rule 1: even the ONE row that WAS eligible and released does not activate — it is
    // PENDING, confirmation-required, exactly like a single release of the same row would be.
    const subs = await subscribers(t.db, shop.id);
    const released = subs.find((s) => s.email === 'devora@bank.co.il');
    assert.ok(released, 'the eligible message was actually released');
    assert.equal(released!.status, 'PENDING', 'rule 1: bulk release does not activate either');
    assert.ok(!subs.some((s) => s.email === 'spoof@bank.co.il'), 'the real forgery was never released');
  });
});
