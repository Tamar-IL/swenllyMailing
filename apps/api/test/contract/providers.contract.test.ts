/**
 * Contract tests — architecture §3.3, "fidelity discipline".
 *
 * A fake is a MODEL, and a wrong model produces green tests and a broken product. The mitigation
 * is that the REAL adapters are parsed against the SAME byte-level fixtures the fakes are built
 * from, so a divergence between "what we can read" and "what we simulate" fails here.
 *
 * The honest caveat, stated in the manifest and re-asserted below as a test: every fixture in
 * this directory is HAND-BUILT from the documented shapes in `docs/research/05` and has never
 * been observed from a live provider. Phase 9 re-records them and flips `verified` to true. Until
 * then QA must not claim the payload-shape halves of AC-I2 / AC-I3 / AC-B5, and this test asserts
 * that the manifest still says so — so nobody can quietly claim them by editing one flag.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createMailgunInbound } from '../../src/adapters/mailgun/inbound.ts';
import { createBrevoOutbound, encodeBrevoEvents, parseBrevoEvents } from '../../src/adapters/brevo/outbound.ts';
import type { RawRequest } from '../../src/ports/types.ts';

const FIXTURES = resolve(import.meta.dirname, '../fixtures/providers');
const manifest = JSON.parse(readFileSync(join(FIXTURES, 'manifest.json'), 'utf8')) as {
  signingKey: string;
  fixtures: { file: string; provider: string; verified: boolean; unverified: string[] }[];
};

const BOUNDARY = '----------------------------fixture0001';
const AUTHSERV_ID = 'mx.mailgun.org';
/** The instant the fixture was signed, so the freshness check is deterministic. */
const FIXTURE_NOW_MS = 1_789_000_000 * 1000;

const mailgunRequest = (): RawRequest => ({
  headers: { 'content-type': `multipart/form-data; boundary=${BOUNDARY}` },
  rawBody: readFileSync(join(FIXTURES, 'mailgun/route-post.subscribe.multipart')),
  contentType: `multipart/form-data; boundary=${BOUNDARY}`,
});

describe('fixture manifest', () => {
  it('every fixture is still marked UNVERIFIED — nothing has been recorded from a live provider', () => {
    // If this ever fails, either Phase 9 really ran (in which case update this test with it), or
    // someone flipped a flag to make a claim the evidence does not support.
    const claimed = manifest.fixtures.filter((f) => f.verified);
    assert.deepEqual(claimed, [],
      'a fixture marked verified must have been re-recorded against a live provider in Phase 9');
  });

  it('each fixture names exactly what about it is unverified', () => {
    for (const f of manifest.fixtures) {
      assert.ok(f.unverified.length > 0, `${f.file} must say what is not known about it`);
    }
  });
});

describe('mailgun inbound adapter against the golden route POST', () => {
  const adapter = createMailgunInbound({
    signingKey: manifest.signingKey, authservId: AUTHSERV_ID, maxSkewSeconds: 300, apiKey: null,
  });

  it('verifies the fixture signature', () => {
    assert.deepEqual(adapter.verifySignature(mailgunRequest(), { nowMs: FIXTURE_NOW_MS }), { ok: true });
  });

  it('rejects it once the freshness window has passed', () => {
    const stale = adapter.verifySignature(mailgunRequest(), { nowMs: FIXTURE_NOW_MS + 600_000 });
    assert.deepEqual(stale, { ok: false, reason: 'stale' });
  });

  it('rejects it under a different signing key', () => {
    const other = createMailgunInbound({ signingKey: 'wrong', authservId: AUTHSERV_ID, maxSkewSeconds: 300 });
    assert.deepEqual(other.verifySignature(mailgunRequest(), { nowMs: FIXTURE_NOW_MS }), { ok: false, reason: 'mismatch' });
  });

  it('refuses to verify anything at all when no signing key is configured', () => {
    const unconfigured = createMailgunInbound({ signingKey: null, authservId: AUTHSERV_ID, maxSkewSeconds: 300 });
    assert.deepEqual(unconfigured.verifySignature(mailgunRequest()), { ok: false, reason: 'not_configured' });
  });

  it('parses the documented fields into the normalized message', () => {
    const msg = adapter.parse(mailgunRequest());
    assert.equal(msg.recipient, 'cust-shop+subscribe@mg.swenlly.com');
    assert.equal(msg.from, 'reader@shop.co.il');
    assert.equal(msg.fromDomain, 'shop.co.il');
    assert.equal(msg.fromDisplayName, 'חנות אור');
    assert.equal(msg.subject, 'הצטרפות');
    assert.equal(msg.strippedText, 'הצטרפות');
    assert.equal(msg.providerMessageId, '<fixture-0001@shop.co.il>');
    assert.equal(msg.nonce, 'fixture-token-0001');
    assert.equal(msg.receivedAt.getTime(), FIXTURE_NOW_MS);
  });

  it('reads the auth results from the header, with our own authserv-id — but RT-01 downgrades a bare header pass', () => {
    // RT-01 amendment (`adapters/mailgun/authResults.ts`): this fixture carries its evidence
    // ONLY as an `Authentication-Results` HEADER, with no structured field — and the red team
    // demonstrated that a header claiming our own (public, documented) authserv-id is not proof
    // Mailgun wrote it. The header is still read (`source: 'header'`), but a bare header `pass`
    // is never trusted on its own — this fixture's own UNVERIFIED status in the manifest is
    // exactly why: Phase 9 must re-record it against a live payload before this shape is trusted
    // for anything more than what it can prove.
    const msg = adapter.parse(mailgunRequest());
    assert.notEqual(msg.auth.dmarc, 'pass', 'a header-only pass must never be granted');
    assert.equal(msg.auth.source, 'header');
    assert.equal(msg.auth.ambiguous, false);
  });

  it('reads NOTHING when the configured authserv-id is different', () => {
    const foreign = createMailgunInbound({
      signingKey: manifest.signingKey, authservId: 'mx.someone-else.example', maxSkewSeconds: 300,
    });
    const msg = foreign.parse(mailgunRequest());
    assert.equal(msg.auth.dmarc, 'absent', 'a header from an authserv-id we do not recognise is not evidence');
  });

  it('ensureRoute refuses to pretend without an API key', async () => {
    await assert.rejects(adapter.ensureRoute({ pattern: '.*', forwardUrl: 'https://x.invalid' }),
      /MAILGUN_API_KEY is not configured/);
  });
});

describe('brevo outbound adapter against the golden event payload', () => {
  const adapter = createBrevoOutbound({
    apiKey: null, webhookToken: 'fixture-webhook-token', maxAttachmentBytes: 15_000_000, dailyBudget: 300,
  });

  const request = (): RawRequest => ({
    headers: { 'content-type': 'application/json', 'x-brevo-token': 'fixture-webhook-token' },
    rawBody: readFileSync(join(FIXTURES, 'brevo/events.delivered-and-bounce.json')),
    contentType: 'application/json',
  });

  it('verifies the shared webhook token', async () => {
    assert.deepEqual(await adapter.verifyEventSignature(request()), { ok: true });
  });

  it('rejects a wrong or missing token', async () => {
    const wrong = { ...request(), headers: { 'x-brevo-token': 'nope' } };
    assert.equal((await adapter.verifyEventSignature(wrong)).ok, false);
    const missing = { ...request(), headers: {} };
    assert.deepEqual(await adapter.verifyEventSignature(missing), { ok: false, reason: 'missing_fields' });
  });

  it('maps the documented event names into our closed set', () => {
    const events = adapter.parseEvent(request());
    assert.deepEqual(events.map((e) => e.type), ['delivered', 'hard_bounce', 'complaint'],
      'and DROPS the unknown event rather than guessing at it');
    assert.equal(events[1]?.email, 'gone@shop.co.il');
    assert.equal(events[1]?.reason, 'mailbox does not exist');
    assert.equal(events[0]?.providerMessageId, '<brevo-1@smtp>');
  });

  it('returns nothing rather than throwing on a body that is not the expected shape', () => {
    const junk = { ...request(), rawBody: Buffer.from('not json') };
    assert.deepEqual(adapter.parseEvent(junk), []);
  });

  // Phase 4: the FAKE parses the wire shape with this same function, so a divergence between
  // "what the live adapter can read" and "what the fake replays" is impossible by construction
  // rather than by discipline (architecture §3.3 fidelity).
  it('round-trips our normalized events back through the wire shape the fixture uses', () => {
    const original = parseBrevoEvents(readFileSync(join(FIXTURES, 'brevo/events.delivered-and-bounce.json')));
    const reparsed = parseBrevoEvents(encodeBrevoEvents(original));
    assert.deepEqual(reparsed, original,
      'the encoder the fakes use must produce bytes the real parser reads identically');
  });

  it('send refuses to pretend without an API key', async () => {
    await assert.rejects(adapter.send({
      to: 'a@b.com', fromName: 'x', fromAddress: 'no-reply@mg.test', replyTo: 'r@mg.test',
      subject: 's', textBody: 'b',
    }), /BREVO_API_KEY is not configured/);
  });
});
