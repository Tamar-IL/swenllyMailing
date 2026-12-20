/**
 * P7 wiring: the assistant loop's `log` function reaches the app log through the REAL composition (createApp -> createAssistantRuntime).
 * It was left undefined, so `assistant.call_failed` and the other loop events went nowhere. A failing model call over the real route
 * must now leave a log line, and that line must carry no owner text and no recipient data (INV-AI-2).
 * Mutation (recorded in the phase report): drop `log: loopLog(o.logger)` from runtime.ts and this goes red.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { configureSender } from '../helpers/broadcast.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { manualClock } from '../../src/lib/clock.ts';
import type { FakeLlm } from '../../src/adapters/fakes/fakeLlm.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('FT-2 assistant: the loop log is wired to the app log', () => {
  let t: TestApp; let shop: TestTenant; let s: Session;
  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'ft2logwire', clock: manualClock('2026-09-07T09:00:00.000Z'), assistant: true, captureLogs: true });
    shop = await createTenant(t.db, 'logshop');
    await configureSender(t.db, shop.id);
    s = await signIn(t, shop);
  });
  after(async () => { await t?.drop(); });

  it('a failing model call produces assistant.call_failed in the app log, with no owner text in it (a message holding an address is diverted and never reaches the model, so the probe is plain text)', async () => {
    const SECRET_TEXT = 'ZQLOGPROBE';
    (t.app.ports.llm as FakeLlm).script.push({ kind: 'fail', code: 'rate_limited', retryable: false });
    const r = await api<{ turnId: string }>(t, s, 'POST', '/api/assistant/messages', { text: `שלום ${SECRET_TEXT}` });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    for (let i = 0; i < 400 && !t.logs.some((l) => l['msg'] === 'assistant.call_failed'); i++) await sleep(15);
    const line = t.logs.find((l) => l['msg'] === 'assistant.call_failed');
    assert.ok(line, `no assistant.call_failed line in ${JSON.stringify(t.logs.map((l) => l['msg']))}`);
    assert.equal(typeof line['code'], 'string');
    assert.ok(!JSON.stringify(t.logs).includes('ZQLOGPROBE'), 'owner text reached the log');
  });
});
