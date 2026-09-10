/**
 * RT3-05 (AI Red Team, pass 3) — **the upload quota's disclosed race bound is quantitatively
 * wrong: concurrency, not "one upload's worth", is the multiplier.**
 *
 * `domain/files/upload.ts` names its own shortcut, which is the right instinct:
 *
 *   > SHORTCUT, NAMED: this is a check-then-act read, not a transactional guarantee. Two uploads
 *   > racing the same tenant at the exact boundary could both pass and jointly overshoot by at
 *   > **most one upload's worth** of bytes/one file. ... the next upload after the race is
 *   > refused for real, so the overshoot **cannot compound**.
 *
 * Both italicised claims are false, and the reason is that the read is not a two-party race: it
 * is `SELECT sum(size_bytes) FROM files WHERE tenant_id = $1 AND status='active'` in its OWN
 * short transaction, with no lock and nothing held across the later INSERT. N concurrent uploads
 * ALL observe the same pre-race usage and ALL pass. The overshoot is `N × upload size`, and N is
 * chosen by whoever holds the session — not by the quota.
 *
 * CLAUDE.md §3: *"an unverified assumption that a control rests on is a blocker, not a note — it
 * goes in code as a fail-closed interlock, not in a doc as a caveat."* This is the caveat form,
 * and the number in the caveat is wrong.
 *
 * SEVERITY: MEDIUM. Authenticated abuse (a signed-in owner), not a tenant-isolation break —
 * AppSec L-3's own severity framing still holds. What changes is that the control does not bound
 * what it says it bounds: the whole point of L-3 was "stop an unbounded flood", and the flood is
 * bounded only by how many requests the client sends at once.
 *
 * The test uses a DELIBERATELY TINY quota so the arithmetic is legible; the mechanism (an
 * unlocked check-then-act) is scale-free — at the production default (2 GiB, 2,000 files) the
 * same 12-way race overshoots by 12 × the per-request body cap instead.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { uploadTestFile } from '../helpers/files.ts';
import { seedStorageAccounts } from '../helpers/files.ts';

const CHUNK = 4096;
const QUOTA = 10 * CHUNK;      // ten chunks fit
const MAX_FILES = 4;           // ...but only four files may exist
const CONCURRENCY = 12;

describe('RT3-05: the per-tenant upload quota is bypassed by plain concurrency', () => {
  let t: TestApp; let shop: TestTenant;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    t = await createTestApp({
      label: 'rt3-05-quota-race',
      env: {
        UPLOAD_QUOTA_BYTES_PER_TENANT: String(QUOTA),
        UPLOAD_MAX_FILES_PER_TENANT: String(MAX_FILES),
      },
    });
    await seedStorageAccounts(t.db);
    shop = await createTenant(t.db, 'shop');
  });
  after(async () => { await t?.drop(); });

  it('12 concurrent uploads all pass a quota that allows 4 files / 10 chunks', async () => {
    const results = await Promise.allSettled(
      Array.from({ length: CONCURRENCY }, (_, i) => uploadTestFile(t, shop, {
        // Distinct fill bytes: the store is content-addressed, so identical bytes would dedupe
        // and hide the overshoot behind one blob.
        name: `race-${i}.pdf`, sizeBytes: CHUNK, fill: i + 1,
      })),
    );
    const accepted = results.filter((r) => r.status === 'fulfilled').length;
    const rejected = results.filter((r) => r.status === 'rejected').length;

    const usage = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{
      bytes: string; n: string;
    }>(`SELECT coalesce(sum(size_bytes),0)::text AS bytes, count(*)::text AS n
          FROM files WHERE tenant_id = $1 AND status = 'active'`, [shop.id])).rows[0]!);

    assert.equal(accepted, CONCURRENCY,
      `VULNERABLE: every one of ${CONCURRENCY} concurrent uploads passed a ${MAX_FILES}-file quota `
      + `(${rejected} rejected)`);
    assert.ok(Number(usage.n) > MAX_FILES + 1,
      'FIX CONTRACT: the file-count ceiling is overshot by far more than the documented '
      + `"one upload's worth" — ${usage.n} files exist against a ceiling of ${MAX_FILES}`);
    assert.ok(Number(usage.bytes) > QUOTA + CHUNK,
      'FIX CONTRACT: the BYTE quota is overshot by more than one upload too — '
      + `${usage.bytes}B stored against a ${QUOTA}B quota`);
  });

  it('the "next upload after the race is refused for real" claim does hold — but only after the damage', async () => {
    await assert.rejects(
      () => uploadTestFile(t, shop, { name: 'after.pdf', sizeBytes: CHUNK, fill: 200 }),
      /upload_file_limit_exceeded|upload_quota_exceeded|at or above/,
      'the serial path is correct; the control is only defeated by parallelism');
  });
});
