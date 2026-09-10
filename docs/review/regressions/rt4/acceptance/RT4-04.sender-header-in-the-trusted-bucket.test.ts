/**
 * RT4-04 (AI Red Team, pass 4 — **High**) — *RT3-01 is only half closed: a sender-written
 * `Authentication-Results` HEADER is filed in the diagnostic's TRUSTED, "provider-sourced"
 * bucket.*
 *
 * RT3-01's fix (fix round 6A, migration `0160`, `domain/inbound/diagnostics.ts`) splits observed
 * authserv-ids into two buckets and defines them like this:
 *
 *   > `'provider_field'`/`'provider_header'` mean `readAuthResults` matched this id against our
 *   > configured one on a TRUSTED channel — **the only shape corroborated by a checkable claim of
 *   > origin**. `'sender_claimed'` means the id was read back out of text the adapter REJECTED.
 *
 * `'sender_claimed'` is `auth.source === 'none'` — i.e. ONLY a claim the adapter threw away. But
 * a matched HEADER is not thrown away: `readAuthResults` returns `source: 'header'` for it, and
 * `classifyAuthservIdSource` maps that to `'provider_header'`. The header is the sender's own
 * MIME header. `authResults.ts` says so itself, in the amendment that exists BECAUSE of it:
 *
 *   > our own authserv-id (`mx.mailgun.org`) is Mailgun's own public, documented identifier, not
 *   > a secret — a header claiming it proves nothing about WHO wrote the header
 *
 * — which is precisely why that same file DOWNGRADES a header's `pass` and refuses to grant on
 * it. The diagnostic then promotes the identical text into the bucket `docs/30-runbook.md` §2
 * step 4(d) tells the operator to *"read ... only"*, while telling them
 * `claimedBySendersUntrusted` *"NEVER settles this question, however many messages are in it"*.
 *
 * THE ATTACK. `MAILGUN_INBOUND_AUTHSERV_ID` defaults to the public string `mx.mailgun.org`
 * (`config.ts`) and, even when set explicitly, is normally set to a value the attacker can look
 * up. An unauthenticated stranger writes that id into an `Authentication-Results:` header on
 * ordinary mail, from as many claimed domains as they like. The operator's trusted bucket then
 * shows *exactly one entry, whose `authservId` equals `configuredAuthservId`, across N messages
 * and M distinct sender domains* — step 4(d)'s pass criterion, manufactured end to end by
 * someone with no relationship to the provider, in a deployment where the provider stamps
 * nothing at all. RT3-01's whole point was that an attacker must not choose what this endpoint
 * puts in front of an operator; through this channel they still do.
 *
 * THE INVARIANT (red at HEAD): only a channel this codebase is willing to grant TRUST on may be
 * called provider-sourced. The adapter refuses to grant a `pass` on a header; the diagnostic must
 * not present one as provider evidence either — a matched header belongs beside the other
 * unverifiable claims, or in a third, explicitly-labelled bucket of its own.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../../../../../apps/api/test/helpers/db.ts';
import {
  createTenant, createTestApp, TEST_AUTHSERV_ID, type TestApp, type TestTenant,
} from '../../../../../apps/api/test/helpers/app.ts';
import { api, signIn, type Session } from '../../../../../apps/api/test/helpers/dashboard.ts';
import { deliverInbound } from '../../../../../apps/api/test/helpers/inbound.ts';
import { scenarios } from '../../../../../apps/api/src/adapters/fakes/scenarios.ts';

type Diag = {
  observedAuthservIds: {
    authservId: string; source: string; messageCount: number; distinctSenderDomains: number;
  }[];
  claimedBySendersUntrusted: { authservId: string; messageCount: number }[];
  configuredAuthservId: string;
};

/** The sender's own header, claiming our public id and a full pass for a domain they do not own. */
const senderWrittenHeader = (domain: string): [string, string] => ['Authentication-Results',
  `${TEST_AUTHSERV_ID}; spf=pass smtp.mailfrom=x@${domain}; dkim=pass header.d=${domain}; `
  + `dmarc=pass header.from=${domain}`];

const CLAIMED_DOMAINS = ['bank.co.il', 'gmail.com', 'walla.co.il'];

describe('RT4-04: sender-written auth-results text must never enter the trusted bucket', () => {
  let t: TestApp; let shop: TestTenant; let session: Session;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running');
    // Bring-up, and a deployment where the provider stamps NOTHING (`authMode: 'none'`): every
    // id the operator is about to see was written by an unauthenticated stranger.
    t = await createTestApp({ label: 'rt4-04', env: { INBOUND_AUTHRESULTS_VERIFIED: 'false' } });
    shop = await createTenant(t.db, 'shop');
    session = await signIn(t, shop);
  });
  after(async () => { await t?.drop(); });

  it('an unauthenticated sender cannot manufacture the runbook step 4(d) criterion', async () => {
    for (const [i, domain] of CLAIMED_DOMAINS.entries()) {
      await deliverInbound(t, {
        to: shop.address('+subscribe'), from: `stranger@${domain}`, body: 'הצטרפות',
        messageId: `<rt4-04-${i}@attacker.example>`,
        scenario: scenarios.dmarcAbsent(),          // the provider stamps nothing at all
        headers: [senderWrittenHeader(domain)],     // the ONLY A-R text on the message
      });
    }

    const diag = await api<Diag>(t, session, 'GET', '/api/inbound/diagnostics?hours=24');
    assert.equal(diag.status, 200);

    assert.deepEqual(diag.body.observedAuthservIds, [],
      'the "PROVIDER-sourced ids only" bucket must be empty — no provider stamped anything here. '
      + 'At HEAD it contains one entry reading '
      + `{ authservId: "${TEST_AUTHSERV_ID}", source: "provider_header", messageCount: 3, `
      + 'distinctSenderDomains: 3 }, which is exactly the shape runbook §2 step 4(d) tells an '
      + 'operator to accept as confirmation of MAILGUN_INBOUND_AUTHSERV_ID');

    const claimed = diag.body.claimedBySendersUntrusted.find(
      (c) => c.authservId === TEST_AUTHSERV_ID);
    assert.ok(claimed,
      'a sender-written header claiming our own id belongs in the untrusted bucket, alongside '
      + 'the foreign-id claims RT3-01 already moved there — the id matching ours is what makes '
      + 'it dangerous, not what makes it trustworthy');
    assert.equal(claimed!.messageCount, CLAIMED_DOMAINS.length);
  });
});
