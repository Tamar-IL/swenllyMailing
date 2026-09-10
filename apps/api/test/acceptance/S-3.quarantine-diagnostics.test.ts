/**
 * S-3, item 1 (`docs/review/25-critic.md`) — "make the observe-only bring-up state DIAGNOSTIC".
 *
 * `INBOUND_AUTHRESULTS_VERIFIED=false` is the shipped default: every message quarantines, which
 * is CORRECT, but before this feature there was no way to tell "the interlock is protecting me
 * from an unverifiable channel" from "MAILGUN_INBOUND_AUTHSERV_ID is wrong and 100% of subscribes
 * are silently dying" — both looked identical on the dashboard. This proves the diagnostic tells
 * the two apart, and that `GET /api/inbound/diagnostics` is tenant-scoped.
 *
 * ---------------------------------------------------------------------------------------------
 * AMENDMENT (fix round 6A, trust-safety-engineer, RT3-01 / critic N-2). `GET /api/inbound/
 * diagnostics`'s response shape changed: `observedAuthservIds` is now an array of PROVENANCE
 * objects (`{ authservId, source, messageCount, distinctSenderDomains, headerCorroborated }`),
 * provider-sourced ids ONLY, and a new `claimedBySendersUntrusted` array carries ids read back out
 * of text the adapter REJECTED — see `domain/dashboard/inbound.ts` and
 * `RT3-01.diagnostic-authserv-id-poisoning.test.ts` for the full reasoning. The two fixtures this
 * file already sends both carry the CORRECT (matching) authserv-id on the FIELD channel — a
 * `dmarc=fail` verdict does not change which channel the id was read from — so both still land in
 * the TRUSTED bucket; only the last case (a wire id that does NOT match) moves from the old
 * single-list shape into the NEW untrusted bucket, which is the fix contract this case is
 * updated to prove instead.
 * ---------------------------------------------------------------------------------------------
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, TEST_AUTHSERV_ID, type TestApp, type TestTenant } from '../helpers/app.ts';
import { deliverInbound, postInbound } from '../helpers/inbound.ts';
import { quarantined } from '../helpers/assertAudit.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { scenarios } from '../../src/adapters/fakes/scenarios.ts';

describe('S-3 item 1: the observe-only bring-up diagnostic', () => {
  let t: TestApp; let shop: TestTenant; let yeshiva: TestTenant; let shopSession: Session;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({
      label: 's3diag',
      // The bring-up state itself: nothing is trusted yet.
      env: { INBOUND_AUTHRESULTS_VERIFIED: 'false' },
    });
    shop = await createTenant(t.db, 'shop');
    yeshiva = await createTenant(t.db, 'yeshiva');
    shopSession = await signIn(t, shop);
  });
  after(async () => { await t?.drop(); });

  it('quarantines a genuinely-passing message with would_have_been="pass" and the right authserv-id', async () => {
    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: 'reader@shop.co.il', body: 'הצטרפות',
      messageId: '<diag-pass@shop.co.il>', scenario: scenarios.dmarcPass(),
    });

    const rows = await quarantined(t.db);
    const row = rows.find((r) => r.reason.startsWith('authresults_unverified'));
    assert.ok(row, 'the message must quarantine while the interlock is off');
    assert.equal(row!.wouldHaveBeen, 'pass');
    assert.equal(row!.observedAuthservId, TEST_AUTHSERV_ID);
    assert.equal(row!.configuredAuthservId, TEST_AUTHSERV_ID);
  });

  it('quarantines a genuinely-FAILING message with would_have_been="fail" — the diagnostic never over-claims', async () => {
    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: 'attacker@evil.example', body: 'הצטרפות',
      messageId: '<diag-fail@evil.example>', scenario: scenarios.dmarcFail(),
    });

    const rows = await quarantined(t.db);
    const row = rows.find((r) => r.wouldHaveBeen === 'fail');
    assert.ok(row, 'the genuinely-failing message must classify as would_have_been="fail"');
    assert.equal(row!.reason.startsWith('authresults_unverified'), true,
      'the REAL reason is still the interlock — would_have_been is a diagnostic, not a second gate');
  });

  it('GET /api/inbound/diagnostics aggregates counts and distinct authserv-ids, tenant-scoped', async () => {
    const res = await api<{
      windowHours: number; total: number; counts: Record<string, number>;
      observedAuthservIds: { authservId: string; source: string; messageCount: number; distinctSenderDomains: number }[];
      claimedBySendersUntrusted: unknown[]; configuredAuthservId: string;
    }>(t, shopSession, 'GET', '/api/inbound/diagnostics?hours=24');

    assert.equal(res.status, 200);
    assert.equal(res.body.configuredAuthservId, TEST_AUTHSERV_ID);
    // Both fixtures carry the SAME, MATCHING authserv-id on the trusted FIELD channel — a
    // dmarc=fail verdict does not change which channel the id was read from.
    assert.equal(res.body.observedAuthservIds.length, 1, 'both fixtures used the SAME authserv-id');
    assert.equal(res.body.observedAuthservIds[0]!.authservId, TEST_AUTHSERV_ID);
    assert.equal(res.body.observedAuthservIds[0]!.source, 'provider_field');
    assert.equal(res.body.observedAuthservIds[0]!.messageCount, 2);
    assert.equal(res.body.observedAuthservIds[0]!.distinctSenderDomains, 2, 'shop.co.il and evil.example');
    assert.deepEqual(res.body.claimedBySendersUntrusted, [], 'neither fixture carries a foreign/rejected id');
    assert.equal(res.body.counts['pass'], 1);
    assert.equal(res.body.counts['fail'], 1);
    assert.equal(res.body.total, 2);
  });

  it('is tenant-scoped: a tenant with no quarantines of its own sees an empty summary', async () => {
    const yeshivaSession = await signIn(t, yeshiva);
    const res = await api<{ total: number; observedAuthservIds: unknown[]; claimedBySendersUntrusted: unknown[] }>(
      t, yeshivaSession, 'GET', '/api/inbound/diagnostics');
    assert.equal(res.status, 200);
    assert.equal(res.body.total, 0, 'shop\'s quarantines must not leak into yeshiva\'s summary');
    assert.deepEqual(res.body.observedAuthservIds, []);
    assert.deepEqual(res.body.claimedBySendersUntrusted, []);
  });

  it('reports a mismatched wire authserv-id honestly, distinct from what this deployment trusts', async () => {
    // The fake provider is wired FROM this deployment's own config (`composition.ts`), so it can
    // never itself simulate "the operator typed the wrong id" — the fake and the config always
    // agree by construction. What it CAN simulate, and what a real misconfiguration or a
    // shape-confused sender looks like on the wire, is a `authentication-results` FIELD carrying
    // a DIFFERENT id than this deployment's own `expected` value: surgically edit the raw
    // multipart body after building it (the HMAC signature covers only `timestamp + token`, never
    // the auth field, so this does not touch signature verification at all).
    const request = t.inbound.buildRequest({
      to: shop.address('+subscribe'), from: 'reader@shop.co.il', body: 'הצטרפות',
      messageId: '<diag-mismatch@shop.co.il>', scenario: scenarios.dmarcPass(),
    });
    const wrongId = 'not-the-configured-one.example';
    const patchedBody = Buffer.from(
      request.rawBody.toString('latin1').split(TEST_AUTHSERV_ID).join(wrongId), 'latin1');
    await postInbound(t, { ...request, rawBody: patchedBody });
    await t.app.worker.drain();

    const res = await api<{
      observedAuthservIds: { authservId: string }[];
      claimedBySendersUntrusted: { authservId: string }[];
      configuredAuthservId: string;
    }>(t, shopSession, 'GET', '/api/inbound/diagnostics');
    assert.equal(res.body.configuredAuthservId, TEST_AUTHSERV_ID);
    // FIX (fix round 6A, RT3-01/N-2): a wire id that does not match `configuredAuthservId` is
    // exactly the REJECTED-claim shape — it must be visible, but ONLY in the untrusted bucket,
    // never presented as a provider-sourced candidate.
    assert.ok(res.body.claimedBySendersUntrusted.some((e) => e.authservId === wrongId),
      `expected ${JSON.stringify(wrongId)} among the untrusted ids, saw `
      + `${JSON.stringify(res.body.claimedBySendersUntrusted)}`);
    assert.ok(!res.body.observedAuthservIds.some((e) => e.authservId === wrongId),
      'the mismatched id must never appear in the TRUSTED bucket');
    // The genuine, correctly-matching id from the earlier two fixtures is unaffected by this one.
    assert.ok(res.body.observedAuthservIds.some((e) => e.authservId === TEST_AUTHSERV_ID),
      'the real configured id, seen on genuine traffic, is still reported as trusted');
  });
});
