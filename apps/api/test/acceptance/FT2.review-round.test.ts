/**
 * FT-2 Phase 1 code-review round (docs/review/70, decisions in docs/design/24): CR-1 a refused manual add leaves nothing,
 * CR-4/CR-6 an exclusion belongs to the address, CR-5 the upload limits take a lock and a blob never outlives a rollback,
 * transient blob errors retry, the spreadsheet's own row numbers. Each control was made to fail once.
 */
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp, connectSuperuser } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp } from '../helpers/app.ts';
import { api, type Session } from '../helpers/dashboard.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import { NotFoundError, TransientError } from '../../src/lib/errors.ts';
import { getBatch, HOUR, importOwner, mapEmailColumn, pasteBatch, uploadCsv, type BatchView } from '../helpers/imports.ts';
import { activate, BILLING_ON, insertPlan, setAccount } from '../helpers/billing.ts';
import { hmacCurrent } from '../../src/lib/contactHmac.ts';
import { buildXlsx } from '../helpers/xlsx.ts';
import { manualDigest } from '../../src/domain/import/service.ts';

const DAY = 24 * HOUR;
const apps: TestApp[] = [];
after(async () => { for (const a of apps) await a.drop(); });
async function boot(label: string, env: Record<string, string> = {}) {
  assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
  const t = await createTestApp({ label, clock: manualClock(), env });
  apps.push(t);
  const shop = await createTenant(t.db, 'shop');
  return { t, shop, owner: await importOwner(t, shop) };
}
const sql = async <T>(t: TestApp, q: string, args: unknown[] = []): Promise<T[]> => {
  const c = await connectSuperuser(t.database);
  try { return (await c.query(q, args)).rows as T[]; } finally { await c.end(); }
};
const blobCount = (t: TestApp) => (t.app.ports.blobStore as unknown as { store: Map<string, Buffer> }).store.size;
type V = BatchView & Record<string, any>;
type Rows = { rows: Array<{ rowNo: number; email: string | null; class: string; excluded: boolean }> };
const rows = async (t: TestApp, o: Session, id: string, qs = '') => (await api<Rows>(t, o, 'GET', `/api/imports/${id}/rows${qs}`)).body;

describe('CR-1 / M-1: a manual add that cannot commit is refused up front, and a late refusal is rolled back whole', () => {
  const EMAIL = 'm@lists.example';
  /** The text the owner could be shown must never claim the address was saved or that invitations will go out. */
  const neverClaimsSaved = (body: unknown) => {
    const text = JSON.stringify(body);
    assert.doesNotMatch(text, /saved|added|invit|will be sent|reviewDigest|נשמר|נוספה|הזמנ/i, `a refusal must not read as success: ${text}`);
  };
  async function expectNothingLeft(t: TestApp, owner: Session) {
    assert.deepEqual(await sql(t, `SELECT 1 FROM import_batches`), [], 'no batch (so no attestation) is left');
    assert.deepEqual(await sql(t, `SELECT 1 FROM consent_records`), []);
    assert.deepEqual(await sql(t, `SELECT 1 FROM subscribers`), []);
    assert.equal((await api<{ imports: unknown[] }>(t, owner, 'GET', '/api/imports')).body.imports.length, 0);
  }
  /** M-1 up front: the preview says so, with no digest and no class; B: the commit-time backstop (a stale digest) still refuses. */
  async function refusedUpFrontAndAtCommit(t: TestApp, owner: Session, reason: string, cause?: string) {
    const pv = await api<{ commitAvailable: boolean; unavailable: { reason: string; detail?: { cause?: string } }; reviewDigest?: string; class?: string }>(
      t, owner, 'POST', '/api/subscribers/manual/preview', { email: EMAIL });
    assert.equal(pv.status, 200);
    assert.equal(pv.body.commitAvailable, false);
    assert.equal(pv.body.unavailable.reason, reason);
    if (cause) assert.equal(pv.body.unavailable.detail?.cause, cause);
    assert.equal(pv.body.reviewDigest, undefined, 'no digest, so no save step');
    assert.equal(pv.body.class, undefined);
    neverClaimsSaved(pv.body);
    const before = (await sql<{ n: string }>(t, `SELECT count(*)::text AS n FROM audit_log WHERE action = 'import.manual_refused'`))[0]!.n;
    const add = await api(t, owner, 'POST', '/api/subscribers/manual', { email: EMAIL, attest: true, consentBasis: 'paper_form', reviewDigest: manualDigest(EMAIL, null, 'new') });
    assert.equal(add.status, 409); assert.match(JSON.stringify(add.body), new RegExp(reason));
    neverClaimsSaved(add.body);
    await expectNothingLeft(t, owner);
    // the grant that was recorded inside the rolled-back batch has its refusal beside it
    assert.equal((await sql<{ n: string }>(t, `SELECT count(*)::text AS n FROM audit_log WHERE action = 'import.manual_refused'`))[0]!.n, String(Number(before) + 1));
    assert.equal((await sql<{ n: string }>(t, `SELECT count(*)::text AS n FROM audit_log WHERE action = 'import.ready'`))[0]!.n,
      (await sql<{ n: string }>(t, `SELECT count(*)::text AS n FROM audit_log WHERE action = 'import.manual_refused'`))[0]!.n, 'every ready granted for a manual add has a matching refusal');
  }
  it('flag off (commit_unavailable)', async () => {
    const { t, owner } = await boot('cr1a', { IMPORT_COMMIT_ENABLED: 'false' });
    await refusedUpFrontAndAtCommit(t, owner, 'commit_unavailable', 'flag_off');
  });
  it('trial under review (trial_review_pending), and the operator is NOT alerted about a list that does not exist', async () => {
    const { t, owner } = await boot('cr1b', BILLING_ON);
    await refusedUpFrontAndAtCommit(t, owner, 'trial_review_pending');
    assert.equal((await t.db.withSystem(async (tx) => (await tx.query(`SELECT 1 FROM jobs WHERE kind = 'send_operator_alert' AND payload->>'class' = 'import.awaiting_trial_approval'`)).rowCount)), 0);
  });
  it('billing not active (commit_unavailable, billing_inactive)', async () => {
    const { t, shop, owner } = await boot('cr1c', BILLING_ON);
    const plan = await insertPlan(t, { maxActiveSubscribers: 10 });
    await activate(t, shop.id, plan.id, t.clock.now(), new Date(t.clock.now().getTime() + 30 * DAY));
    await setAccount(t, shop.id, { state: 'suspended', suspendedAt: t.clock.now() });
    await refusedUpFrontAndAtCommit(t, owner, 'commit_unavailable', 'billing_inactive');
  });
  it('over capacity (over_capacity): the second add on a one-subscriber plan', async () => {
    const { t, shop, owner } = await boot('cr1d', BILLING_ON);
    const plan = await insertPlan(t, { maxActiveSubscribers: 1 });
    await activate(t, shop.id, plan.id, t.clock.now(), new Date(t.clock.now().getTime() + 30 * DAY));
    const add = (email: string, digest: string) => api(t, owner, 'POST', '/api/subscribers/manual', { email, attest: true, consentBasis: 'paper_form', reviewDigest: digest });
    const pv1 = await api<{ commitAvailable: boolean; reviewDigest: string }>(t, owner, 'POST', '/api/subscribers/manual/preview', { email: 'one@lists.example' });
    assert.equal(pv1.body.commitAvailable, true);
    assert.equal((await add('one@lists.example', pv1.body.reviewDigest)).status, 202);
    const before = (await sql<{ n: string }>(t, `SELECT count(*)::text AS n FROM import_batches`))[0]!.n;
    const pv2 = await api<{ commitAvailable: boolean; unavailable: { reason: string }; reviewDigest?: string }>(t, owner, 'POST', '/api/subscribers/manual/preview', { email: 'two@lists.example' });
    assert.equal(pv2.body.commitAvailable, false); assert.equal(pv2.body.unavailable.reason, 'over_capacity'); neverClaimsSaved(pv2.body);
    const second = await add('two@lists.example', manualDigest('two@lists.example', null, 'new'));
    assert.equal(second.status, 409); assert.match(JSON.stringify(second.body), /over_capacity/); neverClaimsSaved(second.body);
    assert.equal((await sql<{ n: string }>(t, `SELECT count(*)::text AS n FROM import_batches`))[0]!.n, before, 'the refused add left no batch');
    assert.deepEqual(await sql(t, `SELECT 1 FROM consent_records WHERE request_raw_text LIKE '%two@%'`), []);
  });
  it('available: the preview carries the digest and the class as before', async () => {
    const { t, owner } = await boot('cr1f');
    const pv = await api<{ commitAvailable: boolean; email: string; class: string; reviewDigest: string }>(t, owner, 'POST', '/api/subscribers/manual/preview', { email: ' M@Lists.example ' });
    assert.equal(pv.body.commitAvailable, true); assert.equal(pv.body.email, EMAIL); assert.equal(pv.body.class, 'new');
    assert.equal(pv.body.reviewDigest, manualDigest(EMAIL, null, 'new'));
  });
  it('and a retry after the cause is gone works (nothing was left to collide)', async () => {
    const { t, owner } = await boot('cr1e', { IMPORT_COMMIT_ENABLED: 'false' });
    const body = { email: EMAIL, attest: true, consentBasis: 'paper_form', reviewDigest: manualDigest(EMAIL, null, 'new') };
    assert.equal((await api(t, owner, 'POST', '/api/subscribers/manual', body)).status, 409);
    (t.config.imports as { commitEnabled: boolean }).commitEnabled = true;
    assert.equal((await api(t, owner, 'POST', '/api/subscribers/manual', body)).status, 202);
  });
});

describe('CR-4 / CR-6: an exclusion belongs to the address', () => {
  it('survives a remap (moving with the address), and is never trimmed: an address that leaves the batch and returns is still excluded', async () => {
    const { t, owner } = await boot('cr4a');
    const up = await uploadCsv(t, owner, Buffer.from('a,b\nx@l.example,y@l.example\ny@l.example,z@l.example\n')); await t.app.worker.drain();
    await mapEmailColumn(t, owner, up.body.id, { email: 0 });                           // rows: x (2), y (3)
    await api(t, owner, 'POST', `/api/imports/${up.body.id}/exclude`, { rowNo: 3, excluded: true });   // y
    const m1 = await mapEmailColumn(t, owner, up.body.id, { email: 1 }) as V;           // rows: y (2), z (3)
    assert.deepEqual((await rows(t, owner, up.body.id, '?class=new')).rows.map((r) => [r.rowNo, r.excluded]), [[2, true], [3, false]], 'y is still excluded, now on row 2');
    assert.equal(m1.counts['new'], 1);
    const gone = await mapEmailColumn(t, owner, up.body.id, { email: 0 }) as V;         // rows: x, y: y is still in the batch
    assert.equal(gone.counts['excluded'], 1);
    await api(t, owner, 'POST', `/api/imports/${up.body.id}/exclude`, { rowNo: 3, excluded: false });
    await api(t, owner, 'POST', `/api/imports/${up.body.id}/exclude`, { rowNo: 2, excluded: true });   // x
    await mapEmailColumn(t, owner, up.body.id, { email: 1 });                           // x is gone from the batch
    assert.deepEqual(await sql(t, `SELECT excluded_emails FROM import_batches`), [{ excluded_emails: ['x@l.example'] }], 'M-2: the exclusion outlives the address leaving the batch');
    const back = await mapEmailColumn(t, owner, up.body.id, { email: 0 }) as V;
    assert.equal(back.counts['new'], 1, 'x is still excluded when it returns');
    assert.equal(back.counts['excluded'], 1);
  });
  it('survives an encoding change', async () => {
    const { t, owner } = await boot('cr4b');
    const up = await uploadCsv(t, owner, Buffer.from('email,name\nx@l.example,דני\n', 'utf8')); await t.app.worker.drain();
    await mapEmailColumn(t, owner, up.body.id, { email: 0, name: 1 });
    await api(t, owner, 'POST', `/api/imports/${up.body.id}/exclude`, { rowNo: 2, excluded: true });
    assert.equal((await api(t, owner, 'POST', `/api/imports/${up.body.id}/encoding`, { encoding: 'windows-1255' })).status, 200);
    const m = await mapEmailColumn(t, owner, up.body.id, { email: 0, name: 1 }) as V;
    assert.equal(m.counts['excluded'], 1); assert.equal(m.counts['new'] ?? 0, 0);
  });
});

describe('Critic 71 minors: the exclusion audit can be reconstructed without the address', () => {
  it('records a keyed hash of the address (and its key id), never the address; restore matches the exclude', async () => {
    const { t, owner } = await boot('m71a');
    const up = await uploadCsv(t, owner, Buffer.from('email\nx@l.example\n')); await t.app.worker.drain();
    await mapEmailColumn(t, owner, up.body.id, { email: 0 });
    await api(t, owner, 'POST', `/api/imports/${up.body.id}/exclude`, { rowNo: 2, excluded: true });
    await api(t, owner, 'POST', `/api/imports/${up.body.id}/exclude`, { rowNo: 2, excluded: false });
    const ring = t.config.imports.contactHmac;
    const want = hmacCurrent(ring, 'x@l.example');
    const logged = await sql<{ action: string; detail: { rowNo: number; addressHmac: string; hmacKeyId: string } }>(t, `SELECT action, detail FROM audit_log WHERE action IN ('import.row_excluded','import.row_restored') ORDER BY occurred_at, id`);
    assert.deepEqual(logged.map((l) => l.action), ['import.row_excluded', 'import.row_restored']);
    for (const l of logged) { assert.equal(l.detail.addressHmac, want.hmac.toString('hex')); assert.equal(l.detail.hmacKeyId, want.keyId); assert.equal(l.detail.rowNo, 2); }
    assert.doesNotMatch(JSON.stringify(logged), /x@l\.example/);
  });
});

describe('CR-5: the upload limits take a lock; a blob never outlives a rollback', () => {
  async function slowInsert(t: TestApp) {
    await sql(t, `CREATE FUNCTION slow_ins() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(0.3); RETURN NEW; END $$`);
    await sql(t, `CREATE TRIGGER slow_ins BEFORE INSERT ON import_batches FOR EACH ROW EXECUTE FUNCTION slow_ins()`);
  }
  const csv = Buffer.from('email\na@lists.example\n');
  it('five concurrent uploads against a limit of 3 staged: exactly 3 pass', async () => {
    const { t, owner } = await boot('cr5a', { IMPORT_MAX_STAGED_PER_TENANT: '3' });
    await slowInsert(t);
    const res = await Promise.all([1, 2, 3, 4, 5].map(() => uploadCsv(t, owner, csv)));
    assert.deepEqual(res.map((r) => r.status).sort(), [200, 200, 200, 409, 409]);
  });
  it('five concurrent uploads against a brake of 2 per hour: exactly 2 pass', async () => {
    const { t, owner } = await boot('cr5b', { IMPORT_UPLOADS_PER_HOUR: '2', IMPORT_MAX_STAGED_PER_TENANT: '10' });
    await slowInsert(t);
    const res = await Promise.all([1, 2, 3, 4, 5].map(() => uploadCsv(t, owner, csv)));
    assert.deepEqual(res.map((r) => r.status).sort(), [200, 200, 429, 429, 429]);
  });
  it('a failure of the OUTER commit (after createFromBytes returned) leaves no blob either', async () => {
    const { t, owner } = await boot('cr5d');
    await sql(t, `CREATE FUNCTION boom() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'commit refused'; END $$`);
    await sql(t, `CREATE CONSTRAINT TRIGGER boom AFTER INSERT ON import_batches DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION boom()`);
    const up = await uploadCsv(t, owner, csv);
    assert.equal(up.status, 500);
    assert.deepEqual(await sql(t, `SELECT 1 FROM import_batches`), []);
    assert.equal(blobCount(t), 0, 'the blob did not outlive the failed commit');
  });
  it('a failure after the blob is written (queue down) leaves no blob and no batch', async () => {
    const { t, owner } = await boot('cr5c');
    const q = t.app.queue as unknown as { enqueue: (...a: unknown[]) => Promise<unknown> };
    const real = q.enqueue; q.enqueue = async () => { throw new Error('queue down'); };
    const up = await uploadCsv(t, owner, csv);
    q.enqueue = real;
    assert.equal(up.status, 500);
    assert.equal(blobCount(t), 0, 'the blob was removed');
    assert.deepEqual(await sql(t, `SELECT 1 FROM import_batches`), []);
  });
});

describe('a transient blob error is retried; only not-found is terminal', () => {
  async function run(label: string, make: () => Error | null, rounds: number) {
    const { t, owner } = await boot(label);
    const store = t.app.ports.blobStore; const realGet = store.get.bind(store);
    store.get = async (ref) => { const e = make(); if (e) throw e; return realGet(ref); };
    const up = await uploadCsv(t, owner, Buffer.from('email\na@lists.example\n'));
    const states: string[] = [];
    for (let i = 0; i < rounds; i++) { await t.app.worker.drain(); states.push((await getBatch(t, owner, up.body.id)).status); await (t.clock as ManualClock).advance(2 * HOUR); }
    return { t, owner, id: up.body.id, states };
  }
  it('one transient failure: still parsing after the first try, staged after the retry', async () => {
    let n = 0;
    const r = await run('bl1', () => (n++ === 0 ? new TransientError('fake-blob', 'outage') : null), 3);
    assert.deepEqual(r.states.slice(0, 2), ['parsing', 'staged']);
  });
  it('transient forever: bounded attempts, then FAILED (never stranded in parsing)', async () => {
    const r = await run('bl2', () => new TransientError('fake-blob', 'outage'), 10);
    assert.equal(r.states[0], 'parsing');
    const last = await getBatch(r.t, r.owner, r.id);
    assert.equal(last.status, 'failed'); assert.equal(last.errorCode, 'parse_failed');
  });
  it('not found is terminal at once: blob_missing', async () => {
    const r = await run('bl3', () => new NotFoundError('fake-blob', 'blob'), 1);
    assert.deepEqual(r.states, ['failed']);
    assert.equal((await getBatch(r.t, r.owner, r.id)).errorCode, 'blob_missing');
  });
});

describe('row numbers are the spreadsheet\'s own', () => {
  it('CSV: blank lines and a multi-line quoted cell are counted; pasted text is numbered as pasted, blank lines counted', async () => {
    const { t, owner } = await boot('rn1');
    const up = await uploadCsv(t, owner, Buffer.from('\nemail,name\n\na@l.example,"two\nlines"\n\nb@l.example,B\n')); await t.app.worker.drain();
    await mapEmailColumn(t, owner, up.body.id, { email: 0, name: 1 });
    assert.deepEqual((await rows(t, owner, up.body.id)).rows.map((r) => r.rowNo), [4, 7]);
    const pasted = await pasteBatch(t, owner, ['p@l.example', '', 'q@l.example']); await mapEmailColumn(t, owner, pasted.id);
    assert.deepEqual((await rows(t, owner, pasted.id)).rows.map((r) => r.rowNo), [1, 3], 'the blank line is row 2');
    const crlf = await pasteBatch(t, owner, ['', '', 'a@l.example, b@l.example', 'c@l.example']); await mapEmailColumn(t, owner, crlf.id);
    assert.deepEqual((await rows(t, owner, crlf.id)).rows.map((r) => [r.rowNo, r.email]), [[3, 'a@l.example'], [4, 'b@l.example'], [5, 'c@l.example']]);
  });
  it('XLSX: the sheet\'s own row numbers, gaps and empty leading rows included', async () => {
    const { t, owner } = await boot('rn2', { IMPORT_XLSX_ENABLED: 'true' });
    const x = buildXlsx({ rows: [['email'], [null], ['a@l.example'], [null, null], [null], ['b@l.example']], firstRowAt: 3 });
    const up = await uploadCsv(t, owner, x, 'a.xlsx'); await t.app.worker.drain();
    await mapEmailColumn(t, owner, up.body.id, { email: 0 });
    assert.deepEqual((await rows(t, owner, up.body.id)).rows.map((r) => r.rowNo), [5, 8]);
  });
});
