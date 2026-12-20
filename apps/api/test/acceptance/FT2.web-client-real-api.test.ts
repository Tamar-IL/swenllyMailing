/**
 * FT-2 Phase 6 (QA 88) — the Phase 5 web client against the REAL assistant routes, with no browser and no mock.
 *
 * The Phase 5 DOM tests run the UI against a scripted backend (`apps/web/test/helpers/assistantApi.ts`) whose answers are checked by
 * a hand-written shape checker (`helpers/contract.ts`). Nothing proved that checker, or the web's own reading of an error body
 * (`runningTurnOf`, `retryAfterOf`, `ApiError.code`), against what the server really sends. This file closes that line:
 * the web's `lib/api.ts` + `lib/assistantApi.ts` are imported as they are, `fetch` is bridged to the app's own `inject` with a real
 * signed-in session, and every real answer is run through the SAME `checkFixture` the DOM tests rely on.
 *
 * What crosses the line here: config, a diverted paste (owner marker + card + fixed reply), a draft turn (effect, card, notice), a
 * failed turn code, the 409 `turn_in_progress` with its `turnId`, the 400 `message_too_long` (and the code-point count parity: exactly
 * the limit in emoji is accepted, one more is refused), the 429 `retryAfterSeconds`, cancel, the egress-blocked restart (and its fixed
 * line equal to the web constant), delete, and the setup-mode PATCH. Negative controls: a deliberately wrong body fails the checker.
 */
import { after, before, describe, it } from 'node:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { clusterIsUp, connectSuperuser } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { configureSender } from '../helpers/broadcast.ts';
import { signIn, type Session } from '../helpers/dashboard.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import type { FakeLlm } from '../../src/adapters/fakes/fakeLlm.ts';
import { CONVERSATION_RESTARTED_REPLY, PASTE_DIVERSION_REPLY } from '../../src/domain/assistant/prompt/fixedReplies.ts';
import { CONVERSATION_TOO_LONG_REPLY } from '../../src/domain/assistant/history.ts';
import { ApiError, api as webApi, setCsrfToken } from '../../../web/src/lib/api.ts';
import * as W from '../../../web/src/lib/assistantApi.ts';
import { checkFixture } from '../../../web/test/helpers/contract.ts';
import { a as copy } from '../../../web/src/i18n/heAssistant.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('FT-2 Phase 5 web client against the real assistant API', () => {
  let t: TestApp; let clock: ManualClock; let shop: TestTenant; let s: Session; let fake: FakeLlm; let su: Awaited<ReturnType<typeof connectSuperuser>>;
  const realFetch = globalThis.fetch;
  /** Every real response body the web client received, with its path, so the whole set can be checked and counted. */
  const seen: { method: string; path: string; status: number; body: unknown }[] = [];

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    clock = manualClock('2026-12-19T09:00:00.000Z');
    t = await createTestApp({ label: 'ft2webreal', clock, assistant: true, env: { ASSISTANT_TURNS_PER_HOUR: '40', ASSISTANT_OWNER_MESSAGE_MAX_CHARS: '100', ASSISTANT_TURN_DEADLINE_MS: '1500', ASSISTANT_WATCHDOG_GRACE_MS: '500' } });
    su = await connectSuperuser(t.database);
    fake = t.app.ports.llm as FakeLlm;
    shop = await createTenant(t.db, 'webreal');
    await configureSender(t.db, shop.id);
    s = await signIn(t, shop);
    setCsrfToken(s.csrfToken);
    // The bridge: the web client's `fetch(path, init)` becomes an in-process request with the session cookie.
    globalThis.fetch = (async (input: unknown, init: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal } = {}) => {
      const path = String(input); const method = (init.method ?? 'GET').toUpperCase();
      const res = await t.app.http.inject({ method: method as 'GET', url: path, headers: { ...(init.headers ?? {}), cookie: s.cookie }, ...(init.body === undefined ? {} : { payload: init.body }) });
      let body: unknown = null; try { body = JSON.parse(res.body); } catch { /* none */ }
      seen.push({ method, path, status: res.statusCode, body });
      return new Response(res.statusCode === 204 ? null : res.body, { status: res.statusCode, headers: res.headers as Record<string, string> });
    }) as typeof fetch;
  });
  after(async () => { globalThis.fetch = realFetch; setCsrfToken(null); await su?.end().catch(() => {}); await t?.drop(); });

  const script = (...steps: Parameters<FakeLlm['script']['push']>) => { fake.script.length = 0; fake.script.push(...steps); };
  /** The poll the web runs (`after` = last event seq), until the turn is not running. Checks every body against the contract. */
  const poll = async (id: string): Promise<W.TurnView> => {
    let after = 0; const all: W.TurnEvent[] = [];
    for (let i = 0; i < 600; i++) {
      const v = await W.fetchTurn(id, after);
      checkFixture('GET', `/api/assistant/turns/${id}`, v);
      for (const e of v.events) { after = Math.max(after, e.seq); all.push(e); }
      if (v.status !== 'running') return { ...v, events: all };
      await sleep(15);
    }
    throw new Error('turn still running');
  };
  const contractOk = (path: string, body: unknown, method = 'GET') => assert.doesNotThrow(() => checkFixture(method, path, body), `${method} ${path}`);

  it('config and an empty conversation satisfy the web contract; the limit the web counts against is the server\'s', async () => {
    const cfg = await W.fetchConfig();
    contractOk('/api/assistant/config', cfg);
    assert.deepEqual([cfg.available, cfg.ownerEnabled, cfg.messageMaxChars], [true, true, 100]);
    assert.equal(W.messageMax(cfg), 100, 'the web uses /config, not its 2000 default');
    const conv = await W.fetchConversation();
    contractOk('/api/assistant/conversation', conv);
    assert.deepEqual(conv, { messages: [], runningTurnId: null });
  });

  it('a diverted paste, read the way the web reads it: marker with a count, the card, the fixed reply; no recipient text', async () => {
    const r = await W.postMessage('תוסיף:\nrachel.levy@webreal-recipient.example\n0521234567');
    contractOk('/api/assistant/messages', r, 'POST');
    assert.equal(r.diverted, true);
    const v = await poll(r.turnId);
    assert.deepEqual([v.status, v.code, v.reply], ['completed', null, PASTE_DIVERSION_REPLY]);
    assert.deepEqual(v.events.map((e) => [e.kind, e.cardKind]), [['card', 'import_review']]);
    const conv = await W.fetchConversation();
    contractOk('/api/assistant/conversation', conv);
    const owner = conv.messages.find((m) => m.role === 'owner')!;
    assert.equal(owner.role === 'owner' && owner.diverted, true);
    assert.ok(owner.role === 'owner' && owner.diverted === true && owner.removedLines >= 1, 'the count the UI words ("N שורות הוסרו") is present');
    assert.ok(conv.messages.some((m) => m.role === 'card' && m.kind === 'import_review' && typeof m.id === 'string'));
    assert.ok(!JSON.stringify(conv).includes('webreal-recipient') && !JSON.stringify(conv).includes('0521234567'));
    assert.equal(fake.requests.length, 0, 'the model was never called');
  });

  it('a draft turn: effect, composer card and notice arrive as the web types them; the reply is the model\'s', async () => {
    script({ kind: 'tool', name: 'create_draft', args: { subject: 'מבצע', body: 'שלום, יש מבצע השבוע בחנות. נשמח לראותכם.', from_template_id: null } }, { kind: 'text', text: 'הכנתי טיוטה.' });
    const r = await W.postMessage('תכין לי טיוטה');
    assert.equal(r.diverted, false);
    const v = await poll(r.turnId);
    assert.deepEqual([v.status, v.reply, v.events.map((e) => e.effect ?? e.cardKind)], ['completed', 'הכנתי טיוטה.', ['draft_created', 'composer']]);
    const conv = await W.fetchConversation();
    contractOk('/api/assistant/conversation', conv);
    assert.deepEqual(conv.messages.map((m) => m.role), ['owner', 'card', 'assistant', 'owner', 'card', 'assistant', 'notice']);
  });

  it('a failed turn carries a closed code the web has a state for', async () => {
    script({ kind: 'fail', code: 'provider_unavailable', retryable: false });
    const r = await W.postMessage('שלום');
    const v = await poll(r.turnId);
    assert.deepEqual([v.status, v.code], ['failed', 'provider_unavailable']);
  });

  it('409 turn_in_progress names the running turn in a place the web reads (err.detail.turnId); the web adopts and cancels it', async () => {
    script({ kind: 'hang' });
    const first = await W.postMessage('ממשיכים');
    await assert.rejects(W.postMessage('עוד הודעה'), (e: unknown) => {
      assert.ok(e instanceof ApiError);
      assert.deepEqual([e.status, e.code], [409, 'turn_in_progress']);
      assert.equal(W.runningTurnOf(e), first.turnId, 'the id the web would adopt is the running turn');
      return true;
    });
    // A new tab (resume): the conversation says which turn is running.
    const conv = await W.fetchConversation();
    contractOk('/api/assistant/conversation', conv);
    assert.equal(conv.runningTurnId, first.turnId);
    // DELETE while running: 409 with the running turn too (the web shows P5-07 and keeps the log).
    await assert.rejects(W.deleteConversation(), (e: unknown) => { assert.ok(e instanceof ApiError && e.status === 409); return true; });
    const c = await W.cancelTurn(first.turnId);
    contractOk(`/api/assistant/turns/${first.turnId}/cancel`, c, 'POST');
    const v = await poll(first.turnId);
    assert.equal(v.status, 'cancelled');
  });

  it('400 message_too_long: empty, over the limit, and the code-point parity (100 emoji are at the limit, 101 are over)', async () => {
    for (const text of ['', '   ', 'א'.repeat(101)]) {
      await assert.rejects(W.postMessage(text), (e: unknown) => { assert.ok(e instanceof ApiError); assert.deepEqual([e.status, e.code], [400, 'message_too_long']); return true; }, JSON.stringify(text));
    }
    const atLimit = '😀'.repeat(100);                      // 100 code points, 200 UTF-16 units
    assert.equal(W.codePoints(atLimit), 100); assert.equal(atLimit.length, 200);
    script({ kind: 'text', text: 'בסדר.' });
    const ok = await W.postMessage(atLimit);
    assert.equal(ok.diverted, false, 'the web would allow exactly the limit and the server agrees');
    await poll(ok.turnId);
    await assert.rejects(W.postMessage('😀'.repeat(101)), (e: unknown) => { assert.ok(e instanceof ApiError && e.code === 'message_too_long'); return true; });
  });

  it('429 rate_limited: retryAfterSeconds is a number the web reads, and the Retry-After header agrees', async () => {
    const limited = await createTestApp({ label: 'ft2web429', clock, assistant: true, env: { ASSISTANT_TURNS_PER_HOUR: '1' } });
    try {
      const sh = await createTenant(limited.db, 'web429'); await configureSender(limited.db, sh.id);
      const ses = await signIn(limited, sh);
      const post = (text: string) => limited.app.http.inject({ method: 'POST', url: '/api/assistant/messages', headers: { 'content-type': 'application/json', cookie: ses.cookie, 'x-swenlly-csrf': ses.csrfToken }, payload: JSON.stringify({ text }) });
      const first = await post('ראשונה'); assert.equal(first.statusCode, 200);
      const tid = (JSON.parse(first.body) as { turnId: string }).turnId;
      for (let i = 0; i < 400; i++) { const v = await limited.app.http.inject({ method: 'GET', url: `/api/assistant/turns/${tid}`, headers: { cookie: ses.cookie } }); if ((JSON.parse(v.body) as { status: string }).status !== 'running') break; await sleep(15); }
      const second = await post('שנייה'); assert.equal(second.statusCode, 429);
      const body = JSON.parse(second.body) as Record<string, unknown>;
      const err = new ApiError(429, String(body['error']), String(body['message']), body);
      assert.equal(err.code, 'rate_limited');
      assert.equal(W.retryAfterOf(err), Number(second.headers['retry-after']));
      assert.ok((W.retryAfterOf(err) ?? 0) > 0);
    } finally { await limited.drop(); }
  });

  it('the egress-block restart: the turn fails with egress_blocked and the web\'s fixed line, the screen starts empty, the next message works', async () => {
    script({ kind: 'text', text: 'שלום, איך אפשר לעזור?' });
    await poll((await W.postMessage('היי')).turnId);
    const conv = (await su.query<{ id: string }>(`SELECT id FROM assistant_conversations WHERE tenant_id = $1 AND status = 'active'`, [shop.id])).rows[0]!.id;
    await su.query(`INSERT INTO assistant_messages (tenant_id, conversation_id, seq, role, content, created_at)
      VALUES ($1,$2,(SELECT max(seq)+1 FROM assistant_messages WHERE conversation_id = $2),'tool_result',$3::jsonb, now())`,
      [shop.id, conv, JSON.stringify({ call_id: 'call_poison', output: JSON.stringify({ ok: true, name: '052-9876543' }) })]);
    const v = await poll((await W.postMessage('ועכשיו?')).turnId);
    assert.deepEqual([v.status, v.code, v.reply], ['failed', 'egress_blocked', CONVERSATION_RESTARTED_REPLY]);
    assert.equal(copy.restarted.line, CONVERSATION_RESTARTED_REPLY, 'the web renders the API constant byte for byte');
    const after = await W.fetchConversation();
    contractOk('/api/assistant/conversation', after);
    assert.deepEqual(after.messages, [], 'the screen is empty after the restart (the web keeps its OLD log and adds the divider)');
    script({ kind: 'text', text: 'כאן.' });
    assert.equal((await poll((await W.postMessage('נתחיל')).turnId)).reply, 'כאן.');
  });

  it('the over-long conversation (context_too_long): the poll carries the fixed notice, the conversation is archived (empty read), and the bodies equal the recorded fixture the web DOM test drives (QA 93 M-1)', async () => {
    script({ kind: 'text', text: 'שלום, איך אפשר לעזור?' });
    await poll((await W.postMessage('היי')).turnId);
    const before = await W.fetchConversation();
    script({ kind: 'fail', code: 'context_too_long' });
    const posted = await W.postMessage('ועוד אחת');
    const v = await poll(posted.turnId);
    assert.deepEqual([v.status, v.code, v.reply], ['failed', 'context_too_long', CONVERSATION_TOO_LONG_REPLY]);
    const after = await W.fetchConversation();
    assert.deepEqual(after.messages, [], 'the conversation is archived: the read is empty, so the web must not refetch it');
    contractOk('/api/assistant/conversation', before); contractOk('/api/assistant/conversation', after);
    // The recorded wire bodies. Turn ids are replaced by `t1` (the DOM helper routes by that id); everything else is byte for byte.
    const wire = { turn: { ...v, id: 't1' }, conversationBefore: before, conversationAfter: after };
    const file = fileURLToPath(new URL('../../../web/test/fixtures/recorded/overflow-context-too-long.json', import.meta.url));
    if (process.env['RECORD_FIXTURES'] === '1') writeFileSync(file, `${JSON.stringify(wire, null, 2)}\n`);
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), JSON.parse(JSON.stringify(wire)), 'the recorded fixture is what the API sends today (re-record with RECORD_FIXTURES=1)');
    script({ kind: 'text', text: 'כאן.' });
    assert.equal((await poll((await W.postMessage('נתחיל')).turnId)).reply, 'כאן.', 'the next message opens a clean conversation');
  });

  it('setup mode and the conversation delete: the web calls return what the contract says', async () => {
    const mode = await webApi<unknown>('/api/setup/mode', { method: 'PATCH', body: { mode: 'manual' } });
    contractOk('/api/setup/mode', mode, 'PATCH');
    contractOk('/api/setup', await webApi<unknown>('/api/setup'));
    assert.deepEqual(await W.deleteConversation(), { cleared: true });
    assert.deepEqual((await W.fetchConversation()).messages, []);
    await webApi('/api/setup/mode', { method: 'PATCH', body: { mode: 'assistant' } });
    assert.deepEqual(await W.setOwnerEnabled(false), { ownerEnabled: false });
    assert.equal((await W.fetchConfig()).ownerEnabled, false);
    await assert.rejects(W.postMessage('שלום'), (e: unknown) => { assert.ok(e instanceof ApiError && e.status === 403 && e.code === 'owner_off'); return true; });
    await W.setOwnerEnabled(true);
  });

  it('coverage of this file: every real assistant answer it saw was checked, and the checker is shown to fail on a wrong body', () => {
    const assistantAnswers = seen.filter((x) => x.path.startsWith('/api/assistant/') && x.status === 200);
    assert.ok(assistantAnswers.length >= 15, `only ${assistantAnswers.length} real answers were seen`);
    for (const x of assistantAnswers) contractOk(x.path.split('?')[0]!, x.body, x.method);
    assert.throws(() => checkFixture('GET', '/api/assistant/conversation', { messages: [{ seq: 1, role: 'owner', text: 'x', extra: 1 }], runningTurnId: null }));
    assert.throws(() => checkFixture('GET', '/api/assistant/turns/x', { id: 'x', status: 'weird', code: null, reply: null, events: [] }));
  });
});
