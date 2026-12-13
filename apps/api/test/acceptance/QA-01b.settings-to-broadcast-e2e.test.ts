/**
 * QA-01b — the backend-engineer's own follow-on to QA-01 (`docs/review/24-qa.md` §1), required by
 * the fix mandate rather than by QA itself: QA-01's own test proves the settings key alignment up
 * to the lint gate; this file drives the WHOLE real path one step further, all the way to a
 * scheduled broadcast actually leaving through the fake ESP, so the fix is proven at the one
 * level a settings-key bug can still hide at — "lint says sendable" is not the same claim as "a
 * real message went out with the owner's real settings in it".
 *
 * Every step is the real HTTP surface a browser and the worker use, not a domain-function shortcut:
 *   1. a seeded owner logs in through the real session route;
 *   2. `PATCH /api/settings` sets the three AC-B6 fields;
 *   3. `POST /api/broadcasts` drafts, `POST /api/broadcasts/:id/lint` checks, and
 *      `POST /api/broadcasts/:id/schedule` schedules — all through the dashboard API, never
 *      `test/helpers/broadcast.ts`'s `configureSender`/`composeBroadcast` shortcuts;
 *   4. the worker drains the real `send_broadcast` job;
 *   5. the fake ESP's captured message is inspected for exactly the three configured values.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { subscribeAndConfirm } from '../helpers/broadcast.ts';
import { ADVERTISING_LABEL } from '../../src/domain/broadcast/filterLint.ts';

const SENDER_IDENTITY_LINE = 'חנות אור בע"מ · 03-1234567';
const UNSUBSCRIBE_INTRO = 'שאלות? פשוט השיבו להודעה זו.';

describe('QA-01b: PATCH /api/settings -> draft -> lint -> schedule -> a real message carrying it', () => {
  let t: TestApp;
  let shop: TestTenant;
  let session: Session;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'qa01b' });
    shop = await createTenant(t.db, 'shop');
    session = await signIn(t, shop);
    await subscribeAndConfirm(t, shop, 'reader@shop.example', 'r1');
  });
  after(async () => { await t?.drop(); });

  it('the full real path: Settings -> draft -> lint -> schedule -> the ESP holds the configured footer', async () => {
    // Step 1 — exactly what the Settings screen (UX §2.9 A/C) sends.
    const patch = await api(t, session, 'PATCH', '/api/settings', {
      senderIdentityLine: SENDER_IDENTITY_LINE,
      commercialLabel: true,
      unsubscribeIntro: UNSUBSCRIBE_INTRO,
    });
    assert.equal(patch.status, 200);

    // Step 2 — draft, through the real composer endpoint.
    const draft = await api<{ id: string; contentDigest: string }>(t, session, 'POST', '/api/broadcasts', {
      subject: 'מבצע קיץ', bodyText: 'שלום, יש לנו מבצע קיץ השבוע בחנות.',
    });
    assert.equal(draft.status, 200);
    const broadcastId = draft.body.id;

    // Step 3 — the server-authoritative lint, exactly as UX §2.4 pane C calls it.
    const lint = await api<{ sendable: boolean; blocking: { rule: string }[] }>(
      t, session, 'POST', `/api/broadcasts/${broadcastId}/lint`);
    assert.equal(lint.body.sendable, true,
      `lint refused with ${JSON.stringify(lint.body.blocking)} — the settings PATCH did not reach the send gate`);

    // Step 4 — schedule immediately (skip the 60s cancel window; not what this test is about).
    const schedule = await api<{ ok: boolean; reason?: string }>(
      t, session, 'POST', `/api/broadcasts/${broadcastId}/schedule`, { immediate: true, contentDigest: draft.body.contentDigest });
    assert.equal(schedule.status, 200);
    assert.equal(schedule.body.ok, true, `schedule refused: ${schedule.body.reason}`);

    // Step 5 — the worker actually sends it.
    await t.app.worker.drain();

    const message = t.outbound.to('reader@shop.example').find((m) => m.subject.includes('מבצע קיץ'));
    assert.ok(message, 'the fake ESP must hold the sent broadcast');

    // The three AC-B6 fields, as configured through the REAL settings API — not a raw-SQL fixture.
    assert.ok(message!.subject.startsWith(ADVERTISING_LABEL), 'commercialLabel must prefix the subject');
    assert.match(message!.textBody, new RegExp(SENDER_IDENTITY_LINE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
      'senderIdentityLine must appear in the footer');
    assert.match(message!.textBody, new RegExp(UNSUBSCRIBE_INTRO.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
      'unsubscribeIntro must appear in the footer');
  });
});
