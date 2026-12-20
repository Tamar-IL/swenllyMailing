/**
 * Model routing, production composition (doc 20 section 15.7; lesson "implemented is not wired"): `ASSISTANT_MODELS_JSON` set in the
 * environment reaches a real model request through parseConfig -> createApp -> createAssistantRuntime -> the loop, over the real
 * HTTP route. A unit test of the gateway would pass with the runtime dropping the draft class; this one would not.
 * Mutation (recorded in doc 20 section 15.8): drop `draft: a.models.draft` from runtime.ts and the second request stays on the setup
 * model (red); drop `conversationModelKey` and the conversation's recorded model is the setup model alone (red).
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { configureSender } from '../helpers/broadcast.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { manualClock } from '../../src/lib/clock.ts';
import type { FakeLlm } from '../../src/adapters/fakes/fakeLlm.ts';
import { connectSuperuser } from '../helpers/db.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MODELS = JSON.stringify({ setup: { model: 'gpt-6-luna', effort: 'low' }, draft: { model: 'gpt-6.1-terra', effort: 'medium' } });

describe('FT-2 model routing: ASSISTANT_MODELS_JSON reaches the model through the production composition', () => {
  let t: TestApp; let shop: TestTenant; let s: Session;
  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    // setup floor: the dearest configured model here is Terra; the default floor ($15) covers it.
    t = await createTestApp({ label: 'ft2routewire', clock: manualClock('2026-09-07T09:00:00.000Z'), assistant: true, env: { ASSISTANT_MODELS_JSON: MODELS } });
    shop = await createTenant(t.db, 'routeshop');
    await configureSender(t.db, shop.id);
    s = await signIn(t, shop);
  });
  after(async () => { await t?.drop(); });

  it('config -> runtime: the two classes, the conversation key and the gateway routes are the configured ones', () => {
    assert.equal(t.config.assistant.models.setup.model, 'gpt-6-luna'); assert.equal(t.config.assistant.models.draft.model, 'gpt-6.1-terra');
    assert.equal(t.app.assistant.service.model, 'gpt-6-luna+gpt-6.1-terra');
    assert.deepEqual(t.app.assistant.loop.gateway.routes.draft, { model: 'gpt-6.1-terra', effort: 'medium' });
    assert.equal(t.app.assistant.loop.gateway.routed, true);
  });

  it('a real POST: the first request goes to the setup model, a drafting call is discarded, and the re-send goes to the draft model with its effort', async () => {
    const fake = t.app.ports.llm as FakeLlm;
    fake.requests.length = 0;
    fake.script.push({ kind: 'tool', name: 'create_draft', args: { subject: 'מבצע', body: 'שלום, יש מבצע השבוע בחנות.', from_template_id: null } },
      { kind: 'tool', name: 'create_draft', args: { subject: 'מבצע', body: 'שלום, יש מבצע השבוע בחנות.', from_template_id: null } }, { kind: 'text', text: 'הטיוטה מוכנה בכרטיס.' });
    const r = await api<{ turnId: string }>(t, s, 'POST', '/api/assistant/messages', { text: 'תכין לי טיוטה על המבצע' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    for (let i = 0; i < 400 && fake.requests.length < 3; i++) await sleep(15);
    assert.deepEqual(fake.requests.map((q) => [q.model, q.reasoning.effort]), [['gpt-6-luna', 'low'], ['gpt-6.1-terra', 'medium'], ['gpt-6.1-terra', 'medium']]);
    const su = await connectSuperuser(t.database);
    try {
      for (let i = 0; i < 200; i++) { const n = (await su.query(`SELECT 1 FROM assistant_usage WHERE tenant_id = $1`, [shop.id])).rowCount; if (n === 3) break; await sleep(15); }
      const rows = (await su.query<{ model: string }>(`SELECT model FROM assistant_usage WHERE tenant_id = $1 ORDER BY id`, [shop.id])).rows.map((x) => x.model);
      assert.deepEqual(rows, ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.1-terra']);
      const c = (await su.query<{ model: string; routed_class: string }>(`SELECT model, routed_class FROM assistant_conversations WHERE tenant_id = $1`, [shop.id])).rows[0]!;
      assert.deepEqual(c, { model: 'gpt-6-luna+gpt-6.1-terra', routed_class: 'draft' });
    } finally { await su.end(); }
  });
});
