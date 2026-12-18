/**
 * FT-2 Phase 4, review 82 H-3 / QA 80 M-4, through the REAL routes: a pasted recipient list is diverted, and neither the stored rows nor
 * what `GET /api/assistant/conversation` returns to the owner's screen holds a recipient name (the old behaviour kept the text with only
 * the matched span replaced, so "דוד כהן, ⟦כתובת⟧" came back). Also the recovery path (82 M-4) over HTTP: a poisoned history is blocked
 * once, the screen starts clean with the fixed notice, and the next message works.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp, connectSuperuser } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { configureSender } from '../helpers/broadcast.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import type { FakeLlm } from '../../src/adapters/fakes/fakeLlm.ts';
import { CONVERSATION_RESTARTED_REPLY, PASTE_DIVERSION_REPLY } from '../../src/domain/assistant/prompt/index.ts';

type Turn = { turnId: string; diverted: boolean };
type TurnView = { status: string; code: string | null; reply: string | null };
type Convo = { messages: { seq: number; role: string; text?: string; diverted?: boolean; removedLines?: number }[]; runningTurnId: string | null };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('FT-2 assistant: diverted messages keep no recipient data; a tripwire block recovers', () => {
  let t: TestApp; let clock: ManualClock; let shop: TestTenant; let s: Session; let fake: FakeLlm; let su: Awaited<ReturnType<typeof connectSuperuser>>;
  const say = async (text: string): Promise<Turn> => {
    const r = await api<Turn>(t, s, 'POST', '/api/assistant/messages', { text });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body;
  };
  const settle = async (turnId: string): Promise<TurnView> => {
    for (let i = 0; i < 400; i++) {
      const r = await api<TurnView>(t, s, 'GET', `/api/assistant/turns/${turnId}`);
      if (r.body.status !== 'running') return r.body;
      await sleep(15);
    }
    throw new Error('still running');
  };
  const convo = async (): Promise<Convo> => (await api<Convo>(t, s, 'GET', '/api/assistant/conversation')).body;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    clock = manualClock('2026-09-07T09:00:00.000Z');
    t = await createTestApp({ label: 'ft2priv', clock, assistant: true, captureLogs: true });
    su = await connectSuperuser(t.database);
    fake = t.app.ports.llm as FakeLlm;
    shop = await createTenant(t.db, 'privshop');
    await configureSender(t.db, shop.id);
    s = await signIn(t, shop);
  });
  after(async () => { await su?.end().catch(() => {}); await t?.drop(); });

  it('H-3: name+address, name+TAB+phone, name+TAB+phone+TAB+address, and a bare name line next to an address line: no name in any assistant_* row or in GET /conversation', async () => {
    const NAMES = ['ZQDAVIDCOHEN', 'ZQSARALEVY', 'ZQCHAIMFRIED', 'ZQYAAKOVGOLD'];
    const pastes = [
      `${NAMES[0]}, dudu.cohen@seeded-recipient.example`,
      `${NAMES[1]}\t0521234567`,
      `${NAMES[2]}\t0541234567\t1x@y.co`,
      `${NAMES[3]}\nyaakov.g@seeded-recipient.example`,
    ];
    const calls = fake.requests.length;
    for (const p of pastes) {
      const turn = await say(`תוסיף אותם:\n${p}`);
      assert.equal(turn.diverted, true, p);
      const v = await settle(turn.turnId);
      assert.equal(v.status, 'completed');
      assert.ok(v.reply === PASTE_DIVERSION_REPLY || (v.reply ?? '').length > 0);
    }
    assert.equal(fake.requests.length, calls, 'zero model calls');
    const c = await convo();
    const wire = JSON.stringify(c);
    for (const n of NAMES) assert.ok(!wire.includes(n), `GET /conversation returned ${n}`);
    assert.ok(!wire.includes('seeded-recipient') && !wire.includes('0521234567') && !wire.includes('1x@y.co'));
    const owners = c.messages.filter((m) => m.role === 'owner');
    assert.equal(owners.length, pastes.length);
    for (const o of owners) assert.deepEqual([o.text, o.diverted, (o.removedLines ?? 0) >= 2], ['', true, true]);
    const rows = (await su.query<{ t: string }>(
      `SELECT row_to_json(x)::text AS t FROM assistant_messages x WHERE tenant_id = $1 UNION ALL SELECT row_to_json(x)::text FROM assistant_turns x WHERE tenant_id = $1
       UNION ALL SELECT row_to_json(x)::text FROM assistant_turn_events x WHERE tenant_id = $1 UNION ALL SELECT row_to_json(x)::text FROM assistant_conversations x WHERE tenant_id = $1
       UNION ALL SELECT row_to_json(x)::text FROM assistant_usage x WHERE tenant_id = $1`, [shop.id])).rows.map((r) => r.t).join('\n');
    for (const n of NAMES) assert.ok(!rows.includes(n), `${n} persisted in an assistant_* row`);
    assert.ok(!JSON.stringify(t.logs).includes(NAMES[0]!));
  });

  it('M-4: a poisoned history is blocked once, the screen starts clean with the fixed notice, and the owner\'s next message gets an answer', async () => {
    fake.script.length = 0; fake.script.push({ kind: 'text', text: 'שלום, איך אפשר לעזור?' });
    const first = await say('שלום'); await settle(first.turnId);
    const conv = (await su.query<{ id: string }>(`SELECT id FROM assistant_conversations WHERE tenant_id = $1 AND status = 'active'`, [shop.id])).rows[0]!.id;
    await su.query(`INSERT INTO assistant_messages (tenant_id, conversation_id, seq, role, content, created_at)
      VALUES ($1,$2,(SELECT max(seq)+1 FROM assistant_messages WHERE conversation_id = $2),'tool_result',$3::jsonb, now())`,
      [shop.id, conv, JSON.stringify({ call_id: 'call_poison', output: JSON.stringify({ ok: true, name: '052-9876543' }) })]);
    const calls = fake.requests.length;
    const blocked = await say('ועכשיו?');
    const v = await settle(blocked.turnId);
    assert.deepEqual([v.status, v.code, v.reply], ['failed', 'egress_blocked', CONVERSATION_RESTARTED_REPLY]);
    assert.equal(fake.requests.length, calls, 'nothing left the building');
    assert.deepEqual((await convo()).messages, [], 'the owner\'s screen starts clean');
    fake.script.length = 0; fake.script.push({ kind: 'text', text: 'כאן, מוכנים.' });
    const next = await say('נתחיל מחדש');
    const v2 = await settle(next.turnId);
    assert.deepEqual([v2.status, v2.reply], ['completed', 'כאן, מוכנים.']);
    assert.ok(!JSON.stringify(fake.requests.at(-1)).includes('9876543'));
  });
});
