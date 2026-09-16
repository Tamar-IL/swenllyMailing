/**
 * RT6-05 (AI Red Team, pass 6 — **Medium**) — *`recordAccountDegradation`'s own doc comment
 * promises the typed code "never a raw provider body — architecture §2.1's `last_error_code`
 * rule", and then writes Google's raw response text into the audit row two lines below it.*
 *
 *     // domain/sharing/engine.ts#recordAccountDegradation
 *     await markAccountDegraded(tx, tenantId, storageAccountId, err.code, at);   // ← typed. good.
 *     await audit(tx, {
 *       …, detail: { storageAccountId, errorCode: err.code, message: err.message },  // ← raw.
 *     });
 *
 * For a `StorageExhaustedError` this is harmless: that class's `message` is a fixed string it
 * builds itself. For an `AuthError` it is not — `adapters/gdrive/privateShare.ts#fail` constructs
 *
 *     throw new AuthError('gdrive', `${what}: ${text || res.status}`);
 *
 * where `text` is `body.error.message` concatenated with every `errors[].reason`/`message` Google
 * sent. `AuthError` is one of the two classes `rotate`'s catch degrades on, so every ordinary
 * Drive 401/403 — and, per RT6-02, a full Drive in Google's current error shape — puts an
 * unbounded, provider-authored string into `audit_log.detail.message`.
 *
 * WHY IT MATTERS, in this codebase's own terms:
 *
 *   - It is the rule the adjacent comment claims to follow. A comment that asserts a property the
 *     next statement breaks is worse than no comment: it is what a reviewer greps for and trusts.
 *   - `domain/alerts/alerts.ts` states the sibling rule for operator-facing text explicitly:
 *     "Never a raw subscriber/requester address… a tenant id, a lane name, a job kind, a hashed
 *     sender." The audit trail is read by the same operators, through the dashboard's own feed.
 *   - The `permissions.create` call this most often fails on carries `emailAddress: <the
 *     requester's address>`, taken from `file_requests.requester_email` — an UNTRUSTED inbound
 *     email address. Whether Google echoes it back in an error body is the part I could not verify
 *     against the real API (see the report's "what I did not verify"), but the sink does not care:
 *     whatever Google returns is copied verbatim into tenant-scoped storage.
 *
 * THE REQUIREMENT: architecture §2.1 — a failure is recorded by its TYPED code. The structured
 * provider text already has a home the adapter put it in (`ProviderError.detail.text`); the domain
 * should record the code, not re-serialise the provider's prose into a tenant's audit trail.
 *
 * MECHANISM OF THIS TEST: the file is provisioned into the customer's Drive through the ordinary
 * end-to-end path (real routes, real adapter, fake Google), and then `grantShare` is called
 * DIRECTLY with a `PrivateSharePort` whose `addViewer`/`copy` raise the exact `AuthError` shape
 * `adapters/gdrive/privateShare.ts#fail` builds for a Drive 403 — `new AuthError('gdrive',
 * `${what}: ${text}`)`, with `text` being the provider's own body. Substituting the port rather
 * than the HTTP endpoint is deliberate: `test/helpers/driveApp.ts` passes the fake server's
 * `baseUrl` to the adapter explicitly, so a `GDRIVE_BASE_URL` env override does not reach it, and
 * editing a shipped helper is out of this report's scope. The error VALUE is what this finding is
 * about, and it is reproduced verbatim.
 */
import { before, after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant } from '../helpers/app.ts';
import { createDriveTestApp, type DriveTestApp } from '../helpers/driveApp.ts';
import { signIn, api, type Session } from '../helpers/dashboard.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { uploadTestFile, seedStorageAccounts, makeSubscriber } from '../helpers/files.ts';
import { manualClock, type ManualClock } from '../../src/lib/clock.ts';
import { grantShare } from '../../src/domain/sharing/engine.ts';
import { AuthError } from '../../src/lib/errors.ts';
import type { PrivateSharePort } from '../../src/ports/types.ts';
import type { FileRecord } from '../../src/domain/delivery/lane.ts';

/** Stands in for whatever Google chooses to put in an error body. */
const MARKER = 'RT6-05-PROVIDER-AUTHORED-TEXT-requester-was@attacker.example';

/**
 * Exactly what `adapters/gdrive/privateShare.ts#fail` throws for a Drive 403 that is neither
 * `storageQuotaExceeded` nor `rateLimitExceeded`:
 *   `throw new AuthError('gdrive', `${what}: ${text || res.status}`)`
 * where `text` = `body.error.message` + every `errors[].reason`/`errors[].message`.
 */
const asTheAdapterWouldThrow = (what: string): AuthError =>
  new AuthError('gdrive', `${what}: ${MARKER} forbidden ${MARKER}`, { what, text: MARKER });

describe('RT6-05: a provider-authored error body never reaches the audit trail', () => {
  let t: DriveTestApp; let clock: ManualClock;
  let shop: Awaited<ReturnType<typeof createTenant>>; let owner: Session;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    clock = manualClock('2026-09-16T06:00:00.000Z');
    t = await createDriveTestApp({ label: 'rt6five', clock });
    await seedStorageAccounts(t.db);
    shop = await createTenant(t.db, 'rt6fiveshop');
    owner = await signIn(t, shop);
    await makeSubscriber(t.db, shop.id, 'reader@example.com');

    t.server.nextAccount('rt6-05-owner', { email: 'owner@personal.example', hd: null });
    const start = await api<{ authorizeUrl: string }>(t, owner, 'POST', '/api/integrations/drive/connect');
    const redirected = await fetch(start.body.authorizeUrl, { redirect: 'manual' });
    const query = new URL(redirected.headers.get('location')!).search;
    await api(t, owner, 'GET', `/api/integrations/drive/callback${query}`);
    const connected = await api<{ connected: boolean }>(t, owner, 'GET', '/api/integrations/drive');
    assert.equal(connected.body.connected, true, 'setup check: the customer Drive is connected');
  });
  after(async () => { await t?.drop(); });

  it("the degradation audit row records the typed code, not Google's prose", async () => {
    // A real copy, provisioned into the customer's Drive by the ordinary end-to-end path.
    const uploaded = await uploadTestFile(t, shop, { name: 'big.pdf', sizeBytes: 20_000_000 });
    await deliverInbound(t, {
      to: shop.address(`+file-${uploaded.requestToken}`), from: 'reader@example.com', body: '',
      messageId: '<rt6-05-1>',
    });
    await t.app.worker.drain();

    const copy = await t.db.withTenant(shop.id, (tx) => tx.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM file_copies fc JOIN storage_accounts sa ON sa.id=fc.storage_account_id
        WHERE fc.tenant_id=$1 AND fc.state='active' AND sa.kind='customer_drive'`, [shop.id]));
    assert.equal(copy.rows[0]!.n, '1', "setup check: the file really lives in the customer's Drive");

    // A Drive 403 on the grant, and the same 403 on the rotation's `files.copy` — the shape that
    // reaches `rotate`'s catch and therefore `recordAccountDegradation`.
    const failing: PrivateSharePort = {
      provider: 'gdrive',
      addViewer: async () => { throw asTheAdapterWouldThrow('permissions.create'); },
      copy: async () => { throw asTheAdapterWouldThrow('files.copy'); },
      upload: async () => { throw asTheAdapterWouldThrow('files.create'); },
      revokeViewer: async () => { throw asTheAdapterWouldThrow('permissions.delete'); },
      delete: async () => { throw asTheAdapterWouldThrow('files.delete'); },
    };

    const file: FileRecord = {
      id: uploaded.file.id, tenantId: shop.id, name: uploaded.file.name,
      sizeBytes: uploaded.file.sizeBytes, sha256: uploaded.file.sha256,
      blobKey: uploaded.file.blobKey, contentType: uploaded.file.contentType ?? null,
    };

    await grantShare(
      {
        db: t.db, clock, privateShare: failing, blobStore: t.app.ports.blobStore,
        config: { softThreshold: Infinity, pacePerMinute: 0 },
        queue: t.app.queue, alertWindowSeconds: t.config.alerts.windowSeconds,
      },
      { tenantId: shop.id, file, requesterEmail: 'second@example.com', fileStorage: 'customer_drive' },
    ).catch(() => { /* the engine rethrows once it has degraded — that is the path under test */ });

    const rows = await t.db.withTenant(shop.id, (tx) => tx.query<{ detail: Record<string, unknown> }>(
      `SELECT detail FROM audit_log WHERE tenant_id=$1 AND action='integration.drive_degraded'`,
      [shop.id]));

    assert.ok(rows.rows.length > 0,
      'setup check: an ordinary Drive 403 must degrade the account (architecture §2.5\'s '
      + '"not definitive" row, wired by the fix round)');

    const serialised = JSON.stringify(rows.rows.map((r) => r.detail));
    assert.ok(!serialised.includes(MARKER),
      "the provider's own error body was copied verbatim into `audit_log.detail.message` — "
      + "`recordAccountDegradation`'s doc comment one line above the write says the opposite "
      + '("never a raw provider body — architecture §2.1\'s `last_error_code` rule"). The typed '
      + '`errorCode` is the record; the prose is an unbounded, provider-authored string in a '
      + "tenant's audit trail, and `permissions.create` is called with an untrusted requester "
      + `address. Row(s): ${serialised}`);
  });
});
