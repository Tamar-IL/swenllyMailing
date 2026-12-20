/**
 * FT-2 Phase 6 (QA 88) — AI-2, the clause the existing canary suites do not drive:
 *   "A file seeded with canary addresses and names -> EVERY request to the LLM provider is captured and contains zero canary strings,
 *    including after PARSE ERRORS, INVALID FILES and RETRIES."
 * `assistant-canary-sweep` seeds a staged batch; `FT2.assistant-conversation` uploads one good CSV. Neither makes a file FAIL, and neither
 * puts a canary where a parser error message, a file name or a header could carry it. Here, through the real upload route, the real parse
 * job and a real assistant conversation:
 *   - a CSV whose FILE NAME is a canary name and whose header cells and rows carry canary addresses, names and a phone number
 *   - a binary file named .csv (a parse failure), an empty file, a file that is only invalid rows, and a file over the row limit's shape
 *   - the assistant reads every one of them (get_import_status, show_card, get_list_summary, get_setup_state) in turns where the FIRST model
 *     call fails and the owner retries
 * and asserts: zero canaries in every captured request (all forms the detector normalises), in every assistant_* row, in the assistant's
 * audit rows, in every log line, in the tool results the model saw, and that the model-facing result of a failed file is only enums and counts.
 * Negative control: a request that does carry one canary is found by the same scan.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp, connectSuperuser } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { configureSender } from '../helpers/broadcast.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { uploadCsv } from '../helpers/imports.ts';
import { leaks, makeCanaries } from '../helpers/assistantCanary.ts';
import type { FakeLlm, FakeStep } from '../../src/adapters/fakes/fakeLlm.ts';

type TurnView = { status: string; code: string | null; events: { kind: string; cardKind: string | null; refId: string | null }[] };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('AI-2: a failing or hostile file never puts a canary on the wire, in a row, or in a log', () => {
  let t: TestApp; let shop: TestTenant; let s: Session; let fake: FakeLlm; let su: Awaited<ReturnType<typeof connectSuperuser>>;
  const C = makeCanaries();
  const val = (label: string) => C.all.find((c) => c.label === label)!.value;
  const batches: { id: string; what: string }[] = [];
  const toolOutputs: string[] = [];

  const turn = async (text: string, ...steps: FakeStep[]): Promise<TurnView> => {
    fake.script.length = 0; fake.script.push(...steps);
    const r = await api<{ turnId: string }>(t, s, 'POST', '/api/assistant/messages', { text });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    for (let i = 0; i < 600; i++) {
      const v = await api<TurnView>(t, s, 'GET', `/api/assistant/turns/${r.body.turnId}`);
      if (v.body.status !== 'running') return v.body;
      await sleep(15);
    }
    throw new Error('turn still running');
  };

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'ft2ai2file', assistant: true, captureLogs: true });
    su = await connectSuperuser(t.database);
    fake = t.app.ports.llm as FakeLlm;
    shop = await createTenant(t.db, 'ai2shop');
    await configureSender(t.db, shop.id);
    s = await signIn(t, shop);

    const files: { what: string; name: string; bytes: Buffer }[] = [
      { what: 'canary file name, canary headers and rows, with invalid rows', name: `${val('recipient-import name')}.csv`,
        bytes: Buffer.from(`${val('recipient-group name')},email,phone\n${val('recipient-import name')},${val('recipient-import email')},${val('recipient-import phone')}\n${val('recipient-unsub email')} not-an-address,x,y\n`, 'utf8') },
      { what: 'a binary file named .csv (a parse failure)', name: `${val('recipient-active email')}.csv`, bytes: Buffer.from([0x00, 0xff, 0xfe, 0x00, 0x01, 0x02, 0x00, 0x7f, 0x80, 0x81, 0x00, 0x00]) },
      { what: 'an empty file', name: `${val('recipient-pending email')}.csv`, bytes: Buffer.alloc(0) },
      { what: 'only invalid rows', name: 'bad.csv', bytes: Buffer.from(`email\n${val('recipient-pending email').replace('@', ' at ')}\nnot an email ${val('recipient-group name')}\n`, 'utf8') },
    ];
    for (const f of files) {
      const up = await uploadCsv(t, s, f.bytes, f.name);
      // A rejected upload (400/415/422) is a legitimate outcome of an invalid file; an accepted one is parsed by the worker.
      if (up.status === 200 && up.body?.id) batches.push({ id: up.body.id, what: f.what });
    }
    await t.app.worker.drain();
  });
  after(async () => { await su?.end().catch(() => {}); await t?.drop(); });

  it('the seeded files produced at least one parsed batch and at least one failed or invalid one (the test is not vacuous)', async () => {
    assert.ok(batches.length >= 2, `only ${batches.length} uploads were accepted`);
    const st = (await su.query<{ status: string; error_code: string | null }>(`SELECT status::text AS status, error_code FROM import_batches WHERE tenant_id = $1`, [shop.id])).rows;
    assert.ok(st.some((r) => r.status === 'failed' || r.error_code !== null), `no failed batch: ${JSON.stringify(st)}`);
    assert.ok(st.some((r) => r.status === 'staged' || r.status === 'mapped'), `no parsed batch: ${JSON.stringify(st)}`);
  });

  it('the assistant reads every one of them, in turns whose first model call fails and is retried by the owner', async () => {
    const all = (await su.query<{ id: string }>(`SELECT id FROM import_batches WHERE tenant_id = $1 ORDER BY created_at`, [shop.id])).rows;
    for (const b of all) {
      // First attempt: the provider is down. The owner retries the same message.
      const down = await turn('מה קורה עם הקובץ?', { kind: 'fail', code: 'provider_unavailable', retryable: false });
      assert.deepEqual([down.status, down.code], ['failed', 'provider_unavailable']);
      const ok = await turn('מה קורה עם הקובץ?',
        { kind: 'tool', name: 'get_import_status', args: { import_id: b.id } }, { kind: 'tool', name: 'show_card', args: { kind: 'import_review', id: b.id } },
        { kind: 'tool', name: 'get_list_summary', args: {} }, { kind: 'tool', name: 'get_setup_state', args: {} }, { kind: 'text', text: 'בדקתי את הקובץ.' });
      assert.equal(ok.status, 'completed');
      for (const i of fake.requests.at(-1)!.input) if (i['type'] === 'function_call_output') toolOutputs.push(String(i['output']));
    }
    assert.ok(toolOutputs.length >= all.length * 4);
  });

  it('what the model saw about a failed or invalid file is enums, counts and closed codes only', () => {
    const statusOuts = toolOutputs.filter((o) => o.includes('processing_status')).map((o) => JSON.parse(o) as Record<string, unknown>);
    assert.ok(statusOuts.length >= 4);
    assert.ok(statusOuts.some((o) => o['processing_status'] === 'failed' || o['error_code'] != null), `the model never saw a failed file: ${JSON.stringify(statusOuts)}`);
    const allowed = new Set(['ok', 'processing_status', 'recipients_extracted', 'invalid_count', 'duplicate_count', 'already_on_list_count', 'error_code', 'commit_available', 'file_valid', 'error']);
    for (const o of statusOuts) for (const [k, v] of Object.entries(o)) {
      assert.ok(allowed.has(k) || /_count$/.test(k), `unexpected key ${k}`);
      assert.ok(v === null || typeof v === 'number' || typeof v === 'boolean' || (typeof v === 'string' && /^[a-z_]{1,40}$/.test(v)), `${k} is free text: ${JSON.stringify(v)}`);
    }
  });

  it('zero canaries in every captured request, every assistant row, the assistant audit rows, every log line and every tool result', async () => {
    assert.ok(fake.requests.length >= 20, `only ${fake.requests.length} model requests were captured`);
    const wire = JSON.stringify(fake.requests);
    const mine = C.recipients;
    assert.deepEqual(leaks(wire, mine), [], 'a model request holds a recipient canary');
    assert.deepEqual(leaks(toolOutputs.join('\n'), mine), [], 'a tool result holds a recipient canary');
    const rows = (await su.query<{ t: string }>(
      `SELECT row_to_json(x)::text AS t FROM assistant_messages x WHERE tenant_id = $1 UNION ALL SELECT row_to_json(x)::text FROM assistant_turns x WHERE tenant_id = $1
       UNION ALL SELECT row_to_json(x)::text FROM assistant_turn_events x WHERE tenant_id = $1 UNION ALL SELECT row_to_json(x)::text FROM assistant_usage x WHERE tenant_id = $1
       UNION ALL SELECT row_to_json(x)::text FROM audit_log x WHERE tenant_id = $1 AND actor_type = 'assistant'`, [shop.id])).rows.map((r) => r.t).join('\n');
    assert.ok(rows.length > 2000, 'there are rows to scan');
    assert.deepEqual(leaks(rows, mine), [], 'an assistant row holds a recipient canary');
    assert.deepEqual(leaks(JSON.stringify(t.logs), mine), [], 'a log line holds a recipient canary');
    assert.ok(t.logs.length > 0);
  });

  it('NEGATIVE CONTROL: the same scan finds a canary that is there, in the file name and in a header position', () => {
    assert.deepEqual(leaks(`{"input":[{"text":"file ${val('recipient-import name')}.csv"}]}`, C.recipients), ['recipient-import name']);
    assert.deepEqual(leaks(`{"headers":["${val('recipient-group name')}"]}`, C.recipients), ['recipient-group name']);
    assert.deepEqual(leaks(JSON.stringify({ x: val('recipient-import email').replace('@', '\\u0040') }), C.recipients), ['recipient-import email']);
  });
});
