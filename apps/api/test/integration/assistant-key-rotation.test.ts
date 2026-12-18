/**
 * FT-2 Phase 4: provider-id key rotation (doc 20 section 6.6). `safety_identifier` / `prompt_cache_key` are HMACs under the key id the
 * CONVERSATION recorded, so a rotation (add a key, make it current) changes nothing for a live conversation, gives new ones the new key,
 * and a key set that drops an id a live conversation records refuses the boot. Each rule was shown to fail once (see the report).
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp, connectSuperuser, createTestDatabase } from '../helpers/db.ts';
import { seedStorageAccount, seedTenant } from '../helpers/seed.ts';
import type { SeededTenant } from '../helpers/seed.ts';
import { manualClock } from '../../src/lib/clock.ts';
import { createFakeLlm } from '../../src/adapters/fakes/fakeLlm.ts';
import { createGateway } from '../../src/domain/assistant/gateway.ts';
import { runTurn } from '../../src/domain/assistant/loop.ts';
import { activeConversation, beginTurn } from '../../src/domain/assistant/service.ts';
import type { ServiceConfig } from '../../src/domain/assistant/service.ts';
import { assertProviderIdKeysCoverDatabase, missingProviderKeyIds } from '../../src/domain/assistant/keyring.ts';
import { ConfigError } from '../../src/lib/errors.ts';
import { DEFAULT_PRICE_TABLE } from '../../src/lib/assistantConfig.ts';

const K1 = Buffer.alloc(32, 1).toString('base64'); const K2 = Buffer.alloc(32, 2).toString('base64');
const base: ServiceConfig = { ownerMessageMaxChars: 2000, turnsPerHour: 30, turnDeadlineMs: 90_000, watchdogGraceMs: 30_000, setupFloorMicros: 15_000_000,
  model: 'gpt-6.2-sol', providerProject: 'proj', providerIdKeyId: 'k1', providerIdKeyIds: ['k1'] };
const rotated: ServiceConfig = { ...base, providerIdKeyId: 'k2', providerIdKeyIds: ['k1', 'k2'] };
const dropped: ServiceConfig = { ...base, providerIdKeyId: 'k2', providerIdKeyIds: ['k2'] };
const gwCfg = (keys: Record<string, string>, cur: string) => ({ model: 'gpt-6.2-sol', effort: 'low', maxOutputTokens: 25000, priceTable: DEFAULT_PRICE_TABLE, providerIdKeys: keys, providerIdCurrentKeyId: cur });

describe('assistant provider-id key rotation', () => {
  let ctx: Awaited<ReturnType<typeof createTestDatabase>>; let su: Awaited<ReturnType<typeof connectSuperuser>>;
  let t: SeededTenant; const clock = manualClock('2026-09-07T09:00:00.000Z');
  const conv = (cfg: ServiceConfig) => ctx.db.withTenant(t.id, (tx) => activeConversation(tx, clock, cfg, { tenantId: t.id, userId: t.userId }), t.userId);
  const rows = async () => (await su.query(`SELECT id, status::text AS status, provider_id_key_id AS k FROM assistant_conversations WHERE tenant_id = $1 ORDER BY created_at, (status = 'active'), id`, [t.id])).rows as { id: string; status: string; k: string }[];

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    ctx = await createTestDatabase('assistant_keys', clock); su = await connectSuperuser(ctx.database);
    t = await seedTenant(ctx.db, 'rot', await seedStorageAccount(ctx.db));
  });
  after(async () => { await su?.end().catch(() => {}); await ctx?.drop(); });

  it('a new conversation records the CURRENT key id', async () => {
    const id = await conv(base);
    assert.deepEqual((await rows()).map((r) => [r.id, r.k, r.status]), [[id, 'k1', 'active']]);
  });

  it('after a rotation the live conversation is KEPT with its recorded key (while that key is in the set)', async () => {
    const before = (await rows())[0]!.id;
    assert.equal(await conv(rotated), before);
    assert.deepEqual((await rows()).map((r) => [r.k, r.status]), [['k1', 'active']]);
  });

  it('a turn after the rotation still sends the ids of the RECORDED key, not the current one', async () => {
    const fake = createFakeLlm(); fake.script.push({ kind: 'text', text: 'שלום' });
    const gw = createGateway(fake, gwCfg({ k1: K1, k2: K2 }, 'k2'));
    const b = await ctx.db.withTenant(t.id, (tx) => beginTurn(tx, clock, rotated, { tenantId: t.id, userId: t.userId, displayName: 'Rot', plan: 'basic', text: 'היי', inSetupWindow: false, stageAddresses: async () => null }), t.userId);
    assert.equal(b.kind, 'turn'); if (b.kind !== 'turn') return;
    const deps = { db: ctx.db, clock, gateway: gw, cfg: { enabled: true, platformDailyBudgetMicros: 100_000_000, maxLlmCalls: 4, cancelPollMs: 20 },
      env: { clock, platformMailDomain: 'mail.example', linkAllowlist: [], attachmentMaxBytes: 1_000_000, reservedGroupWords: [] } };
    assert.equal(await runTurn(deps, { tenantId: t.id, conversationId: b.conversationId, turnId: b.turnId }), 'completed');
    const sent = fake.requests[0]! as unknown as { safety_identifier: string; prompt_cache_key: string };
    const under = (k: string, kid: string) => createGateway(createFakeLlm(), gwCfg({ [kid]: k }, kid)).providerIds(t.id, t.userId);
    assert.equal(sent.safety_identifier, under(K1, 'k1').safety_identifier); assert.equal(sent.prompt_cache_key, under(K1, 'k1').prompt_cache_key);
    assert.notEqual(sent.safety_identifier, under(K2, 'k2').safety_identifier, 'the current key is not used for an existing conversation');
  });

  it('the gateway refuses (never quietly substitutes) a recorded key id the configured set lacks', () => {
    const gw = createGateway(createFakeLlm(), gwCfg({ k2: K2 }, 'k2'));
    assert.throws(() => gw.providerIds(t.id, t.userId, 'k1'), /internal/);
    assert.doesNotThrow(() => gw.providerIds(t.id, t.userId, 'k2'));
  });

  it('boot check: a key set that drops the id a live conversation records is refused; a set that still has it passes', async () => {
    await assert.rejects(assertProviderIdKeysCoverDatabase(ctx.db, { k2: K2 }), (e: unknown) => e instanceof ConfigError && /ASSISTANT_PROVIDER_ID_KEYS no longer has key id\(s\) k1/.test(e.message));
    await assert.doesNotReject(assertProviderIdKeysCoverDatabase(ctx.db, { k1: K1, k2: K2 }));
  });

  it('if the recorded key is not in the set at runtime, the conversation is archived and a new one records the current key', async () => {
    const old = (await rows())[0]!.id;
    const fresh = await conv(dropped);
    assert.notEqual(fresh, old);
    assert.deepEqual((await rows()).map((r) => [r.k, r.status]), [['k1', 'archived'], ['k2', 'active']]);
  });

  it('boot check ignores archived conversations and the scripted provider\'s `fake` id', async () => {
    await assert.doesNotReject(assertProviderIdKeysCoverDatabase(ctx.db, { k2: K2 }));      // k1 is archived now
    await su.query(`UPDATE assistant_conversations SET provider_id_key_id = 'fake' WHERE tenant_id = $1 AND status = 'active'`, [t.id]);
    await assert.doesNotReject(assertProviderIdKeysCoverDatabase(ctx.db, { k2: K2 }));
    assert.deepEqual(missingProviderKeyIds({ k1: K1 }, ['k1', 'k9', 'fake', 'k9']), ['k9']);
  });
});
