/**
 * apps/api/test/integration/outbound-sends-retention.test.ts — decision E4.
 *
 * `outbound_sends` (0010) is the AC-S4 SEND LOG, it is append-only, and until 0040 nothing ever
 * removed a row from it. A table that only grows is a production incident with a long fuse.
 *
 * The rule the sweep has to get right is not "delete old rows". AC-S4 is worded as a JOIN of the
 * send log against the consent log — "zero broadcast sends without a matching confirmed consent
 * record" — so the send row is one half of a pair of evidence. Deleting it while the other half
 * is still retained under the F4 seven-year clock would quietly destroy the proof. Hence the
 * boundary is tested BOTH WAYS: a row past its TTL with live consent behind it must SURVIVE, and
 * the same row must go once that consent's own clock has run out.
 *
 * `sent_at` is set on insert rather than back-dated later, because the table refuses UPDATE —
 * which is itself asserted at the bottom, since 0040 had to reshape that trigger to make room for
 * the delete.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp, createTestDatabase } from '../helpers/db.ts';
import { seedStorageAccount, seedTenant, type SeededTenant } from '../helpers/seed.ts';
import type { Db } from '../../src/db/pool.ts';

/** The default `OUTBOUND_SENDS_TTL_DAYS`. Passed explicitly so the test says what it means. */
const TTL_DAYS = 400;

/** An address the seed gives a confirmed consent record with `retain_until = now() + 7 years`. */
const WITH_CONSENT = 'a1@omega.example';
/** Nobody the tenant has consent evidence for — a system mail to an address that never joined. */
const NO_CONSENT = 'stranger@elsewhere.example';

describe('E4: outbound_sends retention never outruns the consent evidence', () => {
  let ctx: Awaited<ReturnType<typeof createTestDatabase>>;
  let db: Db;
  let A: SeededTenant;

  const insertSend = (email: string, ageDays: number, id: string): Promise<void> =>
    db.withTenant(A.id, async (tx) => {
      await tx.query(
        `INSERT INTO outbound_sends (tenant_id, provider, provider_message_id, message_class,
            template_id, email, sent_at)
         VALUES ($1,'fake-outbound',$2,'system','welcome',$3::citext, now() - make_interval(days => $4))`,
        [A.id, id, email, ageDays]);
    });

  const purge = (ttlDays = TTL_DAYS): Promise<number> =>
    db.withTenant(A.id, async (tx) => (await tx.query<{ n: number }>(
      `SELECT purge_expired_outbound_sends(make_interval(days => $1)) AS n`, [ttlDays])).rows[0]!.n);

  const remaining = (): Promise<string[]> =>
    db.withTenant(A.id, async (tx) => (await tx.query<{ provider_message_id: string }>(
      `SELECT provider_message_id FROM outbound_sends ORDER BY provider_message_id`)).rows
      .map((r) => r.provider_message_id));

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    ctx = await createTestDatabase('outret');
    db = ctx.db;
    A = await seedTenant(db, 'omega', await seedStorageAccount(db));

    await insertSend(NO_CONSENT, 401, 'old-no-consent');     // past the TTL, no evidence to keep
    await insertSend(WITH_CONSENT, 401, 'old-with-consent'); // past the TTL, evidence still live
    await insertSend(NO_CONSENT, 1, 'recent-no-consent');    // inside the TTL
  });
  after(async () => { await ctx?.drop(); });

  it('purges only what is past its TTL AND is no longer anybody\'s consent evidence', async () => {
    assert.equal(await purge(), 1, 'exactly one of the three rows is eligible');
    assert.deepEqual(await remaining(), ['old-with-consent', 'recent-no-consent']);
  });

  it('a row inside the TTL is never touched, however little evidence stands behind it', async () => {
    assert.equal(await purge(), 0, 'the sweep is idempotent — a second run finds nothing new');
    assert.ok((await remaining()).includes('recent-no-consent'));
  });

  it('the consent clock can only EXTEND the send log, so the row goes once that clock runs out', async () => {
    await db.withTenant(A.id, (tx) => tx.query(
      `UPDATE consent_records SET retain_until = now() - interval '1 day' WHERE email = $1::citext`,
      [WITH_CONSENT]));

    assert.equal(await purge(), 1, 'with its evidence expired, the aged send row is finally eligible');
    assert.deepEqual(await remaining(), ['recent-no-consent']);
  });

  it('a revoked or unsubscribed consent record still protects the send log while it is retained', async () => {
    await insertSend(WITH_CONSENT, 401, 'old-with-revoked-consent');
    await db.withTenant(A.id, (tx) => tx.query(
      `UPDATE consent_records
          SET retain_until = now() + interval '7 years', state='revoked', revoked_at = now()
        WHERE email = $1::citext`, [WITH_CONSENT]));

    // AC-S3's proof screen has to answer "what did you send this person, and on what basis" for
    // people who have LEFT. Reading the rule as "confirmed consent only" would delete the send
    // log of exactly the people most likely to complain.
    assert.equal(await purge(), 0);
    assert.ok((await remaining()).includes('old-with-revoked-consent'));
  });

  it('the send log is still evidence: it cannot be edited, and cannot be deleted by hand', async () => {
    // Refused twice over: swenlly_app holds no UPDATE grant (so this is the privilege error) and
    // `outbound_sends_no_update` would refuse it anyway. Either message is the property holding.
    await assert.rejects(
      db.withTenant(A.id, (tx) => tx.query(`UPDATE outbound_sends SET email = 'edited@x.example'::citext`)),
      /permission denied|append-only/, 'an UPDATE must be refused unconditionally, exactly as before 0040');

    await assert.rejects(
      db.withTenant(A.id, (tx) => tx.query(`DELETE FROM outbound_sends`)),
      /append-only/, 'a DELETE outside the retention sweep must still be refused');

    assert.ok((await remaining()).length > 0, 'and nothing was removed by either attempt');
  });

  it('swenlly_system cannot delete from the send log at all — the sweep is the tenant\'s, by GRANT', async () => {
    await assert.rejects(
      db.withSystem((tx) => tx.query(`DELETE FROM outbound_sends`)),
      /permission denied|append-only/,
      'the pre-resolution role reads and writes the send log; it does not get to prune it');
  });
});
