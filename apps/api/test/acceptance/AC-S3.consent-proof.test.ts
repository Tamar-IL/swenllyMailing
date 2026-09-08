/**
 * AC-S3 — "A confirmed subscription writes a consent record containing: sender address, request
 * timestamp + raw request text, confirmation timestamp + raw confirmation text. This record is
 * retrievable from the dashboard as proof of consent."
 *
 * The load-bearing property is decision A4: the two consent-bearing texts are COPIED into
 * `consent_records`, not referenced, so the 14-day purge of `inbound_messages` cannot destroy
 * the 7-year proof. The two requirements only looked contradictory — this test proves they are
 * not, by purging the raw inbound and then reading the proof back.
 *
 * "Retrievable from the dashboard" is read through `v_consent_proof`, the view the dashboard
 * will use, under `withTenant()` — so RLS is in the path, exactly as it will be for a real
 * request (the view is `security_invoker = true`).
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { consentRecords } from '../helpers/assertAudit.ts';

const REQUEST_TEXT = 'שלום, אני רוצה להצטרף לרשימת התפוצה שלכם. תודה!';
const CONFIRM_TEXT = 'כן';

describe('AC-S3: the consent record is legal proof', () => {
  let t: TestApp; let shop: TestTenant;
  const email = 'reader@example.com';

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'acs3' });
    shop = await createTenant(t.db, 'shop');

    await deliverInbound(t, { to: shop.address('+subscribe'), from: email, body: REQUEST_TEXT, messageId: '<r1>' });
    const token = (await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ confirm_token: string }>(
      `SELECT confirm_token FROM subscribers WHERE email=$1::citext`, [email])).rows[0]!.confirm_token));
    await deliverInbound(t, { to: shop.address(`+confirm-${token}`), from: email, body: CONFIRM_TEXT, messageId: '<r2>' });
  });
  after(async () => { await t?.drop(); });

  it('carries every field the criterion names', async () => {
    const record = (await consentRecords(t.db, shop.id)).find((r) => r.email === email);
    assert.ok(record, 'a consent record must exist');
    assert.equal(record.state, 'confirmed');
    assert.equal(record.mode, 'double_opt_in');
    assert.equal(record.requestRawText, REQUEST_TEXT, 'the RAW request text, verbatim');
    assert.equal(record.confirmationRawText, CONFIRM_TEXT, 'the RAW confirmation text, verbatim');
    assert.equal(record.requestDmarc, 'pass');
    assert.equal(record.confirmationDmarc, 'pass');
    assert.ok(record.confirmedAt instanceof Date);
  });

  it('records the sender address on BOTH halves', async () => {
    const row = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{
      request_from_address: string; confirmation_from_address: string | null; requested_at: Date;
    }>(`SELECT request_from_address::text AS request_from_address,
               confirmation_from_address::text AS confirmation_from_address, requested_at
          FROM consent_records WHERE email = $1::citext`, [email])).rows[0]);
    assert.equal(row?.request_from_address, email);
    assert.equal(row?.confirmation_from_address, email);
    assert.ok(row?.requested_at instanceof Date);
  });

  it('is on the LONG retention clock, not the short one (A4 / F4)', async () => {
    const row = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{ years: number }>(
      `SELECT EXTRACT(YEAR FROM age(retain_until, requested_at))::int AS years
         FROM consent_records WHERE email = $1::citext`, [email])).rows[0]);
    assert.equal(row?.years, 7, 'the config default is 7 years (F4)');
  });

  it('A4: purging the raw inbound bodies does NOT destroy the proof', async () => {
    // Force the short clock to have expired, then run the real purge function.
    await t.db.withSystem((tx) => tx.query(`UPDATE inbound_messages SET purge_after = now() - interval '1 day'`));
    const purged = await t.db.withSystem(async (tx) => (await tx.query<{ n: number }>(
      `SELECT purge_expired_raw_inbound() AS n`)).rows[0]!.n);
    assert.ok(purged >= 2, 'both consent-bearing messages must have had their bodies purged');

    const bodies = await t.db.withSystem(async (tx) => (await tx.query<{ text_body: string | null }>(
      `SELECT text_body FROM inbound_messages`)).rows.map((r) => r.text_body));
    assert.ok(bodies.every((b) => b === null), 'the raw bodies are gone');

    const record = (await consentRecords(t.db, shop.id)).find((r) => r.email === email);
    assert.equal(record?.requestRawText, REQUEST_TEXT, 'and the proof survives, because it is a COPY');
    assert.equal(record?.confirmationRawText, CONFIRM_TEXT);
  });

  it('is retrievable through the dashboard view, under RLS', async () => {
    const rows = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{
      email: string; consent_state: string | null; confirmed_at: Date | null; request_dmarc: string | null;
    }>(`SELECT email::text AS email, consent_state::text AS consent_state, confirmed_at,
               request_dmarc::text AS request_dmarc
          FROM v_consent_proof`)).rows);
    const row = rows.find((r) => r.email === email);
    assert.ok(row, 'v_consent_proof must show the record to its own tenant');
    assert.equal(row.consent_state, 'confirmed');
    assert.equal(row.request_dmarc, 'pass');
    assert.ok(row.confirmed_at instanceof Date);
  });

  it('the RAW proof texts are readable under RLS, which is what AC-S3 actually asks for', async () => {
    // NOTE for the database-engineer and the dashboard: `v_consent_proof` deliberately omits
    // `request_raw_text` / `confirmation_raw_text`, but AC-S3 requires the RAW text to be
    // retrievable as proof. Reading them from `consent_records` under `withTenant()` satisfies
    // the criterion today; whether the proof SCREEN should read the table or the view should get
    // a column is a design call, raised rather than silently resolved.
    const rows = await t.db.withTenant(shop.id, async (tx) => (await tx.query<{
      request_raw_text: string; confirmation_raw_text: string | null;
    }>(`SELECT request_raw_text, confirmation_raw_text FROM consent_records WHERE email = $1::citext`,
      [email])).rows);
    assert.equal(rows[0]?.request_raw_text, REQUEST_TEXT);
    assert.equal(rows[0]?.confirmation_raw_text, CONFIRM_TEXT);
  });

  it('another tenant cannot see it', async () => {
    const other = await createTenant(t.db, 'yeshiva');
    const rows = await t.db.withTenant(other.id, async (tx) => (await tx.query(`SELECT * FROM v_consent_proof`)).rows);
    assert.deepEqual(rows, [], 'the proof view is security_invoker, so RLS still applies underneath');
  });
});
