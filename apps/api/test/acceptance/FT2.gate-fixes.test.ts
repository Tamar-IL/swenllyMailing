/**
 * FT-2 Phase 1a gate fix round (docs/review/63 QA, 64 AppSec; decisions in docs/design/24 last section).
 * Each block is a control that was missing or unwired; every one was made to fail once (see the
 * commit messages). Reproductions QA-1..QA-10 live in QA63.import-phase1a.test.ts.
 */
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { cpuTimer } from '../helpers/cpu.ts';
import { createHash } from 'node:crypto';
import { clusterIsUp, connectSuperuser } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp } from '../helpers/app.ts';
import { api } from '../helpers/dashboard.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { anomalies, auditRows, subscribers } from '../helpers/assertAudit.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import { ConfigError } from '../../src/lib/errors.ts';
import {
  commitList, getBatch, HOUR, importOwner, jobsAfter, lastJobId, mapEmailColumn, pasteBatch, readyBody, sendAllInvites, uploadCsv, type BatchView,
} from '../helpers/imports.ts';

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
const sweep = async (t: TestApp) => { await t.app.queue.enqueueStandalone({ kind: 'purge_import_rows' }); await t.app.worker.drain(); };
const sql = async <T>(t: TestApp, q: string, args: unknown[] = []): Promise<T[]> => {
  const c = await connectSuperuser(t.database);
  try { return (await c.query(q, args)).rows as T[]; } finally { await c.end(); }
};

describe('B-1 / M-2: the HMAC keyring boot interlock is wired', () => {
  it('boot REFUSES (ConfigError) when the database references a key id the keyring lost; passes when it is present', async () => {
    const { t, shop } = await boot('gfkeyring');
    await t.app.preflight();                                         // a clean database boots
    await sql(t, `INSERT INTO contact_attempts (tenant_id, email_hmac, key_id, first_invited_at, source, retain_until)
                  VALUES ($1, decode('00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff', 'hex'), 'retired-key', $2, 'import', $3)`, [shop.id, t.clock.now(), new Date(t.clock.now().getTime() + 30 * DAY)]);
    await assert.rejects(t.app.preflight(), (e: unknown) => e instanceof ConfigError && /retired-key/.test(e.message));
    await sql(t, `DELETE FROM contact_attempts WHERE key_id = 'retired-key'`);
    await t.app.preflight();
  });
});

describe('H-1: import blobs are scoped to tenant and batch', () => {
  it('a tenant cannot delete another tenant\'s content-addressed blob by uploading the same bytes', async () => {
    const { t, owner } = await boot('gfblob');
    const bytes = Buffer.from('email\nvictim-shared-file@lists.example\n', 'utf8');
    const shared = await t.app.ports.blobStore.put(bytes);             // another tenant's file: the global key
    const up = await uploadCsv(t, owner, bytes);
    assert.equal(up.status, 200);
    await t.app.worker.drain();
    assert.equal((await getBatch(t, owner, up.body.id)).status, 'staged');
    assert.deepEqual(await t.app.ports.blobStore.get({ key: shared.key }), bytes, 'the other tenant\'s blob survived our parse');
    const mine = await t.app.ports.blobStore.get({ key: `scoped/${'0'.repeat(8)}-0000-0000-0000-${'0'.repeat(12)}/${'0'.repeat(8)}-0000-0000-0000-${'0'.repeat(12)}/${createHash('sha256').update(bytes).digest('hex')}` }).catch(() => null);
    assert.equal(mine, null);
    const keys = [...(t.app.ports.blobStore as unknown as { store: Map<string, Buffer> }).store.keys()];
    assert.deepEqual(keys, [shared.key], 'our own scoped copy is gone after the parse; only the shared blob remains');
  });
});

describe('H-2: parse limits are enforced, early and in isolation', () => {
  it('an enforced timeout ends the batch FAILED with parse_timeout (never stuck in parsing)', async () => {
    const { t, owner } = await boot('gftimeout', { IMPORT_PARSE_TIMEOUT_MS: '1' });
    const up = await uploadCsv(t, owner, Buffer.from(`email\n${'a@lists.example\n'.repeat(2000)}`, 'utf8'));
    await t.app.worker.drain();
    const b = await getBatch(t, owner, up.body.id);
    assert.equal(b.status, 'failed'); assert.equal(b.errorCode, 'parse_timeout');
  });

  it('2.5M one-cell rows fail fast with too_many_rows', async () => {
    const { t, owner } = await boot('gfrows');
    const cost = cpuTimer();
    const up = await uploadCsv(t, owner, Buffer.from(`email\n${'a\n'.repeat(2_490_000)}`, 'utf8'));
    await t.app.worker.drain();
    const b = await getBatch(t, owner, up.body.id);
    assert.equal(b.errorCode, 'too_many_rows');
    const ms = cost(); assert.ok(ms < 5000, `${ms} ms`);
  });

  it('a body far over the cap is refused 413 from Content-Length, before it is buffered', async () => {
    const { t, owner } = await boot('gfclen');
    const res = await uploadCsv(t, owner, Buffer.alloc(Math.max(t.config.imports.maxBytesCsv, t.config.imports.maxBytesXlsx) + 200 * 1024, 0x61));
    assert.equal(res.status, 413);
    assert.equal((await sql(t, `SELECT 1 FROM import_batches`)).length, 0, 'no batch row for a refused body');
  });
});

describe('M-3: manual preview is metered and audited', () => {
  it('20 previews per hour per tenant, then 429; each is audited; the hour rolls on the injected clock', async () => {
    const { t, shop, owner: first } = await boot('gfpreview'); let owner = first;
    for (let i = 0; i < 20; i++) {
      const r = await api(t, owner, 'POST', '/api/subscribers/manual/preview', { email: `p${i}@lists.example` });
      assert.equal(r.status, 200, `preview ${i}`);
    }
    const over = await api(t, owner, 'POST', '/api/subscribers/manual/preview', { email: 'p21@lists.example' });
    assert.equal(over.status, 429); assert.match(JSON.stringify(over.body), /rate_limited/);
    assert.equal((await auditRows(t.db, shop.id)).filter((a) => a.action === 'import.manual_previewed').length, 20);
    await (t.clock as ManualClock).advance(HOUR + 1000);
    owner = await importOwner(t, shop);
    assert.equal((await api(t, owner, 'POST', '/api/subscribers/manual/preview', { email: 'again@lists.example' })).status, 200);
  });

  it('a manual add with a forged digest is the same oracle and counts against the same budget', async () => {
    const { t, owner } = await boot('gfmanualoracle', { IMPORT_MANUAL_PREVIEW_PER_HOUR: '2' });
    const body = { email: 'x@lists.example', attest: true, consentBasis: 'paper_form', reviewDigest: 'f'.repeat(64) };
    assert.equal((await api(t, owner, 'POST', '/api/subscribers/manual', body)).status, 409);
    assert.equal((await api(t, owner, 'POST', '/api/subscribers/manual', body)).status, 409);
    assert.equal((await api(t, owner, 'POST', '/api/subscribers/manual', body)).status, 429);
  });
});

describe('QA M-1: first wave is defined on bulk first contact', () => {
  it('a manual add before the first file does not count as a prior import', async () => {
    // Asserted end to end by QA63 QA-4; here the converse: a REAL earlier bulk import does end the hold.
    const { t, owner } = await boot('gffirstwave');
    await commitList(t, owner, Array.from({ length: 120 }, (_, i) => `one${i}@lists.example`));
    const mark = await lastJobId(t);
    await commitList(t, owner, Array.from({ length: 300 }, (_, i) => `two${i}@lists.example`));
    const due = (await t.db.withSystem(async (tx) => (await tx.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM jobs WHERE id > $1 AND kind = 'send_mail' AND payload->>'templateId' = 'import_invite'
          AND run_after <= $2::timestamptz`, [mark, new Date(t.clock.now().getTime() + 20 * HOUR)])).rows[0]!.n));
    assert.ok(Number(due) > 100, `the second bulk import is not a first wave (${due} due)`);
  });
});

describe('tombstones are written for invites actually SENT', () => {
  it('a halted batch tombstones only the invites that went out; its unsent addresses stay re-importable', async () => {
    const { t, owner } = await boot('gftomb');
    const emails = Array.from({ length: 130 }, (_, i) => `h${i}@lists.example`);
    const b = await commitList(t, owner, emails);          // first import: a first wave goes out now, the rest after the hold
    const sent = async () => Number((await sql<{ n: string }>(t, `SELECT count(*)::text AS n FROM outbound_sends WHERE template_id = 'import_invite'`))[0]!.n);
    const tombs = async () => Number((await sql<{ n: string }>(t, `SELECT count(*)::text AS n FROM contact_attempts`))[0]!.n);
    await (t.clock as ManualClock).advance(20 * 60_000);       // past the invite grace window
    await t.app.worker.drain();
    const first = await sent();
    assert.ok(first > 0 && first < 130, `first wave only (${first})`);
    assert.equal(await tombs(), first, 'one tombstone per invite actually sent, none for the held rest');
    await sql(t, `UPDATE import_batches SET status = 'halted', halted_at = now(), halt_reason = 'operator' WHERE id = $1`, [b.id]);
    await sendAllInvites(t);
    assert.equal(await sent(), first, 'a halted batch mails nobody more');
    assert.equal(await tombs(), first, 'and tombstones nobody more');
  });
});

describe('M-2 / L-2: capacity is reserved; the digest binds WHICH rows', () => {
  it('swapping which address is invitable with identical counts is review_changed', async () => {
    const { t, shop, owner } = await boot('gfdigest');
    await t.db.withTenant(shop.id, (tx) => tx.query(`INSERT INTO suppressions (tenant_id, email, reason, permanent) VALUES ($1,'a@lists.example'::citext,'complaint',true)`, [shop.id]));
    const staged = await pasteBatch(t, owner, ['a@lists.example', 'b@lists.example']);
    const mapped = await mapEmailColumn(t, owner, staged.id);
    assert.deepEqual(mapped.counts, { not_invitable: 1, new: 1 });
    await t.db.withTenant(shop.id, async (tx) => {
      await tx.query(`DELETE FROM suppressions WHERE email = 'a@lists.example'`);
      await tx.query(`INSERT INTO suppressions (tenant_id, email, reason, permanent) VALUES ($1,'b@lists.example'::citext,'complaint',true)`, [shop.id]);
    });
    const res = await api(t, owner, 'POST', `/api/imports/${staged.id}/ready`, readyBody(mapped));
    assert.equal(res.status, 409); assert.match(JSON.stringify(res.body), /review_changed/);
  });
});

describe('M-4 / M-5: low-confirmation flag and the day-23 reminder, end to end', () => {
  it('flags once, 7 days after the last invite, when confirmations are under the threshold; not at exactly 20%', async () => {
    const { t, shop, owner: first } = await boot('gflow'); let owner = first;
    const emails = Array.from({ length: 10 }, (_, i) => `lc${i}@lists.example`);
    await commitList(t, owner, emails);
    await sendAllInvites(t);
    const subs = await subscribers(t.db, shop.id);
    const say = (e: string) => deliverInbound(t, { to: shop.address(`+confirm-${subs.find((s) => s.email === e)!.confirmToken}`), from: e, body: 'כן', messageId: `<lc-${e}>` });
    await say(emails[0]!); await say(emails[1]!);                      // 2 of 10 = exactly 20%: NOT low
    const lastDue = new Date((await sql<{ d: Date }>(t, `SELECT last_invite_due_at AS d FROM import_batches`))[0]!.d);
    const mark = await lastJobId(t);
    const alerts = async () => (await jobsAfter(t, mark)).filter((j) => j.kind === 'send_operator_alert').length;

    await (t.clock as ManualClock).advance(lastDue.getTime() + 7 * DAY - t.clock.now().getTime());   // exactly 7 days
    await sweep(t);
    assert.equal(await alerts(), 0, '20% is not under 20%');

    await sql(t, `UPDATE import_batches SET confirmed = 1`);           // 10%: low
    await (t.clock as ManualClock).advance(-1000);                      // 1 s short of 7 days: not yet
    await sweep(t);
    assert.equal(await alerts(), 0, 'not before 7 days');
    await (t.clock as ManualClock).advance(2000);
    await sweep(t);
    assert.equal(await alerts(), 1, 'flagged');
    await sweep(t);
    assert.equal(await alerts(), 1, 'once per batch');
    assert.ok((await auditRows(t.db, shop.id)).some((a) => a.action === 'import.low_confirmation'));
    owner = owner;
  });

  it('a held list gets ONE notice 7 days before it is deleted (day 23), none earlier', async () => {
    const { t, owner, shop } = await boot('gfremind', { IMPORT_COMMIT_ENABLED: 'false' });
    const staged = await pasteBatch(t, owner, ['r@lists.example']);
    const mapped = await mapEmailColumn(t, owner, staged.id);
    const ready = await api<BatchView>(t, owner, 'POST', `/api/imports/${staged.id}/ready`, readyBody(mapped));
    assert.equal(ready.status, 200);
    const kinds = async () => (await anomalies(t.db)).filter((a) => a.kind === 'import.ready_expiring').length;
    await (t.clock as ManualClock).advance(23 * DAY - 1000);
    await sweep(t);
    assert.equal(await kinds(), 0, 'not before day 23');
    await (t.clock as ManualClock).advance(1000);
    await sweep(t);
    assert.equal(await kinds(), 1, 'at expiry minus 7 days');
    await (t.clock as ManualClock).advance(DAY);
    await sweep(t);
    assert.equal(await kinds(), 1, 'once per batch');
    void shop;
  });
});

describe('L-1: a parse that was superseded does not resurrect the batch', () => {
  it('a batch cancelled while its parse is running stays cancelled and keeps no rows', async () => {
    const { t, shop, owner } = await boot('gfsuper');
    const store = t.app.ports.blobStore;
    const realGet = store.get.bind(store);
    store.get = async (ref) => {
      await t.db.withTenant(shop.id, (tx) => tx.query(`UPDATE import_batches SET status = 'cancelled' WHERE status = 'parsing'`));
      return realGet(ref);
    };
    const up = await uploadCsv(t, owner, Buffer.from('email\na@lists.example\n', 'utf8'));
    await t.app.worker.drain();
    store.get = realGet;
    assert.equal((await getBatch(t, owner, up.body.id)).status, 'cancelled');
    assert.equal((await sql(t, `SELECT 1 FROM import_rows`)).length, 0);
  });
});
