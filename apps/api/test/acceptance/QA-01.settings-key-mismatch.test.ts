/**
 * QA-01 — the REAL `PATCH /api/settings` endpoint (what the owner's browser actually calls,
 * per UX §2.9 A) writes a tenant's sender-identity line under a DIFFERENT jsonb key than the one
 * the send gate (AC-B4/AC-B6, `filterLint.ts` rule L-10) and the real broadcast footer renderer
 * (`domain/broadcast/compose.ts`'s `footerFor`, `domain/broadcast/send.ts`) read at send time:
 *
 *   apps/api/src/domain/dashboard/settings.ts   PATCH /api/settings writes  `senderIdentityLine`
 *   apps/api/src/domain/tenant/settings.ts      the send gate/footer reads  `sender_identification`
 *
 * (Same disjoint-key defect for `commercialLabel` vs `advertising_label` and `unsubscribeIntro`
 * vs `unsubscribe_extra_text` — this test focuses on `senderIdentityLine`, the one with NO
 * default, so the failure is not silently masked.)
 *
 * EVERY existing AC-B4/AC-B6/AC-D1/... acceptance test configures the tenant via
 * `test/helpers/broadcast.ts`'s `configureSender`, which writes `sender_identification` (the
 * snake_case key) DIRECTLY over raw SQL — never through `PATCH /api/settings`. That fixture is
 * why 807/807 tests are green while the real dashboard flow (Settings screen -> save -> compose
 * a broadcast) is completely blocked for every real tenant: the Settings screen itself reports
 * success (`GET /api/settings` echoes `senderIdentityLine` straight back, because ITS read path
 * and write path agree with each other) while the send gate refuses forever with "missing
 * sender_identification", because the two modules were never wired to the same key.
 *
 * This test drives ONLY the real HTTP surfaces a browser would use — `PATCH /api/settings` then
 * `POST /api/broadcasts/:id/lint` — exactly the way UX §2.9 A -> §2.4 describes the flow. It is
 * currently RED. The fix is a one-line key alignment between the two settings modules (either
 * make `tenant/settings.ts` read the camelCase keys `dashboard/settings.ts` writes, or vice
 * versa); this file does not fix it, per QA's mandate.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { subscribeAndConfirm } from '../helpers/broadcast.ts';

describe('QA-01: PATCH /api/settings must feed the AC-B6 send gate it appears to configure', () => {
  let t: TestApp;
  let shop: TestTenant;
  let session: Session;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'qa01' });
    shop = await createTenant(t.db, 'shop');
    session = await signIn(t, shop);
    await subscribeAndConfirm(t, shop, 'reader@shop.example', 'r1');
  });
  after(async () => { await t?.drop(); });

  it('an owner who sets their identity line in Settings can then pass the AC-B6 lint gate', async () => {
    // Step 1 — exactly what a browser does on UX §2.9 A: PATCH the identity line.
    const patch = await api(t, session, 'PATCH', '/api/settings', {
      senderIdentityLine: 'חנות אור בע"מ · 03-1234567',
    });
    assert.equal(patch.status, 200, 'the Settings screen must report success');

    // Step 2 — the Settings screen itself confirms the save (this half already works, and is
    // why the bug is invisible in the UI: the read and write paths inside dashboard/settings.ts
    // agree with EACH OTHER — they just don't agree with the module the send gate reads).
    const reread = await api<{ settings: { senderIdentityLine: string } }>(t, session, 'GET', '/api/settings');
    assert.equal(reread.body.settings.senderIdentityLine, 'חנות אור בע"מ · 03-1234567',
      'the settings screen echoes the saved value back');

    // Step 3 — compose a broadcast and run the SAME server-authoritative lint UX §2.4 pane C
    // runs. This is the assertion that is currently RED: AC-B6 / L-10 must not fire once the
    // owner has genuinely set their identification line through the real settings API.
    const draft = await api<{ id: string }>(t, session, 'POST', '/api/broadcasts', {
      subject: 'עדכון', bodyText: 'שלום, זהו עדכון קצר.',
    });
    assert.equal(draft.status, 200);

    const lint = await api<{
      sendable: boolean;
      blocking: { rule: string }[];
      labelling: { senderIdentification: boolean };
    }>(t, session, 'POST', `/api/broadcasts/${draft.body.id}/lint`);

    assert.equal(lint.body.labelling.senderIdentification, true,
      'BUG: the send gate still reports no sender identification, although PATCH /api/settings ' +
      'just reported success for exactly that field — dashboard/settings.ts writes ' +
      '`senderIdentityLine` but tenant/settings.ts\'s `broadcastSettings()` reads ' +
      '`sender_identification`; the two never see the same jsonb key.');
    assert.ok(!lint.body.blocking.some((f) => f.rule === 'L-10'),
      'BUG: L-10 (missing sender identification) blocks every real-world broadcast because the ' +
      'Settings API and the send gate read disjoint keys from `tenants.settings`.');
    assert.equal(lint.body.sendable, true);
  });
});
