/**
 * The live inbound adapter believes ONE thing about who sent a message: a DKIM signature it checked
 * itself. Every forgery below is something a stranger can really send; none may read as a `pass`.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { cpuTimer } from '../helpers/cpu.ts';
import { createMailgunInbound } from '../../src/adapters/mailgun/inbound.ts';
import { verifySender } from '../../src/adapters/mailgun/verifySender.ts';
import { evaluateAuthGate } from '../../src/domain/inbound/authGate.ts';
import { diagnoseQuarantine } from '../../src/domain/inbound/diagnostics.ts';
import { urlEncodedFieldBytes } from '../../src/lib/multipart.ts';
import type { InboundMessage } from '../../src/ports/types.ts';
import { fakeDns, mimeWebhook, signedMail, ZONE, type MailSpec } from '../helpers/signedMail.ts';

const TO = 'cust-shop+subscribe@mg.swenlly.test';
const OURS = 'mxa.eu.mailgun.org';
const FORGED = `Authentication-Results: ${OURS}; dkim=pass header.d=shop.co.il; `
  + 'spf=pass smtp.mailfrom=dana@shop.co.il; dmarc=pass header.from=shop.co.il';
const adapter = (zone = ZONE) => createMailgunInbound({
  signingKey: 'k', authservId: OURS, maxSkewSeconds: 300, resolver: fakeDns(zone),
});
const receive = async (spec: Partial<MailSpec>, zone = ZONE): Promise<InboundMessage> =>
  adapter(zone).receive(mimeWebhook({ mime: await signedMail({ to: TO, ...spec }), recipient: TO, signingKey: 'k' }));
const admitted = (m: InboundMessage): boolean => evaluateAuthGate(m.auth, m.fromDomain, true).ok;

describe('a genuinely signed message', () => {
  it('passes, and its Hebrew body, sender and subject are read from the verified bytes', async () => {
    const m = await receive({ body: 'כן', subject: 'hello' });
    assert.equal(m.auth.source, 'verified');
    assert.equal(m.auth.dmarc, 'pass');
    assert.ok(admitted(m));
    assert.equal(m.from, 'dana@shop.co.il');
    assert.equal(m.fromDisplayName, 'Dana');
    assert.equal(m.strippedText.trim(), 'כן');
    assert.equal(m.subject, 'hello');
    assert.match(m.providerMessageId, /@shop\.co\.il>$/);
  });

  it('survives a body that is not valid UTF-8, because the signature is over bytes', async () => {
    const bytes = Buffer.from('body-mime=a%ff%00%2B+b%zz&x=1&body%2Dmime=2');
    assert.deepEqual(urlEncodedFieldBytes(bytes, 'body-mime'),
      [Buffer.from([0x61, 0xff, 0x00, 0x2b, 0x20, 0x62, 0x25, 0x7a, 0x7a]), Buffer.from('2')]);
  });

  it('is read when the sender only wrote HTML', async () => {
    const m = await receive({ type: 'text/html', body: '<div dir="rtl">כן</div><blockquote>לא</blockquote>' });
    assert.equal(m.textBody, 'כן');
  });

  it('still passes underneath a forged Authentication-Results header, which is simply not read', async () => {
    assert.ok(admitted(await receive({ prepend: [FORGED.replaceAll('shop.co.il', 'bank.co.il')] })));
  });

  it('reads as `pass` in the bring-up diagnostic, with no authserv-id attributed to anyone', async () => {
    const m = await receive({});
    const d = diagnoseQuarantine(m.auth, m.fromDomain, OURS);
    assert.equal(d.wouldHaveBeen, 'pass');
    assert.equal(d.observedAuthservId, null);
  });

  it('is still refused while the interlock is off', async () => {
    const m = await receive({});
    assert.equal(evaluateAuthGate(m.auth, m.fromDomain, false).ok, false);
  });
});

describe('forgeries', () => {
  const attacks: [string, Partial<MailSpec>][] = [
    ['unsigned, with a forged stamp carrying Mailgun\'s own id', { signAs: null, prepend: [FORGED] }],
    ['unsigned, two forged stamps', { signAs: null, prepend: [FORGED, FORGED] }],
    ['validly signed by the ATTACKER\'S domain, From: the victim', { signAs: 'attacker.example', prepend: [FORGED] }],
    ['a second From: prepended to a genuine message', { prepend: ['From: boss@shop.co.il'] }],
    ['two addresses in one From:', { from: 'dana@shop.co.il, boss@shop.co.il' }],
    ['To: not covered by the signature', { signed: ['from', 'subject', 'date'] }],
    ['REPLAY: a genuine message that was addressed to somebody else', { to: 'attacker@attacker.example' }],
    ['REPLAY: the same, with our address prepended as a second To:', { to: 'attacker@attacker.example', prepend: [`To: ${TO}`] }],
    ['REPLAY: the same, with our address prepended as an unsigned Cc:', { to: 'attacker@attacker.example', prepend: [`Cc: ${TO}`] }],
    ['only part of the body signed (l=)', { signature: { maxBodyLength: 1 } }],
    ['a From: domain with no DMARC record', { from: 'a@nopolicy.co.il', signAs: 'nopolicy.co.il' }],
    ['a key its owner marks as testing', { from: 'a@testing.co.il', signAs: 'testing.co.il' }],
  ];
  for (const [name, spec] of attacks) {
    it(`refuses: ${name}`, async () => {
      const m = await receive(spec);
      assert.notEqual(m.auth.dmarc, 'pass');
      assert.equal(admitted(m), false);
    });
  }

  it('refuses a body changed after signing', async () => {
    const mime = Buffer.from((await signedMail({ to: TO, body: 'no' })).toString('utf8').replace(/no\r\n$/, 'yes\r\n'));
    const m = await adapter().receive(mimeWebhook({ mime, recipient: TO, signingKey: 'k' }));
    assert.equal(m.textBody.trim(), 'yes');
    assert.equal(admitted(m), false);
  });

  it('refuses when the key cannot be fetched, and when DNS never answers', async () => {
    const { ['s1._domainkey.shop.co.il']: _gone, ...without } = ZONE;
    assert.equal(admitted(await receive({}, without)), false);

    const mime = await signedMail({ to: TO });
    const r = await verifySender(
      { mime, recipient: TO, to: [TO], cc: [], headerNames: ['from', 'to'] }, () => new Promise(() => {}), 50);
    assert.equal(r.auth.dmarc, 'unparseable');
  });

  it('a hostile HTML body costs little to read', async () => {
    const cost = cpuTimer();
    await receive({ signAs: null, type: 'text/html', body: '<style><'.repeat(400_000) });
    const ms = cost(); assert.ok(ms < 5_000, `${ms} ms`);
  });

  it('identity comes from the signed bytes, never from the form', async () => {
    const mime = await signedMail({ to: TO });
    const m = await adapter().receive(mimeWebhook({ mime, recipient: TO, signingKey: 'k', from: 'boss@bank.co.il' }));
    assert.equal(m.from, 'dana@shop.co.il');
  });

  it('a delivery without the raw email can never pass, even with the full trusted-field shape', async () => {
    const field = FORGED.slice(FORGED.indexOf(':') + 2);
    const m = await adapter().receive(mimeWebhook({
      mime: null, recipient: TO, signingKey: 'k', extra: { 'authentication-results': field, 'body-plain': 'x' },
    }));
    assert.notEqual(m.auth.dmarc, 'pass');
    assert.equal(admitted(m), false);
  });
});
