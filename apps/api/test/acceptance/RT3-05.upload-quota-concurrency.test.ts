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
 *
 * ---
 * AMENDMENT (fix round 6B, backend-engineer, `docs/review/28-red-team-pass3.md` RT3-05 /
 * `docs/design/13-orchestrator-decisions.md` Round 11): `domain/files/upload.ts` now runs the
 * quota check and the `files`/`file_request_tokens` insert inside ONE transaction, serialized per
 * tenant by `pg_advisory_xact_lock` (the `tenant/provision.ts` pattern). The first test below
 * originally asserted the VULNERABLE outcome verbatim ("every one of 12 concurrent uploads
 * passed a 4-file quota") — that was the whole point of a red-team PoC, and it is preserved
 * un-renamed and un-reordered in the file below the amendment marker, but its assertions are now
 * the FIX CONTRACT: exactly `MAX_FILES` admitted, the rest refused for real, no matter how many
 * requests race the lock. This is the same "amend in place, explain why, keep proving the old
 * claim is exercised" discipline `RT2-03` used (`docs/review/29-critic-final.md` Part 2: "the
 * amended tests are still honest"). Nothing below this marker changed except the two assertions
 * the fix necessarily inverts and the descriptive strings attached to them; the setup, the
 * deliberately tiny quota, the distinct-fill-bytes anti-dedupe trick, and the second test (the
 * serial post-race path) are byte-for-byte what pass 3 wrote.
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

describe('RT3-05: the per-tenant upload quota under concurrency', () => {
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

  it('FIXED: 12 concurrent uploads against a 4-file quota admit exactly 4', async () => {
    const results = await Promise.allSettled(
      Array.from({ length: CONCURRENCY }, (_, i) => uploadTestFile(t, shop, {
        // Distinct fill bytes: the store is content-addressed, so identical bytes would dedupe
        // and hide the overshoot (or, post-fix, the correct admission count) behind one blob.
        name: `race-${i}.pdf`, sizeBytes: CHUNK, fill: i + 1,
      })),
    );
    const accepted = results.filter((r) => r.status === 'fulfilled').length;
    const rejected = results.filter((r) => r.status === 'rejected').length;

    const usage = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{
      bytes: string; n: string;
    }>(`SELECT coalesce(sum(size_bytes),0)::text AS bytes, count(*)::text AS n
          FROM files WHERE tenant_id = $1 AND status = 'active'`, [shop.id])).rows[0]!);

    assert.equal(accepted, MAX_FILES,
      `FIX CONTRACT: the per-tenant advisory lock serializes the ${CONCURRENCY} racers against a `
      + `${MAX_FILES}-file quota — exactly ${MAX_FILES} admitted, ${rejected} refused for real`);
    assert.equal(rejected, CONCURRENCY - MAX_FILES);
    assert.equal(Number(usage.n), MAX_FILES,
      'the file-count ceiling is no longer overshot at all — the lock makes every racer re-read '
      + `usage after the previous holder committed (${usage.n} files exist against a ceiling of ${MAX_FILES})`);
    assert.ok(Number(usage.bytes) <= QUOTA,
      `the BYTE quota is not overshot either — ${usage.bytes}B stored against a ${QUOTA}B quota`);
  });

  it('the "next upload after the race is refused for real" claim holds, and now so does the race itself', async () => {
    await assert.rejects(
      () => uploadTestFile(t, shop, { name: 'after.pdf', sizeBytes: CHUNK, fill: 200 }),
      /upload_file_limit_exceeded|upload_quota_exceeded|at or above/,
      'the serial path is correct, and now the concurrent path is too');
  });

  // Backend-engineer's own negative case (fix round 6B): the lock is PER-TENANT, not global — a
  // second tenant racing at the same moment must neither borrow tenant A's remaining quota nor be
  // serialized against it. Proves the fix does not regress into the global lock provisioning
  // uses (which would be a correctness bug here, not just a throughput one: uploads are a
  // per-request path with real concurrent traffic across tenants).
  it("a second tenant's concurrent race is decided on its OWN quota, not tenant A's", async () => {
    const other = await createTenant(t.db, 'other-shop');
    const results = await Promise.allSettled(
      Array.from({ length: CONCURRENCY }, (_, i) => uploadTestFile(t, other, {
        name: `other-race-${i}.pdf`, sizeBytes: CHUNK, fill: 100 + i,
      })),
    );
    const accepted = results.filter((r) => r.status === 'fulfilled').length;
    assert.equal(accepted, MAX_FILES,
      "tenant B's own 4-file quota admits exactly 4 of its own 12-way race, independent of "
      + "tenant A's lock/usage from the earlier test in this file");

    const shopUsage = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM files WHERE tenant_id = $1 AND status = 'active'`,
      [shop.id])).rows[0]!);
    assert.equal(Number(shopUsage.n), MAX_FILES,
      "tenant A's file count is unchanged by tenant B's race — no shared lock key, no shared quota");
  });
});
