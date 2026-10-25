/**
 * QA3-01 — the §2.7 "נשלח ל-N אנשים" header (`readFileLedgerSummary`'s `recipients` count) and
 * the Files list / file-detail drive-source-badge count (`FileSummary.recipientCount`, the same
 * `FILE_COLUMNS` SQL) both undercount by counting ONLY `DISTINCT recipient_email FROM
 * file_shares` — a table written EXCLUSIVELY by the private-share lane
 * (`db/repositories/sharing.ts`'s `claimShare`, called only from `domain/sharing/engine.ts`).
 * The attachment lane — the DEFAULT lane for every file at or under `ATTACHMENT_MAX_BYTES`
 * (~15 MB), i.e. most files a real tenant ever uploads — never writes a `file_shares` row at
 * all, so a file delivered only ever as an attachment reports **zero** recipients everywhere
 * this count is shown, even after a real, successful, `sent_attachment` delivery.
 *
 * THIS IS THE EXACT REGRESSION migrations 0215/0217 already fixed once, for a DIFFERENT query:
 * `v_file_recipients` was rebuilt `FROM file_shares` by 0215 (silently reverting 0020's original
 * fix), dropping every attachment-lane recipient from "who has received this file" — caught by
 * `AC-F7.share-audit.test.ts` going red, and fixed by 0217, which drives the view from
 * `file_requests` instead (every lane produces a request row) and LEFT JOINs `file_shares` only
 * for the provider-specific columns. `readFileLedgerSummary` (`domain/dashboard/files.ts`) and
 * `FILE_COLUMNS`'s `recipient_count` subquery are a COMPLETELY SEPARATE code path from that view
 * (grep confirms `v_file_recipients` is not queried by ANY route in this codebase — it is
 * "implemented but not wired", `CLAUDE.md` §3) and were never touched by 0217's fix, so they
 * still carry the original, once-already-fixed-elsewhere bug today.
 *
 * `readFileLedger` (the per-ROW ledger `GET /api/files/:id/recipients` also returns) is UNAFFECTED
 * — it is driven from `file_requests` and correctly classifies an attachment-lane grant as
 * `sent_attachment` — which is what makes this bug so easy to miss: the row is right there in the
 * ledger table, decision `sent_attachment`, and the header sitting one line above it says
 * "נשלח ל-0 אנשים" anyway.
 *
 * Flagged by the orchestrator's own QA brief for the Drive-connection gate as "the lesson-class
 * check the engineer flagged" — confirmed live below with NO Drive connection involved at all,
 * because the bug is not Drive-specific: it undercounts every tenant's attachment-lane
 * deliveries, Drive tier or not. (It also silently undercounts Drive-tier `drive_fallback`
 * deliveries in a MIXED broadcast where some recipients got the file by attachment and others by
 * Drive — the summary would show only the Drive-lane recipients as "sent".)
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { seedStorageAccounts, uploadTestFile, makeSubscriber } from '../helpers/files.ts';

describe('QA3-01: the file-ledger recipient count undercounts attachment-lane deliveries', () => {
  let t: TestApp; let shop: TestTenant; let owner: Session;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'qa301' });
    await seedStorageAccounts(t.db);
    shop = await createTenant(t.db, 'qa301shop');
    owner = await signIn(t, shop);
    await makeSubscriber(t.db, shop.id, 'reader@example.com');
  });
  after(async () => { await t?.drop(); });

  it('a real, successful attachment-lane delivery reports recipients=0 everywhere the count is shown', async () => {
    // Well under ATTACHMENT_MAX_BYTES (15 MB default) -> the attachment lane, no file_shares row.
    const file = await uploadTestFile(t, shop, { name: 'small.pdf', sizeBytes: 1_000_000 });
    await deliverInbound(t, {
      to: shop.address(`+file-${file.requestToken}`), from: 'reader@example.com', body: '',
      messageId: '<qa301-1>',
    });

    // The ROW-level ledger already proves the delivery genuinely succeeded.
    const ledger = await api<{
      summary: { recipients: number; denied: number; pending: number };
      rows: { requesterEmail: string; decision: string }[];
    }>(t, owner, 'GET', `/api/files/${file.file.id}/recipients`);
    assert.equal(ledger.status, 200);
    const row = ledger.body.rows.find((r) => r.requesterEmail === 'reader@example.com');
    assert.ok(row, 'the delivery must actually appear in the row-level ledger');
    assert.equal(row!.decision, 'sent_attachment', 'this file really was delivered, by attachment');

    // THE BUG: the header count above that same table claims nobody received it.
    assert.equal(
      ledger.body.summary.recipients, 1,
      'BUG: readFileLedgerSummary counts DISTINCT recipient_email FROM file_shares only, which ' +
      'the attachment lane never writes — the §2.7 header reads "נשלח ל-0 אנשים" for a file that ' +
      'was, in fact, sent to exactly one real recipient a moment ago',
    );

    // The Files list badge (same FILE_COLUMNS SQL) carries the identical bug.
    const files = await api<{ files: { id: string; recipientCount: number }[] }>(t, owner, 'GET', '/api/files');
    const summary = files.body.files.find((f) => f.id === file.file.id);
    assert.ok(summary);
    assert.equal(
      summary!.recipientCount, 1,
      'BUG: the Files list recipientCount badge undercounts the same way, for the same reason',
    );

    // And the tenant-wide file log (§2.7's "יומן קבצים" global view) inherits the same summary query.
    const globalLog = await api<{ summary: { recipients: number; denied: number; pending: number } }>(
      t, owner, 'GET', '/api/file-log');
    assert.equal(
      globalLog.body.summary.recipients, 1,
      'BUG: the global file-log header undercounts across the whole tenant, not just per file',
    );
  });
});
