/**
 * QA gate for FT-2 Phase 1a (docs/review/63-qa-ft2-phase1a.md). Each block asserts the CORRECT
 * behaviour; a test that fails here is a reproduced bug, named in the report by its QA id.
 *
 *   QA-1  a NUL byte past the scanner's 8 KiB window must not strand a batch in 'parsing'
 *   QA-2  the same through the paste route (the scanner is skipped for pasted text)
 *   QA-3  quarantine release of every class of imported-person reply
 *   QA-4  a manual add must not switch off the first-import wave/hold of the tenant's real first import
 *   QA-5  double-click / concurrent commit of ONE batch mails each person once
 *   QA-6  two batches committed back-to-back cannot together exceed the plan's hard ceiling
 *   QA-7  boundaries on the injected clock (ready TTL, staged TTL)
 *   QA-8  small edges (header-only file, headerless single column, paste "name, address")
 */
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp } from '../helpers/app.ts';
import { api } from '../helpers/dashboard.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { auditRows, subscribers, quarantined } from '../helpers/assertAudit.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import {
  commitList, getBatch, HOUR, importOwner, jobsAfter, lastJobId, mapEmailColumn, pasteBatch, readyBody, sendAllInvites,
  uploadCsv, type BatchView,
} from '../helpers/imports.ts';
import { byteaArrayLiteral, hmacCurrent } from '../../src/lib/contactHmac.ts';
import { activate, BILLING_ON, insertPlan } from '../helpers/billing.ts';

const DAY = 24 * HOUR;
const apps: TestApp[] = [];
after(async () => { for (const a of apps) await a.drop(); });

async function boot(label: string, env: Record<string, string> = {}) {
  assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
  const t = await createTestApp({ label, clock: manualClock(), env });
  apps.push(t);
  const shop = await createTenant(t.db, 'shop');
  const owner = await importOwner(t, shop);
  return { t, shop, owner };
}
const sweep = async (t: TestApp) => { await t.app.queue.enqueueStandalone({ kind: 'purge_import_rows' }); await t.app.worker.drain(); };

describe('QA-1/QA-2: a NUL byte in a cell', () => {
  it('QA-1 upload: NUL after the first 8 KiB must end in a terminal state the owner can read, not stay "parsing"', async () => {
    const { t, owner } = await boot('qa1');
    const filler = Array.from({ length: 400 }, (_, i) => `person${i}@lists.example`).join('\n');   // > 8 KiB
    const csv = Buffer.from(`email,name\n${filler}\nlast@lists.example,Da\u0000na\n`, 'utf8');
    assert.ok(csv.length > 8192 && !csv.subarray(0, 8192).includes(0));
    const up = await uploadCsv(t, owner, csv);
    assert.equal(up.status, 200);
    await t.app.worker.drain();
    const b = await getBatch(t, owner, up.body.id);
    assert.notEqual(b.status, 'parsing', 'stranded in parsing: the parse job threw on jsonb \\u0000 and nothing recorded a failure');
    assert.ok(['staged', 'failed'].includes(b.status), `status ${b.status}`);
  });

  it('QA-2 paste: the same NUL through /api/imports/paste (no scanner on this route)', async () => {
    const { t, owner } = await boot('qa2');
    const res = await api<BatchView>(t, owner, 'POST', '/api/imports/paste', { text: 'a@lists.example\nb\u0000@lists.example' });
    await t.app.worker.drain();
    const b = await getBatch(t, owner, res.body.id);
    assert.ok(['staged', 'failed'].includes(b.status), `status ${b.status}`);
  });
});

describe('QA-3: a QUARANTINED reply from an imported person, released by the operator', () => {
  it('"לא ביקשתי" released: suppressed, zero mail, NOT on the platform block list; "כן" released: still PENDING', async () => {
    const { t, shop, owner } = await boot('qa3', { INBOUND_AUTHRESULTS_VERIFIED: 'false' });
    const emails = ['q1@lists.example', 'q2@lists.example', 'q3@lists.example', 'q4@lists.example'];
    await commitList(t, owner, emails);
    await sendAllInvites(t);
    const subs = await subscribers(t.db, shop.id);
    const tok = (e: string) => subs.find((s) => s.email === e)!.confirmToken!;
    const say = (e: string, body: string) => deliverInbound(t, { to: shop.address(`+confirm-${tok(e)}`), from: e, body, messageId: `<q-${e}-${Math.random()}>` });
    await say('q1@lists.example', 'לא ביקשתי'); await say('q2@lists.example', 'כן');
    await say('q3@lists.example', 'הסר'); await say('q4@lists.example', 'מה זה?');
    const rows = (await quarantined(t.db)).filter((r) => r.tenantId === shop.id);
    assert.equal(rows.length, 4, 'all four are quarantined by the bring-up state');
    const mark = await lastJobId(t);
    for (const r of rows) {
      const res = await api(t, owner, 'POST', `/api/inbound/quarantine/${r.id}/release`);
      assert.equal(res.status, 200, JSON.stringify(res.body));
    }
    await t.app.worker.drain();
    const after = await subscribers(t.db, shop.id);
    const st = (e: string) => after.find((s) => s.email === e)!.status;
    assert.equal(st('q1@lists.example'), 'UNSUBSCRIBED');
    assert.equal(st('q2@lists.example'), 'PENDING', 'a released כן must never confirm an owner attestation');
    assert.equal(st('q3@lists.example'), 'UNSUBSCRIBED');
    assert.equal(st('q4@lists.example'), 'PENDING');
    assert.deepEqual((await jobsAfter(t, mark)).filter((j) => j.kind === 'send_mail'), [], 'zero mail from any release');
    const ring = t.config.imports.contactHmac;
    const isBlocked = (e: string) => t.db.withTenant(shop.id, async (tx) => (await tx.query<{ b: boolean }>(
      `SELECT is_import_blocked($1::bytea[]) AS b`, [byteaArrayLiteral([hmacCurrent(ring, e).hmac])])).rows[0]!.b);
    assert.equal(await isBlocked('q1@lists.example'), false, 'a released objection must not feed the platform block list');
    void auditRows;
  });
});

describe('QA-4: the first-wave hold belongs to the first REAL import', () => {
  it('a manual add before the first file import must not exempt the file from the 100-person first wave (24 h hold)', async () => {
    const { t, shop, owner } = await boot('qa4');
    const pv = await api<{ reviewDigest: string }>(t, owner, 'POST', '/api/subscribers/manual/preview', { email: 'first@lists.example' });
    const add = await api(t, owner, 'POST', '/api/subscribers/manual', { email: 'first@lists.example', attest: true, consentBasis: 'paper_form', reviewDigest: pv.body.reviewDigest });
    assert.equal(add.status, 202); await t.app.worker.drain();
    const mark = await lastJobId(t);
    const many = Array.from({ length: 300 }, (_, i) => `bulk${i}@lists.example`);
    await commitList(t, owner, many);
    const due = await t.db.withSystem(async (tx) => (await tx.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM jobs WHERE id > $1 AND kind = 'send_mail' AND payload->>'templateId' = 'import_invite'
          AND run_after <= $2::timestamptz`, [mark, new Date(t.clock.now().getTime() + 20 * HOUR)])).rows[0]!.n);
    assert.ok(Number(due) <= 100, `${due} invites due within 20 h of a tenant's first bulk import; the first wave is 100 then a 24 h hold`);
    void shop;
  });
});

describe('QA-5: concurrent commit of one batch', () => {
  it('two simultaneous POST /commit: exactly one 202, one invite per person', async () => {
    const { t, shop, owner } = await boot('qa5');
    const staged = await pasteBatch(t, owner, ['c1@lists.example', 'c2@lists.example', 'c3@lists.example']);
    const mapped = await mapEmailColumn(t, owner, staged.id);
    const ready = await api<BatchView>(t, owner, 'POST', `/api/imports/${staged.id}/ready`, readyBody(mapped));
    const go = () => api(t, owner, 'POST', `/api/imports/${staged.id}/commit`, { reviewDigest: ready.body.reviewDigest });
    const [a, b] = await Promise.all([go(), go()]);
    assert.deepEqual([a.status, b.status].sort(), [202, 409]);
    await t.app.worker.drain(); await sendAllInvites(t);
    for (const e of ['c1@lists.example', 'c2@lists.example', 'c3@lists.example']) assert.equal(t.outbound.to(e).length, 1, e);
    assert.equal((await subscribers(t.db, shop.id)).length, 3);
  });
});

describe('QA-6: plan ceiling across two quick commits', () => {
  it('batch A (6 new) and batch B (6 new) on a 10-subscriber plan (hard ceiling 11): the second commit must be refused, or the total stay within the ceiling', async () => {
    const { t, shop, owner } = await boot('qa6', BILLING_ON);
    const plan = await insertPlan(t, { maxActiveSubscribers: 10 });
    const now = t.clock.now();
    await activate(t, shop.id, plan.id, now, new Date(now.getTime() + 30 * DAY));
    const mk = async (prefix: string) => {
      const s = await pasteBatch(t, owner, Array.from({ length: 6 }, (_, i) => `${prefix}${i}@lists.example`));
      const m = await mapEmailColumn(t, owner, s.id);
      const r = await api<BatchView>(t, owner, 'POST', `/api/imports/${s.id}/ready`, readyBody(m));
      assert.equal(r.status, 200);
      return { id: s.id, digest: r.body.reviewDigest };
    };
    const A = await mk('a'); const B = await mk('b');
    const ca = await api(t, owner, 'POST', `/api/imports/${A.id}/commit`, { reviewDigest: A.digest });
    assert.equal(ca.status, 202);
    // The commit JOB has not run yet: no subscriber exists, so B's capacity check sees zero held.
    const cb = await api(t, owner, 'POST', `/api/imports/${B.id}/commit`, { reviewDigest: B.digest });
    await t.app.worker.drain();
    const n = (await subscribers(t.db, shop.id)).length;
    const ceiling = 11;   // floor(10 * 1.10): the plan hard ceiling
    assert.ok(cb.status === 409 || n <= ceiling, `second commit answered ${cb.status}; ${n} subscribers now held on a 10-subscriber plan`);
  });
});

describe('QA-7: clock boundaries', () => {
  it('commit exactly at ready_expires_at is refused AND the sweep expires it at that same instant', async () => {
    const { t, shop, owner: first } = await boot('qa7'); let owner = first;
    const staged = await pasteBatch(t, owner, ['e1@lists.example']);
    const mapped = await mapEmailColumn(t, owner, staged.id);
    const ready = await api<BatchView>(t, owner, 'POST', `/api/imports/${staged.id}/ready`, readyBody(mapped));
    await (t.clock as ManualClock).advance(30 * DAY);                       // == ready_expires_at exactly
    owner = await importOwner(t, shop);
    const c = await api(t, owner, 'POST', `/api/imports/${staged.id}/commit`, { reviewDigest: ready.body.reviewDigest });
    await sweep(t);
    const b = await getBatch(t, owner, staged.id);
    // Either may be chosen, but they must AGREE: refused to commit => no longer a held list.
    assert.ok(c.status !== 409 || b.status === 'expired', `commit refused (409) yet the batch is still '${b.status}' with its rows and attestation`);
  });
});

describe('QA-8: small edges', () => {
  it('a header-only file stages with zero rows and cannot be committed as an empty "import"', async () => {
    const { t, owner } = await boot('qa8a');
    const up = await uploadCsv(t, owner, Buffer.from('email,name\n', 'utf8'));
    await t.app.worker.drain();
    const b = await getBatch(t, owner, up.body.id);
    assert.ok(b.status === 'failed' || b.rowCount === 0, `status ${b.status} rows ${b.rowCount}`);
  });

  it('a one-column file WITHOUT a header must not silently drop its first address', async () => {
    const { t, owner } = await boot('qa8b');
    const up = await uploadCsv(t, owner, Buffer.from('first@lists.example\nsecond@lists.example\nthird@lists.example\n', 'utf8'));
    await t.app.worker.drain();
    const b = await getBatch(t, owner, up.body.id);
    assert.equal(b.rowCount, 3, `row_count ${b.rowCount}: the first address was taken as the header`);
  });

  it('pasting "name, address" keeps the address as ONE row (the name is not a second row)', async () => {
    const { t, owner } = await boot('qa8c');
    const s = await pasteBatch(t, owner, ['Moshe Cohen, moshe@lists.example']);
    const m = await mapEmailColumn(t, owner, s.id);
    assert.deepEqual(m.counts, { new: 1 }, JSON.stringify(m.counts));
  });
});

describe('QA-9: the HMAC keyring boot interlock is WIRED, not just defined', () => {
  it('something outside contactHmac.ts and the tests calls missingKeyIds / import_hmac_key_ids_in_use', async () => {
    const { execSync } = await import('node:child_process');
    const hits = execSync(
      `grep -rln "missingKeyIds\\|import_hmac_key_ids_in_use" apps/api/src scripts --include=*.ts --include=*.sh || true`,
      { cwd: new URL('../../../..', import.meta.url).pathname }).toString().split('\n').filter((l) => l !== '' && !l.endsWith('lib/contactHmac.ts'));
    assert.ok(hits.length > 0, 'a key id the database references but the keyring no longer has silently turns every tombstone/block-list lookup into "new"');
  });
});

describe('QA-10: one clock — the send-time suppression check reads the injected clock', () => {
  it('a temporary suppression that is still in force on the injected clock stops the invite', async () => {
    const { t, shop, owner } = await boot('qa10');
    await commitList(t, owner, ['t1@lists.example', 't2@lists.example']);
    await t.db.withTenant(shop.id, (tx) => tx.query(
      `INSERT INTO suppressions (tenant_id, email, reason, permanent, expires_at) VALUES ($1,'t1@lists.example'::citext,'manual',false,$2)`,
      [shop.id, new Date(t.clock.now().getTime() + 30 * DAY)]));
    await sendAllInvites(t);                                     // 75 h on the injected clock
    assert.equal(t.outbound.to('t1@lists.example').length, 0, 'suppressed until +30 d on the injected clock, yet mailed (the check used new Date())');
    assert.equal(t.outbound.to('t2@lists.example').length, 1);
  });
});
