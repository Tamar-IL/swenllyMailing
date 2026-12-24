/**
 * FT-2 Phase 6 (QA 88) — AI-7's two end-to-end clauses that no earlier test states as such:
 *   (a) "Empty account -> test email received in under 10 minutes": a brand-new tenant (no sender settings configured, no subscribers,
 *       no drafts) asks the assistant for a test; the mail reaches the owner's own address, and only that address, within 10 minutes
 *       on the injected clock. Both test shapes: the neutral test, and a test of a draft the assistant just made.
 *   (b) "The product works fully with the assistant off": with the owner's off-switch, the operator's per-tenant switch and the platform
 *       kill switch each on in turn, the owner's manual setup still goes end to end through the real routes (save a group, save a
 *       template, stage and ready a list, the checklist), while every assistant route refuses with its closed code and the model is
 *       never called. Each switch is shown to matter: the assistant works before it and after it is flipped back.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp, connectSuperuser } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { configureSender } from '../helpers/broadcast.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { mapEmailColumn, pasteBatch, readyBody } from '../helpers/imports.ts';
import type { BatchView } from '../helpers/imports.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import type { FakeLlm, FakeStep } from '../../src/adapters/fakes/fakeLlm.ts';

type TurnView = { status: string; code: string | null; events: { effect: string | null; refId: string | null }[] };
const TEN_MIN = 10 * 60_000;

describe('AI-7: an empty account gets its test email in under 10 minutes; the product works with the assistant off', () => {
  let t: TestApp; let clock: ManualClock; let shop: TestTenant; let s: Session; let fake: FakeLlm; let su: Awaited<ReturnType<typeof connectSuperuser>>;
  const settle = async (turnId: string): Promise<TurnView> => {
    for (let i = 0; i < 400; i++) {
      const v = await api<TurnView>(t, s, 'GET', `/api/assistant/turns/${turnId}`);
      if (v.body.status !== 'running') return v.body;
      await new Promise((x) => setTimeout(x, 15));
    }
    throw new Error('turn still running');
  };
  const say = async (text: string, ...steps: FakeStep[]): Promise<TurnView> => {
    fake.script.length = 0; fake.script.push(...steps);
    const r = await api<{ turnId: string }>(t, s, 'POST', '/api/assistant/messages', { text });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return settle(r.body.turnId);
  };

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    clock = manualClock('2026-12-19T09:00:00.000Z');
    t = await createTestApp({ label: 'ft2ai7', clock, assistant: true });
    su = await connectSuperuser(t.database);
    fake = t.app.ports.llm as FakeLlm;
    shop = await createTenant(t.db, 'ai7shop');       // NO configureSender: this is the empty account
    s = await signIn(t, shop);
  });
  after(async () => { await su?.end().catch(() => {}); await t?.drop(); });

  it('(a) empty account, neutral test: the mail reaches the owner, only the owner, inside 10 minutes of the request', async () => {
    assert.equal((await su.query(`SELECT count(*)::int AS n FROM subscribers WHERE tenant_id = $1`, [shop.id])).rows[0].n, 0);
    const asked = clock.now().getTime();
    const v = await say('תשלח לי מייל ניסיון', { kind: 'tool', name: 'send_test_to_owner', args: { source: 'neutral', id: null } }, { kind: 'text', text: 'ביקשתי לשלוח מייל ניסיון.' });
    assert.deepEqual([v.status, v.events.map((e) => e.effect)], ['completed', ['test_queued']]);
    const mailsBefore = t.outbound.sent.length;
    await t.app.worker.drain();
    const mails = t.outbound.sent.slice(mailsBefore);
    assert.equal(mails.length, 1, 'exactly one mail left');
    assert.equal(String(mails[0]!.to).toLowerCase(), shop.ownerEmail.toLowerCase(), 'to the owner\'s own address and nobody else');
    const row = (await su.query<{ sent_at: Date | null; failure_code: string | null }>(`SELECT sent_at, failure_code FROM test_sends WHERE id = $1`, [v.events[0]!.refId])).rows[0]!;
    assert.equal(row.failure_code, null);
    assert.ok(row.sent_at, 'the test send is recorded as sent');
    assert.ok(row.sent_at!.getTime() - asked < TEN_MIN, `sent ${(row.sent_at!.getTime() - asked) / 1000}s after the request`);
  });

  it('(a) empty account, a draft the assistant just made: also delivered inside 10 minutes, with the owner as the only recipient', async () => {
    const asked = clock.now().getTime();
    const mk = await say('תכין טיוטה', { kind: 'tool', name: 'create_draft', args: { subject: 'מבצע', body: 'שלום, יש מבצע השבוע בחנות. נשמח לראותכם.', from_template_id: null } }, { kind: 'text', text: 'הכנתי טיוטה.' });
    const draftId = mk.events.find((e) => e.effect === 'draft_created')!.refId!;
    const v = await say('ושלח לי בדיקה', { kind: 'tool', name: 'send_test_to_owner', args: { source: 'draft', id: draftId } }, { kind: 'text', text: 'ביקשתי.' });
    const before = t.outbound.sent.length;
    await t.app.worker.drain();
    const mails = t.outbound.sent.slice(before);
    assert.equal(mails.length, 1);
    assert.equal(String(mails[0]!.to).toLowerCase(), shop.ownerEmail.toLowerCase());
    const row = (await su.query<{ sent_at: Date | null }>(`SELECT sent_at FROM test_sends WHERE id = $1`, [v.events[0]!.refId])).rows[0]!;
    assert.ok(row.sent_at && row.sent_at.getTime() - asked < TEN_MIN);
    assert.equal((await su.query(`SELECT count(*)::int AS n FROM broadcast_recipients WHERE tenant_id = $1`, [shop.id])).rows[0].n, 0, 'a test is not a broadcast: no recipient rows');
  });

  /** One switch: flip it on, prove the assistant is refused with zero model calls and the manual path works; flip it off, prove the assistant is back. */
  const switches: { name: string; on: string; off: string; code: string; status: number }[] = [
    { name: 'the owner\'s off-switch', on: `UPDATE tenants SET assistant_owner_off_at = now() WHERE id = $1`, off: `UPDATE tenants SET assistant_owner_off_at = NULL WHERE id = $1`, code: 'owner_off', status: 403 },
    { name: 'the operator\'s per-tenant switch', on: `UPDATE tenants SET assistant_disabled_at = now() WHERE id = $1`, off: `UPDATE tenants SET assistant_disabled_at = NULL WHERE id = $1`, code: 'disabled', status: 503 },
    { name: 'the platform kill switch', on: `UPDATE platform_flags SET assistant_enabled = false`, off: `UPDATE platform_flags SET assistant_enabled = true`, code: 'disabled', status: 503 },
  ];
  for (const sw of switches) {
    it(`(b) ${sw.name}: the assistant is refused with ${sw.code}; the whole manual setup still works; flipping it back restores the assistant`, async () => {
      await configureSender(t.db, shop.id);     // the owner's own settings (sender line): a template cannot be saved without it, assistant or not
      const calls = fake.requests.length;
      await su.query(sw.on, sw.name.includes('platform') ? [] : [shop.id]);
      try {
        const r = await api<{ error: string }>(t, s, 'POST', '/api/assistant/messages', { text: 'שלום' });
        assert.deepEqual([r.status, r.body.error], [sw.status, sw.code]);
        const cfg = await api<{ available: boolean; ownerEnabled: boolean }>(t, s, 'GET', '/api/assistant/config');
        assert.equal(cfg.status, 200);
        assert.ok(cfg.body.available === false || cfg.body.ownerEnabled === false, 'config says the assistant is not available');
        const setup = await api<{ setup: { mode: string } }>(t, s, 'GET', '/api/setup');
        assert.equal(setup.body.setup.mode, 'manual', 'the effective mode follows the switch');
        // The manual path, end to end, with the owner's own routes.
        const tag = sw.code + sw.status + Math.random().toString(36).slice(2, 6);
        const g = await api<{ group: { id: string; contentDigest?: string } }>(t, s, 'POST', '/api/groups', { name: `קבוצה ${tag}` });
        assert.ok(g.status === 200 || g.status === 201, JSON.stringify(g.body));
        const tpl = await api<{ template: { id: string } }>(t, s, 'POST', '/api/templates', { name: `תבנית ${tag}`, subject: 'שלום', bodyText: 'שלום, זו תבנית קצרה לבדיקה.' });
        assert.ok(tpl.status === 200 || tpl.status === 201, JSON.stringify(tpl.body));
        const batch = await pasteBatch(t, s, [`manual-${tag}@ai7-recipient.example`]);
        const mapped = await mapEmailColumn(t, s, batch.id);
        const ready = await api<BatchView>(t, s, 'POST', `/api/imports/${batch.id}/ready`, readyBody(mapped));
        assert.equal(ready.status, 200, JSON.stringify(ready.body));
        const list = await api<{ setup: { steps: { step: string; status: string }[] } }>(t, s, 'GET', '/api/setup');
        assert.equal(list.body.setup.steps.find((x) => x.step === 'recipients')!.status, 'in_progress', 'saved, and nobody was asked yet');
        assert.equal(fake.requests.length, calls, 'the model was never called while the switch was on');
      } finally { await su.query(sw.off, sw.name.includes('platform') ? [] : [shop.id]); }
      const back = await say('שלום שוב', { kind: 'text', text: 'כאן.' });
      assert.deepEqual([back.status, back.code], ['completed', null], 'flipping the switch back restores the assistant (the control is not vacuous)');
    });
  }
});
