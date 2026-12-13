/**
 * QA gate 76 (FT-2 Phase 3): reproduction of a defect found at b6ec851. The test asserts the CORRECT
 * behaviour, so it FAILS until the defect is fixed. It is not part of a green baseline.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { configureSender } from '../helpers/broadcast.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import { HOUR, mapEmailColumn, pasteBatch, readyBody } from '../helpers/imports.ts';

type Setup = { setup: { steps: { step: string; status: string }[] } };

describe('QA76 Phase 3 reproduction', () => {
  let t: TestApp; let clock: ManualClock; let shop: TestTenant; let s: Session;
  before(async () => {
    assert.ok(clusterIsUp());
    clock = manualClock('2026-12-13T09:00:00.000Z');
    t = await createTestApp({ label: 'qa76p3', clock });
    shop = await createTenant(t.db, 'shop');
    await configureSender(t.db, shop.id);
    s = await signIn(t, shop);
  });
  after(async () => { await t?.drop(); });

  it('ONE CLOCK: a held list past its 30 days is not "done" on the injected clock, even before the sweep has run', async () => {
    const staged = await pasteBatch(t, s, ['a1@lists.example']);
    const mapped = await mapEmailColumn(t, s, staged.id);
    assert.equal((await api(t, s, 'POST', `/api/imports/${staged.id}/ready`, readyBody(mapped))).status, 200);
    await clock.advance(31 * 24 * HOUR);           // no purge_import_rows has run: the row is still `ready`
    const again = await signIn(t, shop);
    const r = (await api<Setup>(t, again, 'GET', '/api/setup')).body.setup.steps[0]!;
    assert.notEqual(r.status, 'done', 'the list is past its deletion date (commit would answer 409) but the checklist still says done');
  });
});
