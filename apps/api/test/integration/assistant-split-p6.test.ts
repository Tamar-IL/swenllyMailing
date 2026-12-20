/**
 * FT-2 Phase 6, Trust and Safety (review 92): a contact detail split over owner messages. Each message is clean alone and the model reads
 * them together, so the gate also reads the tail of the earlier owner messages joined to the head of the new one. Real database.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { clusterIsUp, connectSuperuser, createTestDatabase } from '../helpers/db.ts';
import { seedStorageAccount, seedTenant } from '../helpers/seed.ts';
import type { SeededTenant } from '../helpers/seed.ts';
import { configureSender } from '../helpers/broadcast.ts';
import { manualClock } from '../../src/lib/clock.ts';
import { createFakeLlm } from '../../src/adapters/fakes/fakeLlm.ts';
import type { FakeLlm } from '../../src/adapters/fakes/fakeLlm.ts';
import { createGateway } from '../../src/domain/assistant/gateway.ts';
import { runInSavepoint, runTurn } from '../../src/domain/assistant/loop.ts';
import type { LoopDeps } from '../../src/domain/assistant/loop.ts';
import { beginTurn, readTurn, safeDisplayName } from '../../src/domain/assistant/service.ts';
import type { ServiceConfig } from '../../src/domain/assistant/service.ts';
import { TOOL_REGISTRY, runTool, runToolWith } from '../../src/domain/assistant/tools/registry.ts';
import type { ToolCtx, ToolDef } from '../../src/domain/assistant/tools/registry.ts';
import { detectPii } from '../../src/domain/assistant/piiDetect.ts';
import { CONVERSATION_RESTARTED_REPLY } from '../../src/domain/assistant/prompt/index.ts';
import { DEFAULT_PRICE_TABLE } from '../../src/lib/assistantConfig.ts';

const KEY = Buffer.alloc(32, 13).toString('base64');
const svcCfg: ServiceConfig = { ownerMessageMaxChars: 2000, turnsPerHour: 1000, turnDeadlineMs: 90_000, watchdogGraceMs: 30_000, setupFloorMicros: 15_000_000,
  model: 'gpt-6.2-sol', providerProject: 'proj', providerIdKeyId: 'k1' };
const no = async (): Promise<string | null> => null;
const BODY = 'שלום, מבצע השבוע בחנות. נשמח לראותכם.';
const CTRL = /[\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\u061C\uFEFF]/;

describe('assistant: split contact details across messages (review 92)', () => {
  let ctx: Awaited<ReturnType<typeof createTestDatabase>>;
  let su: Awaited<ReturnType<typeof connectSuperuser>>;
  let clock: ReturnType<typeof manualClock>; let storage: string; let fake: FakeLlm; let deps: LoopDeps;
  let n = 0;
  const tenant = async (): Promise<SeededTenant> => { const t = await seedTenant(ctx.db, `r3shop${n++}`, storage); await configureSender(ctx.db, t.id); return t; };
  const begin = (t: SeededTenant, text: string, displayName = 'Astro') => ctx.db.withTenant(t.id, (tx) =>
    beginTurn(tx, clock, svcCfg, { tenantId: t.id, userId: t.userId, displayName, plan: 'pro', text, inSetupWindow: false, stageAddresses: no }), t.userId);
  const ids = (t: SeededTenant, b: { conversationId: string; turnId: string }) => ({ tenantId: t.id, conversationId: b.conversationId, turnId: b.turnId });
  const tool = (t: SeededTenant, name: string, args: unknown, registry?: Readonly<Record<string, ToolDef>>) =>
    ctx.db.withAssistant(t.id, null, (tx) => (registry ? runToolWith(registry, { tx, tenantId: t.id, env: deps.env }, name, JSON.stringify(args)) : runTool({ tx, tenantId: t.id, env: deps.env }, name, JSON.stringify(args))));
  const told = (r: Awaited<ReturnType<typeof tool>>): any => (r.ok ? r.outcome.llm : { ok: false, error: r.code });
  const assistantRows = async (tenantId: string): Promise<string> => {
    const out: string[] = [];
    for (const table of ['assistant_conversations', 'assistant_messages', 'assistant_turns', 'assistant_turn_events', 'assistant_usage']) {
      out.push(...(await su.query<{ t: string }>(`SELECT row_to_json(x)::text AS t FROM ${table} x WHERE tenant_id = $1`, [tenantId])).rows.map((r) => r.t));
    }
    return out.join('\n');
  };

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    clock = manualClock('2026-09-07T09:00:00.000Z');
    ctx = await createTestDatabase('assistant_r3', clock);
    su = await connectSuperuser(ctx.database);
    storage = await seedStorageAccount(ctx.db);
    fake = createFakeLlm();
    deps = { db: ctx.db, clock,
      gateway: createGateway(fake, { model: 'gpt-6.2-sol', effort: 'low', maxOutputTokens: 25000, priceTable: DEFAULT_PRICE_TABLE, providerIdKeys: { k1: KEY }, providerIdCurrentKeyId: 'k1' }),
      cfg: { enabled: true, platformDailyBudgetMicros: 100_000_000, maxLlmCalls: 6, cancelPollMs: 20 },
      env: { clock, platformMailDomain: 'mail.example', linkAllowlist: [], attachmentMaxBytes: 1_000_000, reservedGroupWords: ['כולם'] } };
  });
  after(async () => { await su?.end().catch(() => {}); await ctx?.drop(); });

  const finish = (conv: string) => su.query(`UPDATE assistant_turns SET status = 'completed', finished_at = now() WHERE conversation_id = $1 AND status = 'running'`, [conv]);
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const SPLITS: [string, string[], string][] = [
    ['a phone in two parts', ['תתקשרו אליו 050'], '1234567 תודה'], ['a phone in three parts', ['המספר 05', '01234'], '567'], ['an address in two parts', ['המייל שלו moshe@'], 'gmail.com'],
    ['digits then spelled digits', ['המספר 0501'], 'two three four five six seven'],
  ];
  for (const [label, firsts, second] of SPLITS) {
    it(`${label}: the second message is diverted, the model is not called for it, and nothing of it is stored`, async () => {
      const t = await tenant();
      let conv = '';
      for (const first of firsts) {
        const a = await begin(t, first);
        assert.equal(a.kind, 'turn', 'each earlier part is clean on its own');
        conv = a.conversationId; await finish(conv);
      }
      const calls = fake.requests.length;
      const b = await begin(t, second);
      assert.equal(b.kind, 'diverted', `${firsts.join(' + ')} + ${second}`);
      assert.equal(fake.requests.length, calls);
      // The dump holds random ids (tenant_id, row ids). A short needle such as "567" matches a UUID by chance, so the ids are
      // stripped first: what is left is the stored text, numbers and JSON, and the check is deterministic A needle that can occur in an id must not be searched for in the raw dump.
      const dump = (await assistantRows(t.id)).replace(UUID, '').replace(/[0-9a-f]{12,}/gi, '');
      assert.ok(!dump.includes(second), 'the second part is not stored');
    });
  }
  it('two unrelated clean messages are not diverted, and a diverted message does not feed the next check', async () => {
    const t = await tenant();
    const a = await begin(t, 'שלום, כמה עולה חבילה? יש לי 120 לקוחות');
    assert.equal(a.kind, 'turn'); await finish(a.conversationId);
    const b = await begin(t, '30 מהם חדשים');
    assert.equal(b.kind, 'turn');
  });
});
