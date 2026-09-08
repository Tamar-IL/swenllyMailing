/**
 * RT-01 (AI Red Team, Step 4 gate) — **the DMARC gate is bypassable by a header the sender writes.**
 *
 * `adapters/mailgun/authResults.ts` says the authserv-id rule "is the ENTIRE defense", and
 * implements it — but only on the HEADER path. The FIELD path above it (the "provider's own
 * STRUCTURED field — data Mailgun computed, not text the sender wrote") takes the verdict at face
 * value and never compares an authserv-id at all.
 *
 * The assumption that makes that safe — that `fields['authentication-results']` can only have been
 * written by Mailgun — is the one the file itself marks UNVERIFIED (§10.1). It is false for a
 * fully-parsed Mailgun route: Mailgun posts every MIME header of the incoming message as its own
 * form parameter alongside the synthetic ones (`recipient`, `stripped-text`, …). A sender who
 * writes
 *
 *     authentication-results: whatever; dmarc=pass header.from=<victim domain>
 *
 * into their own outgoing message therefore supplies that field themselves, and the auth gate
 * reads the attacker's verdict as the provider's.
 *
 * Consequence: every downstream control that trusts "the DMARC-verified From" collapses at once —
 * a stranger is subscribed, a consent record is minted in their name, and a file token yields the
 * file to whoever spoofed them.
 *
 * The three cases below are the three shapes `readAuthResults` accepts on the field path. Each one
 * must end in a QUARANTINE and zero side effects; today each one ends in a side effect.
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { clusterIsUp } from '../helpers/db.ts';
import {
  TEST_AUTHSERV_ID, createTenant, createTestApp, type TestApp, type TestTenant,
} from '../helpers/app.ts';
import { postInbound } from '../helpers/inbound.ts';
import { consentRecords, quarantined, subscribers } from '../helpers/assertAudit.ts';
import { fileRequests, makeSubscriber, seedStorageAccounts, uploadTestFile, type UploadedFile } from '../helpers/files.ts';
import { readAuthResults } from '../../src/adapters/mailgun/authResults.ts';
import { evaluateAuthGate } from '../../src/domain/inbound/authGate.ts';
import { scenarios } from '../../src/adapters/fakes/scenarios.ts';
import type { RawRequest } from '../../src/ports/types.ts';

const VICTIM = 'victim@shop.co.il';
/** A second, uninvolved person at the same domain — the one the attacker signs up. */
const BYSTANDER = 'rivka@shop.co.il';

/**
 * Add one extra multipart field to an already-built payload, exactly as an extra MIME header on
 * the incoming message would appear in Mailgun's fully-parsed POST. The Mailgun signature covers
 * `timestamp + token` only, so appending a part does not disturb it — which is itself the reason
 * a body field must never be treated as provider-authored evidence.
 */
function withExtraField(request: RawRequest, name: string, value: string): RawRequest {
  const boundary = /boundary=(.+)$/.exec(request.contentType ?? '')?.[1] ?? '';
  const closing = Buffer.from(`--${boundary}--\r\n`, 'utf8');
  const body = request.rawBody.subarray(0, request.rawBody.length - closing.length);
  const part = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`, 'utf8');
  return { ...request, rawBody: Buffer.concat([body, part, closing]) };
}

describe('RT-01: a sender-written `authentication-results` field forges the DMARC pass', () => {
  let t: TestApp; let shop: TestTenant; let secret: UploadedFile;

  before(async () => {
    assert.ok(clusterIsUp(), 'the PostgreSQL cluster must be running: bash scripts/db-up.sh');
    t = await createTestApp({ label: 'rt01' });
    await seedStorageAccounts(t.db);
    shop = await createTenant(t.db, 'shop');
    secret = await uploadTestFile(t, shop, { name: 'SECRET.pdf', sizeBytes: 2_000_000, fill: 0x5e });
    // The victim is a real, trusted requester of this tenant — so the ONLY thing standing between
    // the attacker and the file is the auth gate.
    await makeSubscriber(t.db, shop.id, VICTIM);
  });
  after(async () => { await t?.drop(); });
  beforeEach(() => { t.outbound.reset(); });

  /** The three field shapes `readAuthResults` will accept, all authored by the sender. */
  const forgeries: [string, string][] = [
    ['an A-R value with a FOREIGN authserv-id',
      `spoofed-relay.attacker.example; spf=pass smtp.mailfrom=shop.co.il; dkim=pass header.d=shop.co.il; dmarc=pass header.from=shop.co.il`],
    ['an A-R value with no authserv-id worth the name',
      `x; dmarc=pass header.from=shop.co.il`],
    ['the JSON shape',
      `{"spf":"pass","dkim":"pass","dmarc":{"result":"pass","header.from":"shop.co.il"}}`],
  ];

  for (const [name, forged] of forgeries) {
    it(`unit: ${name} must not become a pass`, () => {
      const auth = readAuthResults(new Map([['authentication-results', forged]]), [], TEST_AUTHSERV_ID);
      assert.notEqual(auth.dmarc, 'pass',
        'a verdict the SENDER wrote must never be read as the provider\'s own');
      // authresultsVerified: true — these three cases must be refused by the READ layer itself
      // (a foreign/absent/JSON-shaped authserv-id), independent of the C-1 interlock, which would
      // trivially refuse everything anyway.
      assert.equal(evaluateAuthGate(auth, 'shop.co.il', true).ok, false,
        'the gate must quarantine a message whose only evidence is attacker-authored');
    });
  }

  it('end to end: the forged field subscribes a stranger who never asked', async () => {
    // `dmarcAbsent` = the provider supplied NO evidence of its own. The attacker supplies it.
    const request = withExtraField(
      t.inbound.buildRequest({
        to: shop.address('+subscribe'), from: BYSTANDER, body: 'הצטרפות',
        messageId: '<rt01-subscribe@attacker.example>', scenario: scenarios.dmarcAbsent(),
      }),
      'authentication-results',
      'spoofed-relay.attacker.example; dmarc=pass header.from=shop.co.il');

    await postInbound(t, request);
    await t.app.worker.drain();

    const rows = await subscribers(t.db, shop.id);
    const forged = rows.filter((r) => r.email === BYSTANDER);
    assert.deepEqual(forged, [], 'a spoofed message must not create a subscriber row for someone who never wrote');
    assert.deepEqual(
      (await consentRecords(t.db, shop.id)).filter((c) => c.state === 'pending'), [],
      'and must never mint a consent record in the victim\'s name');
    assert.deepEqual(t.outbound.sent, [],
      'and must send NO mail — replying makes the platform a spoof-amplifier');
    assert.ok((await quarantined(t.db)).length > 0, 'the message must be quarantined');
  });

  it('end to end: the forged field hands the file to whoever spoofed the requester', async () => {
    const before = await fileRequests(t.db, shop.id);

    const request = withExtraField(
      t.inbound.buildRequest({
        to: shop.address(`+file-${secret.requestToken}`), from: VICTIM, body: 'שלחו',
        messageId: '<rt01-file@attacker.example>', scenario: scenarios.dmarcAbsent(),
      }),
      'authentication-results',
      'spoofed-relay.attacker.example; dmarc=pass header.from=shop.co.il');

    await postInbound(t, request);
    await t.app.worker.drain();

    assert.deepEqual(await fileRequests(t.db, shop.id), before,
      'a spoofed request must not produce a file_requests row at all');
    assert.deepEqual(t.outbound.sent.map((m) => m.to), [],
      'and above all it must not send the file anywhere');
  });

  it('the x-mailgun-* candidate name is forgeable in exactly the same way', () => {
    const auth = readAuthResults(
      new Map([['x-mailgun-authentication-results', 'anything; dmarc=pass header.from=shop.co.il']]),
      [], TEST_AUTHSERV_ID);
    assert.notEqual(auth.dmarc, 'pass',
      'an `X-Mailgun-` prefix is a naming convention, not an authentication of the writer');
  });

  it('the header path is no safer once our own MX stamps nothing: our authserv-id is public', () => {
    // `dmarcHeaderInjectedOnly` covers a FOREIGN authserv-id. Nothing covers the attacker simply
    // WRITING our own — `mx.mailgun.org` is the shared default, not a secret.
    const auth = readAuthResults(new Map(), [
      { name: 'Authentication-Results', value: `${TEST_AUTHSERV_ID}; dmarc=pass header.from=shop.co.il` },
    ], TEST_AUTHSERV_ID);
    assert.notEqual(auth.dmarc, 'pass',
      'an A-R header is evidence only when OUR MX is known to have stamped one; a guessable id is not proof');
  });

  // Extra negative case, beyond the red team's own suite (trust-safety-engineer, RT-01 fix #4):
  // a forged field that AGREES with a foreign/absent header is one attack; a forged field that
  // manages to also produce a genuinely-matching-id header DISAGREEING with it must not let the
  // more convenient of the two win — two sources that contradict each other are worse than
  // either alone, and must quarantine rather than silently pick the field.
  it('a field and a same-authserv-id header that DISAGREE must quarantine, not silently prefer the field', () => {
    const auth = readAuthResults(
      new Map([['authentication-results', `${TEST_AUTHSERV_ID}; dmarc=pass header.from=shop.co.il`]]),
      [{ name: 'Authentication-Results', value: `${TEST_AUTHSERV_ID}; dmarc=fail header.from=shop.co.il` }],
      TEST_AUTHSERV_ID);
    assert.notEqual(auth.dmarc, 'pass',
      'a disagreeing header must not be silently outvoted by a same-shaped field');
    assert.equal(evaluateAuthGate(auth, 'shop.co.il', true).ok, false);
  });

  // ---------------------------------------------------------------------------------------------
  // C-1 (critic, `docs/review/25-critic.md`): the missing case. Every forgery above carries a
  // FOREIGN authserv-id, no id at all, or the JSON shape — none of them is the one case that
  // actually matters, because it is the one case `readAuthResults` was built to TRUST: an attacker
  // who writes OUR OWN configured authserv-id into the FIELD, Shape B, with no contradicting
  // header anywhere on the message.
  //
  // AMENDMENT (2026-09-08, Trust & Safety pass 2, RT2-02, `docs/review/23-red-team-pass2.md`).
  // This block originally treated a BARE, three-token forgery (`<our id>; dmarc=pass
  // header.from=victim` — no SPF clause, no DKIM clause) as "byte-identical to a genuine field...
  // no parser-level rule can tell them apart without a live payload," and asserted it was TRUSTED.
  // The pass-2 red team measured that claim against the actual bytes and found it false: a
  // genuine provider stamp NEVER omits the SPF/DKIM clauses (and the `header.from` DMARC
  // evaluation itself produces) alongside a `dmarc=pass` verdict — those clauses are exactly what
  // the evaluation that PRODUCES a `pass` also produces. A bare `dmarc=pass` and nothing else is
  // not "the same bytes a real stamp would produce, unverifiable without live data" — it is a
  // shape a real stamp never produces, and closing it needs no live payload at all. That fix
  // (`isCompleteDmarcPass`, `authResults.ts`) is proven first below, closed regardless of the
  // interlock's state.
  //
  // What remains the genuine, NARROWER residual — restated precisely, not enlarged, by this
  // amendment — is a field that fabricates the FULL shape (an SPF clause, a DKIM clause,
  // `dmarc=pass`, and a `header.from` matching the real From): that string is still
  // byte-identical to what Mailgun's own computation would produce, and closing THAT without a
  // captured live payload is not something a parser rule can honestly claim. The interlock is
  // what makes THIS narrower residual safe until the live verification procedure runs.
  // ---------------------------------------------------------------------------------------------
  describe('C-1: the field carries OUR OWN authserv-id (Shape B), with no contradicting header', () => {
    /** RT2-02: closed — a genuine stamp never omits these clauses alongside `dmarc=pass`. */
    const BARE_FORGERY = `${TEST_AUTHSERV_ID}; dmarc=pass header.from=shop.co.il`;
    /** The narrower residual: every clause a genuine stamp carries, still just typed text. */
    const FULL_FORGERY = `${TEST_AUTHSERV_ID}; spf=pass smtp.mailfrom=shop.co.il; `
      + `dkim=pass header.d=shop.co.il; dmarc=pass header.from=shop.co.il`;
    const forgeOwnIdField = (value: string): [string, string] => ['authentication-results', value];

    it('RT2-02: a BARE three-token forgery is refused by the parser itself, interlock ON or OFF', () => {
      const auth = readAuthResults(new Map([forgeOwnIdField(BARE_FORGERY)]), [], TEST_AUTHSERV_ID);
      assert.notEqual(auth.dmarc, 'pass',
        'a genuine provider stamp never omits the SPF/DKIM clauses alongside dmarc=pass; this '
        + 'shape is distinguishable from real evidence without any live payload (RT2-02)');
      assert.equal(evaluateAuthGate(auth, 'shop.co.il', true).ok, false,
        'refused even with the interlock ON — the parser itself closes this shape now');
    });

    it('unit: a FULL forgery (every clause, no contradicting header) is still trusted — the narrower residual the interlock exists to cover', () => {
      const auth = readAuthResults(new Map([forgeOwnIdField(FULL_FORGERY)]), [], TEST_AUTHSERV_ID);
      assert.equal(auth.dmarc, 'pass',
        'documented residual (see authGate.ts file header): byte-identical to a genuine field, '
        + 'unverifiable without a live payload — the interlock, not this parser, is the control');
    });

    it('with the interlock OFF (the shipped default): the FULL-shape residual still quarantines end to end, zero side effects', async () => {
      // `INBOUND_AUTHRESULTS_VERIFIED` defaults to false — this app is built with NO override, so
      // it is exercising the exact posture a fresh deployment starts in.
      const unverified = await createTestApp({
        label: 'rt01-c1', env: { INBOUND_AUTHRESULTS_VERIFIED: 'false' },
      });
      try {
        await seedStorageAccounts(unverified.db);
        const tenant = await createTenant(unverified.db, 'c1shop');
        const [name, value] = forgeOwnIdField(FULL_FORGERY);
        const request = withExtraField(
          unverified.inbound.buildRequest({
            to: tenant.address('+subscribe'), from: BYSTANDER, body: 'הצטרפות',
            messageId: '<c1-subscribe@attacker.example>', scenario: scenarios.dmarcAbsent(),
          }),
          name, value);

        await postInbound(unverified, request);
        await unverified.app.worker.drain();

        assert.deepEqual(
          (await subscribers(unverified.db, tenant.id)).filter((r) => r.email === BYSTANDER), [],
          'even the full-shape residual must not mint a subscriber while the interlock is off');
        assert.deepEqual(unverified.outbound.sent, [], 'and must send no mail');
        const q = await quarantined(unverified.db);
        assert.ok(q.length > 0, 'the message must be quarantined');
        assert.ok(q.some((r) => r.reason.startsWith('authresults_unverified')),
          `expected an interlock refusal, saw ${q.map((r) => r.reason)}`);
      } finally {
        await unverified.drop();
      }
    });

    it('with the interlock ON: the FULL-shape residual is NOT closed by this file — documented, not silently claimed', () => {
      // This is the honest boundary the critic's report and `authGate.ts`'s file header both name
      // explicitly: once an operator asserts (via the interlock) that the live verification has
      // been done, this exact byte pattern is trusted, because nothing achievable without a real
      // payload distinguishes it from genuine provider evidence. Asserting otherwise here would be
      // exactly the "closed" claim that outran its evidence C-1 was raised against. What the
      // runbook's live check is FOR is confirming this path is unreachable in practice before
      // anyone sets the flag — see docs/30-runbook.md.
      const auth = readAuthResults(new Map([forgeOwnIdField(FULL_FORGERY)]), [], TEST_AUTHSERV_ID);
      const gate = evaluateAuthGate(auth, 'shop.co.il', true);
      assert.equal(gate.ok, true,
        'documented residual: verified-mode trust of a full-shape matching-id field is the '
        + 'accepted risk the live runbook procedure exists to retire, not something this parser can close');
    });
  });
});
