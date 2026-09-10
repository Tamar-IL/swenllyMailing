/**
 * RT4-03 (AI Red Team, pass 4 — **High**) — *the N-2 alarm is hard-wired ON: no message can
 * ever be recorded as header-corroborated, so the runbook's own opening criterion is
 * unsatisfiable.*
 *
 * Critic N-2's fix (fix round 6A, migration `0160`) added
 * `inbound_quarantine.observed_authserv_header_corroborated` so the bring-up diagnostic can
 * distinguish "the provider stamps a FIELD and an agreeing HEADER, the RFC 8601-normal shape"
 * from "field-only passes, which is exactly what a sender who read `authResults.ts` would also
 * produce". `docs/30-runbook.md` §2 step 4 makes that flag load-bearing twice over:
 *
 *   (d) *"If the one entry's `headerCorroborated` is `false` ... that is an EXPLICIT ALARM"*
 *   (f) *"Only once (d) shows one **corroborated** provider id matching `configuredAuthservId`
 *        AND (e) has been run ... flip `INBOUND_AUTHRESULTS_VERIFIED=true`"*
 *   (g) *"If step (d) shows ... `headerCorroborated: false`, do NOT flip the interlock"*
 *
 * THE DEFECT — implemented is not wired (CLAUDE.md §3). `readAuthResults` computes
 * `headerCorroborated: true` correctly, at webhook-parse time. `insertInboundMessage`
 * (`db/repositories/inbound.ts`) persists `spf, dkim, dmarc, dmarc_from_domain, auth_source,
 * auth_raw, auth_ambiguous` — and NOT `headerCorroborated`. `loadInbound` therefore rebuilds an
 * `AuthResults` with that key absent, and stage ② of `pipeline.ts` — which runs asynchronously,
 * off the RELOADED row, not off the parse — hands that object to `diagnoseQuarantine`, whose
 * `auth.headerCorroborated ?? false` collapses to `false`. Every quarantine row in every
 * deployment, forever.
 *
 * CONSEQUENCE. The alarm can never clear, so an operator who follows the runbook can never flip
 * the interlock and the product can never receive mail; an operator who does flip it has learned
 * that this alarm means nothing, which is the same as not having it. Either way the one control
 * standing between C-1/RT-01 and production is decorative. `CLAUDE.md` §3's rule is about a gate
 * never observed to FAIL; this is its mirror — a gate never observed to PASS, which is equally
 * untested and was equally never noticed.
 *
 * Both cases below are RED at HEAD: the first at the adapter (green — it proves the value IS
 * computed, so the loss is downstream), the second end-to-end through the real webhook.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../../../../../apps/api/test/helpers/db.ts';
import {
  createTenant, createTestApp, TEST_AUTHSERV_ID, type TestApp, type TestTenant,
} from '../../../../../apps/api/test/helpers/app.ts';
import { api, signIn, type Session } from '../../../../../apps/api/test/helpers/dashboard.ts';
import { deliverInbound } from '../../../../../apps/api/test/helpers/inbound.ts';
import { readAuthResults } from '../../../../../apps/api/src/adapters/mailgun/authResults.ts';
import { scenarios } from '../../../../../apps/api/src/adapters/fakes/scenarios.ts';

type Diag = {
  observedAuthservIds: { authservId: string; source: string; headerCorroborated: boolean }[];
};

describe('RT4-03: header corroboration must survive to the diagnostic', () => {
  let t: TestApp; let shop: TestTenant; let session: Session;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    // Bring-up: the interlock is off, so the RFC-normal shape still quarantines and is exactly
    // what the diagnostic exists to classify.
    t = await createTestApp({ label: 'rt4-03', env: { INBOUND_AUTHRESULTS_VERIFIED: 'false' } });
    shop = await createTenant(t.db, 'shop');
    session = await signIn(t, shop);
  });
  after(async () => { await t?.drop(); });

  it('the adapter computes it (so the loss below is not a parsing bug)', () => {
    const stamp = `${TEST_AUTHSERV_ID}; spf=pass smtp.mailfrom=x@shop.co.il; `
      + 'dkim=pass header.d=shop.co.il; dmarc=pass header.from=shop.co.il';
    const auth = readAuthResults(
      new Map([['authentication-results', stamp]]),
      [{ name: 'Authentication-Results', value: stamp }],
      TEST_AUTHSERV_ID);
    assert.equal(auth.source, 'field');
    assert.equal(auth.headerCorroborated, true,
      'RT3-01/N-2: a field and an agreeing same-id header IS the corroboration the diagnostic needs');
  });

  it('the quarantine row records it, and the diagnostic reports it', async () => {
    // `dmarcPassBoth` is the RFC 8601-normal shape the fake gained in pass 2: the structured
    // FIELD and an agreeing `Authentication-Results` HEADER, byte-identical.
    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: 'reader@shop.co.il', body: 'הצטרפות',
      messageId: '<rt4-03@shop.co.il>', scenario: scenarios.dmarcPassBoth(),
    });

    const row = await t.db.withSystem(async (tx) => (await tx.query<{
      src: string | null; corroborated: boolean;
    }>(
      `SELECT observed_authserv_id_source AS src, observed_authserv_header_corroborated AS corroborated
         FROM inbound_quarantine ORDER BY created_at DESC LIMIT 1`)).rows[0]!);
    assert.equal(row.src, 'provider_field');
    assert.equal(row.corroborated, true,
      'migration 0160\'s column is written from `message.auth.headerCorroborated`, but '
      + '`insertInboundMessage`/`loadInbound` never carry that field through the database, so '
      + 'stage ② always sees `undefined` and the column is false for EVERY message ever '
      + 'quarantined — the N-2 alarm can never clear and runbook §2 step 4(f) can never be met');

    const diag = await api<Diag>(t, session, 'GET', '/api/inbound/diagnostics?hours=24');
    const entry = diag.body.observedAuthservIds.find((e) => e.source === 'provider_field');
    assert.ok(entry, 'the provider-sourced bucket has the entry');
    assert.equal(entry!.headerCorroborated, true,
      'and the operator is not shown a permanent, uncleanable alarm on genuine provider traffic');
  });
});
