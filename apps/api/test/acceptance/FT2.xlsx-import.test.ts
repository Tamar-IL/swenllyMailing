/**
 * FT-2 Phase 1b: XLSX through the same pipeline (upload -> scan -> isolated parse -> staged rows),
 * plus the two QA 65 gaps: N-2 (a batch can never stick in `parsing`, for ANY failure in the insert
 * phase) and N-1 (the per-tenant capacity lock is what serialises two concurrent commits).
 * Each control below was made to fail once; see the commit message.
 */
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp, connectSuperuser } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp } from '../helpers/app.ts';
import { api } from '../helpers/dashboard.ts';
import { auditRows, subscribers } from '../helpers/assertAudit.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import { getBatch, HOUR, importOwner, mapEmailColumn, pasteBatch, readyBody, uploadCsv, type BatchView } from '../helpers/imports.ts';
import { activate, BILLING_ON, insertPlan } from '../helpers/billing.ts';
import { buildAmplifier, buildXlsx, buildZip } from '../helpers/xlsx.ts';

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
const XON = { IMPORT_XLSX_ENABLED: 'true' };

describe('XLSX import end to end', () => {
  it('an .xlsx stages like a CSV: source file_xlsx, sheet count, Hebrew, formulas as cached text, blob deleted', async () => {
    const { t, shop, owner } = await boot('x1', XON);
    const file = buildXlsx({
      hiddenFirst: [['email'], ['hidden@lists.example']], secondSheet: [['email'], ['second@lists.example']],
      rows: [['אימייל', 'שם'], ['a@lists.example', 'דני כהן'], ['b@lists.example', { f: 'HYPERLINK("http://evil.example")', v: '=cmd|calc' }]],
    });
    const up = await uploadCsv(t, owner, file, 'contacts.xlsx');
    assert.equal(up.status, 200);
    await t.app.worker.drain();
    const b = await getBatch(t, owner, up.body.id);
    assert.equal(b.status, 'staged'); assert.equal(b.rowCount, 2);
    assert.deepEqual(b.headers, ['אימייל', 'שם']);
    const [row] = await sql<{ source: string; sheet_count: number; detected_encoding: string | null }>(t, `SELECT source::text, sheet_count, detected_encoding FROM import_batches`);
    assert.deepEqual(row, { source: 'file_xlsx', sheet_count: 3, detected_encoding: null });
    const raws = (await sql<{ raw: string[] }>(t, `SELECT raw FROM import_rows ORDER BY row_no`)).map((r) => r.raw);
    assert.deepEqual(raws, [['a@lists.example', 'דני כהן'], ['b@lists.example', '=cmd|calc']]);
    assert.equal(blobCount(t), 0, 'the upload is deleted after the parse');
    const mapped = await mapEmailColumn(t, owner, b.id, { email: 0, name: 1 });
    assert.equal(mapped.counts['new'], 2);
    void shop;
  });

  it('IMPORT_XLSX_ENABLED=false refuses an xlsx with unsupported_type and parses nothing', async () => {
    const { t, owner } = await boot('x2');                       // default: off
    const up = await uploadCsv(t, owner, buildXlsx({ rows: [['email'], ['a@lists.example']] }), 'a.xlsx');
    const b = await getBatch(t, owner, up.body.id);
    assert.equal(b.status, 'failed'); assert.equal(b.errorCode, 'unsupported_type');
    assert.equal((await sql(t, `SELECT 1 FROM import_rows`)).length, 0);
  });

  it('the parse job itself re-checks the flag (a batch queued before it was turned off is not parsed)', async () => {
    const { t, owner } = await boot('x2b', XON);
    const up = await uploadCsv(t, owner, buildXlsx({ rows: [['email'], ['a@lists.example']] }), 'a.xlsx');
    (t.config.imports as { xlsxEnabled: boolean }).xlsxEnabled = false;
    await t.app.worker.drain();
    const b = await getBatch(t, owner, up.body.id);
    assert.equal(b.status, 'failed'); assert.equal(b.errorCode, 'unsupported_type');
  });

  it('hostile files end FAILED with a closed code, never stuck in parsing', async () => {
    const { t, owner } = await boot('x3', XON);
    const sheet = `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${' '.repeat(130_000_000)}</sheetData></worksheet>`;
    const cases: [string, Buffer, string][] = [
      ['macro', buildXlsx({ rows: [['email']], extraEntries: [{ name: 'xl/vbaProject.bin', data: 'x' }] }), 'macro_file'],
      ['encrypted entry', buildZip([{ name: '[Content_Types].xml', data: 'x', flags: 1 }]), 'encrypted_file'],
      ['bomb (130 MB of spaces in a ~130 KB file)', buildXlsx({ sheetXmlRaw: sheet }), 'file_too_large'],
      ['NUL via escape', buildXlsx({ rows: [['email', 'n'], ['a@lists.example', 'x_x0000_y']] }), 'parse_failed'],
      ['DOCTYPE', buildXlsx({ rows: [['email']], workbookXmlPrefix: '<!DOCTYPE x [<!ENTITY a "b">]>' }), 'parse_failed'],
      ['shared-string amplification (AppSec H-1)', buildAmplifier(300, 50, 1000), 'file_too_large'],
      ['not xlsx (ods-like zip)', buildZip([{ name: 'content.xml', data: 'x' }]), 'unsupported_type'],
    ];
    for (const [label, bytes, code] of cases) {
      const up = await uploadCsv(t, owner, bytes, 'x.xlsx');
      await t.app.worker.drain();
      const b = await getBatch(t, owner, up.body.id);
      assert.equal(b.status, 'failed', `${label}: ${b.status}`);
      assert.equal(b.errorCode, code, label);
      await api(t, owner, 'POST', `/api/imports/${up.body.id}/cancel`, {});
    }
    assert.equal(blobCount(t), 0);
  });

  it('row cap and an enforced deadline apply to XLSX too', async () => {
    const { t, owner } = await boot('x4', { ...XON, IMPORT_MAX_ROWS: '3' });
    const up = await uploadCsv(t, owner, buildXlsx({ rows: [['email'], ['a@l.example'], ['b@l.example'], ['c@l.example'], ['d@l.example']] }), 'a.xlsx');
    await t.app.worker.drain();
    assert.equal((await getBatch(t, owner, up.body.id)).errorCode, 'too_many_rows');
    const { t: t2, owner: o2 } = await boot('x4b', { ...XON, IMPORT_PARSE_TIMEOUT_MS: '1' });
    const up2 = await uploadCsv(t2, o2, buildXlsx({ rows: [['email'], ...Array.from({ length: 5000 }, (_, i) => [`u${i}@lists.example`])] }), 'a.xlsx');
    await t2.app.worker.drain();
    const b2 = await getBatch(t2, o2, up2.body.id);
    assert.equal(b2.status, 'failed'); assert.equal(b2.errorCode, 'parse_timeout');
  });

  it('size caps are per type: an xlsx may be bigger than a CSV may; a CSV over the CSV cap is still 413; a body over the XLSX cap is 413 from Content-Length', async () => {
    const { t, owner } = await boot('x5', { ...XON, IMPORT_MAX_BYTES_CSV: '2000', IMPORT_MAX_BYTES_XLSX: '20000' });
    const xlsx = buildXlsx({ rows: [['email'], ...Array.from({ length: 300 }, (_, i) => [`u${i}@lists.example`])], inline: true });
    assert.ok(xlsx.length > 2000 && xlsx.length < 20000, `${xlsx.length}`);
    assert.equal((await uploadCsv(t, owner, xlsx, 'a.xlsx')).status, 200);
    assert.equal((await uploadCsv(t, owner, Buffer.from(`email\n${'a@lists.example\n'.repeat(200)}`), 'a.csv')).status, 413);
    assert.equal((await uploadCsv(t, owner, Buffer.alloc(20000 + 200 * 1024, 0x61), 'a.xlsx')).status, 413);
    assert.equal((await sql(t, `SELECT 1 FROM import_batches WHERE status <> 'uploaded'`)).length, 0, 'refused bodies leave no batch');
  });

  it('GET /api/imports/config reports the xlsx flag and cap', async () => {
    const { t, owner } = await boot('x6', XON);
    const r = await api<{ xlsxEnabled: boolean; maxBytesXlsx: number }>(t, owner, 'GET', '/api/imports/config');
    assert.equal(r.body.xlsxEnabled, true); assert.equal(r.body.maxBytesXlsx, t.config.imports.maxBytesXlsx);
  });
});

describe('AppSec L-2: upload brake', () => {
  it('IMPORT_UPLOADS_PER_HOUR per tenant on the injected clock, then 429; the hour rolls', async () => {
    const { t, owner } = await boot('l2', { IMPORT_UPLOADS_PER_HOUR: '2', IMPORT_MAX_STAGED_PER_TENANT: '10' });
    const csv = Buffer.from('email\na@lists.example\n');
    assert.equal((await uploadCsv(t, owner, csv)).status, 200); assert.equal((await uploadCsv(t, owner, csv)).status, 200);
    assert.equal((await uploadCsv(t, owner, csv)).status, 429);
    await (t.clock as unknown as ManualClock).advance(HOUR + 1000);
    assert.equal((await uploadCsv(t, owner, csv)).status, 200);
  });
});

describe('QA 65 N-2: a batch never sticks in parsing, whatever fails in the insert phase', () => {
  it('a database error (not NUL, not a parse error) while storing rows ends FAILED parse_failed, audited, blob gone', async () => {
    const { t, shop, owner } = await boot('n2');
    await sql(t, `CREATE FUNCTION n2_boom() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected insert failure'; END $$`);
    await sql(t, `CREATE TRIGGER n2_boom BEFORE INSERT ON import_rows FOR EACH ROW EXECUTE FUNCTION n2_boom()`);
    const up = await uploadCsv(t, owner, Buffer.from('email\na@lists.example\n', 'utf8'));
    await t.app.worker.drain();
    const b = await getBatch(t, owner, up.body.id);
    assert.notEqual(b.status, 'parsing', 'stranded in parsing');
    assert.equal(b.status, 'failed'); assert.equal(b.errorCode, 'parse_failed');
    assert.ok((await auditRows(t.db, shop.id)).some((a) => a.action === 'import.parse_failed'));
    assert.equal(blobCount(t), 0);
    assert.ok(!JSON.stringify(await auditRows(t.db, shop.id)).includes('injected insert failure'), 'raw error text is never stored');
  });
});

describe('QA 65 N-1: the capacity lock is what stops two concurrent commits from both fitting', () => {
  it('two DIFFERENT ready batches (6 + 6) committed at the same instant on a 10-subscriber plan (ceiling 11): exactly one is accepted', async () => {
    const { t, shop, owner } = await boot('n1', BILLING_ON);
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
    // Widen the window between "read capacity" and "flip to committing": the flip sleeps while uncommitted,
    // so without a lock the other commit reads the same empty world. (Different batches: no shared row lock.)
    await sql(t, `CREATE FUNCTION n1_slow() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(0.6); RETURN NEW; END $$`);
    await sql(t, `CREATE TRIGGER n1_slow BEFORE UPDATE ON import_batches FOR EACH ROW WHEN (NEW.status = 'committing' AND OLD.status = 'ready') EXECUTE FUNCTION n1_slow()`);
    const [ca, cb] = await Promise.all([A, B].map((x) => api(t, owner, 'POST', `/api/imports/${x.id}/commit`, { reviewDigest: x.digest })));
    assert.deepEqual([ca!.status, cb!.status].sort(), [202, 409], `${JSON.stringify([ca!.body, cb!.body])}`);
    await sql(t, `DROP TRIGGER n1_slow ON import_batches`);
    await t.app.worker.drain();
    assert.ok((await subscribers(t.db, shop.id)).length <= 11, 'the plan ceiling held');
  });
});
