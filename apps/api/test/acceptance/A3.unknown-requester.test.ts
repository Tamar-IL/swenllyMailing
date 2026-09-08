/**
 * Decision **A3** — "Per-tenant `unknown_requester_policy`, default **`confirm`**: a confirmed
 * subscriber or allowlisted address gets the file immediately; a genuinely unknown address gets
 * a 'reply to receive' confirmation first."
 *
 * WHY THIS EXISTS AT ALL, since AC-F3 already stops an attacker redirecting a file: it closes the
 * one hole that property does not — **a leaked or forwarded `+file-` token**. AC-F3 guarantees
 * the file goes to whoever verifiably sent the request; it says nothing about whether that person
 * was ever meant to have the token. A3 does. The PRD's Flow C dropped `research/03`'s
 * allowlist-or-confirm; `00-README` rule 5 (research/03 is authoritative for safety controls, and
 * no PRD may relax one) is the narrower, controlling rule, so the stricter reading is built.
 *
 * The schema carries the same rule independently: `file_requests_unknown_never_granted` makes a
 * granted request with an `unknown` trust basis unrepresentable. If every line of
 * `domain/files/request.ts` were wrong, the database would still refuse.
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import {
  allowlist, copies, fileRequests, makeSubscriber, seedStorageAccounts, shares, uploadTestFile,
  type UploadedFile,
} from '../helpers/files.ts';
import { auditRows } from '../helpers/assertAudit.ts';

const MB = 1_000_000;
const STRANGER = 'stranger@elsewhere.example';
const SUBSCRIBER = 'member@example.com';
const FRIEND = 'friend@example.com';

describe('A3: a leaked token from an unknown address gets a CONFIRM, not a file', () => {
  let t: TestApp; let shop: TestTenant; let file: UploadedFile;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({
      label: 'a3',
      env: { RATE_LIMIT_SENDER: '500', RATE_LIMIT_SENDER_TENANT: '500', RATE_LIMIT_FILE: '500' },
    });
    await seedStorageAccounts(t.db);
    shop = await createTenant(t.db, 'shop');
    await makeSubscriber(t.db, shop.id, SUBSCRIBER);
    await t.db.withTenant(shop.id, (tx) => tx.query(
      `INSERT INTO requester_allowlist (tenant_id, email) VALUES ($1,$2::citext)`, [shop.id, FRIEND]));
    file = await uploadTestFile(t, shop, { name: 'members-only.pdf', sizeBytes: 2 * MB });
  });
  after(async () => { await t?.drop(); });
  beforeEach(() => { t.outbound.reset(); });

  const request = (from: string, id: string, body = '') => deliverInbound(t, {
    to: shop.address(`+file-${file.requestToken}`), from, body, messageId: `<a3-${id}>`,
  });

  it('the default policy is `confirm` — nobody had to configure it', async () => {
    const row = await t.db.withSystem(async (tx) => (await tx.query<{ p: string }>(
      `SELECT unknown_requester_policy::text AS p FROM tenants WHERE id=$1`, [shop.id])).rows[0]);
    assert.equal(row!.p, 'confirm');
  });

  it('a stranger with a valid token receives a CONFIRMATION, and no file', async () => {
    await request(STRANGER, 'stranger1');

    const mail = t.outbound.to(STRANGER);
    assert.equal(mail.length, 1, 'exactly one message');
    assert.equal(mail[0]!.subject, 'אישור לקבלת הקובץ members-only.pdf');
    assert.equal((mail[0]!.attachments ?? []).length, 0, 'NO FILE — this is the whole point');
    assert.ok(mail[0]!.textBody.includes('בלי אישור לא יישלח דבר'));
    assert.ok(mail[0]!.textBody.split('\n').includes('כן'));

    const request0 = (await fileRequests(t.db, shop.id)).at(-1)!;
    assert.equal(request0.state, 'pending_confirmation');
    assert.equal(request0.trustBasis, 'unknown');
    assert.equal(request0.laneId, null);

    assert.deepEqual(await shares(t.db, shop.id, file.file.id), [], 'no grant of any kind');
    assert.deepEqual(await copies(t.db, shop.id, file.file.id), [], 'and nothing provisioned');
  });

  it('the schema refuses to record that request as granted, even by direct SQL', async () => {
    const pending = (await fileRequests(t.db, shop.id)).find((r) => r.requester === STRANGER)!;
    await assert.rejects(
      () => t.db.withTenant(shop.id, (tx) => tx.query(
        `UPDATE file_requests SET state='granted', lane_id='attachment', resolved_at=now()
          WHERE tenant_id=$1 AND id=$2`, [shop.id, pending.id])),
      (err: { code?: string }) => err.code === '23514',
      'file_requests_unknown_never_granted must fire — the control lives in the DATABASE too',
    );
  });

  it('a repeat request from the same stranger does NOT send a second confirmation', async () => {
    await request(STRANGER, 'stranger2');
    assert.equal(t.outbound.to(STRANGER).length, 0, 'a possibly-forged address is mailed ONCE');
    const actions = (await auditRows(t.db, shop.id)).map((r) => r.action);
    assert.ok(actions.includes('file_request.confirm_pending'));
  });

  it('replying "כן" from the SAME address delivers the file and earns trust scoped to THIS file (RT-06)', async () => {
    const pending = (await fileRequests(t.db, shop.id)).find((r) => r.requester === STRANGER)!;
    const confirmToken = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ t: string }>(
      `SELECT confirm_token AS t FROM file_requests WHERE tenant_id=$1 AND id=$2`,
      [shop.id, pending.id])).rows[0]!.t);
    assert.match(confirmToken, /^[a-z2-7]{26}$/);
    t.outbound.reset();

    await deliverInbound(t, {
      to: shop.address(`+confirm-${confirmToken}`), from: STRANGER, body: 'כן',
      messageId: '<a3-confirm>',
    });

    const mail = t.outbound.to(STRANGER);
    assert.equal(mail.length, 1);
    assert.equal(mail[0]!.subject, 'הקובץ שביקשתם: members-only.pdf');
    assert.equal(mail[0]!.attachments?.[0]?.filename, 'members-only.pdf');

    const after = (await fileRequests(t.db, shop.id)).find((r) => r.id === pending.id)!;
    assert.equal(after.state, 'granted');
    assert.equal(after.trustBasis, 'confirmed', 'the basis was UPGRADED before the grant');
    // RT-06 amendment (2026-09-08, `docs/review/22-red-team.md`): this confirmation used to ALSO
    // add the stranger to the TENANT-WIDE `requester_allowlist` — a standing credential good for
    // every file the tenant would ever own, not just this one. It no longer does: consenting to
    // receive ONE named file is not consent for the tenant's whole library. "The step never
    // repeats for them" (UX §4.6) still holds — scoped to THIS file, proved by the next test.
    assert.ok(!(await allowlist(t.db, shop.id)).includes(STRANGER),
      'a per-file confirmation must not become a tenant-wide allowlist entry (RT-06)');
  });

  it('and the next request for the SAME file from that address is served immediately, without re-asking', async () => {
    t.outbound.reset();
    await request(STRANGER, 'stranger3');
    const mail = t.outbound.to(STRANGER);
    assert.equal(mail.length, 1);
    assert.equal(mail[0]!.subject, 'הקובץ שביקשתם: members-only.pdf');
    assert.equal((await fileRequests(t.db, shop.id)).at(-1)!.trustBasis, 'confirmed',
      'RT-06: recognised as a PER-FILE grant (a prior GRANTED request for this exact file), '
      + 'never laundered into the tenant-wide `allowlist` basis');
  });

  // ---- the adversarial half of the confirm loop ---------------------------------------------

  it('a confirmation from a DIFFERENT address confirms nobody', async () => {
    const thief = 'thief@evil.example';
    t.outbound.reset();
    await request(thief, 'thief1');
    const pending = (await fileRequests(t.db, shop.id)).find((r) => r.requester === thief)!;
    const confirmToken = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ t: string }>(
      `SELECT confirm_token AS t FROM file_requests WHERE tenant_id=$1 AND id=$2`,
      [shop.id, pending.id])).rows[0]!.t);

    t.outbound.reset();
    // The confirm token leaked too — an attacker who can read the mail but not send FROM it.
    await deliverInbound(t, {
      to: shop.address(`+confirm-${confirmToken}`), from: 'accomplice@evil.example', body: 'כן',
      messageId: '<a3-wrongsender>',
    });

    assert.equal(t.outbound.sent.length, 0, 'nothing is sent to anybody');
    const after = (await fileRequests(t.db, shop.id)).find((r) => r.id === pending.id)!;
    assert.equal(after.state, 'pending_confirmation', 'the request is still waiting');
    const actions = (await auditRows(t.db, shop.id)).map((r) => r.action);
    assert.ok(actions.includes('file_request.confirm_wrong_sender'));
    assert.ok(!(await allowlist(t.db, shop.id)).includes('accomplice@evil.example'));
  });

  it('an unreadable reply confirms nobody and does not mail again', async () => {
    const curious = 'curious@elsewhere.example';
    await request(curious, 'curious1');
    const pending = (await fileRequests(t.db, shop.id)).find((r) => r.requester === curious)!;
    const confirmToken = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ t: string }>(
      `SELECT confirm_token AS t FROM file_requests WHERE tenant_id=$1 AND id=$2`,
      [shop.id, pending.id])).rows[0]!.t);

    t.outbound.reset();
    await deliverInbound(t, {
      to: shop.address(`+confirm-${confirmToken}`), from: curious, body: 'מה זה? מי אתם?',
      messageId: '<a3-unreadable>',
    });

    assert.equal(t.outbound.sent.length, 0);
    assert.equal((await fileRequests(t.db, shop.id)).find((r) => r.id === pending.id)!.state,
      'pending_confirmation');
  });

  it('an expired confirmation (>24h) is denied, not quietly served', async () => {
    const slow = 'slow@elsewhere.example';
    await request(slow, 'slow1');
    const pending = (await fileRequests(t.db, shop.id)).find((r) => r.requester === slow)!;
    const confirmToken = await t.db.withTenant(shop.id, async (tx) => {
      await tx.query(
        `UPDATE file_requests SET created_at = now() - interval '25 hours' WHERE tenant_id=$1 AND id=$2`,
        [shop.id, pending.id]);
      return (await tx.query<{ t: string }>(
        `SELECT confirm_token AS t FROM file_requests WHERE tenant_id=$1 AND id=$2`,
        [shop.id, pending.id])).rows[0]!.t;
    });

    t.outbound.reset();
    await deliverInbound(t, {
      to: shop.address(`+confirm-${confirmToken}`), from: slow, body: 'כן', messageId: '<a3-expired>',
    });

    assert.equal((await fileRequests(t.db, shop.id)).find((r) => r.id === pending.id)!.state, 'denied');
    assert.equal(t.outbound.to(slow).filter((m) => (m.attachments ?? []).length > 0).length, 0);
  });

  // ---- the trusted paths, which must NOT see the friction --------------------------------

  it('an ACTIVE subscriber is served immediately, with trust basis `subscriber`', async () => {
    t.outbound.reset();
    await request(SUBSCRIBER, 'member1');
    assert.equal(t.outbound.to(SUBSCRIBER)[0]?.attachments?.[0]?.filename, 'members-only.pdf');
    assert.equal((await fileRequests(t.db, shop.id)).at(-1)!.trustBasis, 'subscriber');
  });

  it('an allowlisted address is served immediately, with trust basis `allowlist`', async () => {
    t.outbound.reset();
    await request(FRIEND, 'friend1');
    assert.equal(t.outbound.to(FRIEND)[0]?.attachments?.[0]?.filename, 'members-only.pdf');
    assert.equal((await fileRequests(t.db, shop.id)).at(-1)!.trustBasis, 'allowlist');
  });

  it('a PENDING subscriber is NOT trusted — only ACTIVE consent counts', async () => {
    const pendingSub = 'pending@example.com';
    await t.db.withTenant(shop.id, (tx) => tx.query(
      `INSERT INTO subscribers (tenant_id, email, consent_mode, unsubscribe_token, pending_expires_at)
       VALUES ($1,$2::citext,'double_opt_in','pendingsubaaaaaaaaaaaaaaaa', now() + interval '7 days')`,
      [shop.id, pendingSub]));

    t.outbound.reset();
    await request(pendingSub, 'pendingsub1');
    assert.equal(t.outbound.to(pendingSub)[0]!.subject, 'אישור לקבלת הקובץ members-only.pdf');
    assert.equal((await fileRequests(t.db, shop.id)).at(-1)!.trustBasis, 'unknown');
  });

  it('AC-F7: every decision carries sender, DMARC result and trust basis', async () => {
    const rows = (await auditRows(t.db, shop.id)).filter((r) => r.action.startsWith('file_'));
    assert.ok(rows.length > 0);
    for (const row of rows) {
      assert.ok(row.actorEmail, `${row.action} has no actor`);
      if (row.action !== 'file_share.granted' && row.action !== 'file_request.denied') {
        assert.equal(row.dmarcResult, 'pass', `${row.action} lost the DMARC result`);
      }
    }
  });
});

describe('A3: a tenant explicitly moved to `allow` serves strangers, and says so', () => {
  let t: TestApp; let open: TestTenant; let file: UploadedFile;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    t = await createTestApp({ label: 'a3allow' });
    await seedStorageAccounts(t.db);
    open = await createTenant(t.db, 'openshop');
    await t.db.withSystem((tx) => tx.query(
      `UPDATE tenants SET unknown_requester_policy='allow' WHERE id=$1`, [open.id]));
    file = await uploadTestFile(t, open, { name: 'open.pdf', sizeBytes: MB });
  });
  after(async () => { await t?.drop(); });

  it('serves the file, and records `policy_allow` rather than laundering it as `subscriber`', async () => {
    await deliverInbound(t, {
      to: open.address(`+file-${file.requestToken}`), from: STRANGER, body: '',
      messageId: '<a3-allow>',
    });
    assert.equal(t.outbound.to(STRANGER)[0]?.attachments?.[0]?.filename, 'open.pdf');
    const row = (await fileRequests(t.db, open.id)).at(-1)!;
    assert.equal(row.trustBasis, 'policy_allow',
      'the audit trail must say exactly WHY a stranger was served');
    assert.equal(row.state, 'granted');
  });
});
