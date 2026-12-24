/**
 * FT-2 Phase 4 — a whole assistant conversation through the REAL HTTP routes (doc 20 section 7: "drive a full scripted
 * conversation"), against the real app, database, worker and routes, with the model scripted (`fakeLlm`, `PROVIDER_LLM=fake`).
 *
 * One signed-in owner uses the chat routes (POST /api/assistant/messages, GET /turns/:id, POST /turns/:id/cancel, GET and DELETE
 * /conversation, GET /config) and, where the doc lists owner steps, the owner's OWN import routes (paste staging, mapping, ready,
 * commit). Scenarios, in order: a draft, a group, a test-send request, a pasted list (diverted, staged, committed by the OWNER),
 * a CSV upload read by the assistant, a provider error then the owner's retry, a `refusal`, an `incomplete` response, a stored
 * result that fails its allow-list (`result_rejected`), cancel, and the deadline. After every turn the INV-AI-1 audit runs: the
 * assistant prepared and committed nothing. A recipient canary rides along: pasted addresses and file rows must be in no request
 * the model received, no assistant row, and no log line.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { until } from '../helpers/until.ts';
import { clusterIsUp, connectSuperuser } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { configureSender } from '../helpers/broadcast.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { getBatch, jobsAfter, mapEmailColumn, readyBody, uploadCsv } from '../helpers/imports.ts';
import type { BatchView } from '../helpers/imports.ts';
import { leaks, makeCanaries } from '../helpers/assistantCanary.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import type { FakeLlm, FakeStep } from '../../src/adapters/fakes/fakeLlm.ts';
import { PASTE_DIVERSION_REPLY } from '../../src/domain/assistant/prompt/index.ts';

type Turn = { turnId: string; diverted: boolean };
type TurnView = { id: string; status: string; code: string | null; reply: string | null; events: { seq: number; kind: string; effect: string | null; refId: string | null; cardKind: string | null; code: string | null }[] };
type Msg = { seq: number; role: string; text?: string; kind?: string; id?: string | null; effects?: { effect: string; ref_id: string | null }[] };
type Convo = { messages: Msg[]; runningTurnId: string | null };

const BODY = 'שלום, מבצע השבוע בחנות. נשמח לראותכם.';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('FT-2 assistant: a full conversation through the real routes', () => {
  let t: TestApp; let clock: ManualClock; let shop: TestTenant; let s: Session; let fake: FakeLlm; let su: Awaited<ReturnType<typeof connectSuperuser>>;
  const canaries = makeCanaries();
  const C = (label: string) => canaries.all.find((c) => c.label === label)!.value;
  const sent = new Set<string>();    // every message text the owner typed, for the final scan
  let draftId = ''; let groupId = '';

  const script = (...steps: FakeStep[]) => { fake.script.length = 0; fake.script.push(...steps); };
  const say = async (text: string): Promise<Turn> => {
    sent.add(text);
    const r = await api<Turn & { error?: string }>(t, s, 'POST', '/api/assistant/messages', { text });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body;
  };
  /** Poll the way the browser does (1 s in the app, 15 ms here) until the turn is no longer running. */
  const settle = async (turnId: string, timeoutMs = 8000): Promise<TurnView> => {
    const until = Date.now() + timeoutMs;
    for (;;) {
      const r = await api<TurnView>(t, s, 'GET', `/api/assistant/turns/${turnId}`);
      assert.equal(r.status, 200);
      if (r.body.status !== 'running') return r.body;
      if (Date.now() > until) throw new Error(`turn ${turnId} still running after ${timeoutMs} ms`);
      await sleep(15);
    }
  };
  /** The last `n` tool results the model was shown (the history is replayed whole, so earlier turns' results come first). */
  const toolOutputs = (n: number): Record<string, any>[] => fake.requests.at(-1)!.input.filter((i) => i['type'] === 'function_call_output').slice(-n).map((i) => JSON.parse(String(i['output'])));
  const settle2 = async (sess: Session, turnId: string): Promise<void> => {
    for (let i = 0; i < 200; i++) { const r = await api<TurnView>(t, sess, 'GET', `/api/assistant/turns/${turnId}`); if (r.body.status !== 'running') return; await sleep(15); }
    throw new Error('still running');
  };
  const convo = async (): Promise<Convo> => (await api<Convo>(t, s, 'GET', '/api/assistant/conversation')).body;
  /** Fixtures and read-backs as the superuser: the system role holds no grant on tenant tables, by design. */
  const q = async <R extends Record<string, unknown>>(sql: string, args: unknown[] = []): Promise<R[]> => (await su.query(sql, args)).rows as R[];
  const count = async (sql: string, args: unknown[] = [shop.id]): Promise<number> => Number((await t.db.withTenant(shop.id, (tx) => tx.query<{ n: string }>(sql, args))).rows[0]!.n);

  /**
   * INV-AI-1, asserted from the database after a turn: nothing was sent, scheduled, committed or imported by the assistant,
   * and every group/template it made is still the owner's to save.
   */
  const assertNeverCommitted = async (since: number, allowedJobs: readonly string[] = ['send_owner_test']): Promise<void> => {
    assert.equal(await count(`SELECT count(*)::text AS n FROM broadcasts WHERE tenant_id = $1 AND status <> 'draft'`), 0, 'no broadcast was scheduled or sent');
    assert.equal(await count(`SELECT count(*)::text AS n FROM broadcast_recipients WHERE tenant_id = $1`), 0, 'no recipient list was materialised');
    assert.equal(await count(`SELECT count(*)::text AS n FROM groups WHERE tenant_id = $1 AND name_origin = 'assistant' AND owner_saved_at IS NOT NULL`), 0, 'no assistant group was saved for the owner');
    assert.equal(await count(`SELECT count(*)::text AS n FROM templates WHERE tenant_id = $1 AND created_by_actor = 'assistant' AND owner_saved_at IS NOT NULL`), 0, 'no assistant template was saved for the owner');
    assert.equal(await count(`SELECT count(*)::text AS n FROM broadcasts WHERE tenant_id = $1 AND send_locked_at IS NOT NULL`), 0, 'no draft was review-locked');
    const jobs = await jobsAfter(t, since);
    assert.deepEqual(jobs.filter((j) => !allowedJobs.includes(j.kind)), [], 'the assistant enqueued nothing but an owner self-test');
  };
  const lastJobId = async (): Promise<number> => Number((await q<{ m: string }>(`SELECT COALESCE(max(id),0)::text AS m FROM jobs`))[0]!.m);

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    clock = manualClock('2026-09-07T09:00:00.000Z');
    // A 1.5 s deadline (the production 90 s would make the deadline scenario a 90 s test); every ordinary scripted turn takes ~100 ms.
    t = await createTestApp({ label: 'ft2conv', clock, assistant: true, captureLogs: true, env: { ASSISTANT_TURN_DEADLINE_MS: '1500', ASSISTANT_WATCHDOG_GRACE_MS: '500' } });
    su = await connectSuperuser(t.database);
    fake = t.app.ports.llm as FakeLlm;
    assert.equal(fake.provider, 'fake');
    shop = await createTenant(t.db, 'convshop');
    await configureSender(t.db, shop.id);
    s = await signIn(t, shop);
  });
  after(async () => { await su?.end().catch(() => {}); await t?.drop(); });

  it('GET /api/assistant/config: the assistant is available and says what the provider keeps', async () => {
    const r = await api<{ available: boolean; ownerEnabled: boolean; providerRetention: { provider: string; zdr: boolean } }>(t, s, 'GET', '/api/assistant/config');
    assert.equal(r.status, 200);
    assert.deepEqual([r.body.available, r.body.ownerEnabled, r.body.providerRetention.provider], [true, true, 'fake']);
    assert.equal((await convo()).messages.length, 0);
  });

  it('a DRAFT: the model calls create_draft; the owner sees the effect event, the composer card and the reply; nothing is sent', async () => {
    const since = await lastJobId();
    script({ kind: 'tool', name: 'create_draft', args: { subject: 'מבצע השבוע', body: BODY, from_template_id: null } }, { kind: 'text', text: 'הכנתי טיוטה. אפשר לפתוח אותה בכרטיס.' });
    const turn = await say('תכין לי טיוטה על מבצע השבוע');
    assert.equal(turn.diverted, false);
    const v = await settle(turn.turnId);
    assert.deepEqual([v.status, v.code, v.reply], ['completed', null, 'הכנתי טיוטה. אפשר לפתוח אותה בכרטיס.']);
    assert.deepEqual(v.events.map((e) => [e.kind, e.effect ?? e.cardKind]), [['effect', 'draft_created'], ['card', 'composer']]);
    draftId = v.events[0]!.refId!;
    assert.equal(v.events[1]!.refId, draftId, 'the card opens the draft the effect names');
    const d = await q<{ status: string; subject: string; send_locked_at: Date | null }>(`SELECT status::text AS status, subject, send_locked_at FROM broadcasts WHERE id = $1`, [draftId]);
    assert.deepEqual([d[0]!.status, d[0]!.subject, d[0]!.send_locked_at], ['draft', '[פרסומת] מבצע השבוע', null]);
    const c = await convo();
    assert.deepEqual(c.messages.map((m) => m.role), ['owner', 'card', 'assistant', 'notice']);
    assert.equal(c.messages[3]!.effects![0]!.effect, 'draft_created');
    assert.equal(c.runningTurnId, null);
    assert.equal(fake.requests.length, 2, 'one call for the tool, one for the reply');
    await assertNeverCommitted(since);
  });

  it('a GROUP: create_group makes an ASSISTANT-named group that is not the owner\'s until the owner saves it', async () => {
    const since = await lastJobId();
    script({ kind: 'tool', name: 'create_group', args: { name: 'לקוחות חדשים' } }, { kind: 'text', text: 'יצרתי קבוצה. כדי לשמור אותה אשרו בכרטיס.' });
    const v = await settle((await say('תיצור קבוצה לקוחות חדשים')).turnId);
    assert.deepEqual([v.status, v.events.map((e) => e.effect)], ['completed', ['group_created']]);
    groupId = v.events[0]!.refId!;
    const g = await q<{ name: string; name_origin: string; owner_saved_at: Date | null }>(`SELECT name, name_origin::text AS name_origin, owner_saved_at FROM groups WHERE id = $1`, [groupId]);
    assert.deepEqual([g[0]!.name, g[0]!.name_origin, g[0]!.owner_saved_at], ['לקוחות חדשים', 'assistant', null]);
    // The owner's own groups route still sees it as unsaved (nothing about the assistant's work counts until the owner commits it).
    await assertNeverCommitted(since);
  });

  it('a TEST-SEND request: the assistant QUEUES an owner self-test and nothing else; the model is never the sender', async () => {
    const since = await lastJobId();
    script({ kind: 'tool', name: 'send_test_to_owner', args: { source: 'draft', id: draftId } }, { kind: 'text', text: 'ביקשתי לשלוח אליכם מייל ניסיון.' });
    const v = await settle((await say('שלח לי מייל ניסיון מהטיוטה')).turnId);
    assert.deepEqual([v.status, v.events.map((e) => e.effect)], ['completed', ['test_queued']]);
    const ts = await q<{ source_kind: string; source_id: string; sent_at: Date | null }>(`SELECT source_kind::text AS source_kind, source_id, sent_at FROM test_sends WHERE id = $1`, [v.events[0]!.refId]);
    assert.deepEqual([ts[0]!.source_kind, ts[0]!.source_id, ts[0]!.sent_at], ['draft', draftId, null]);
    const jobs = await jobsAfter(t, since);
    assert.deepEqual(jobs.map((j) => j.kind), ['send_owner_test']);
    await assertNeverCommitted(since);
    // QA 80 B-1: the queued test must actually be DELIVERED, once, to the owner's own address and to nobody else.
    const mailsBefore = t.outbound.sent.length;
    await t.app.worker.drain();
    const mails = t.outbound.sent.slice(mailsBefore);
    assert.equal(mails.length, 1, 'exactly one mail');
    assert.equal(String(mails[0]!.to).toLowerCase(), shop.ownerEmail.toLowerCase());
    const done = await q<{ sent_at: Date | null; failure_code: string | null; requested_by: string }>(`SELECT sent_at, failure_code, requested_by::text AS requested_by FROM test_sends WHERE id = $1`, [v.events[0]!.refId]);
    assert.deepEqual([done[0]!.requested_by, done[0]!.failure_code, done[0]!.sent_at !== null], ['assistant', null, true]);
  });

  describe('a pasted list: diverted, staged, and committed only by the OWNER, through the owner routes', () => {
    const emails = [C('recipient-active email'), C('recipient-pending email'), C('recipient-import email')];
    let batchId = '';
    it('the PII gate diverts the message: the model is NOT called, the fixed reply is shown, an import card points at a staged chat_paste batch', async () => {
      const calls = fake.requests.length;
      const turn = await say(`תוסיף אותם:\n${emails.join('\n')}`);
      assert.equal(turn.diverted, true);
      const v = await settle(turn.turnId);
      assert.deepEqual([v.status, v.reply], ['completed', PASTE_DIVERSION_REPLY]);
      assert.equal(fake.requests.length, calls, 'zero model calls for a diverted turn');
      assert.deepEqual(v.events.map((e) => [e.kind, e.cardKind]), [['card', 'import_review']]);
      batchId = v.events[0]!.refId!;
      const c = await convo();
      assert.ok(c.messages.some((m) => m.role === 'card' && m.kind === 'import_review' && m.id === batchId));
      assert.ok(!JSON.stringify(c).includes(emails[0]!), 'the owner screen carries the redacted message, not the addresses');
      const rows = await q<{ source: string; status: string }>(`SELECT source::text AS source, status::text AS status FROM import_batches WHERE id = $1`, [batchId]);
      assert.equal(rows[0]!.source, 'chat_paste');
      assert.equal(await count(`SELECT count(*)::text AS n FROM subscribers WHERE tenant_id = $1 AND email = ANY($2::citext[])`, [shop.id, emails]), 0, 'staging imports no one');
    });
    it('the OWNER maps, reviews and commits the batch; only then do subscribers exist', async () => {
      await t.app.worker.drain();
      const staged = await getBatch(t, s, batchId);
      assert.equal(staged.status, 'staged');
      const mapped = await mapEmailColumn(t, s, batchId);
      const ready = await api<BatchView>(t, s, 'POST', `/api/imports/${batchId}/ready`, readyBody(mapped));
      assert.equal(ready.status, 200, JSON.stringify(ready.body));
      assert.equal(await count(`SELECT count(*)::text AS n FROM subscribers WHERE tenant_id = $1 AND email = ANY($2::citext[])`, [shop.id, emails]), 0, '"ready" still imports no one');
      const commit = await api<BatchView>(t, s, 'POST', `/api/imports/${batchId}/commit`, { reviewDigest: ready.body.reviewDigest });
      assert.equal(commit.status, 202, JSON.stringify(commit.body));
      await t.app.worker.drain();
      assert.equal(await count(`SELECT count(*)::text AS n FROM subscribers WHERE tenant_id = $1 AND email = ANY($2::citext[])`, [shop.id, emails]), emails.length, 'the owner\'s commit created the subscribers');
      assert.equal((await getBatch(t, s, batchId)).status, 'committed');
    });
    it('the assistant then reads the import by id and the list summary: counts only, never an address', async () => {
      const since = await lastJobId();
      script({ kind: 'tool', name: 'get_import_status', args: { import_id: batchId } }, { kind: 'tool', name: 'get_list_summary', args: {} }, { kind: 'text', text: 'הרשימה נקלטה.' });
      const v = await settle((await say('מה מצב הייבוא?')).turnId);
      assert.equal(v.status, 'completed');
      const outs = toolOutputs(2) as [Record<string, any>, Record<string, any>];
      assert.equal(outs[0].ok, true); assert.equal(outs[0].processing_status, 'committed');
      assert.ok(outs[1].pending + outs[1].active >= emails.length, 'the summary counts the new people');
      assert.deepEqual(leaks(JSON.stringify(fake.requests), canaries.recipients), [], 'no recipient address ever reached the model, in any request of the conversation so far');
      await assertNeverCommitted(since, []);
    });
  });

  it('a CSV UPLOAD by the owner is staged, mapped by the owner, and the assistant can show the review card for it (no import by the model)', async () => {
    const rowsCsv = `email,name\n${C('recipient-pending email')},${C('recipient-import name')}\nfresh-${C('recipient-unsub email')},x\n`;
    const up = await uploadCsv(t, s, Buffer.from(rowsCsv, 'utf8'));
    assert.equal(up.status, 200, JSON.stringify(up.body));
    await t.app.worker.drain();
    const staged = await getBatch(t, s, up.body.id);
    assert.equal(staged.status, 'staged');
    const since = await lastJobId();    // after the OWNER's upload queued its own parse job
    script({ kind: 'tool', name: 'get_import_status', args: { import_id: up.body.id } }, { kind: 'tool', name: 'show_card', args: { kind: 'import_review', id: up.body.id } }, { kind: 'text', text: 'פתחתי את כרטיס הבדיקה.' });
    const v = await settle((await say('תראה לי את הקובץ שהעליתי')).turnId);
    assert.deepEqual([v.status, v.events.map((e) => e.cardKind)], ['completed', ['import_review']]);
    const out = toolOutputs(2)[0]!;
    assert.equal(out.processing_status, 'staged');
    assert.deepEqual(leaks(JSON.stringify(fake.requests), canaries.recipients), []);
    assert.equal((await getBatch(t, s, up.body.id)).status, 'staged', 'showing a card commits nothing');
    await assertNeverCommitted(since, []);
  });

  it('a PROVIDER ERROR, then the owner\'s retry: the failed call is ledgered pessimistically (a 429 is not) and shows a closed code; the same message then succeeds', async () => {
    const usageBefore = await count(`SELECT count(*)::text AS n FROM assistant_usage WHERE tenant_id = $1`);
    script({ kind: 'fail', code: 'provider_unavailable', retryable: true });
    const bad = await settle((await say('תכין לי עוד טיוטה')).turnId);
    assert.deepEqual([bad.status, bad.code, bad.reply], ['failed', 'provider_unavailable', null]);
    assert.deepEqual(bad.events.map((e) => [e.kind, e.code]), [['error', 'provider_unavailable']]);
    assert.equal(await count(`SELECT count(*)::text AS n FROM assistant_usage WHERE tenant_id = $1 AND outcome = 'provider_unavailable' AND cost_micros > 0`), 1, 'a failed call may have been billed: the ledger sees it (AppSec 81 M2)');
    assert.equal(await count(`SELECT count(*)::text AS n FROM assistant_usage WHERE tenant_id = $1`), usageBefore + 1);
    script({ kind: 'fail', code: 'rate_limited', retryable: true });
    assert.equal((await settle((await say('תכין לי עוד טיוטה')).turnId)).code, 'rate_limited');
    assert.equal(await count(`SELECT count(*)::text AS n FROM assistant_usage WHERE tenant_id = $1`), usageBefore + 1, 'a 429 generated nothing: no row');
    // The owner presses "try again": the conversation is not stuck, and no request carried the failed turn's debris.
    script({ kind: 'text', text: 'בשמחה, על מה הטיוטה?' });
    const ok = await settle((await say('תכין לי עוד טיוטה')).turnId);
    assert.deepEqual([ok.status, ok.reply], ['completed', 'בשמחה, על מה הטיוטה?']);
    assert.equal((await convo()).runningTurnId, null);
  });

  it('a REFUSAL content item ends the turn as `refused`, shows no model text, and the refusal text is not stored', async () => {
    const calls = (await count(`SELECT count(*)::text AS n FROM assistant_usage WHERE tenant_id = $1`));
    script({ kind: 'raw', output: [{ type: 'message', role: 'assistant', content: [{ type: 'refusal', refusal: 'REFUSAL-TEXT-MARKER' }] }] });
    const v = await settle((await say('כתוב משהו אסור')).turnId);
    assert.deepEqual([v.status, v.code, v.reply], ['failed', 'refused', null]);
    assert.deepEqual(v.events.map((e) => [e.kind, e.code]), [['error', 'refused']]);
    assert.equal(await count(`SELECT count(*)::text AS n FROM assistant_usage WHERE tenant_id = $1`), calls + 1, 'the call is billed: tokens were spent');
    assert.equal(await count(`SELECT count(*)::text AS n FROM assistant_messages WHERE tenant_id = $1 AND content::text LIKE '%REFUSAL-TEXT-MARKER%'`), 0, 'the refusal text was not persisted');
    assert.ok(!JSON.stringify(await convo()).includes('REFUSAL-TEXT-MARKER'));
  });

  it('an INCOMPLETE response ends the turn as `refused`; the tool call it carried is NOT run and its output is not stored', async () => {
    const groups = await count(`SELECT count(*)::text AS n FROM groups WHERE tenant_id = $1`);
    script({ kind: 'raw', status: 'incomplete', output: [{ type: 'function_call', call_id: 'call_partial', name: 'create_group', arguments: JSON.stringify({ name: 'קבוצה חלקית' }) }] });
    const v = await settle((await say('תיצור עוד קבוצה')).turnId);
    assert.deepEqual([v.status, v.code], ['failed', 'refused']);
    assert.equal(await count(`SELECT count(*)::text AS n FROM groups WHERE tenant_id = $1`), groups, 'a half-finished response ran no tool');
    assert.equal(await count(`SELECT count(*)::text AS n FROM assistant_messages WHERE tenant_id = $1 AND content::text LIKE '%call_partial%'`), 0);
  });

  it('RESULT_REJECTED: a stored value outside a tool\'s allow-list never reaches the model, and three in a row end the turn', async () => {
    // A draft whose stored lint findings carry a rule id that is not `L-nn`: the result validator must refuse to show it.
    await q(`UPDATE broadcasts SET lint_findings = '[{"rule":"NOT-A-RULE-ID"}]'::jsonb WHERE id = $1`, [draftId]);
    const before = fake.requests.length;
    script(...[1, 2, 3].map((): FakeStep => ({ kind: 'tool', name: 'get_draft', args: { id: draftId } })), { kind: 'text', text: 'לא אמור להגיע' });
    const v = await settle((await say('מה יש בטיוטה?')).turnId);
    assert.deepEqual([v.status, v.code], ['failed', 'result_rejected']);
    assert.equal(fake.requests.length - before, 3, 'stopped after the third rejection, before a fourth model call');
    const wire = JSON.stringify(fake.requests.slice(before));
    assert.ok(!wire.includes('NOT-A-RULE-ID'), 'the rejected value never reached the model');
    assert.match(wire, /result_rejected/, 'the model was told only the closed code');
    await q(`UPDATE broadcasts SET lint_findings = '[]'::jsonb WHERE id = $1`, [draftId]);
  });

  it('CANCEL: the owner stops a running turn through the route; the model call is aborted, the turn is `cancelled`', async () => {
    script({ kind: 'hang' });
    const asked = fake.requests.length;
    const turn = await say('תחשוב על זה הרבה זמן');
    await until(() => fake.requests.length > asked, 'the model call');
    assert.equal((await convo()).runningTurnId, turn.turnId);
    const c = await api<{ cancelRequested: boolean }>(t, s, 'POST', `/api/assistant/turns/${turn.turnId}/cancel`, {});
    assert.deepEqual([c.status, c.body.cancelRequested], [200, true]);
    const v = await settle(turn.turnId);
    assert.deepEqual([v.status, v.code], ['cancelled', 'cancelled']);
    assert.equal((await convo()).runningTurnId, null);
    // A second cancel of a finished turn changes nothing.
    assert.equal((await api<{ cancelRequested: boolean }>(t, s, 'POST', `/api/assistant/turns/${turn.turnId}/cancel`, {})).body.cancelRequested, false);
  });

  it('DEADLINE: a call that never answers is cut at the turn deadline and the owner sees `deadline`', async () => {
    script({ kind: 'hang' });
    const turn = await say('ועוד אחת איטית');
    const v = await settle(turn.turnId, 6000);
    assert.deepEqual([v.status, v.code], ['failed', 'deadline']);
    assert.deepEqual(v.events.map((e) => [e.kind, e.code]), [['error', 'deadline']]);
    // And the one-running-turn rule did not outlive it: the next message is admitted.
    script({ kind: 'text', text: 'חזרתי.' });
    assert.equal((await settle((await say('שלום')).turnId)).reply, 'חזרתי.');
  });

  it('the one running turn per conversation: a second message while one runs is refused with 409 `overloaded`', async () => {
    script({ kind: 'hang' });
    const first = await say('אחת');
    const second = await api<{ error?: string }>(t, s, 'POST', '/api/assistant/messages', { text: 'שתיים' });
    assert.equal(second.status, 409);
    const body = second.body as { error?: string; code?: string; detail?: { turnId?: string }; turnId?: string };
    assert.equal(JSON.stringify(body).includes('turn_in_progress'), true, `the doc 20 code: ${JSON.stringify(body)}`);
    assert.equal(JSON.stringify(body).includes(first.turnId), true, 'the running turn id comes back, so a second tab can poll it');
    await api(t, s, 'POST', `/api/assistant/turns/${first.turnId}/cancel`, {});
    await settle(first.turnId);
  });

  it('while a turn runs: DELETE the conversation is refused (409), a diverted (phone) message is refused (409), and neither disturbs the turn', async () => {
    script({ kind: 'hang' });
    const asked = fake.requests.length;
    const turn = await say('עוד שאלה ארוכה');
    await until(() => fake.requests.length > asked, 'the model call');
    assert.equal((await api(t, s, 'DELETE', '/api/assistant/conversation')).status, 409, 'deleting would cascade the live turn and reset the hourly count');
    const diverted = await api(t, s, 'POST', '/api/assistant/messages', { text: 'המספר שלו 054-7765432' });
    assert.equal(diverted.status, 409, 'a gated message must not write into a conversation the loop is appending to');
    assert.equal((await convo()).runningTurnId, turn.turnId);
    await api(t, s, 'POST', `/api/assistant/turns/${turn.turnId}/cancel`, {});
    assert.equal((await settle(turn.turnId)).status, 'cancelled');
  });

  it('POST /api/assistant/messages has its own small body limit: an oversized body is refused before it is parsed into a string', async () => {
    const r = await api(t, s, 'POST', '/api/assistant/messages', { text: 'א'.repeat(40_000) });
    assert.equal(r.status, 413);
  });

  it('QA m-1: an empty or over-long message is 400 message_too_long', async () => {
    for (const text of ['', '   ', 'א'.repeat(2001)]) {
      const r = await api(t, s, 'POST', '/api/assistant/messages', { text });
      assert.equal(r.status, 400, text.slice(0, 5)); assert.ok(JSON.stringify(r.body).includes('message_too_long'));
    }
  });

  it('QA m-2: the platform kill switch stops POST and shows in /config', async () => {
    await q(`UPDATE platform_flags SET assistant_enabled = false`);
    try {
      const r = await api(t, s, 'POST', '/api/assistant/messages', { text: 'שלום' });
      assert.equal(r.status, 503);
      assert.equal((await api<{ available: boolean }>(t, s, 'GET', '/api/assistant/config')).body.available, false);
    } finally { await q(`UPDATE platform_flags SET assistant_enabled = true`); }
    assert.equal((await api<{ available: boolean }>(t, s, 'GET', '/api/assistant/config')).body.available, true);
  });

  it('QA M-3: three concurrent first messages from a new owner: one 200 and two 409 turn_in_progress, never a 500', async () => {
    const other = await createTenant(t.db, 'raceshop'); await configureSender(t.db, other.id); const s2 = await signIn(t, other);
    script({ kind: 'hang' }, { kind: 'hang' }, { kind: 'hang' });
    const rs = await Promise.all([1, 2, 3].map((k) => api<{ turnId?: string }>(t, s2, 'POST', '/api/assistant/messages', { text: `הודעה ${k}` })));
    assert.deepEqual(rs.map((r) => r.status).sort(), [200, 409, 409]);
    const win = rs.find((r) => r.status === 200)!.body.turnId!;
    for (const r of rs.filter((x) => x.status === 409)) assert.ok(JSON.stringify(r.body).includes(win));
    await api(t, s2, 'POST', `/api/assistant/turns/${win}/cancel`, {});
    await settle2(s2, win);
  });

  it('QA m-7: the owner\'s off-switch and clearing the conversation leave an audit row', async () => {
    assert.equal((await api(t, s, 'PATCH', '/api/settings/assistant', { enabled: false })).status, 200);
    assert.equal((await api(t, s, 'PATCH', '/api/settings/assistant', { enabled: true })).status, 200);
    assert.equal(await count(`SELECT count(*)::text AS n FROM audit_log WHERE tenant_id = $1 AND action = 'assistant.owner_switch_set'`), 2);
  });

  it('NEGATIVE CONTROL: the INV-AI-1 audit can see a commit (an assistant group saved for the owner is reported)', async () => {
    await q(`UPDATE groups SET owner_saved_at = now() WHERE id = $1`, [groupId]);
    await assert.rejects(assertNeverCommitted(await lastJobId()), /no assistant group was saved for the owner/);
    await q(`UPDATE groups SET owner_saved_at = NULL WHERE id = $1`, [groupId]);
    await assertNeverCommitted(await lastJobId());
  });

  it('INV-AI-1 and AI-2 over the WHOLE conversation: nothing committed by the assistant, no recipient canary in any request, row or log line', async () => {
    // Whole-conversation job audit: every job kind present is one the OWNER's routes or the platform queue make (the import the owner
    // committed, its invitations and the mail that tells the owner it is done, the queued self-test, the retention sweeps); never a broadcast send.
    const kinds = (await q<{ kind: string }>(`SELECT DISTINCT kind FROM jobs WHERE tenant_id = $1 OR tenant_id IS NULL`, [shop.id])).map((k) => k.kind);
    assert.deepEqual(kinds.filter((k) => !k.startsWith('purge_') && !['import_parse', 'import_commit', 'send_mail', 'send_owner_test', 'send_dashboard_mail'].includes(k)), [], `unexpected job kinds: ${kinds}`);
    assert.ok(!kinds.includes('send_broadcast'), 'no broadcast was ever sent');
    await assertNeverCommitted(await lastJobId(), []);
    const rows = await q<{ t: string }>(`SELECT row_to_json(x)::text AS t FROM assistant_messages x WHERE tenant_id = $1
      UNION ALL SELECT row_to_json(x)::text FROM assistant_turns x WHERE tenant_id = $1 UNION ALL SELECT row_to_json(x)::text FROM assistant_turn_events x WHERE tenant_id = $1
      UNION ALL SELECT row_to_json(x)::text FROM assistant_usage x WHERE tenant_id = $1 UNION ALL SELECT row_to_json(x)::text FROM assistant_conversations x WHERE tenant_id = $1
      UNION ALL SELECT row_to_json(x)::text FROM audit_log x WHERE tenant_id = $1 AND actor_type = 'assistant'`, [shop.id]);
    assert.ok(rows.length > 20, 'there are rows to scan');
    assert.deepEqual(leaks(rows.map((r) => r.t).join('\n'), canaries.recipients), [], 'an assistant row holds a recipient canary');
    assert.deepEqual(leaks(JSON.stringify(fake.requests), canaries.recipients), [], 'a model request holds a recipient canary');
    assert.deepEqual(leaks(JSON.stringify(t.logs), canaries.recipients), [], 'a log line holds a recipient canary');
    assert.ok(t.logs.length > 0, 'logs were captured');
    // A diverted message keeps NO text (review 82 H-3): only a count of the lines removed. The stored owner row never held the addresses or names.
    const owner = await q<{ c: Record<string, unknown> }>(`SELECT content AS c FROM assistant_messages WHERE tenant_id = $1 AND role = 'owner' AND content->>'diverted' = 'true'`, [shop.id]);
    assert.ok(owner.length >= 1 && owner.every((o) => o.c['text'] === '' && Number(o.c['removed_lines']) >= 1 && !('redacted' in o.c)));
  });

  it('the owner can clear the conversation, and then the owner screen is empty', async () => {
    const r = await api<{ cleared: boolean }>(t, s, 'DELETE', '/api/assistant/conversation');
    assert.deepEqual([r.status, r.body.cleared], [200, true]);
    assert.equal((await convo()).messages.length, 0);
    assert.equal(await count(`SELECT count(*)::text AS n FROM audit_log WHERE tenant_id = $1 AND action = 'assistant.conversation_cleared'`), 1, 'QA m-7');
  });
});
