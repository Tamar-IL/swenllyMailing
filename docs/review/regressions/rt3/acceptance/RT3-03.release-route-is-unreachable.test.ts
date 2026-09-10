/**
 * RT3-03 (AI Red Team, pass 3) — **the quarantine-release path cannot be invoked from the only
 * surface that lists quarantined messages. "Implemented is not wired" (CLAUDE.md §3).**
 *
 * S-3 (`docs/review/25-critic.md`) was Fatal-adjacent precisely because *"there is **no route or
 * job that releases a quarantined message**"* — a single wrong `MAILGUN_INBOUND_AUTHSERV_ID`
 * silently drops 100% of inbound mail with no recovery. The perfection round answered it with
 * `POST /api/inbound/quarantine/:id/release|dismiss`, and `docs/progress.md` records S-3 closed.
 *
 * Two independent breaks sit between that route and an operator:
 *
 *   1. **THE ID IS THE WRONG ID.** `GET /api/inbound`'s `quarantine[]` rows come from
 *      `listQuarantine` (`domain/dashboard/inbound.ts`), whose SELECT is `SELECT m.id, ...
 *      FROM inbound_quarantine q JOIN inbound_messages m ON m.id = q.inbound_message_id` — the
 *      row's `id` is `inbound_messages.id`. Both release and dismiss resolve their `:id` through
 *      `findQuarantineById`, which is `SELECT ... FROM inbound_quarantine WHERE id = $1`, i.e.
 *      `inbound_quarantine.id`. The two are different UUIDs from different tables. A client that
 *      does the obvious thing — take the id off the row it is displaying and POST it — gets 404
 *      for every single row, forever.
 *
 *   2. **NOTHING CALLS IT.** `apps/web/src/pages/Inbound.tsx` still renders the quarantine tab
 *      with no release/dismiss affordance at all and prints `quarantineNoApprove` ("no approve
 *      action. None.") as its explainer. There is no client for these routes.
 *
 * WHY EVERY EXISTING GATE STAYED GREEN — this is the CLAUDE.md §3 "a gate that has never been
 * observed to fail has not been tested" case, twice over:
 *   - `AC-D2.tenant-isolation.test.ts`'s sweep drives these routes from `seedQuarantine`, which
 *     returns `inbound_quarantine.id` straight out of its own INSERT. It never goes through
 *     `GET /api/inbound`, so it cannot see the mismatch.
 *   - The release tests construct their id the same way.
 * Neither gate ever exercised the one path a real operator has.
 *
 * SEVERITY: HIGH against the product claim (S-3 is recorded as closed and is not — the same
 * shape as the critic's own C-1 finding), MEDIUM as a security matter: the failure direction is
 * "the recovery path does not work", not "an attacker gains something".
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { scenarios } from '../../src/adapters/fakes/scenarios.ts';

type InboundScreen = { quarantine: { id: string; reason: string }[] };

describe('RT3-03: the release/dismiss routes cannot be reached from the quarantine screen', () => {
  let t: TestApp; let shop: TestTenant; let session: Session;
  let listedId: string; let realQuarantineId: string;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    t = await createTestApp({ label: 'rt3-03-unwired' });
    shop = await createTenant(t.db, 'shop');
    session = await signIn(t, shop);

    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: 'nobody@bank.co.il', body: 'הצטרפות',
      messageId: '<rt3-03@attacker.example>', scenario: scenarios.dmarcFail(),
    });

    const screen = await api<InboundScreen>(t, session, 'GET', '/api/inbound');
    assert.equal(screen.status, 200);
    assert.equal(screen.body.quarantine.length, 1, 'the message quarantined and is listed (AC-I2)');
    listedId = screen.body.quarantine[0]!.id;

    realQuarantineId = await t.db.withSystem(async (tx) => (await tx.query<{ id: string }>(
      `SELECT id FROM inbound_quarantine ORDER BY created_at DESC LIMIT 1`)).rows[0]!.id);
  });
  after(async () => { await t?.drop(); });

  it('the id the screen hands out is the inbound-message id, not the quarantine id', () => {
    assert.notEqual(listedId, realQuarantineId,
      'VULNERABLE (wiring): `GET /api/inbound`\'s quarantine rows carry `inbound_messages.id`, '
      + 'while `/quarantine/:id/release` resolves `inbound_quarantine.id`');
  });

  it('POSTing the id the screen shows to /release is a 404 — for every row, always', async () => {
    const res = await api(t, session, 'POST', `/api/inbound/quarantine/${listedId}/release`);
    assert.equal(res.status, 404,
      'the only id an operator can obtain from the API is refused by the route built for it');
  });

  it('POSTing the id the screen shows to /dismiss is a 404 too', async () => {
    const res = await api(t, session, 'POST', `/api/inbound/quarantine/${listedId}/dismiss`);
    assert.equal(res.status, 404);
  });

  it('the route DOES work with the id no client can obtain — which is what every existing gate asserts', async () => {
    const res = await api<{ kind: string }>(
      t, session, 'POST', `/api/inbound/quarantine/${realQuarantineId}/dismiss`);
    assert.equal(res.status, 200);
    assert.equal(res.body.kind, 'dismissed');
  });

  it('and no client exists: the quarantine screen still renders "no approve action. None."', () => {
    const page = readFileSync(
      new URL('../../../web/src/pages/Inbound.tsx', import.meta.url), 'utf8');
    assert.ok(!/quarantine\/[^'"`]*\/(release|dismiss)/.test(page),
      'FIX CONTRACT: no call to either route exists in the Inbound screen');
    assert.ok(page.includes('quarantineNoApprove'),
      'and the screen still tells the owner there is no such action');
  });
});
