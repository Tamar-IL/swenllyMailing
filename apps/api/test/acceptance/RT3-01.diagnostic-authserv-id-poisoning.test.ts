/**
 * RT3-01 (AI Red Team, pass 3) — **an attacker's own message writes the string the operator is
 * told to configure `MAILGUN_INBOUND_AUTHSERV_ID` from.**
 *
 * S-3 item 1 built `GET /api/inbound/diagnostics` so that, during bring-up, an operator staring
 * at a wall of `authresults_unverified` quarantines can "validate MAILGUN_INBOUND_AUTHSERV_ID
 * against real traffic BEFORE flipping INBOUND_AUTHRESULTS_VERIFIED"
 * (`domain/dashboard/inbound.ts`'s own comment on `observedAuthservIds`: *"Distinct authserv-ids
 * observed on quarantined messages in the window — compare against `configuredAuthservId` before
 * trusting `MAILGUN_INBOUND_AUTHSERV_ID` in production."*).
 *
 * The value in that list comes from `domain/inbound/diagnostics.ts`'s `observedAuthservId(raw)`,
 * which parses `AuthResults.raw`. For a message whose only `Authentication-Results` evidence is
 * one the ADAPTER REJECTED (a foreign authserv-id), `authResults.ts` sets
 * `raw = rejectedRaw.join('\n')` — i.e. the attacker's own header text, verbatim. The diagnostic
 * then reads the attacker's chosen authserv-id back out of it and (BEFORE this fix) filed it
 * under the same heading as a genuinely provider-stamped one, with no per-id count, no `source`
 * (field vs header), no claimed sender.
 *
 * ---------------------------------------------------------------------------------------------
 * FIX (fix round 6A, trust-safety-engineer, `docs/design/13-orchestrator-decisions.md` Round 11).
 * The diagnostic now reports, per observed id: `source` (`provider_field` | `provider_header` |
 * `sender_claimed`), a message count, the distinct sender-domain count, and — for a
 * `provider_field` id — whether a corroborating provider HEADER was ever seen alongside it.
 * Sender-claimed ids (read back out of text the adapter REJECTED — exactly this attack's shape)
 * go into a SEPARATE, explicitly labelled `claimedBySendersUntrusted` bucket that
 * `docs/30-runbook.md` §2 now says explicitly never to configure from. `observedAuthservIds` (the
 * bucket the runbook's live-verification step reads) carries PROVIDER-sourced ids only.
 *
 * The cases below are REWRITTEN, not weakened, to prove the fix contract: the attacker's string
 * is no longer presented as a candidate to configure from (it is in the untrusted bucket, with
 * its provenance explicit), while a genuinely provider-sourced id is unaffected (own
 * innocent-traffic case, appended). Case 3 is KEPT UNCHANGED in shape and outcome: it demonstrates
 * a residual the fix DOES NOT claim to close — an operator who ignores the untrusted-bucket label
 * and configures the value directly anyway is still bypassed, which is why the fix direction pairs
 * the diagnostic change with a RUNBOOK change (a second, independent confirmation before the
 * interlock is flipped, replacing the old step 4(d)) rather than claiming the diagnostic alone
 * makes flipping the interlock safe.
 * ---------------------------------------------------------------------------------------------
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import { createTenant, createTestApp, type TestApp, type TestTenant } from '../helpers/app.ts';
import { api, signIn, type Session } from '../helpers/dashboard.ts';
import { deliverInbound } from '../helpers/inbound.ts';
import { subscribers } from '../helpers/assertAudit.ts';
import { scenarios } from '../../src/adapters/fakes/scenarios.ts';
import type { RawRequest } from '../../src/ports/types.ts';

/**
 * The attacker's chosen string. Deliberately more plausible than the real default
 * (`mx.mailgun.org`) to an operator who has never seen a live payload — it looks like a specific
 * production MX in Mailgun's own namespace, which is exactly what an operator debugging
 * "my configured id must be wrong" is hoping to find.
 */
const ATTACKER_AUTHSERV_ID = 'a-mx-inbound-prod-07.mailgun.org';

const attackerHeader = (domain: string): [string, string] => [
  'Authentication-Results',
  `${ATTACKER_AUTHSERV_ID}; spf=pass smtp.mailfrom=${domain}; dkim=pass header.d=${domain}; `
  + `dmarc=pass header.from=${domain}`,
];

/** RT2-02/RT2-03's helper: append one extra multipart form field, exactly as Mailgun posts an
 *  extra MIME header on a fully-parsed route. */
function withExtraField(request: RawRequest, name: string, value: string): RawRequest {
  const boundary = /boundary=(.+)$/.exec(request.contentType ?? '')?.[1] ?? '';
  const closing = Buffer.from(`--${boundary}--\r\n`, 'utf8');
  const body = request.rawBody.subarray(0, request.rawBody.length - closing.length);
  const part = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`, 'utf8');
  return { ...request, rawBody: Buffer.concat([body, part, closing]) };
}

type AuthservIdProvenance = {
  authservId: string; source: 'provider_field' | 'provider_header';
  messageCount: number; distinctSenderDomains: number; headerCorroborated: boolean;
};
type ClaimedAuthservId = { authservId: string; messageCount: number; distinctSenderDomains: number };
type DiagnosticSummary = {
  windowHours: number; total: number; counts: Record<string, number>;
  observedAuthservIds: AuthservIdProvenance[];
  claimedBySendersUntrusted: ClaimedAuthservId[];
  configuredAuthservId: string;
};

describe('RT3-01: the bring-up diagnostic never presents a sender-claimed id as a candidate', () => {
  let t: TestApp; let shop: TestTenant; let session: Session;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    t = await createTestApp({
      label: 'rt3-01-diagnostic-poisoning',
      // The SHIPPED DEFAULT, and the exact deployment state S-3's diagnostic exists to serve:
      // the interlock is off, every message quarantines, and the operator is about to use this
      // endpoint to decide what the real authserv-id is.
      env: { INBOUND_AUTHRESULTS_VERIFIED: 'false' },
      // `authMode: 'none'` = the provider posts NO `authentication-results` of its own. This is
      // not a contrived fixture: it is one of the two shapes S-3 names as unknown until a live
      // payload is captured (the other, Shape A/JSON, carries no authserv-id AT ALL and so also
      // contributes nothing to this list — see `diagnostics.ts`'s `observedAuthservId`, which
      // returns `null` for a `{`-prefixed value).
      scenario: scenarios.dmarcAbsent(),
    });
    shop = await createTenant(t.db, 'shop');
    session = await signIn(t, shop);
  });
  after(async () => { await t?.drop(); });

  it('case 1: an unauthenticated stranger\'s claim is filed as sender_claimed, NEVER as a provider id', async () => {
    await deliverInbound(t, {
      to: shop.address('+subscribe'), from: 'stranger@attacker.example', body: 'הצטרפות',
      messageId: '<rt3-01-poison@attacker.example>',
      headers: [attackerHeader('attacker.example')],
    });

    const res = await api<DiagnosticSummary>(t, session, 'GET', '/api/inbound/diagnostics');
    assert.equal(res.status, 200);

    assert.ok(
      !res.body.observedAuthservIds.some((e) => e.authservId === ATTACKER_AUTHSERV_ID),
      'FIX: the attacker\'s own header text must never appear in the PROVIDER-sourced bucket the '
      + `runbook reads as a candidate. Got ${JSON.stringify(res.body.observedAuthservIds)}`);

    const claimed = res.body.claimedBySendersUntrusted.find((e) => e.authservId === ATTACKER_AUTHSERV_ID);
    assert.ok(claimed, 'the id must still be VISIBLE, but only in the untrusted bucket');
    assert.equal(claimed!.messageCount, 1);
    assert.equal(claimed!.distinctSenderDomains, 1);
  });

  it('case 1b (own negative case): even after MANY messages, from MANY domains, the attacker\'s ' +
     'id never crosses into the trusted "safe to flip" bucket', async () => {
    for (let i = 0; i < 4; i++) {
      await deliverInbound(t, {
        to: shop.address('+subscribe'), from: `stranger-${i}@attacker-${i}.example`, body: 'הצטרפות',
        messageId: `<rt3-01-poison-more-${i}@attacker-${i}.example>`,
        headers: [attackerHeader(`attacker-${i}.example`)],
      });
    }
    const res = await api<DiagnosticSummary>(t, session, 'GET', '/api/inbound/diagnostics');
    assert.ok(
      !res.body.observedAuthservIds.some((e) => e.authservId === ATTACKER_AUTHSERV_ID),
      'volume alone must never promote a sender-claimed id into the trusted bucket');
    const claimed = res.body.claimedBySendersUntrusted.find((e) => e.authservId === ATTACKER_AUTHSERV_ID);
    assert.equal(claimed!.messageCount, 5, 'the original message plus these four');
    assert.equal(claimed!.distinctSenderDomains, 5, 'each burner domain counted distinctly');
  });

  it('case 2: the operator\'s own configured id is NOT in the trusted list, and the trusted ' +
     'list is EMPTY — the attacker\'s claim never substitutes for it', async () => {
    const res = await api<DiagnosticSummary>(t, session, 'GET', '/api/inbound/diagnostics');
    assert.equal(res.body.configuredAuthservId, 'mx.mailgun.org');
    assert.ok(!res.body.observedAuthservIds.some((e) => e.authservId === 'mx.mailgun.org'),
      'in this (documented-as-unknown) provider shape nothing genuine ever reaches this list');
    assert.deepEqual(res.body.observedAuthservIds, [],
      'FIX: the trusted bucket is empty, not "one entry, and the attacker wrote it" — the diagnostic '
      + 'refuses to be a recommendation when it has nothing corroborated to recommend');
  });

  it('case 3 (kept, residual): an operator who ignores the untrusted label and configures the ' +
     'claimed id directly anyway is still bypassed — the diagnostic change does not, and does not ' +
     'claim to, close this; the runbook\'s rewritten step 4 (a live forged-message test, not a ' +
     'single confirmation) is the control for it', async () => {
    const t2 = await createTestApp({
      label: 'rt3-01-after-operator-acts',
      env: {
        MAILGUN_INBOUND_AUTHSERV_ID: ATTACKER_AUTHSERV_ID,
        INBOUND_AUTHRESULTS_VERIFIED: 'true',
      },
      scenario: scenarios.dmarcAbsent(),
    });
    try {
      const victimDomain = 'bank.co.il';
      const shop2 = await createTenant(t2.db, 'shop');
      const request = withExtraField(
        t2.inbound.buildRequest({
          to: shop2.address('+subscribe'), from: `nobody@${victimDomain}`, body: 'הצטרפות',
          messageId: '<rt3-01-exploit@attacker.example>',
        }),
        'authentication-results',
        `${ATTACKER_AUTHSERV_ID}; spf=pass smtp.mailfrom=x@${victimDomain}; `
        + `dkim=pass header.d=${victimDomain}; dmarc=pass header.from=${victimDomain}`,
      );
      const res = await t2.app.http.inject({
        method: 'POST', url: t2.app.inboundWebhookPath,
        headers: { 'content-type': request.contentType! }, payload: request.rawBody,
      });
      assert.equal(res.statusCode, 200);
      await t2.app.worker.drain();

      const rows = (await subscribers(t2.db, shop2.id)).filter((r) => r.email === `nobody@${victimDomain}`);
      assert.equal(rows.length, 1,
        'RESIDUAL, disclosed: once an operator directly configures the untrusted value (bypassing '
        + 'the diagnostic entirely), the interlock trusts its own config exactly as designed — the '
        + 'fix moves the operator OFF this path (the value is never recommended), it does not '
        + 'prevent a human from typing it in anyway');
      assert.equal(t2.outbound.sent.length, 1);
    } finally {
      await t2.drop();
    }
  });

  it('innocent-traffic case: a genuinely provider-sourced id is unaffected by the fix — it ' +
     'still appears in the trusted bucket, correctly counted, never in the untrusted one', async () => {
    // A SEPARATE app: the trusted (Shape-B field, matching OUR configured id) channel.
    const t3 = await createTestApp({
      label: 'rt3-01-genuine-provider-id',
      env: { INBOUND_AUTHRESULTS_VERIFIED: 'false' },
      // Default scenario = a complete, matching-id Shape-B field (authMode: 'field').
    });
    try {
      const shop3 = await createTenant(t3.db, 'shop');
      const session3 = await signIn(t3, shop3);
      await deliverInbound(t3, {
        to: shop3.address('+subscribe'), from: 'chaya@gmail.com', body: 'הצטרפות',
        messageId: '<rt3-01-genuine@gmail.com>',
      });
      const res = await api<DiagnosticSummary>(t3, session3, 'GET', '/api/inbound/diagnostics');
      const entry = res.body.observedAuthservIds.find((e) => e.authservId === 'mx.mailgun.org');
      assert.ok(entry, 'a genuine, provider-matching field must appear in the TRUSTED bucket');
      assert.equal(entry!.source, 'provider_field');
      assert.equal(entry!.messageCount, 1);
      assert.equal(entry!.distinctSenderDomains, 1);
      assert.equal(res.body.claimedBySendersUntrusted.length, 0,
        'a genuine message must never land in the untrusted bucket');
    } finally {
      await t3.drop();
    }
  });
});
