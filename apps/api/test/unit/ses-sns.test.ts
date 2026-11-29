/**
 * SNS verification and event parsing (R20-7, R20-3). Every control here is a gate that must be seen
 * to FAIL: each rejection test asserts the specific reason AND that nothing downstream happened
 * (no certificate fetch for a foreign host, no SubscribeURL fetch for a foreign topic).
 *
 * The signer is `adapters/fakes/fakeSns.ts` (a real RSA signature over the real canonical string),
 * so a tampered byte really fails `crypto.verify`. The golden fixtures exercise the PARSER only and
 * carry a placeholder signature; they are UNVERIFIED and a live SNS capture replaces them.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createSign } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  createSnsVerifier, isAllowedSnsUrl, parseSesNotification, parseSnsEnvelope, stringToSign, type SnsMessage,
} from '../../src/adapters/ses/sns.ts';
import { parseSnsTopicArn, SES_REGIONS } from '../../src/lib/aws.ts';
import { createFakeSns, sesEventJson } from '../../src/adapters/fakes/fakeSns.ts';

const REGION = 'eu-central-1';
const TOPIC = 'arn:aws:sns:eu-central-1:123456789012:swenlly-ses-events';
const FIXTURES = resolve(import.meta.dirname, '../fixtures/providers/ses');
const fixture = (name: string) => readFileSync(join(FIXTURES, name));

function harness(over: { nowMs?: () => number; fetchPem?: (u: string) => Promise<string> } = {}) {
  const sns = createFakeSns({ region: REGION, topicArn: TOPIC });
  const fetched: string[] = [];
  const confirmed: string[] = [];
  let now = 1_800_000_000_000;
  const verifier = createSnsVerifier({
    region: REGION, topicArn: TOPIC, nowMs: over.nowMs ?? (() => now),
    fetchPem: over.fetchPem ?? (async (u) => { fetched.push(u); return sns.pem; }),
    confirmSubscription: async (u) => { confirmed.push(u); },
  });
  return { sns, verifier, fetched, confirmed, advance: (ms: number) => { now += ms; } };
}
const event = (id = '0100019abc') => sesEventJson('Bounce', { messageId: id, recipients: ['gone@shop.example'] });

describe('SNS signature verification', () => {
  it('accepts a correctly signed Notification, SignatureVersion 2 (SHA256) and 1 (SHA1)', async () => {
    const h = harness();
    assert.deepEqual(await h.verifier.verify(h.sns.notification(event())), { ok: true });
    assert.deepEqual(await h.verifier.verify(h.sns.notification(event(), { version: '1' })), { ok: true });
  });

  it('MADE TO FAIL: a tampered Message is a signature mismatch', async () => {
    const h = harness();
    const msg = JSON.parse(h.sns.notification(event()).toString()) as SnsMessage;
    msg.Message = msg.Message.replace('gone@shop.example', 'victim@other.example');
    assert.deepEqual(await h.verifier.verify(Buffer.from(JSON.stringify(msg))), { ok: false, reason: 'mismatch' });
  });

  it('MADE TO FAIL: a tampered signature, a tampered Timestamp and a swapped version all mismatch', async () => {
    const h = harness();
    const good = JSON.parse(h.sns.notification(event()).toString()) as SnsMessage;
    const sigFlipped = { ...good, Signature: Buffer.from('A'.repeat(256)).toString('base64') };
    const ts = { ...good, Timestamp: '2026-11-30T10:00:00.000Z' };
    const ver = { ...good, SignatureVersion: '1' as const };   // signed as v2, claims v1
    for (const m of [sigFlipped, ts, ver]) {
      assert.deepEqual(await h.verifier.verify(Buffer.from(JSON.stringify(m))), { ok: false, reason: 'mismatch' });
    }
  });

  it('MADE TO FAIL: a TopicArn that is not the configured one is refused BEFORE any certificate fetch', async () => {
    const h = harness();
    const foreign = createFakeSns({ region: REGION, topicArn: 'arn:aws:sns:eu-central-1:999999999999:someone-elses' });
    // Signed validly by the same test key; the topic is the only thing wrong.
    const body = foreign.notification(event());
    assert.deepEqual(await h.verifier.verify(body), { ok: false, reason: 'untrusted_origin' });
    assert.deepEqual(h.fetched, [], 'a message for another topic must not cost a network round trip');
  });

  it('MADE TO FAIL: every foreign SigningCertURL shape is refused and NEVER fetched', async () => {
    const h = harness();
    const bad = [
      'https://sns.eu-central-1.amazonaws.com.evil.example/SimpleNotificationService-x.pem',   // suffix trick
      'https://evil.example/sns.eu-central-1.amazonaws.com/x.pem',                              // path trick
      'https://sns.eu-central-1.amazonaws.com@evil.example/x.pem',                              // userinfo trick
      'https://user:pw@sns.eu-central-1.amazonaws.com/x.pem',                                   // userinfo
      'http://sns.eu-central-1.amazonaws.com/x.pem',                                            // not https
      'https://sns.us-east-1.amazonaws.com/x.pem',                                              // another region
      'https://sns.eu-central-1.amazonaws.com:8443/x.pem',                                      // port
      'https://sns.eu-central-1.amazonaws.com/x.txt',                                           // not a .pem
      'https://169.254.169.254/latest/meta-data/x.pem',                                         // metadata service
      'not a url',
    ];
    for (const url of bad) {
      const msg = h.sns.signedObject({
        Type: 'Notification', MessageId: 'm-1', TopicArn: TOPIC, Message: event() as unknown as string,
        Timestamp: '2026-11-29T10:00:00.000Z', SigningCertURL: url,
      });
      msg.Message = JSON.stringify(event());
      assert.deepEqual(await h.verifier.verify(Buffer.from(JSON.stringify(msg))), { ok: false, reason: 'untrusted_origin' }, url);
    }
    assert.deepEqual(h.fetched, [], 'the certificate URL is attacker input until checked: nothing may be fetched');
  });

  it('isAllowedSnsUrl accepts exactly the one host (with and without the default port)', () => {
    assert.ok(isAllowedSnsUrl('https://sns.eu-central-1.amazonaws.com/SimpleNotificationService-1.pem', REGION, { pemPath: true }));
    assert.ok(isAllowedSnsUrl('https://sns.eu-central-1.amazonaws.com:443/?Action=ConfirmSubscription', REGION));
    assert.ok(!isAllowedSnsUrl(undefined, REGION));
  });

  it('malformed bodies are refused, not thrown on', async () => {
    const h = harness();
    for (const body of ['', 'not json', '[]', '{}', JSON.stringify({ Type: 'Notification' }), JSON.stringify({ Type: 'Bogus', MessageId: 'x' })]) {
      const r = await h.verifier.verify(Buffer.from(body));
      assert.equal(r.ok, false, body);
    }
  });

  it('a certificate fetch failure is "unavailable" (the route answers 503), not an attack', async () => {
    const h = harness({ fetchPem: async () => { throw new Error('connect ETIMEDOUT'); } });
    assert.deepEqual(await h.verifier.verify(h.sns.notification(event())), { ok: false, reason: 'unavailable' });
  });

  it('caches the certificate for the TTL and refetches after it (injected clock)', async () => {
    const h = harness();
    await h.verifier.verify(h.sns.notification(event('a')));
    await h.verifier.verify(h.sns.notification(event('b')));
    assert.equal(h.fetched.length, 1, 'second verification must hit the cache');
    h.advance(3_600_001);
    await h.verifier.verify(h.sns.notification(event('c')));
    assert.equal(h.fetched.length, 2, 'after the TTL the certificate is fetched again');
  });

  it('a real X.509 certificate is accepted inside its validity window and refused outside it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sns-cert-'));
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=sns.amazonaws.com',
      '-days', '30', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem')], { stdio: 'ignore' });
    const cert = readFileSync(join(dir, 'c.pem'), 'utf8');
    const key = readFileSync(join(dir, 'k.pem'), 'utf8');
    const msg: SnsMessage = {
      Type: 'Notification', MessageId: 'x-1', TopicArn: TOPIC, Message: JSON.stringify(event()),
      Timestamp: '2026-11-29T10:00:00.000Z', SignatureVersion: '2', Signature: '',
      SigningCertURL: `https://sns.${REGION}.amazonaws.com/SimpleNotificationService-real.pem`,
    };
    msg.Signature = createSign('RSA-SHA256').update(stringToSign(msg), 'utf8').sign(key, 'base64');
    const body = Buffer.from(JSON.stringify(msg));
    const make = (nowMs: number) => createSnsVerifier({
      region: REGION, topicArn: TOPIC, nowMs: () => nowMs, fetchPem: async () => cert, confirmSubscription: async () => {},
    });
    assert.deepEqual(await make(Date.now()).verify(body), { ok: true });
    assert.deepEqual(await make(Date.now() + 90 * 86_400_000).verify(body), { ok: false, reason: 'malformed' },
      'an expired certificate must not verify');
  });
});

describe('SNS control messages (SubscriptionConfirmation)', () => {
  it('confirms a verified confirmation for OUR topic by fetching its allowlisted SubscribeURL once', async () => {
    const h = harness();
    const body = h.sns.subscriptionConfirmation();
    assert.deepEqual(await h.verifier.verify(body), { ok: true });
    assert.deepEqual(await h.verifier.handleControl(body), { handled: true, action: 'confirmed' });
    assert.equal(h.confirmed.length, 1);
    assert.ok(h.confirmed[0]!.startsWith(`https://sns.${REGION}.amazonaws.com/`));
  });

  it('MADE TO FAIL: a confirmation for a foreign topic never verifies, so it is never confirmed', async () => {
    const h = harness();
    const body = h.sns.subscriptionConfirmation({ topicArn: 'arn:aws:sns:eu-central-1:999999999999:other' });
    assert.deepEqual(await h.verifier.verify(body), { ok: false, reason: 'untrusted_origin' });
    assert.deepEqual(h.confirmed, []);
  });

  it('MADE TO FAIL: a correctly signed confirmation whose SubscribeURL is off-host is NOT fetched (SSRF)', async () => {
    const h = harness();
    for (const url of ['https://evil.example/confirm', 'http://sns.eu-central-1.amazonaws.com/?x', 'https://169.254.169.254/', 'https://sns.eu-central-1.amazonaws.com.evil.example/?x']) {
      const body = h.sns.subscriptionConfirmation({ subscribeUrl: url });
      assert.deepEqual(await h.verifier.verify(body), { ok: true }, 'the signature itself is valid');
      assert.deepEqual(await h.verifier.handleControl(body), { handled: true, action: 'ignored' }, url);
    }
    assert.deepEqual(h.confirmed, [], 'nothing off-host may be requested');
  });

  it('an ordinary Notification is not a control message', async () => {
    const h = harness();
    assert.deepEqual(await h.verifier.handleControl(h.sns.notification(event())), { handled: false });
  });
});

describe('SES event JSON -> our events (golden fixtures, UNVERIFIED)', () => {
  const parse = (f: string) => parseSesNotification(fixture(f));

  it('Bounce Permanent -> hard_bounce, one event per recipient, id = SNS MessageId:recipient', () => {
    const [e, ...rest] = parse('sns.bounce-permanent.json');
    assert.equal(rest.length, 0);
    assert.deepEqual({ ...e!, occurredAt: e!.occurredAt.toISOString() }, {
      providerEventId: 'fixture-sns-0000-4000-8000-000000000001:gone@shop.example',
      type: 'hard_bounce', email: 'gone@shop.example', occurredAt: '2026-11-29T10:00:00.000Z',
      providerMessageId: '0100019fixture-bounce', reason: 'smtp; 550 5.1.1 user unknown',
    });
  });

  it('Bounce Transient -> soft_bounce; Complaint -> complaint; Delivery -> delivered', () => {
    assert.deepEqual(parse('sns.bounce-transient.json').map((e) => e.type), ['soft_bounce']);
    assert.deepEqual(parse('sns.complaint.json').map((e) => [e.type, e.reason]), [['complaint', 'abuse']]);
    assert.deepEqual(parse('sns.delivery.json').map((e) => e.type), ['delivered']);
  });

  it('Reject -> blocked (recipients from mail.destination); DeliveryDelay -> deferred', () => {
    const [r] = parse('sns.reject.json');
    assert.equal(r!.type, 'blocked'); assert.equal(r!.email, 'reader@shop.example'); assert.equal(r!.reason, 'Bad content');
    const [d] = parse('sns.delivery-delay.json');
    assert.equal(d!.type, 'deferred'); assert.equal(d!.email, 'slow@shop.example');
  });

  it('reads the older identity-notification shape (notificationType) the same way', () => {
    const [e] = parse('sns.legacy-bounce-notification.json');
    assert.equal(e!.type, 'hard_bounce'); assert.equal(e!.providerMessageId, '0100019fixture-legacy');
  });

  it('a SubscriptionConfirmation yields no delivery events', () => {
    assert.deepEqual(parse('sns.subscription-confirmation.json'), []);
  });

  it('several recipients of one bounce are several events with distinct ids', () => {
    const body = createFakeSns({ region: REGION, topicArn: TOPIC }).notification(
      sesEventJson('Bounce', { messageId: 'm1', recipients: ['a@x.example', 'b@x.example'] }), { messageId: 'sns-9' });
    assert.deepEqual(parseSesNotification(body).map((e) => e.providerEventId), ['sns-9:a@x.example', 'sns-9:b@x.example']);
  });

  it('drops what it cannot map instead of guessing (Open, Click, Send, garbage, no recipient)', () => {
    const sns = createFakeSns({ region: REGION, topicArn: TOPIC });
    for (const msg of [
      { eventType: 'Open', mail: { messageId: 'm' }, open: {} }, { eventType: 'Click', mail: { messageId: 'm' } },
      { eventType: 'Send', mail: { messageId: 'm' } }, 'not json', { eventType: 'Bounce', bounce: { bounceType: 'Permanent', bouncedRecipients: [{}] }, mail: { messageId: 'm' } },
    ]) assert.deepEqual(parseSesNotification(sns.notification(msg)), []);
  });

  it('every SES fixture is marked unverified', () => {
    const m = JSON.parse(fixture('manifest.json').toString()) as { unverified: boolean; fixtures: { file: string; unverified: boolean }[] };
    assert.equal(m.unverified, true);
    for (const f of m.fixtures) {
      assert.equal(f.unverified, true, `${f.file} must stay unverified until replaced by a live capture`);
      assert.ok(parseSnsEnvelope(fixture(f.file)), `${f.file} must be a well-formed envelope`);
    }
  });
});

describe('AWS facts shared with config', () => {
  it('parses an SNS topic ARN and refuses look-alikes', () => {
    assert.deepEqual(parseSnsTopicArn(TOPIC), { region: REGION, accountId: '123456789012', name: 'swenlly-ses-events' });
    for (const bad of ['', 'arn:aws:sns:eu-central-1:123:t', 'arn:aws-cn:sns:cn-north-1:123456789012:t', 'arn:aws:sqs:eu-central-1:123456789012:t', 'arn:aws:sns:eu-central-1:123456789012:a:b']) {
      assert.equal(parseSnsTopicArn(bad), null, bad);
    }
  });
  it('lists eu-central-1 and il-central-1 and no invented region', () => {
    assert.ok(SES_REGIONS.includes('eu-central-1') && SES_REGIONS.includes('il-central-1'));
    assert.ok(!SES_REGIONS.includes('eu-central-9'));
  });
});

describe('R21-5 / AS-05: the certificate URL is normalised, bare, and cached once', () => {
  const REGION = 'eu-central-1';
  const base = `https://sns.${REGION}.amazonaws.com/SimpleNotificationService-abc.pem`;
  it('a bare trailing ? or #, a query and a fragment are all refused for a certificate URL', () => {
    for (const bad of [`${base}?`, `${base}#`, `${base}?a=1`, `${base}#f`]) {
      assert.equal(isAllowedSnsUrl(bad, REGION, { pemPath: true }), false, bad);
    }
  });
  it('a SubscribeURL keeps its query (that is what SNS sends) but never a fragment', () => {
    const sub = `https://sns.${REGION}.amazonaws.com/?Action=ConfirmSubscription&TopicArn=x&Token=y`;
    assert.equal(isAllowedSnsUrl(sub, REGION), true);
    assert.equal(isAllowedSnsUrl(`${sub}#f`, REGION), false);
  });
  it('the fetched URL and the cache key are the normalised href: two spellings, ONE fetch', async () => {
    const sns = createFakeSns({ region: REGION, topicArn: TOPIC });
    const fetched: string[] = [];
    const v = createSnsVerifier({
      region: REGION, topicArn: TOPIC, nowMs: () => 1_800_000_000_000,
      fetchPem: async (u) => { fetched.push(u); return sns.pem; }, confirmSubscription: async () => {},
    });
    const good = JSON.parse(sns.notification(sesEventJson('Bounce', { messageId: 'm', recipients: ['a@b.example'] })).toString()) as SnsMessage;
    const url = new URL(good.SigningCertURL);
    const spellings = [good.SigningCertURL, `https://SNS.${REGION}.AMAZONAWS.COM:443${url.pathname}`];
    for (const s of spellings) {
      assert.deepEqual(await v.verify(Buffer.from(JSON.stringify({ ...good, SigningCertURL: s }))), { ok: true });
    }
    assert.deepEqual(fetched, [url.href], 'one fetch, by the normalised href');
  });
});
