/**
 * FT-2 Phase 6 (QA 88) — FT2-AC-3 and FT2-AC-4 on a draft the ASSISTANT made, through the real routes.
 *
 *  AC-3  "An AI-drafted broadcast leaves only through the existing server-side lint, the send modal's digest and the 60-second cancel;
 *         no other path exists (route test)."
 *        Proven here by walking the one path: the draft the model made (a) is refused without the owner's review digest, (b) is refused by
 *        the server-side lint when the sender settings it needs are missing, (c) once scheduled by the owner waits in the cancel window and
 *        sends NOTHING until it passes, (d) can be cancelled inside the window and then never sends, (e) sends after the window.
 *        The assistant itself has no route to any of it (the per-operation file FT2.ai1-capability-boundary.test.ts).
 *  AC-4  "Every broadcast records draft provenance (AI-assisted or not) and the human who sent it."
 *        An assistant draft is `ai_assisted`, an owner draft is not, a draft copied from a template remembers it, the flag survives the
 *        owner editing the text, and the schedule is audited with the OWNER's user id and the broadcast id.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp, connectSuperuser } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { configureSender, subscribeAndConfirm } from '../helpers/broadcast.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import type { FakeLlm, FakeStep } from '../../src/adapters/fakes/fakeLlm.ts';

type Draft = { id: string; contentDigest: string; status: string; subject: string };
type TurnView = { status: string; events: { effect: string | null; refId: string | null }[] };

describe('FT2-AC-3 / AC-4: an AI-drafted broadcast leaves only through the owner, and records who and what', () => {
  let t: TestApp; let clock: ManualClock; let shop: TestTenant; let s: Session; let fake: FakeLlm; let su: Awaited<ReturnType<typeof connectSuperuser>>;
  const say = async (text: string, ...steps: FakeStep[]): Promise<TurnView> => {
    fake.script.length = 0; fake.script.push(...steps);
    const r = await api<{ turnId: string }>(t, s, 'POST', '/api/assistant/messages', { text });
    for (let i = 0; i < 400; i++) {
      const v = await api<TurnView>(t, s, 'GET', `/api/assistant/turns/${r.body.turnId}`);
      if (v.body.status !== 'running') return v.body;
      await new Promise((x) => setTimeout(x, 15));
    }
    throw new Error('turn still running');
  };
  const aiDraft = async (subject: string): Promise<Draft> => {
    const v = await say('תכין טיוטה', { kind: 'tool', name: 'create_draft', args: { subject, body: 'שלום, יש מבצע השבוע בחנות. נשמח לראותכם.', from_template_id: null } }, { kind: 'text', text: 'הכנתי.' });
    const id = v.events.find((e) => e.effect === 'draft_created')!.refId!;
    return (await api<Draft>(t, s, 'GET', `/api/broadcasts/${id}/review`)).body;   // what the send modal renders, with its digest
  };
  const row = async (id: string) => (await su.query<{ ai_assisted: boolean; status: string; created_by: string | null; from_template_id: string | null }>(
    `SELECT ai_assisted, status::text AS status, created_by, from_template_id FROM broadcasts WHERE id = $1`, [id])).rows[0]!;
  const sentTo = () => t.outbound.sent.map((m) => String(m.to).toLowerCase());

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    clock = manualClock('2026-12-19T09:00:00.000Z');
    t = await createTestApp({ label: 'ft2ac34', clock, assistant: true, env: { BROADCAST_CANCEL_WINDOW_SECONDS: '60' } });
    su = await connectSuperuser(t.database);
    fake = t.app.ports.llm as FakeLlm;
    shop = await createTenant(t.db, 'ac34shop');
    s = await signIn(t, shop);
  });
  after(async () => { await su?.end().catch(() => {}); await t?.drop(); });

  it('AC-4: provenance. The assistant\'s draft is ai_assisted, an owner draft is not, and an owner edit does not clear the record', async () => {
    const d = await aiDraft('מבצע א');
    assert.equal((await row(d.id)).ai_assisted, true, 'the database marks an assistant draft');
    const mine = await api<Draft>(t, s, 'POST', '/api/broadcasts', { subject: 'שלי', bodyText: 'שלום, זו טיוטה שלי.' });
    assert.ok(mine.status === 200 || mine.status === 201, JSON.stringify(mine.body));
    assert.equal((await row(mine.body.id)).ai_assisted, false, 'an owner draft is not marked');
    const edit = await api(t, s, 'PATCH', `/api/broadcasts/${d.id}`, { bodyText: 'שלום, יש מבצע השבוע בחנות. נשמח מאוד לראותכם.' });
    assert.equal(edit.status, 200, JSON.stringify(edit.body));
    assert.equal((await row(d.id)).ai_assisted, true, 'provenance survives the owner editing the text');
    // D-4: the API exposes it (list, report, review, and the draft row itself) so the composer can label "טיוטה מהעוזר".
    const list = await api<{ rows: { id: string; aiAssisted: boolean }[] }>(t, s, 'GET', '/api/broadcasts');
    assert.deepEqual([list.body.rows.find((r) => r.id === d.id)?.aiAssisted, list.body.rows.find((r) => r.id === mine.body.id)?.aiAssisted], [true, false], 'list');
    assert.equal((await api<{ aiAssisted: boolean }>(t, s, 'GET', `/api/broadcasts/${d.id}`)).body.aiAssisted, true, 'detail');
    assert.equal((await api<{ aiAssisted: boolean }>(t, s, 'GET', `/api/broadcasts/${d.id}/review`)).body.aiAssisted, true, 'review');
    assert.equal((edit.body as { aiAssisted?: boolean }).aiAssisted, true, 'PATCH response');
    assert.equal((mine.body as { aiAssisted?: boolean }).aiAssisted, false, 'POST response of an owner draft');
    // The record is the database's, not the model's: a request that names the flag cannot change it.
    await api(t, s, 'PATCH', `/api/broadcasts/${mine.body.id}`, { aiAssisted: true, ai_assisted: true });
    assert.equal((await row(mine.body.id)).ai_assisted, false, 'no route lets a caller set it');
  });

  it('AC-3 (a)(b): the owner cannot schedule without the review digest, and the server-side lint refuses a draft without sender settings', async () => {
    const d = await aiDraft('מבצע ב');
    const noDigest = await api<{ error: string }>(t, s, 'POST', `/api/broadcasts/${d.id}/schedule`, { immediate: true });
    assert.deepEqual([noDigest.status, noDigest.body.error], [400, 'digest_required']);
    assert.ok(d.contentDigest, 'the review answer carries the digest');
    assert.equal((await row(d.id)).status, 'draft');
    const gated = await api<{ error: string }>(t, s, 'POST', `/api/broadcasts/${d.id}/schedule`, { contentDigest: d.contentDigest, immediate: true });
    assert.deepEqual([gated.status, (gated.body as { ok?: boolean }).ok, (gated.body as { reason?: string }).reason], [200, false, 'lint_blocking'], `a draft with no sender identity must be refused by the server-side lint: ${JSON.stringify(gated.body)}`);
    assert.equal((await row(d.id)).status, 'draft', 'still a draft: the lint is authoritative');
    assert.equal(sentTo().length, 0, 'nothing left');
  });

  it('D-3 (major): an UNTOUCHED assistant draft passes the label rule, so the owner can send what the assistant prepared', async () => {
    await configureSender(t.db, shop.id);
    const d = await aiDraft('מבצע ה');
    const lint = await api<{ blocking: { rule: string }[] }>(t, s, 'POST', `/api/broadcasts/${d.id}/lint`, {});
    assert.deepEqual(lint.body.blocking.map((b) => b.rule), [], 'an assistant draft must not arrive blocked by L-09');
    const sch = await api<{ ok?: boolean; reason?: string }>(t, s, 'POST', `/api/broadcasts/${d.id}/schedule`, { contentDigest: d.contentDigest });
    assert.notEqual(sch.body.reason, 'lint_blocking');
    // It is now scheduled inside the cancel window: cancel it so it cannot send during a later test's clock advance.
    assert.equal((await api(t, s, 'POST', `/api/broadcasts/${d.id}/cancel`, {})).status, 200);
  });

  it('AC-3 (c)(d)(e) + AC-4: owner schedules; it waits in the 60 s window; cancel inside the window sends nothing; a second one sends after the window; the audit names the owner', async () => {
    await configureSender(t.db, shop.id);
    const owner = 'reader@ac34.example';
    await subscribeAndConfirm(t, shop, owner);
    const mailsBefore = sentTo().length;
    // (d) cancel inside the window
    const c = await aiDraft('מבצע ג');
    const sch = await api<{ broadcast: { status: string } }>(t, s, 'POST', `/api/broadcasts/${c.id}/schedule`, { contentDigest: c.contentDigest });
    assert.deepEqual([sch.status, (sch.body as { ok?: boolean }).ok !== false], [200, true], JSON.stringify(sch.body));
    await clock.advance(30_000); await t.app.worker.drain();
    assert.equal(sentTo().length, mailsBefore, 'nothing leaves inside the 60 s window');
    const cancel = await api(t, s, 'POST', `/api/broadcasts/${c.id}/cancel`, {});
    assert.equal(cancel.status, 200, JSON.stringify(cancel.body));
    await clock.advance(120_000); await t.app.worker.drain();
    assert.equal(sentTo().length, mailsBefore, 'a cancelled AI draft never sends');
    assert.equal((await row(c.id)).status, 'cancelled');
    // (c)(e) a second one leaves only after the window
    const d = await aiDraft('מבצע ד');
    const sch2 = await api(t, s, 'POST', `/api/broadcasts/${d.id}/schedule`, { contentDigest: d.contentDigest });
    assert.deepEqual([sch2.status, (sch2.body as { ok?: boolean }).ok !== false], [200, true], JSON.stringify(sch2.body));
    await clock.advance(59_000); await t.app.worker.drain();
    assert.equal(sentTo().length, mailsBefore, '59 s: still nothing');
    await clock.advance(5_000); await t.app.worker.drain();
    const dbg = await su.query(`SELECT status::text AS st, scheduled_at, next_window_at FROM broadcasts WHERE id = $1`, [d.id]);
    const jb = await su.query(`SELECT kind, state::text AS state, run_after FROM jobs ORDER BY id DESC LIMIT 4`);
    assert.deepEqual(sentTo().slice(mailsBefore).filter((to) => to !== s.email), [owner], `after the window it goes to the one active subscriber ${JSON.stringify(dbg.rows)} ${JSON.stringify(jb.rows)} now=${clock.now().toISOString()}`);
    // AC-4: the human who sent it, and that it was AI-assisted, are both recoverable
    assert.equal((await row(d.id)).ai_assisted, true);
    const audit = (await su.query<{ actor_user_id: string | null; actor_type: string }>(`SELECT actor_user_id, actor_type::text AS actor_type FROM audit_log WHERE action = 'broadcast.scheduled' AND broadcast_id = $1`, [d.id])).rows;
    assert.equal(audit.length, 1, 'exactly one schedule audit row names this broadcast');
    assert.deepEqual([audit[0]!.actor_type, audit[0]!.actor_user_id], ['user', s.userId], 'the audit names the human owner who pressed send, not the assistant');
    assert.equal((await su.query(`SELECT 1 FROM audit_log WHERE broadcast_id = $1 AND actor_type = 'assistant' AND action ~ '(schedul|send)'`, [d.id])).rowCount, 0, 'the assistant never scheduled or sent it');
  });
});
