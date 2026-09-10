/**
 * apps/api/test/integration/broadcast-scheduled-at.test.ts — H1
 * (`docs/design/13-orchestrator-decisions.md` Round 7): `GET /api/broadcasts/:id` (and the list)
 * must carry the persisted `scheduledAt`, so a page reload during the L9 60-second cancel window
 * does not lose the live countdown (before this, the value existed only as router state the
 * composer's own navigation happened to carry — see the file header this fix replaces in
 * `apps/web/src/pages/BroadcastReport.tsx`).
 *
 * Driven through the REAL HTTP routes (`GET /api/broadcasts`, `GET /api/broadcasts/:id`), not the
 * domain function directly, so this is also a regression test for the route wiring, not just the
 * SQL column.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import {
  composeBroadcast, configureSender, DEFAULT_BODY, subscribeAndConfirm, tenantRow,
} from '../helpers/broadcast.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { createDraft } from '../../src/domain/broadcast/compose.ts';

type BroadcastReportBody = { id: string; status: string; scheduledAt: string | null };
type BroadcastListBody = { rows: { id: string; scheduledAt: string | null }[] };

describe('H1: GET /api/broadcasts(/:id) carries the persisted scheduledAt', () => {
  let t: TestApp;
  let shop: TestTenant;
  let session: Session;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'h1sched' });
    shop = await createTenant(t.db, 'shop');
    await configureSender(t.db, shop.id);
    await subscribeAndConfirm(t, shop, 'reader@shop.example', 'r1');
    session = await signIn(t, shop);
  });
  after(async () => { await t?.drop(); });

  it('a fresh DRAFT (never scheduled) reports scheduledAt: null', async () => {
    const tenant = await tenantRow(t.db, shop.id);
    const draft = await t.db.withTenant(shop.id, (tx) => createDraft(tx, {
      tenant, subject: 'טיוטה', bodyText: DEFAULT_BODY, bodyHtml: null, isSelfTest: false,
    }));

    const res = await api<BroadcastReportBody>(t, session, 'GET', `/api/broadcasts/${draft.id}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.status, 'draft');
    assert.equal(res.body.scheduledAt, null, 'a never-scheduled draft must report scheduledAt: null');
  });

  it('a SCHEDULED broadcast reports the exact persisted scheduledAt, on both the report and the list', async () => {
    const { broadcast, sendAt } = await composeBroadcast(t, shop.id, {
      subject: 'מבצע קיץ', immediate: false, // real 60-second cancel window, not the self-test shortcut
    });

    const report = await api<BroadcastReportBody>(t, session, 'GET', `/api/broadcasts/${broadcast.id}`);
    assert.equal(report.status, 200);
    assert.equal(report.body.status, 'scheduled');
    assert.equal(report.body.scheduledAt, sendAt.toISOString(),
      'GET /api/broadcasts/:id must carry the SAME sendAt scheduleSend computed — this is the ' +
      'value a page reload during the cancel window now reads instead of losing it');

    const list = await api<BroadcastListBody>(t, session, 'GET', '/api/broadcasts');
    assert.equal(list.status, 200);
    const row = list.body.rows.find((r) => r.id === broadcast.id);
    assert.ok(row, 'the scheduled broadcast must appear in the list');
    assert.equal(row!.scheduledAt, sendAt.toISOString(), 'the LIST row must carry scheduledAt too (H1: "and the list if cheap")');
  });

  it('CANCELLING the broadcast leaves scheduledAt on the row (it is a historical fact, not cleared)', async () => {
    const { broadcast } = await composeBroadcast(t, shop.id, { subject: 'יבוטל', immediate: false });
    const cancel = await api(t, session, 'POST', `/api/broadcasts/${broadcast.id}/cancel`);
    assert.equal(cancel.status, 200);

    const report = await api<BroadcastReportBody>(t, session, 'GET', `/api/broadcasts/${broadcast.id}`);
    assert.equal(report.body.status, 'cancelled');
    assert.ok(report.body.scheduledAt, 'the column is not cleared on cancel — the client only reads it while status===scheduled');
  });
});
