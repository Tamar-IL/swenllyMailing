/**
 * S-3, item 2 (`docs/review/25-critic.md`) — the quarantine-release path.
 *
 * `domain/inbound/release.ts` re-runs the pipeline for one quarantined message with the AUTH GATE
 * ONLY overridden. Every other control — tenant resolution, the rate gate, token lookup,
 * sender-binding (B2/RT-07), the A3 confirm-unknown policy, and AC-D2 tenant isolation — must
 * still run in full. This file proves each one, plus idempotency and the purged-body 409.
 *
 * AMENDMENT (fix round 7A, RT4-02, AI red team pass 4 HIGH, `docs/review/31-red-team-pass4.md`).
 * The first case used to assert `requestDmarc === 'pass'` for this "genuine-but-quarantined"
 * message — under the shipped default (`INBOUND_AUTHRESULTS_VERIFIED=false`) the test harness's
 * own default scenario (a complete, matching-id field) reads as a genuine provider stamp, but
 * `authGate.ts`'s own C-1 doc comment is explicit that THIS is exactly the residual: byte-for-byte
 * identical to what a sender who copied the shape would also produce, with no live payload to
 * settle which. RT4-02: a request leg released while the interlock is off must never claim
 * `'pass'` — genuine-looking or not, that is precisely the fact this codebase cannot verify yet.
 * REWRITTEN, not weakened: the assertion now reads the honest non-verdict this fix produces.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp, token } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { auditRows, consentRecords, quarantined, subscribers } from '../helpers/assertAudit.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { checkRate } from '../../src/domain/inbound/rateGate.ts';

describe('S-3 item 2: the quarantine-release path', () => {
  let t: TestApp; let shop: TestTenant; let yeshiva: TestTenant;
  let shopSession: Session;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({
      label: 's3release',
      // The bring-up state: every message below quarantines at ingestion, by design. Release is
      // the ONLY way any of it produces a subscriber/consent/file-request row in this test file.
      env: { INBOUND_AUTHRESULTS_VERIFIED: 'false' },
    });
    shop = await createTenant(t.db, 'shop');
    yeshiva = await createTenant(t.db, 'yeshiva');
    shopSession = await signIn(t, shop);
  });
  after(async () => { await t?.drop(); });

  async function quarantineIdFor(fromAddress: string): Promise<string> {
    const rows = await quarantined(t.db);
    const row = [...rows].reverse().find((r) => r.tenantId === shop.id);
    assert.ok(row, `expected a quarantine row for ${fromAddress}`);
    return row!.id;
  }

  it('releases a genuine-but-quarantined subscribe: one PENDING subscriber, one pending consent record, marked operator_release', async () => {
    const reader = 'genuine1@shop.co.il';
    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: reader, body: 'הצטרפות', messageId: '<rel-1@shop.co.il>',
    });
    const qid = await quarantineIdFor(reader);

    const res = await api<{ kind: string; intent: string; detail: string }>(
      t, shopSession, 'POST', `/api/inbound/quarantine/${qid}/release`);
    assert.equal(res.status, 200);
    assert.equal(res.body.kind, 'released');
    assert.equal(res.body.intent, 'subscribe');
    assert.equal(res.body.detail, 'confirmation_queued', 'double_opt_in is the default consent mode');
    await t.app.worker.drain();

    const subs = (await subscribers(t.db, shop.id)).filter((s) => s.email === reader);
    assert.equal(subs.length, 1, 'exactly one subscriber, PENDING');
    assert.equal(subs[0]!.status, 'PENDING');

    const consents = (await consentRecords(t.db, shop.id)).filter((c) => c.email === reader);
    assert.equal(consents.length, 1);
    assert.equal(consents[0]!.state, 'pending');
    assert.notEqual(consents[0]!.requestDmarc, 'pass',
      'RT4-02: the request leg never claims the message\'s CLAIMED pass while the interlock is '
      + 'off — this is exactly the residual authGate.ts\'s own C-1 doc comment names as '
      + 'unverifiable without a live payload, "genuine-looking" or not');

    // The permanent marker: the audit row this call produced carries the override, forever.
    const rows = await auditRows(t.db, shop.id);
    const requested = rows.find((r) => r.action === 'subscribe.requested' && r.actorEmail === reader);
    assert.ok(requested, 'expected a subscribe.requested audit row');
    assert.equal(requested!.trustBasis, 'operator_release');
    assert.equal(requested!.actorUserId, shopSession.userId);

    const releaseRow = rows.find((r) => r.action === 'inbound.quarantine_released');
    assert.ok(releaseRow, 'expected the release act itself to be audited');
    assert.equal(releaseRow!.actorUserId, shopSession.userId);

    // The confirmation mail was actually queued and sent, not merely claimed.
    assert.ok(t.outbound.sent.some((m) => m.to === reader && m.tag?.startsWith('subscribe_confirmation')));

    // The quarantine row itself is marked, permanently.
    const qRow = (await quarantined(t.db)).find((r) => r.id === qid);
    assert.ok(qRow!.releasedAt);
    assert.equal(qRow!.releasedBy, shopSession.userId);
    assert.equal(qRow!.dismissedAt, null);
  });

  it('is idempotent: a second release is a no-op, no duplicate rows', async () => {
    const reader = 'genuine1@shop.co.il'; // same row as the previous test
    const qid = (await quarantined(t.db)).find((r) => r.tenantId === shop.id
      && r.releasedAt !== null)!.id;

    const before = (await subscribers(t.db, shop.id)).filter((s) => s.email === reader).length;
    const res = await api<{ kind: string; releasedAt: string }>(
      t, shopSession, 'POST', `/api/inbound/quarantine/${qid}/release`);
    assert.equal(res.status, 200);
    assert.equal(res.body.kind, 'already_released');
    assert.ok(res.body.releasedAt);
    await t.app.worker.drain();

    const after = (await subscribers(t.db, shop.id)).filter((s) => s.email === reader).length;
    assert.equal(after, before, 'no duplicate subscriber from the second call');
  });

  it('never bypasses sender-binding (B2/RT-07): a confirm token released from a DIFFERENT address is still refused', async () => {
    const reader = 'genuine2@shop.co.il';
    const stranger = 'stranger@somewhere.example';

    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: reader, body: 'הצטרפות', messageId: '<rel-2a@shop.co.il>',
    });
    const subscribeQid = await quarantineIdFor(reader);
    await api(t, shopSession, 'POST', `/api/inbound/quarantine/${subscribeQid}/release`);
    await t.app.worker.drain();

    const confirmToken = (await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ confirm_token: string }>(
      `SELECT confirm_token FROM subscribers WHERE email=$1::citext`, [reader])).rows[0]!)).confirm_token;

    // The token is presented by a STRANGER, not the subscriber it belongs to — exactly the
    // "forwarded token" shape B2/RT-07 exist for. It still quarantines (interlock off), and
    // MUST NOT activate anyone once released.
    await deliverInbound(t, {
      to: shop.address(`+confirm-${confirmToken}`), from: stranger, body: 'כן', messageId: '<rel-2b@shop.co.il>',
    });
    const confirmQid = await quarantineIdFor(stranger);

    const res = await api<{ kind: string; detail: string }>(
      t, shopSession, 'POST', `/api/inbound/quarantine/${confirmQid}/release`);
    assert.equal(res.status, 200);
    assert.equal(res.body.kind, 'released');
    assert.equal(res.body.detail, 'wrong_sender',
      'the override made the message "authentic" — it did not make the stranger the subscriber');

    const subs = (await subscribers(t.db, shop.id)).filter((s) => s.email === reader);
    assert.equal(subs[0]!.status, 'PENDING', 'still not activated');
  });

  it('never bypasses A3 (confirm-unknown policy): an unknown requester released still has to confirm, not receive', async () => {
    const fileId = await t.db.withTenant(shop.id, async (tx) => {
      const f = await tx.query<{ id: string }>(
        `INSERT INTO files (tenant_id, name, size_bytes, sha256, blob_key)
         VALUES ($1,'a3.pdf',1024,repeat('c',64),'blob/a3') RETURNING id`, [shop.id]);
      await tx.query(
        `INSERT INTO file_request_tokens (tenant_id, file_id, token) VALUES ($1,$2,$3)`,
        [shop.id, f.rows[0]!.id, token('a3-file')]);
      return f.rows[0]!.id;
    });

    const requester = 'unknown-requester@shop.co.il';
    await deliverInbound(t, {
      to: shop.address(`+file-${token('a3-file')}`), from: requester, body: '', messageId: '<rel-3@shop.co.il>',
    });
    const qid = await quarantineIdFor(requester);

    const res = await api<{ kind: string; intent: string; detail: string }>(
      t, shopSession, 'POST', `/api/inbound/quarantine/${qid}/release`);
    assert.equal(res.status, 200);
    assert.equal(res.body.kind, 'released');
    assert.equal(res.body.intent, 'file');
    assert.equal(res.body.detail, 'confirmation_queued',
      'A3: an unknown requester confirms first — the override never grants standing trust');

    const granted = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM file_requests WHERE tenant_id=$1 AND file_id=$2 AND state='granted'`,
      [shop.id, fileId])).rows[0]!.n);
    assert.equal(granted, '0', 'nothing was ever shared');
  });

  it('never bypasses the rate gate: a rate-limited release leaves the row UNreleased for a later retry', async () => {
    const bomber = 'bomber@shop.co.il';
    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: bomber, body: 'הצטרפות', messageId: '<rel-4@shop.co.il>',
    });
    const qid = await quarantineIdFor(bomber);

    // Exhaust the sender's budget in THIS window directly through the same rate gate the release
    // path calls — not a second mechanism, the identical one AC-I4 exercises.
    let allowed = true;
    for (let i = 0; i < 100 && allowed; i++) {
      const r = await t.db.withSystem((tx) => checkRate(
        tx, { senderEmail: bomber, tenantId: shop.id, fileId: null }, t.config.rate, new Date()));
      allowed = r.allowed;
    }
    assert.equal(allowed, false, 'the test setup itself must have exhausted the budget');

    const res = await api<{ kind: string; scopes: string[] }>(
      t, shopSession, 'POST', `/api/inbound/quarantine/${qid}/release`);
    assert.equal(res.status, 200);
    assert.equal(res.body.kind, 'rate_limited');
    assert.ok(res.body.scopes.length > 0);

    const qRow = (await quarantined(t.db)).find((r) => r.id === qid);
    assert.equal(qRow!.releasedAt, null, 'left unreleased — a later retry, once the window clears, is still possible');

    const subs = (await subscribers(t.db, shop.id)).filter((s) => s.email === bomber);
    assert.equal(subs.length, 0, 'nothing was created on the rate-limited attempt');
  });

  it('requires the raw body to still exist: a purged message returns 409', async () => {
    const reader = 'purged@shop.co.il';
    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: reader, body: 'הצטרפות', messageId: '<rel-5@shop.co.il>',
    });
    const qid = await quarantineIdFor(reader);

    // Simulate the A4 short-TTL purge (`purge_expired_raw_inbound`) having already run.
    await t.db.withSystem((tx) => tx.query(
      `UPDATE inbound_messages SET text_body=NULL, stripped_text=NULL, purged_at=now()
        WHERE id = (SELECT inbound_message_id FROM inbound_quarantine WHERE id = $1)`, [qid]));

    const res = await api<{ error: string }>(t, shopSession, 'POST', `/api/inbound/quarantine/${qid}/release`);
    assert.equal(res.status, 409);
    assert.equal(res.body.error, 'body_purged');
  });

  it('tenant B cannot release tenant A\'s row (AC-D2)', async () => {
    const reader = 'crosstenant@shop.co.il';
    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: reader, body: 'הצטרפות', messageId: '<rel-6@shop.co.il>',
    });
    const qid = await quarantineIdFor(reader);

    const yeshivaSession = await signIn(t, yeshiva);
    const res = await api(t, yeshivaSession, 'POST', `/api/inbound/quarantine/${qid}/release`);
    assert.equal(res.status, 404);

    const qRow = (await quarantined(t.db)).find((r) => r.id === qid);
    assert.equal(qRow!.releasedAt, null, 'the row must be untouched by the other tenant\'s attempt');
  });

  it('dismiss closes a row with no action, and is idempotent; release/dismiss are mutually exclusive', async () => {
    const reader = 'dismissed@shop.co.il';
    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: reader, body: 'הצטרפות', messageId: '<rel-7@shop.co.il>',
    });
    const qid = await quarantineIdFor(reader);

    const first = await api<{ kind: string }>(t, shopSession, 'POST', `/api/inbound/quarantine/${qid}/dismiss`);
    assert.equal(first.status, 200);
    assert.equal(first.body.kind, 'dismissed');

    const second = await api<{ kind: string }>(t, shopSession, 'POST', `/api/inbound/quarantine/${qid}/dismiss`);
    assert.equal(second.status, 200);
    assert.equal(second.body.kind, 'already_dismissed', 'idempotent: a second dismiss is a no-op');

    const releaseAfterDismiss = await api<{ error: string }>(
      t, shopSession, 'POST', `/api/inbound/quarantine/${qid}/release`);
    assert.equal(releaseAfterDismiss.status, 409);
    assert.equal(releaseAfterDismiss.body.error, 'already_dismissed');

    const subs = (await subscribers(t.db, shop.id)).filter((s) => s.email === reader);
    assert.equal(subs.length, 0, 'a dismiss never creates anything');
  });

  it('release and dismiss both 404 on an unknown quarantine id', async () => {
    const missing = '00000000-0000-0000-0000-000000000000';
    const rel = await api(t, shopSession, 'POST', `/api/inbound/quarantine/${missing}/release`);
    assert.equal(rel.status, 404);
    const dis = await api(t, shopSession, 'POST', `/api/inbound/quarantine/${missing}/dismiss`);
    assert.equal(dis.status, 404);
  });
});
