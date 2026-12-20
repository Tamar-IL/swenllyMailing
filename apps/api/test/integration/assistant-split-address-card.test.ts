/**
 * Critic 93 m-3: an address split over two owner messages is diverted, but the review card is staged from the NEW message alone, so
 * it would be empty while the reply said "the addresses are in the card above". The card and its reply need an address in the
 * message that is staged; otherwise the reply makes no card claim and nothing is staged.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp, connectSuperuser, createTestDatabase } from '../helpers/db.ts';
import { seedStorageAccount, seedTenant } from '../helpers/seed.ts';
import type { SeededTenant } from '../helpers/seed.ts';
import { manualClock } from '../../src/lib/clock.ts';
import { beginTurn } from '../../src/domain/assistant/service.ts';
import type { ServiceConfig } from '../../src/domain/assistant/service.ts';
import { PASTE_DIVERSION_REPLY, PHONE_OR_ID_DIVERSION_REPLY } from '../../src/domain/assistant/prompt/fixedReplies.ts';

const svcCfg: ServiceConfig = { ownerMessageMaxChars: 2000, turnsPerHour: 1000, turnDeadlineMs: 90_000, watchdogGraceMs: 30_000, setupFloorMicros: 15_000_000,
  model: 'gpt-6.2-sol', providerProject: 'proj', providerIdKeyId: 'k1' };

describe('m-3: no card is claimed for an address that is not in the staged text', () => {
  let ctx: Awaited<ReturnType<typeof createTestDatabase>>;
  let su: Awaited<ReturnType<typeof connectSuperuser>>;
  let clock: ReturnType<typeof manualClock>; let storage: string; let n = 0;
  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    clock = manualClock('2026-12-19T09:00:00.000Z');
    ctx = await createTestDatabase('splitcard', clock); su = await connectSuperuser(ctx.database); storage = await seedStorageAccount(ctx.db);
  });
  after(async () => { await su?.end().catch(() => {}); await ctx?.drop(); });

  const send = async (t: SeededTenant, text: string) => {
    const staged: string[] = [];
    const r = await ctx.db.withTenant(t.id, (tx) => beginTurn(tx, clock, svcCfg, { tenantId: t.id, userId: t.userId, displayName: 'Astro', plan: 'pro', text, inSetupWindow: false,
      stageAddresses: async (x) => { staged.push(x); return `00000000-0000-4000-8000-00000000000${staged.length}`; } }), t.userId);
    return { r, staged };
  };
  const finish = (conv: string) => su.query(`UPDATE assistant_turns SET status = 'completed', finished_at = now() WHERE conversation_id = $1 AND status = 'running'`, [conv]);
  const cards = (tenantId: string) => su.query(`SELECT 1 FROM assistant_messages WHERE tenant_id = $1 AND role = 'card'`, [tenantId]).then((x) => x.rowCount);

  it('an address split over two messages: diverted, nothing staged, no card, and the reply does not mention one', async () => {
    const t = await seedTenant(ctx.db, `splitcard${n++}`, storage);
    const first = await send(t, 'המייל שלו moshe@');
    assert.equal(first.r.kind, 'turn'); await finish(first.r.conversationId);
    const second = await send(t, 'gmail.com');
    assert.equal(second.r.kind, 'diverted');
    assert.deepEqual(second.staged, [], 'nothing is staged from the second half');
    assert.equal(await cards(t.id), 0);
    assert.equal(second.r.kind === 'diverted' && second.r.reply, PHONE_OR_ID_DIVERSION_REPLY);
    assert.doesNotMatch(PHONE_OR_ID_DIVERSION_REPLY, /בכרטיס/);
  });

  it('a whole address in the message: staged from that message, card shown, reply points to it', async () => {
    const t = await seedTenant(ctx.db, `splitcard${n++}`, storage);
    const one = await send(t, 'dana@lists.example\nmoshe@lists.example');
    assert.equal(one.r.kind, 'diverted');
    assert.equal(one.staged.length, 1);
    assert.equal(await cards(t.id), 1);
    assert.equal(one.r.kind === 'diverted' && one.r.reply, PASTE_DIVERSION_REPLY);
  });
});
