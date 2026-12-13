/**
 * FT-2 Phase 1b: the API the import screens need (doc 21 7.1-7.4): config fields, filename + sample cells,
 * per-row exclude, search, "not imported" filter, duplicate-of-row, group ticks, encoding override, the open-imports
 * list, bounce count and finish estimate, and the per-type upload cap. Each control was made to fail once.
 */
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp, connectSuperuser } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp } from '../helpers/app.ts';
import { api, type Session } from '../helpers/dashboard.ts';
import { subscribers } from '../helpers/assertAudit.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import { getBatch, importOwner, mapEmailColumn, pasteBatch, readyBody, uploadCsv, type BatchView } from '../helpers/imports.ts';
import { buildXlsx } from '../helpers/xlsx.ts';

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
type V = BatchView & Record<string, any>;
type Rows = { rows: Array<{ rowNo: number; email: string | null; class: string; excluded: boolean; duplicateOfRow: number | null; group: string | null }>; total: number };
const rows = async (t: TestApp, o: Session, id: string, qs = '') => (await api<Rows>(t, o, 'GET', `/api/imports/${id}/rows${qs}`)).body;

describe('config, filename, sample cells, open list', () => {
  it('config carries inviteGraceMinutes, pendingTtlDays, maxBytesXlsx', async () => {
    const { t, owner } = await boot('rc1');
    const c = (await api<Record<string, number>>(t, owner, 'GET', '/api/imports/config')).body;
    assert.equal(c['inviteGraceMinutes'], t.config.imports.inviteGraceMinutes);
    assert.equal(c['pendingTtlDays'], t.config.limits.pendingSubscriberTtlDays);
    assert.ok(c['maxBytesXlsx']! > 0);
  });

  it('the view names the file (no path), shows the first 3 rows per column while staged, and only to the owner tenant', async () => {
    const { t, owner } = await boot('rc2');
    const up = await uploadCsv(t, owner, Buffer.from('email,name\na@l.example,דני\nb@l.example,רות\nc@l.example,x\nd@l.example,y\n'), 'C:\\fakepath\\רשימה.csv');
    await t.app.worker.drain();
    const v = (await api<V>(t, owner, 'GET', `/api/imports/${up.body.id}`)).body;
    assert.equal(v['filename'], 'רשימה.csv');
    assert.deepEqual(v['sample'], [['a@l.example', 'דני'], ['b@l.example', 'רות'], ['c@l.example', 'x']]);
    const other = await createTenant(t.db, 'other'); const o2 = await importOwner(t, other);
    assert.equal((await api(t, o2, 'GET', `/api/imports/${up.body.id}`)).status, 404);
    await mapEmailColumn(t, owner, up.body.id);
    const mapped = (await api<V>(t, owner, 'GET', `/api/imports/${up.body.id}`)).body;
    assert.equal(mapped['sample'].length, 3, 'still shown while mapping');
    const ready = await api<V>(t, owner, 'POST', `/api/imports/${up.body.id}/ready`, readyBody(mapped));
    assert.deepEqual((await api<V>(t, owner, 'GET', `/api/imports/${up.body.id}`)).body['sample'], [], 'not after the list is saved');
    void ready;
  });

  it('GET /api/imports lists the tenant\'s open imports only', async () => {
    const { t, owner } = await boot('rc3');
    const a = await pasteBatch(t, owner, ['a@l.example']);
    const other = await createTenant(t.db, 'other'); const o2 = await importOwner(t, other);
    await pasteBatch(t, o2, ['z@l.example']);
    const list = (await api<{ imports: V[] }>(t, owner, 'GET', '/api/imports')).body.imports;
    assert.deepEqual(list.map((x) => x['id']), [a.id]);
    await api(t, owner, 'DELETE', `/api/imports/${a.id}`);
    assert.equal((await api<{ imports: V[] }>(t, owner, 'GET', '/api/imports')).body.imports.length, 0);
  });
});

describe('review table: exclude, search, filters, duplicates', () => {
  async function mapped(t: TestApp, owner: Session, emails: string[]) {
    const s = await pasteBatch(t, owner, emails); return { id: s.id, v: (await mapEmailColumn(t, owner, s.id)) as V };
  }
  it('exclude recounts and moves the digest; a stale digest is review_changed; restore puts it back; nothing excluded is ever invited', async () => {
    const { t, shop, owner } = await boot('rr1');
    const { id, v } = await mapped(t, owner, ['a@l.example', 'b@l.example', 'c@l.example']);
    assert.equal(v.counts['new'], 3);
    const ex = await api<V>(t, owner, 'POST', `/api/imports/${id}/exclude`, { rowNo: 2, excluded: true });
    assert.equal(ex.status, 200); assert.equal(ex.body.counts['new'], 2); assert.equal(ex.body.counts['excluded'], 1);
    assert.notEqual(ex.body.reviewDigest, v.reviewDigest);
    const stale = await api(t, owner, 'POST', `/api/imports/${id}/ready`, readyBody(v));
    assert.equal(stale.status, 409); assert.match(JSON.stringify(stale.body), /review_changed/);
    const tab = await rows(t, owner, id, '?class=new');
    assert.deepEqual(tab.rows.map((r) => [r.rowNo, r.excluded]), [[1, false], [2, true], [3, false]], 'excluded rows stay in the tab, flagged, so they can be put back');
    const ready = await api<V>(t, owner, 'POST', `/api/imports/${id}/ready`, readyBody(ex.body));
    assert.equal(ready.status, 200);
    const commit = await api(t, owner, 'POST', `/api/imports/${id}/commit`, { reviewDigest: ready.body.reviewDigest });
    assert.equal(commit.status, 202);
    assert.equal((await api(t, owner, 'POST', `/api/imports/${id}/exclude`, { rowNo: 1, excluded: true })).status, 409, 'after the list is saved the review is closed');
    await t.app.worker.drain();
    assert.deepEqual((await subscribers(t.db, shop.id)).map((s) => s.email).sort(), ['a@l.example', 'c@l.example']);
    const { t: t2, owner: o2 } = await boot('rr1b');
    const b2 = await mapped(t2, o2, ['a@l.example', 'b@l.example']);
    await api(t2, o2, 'POST', `/api/imports/${b2.id}/exclude`, { rowNo: 1, excluded: true });
    const back = await api<V>(t2, o2, 'POST', `/api/imports/${b2.id}/exclude`, { rowNo: 1, excluded: false });
    assert.equal(back.body.counts['new'], 2); assert.equal(back.body.reviewDigest, b2.v.reviewDigest, 'restore returns to the same digest');
  });

  it('exclude refusals: wrong state, already-refused row, missing row, bad body; and a duplicate takes the excluded row\'s place', async () => {
    const { t, owner } = await boot('rr2');
    const { id } = await mapped(t, owner, ['a@l.example', 'a@l.example', 'bad']);
    assert.equal((await api(t, owner, 'POST', `/api/imports/${id}/exclude`, { rowNo: 2, excluded: true })).status, 409, 'a duplicate is already not imported');
    assert.equal((await api(t, owner, 'POST', `/api/imports/${id}/exclude`, { rowNo: 3, excluded: true })).status, 409);
    assert.equal((await api(t, owner, 'POST', `/api/imports/${id}/exclude`, { rowNo: 99, excluded: true })).status, 404);
    assert.equal((await api(t, owner, 'POST', `/api/imports/${id}/exclude`, { rowNo: 'x', excluded: true })).status, 400);
    const ex = await api<V>(t, owner, 'POST', `/api/imports/${id}/exclude`, { rowNo: 1, excluded: true });
    assert.equal(ex.body.counts['new'] ?? 0, 0, 'CR-4: excluding an address excludes every row of it, its duplicate is not invited either');
    assert.equal(ex.body.counts['excluded'], 2);
    assert.deepEqual((await rows(t, owner, id, '?class=new')).rows.map((r) => [r.rowNo, r.excluded]), [[1, true], [2, true]]);
    assert.equal((await api(t, owner, 'POST', `/api/imports/${id}/exclude`, { rowNo: 1, excluded: true })).status, 200, 'idempotent');
    const back = await api<V>(t, owner, 'POST', `/api/imports/${id}/exclude`, { rowNo: 2, excluded: false });   // restore through the duplicate's row
    assert.equal(back.body.counts['new'], 1); assert.equal(back.body.counts['duplicate_in_file'], 1); assert.equal(back.body.counts['excluded'] ?? 0, 0, 'restoring restores every row of the address');
    const staged = await pasteBatch(t, owner, ['q@l.example']);
    assert.equal((await api(t, owner, 'POST', `/api/imports/${staged.id}/exclude`, { rowNo: 1, excluded: true })).status, 409, 'not mapped yet');
  });

  it('search matches address or name, escapes wildcards; not_imported is every refused class; the dup reason names the first row', async () => {
    const { t, owner } = await boot('rr3');
    const up = await uploadCsv(t, owner, Buffer.from('email,name\nfoo@l.example,Dana\nbar_x@l.example,Moshe\nfoo@l.example,Dup\nnotanaddress,X\ninfo@l.example,Role\n'));
    await t.app.worker.drain();
    await mapEmailColumn(t, owner, up.body.id, { email: 0, name: 1 });
    assert.deepEqual((await rows(t, owner, up.body.id, '?q=FOO')).rows.map((r) => r.rowNo), [2, 4]);
    assert.deepEqual((await rows(t, owner, up.body.id, '?q=dana')).rows.map((r) => r.rowNo), [2]);
    assert.deepEqual((await rows(t, owner, up.body.id, '?q=r_x')).rows.map((r) => r.rowNo), [3]);
    assert.deepEqual((await rows(t, owner, up.body.id, '?q=%25')).rows, [], 'a literal % is not a wildcard');
    assert.deepEqual((await rows(t, owner, up.body.id, '?q=b_r')).rows, [], 'a literal _ is not a wildcard');
    assert.equal((await api(t, owner, 'GET', `/api/imports/${up.body.id}/rows?q=${'x'.repeat(101)}`)).status, 400);
    const no = await rows(t, owner, up.body.id, '?class=not_imported');
    assert.deepEqual(no.rows.map((r) => [r.rowNo, r.class]), [[4, 'duplicate_in_file'], [5, 'invalid_syntax'], [6, 'role_address']]);
    assert.equal(no.total, 3);
    assert.equal(no.rows[0]!.duplicateOfRow, 2, 'names the first row, in the file\'s own numbering (the header is row 1)'); assert.equal(no.rows[1]!.duplicateOfRow, null);
    assert.deepEqual((await rows(t, owner, up.body.id, '?class=new')).rows.map((r) => r.rowNo), [2, 3]);
  });
});

describe('group ticks and encoding override', () => {
  it('unticked file groups join no group; the tick set is part of the digest; panel flags reserved names and existing groups', async () => {
    const { t, shop, owner } = await boot('rg1');
    await t.db.withTenant(shop.id, (tx) => tx.query(`INSERT INTO groups (tenant_id, name, name_origin, owner_saved_at) VALUES ($1,'ספקים','owner_typed', now())`, [shop.id]));
    const up = await uploadCsv(t, owner, Buffer.from('email,group\na@l.example,לקוחות\nb@l.example,לקוחות\nc@l.example,ספקים\nd@l.example,כולם\ne@l.example,\n'));
    await t.app.worker.drain();
    const m = await mapEmailColumn(t, owner, up.body.id, { email: 0, group: 1 }) as V;
    const panel = (await api<{ groups: Array<{ value: string; count: number; reserved: boolean; existing: boolean; skipped: boolean }> }>(t, owner, 'GET', `/api/imports/${up.body.id}/groups`)).body.groups;
    assert.deepEqual(panel.map((g) => [g.value, g.count, g.reserved, g.existing, g.skipped]), [['לקוחות', 2, false, false, false], ['כולם', 1, true, false, false], ['ספקים', 1, false, true, false]]);
    assert.equal((await api(t, owner, 'POST', `/api/imports/${up.body.id}/groups`, { skip: ['nope'] })).status, 400);
    const set = await api<V>(t, owner, 'POST', `/api/imports/${up.body.id}/groups`, { skip: ['לקוחות'] });
    assert.equal(set.status, 200); assert.notEqual(set.body.reviewDigest, m.reviewDigest);
    const ready = await api<V>(t, owner, 'POST', `/api/imports/${up.body.id}/ready`, readyBody(set.body));
    assert.equal(ready.status, 200);
    await api(t, owner, 'POST', `/api/imports/${up.body.id}/commit`, { reviewDigest: ready.body.reviewDigest });
    await t.app.worker.drain();
    const members = await sql<{ name: string; email: string }>(t, `SELECT g.name, s.email::text AS email FROM group_members gm JOIN groups g ON g.id = gm.group_id JOIN subscribers s ON s.id = gm.subscriber_id ORDER BY 2`);
    assert.ok(!members.some((x) => x.name === 'לקוחות'), 'the unticked group was not created or joined');
    assert.deepEqual(members.map((x) => x.email), ['c@l.example', 'd@l.example']);
  });

  it('encoding override re-decodes the stored cells, is reversible, resets the mapping, and refuses what cannot be right', async () => {
    const { t, owner } = await boot('re1');
    const text = 'email,name\na@l.example,דני כהן\n';
    const up = await uploadCsv(t, owner, Buffer.from(text, 'utf8'));
    await t.app.worker.drain();
    await mapEmailColumn(t, owner, up.body.id, { email: 0, name: 1 });
    const bad = await api<V>(t, owner, 'POST', `/api/imports/${up.body.id}/encoding`, { encoding: 'windows-1255' });
    assert.equal(bad.status, 200); assert.notDeepEqual(bad.body['sample'], [['a@l.example', 'דני כהן']], 'the response carries the re-read sample'); assert.equal(bad.body.status, 'staged'); assert.equal(bad.body.detectedEncoding, 'windows-1255'); assert.equal(bad.body.mapping, null);
    const garbled = (await sql<{ raw: string[] }>(t, `SELECT raw FROM import_rows`))[0]!.raw[1];
    assert.notEqual(garbled, 'דני כהן');
    const back = await api<V>(t, owner, 'POST', `/api/imports/${up.body.id}/encoding`, { encoding: 'utf-8' });
    assert.equal(back.status, 200);
    assert.equal((await sql<{ raw: string[] }>(t, `SELECT raw FROM import_rows`))[0]!.raw[1], 'דני כהן', 'round trip is exact');
    assert.deepEqual(back.body.headers, ['email', 'name']);
    assert.equal((await api(t, owner, 'POST', `/api/imports/${up.body.id}/encoding`, { encoding: 'utf-8' })).status, 200, 'same encoding is a no-op');
    assert.equal((await api(t, owner, 'POST', `/api/imports/${up.body.id}/encoding`, { encoding: 'koi8' })).status, 400);
    // A Windows-1255 file is not valid UTF-8: forcing utf-8 is refused and nothing changes.
    const cp = Buffer.concat([Buffer.from('email,name\na@l.example,'), Buffer.from([0xe3, 0xe0, 0xe9]), Buffer.from('\n')]);
    const up2 = await uploadCsv(t, owner, cp); await t.app.worker.drain();
    assert.equal((await getBatch(t, owner, up2.body.id) as V).detectedEncoding, 'windows-1255');
    const refused = await api(t, owner, 'POST', `/api/imports/${up2.body.id}/encoding`, { encoding: 'utf-8' });
    assert.equal(refused.status, 409); assert.match(JSON.stringify(refused.body), /encoding_invalid/);
    // XLSX and pasted text have no encoding to override.
    const x = await boot('re1x', { IMPORT_XLSX_ENABLED: 'true' });
    const ux = await uploadCsv(x.t, x.owner, buildXlsx({ rows: [['email'], ['a@l.example']] }), 'a.xlsx'); await x.t.app.worker.drain();
    assert.equal((await api(x.t, x.owner, 'POST', `/api/imports/${ux.body.id}/encoding`, { encoding: 'windows-1255' })).status, 409);
  });
});

describe('progress: bounces and finish estimate; upload caps', () => {
  it('estimatedFinishAt is the last scheduled invite while some are unsent, null when done, halted or overdue; bounces is exposed', async () => {
    const { t, owner } = await boot('rp1');
    const emails = Array.from({ length: 130 }, (_, i) => `p${i}@l.example`);
    const s = await pasteBatch(t, owner, emails); const m = await mapEmailColumn(t, owner, s.id);
    const ready = await api<V>(t, owner, 'POST', `/api/imports/${s.id}/ready`, readyBody(m));
    await api(t, owner, 'POST', `/api/imports/${s.id}/commit`, { reviewDigest: ready.body.reviewDigest });
    await t.app.worker.drain();
    const v = (await api<V>(t, owner, 'GET', `/api/imports/${s.id}`)).body;
    const due = (await sql<{ d: Date }>(t, `SELECT last_invite_due_at AS d FROM import_batches`))[0]!.d;
    assert.equal(v['progress'].estimatedFinishAt, due.toISOString());
    assert.equal(v['progress'].bounces, 0);
    await sql(t, `UPDATE import_batches SET bounces = 2`);
    assert.equal(((await api<V>(t, owner, 'GET', `/api/imports/${s.id}`)).body)['progress'].bounces, 2);
    await sql(t, `UPDATE import_batches SET status = 'halted', halted_at = now(), halt_reason = 'operator'`);
    assert.equal(((await api<V>(t, owner, 'GET', `/api/imports/${s.id}`)).body)['progress'].estimatedFinishAt, null, 'halted: no estimate');
    await sql(t, `UPDATE import_batches SET status = 'committing'`);
    await (t.clock as unknown as ManualClock).advance(due.getTime() - t.clock.now().getTime() + 1000);
    assert.equal(((await api<V>(t, owner, 'GET', `/api/imports/${s.id}`)).body)['progress'].estimatedFinishAt, null, 'overdue: cannot say');
  });

  it('?kind=csv enforces the CSV cap from Content-Length (before buffering); a valid xlsx with the flag off is unsupported_type, not 413', async () => {
    const { t, owner } = await boot('rp2', { IMPORT_MAX_BYTES_CSV: '2000', IMPORT_MAX_BYTES_XLSX: '200000' });
    const post = (qs: string, n: number) => t.app.http.inject({ method: 'POST', url: `/api/imports${qs}`,
      headers: { 'content-type': 'application/octet-stream', cookie: owner.cookie, 'x-swenlly-csrf': owner.csrfToken }, payload: Buffer.alloc(n, 0x61) });
    assert.equal((await post('?kind=csv', 70_000)).statusCode, 413, 'declared csv over its cap');
    assert.equal((await post('', 70_000)).statusCode, 400, 'undeclared: only the overall cap applies (and this is not multipart)');
    assert.equal((await post('?kind=xlsx', 70_000)).statusCode, 400, 'declared xlsx has the larger cap');
    const big = buildXlsx({ rows: [['email'], ...Array.from({ length: 400 }, (_, i) => [`u${i}@lists.example`])], inline: true });
    assert.ok(big.length > 2000);
    const up = await uploadCsv(t, owner, big, 'a.xlsx');           // flag off by default
    assert.equal(up.status, 200);
    assert.equal((await getBatch(t, owner, up.body.id)).errorCode, 'unsupported_type');
  });
});

describe('AppSec 68 lows', () => {
  it('L-1: a huge ?page= is an empty page, not a 500', async () => {
    const { t, owner } = await boot('l68a');
    const s = await pasteBatch(t, owner, ['a@l.example']); await mapEmailColumn(t, owner, s.id);
    for (const page of ['1e30', '99999999999999999999', '9007199254740993', '10001']) {
      const r = await api<Rows>(t, owner, 'GET', `/api/imports/${s.id}/rows?page=${page}`);
      assert.equal(r.status, 200, page); assert.deepEqual(r.body.rows, [], page);
    }
    assert.equal((await rows(t, owner, s.id, '?page=1')).rows.length, 1);
  });

  it('L-2: every dashboard response (import data, subscribers, errors) is Cache-Control: no-store', async () => {
    const { t, owner } = await boot('l68b');
    const s = await pasteBatch(t, owner, ['a@l.example']);
    for (const url of ['/api/imports/config', '/api/imports', `/api/imports/${s.id}`, `/api/imports/${s.id}/rows`, '/api/subscribers', '/api/imports/00000000-0000-0000-0000-000000000000']) {
      const res = await t.app.http.inject({ method: 'GET', url, headers: { cookie: owner.cookie } });
      assert.equal(res.headers['cache-control'], 'no-store', `${url} (${res.statusCode})`);
    }
  });

  it('L-3: the encoding override is exact or refused. Normalised text (non-canonical niqqud order, bidi marks) cannot be recovered, so it is refused and nothing changes; canonical niqqud round-trips exactly', async () => {
    const { t, owner } = await boot('l68c');
    const canonical = 'שָׁלוֹם';                                   // shin, shin-dot after qamats: already in NFC order
    const ok = await uploadCsv(t, owner, Buffer.from(`email,name\na@l.example,${canonical.normalize('NFC')}\n`, 'utf8')); await t.app.worker.drain();
    const there = await api(t, owner, 'POST', `/api/imports/${ok.body.id}/encoding`, { encoding: 'windows-1255' });
    assert.equal(there.status, 200);
    const back = await api(t, owner, 'POST', `/api/imports/${ok.body.id}/encoding`, { encoding: 'utf-8' });
    assert.equal(back.status, 200);
    assert.equal((await sql<{ raw: string[] }>(t, `SELECT raw FROM import_rows WHERE batch_id = $1`, [ok.body.id]))[0]!.raw[1], canonical.normalize('NFC'));
    for (const [label, name] of [['non-canonical niqqud order (dagesh after shin-dot)', 'שּׁ'], ['bidi mark', 'דני‏']] as const) {
      const up = await uploadCsv(t, owner, Buffer.from(`email,name\nb@l.example,${name}\n`, 'utf8')); await t.app.worker.drain();
      assert.notEqual(name.normalize('NFC') + '', '', label);
      const before = await sql(t, `SELECT raw FROM import_rows WHERE batch_id = $1`, [up.body.id]);
      const r = await api(t, owner, 'POST', `/api/imports/${up.body.id}/encoding`, { encoding: 'windows-1255' });
      assert.equal(r.status, 409, label); assert.match(JSON.stringify(r.body), /encoding_inexact/);
      assert.deepEqual(await sql(t, `SELECT raw FROM import_rows WHERE batch_id = $1`, [up.body.id]), before, 'nothing changed');
      assert.equal((await getBatch(t, owner, up.body.id)).status, 'staged');
    }
  });
});
