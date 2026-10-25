/**
 * apps/api/test/integration/dashboard-writes.test.ts — the four write paths the dashboard owns.
 *
 * Everything else in the dashboard reads. These four change state, and each one is guarding a
 * specific ruling rather than a feature:
 *
 *   F1  `סמן כמוסר` — the one-click unsubscribe. In practice the PRIMARY unsubscribe path, since
 *       a broadcast's Reply-To is the owner's own mailbox and a "הסר" reply lands there.
 *   D8  the consent mode is support-assisted: the app role CANNOT weaken it, and the proof is a
 *       database privilege error, not a missing button.
 *   §2.9A the reply-to address moves only after a code mailed TO IT comes back.
 *   §2.8  the approval queue can approve a DMARC-verified request and can never approve anything
 *       else, because nothing else has a row to approve.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp, token } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';

const READER = 'reader@example.com';

describe('the dashboard write paths', () => {
  let t: TestApp; let shop: TestTenant; let session: Session;
  const ownerEmail = 'owner@shop.example';

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    t = await createTestApp({ label: 'dashwrites' });
    shop = await createTenant(t.db, 'shop', { ownerEmail });
    session = await signIn(t, shop, { email: ownerEmail });

    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: READER, body: 'הצטרפות', messageId: '<w1>' });
    const confirmToken = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{
      confirm_token: string }>(
      `SELECT confirm_token FROM subscribers WHERE email=$1::citext`, [READER])).rows[0]!.confirm_token);
    await deliverInbound(t, {
      to: shop.address(`+confirm-${confirmToken}`), from: READER, body: 'כן', messageId: '<w2>' });
  });
  after(async () => { await t?.drop(); });

  // -------------------------------------------------------------------------------------------
  // F1 — "סמן כמוסר · ביקש/ה להסיר"
  // -------------------------------------------------------------------------------------------
  it('F1: one click does the FULL unsubscribe — status, suppression, consent, acknowledgement', async () => {
    const list = await api<{ rows: { id: string; email: string; status: string }[] }>(
      t, session, 'GET', `/api/subscribers?q=${encodeURIComponent(READER)}`);
    const subscriber = list.body.rows[0]!;
    assert.equal(subscriber.status, 'ACTIVE');

    const before = t.outbound.sent.length;
    const res = await api<{ kind: string }>(
      t, session, 'POST', `/api/subscribers/${subscriber.id}/unsubscribe`);
    assert.equal(res.status, 200);
    assert.equal(res.body.kind, 'unsubscribed');
    await t.app.worker.drain();

    const state = await t.db.withTenant(shop.id, async (tx) => ({
      status: (await tx.query<{ status: string }>(
        `SELECT status::text AS status FROM subscribers WHERE id=$1`, [subscriber.id])).rows[0]!.status,
      suppression: (await tx.query<{ reason: string; permanent: boolean }>(
        `SELECT reason::text AS reason, permanent FROM suppressions WHERE email=$1::citext`,
        [READER])).rows[0],
      consent: (await tx.query<{ state: string }>(
        `SELECT state::text AS state FROM consent_records WHERE subscriber_id=$1`,
        [subscriber.id])).rows[0]!.state,
    }));

    assert.equal(state.status, 'UNSUBSCRIBED');
    assert.equal(state.consent, 'revoked');
    assert.equal(state.suppression?.reason, 'unsubscribe');
    // Not permanent, and this is the load-bearing half: §4.3 tells the recipient they can come
    // back by replying "הצטרפות". A permanent row would make the activation trigger refuse them
    // and turn that sentence into a lie the schema enforced.
    assert.equal(state.suppression?.permanent, false);

    // §2.2's dialog promises "נשלח אליו אישור הסרה", so the write path must actually send it.
    const sent = t.outbound.sent.slice(before);
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.to, READER);
    assert.match(sent[0]!.subject, /^הוסרתם מרשימת התפוצה של/);

    // …and the action is in the trail with the human who took it (UX §2.9's actor rule).
    const trail = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{
      actor_user_id: string | null; decision: string }>(
      `SELECT actor_user_id, decision FROM audit_log
        WHERE action='dashboard.subscriber_unsubscribed' ORDER BY id DESC LIMIT 1`)).rows[0]);
    assert.equal(trail?.decision, 'granted');
    assert.equal(trail?.actor_user_id, session.userId);
  });

  it('F1 is idempotent: a second click is a no-op, and does NOT send a second mail', async () => {
    const list = await api<{ rows: { id: string }[] }>(
      t, session, 'GET', `/api/subscribers?q=${encodeURIComponent(READER)}`);
    const before = t.outbound.sent.length;
    const res = await api<{ kind: string }>(
      t, session, 'POST', `/api/subscribers/${list.body.rows[0]!.id}/unsubscribe`);
    await t.app.worker.drain();
    assert.equal(res.body.kind, 'already_unsubscribed');
    assert.equal(t.outbound.sent.length, before,
      'a second "are you sure" message after an unsubscribe would itself be an unlawful send');
  });

  // -------------------------------------------------------------------------------------------
  // Settings
  // -------------------------------------------------------------------------------------------
  it('the permitted settings edits apply, and are recorded with actor and values', async () => {
    const res = await api<{ settings: { senderIdentityLine: string; commercialLabel: boolean;
      welcomeText: string | null }; tenant: { displayName: string } }>(
      t, session, 'PATCH', '/api/settings', {
        displayName: 'ישראל כהן',
        senderIdentityLine: 'ישראל כהן · 03-1234567',
        commercialLabel: false,
        welcomeText: 'תודה שהצטרפתם. נשלח עדכון פעם בשבוע.',
      });
    assert.equal(res.status, 200);
    assert.equal(res.body.tenant.displayName, 'ישראל כהן');
    assert.equal(res.body.settings.senderIdentityLine, 'ישראל כהן · 03-1234567');
    assert.equal(res.body.settings.commercialLabel, false);

    const trail = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{
      actor_user_id: string | null; detail: Record<string, unknown> }>(
      `SELECT actor_user_id, detail FROM audit_log
        WHERE action='dashboard.settings_changed' ORDER BY id DESC LIMIT 1`)).rows[0]);
    assert.equal(trail?.actor_user_id, session.userId);
    // The VALUES are recorded, not just the timestamp: a settings change that cannot be diffed
    // later is not an audit trail (UX §2.9).
    assert.ok(JSON.stringify(trail?.detail).includes('03-1234567'));
  });

  it('A9: settings copy that would introduce a link into a sent message is refused', async () => {
    const res = await api<{ errors: string[] }>(t, session, 'PATCH', '/api/settings', {
      welcomeText: 'ברוכים הבאים! פרטים באתר https://example.co.il/info',
    });
    assert.equal(res.status, 400);
    assert.ok(res.body.errors.some((e) => e.startsWith('welcomeText')),
      'a link on an unwhitelisted domain is a dead end printed in the owner\'s own name');
  });

  it('D8: the consent mode is displayed but cannot be weakened by the app role', async () => {
    const view = await api<{ tenant: { consentMode: string }; consentModeEditable: boolean }>(
      t, session, 'GET', '/api/settings');
    assert.equal(view.body.tenant.consentMode, 'double_opt_in');
    assert.equal(view.body.consentModeEditable, false);

    // The API offers no route for it at all — and underneath, the database refuses the app role
    // outright, so a future route added in error would fail too. That is D8 as a privilege, not
    // as a missing button.
    await assert.rejects(
      () => t.db.withTenant(shop.id, (tx) => tx.query(
        `UPDATE tenants SET consent_mode='single_opt_in' WHERE id=$1`, [shop.id])),
      /insufficient_privilege|support-assisted|42501/,
    );

    // The platform role can, which is what "support-assisted" means.
    await t.db.withSystem((tx) => tx.query(
      `UPDATE tenants SET consent_mode='single_opt_in' WHERE id=$1`, [shop.id]));
    const after = await api<{ tenant: { consentMode: string } }>(t, session, 'GET', '/api/settings');
    assert.equal(after.body.tenant.consentMode, 'single_opt_in', 'AC-S6: the mode is still shown');
    await t.db.withSystem((tx) => tx.query(
      `UPDATE tenants SET consent_mode='double_opt_in' WHERE id=$1`, [shop.id]));
  });

  it('§2.9A: the reply-to address moves only after a code mailed TO IT comes back', async () => {
    const proposed = 'israel@gmail.example';
    const before = t.outbound.sent.length;

    const requested = await api<{ ok: boolean; proposed: string }>(
      t, session, 'POST', '/api/settings/reply-to/request', { email: proposed });
    assert.equal(requested.status, 200);
    await t.app.worker.drain();

    // The code goes to the PROPOSED address. That IS the control: only someone who can read that
    // mailbox can finish the change.
    const mail = t.outbound.sent.slice(before)[0]!;
    assert.equal(mail.to, proposed);
    assert.doesNotMatch(mail.textBody, /https?:\/\//, 'A9 applies here too');
    const code = mail.subject.match(/(\d{6})/)![1]!;

    // Nothing has moved yet.
    let view = await api<{ tenant: { ownerEmail: string }; pendingReplyTo: { proposed: string } | null }>(
      t, session, 'GET', '/api/settings');
    assert.equal(view.body.tenant.ownerEmail, ownerEmail, 'an unverified address must not take effect');
    assert.equal(view.body.pendingReplyTo?.proposed, proposed);

    const wrong = await api(t, session, 'POST', '/api/settings/reply-to/confirm',
      { code: code === '000000' ? '111111' : '000000' });
    assert.equal(wrong.status, 400);
    view = await api(t, session, 'GET', '/api/settings');
    assert.equal(view.body.tenant.ownerEmail, ownerEmail);

    const ok = await api<{ ok: boolean; ownerEmail: string }>(
      t, session, 'POST', '/api/settings/reply-to/confirm', { code });
    assert.equal(ok.status, 200);
    view = await api(t, session, 'GET', '/api/settings');
    assert.equal(view.body.tenant.ownerEmail, proposed);
    assert.equal(view.body.pendingReplyTo, null);

    // Put it back: the rest of the file depends on the owner address.
    await t.db.withSystem((tx) => tx.query(
      `UPDATE tenants SET owner_email=$2::citext WHERE id=$1`, [shop.id, ownerEmail]));
  });

  // -------------------------------------------------------------------------------------------
  // §2.8 — the approval queue
  // -------------------------------------------------------------------------------------------
  it('approving a queued request upgrades the trust basis and says honestly whether it was sent', async () => {
    const requestId = await seedUnknownRequest(t, shop, 'stranger@example.com');

    const res = await api<{ kind: string; delivered: boolean }>(
      t, session, 'POST', `/api/inbound/approvals/${requestId}/approve`, { remember: false });
    assert.equal(res.status, 200);
    assert.equal(res.body.kind, 'approved');
    // No delivery hook is wired in this phase (Phase 6 owns it), so the response says `false`
    // rather than claiming a send that did not happen. §2.6: partial success is shown as partial.
    assert.equal(res.body.delivered, false);

    const state = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{
      trust_basis: string; state: string }>(
      `SELECT trust_basis::text AS trust_basis, state::text AS state
         FROM file_requests WHERE id=$1`, [requestId])).rows[0]);
    assert.equal(state?.trust_basis, 'confirmed');
    // A3, in the schema: an `unknown` requester can never be `granted`, so the upgrade had to
    // happen before any delivery could.
    assert.equal(state?.state, 'pending_confirmation');

    const allowlisted = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM requester_allowlist`)).rows[0]!.n);
    assert.equal(allowlisted, '0',
      'a one-off approval must not silently become standing permission');
  });

  it('"remember this address" is the only thing that writes to the allowlist', async () => {
    const requestId = await seedUnknownRequest(t, shop, 'friend@example.com');
    await api(t, session, 'POST', `/api/inbound/approvals/${requestId}/approve`, { remember: true });

    const row = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{
      email: string; created_by: string | null }>(
      `SELECT email::text AS email, created_by FROM requester_allowlist`)).rows[0]);
    assert.equal(row?.email, 'friend@example.com');
    assert.equal(row?.created_by, session.userId);
  });

  it('rejecting resolves the request and never sends the file', async () => {
    const requestId = await seedUnknownRequest(t, shop, 'nope@example.com');
    const before = t.outbound.sent.length;
    const res = await api<{ kind: string }>(
      t, session, 'POST', `/api/inbound/approvals/${requestId}/reject`);
    assert.equal(res.body.kind, 'rejected');
    await t.app.worker.drain();
    assert.equal(t.outbound.sent.length, before);

    const state = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ state: string }>(
      `SELECT state::text AS state FROM file_requests WHERE id=$1`, [requestId])).rows[0]!.state);
    assert.equal(state, 'denied');

    // Already resolved: a second decision on the same row is a 404, not a second audit entry.
    const again = await api(t, session, 'POST', `/api/inbound/approvals/${requestId}/reject`);
    assert.equal(again.status, 404);
  });

  it('a request that failed sender verification has no row to approve at all (AC-I2)', async () => {
    // The `file_requests` CHECK is `dmarc_result = 'pass'`, so the queue cannot contain one.
    // This is §2.8's "no approve action, none" expressed where a UI conditional cannot undo it.
    await assert.rejects(
      () => t.db.withTenant(shop.id, async (tx) => {
        const fileId = (await tx.query<{ id: string }>(
          `SELECT id FROM files LIMIT 1`)).rows[0]!.id;
        const tokenId = (await tx.query<{ id: string }>(
          `SELECT id FROM file_request_tokens WHERE file_id=$1 LIMIT 1`, [fileId])).rows[0]!.id;
        await tx.query(
          `INSERT INTO file_requests (tenant_id, file_id, token_id, requester_email, dmarc_result,
              trust_basis, state)
           VALUES ($1,$2,$3,'spoofed@example.com','fail','unknown','pending_confirmation')`,
          [shop.id, fileId, tokenId]);
      }),
      /check|dmarc/i,
    );
  });
});

/** A DMARC-verified request from an address we do not know — the only thing the queue holds. */
async function seedUnknownRequest(t: TestApp, shop: TestTenant, requester: string): Promise<string> {
  const storageAccountId = await t.db.withSystem(async (tx) => (await tx.query<{ id: string }>(
    `INSERT INTO storage_accounts (provider, kind, display_name, credential_ref, root_folder_id)
     VALUES ('gdrive','private_share','central','GOOGLE_OAUTH_REFRESH_TOKEN','root')
     ON CONFLICT (provider, credential_ref) DO UPDATE SET display_name=excluded.display_name
     RETURNING id`)).rows[0]!.id);

  return t.db.withTenant(shop.id, async (tx) => {
    let fileId = (await tx.query<{ id: string }>(`SELECT id FROM files LIMIT 1`)).rows[0]?.id;
    if (!fileId) {
      fileId = (await tx.query<{ id: string }>(
        `INSERT INTO files (tenant_id, name, size_bytes, sha256, blob_key)
         VALUES ($1,'שיעור.mp3',5000000,repeat('d',64),'blob/shop/audio') RETURNING id`,
        [shop.id])).rows[0]!.id;
      await tx.query(
        `INSERT INTO public_links (tenant_id, file_id, storage_account_id, external_id, link_id, url)
         VALUES ($1,$2,$3,'ext-a','lnk-a','https://example.invalid/a')`,
        [shop.id, fileId, storageAccountId]);
    }
    let tokenId = (await tx.query<{ id: string }>(
      `SELECT id FROM file_request_tokens WHERE file_id=$1 LIMIT 1`, [fileId])).rows[0]?.id;
    if (!tokenId) {
      tokenId = (await tx.query<{ id: string }>(
        `INSERT INTO file_request_tokens (tenant_id, file_id, token) VALUES ($1,$2,$3) RETURNING id`,
        [shop.id, fileId, token('shop-audio')])).rows[0]!.id;
    }
    const req = await tx.query<{ id: string }>(
      `INSERT INTO file_requests (tenant_id, file_id, token_id, requester_email, dmarc_result,
          trust_basis, state)
       VALUES ($1,$2,$3,$4::citext,'pass','unknown','pending_confirmation') RETURNING id`,
      [shop.id, fileId, tokenId, requester]);
    return req.rows[0]!.id;
  });
}
