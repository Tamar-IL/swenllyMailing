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
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { subscribers } from '../helpers/assertAudit.ts';
import { scenarios } from '../../src/adapters/fakes/scenarios.ts';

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
describe('RT3-03 fix: bulk release (window + would_have_been=pass + optional sender domain)', () => {
  let t: TestApp; let shop: TestTenant; let other: TestTenant;
  let session: Session; let otherSession: Session;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    // Bulk release exists for the S-3/N-2 "bring-up mistake" shape: the interlock is OFF (the
    // shipped default), so even a message with a genuine, complete auth shape quarantines as
    // `authresults_unverified` — the diagnostic still classifies it `would_have_been: 'pass'`
    // (computed with the interlock forced on for the classification alone), and that classifier
    // is exactly what bulk release's filter reads. `helpers/app.ts`'s own test default
    // (`INBOUND_AUTHRESULTS_VERIFIED: 'true'`) would make a genuine message never quarantine at
    // all, so this describe block overrides it back to the production default.
    t = await createTestApp({ label: 'rt3-03-bulk', env: { INBOUND_AUTHRESULTS_VERIFIED: 'false' } });
    shop = await createTenant(t.db, 'shop');
    other = await createTenant(t.db, 'yeshiva');
    session = await signIn(t, shop);
    otherSession = await signIn(t, other);
  });
  after(async () => { await t?.drop(); });

  it('negative case: bulk release only ever touches the CALLER\'s own tenant, never the other one', async () => {
    // A quarantined, would-have-passed message for the OTHER tenant.
    await deliverInbound(t, {
      to: other.address('+subscribe'), from: 'reader@other-domain.example', body: 'הצטרפות',
      messageId: '<rt3-03-bulk-other@other-domain.example>', scenario: scenarios.dmarcAbsent(),
    });
    const res = await api<{ eligible: number; rows: unknown[]; capped: boolean }>(
      t, session, 'POST', '/api/inbound/quarantine/release', { windowHours: 24 });
    assert.equal(res.status, 200);
    assert.equal(res.body.eligible, 0,
      'the caller\'s own tenant has no eligible rows yet — the other tenant\'s row must not be '
      + 'visible to this call at all (RLS via ctx.tenant(), not a filter this route could get wrong)');

    // Confirm from the OTHER tenant's own session that its row is still there, untouched.
    const otherScreen = await api<InboundScreen>(t, otherSession, 'GET', '/api/inbound');
    assert.equal(otherScreen.body.quarantine.length, 1,
      'the other tenant\'s quarantined message must be untouched by a bulk call it never made');
  });

  it('innocent-traffic case: a bulk release only touches would_have_been=pass rows — a genuine ' +
     'DMARC failure sitting in the SAME window is never swept up by mistake', async () => {
    // A message that would NOT have passed even with the interlock on (a real DMARC failure) —
    // must never be released by a call whose whole point is "the interlock was wrong, not the gate".
    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: 'spoof@bank.co.il', body: 'הצטרפות',
      messageId: '<rt3-03-bulk-realfail@attacker.example>', scenario: scenarios.dmarcFail(),
    });
    // A message that WOULD have passed: the default scenario (a genuine, complete auth shape) —
    // with the interlock off (this describe block's own `before()`), it quarantines as
    // `authresults_unverified` but the diagnostic classifies it `would_have_been: 'pass'`.
    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: 'chaya@gmail.com', body: 'הצטרפות',
      messageId: '<rt3-03-bulk-wouldpass@gmail.com>',
    });

    const res = await api<{ eligible: number; rows: { quarantineId: string; outcome: { kind: string } }[] }>(
      t, session, 'POST', '/api/inbound/quarantine/release', { windowHours: 24 });
    assert.equal(res.status, 200);
    assert.equal(res.body.eligible, 1, 'only the would_have_been=pass row is eligible');
    assert.equal(res.body.rows.length, 1);
    assert.equal(res.body.rows[0]!.outcome.kind, 'released');

    // The genuine DMARC failure is still sitting in quarantine, exactly as it should be. (The
    // list shows every quarantine row regardless of disposition, so the released row is still in
    // this array too — the assertion is about the SPECIFIC unreleased row, not the array length.)
    const screen = await api<InboundScreen>(t, session, 'GET', '/api/inbound');
    // Note: with the interlock OFF, EVERY message quarantines as `authresults_unverified` first
    // (the interlock check runs before the dmarc check) — `reason` cannot distinguish the two
    // messages here; the identity of the untouched sender is what proves it.
    assert.ok(screen.body.quarantine.some((r) => r.fromAddress === 'spoof@bank.co.il'),
      'the real dmarc=fail message must still be quarantined — bulk release never touches it');

    const subs = (await subscribers(t.db, shop.id)).map((s) => s.email);
    assert.ok(subs.includes('chaya@gmail.com'), 'the eligible message was actually released');
    assert.ok(!subs.includes('spoof@bank.co.il'), 'the real forgery was never released');
  });

  it('CSRF-protected like every other state-changing POST', async () => {
    const res = await t.app.http.inject({
      method: 'POST', url: '/api/inbound/quarantine/release',
      headers: { cookie: session.cookie, 'content-type': 'application/json' },
      payload: '{}',
    });
    assert.equal(res.statusCode, 403, 'no CSRF header, no bulk release');
  });
});
