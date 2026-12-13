/**
 * FT-2 Phase 1a — the import API and its lifecycle, end to end through the real routes and jobs.
 *
 * What each block pins:
 *   R1   the rows API never names why an address will not be invited (and says it identically)
 *   R6   the consent basis is a closed enum (verbal -> 400 on BOTH routes); the review digest binds
 *        what the owner saw to what is committed (409 review_changed)
 *   O12  the Windows-1255 fixture decodes; unmapped columns are not kept once the list is saved
 *   M2   the commit flag: with it off the list is HELD (ready), never sent
 *   R5/R6 tombstones survive the subscriber purge; a re-import cannot re-invite
 *   TTLs staged 72h / held 30d on the injected clock, with the owner notice
 *   AC-S4 an imported person is sendable only after their own "כן"
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { api, type Session } from '../helpers/dashboard.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { anomalies, assertAudited, auditRows, subscribers } from '../helpers/assertAudit.ts';
import { composeBroadcast, configureSender, outboundSends } from '../helpers/broadcast.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import { hmacCurrent } from '../../src/lib/contactHmac.ts';
import { readConsentProof } from '../../src/domain/dashboard/subscribers.ts';
import {
  commitList, getBatch, HOUR, importOwner, mapEmailColumn, pasteBatch, readyBody, sendAllInvites, uploadCsv, type BatchView,
} from '../helpers/imports.ts';

const DAY = 24 * HOUR;
const apps: TestApp[] = [];
const sweep = async (t: TestApp) => { await t.app.queue.enqueueStandalone({ kind: 'purge_import_rows' }); await t.app.worker.drain(); };
after(async () => { for (const a of apps) await a.drop(); });

async function boot(label: string, env: Record<string, string> = {}) {
  assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
  const t = await createTestApp({ label, clock: manualClock(), env });
  apps.push(t);
  const shop = await createTenant(t.db, 'shop');
  const owner = await importOwner(t, shop);
  return { t, shop, owner };
}

describe('R1: the rows API never says WHY an address is not invitable', () => {
  let t: TestApp; let shop: TestTenant; let owner: Session; let b: BatchView;
  const SUPPRESSED = 'aaa@lists.example'; const TOMB = 'bbb@lists.example'; const BLOCKED = 'ccc@lists.example';

  before(async () => {
    ({ t, shop, owner } = await boot('ft2r1'));
    const ring = t.config.imports.contactHmac;
    await t.db.withTenant(shop.id, async (tx) => {
      await tx.query(`INSERT INTO suppressions (tenant_id, email, reason, permanent) VALUES ($1,$2::citext,'complaint',true)`, [shop.id, SUPPRESSED]);
      const h = hmacCurrent(ring, TOMB);
      await tx.query(`INSERT INTO contact_attempts (tenant_id, email_hmac, key_id, first_invited_at, source, retain_until) VALUES ($1,$2,$3,$4,'import',$5)`,
        [shop.id, h.hmac, h.keyId, t.clock.now(), new Date(t.clock.now().getTime() + 400 * DAY)]);
      const bh = hmacCurrent(ring, BLOCKED);
      await tx.query(`SELECT record_import_objection($1::bytea,$2,$3::timestamptz)`, [bh.hmac, bh.keyId, t.clock.now()]);
    });
    const staged = await pasteBatch(t, owner, [SUPPRESSED, TOMB, BLOCKED, 'fresh@lists.example', 'bad address', 'info@lists.example']);
    b = await mapEmailColumn(t, owner, staged.id);
  });

  it('the three internal classes are ONE number: not_invitable', () => {
    assert.deepEqual(b.counts, { not_invitable: 3, new: 1, invalid_syntax: 1, role_address: 1 });
  });

  it('CONTRACT: no response of the rows API contains a suppression-revealing class name', async () => {
    const seen = new Set<string>();
    for (const cls of [null, 'not_invitable', 'new', 'suppressed', 'previously_invited', 'platform_blocked']) {
      const res = await api<{ rows: { class: string }[] }>(t, owner, 'GET', `/api/imports/${b.id}/rows${cls ? `?class=${cls}` : ''}`);
      assert.equal(res.status, 200);
      const text = JSON.stringify(res.body);
      assert.doesNotMatch(text, /suppress|previously_invited|platform_blocked|tombstone|blocklist|complaint/i);
      for (const r of res.body.rows) seen.add(r.class);
    }
    assert.deepEqual([...seen].sort(), ['invalid_syntax', 'new', 'not_invitable', 'role_address']);
    assert.doesNotMatch(JSON.stringify(b), /suppress|previously_invited|platform_blocked/i, 'nor does the batch itself');
  });

  it('E2E: the three non-invitable rows are byte-identical apart from the address and row number', async () => {
    const res = await api<{ rows: { rowNo: number; email: string; name: unknown; group: unknown; class: string }[] }>(
      t, owner, 'GET', `/api/imports/${b.id}/rows?class=not_invitable`);
    const strip = (r: { rowNo: number; email: string }) => JSON.stringify({ ...r, rowNo: 0, email: '' });
    assert.equal(res.body.rows.length, 3);
    assert.equal(new Set(res.body.rows.map(strip)).size, 1, 'a suppressed, a tombstoned and a platform-blocked address render the same');
  });

  it('none of the three is ever invited at commit', async () => {
    const ready = await api<BatchView>(t, owner, 'POST', `/api/imports/${b.id}/ready`, readyBody(b));
    assert.equal(ready.status, 200);
    const c = await api<BatchView>(t, owner, 'POST', `/api/imports/${b.id}/commit`, { reviewDigest: ready.body.reviewDigest });
    assert.equal(c.status, 202);
    await t.app.worker.drain();
    assert.deepEqual((await subscribers(t.db, shop.id)).map((s) => s.email), ['fresh@lists.example']);
  });
});

describe('R6: consent basis is a closed enum; the review digest binds what was seen', () => {
  let t: TestApp; let owner: Session; let shop: TestTenant;
  before(async () => { ({ t, shop, owner } = await boot('ft2r6')); });

  it('`verbal` is 400 invalid_consent_basis on BOTH routes (ready and manual add)', async () => {
    const staged = await pasteBatch(t, owner, ['a@lists.example']);
    const mapped = await mapEmailColumn(t, owner, staged.id);
    const ready = await api<{ error?: string; code?: string }>(t, owner, 'POST', `/api/imports/${staged.id}/ready`, readyBody(mapped, { consentBasis: 'verbal' }));
    assert.equal(ready.status, 400); assert.match(JSON.stringify(ready.body), /invalid_consent_basis/);
    const manual = await api(t, owner, 'POST', '/api/subscribers/manual', { email: 'm@lists.example', attest: true, consentBasis: 'verbal', reviewDigest: 'x' });
    assert.equal(manual.status, 400); assert.match(JSON.stringify(manual.body), /invalid_consent_basis/);
    assert.equal((await getBatch(t, owner, staged.id)).status, 'mapped', 'the refusal changed nothing');
  });

  it('`other` needs a note; attest must be true; the attestation is recorded AT SAVE with its text and version', async () => {
    const staged = await pasteBatch(t, owner, ['b@lists.example']);
    const mapped = await mapEmailColumn(t, owner, staged.id);
    const noNote = await api(t, owner, 'POST', `/api/imports/${staged.id}/ready`, readyBody(mapped, { consentBasis: 'other' }));
    assert.equal(noNote.status, 400); assert.match(JSON.stringify(noNote.body), /consent_note_required/);
    const noTick = await api(t, owner, 'POST', `/api/imports/${staged.id}/ready`, readyBody(mapped, { attest: false }));
    assert.equal(noTick.status, 400);
    const ok = await api<BatchView>(t, owner, 'POST', `/api/imports/${staged.id}/ready`, readyBody(mapped, { consentBasis: 'other', consentNote: 'טופס שהתקבל בכנס' }));
    assert.equal(ok.status, 200); assert.equal(ok.body.status, 'ready');
    const row = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ attestation_version: number; attestation_text: string; ready_by_user_id: string; owner_ready_at: Date }>(
      `SELECT attestation_version, attestation_text, ready_by_user_id, owner_ready_at FROM import_batches WHERE id = $1`, [staged.id])).rows[0]!);
    assert.equal(row.attestation_version, 1); assert.match(row.attestation_text, /אני מצהיר/);
    assert.equal(row.owner_ready_at.toISOString(), t.clock.now().toISOString(), 'stamped by the injected clock');
    assert.equal((await subscribers(t.db, shop.id)).length, 0, 'saving the list creates NO subscriber and contacts nobody');
    await assertAudited(t.db, 'import.ready', shop.id);
  });

  it('a stale digest is 409 review_changed on ready, and the counts are refreshed', async () => {
    const staged = await pasteBatch(t, owner, ['c@lists.example', 'd@lists.example']);
    const mapped = await mapEmailColumn(t, owner, staged.id);
    await t.db.withTenant(shop.id, (tx) => tx.query(`INSERT INTO suppressions (tenant_id, email, reason, permanent) VALUES ($1,'d@lists.example'::citext,'complaint',true)`, [shop.id]));
    const res = await api(t, owner, 'POST', `/api/imports/${staged.id}/ready`, readyBody(mapped));
    assert.equal(res.status, 409); assert.match(JSON.stringify(res.body), /review_changed/);
    assert.deepEqual((await getBatch(t, owner, staged.id)).counts, { new: 1, not_invitable: 1 });
  });

  it('a recipient suppressed between ready and commit re-opens the review (409) and nothing is sent', async () => {
    const staged = await pasteBatch(t, owner, ['e@lists.example', 'f@lists.example']);
    const mapped = await mapEmailColumn(t, owner, staged.id);
    const ready = await api<BatchView>(t, owner, 'POST', `/api/imports/${staged.id}/ready`, readyBody(mapped));
    assert.equal(ready.status, 200);
    await t.db.withTenant(shop.id, (tx) => tx.query(`INSERT INTO suppressions (tenant_id, email, reason, permanent) VALUES ($1,'f@lists.example'::citext,'unsubscribe',false)`, [shop.id]));
    const c = await api(t, owner, 'POST', `/api/imports/${staged.id}/commit`, { reviewDigest: ready.body.reviewDigest });
    assert.equal(c.status, 409); assert.match(JSON.stringify(c.body), /review_changed/);
    assert.equal((await subscribers(t.db, shop.id)).length, 0);
  });
});

describe('upload: Windows-1255 and the structural scan', () => {
  let t: TestApp; let owner: Session;
  before(async () => { ({ t, owner } = await boot('ft2up')); });

  it('a Windows-1255 CSV decodes to Hebrew, is reported as such, and maps by Hebrew headers', async () => {
    // "שם,אימייל\nדוד,a@lists.example\nשרה,b@lists.example" in windows-1255
    const bytes = Buffer.concat([
      Buffer.from([0xf9, 0xed]), Buffer.from(','), Buffer.from([0xe0, 0xe9, 0xee, 0xe9, 0xe9, 0xec]), Buffer.from('\r\n'),
      Buffer.from([0xe3, 0xe5, 0xe3]), Buffer.from(',a@lists.example\r\n'),
      Buffer.from([0xf9, 0xf8, 0xe4]), Buffer.from(',b@lists.example\r\n'),
    ]);
    const up = await uploadCsv(t, owner, bytes);
    assert.equal(up.status, 200);
    await t.app.worker.drain();
    const b = await getBatch(t, owner, up.body.id);
    assert.equal(b.status, 'staged');
    assert.deepEqual(b.headers, ['שם', 'אימייל']);
    assert.deepEqual(b.suggestedMapping, { email: 1, name: 0, group: null });
    const mapped = await mapEmailColumn(t, owner, b.id, { email: 1, name: 0 });
    assert.deepEqual(mapped.counts, { new: 2 });
    const rows = await api<{ rows: { name: string }[] }>(t, owner, 'GET', `/api/imports/${b.id}/rows`);
    assert.deepEqual(rows.body.rows.map((r) => r.name), ['דוד', 'שרה']);
  });

  it('legacy .xls, xlsx (Phase 1b) and binary files are refused with a specific code and no parse', async () => {
    const ole = await uploadCsv(t, owner, Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(64)]), 'old.xls');
    assert.equal(ole.body.status, 'failed'); assert.equal(ole.body.errorCode, 'legacy_excel');
    const zip = await uploadCsv(t, owner, Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(64)]), 'new.xlsx');
    assert.equal(zip.body.errorCode, 'unsupported_type');
    const macro = await uploadCsv(t, owner, Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(64)]), 'm.xlsm');
    assert.equal(macro.body.errorCode, 'macro_file');
  });

  it('a file over the byte limit is 413; an empty file and a malformed CSV fail with their codes', async () => {
    const big = await uploadCsv(t, owner, Buffer.alloc(t.config.imports.maxBytesCsv + 1, 0x61));
    assert.equal(big.status, 413);
    const empty = await uploadCsv(t, owner, Buffer.from('   \n'));
    await t.app.worker.drain();
    assert.equal((await getBatch(t, owner, empty.body.id)).status, 'failed');
    const bad = await uploadCsv(t, owner, Buffer.from('a,b\n"unterminated,1\n'));
    await t.app.worker.drain();
    assert.equal((await getBatch(t, owner, bad.body.id)).errorCode, 'parse_failed');
  });

  it('at most IMPORT_MAX_STAGED_PER_TENANT staged imports at once (409)', async () => {
    const { t: t2, owner: o2 } = await boot('ft2cap');
    for (let i = 0; i < 3; i++) await pasteBatch(t2, o2, [`s${i}@lists.example`]);
    const res = await api(t2, o2, 'POST', '/api/imports/paste', { text: 'x@lists.example' });
    assert.equal(res.status, 409); assert.match(JSON.stringify(res.body), /too_many_staged/);
  });
});

describe('M2: the commit flag; billing gate', () => {
  it('flag OFF: the list can be saved (held) and is never sent; commit is 409 commit_unavailable', async () => {
    const { t, shop, owner } = await boot('ft2off', { IMPORT_COMMIT_ENABLED: 'false' });
    const cfg = await api<{ commitEnabled: boolean; consentBasisOptions: string[] }>(t, owner, 'GET', '/api/imports/config');
    assert.equal(cfg.body.commitEnabled, false);
    assert.deepEqual(cfg.body.consentBasisOptions, ['paper_form', 'existing_customers', 'event_signup', 'other']);
    const staged = await pasteBatch(t, owner, ['a@lists.example']);
    const mapped = await mapEmailColumn(t, owner, staged.id);
    const ready = await api<BatchView>(t, owner, 'POST', `/api/imports/${staged.id}/ready`, readyBody(mapped));
    assert.equal(ready.status, 200);
    const c = await api(t, owner, 'POST', `/api/imports/${staged.id}/commit`, { reviewDigest: ready.body.reviewDigest });
    assert.equal(c.status, 409); assert.match(JSON.stringify(c.body), /commit_unavailable/);
    await t.app.worker.drain();
    assert.equal((await subscribers(t.db, shop.id)).length, 0);
    assert.equal(t.outbound.to('a@lists.example').length, 0);
    assert.equal((await getBatch(t, owner, staged.id)).status, 'ready');
    const manual = await api(t, owner, 'POST', '/api/subscribers/manual', { email: 'm@lists.example', attest: true, consentBasis: 'paper_form',
      reviewDigest: (await api<{ reviewDigest: string }>(t, owner, 'POST', '/api/subscribers/manual/preview', { email: 'm@lists.example' })).body.reviewDigest });
    assert.equal(manual.status, 409); assert.match(JSON.stringify(manual.body), /commit_unavailable/, 'manual add obeys the same flag');
  });

  it('a TRIAL tenant is refused trial_review_pending and the operator is alerted', async () => {
    const { t, owner } = await boot('ft2trial', { BILLING_ENABLED: 'true' });
    const staged = await pasteBatch(t, owner, ['a@lists.example']);
    const mapped = await mapEmailColumn(t, owner, staged.id);
    const ready = await api<BatchView>(t, owner, 'POST', `/api/imports/${staged.id}/ready`, readyBody(mapped));
    assert.equal(ready.status, 200, 'saving is allowed in every billing state');
    const c = await api(t, owner, 'POST', `/api/imports/${staged.id}/commit`, { reviewDigest: ready.body.reviewDigest });
    assert.equal(c.status, 409); assert.match(JSON.stringify(c.body), /trial_review_pending/);
    const alerts = await t.db.withSystem(async (tx) => (await tx.query(`SELECT 1 FROM jobs WHERE kind = 'send_operator_alert' AND payload->>'class' = 'import.awaiting_trial_approval'`)).rowCount);
    assert.equal(alerts, 1);
  });
});

describe('manual add is a one-row import through the same gates', () => {
  it('preview, then add: PENDING, one invite, an owner_attestation consent record; a stale preview is 409', async () => {
    const { t, shop, owner } = await boot('ft2manual');
    const pv = await api<{ email: string; class: string; reviewDigest: string }>(t, owner, 'POST', '/api/subscribers/manual/preview', { email: ' Dana@Lists.example ' });
    assert.equal(pv.status, 200); assert.equal(pv.body.email, 'dana@lists.example'); assert.equal(pv.body.class, 'new');
    const stale = await api(t, owner, 'POST', '/api/subscribers/manual', { email: 'dana@lists.example', attest: true, consentBasis: 'event_signup', reviewDigest: 'f'.repeat(64) });
    assert.equal(stale.status, 409); assert.match(JSON.stringify(stale.body), /review_changed/);
    const add = await api<BatchView>(t, owner, 'POST', '/api/subscribers/manual', { email: 'dana@lists.example', attest: true, consentBasis: 'event_signup', reviewDigest: pv.body.reviewDigest });
    assert.equal(add.status, 202);
    await t.app.worker.drain();
    await (t.clock as ManualClock).advance(20 * 60_000);        // past the invite grace window
    await t.app.worker.drain();
    const [sub] = await subscribers(t.db, shop.id);
    assert.equal(sub?.status, 'PENDING');
    assert.equal(t.outbound.to('dana@lists.example').length, 1);
    const kind = await t.db.withTenant(shop.id, async (tx) => (await tx.query(`SELECT request_kind::text AS k, consent_basis::text AS b, request_dmarc::text AS d FROM consent_records`)).rows[0]);
    assert.deepEqual(kind, { k: 'owner_attestation', b: 'event_signup', d: 'absent' });
    const again = await api<{ class: string }>(t, owner, 'POST', '/api/subscribers/manual/preview', { email: 'dana@lists.example' });
    assert.equal(again.body.class, 'already_on_list');
  });
});

describe('retention: staged 72h, held 30 days, tombstones survive, AC-S5 still purges invited people', () => {
  it('staged rows are deleted 72h after upload (batch expired); nothing earlier', async () => {
    const { t, owner, shop } = await boot('ft2ttl72');
    const staged = await pasteBatch(t, owner, ['a@lists.example', 'b@lists.example']);
    await (t.clock as ManualClock).advance(71 * HOUR);
    await sweep(t);
    assert.equal((await getBatch(t, owner, staged.id)).status, 'staged');
    await (t.clock as ManualClock).advance(2 * HOUR);
    await sweep(t);
    assert.equal((await getBatch(t, owner, staged.id)).status, 'expired');
    const rows = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM import_rows`)).rows[0]!.n);
    assert.equal(rows, '0');
  });

  it('a HELD (ready) list is purged after 30 days: rows, note and mapping gone, step reverts, the OWNER IS TOLD', async () => {
    let { t, owner, shop } = await boot('ft2ttl30', { IMPORT_COMMIT_ENABLED: 'false' });
    const staged = await pasteBatch(t, owner, ['a@lists.example']);
    const mapped = await mapEmailColumn(t, owner, staged.id);
    const ready = await api<BatchView>(t, owner, 'POST', `/api/imports/${staged.id}/ready`, readyBody(mapped, { consentBasis: 'other', consentNote: 'הערה פרטית' }));
    assert.equal(ready.status, 200);
    await (t.clock as ManualClock).advance(29 * DAY);
    await sweep(t);
    owner = await importOwner(t, shop);          // the owner's session lapsed with the clock
    assert.equal((await getBatch(t, owner, staged.id)).status, 'ready', 'day 29: still held');
    await (t.clock as ManualClock).advance(2 * DAY);
    await sweep(t);
    const after = await t.db.withTenant(shop.id, async (tx) => ({
      batch: (await tx.query<{ status: string; consent_note: string | null; mapping: unknown }>(`SELECT status::text AS status, consent_note, mapping FROM import_batches WHERE id = $1`, [staged.id])).rows[0]!,
      rows: (await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM import_rows`)).rows[0]!.n,
    }));
    assert.deepEqual(after.batch, { status: 'expired', consent_note: null, mapping: null });
    assert.equal(after.rows, '0');
    assert.ok((await anomalies(t.db)).some((a) => a.kind === 'import.ready_expired' && a.scopeKey === `batch:${staged.id}`), 'the owner notice');
    assert.equal((await getBatch(t, owner, staged.id)).status, 'expired', 'step state: the card shows the list expired');
    await assertAudited(t.db, 'import.expired', shop.id);
    await (t.clock as ManualClock).advance(91 * DAY);
    await sweep(t);
    assert.equal((await t.db.withTenant(shop.id, async (tx) => (await tx.query(`SELECT 1 FROM import_batches WHERE id = $1`, [staged.id])).rowCount)), 0, 'the expired batch itself goes 90 days later');
  });

  it('the TOMBSTONE survives the subscriber purge; a re-import is not invitable; AC-S5 purges invited people', async () => {
    const { t, owner, shop } = await boot('ft2tomb');
    const b = await commitList(t, owner, ['gone@lists.example']);
    await sendAllInvites(t, 1);
    assert.equal(t.outbound.to('gone@lists.example').length, 1);
    await (t.clock as ManualClock).advance(8 * DAY);
    await t.app.queue.enqueueStandalone({ kind: 'purge_pending_subscribers' });
    await t.app.worker.drain();
    assert.equal((await subscribers(t.db, shop.id)).length, 0, 'the unconfirmed person was purged after the TTL, invite send-log notwithstanding');
    const tomb = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM contact_attempts`)).rows[0]!.n);
    assert.equal(tomb, '1');
    const again = await pasteBatch(t, owner, ['gone@lists.example', 'new@lists.example']);
    const m = await mapEmailColumn(t, owner, again.id);
    assert.deepEqual(m.counts, { not_invitable: 1, new: 1 });
    assert.equal(b.progress.invitesScheduled, 1);
  });
});

describe('AC-S4 re-run with imported people; the certificate', () => {
  it('a broadcast reaches an imported person ONLY after their own "כן"; the send log has no unconsented row', async () => {
    const { t, shop, owner } = await boot('ft2acs4');
    await configureSender(t.db, shop.id);
    await commitList(t, owner, ['yes@lists.example', 'silent@lists.example']);
    await sendAllInvites(t);
    const tok = (await subscribers(t.db, shop.id)).find((s) => s.email === 'yes@lists.example')!.confirmToken!;
    await deliverInbound(t, { to: shop.address(`+confirm-${tok}`), from: 'yes@lists.example', body: 'כן', messageId: '<yes-1>' });
    const { broadcast } = await composeBroadcast(t, shop.id);
    await t.app.worker.drain();
    const recipients = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ email: string; status: string }>(
      `SELECT email::text AS email, status::text AS status FROM broadcast_recipients WHERE broadcast_id = $1`, [broadcast.id])).rows);
    assert.deepEqual(recipients.map((r) => `${r.email}:${r.status}`), ['yes@lists.example:sent']);
    const orphans = await t.db.withTenant(shop.id, async (tx) => (await tx.query(
      `SELECT o.email FROM outbound_sends o WHERE o.message_class = 'broadcast' AND NOT EXISTS (
         SELECT 1 FROM consent_records c WHERE c.tenant_id = o.tenant_id AND c.email = o.email AND c.state = 'confirmed')`)).rows);
    assert.deepEqual(orphans, []);
    assert.equal((await outboundSends(t.db, shop.id)).filter((s) => s.email === 'silent@lists.example' && s.messageClass === 'broadcast').length, 0);
  });

  it('the certificate of a confirmed attestation is COMPLETE, says whose statement it is, and carries no verified request', async () => {
    const { t, shop, owner } = await boot('ft2cert');
    await commitList(t, owner, ['cert@lists.example']);
    await sendAllInvites(t);
    const sub0 = (await subscribers(t.db, shop.id))[0]!;
    const sub = { ...sub0, id: await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ id: string }>(`SELECT id FROM subscribers LIMIT 1`)).rows[0]!.id) };
    const before = await t.db.withTenant(shop.id, (tx) => readConsentProof(tx, sub.id));
    assert.ok(!before || before.complete === false, 'unconfirmed: nothing to certify yet');
    await deliverInbound(t, { to: shop.address(`+confirm-${sub.confirmToken}`), from: 'cert@lists.example', body: 'כן', messageId: '<cert-1>' });
    const proof = (await t.db.withTenant(shop.id, (tx) => readConsentProof(tx, sub.id)))!;
    assert.equal(proof.requestKind, 'owner_attestation');
    assert.equal(proof.consentBasis, 'paper_form');
    assert.equal(proof.requestDmarc, 'absent', 'never a verified request');
    assert.equal(proof.confirmationDmarc, 'pass', 'the confirmation IS the person, verified');
    assert.equal(proof.trustBasis, 'dmarc_verified');
    assert.match(proof.requestRawText ?? '', /אני מצהיר/);
    assert.equal(proof.complete, true);
    assert.ok((await auditRows(t.db, shop.id)).some((a) => a.action === 'import.confirmed'));
  });
});
