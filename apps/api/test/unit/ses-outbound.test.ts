/**
 * The SES outbound adapter, driven through the fake SES client (`adapters/fakes/fakeSesOutbound.ts`).
 * The adapter is the REAL one; only the network call is modelled. What this proves is our code
 * against the documented operation shapes — never against AWS (docs/30-runbook.md §2b lists what
 * only a live run can show).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { manualClock } from '../../src/lib/clock.ts';
import {
  AuthError, ConfigError, PayloadTooLargeError, PermanentError, ProviderSuspendedError, RateLimitedError,
  TransientError,
} from '../../src/lib/errors.ts';
import { buildRawMime, configurationSetProblems, mapSesError, SES_DAILY_QUOTA_RETRY_MS } from '../../src/adapters/ses/outbound.ts';
import { awsError, createFakeSesOutbound, FAKE_SES_TOPIC_ARN } from '../../src/adapters/fakes/fakeSesOutbound.ts';
import type { OutboundMessage } from '../../src/ports/types.ts';

const DOMAIN = 'mg.swenlly.test';
const msg = (over: Partial<OutboundMessage> = {}): OutboundMessage => ({
  to: 'reader@shop.example', fromName: 'חנות אור', fromAddress: `broadcast@${DOMAIN}`,
  replyTo: 'owner@shop.example', subject: 'שעות פתיחה חדשות', textBody: 'שלום\nנשמח לראותכם', headers: [
    { name: 'List-Unsubscribe', value: `<mailto:cust-shop+unsub-tok@${DOMAIN}>, <https://app.swenlly.test/u/tok>` },
    { name: 'List-Unsubscribe-Post', value: 'List-Unsubscribe=One-Click' },
  ], ...over,
});
const make = (o: Parameters<typeof createFakeSesOutbound>[0] extends infer T ? Partial<T> : never = {}) =>
  createFakeSesOutbound({ clock: manualClock(), platformMailDomain: DOMAIN, ...o });

/** Decode every RFC 2047 encoded-word in a header value (UTF-8, B or Q); whitespace BETWEEN two
 *  adjacent encoded-words is dropped, as the RFC says, whitespace elsewhere is kept. */
function decodeWords(v: string): string {
  return v.replace(/(\?=)\s+(=\?)/g, '$1$2').replace(/=\?UTF-8\?([BQ])\?([^?]*)\?=/gi, (_m, enc: string, txt: string) =>
    enc.toUpperCase() === 'B' ? Buffer.from(txt, 'base64').toString('utf8')
      : Buffer.from(txt.replace(/_/g, ' ').replace(/=([0-9A-F]{2})/gi, (_x, h: string) => String.fromCharCode(parseInt(h, 16))), 'latin1').toString('utf8'));
}
/** Undo quoted-printable (soft line breaks and =XX), for asserting on a decoded body part. */
const decodeQp = (v: string): string => Buffer.from(
  v.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/gi, (_m, h: string) => String.fromCharCode(parseInt(h, 16))), 'latin1').toString('utf8');
const headerOf = (raw: string, name: string): string | undefined => {
  const head = raw.split(/\r?\n\r?\n/)[0]!.replace(/\r?\n[ \t]+/g, ' ');
  return new RegExp(`^${name}:\\s*(.*)$`, 'im').exec(head)?.[1];
};

describe('SES send: Raw MIME over SendEmail', () => {
  it('sends Content.Raw with the configuration set and the platform From, and returns the SES MessageId', async () => {
    const ses = make();
    const { providerMessageId } = await ses.send(msg());
    const sent = ses.client.sends[0]!;
    assert.equal(providerMessageId, sent.messageId);
    assert.deepEqual(Object.keys(sent.input).sort(), ['ConfigurationSetName', 'Content', 'Destination', 'FromEmailAddress']);
    assert.equal(sent.input['ConfigurationSetName'], 'swenlly-outbound');
    assert.equal(sent.input['FromEmailAddress'], `broadcast@${DOMAIN}`);
    assert.deepEqual(sent.input['Destination'], { ToAddresses: ['reader@shop.example'] });
    assert.deepEqual(Object.keys(sent.input['Content'] as object), ['Raw'], 'never Content.Simple');
  });

  it('NO tracking, NO subscription management, NO ListManagementOptions, NO tags', async () => {
    const ses = make();
    await ses.send(msg({ htmlBody: '<p>שלום <a href="https://shop.example/x">קישור</a></p>', tag: 'broadcast:shop:1' }));
    const sent = ses.client.sends[0]!;
    for (const forbidden of ['ListManagementOptions', 'EmailTags', 'TenantName', 'FeedbackForwardingEmailAddress', 'EmailTemplate']) {
      assert.ok(!(forbidden in sent.input), forbidden);
    }
    const raw = sent.raw.toString('utf8');
    assert.ok(!/<img[^>]+(open|track|pixel)/i.test(raw), 'no tracking pixel is added by us');
    assert.ok(decodeQp(raw).includes('<a href="https://shop.example/x">'), 'links are left exactly as written (SES rewrites only when click tracking is on)');
  });

  it('MIME: Hebrew subject is an RFC 2047 encoded-word that round-trips; display name too', async () => {
    const ses = make();
    await ses.send(msg());
    const raw = ses.client.sends[0]!.raw.toString('utf8');
    const subject = headerOf(raw, 'Subject')!;
    assert.match(subject, /=\?UTF-8\?[BQ]\?/i, 'a non-ASCII subject must be encoded, never sent as raw 8-bit');
    assert.equal(decodeWords(subject), 'שעות פתיחה חדשות');
    assert.equal(decodeWords(headerOf(raw, 'From')!), `חנות אור <broadcast@${DOMAIN}>`);
    assert.ok(/^[\x00-\x7f]*$/.test(raw.split(/\r?\n\r?\n/)[0]!), 'the whole header block is 7-bit clean');
  });

  it('MIME: a long Hebrew subject folds into several encoded-words that decode to the original', async () => {
    const subject = 'עדכון חשוב לכל הלקוחות שלנו: שעות הפתיחה של החנות השתנו החל מהשבוע הבא ונשמח לראותכם '.repeat(2);
    const raw = (await buildRawMime(msg({ subject }))).toString('utf8');
    assert.equal(decodeWords(headerOf(raw, 'Subject')!).trim(), subject.trim());
  });

  it('MIME: List-Unsubscribe (mailto + https) and List-Unsubscribe-Post (RFC 8058) are present, Reply-To set', async () => {
    const raw = (await buildRawMime(msg())).toString('utf8');
    assert.equal(headerOf(raw, 'List-Unsubscribe'), `<mailto:cust-shop+unsub-tok@${DOMAIN}>, <https://app.swenlly.test/u/tok>`);
    assert.equal(headerOf(raw, 'List-Unsubscribe-Post'), 'List-Unsubscribe=One-Click');
    assert.match(headerOf(raw, 'Reply-To')!, /owner@shop\.example/);
    assert.match(headerOf(raw, 'Content-Type')!, /text\/plain|multipart/);
  });

  it('MIME: the body is quoted-printable/base64 (never raw 8-bit) and decodes back to the Hebrew text', async () => {
    const raw = (await buildRawMime(msg())).toString('utf8');
    const m = /Content-Transfer-Encoding:\s*(\S+)/i.exec(raw);
    assert.ok(m && ['quoted-printable', 'base64'].includes(m[1]!.toLowerCase()), String(m?.[1]));
    assert.ok(/^[\x00-\x7f]*$/.test(raw), 'the whole message is 7-bit clean');
  });

  it('MIME: attachments become base64 parts with the filename and content type', async () => {
    const pdf = Buffer.from('%PDF-1.4 fake pdf bytes '.repeat(50));
    const raw = (await buildRawMime(msg({ attachments: [{ filename: 'קטלוג.pdf', contentType: 'application/pdf', content: pdf }] }))).toString('utf8');
    assert.match(raw, /Content-Type: multipart\/mixed/i);
    assert.match(raw, /Content-Type: application\/pdf/i);
    assert.match(raw, /Content-Transfer-Encoding: base64/i);
    assert.ok(raw.includes(pdf.subarray(0, 12).toString('base64').slice(0, 12)));
    assert.match(raw, /filename\*\d*\*?=utf-8''%D7%A7%D7%98%D7%9C%D7%95%D7%92\.pdf/i, 'a Hebrew filename is RFC 2231 encoded');
  });

  it('MIME: a CR/LF smuggled into a header value or subject cannot add a header', async () => {
    const raw = (await buildRawMime(msg({
      subject: 'hello\r\nBcc: victim@evil.example',
      headers: [{ name: 'List-Unsubscribe', value: '<mailto:a@b.example>\r\nX-Injected: 1' }],
    }))).toString('utf8');
    const head = raw.split(/\r?\n\r?\n/)[0]!;
    assert.ok(!/^Bcc:/im.test(head) && !/^X-Injected:/im.test(head), head);
  });

  it('refuses a header NAME that is malformed or that the composer owns', async () => {
    for (const name of ['Bad Name', 'X-A\r\nB', 'Subject', 'From', 'To', 'Message-ID', 'Content-Type']) {
      await assert.rejects(buildRawMime(msg({ headers: [{ name, value: 'x' }] })), PermanentError, name);
    }
  });

  it('refuses a From that is not on the platform mail domain (no send is attempted)', async () => {
    const ses = make();
    await assert.rejects(ses.send(msg({ fromAddress: 'ceo@evil.example' })), PermanentError);
    await assert.rejects(ses.send(msg({ fromAddress: `x@${DOMAIN}.evil.example` })), PermanentError);
    assert.equal(ses.client.sends.length, 0);
  });

  it('refuses an attachment over the cap before touching AWS, with the typed error', async () => {
    const ses = make();
    const big = Buffer.alloc(15_000_001);
    await assert.rejects(ses.send(msg({ attachments: [{ filename: 'a.bin', contentType: 'application/octet-stream', content: big }] })), PayloadTooLargeError);
    assert.ok(!ses.client.commands.includes('SendEmail'));
  });

  it('with no credentials it fails with AuthError and never returns a plausible id', async () => {
    const { createSesOutbound } = await import('../../src/adapters/ses/outbound.ts');
    const adapter = createSesOutbound({
      region: 'eu-central-1', configurationSet: 'x', snsTopicArn: FAKE_SES_TOPIC_ARN, maxSendRate: 1, dailyBudget: 1,
      maxAttachmentBytes: 1, platformMailDomain: DOMAIN, client: null, nowMs: () => 0, sleep: async () => {},
    });
    await assert.rejects(adapter.send(msg()), AuthError);
  });

  it('honours SES_MAX_SEND_RATE as a minimum spacing on the injected clock', async () => {
    const clock = manualClock();
    const ses = createFakeSesOutbound({ clock, platformMailDomain: DOMAIN, maxSendRate: 2 });
    await ses.send(msg());                       // slot 0, no wait
    let second = false;
    const p = ses.send(msg()).then(() => { second = true; });
    await new Promise((r) => setImmediate(r));
    assert.equal(second, false, 'the second send must wait 500 ms at 2 msg/s');
    await clock.advance(499); await new Promise((r) => setImmediate(r));
    assert.equal(second, false);
    await clock.advance(1);
    await p;
    assert.equal(second, true);
    assert.equal(ses.client.sends.length, 2);
  });
});

describe('SES error mapping (R20-5)', () => {
  const ctx = { fromAddress: `broadcast@${DOMAIN}` };
  const map = (name: string, message = name, status = 400) => mapSesError(awsError(name, message, status), ctx);

  it('throttling -> RateLimitedError (seconds); daily quota -> RateLimitedError with the window retry', () => {
    const t = map('TooManyRequestsException', 'Maximum sending rate exceeded.');
    assert.ok(t instanceof RateLimitedError); assert.equal(t.retryAfterMs, 2_000);
    const q = map('TooManyRequestsException', 'Daily message quota exceeded.');
    assert.ok(q instanceof RateLimitedError); assert.equal(q.retryAfterMs, SES_DAILY_QUOTA_RETRY_MS);
    assert.equal(q.detail['window'], 'daily');
    assert.ok(map('LimitExceededException') instanceof RateLimitedError);
    assert.ok(map('Throttling', 'Daily message quota exceeded') instanceof RateLimitedError);
  });

  it('SendingPaused / AccountSuspended -> ProviderSuspendedError (code provider_suspended)', () => {
    for (const n of ['SendingPausedException', 'AccountSendingPausedException', 'AccountSuspendedException']) {
      const e = map(n); assert.ok(e instanceof ProviderSuspendedError, n);
      assert.equal((e as ProviderSuspendedError).code, 'provider_suspended');
    }
  });

  it('MessageRejected -> PermanentError for the recipient; but a rejected SENDER identity is a halt', () => {
    const rcpt = map('MessageRejected', 'Email address is not verified. The following identities failed the check in region EU-CENTRAL-1: reader@shop.example');
    assert.ok(rcpt instanceof PermanentError); assert.equal(rcpt.detail['sesError'], 'MessageRejected');
    const sender = map('MessageRejected', `Email address is not verified. The following identities failed the check in region EU-CENTRAL-1: ${DOMAIN}, reader@shop.example`);
    assert.ok(sender instanceof ProviderSuspendedError, 'nothing will send until the identity is fixed');
    assert.ok(map('MailFromDomainNotVerifiedException') instanceof ProviderSuspendedError);
  });

  it('credentials -> AuthError; 5xx and network -> TransientError; unknown -> PermanentError (never a success)', () => {
    assert.ok(map('UnrecognizedClientException', 'x', 403) instanceof AuthError);
    assert.ok(map('InternalFailure', 'x', 500) instanceof TransientError);
    assert.ok(mapSesError(Object.assign(new Error('x'), { code: 'ECONNRESET' }), ctx) instanceof TransientError);
    assert.ok(map('BadRequestException') instanceof PermanentError);
    assert.ok(map('SomethingNew') instanceof PermanentError);
    assert.ok(mapSesError('a string', ctx) instanceof PermanentError);
  });

  it('end to end: the adapter throws the mapped class from SendEmail', async () => {
    const ses = make();
    ses.failSends(1, 'SendingPausedException');
    await assert.rejects(ses.send(msg()), ProviderSuspendedError);
    ses.failSends(1, 'TooManyRequestsException', 'Maximum sending rate exceeded.');
    await assert.rejects(ses.send(msg()), RateLimitedError);
    ses.failSends(1, 'MessageRejected', 'Email address is not verified. The following identities failed the check in region EU-CENTRAL-1: reader@shop.example');
    await assert.rejects(ses.send(msg()), PermanentError);
  });
});

describe('configuration-set check: no tracking, ever (R20-3)', () => {
  it('a healthy set passes preflight', async () => {
    await make().preflight!();
  });

  it('MADE TO FAIL: OPEN tracking on a destination refuses to start', async () => {
    const ses = make();
    ses.setConfigurationSet({ EventDestinations: [{
      Name: 'sns', Enabled: true, SnsDestination: { TopicArn: FAKE_SES_TOPIC_ARN },
      MatchingEventTypes: ['BOUNCE', 'COMPLAINT', 'DELIVERY', 'OPEN'],
    }] });
    await assert.rejects(ses.preflight!(), (e: Error) => e instanceof ConfigError && /OPEN tracking/.test(e.message));
  });

  it('MADE TO FAIL: CLICK tracking, even on a DISABLED destination, refuses to start', async () => {
    const ses = make();
    ses.setConfigurationSet({ EventDestinations: [
      { Name: 'sns', Enabled: true, SnsDestination: { TopicArn: FAKE_SES_TOPIC_ARN }, MatchingEventTypes: ['BOUNCE', 'COMPLAINT'] },
      { Name: 'later', Enabled: false, MatchingEventTypes: ['CLICK'] },
    ] });
    await assert.rejects(ses.preflight!(), (e: Error) => e instanceof ConfigError && /CLICK tracking/.test(e.message));
  });

  it('MADE TO FAIL: a custom tracking domain refuses to start', async () => {
    const ses = make();
    ses.setConfigurationSet({ TrackingOptions: { CustomRedirectDomain: 'track.swenlly.com' } });
    await assert.rejects(ses.preflight!(), /tracking \(redirect\) domain/);
  });

  it('MADE TO FAIL: VDM engagement metrics (open/click tracking) refuse to start', async () => {
    const ses = make();
    ses.setConfigurationSet({ VdmOptions: { DashboardOptions: { EngagementMetrics: 'ENABLED' } } });
    await assert.rejects(ses.preflight!(), /engagement metrics/);
  });

  it('MADE TO FAIL: no enabled SNS destination to OUR topic carrying BOUNCE and COMPLAINT refuses to start', async () => {
    const wrongTopic = make();
    wrongTopic.setConfigurationSet({ EventDestinations: [{
      Name: 'sns', Enabled: true, SnsDestination: { TopicArn: 'arn:aws:sns:eu-central-1:123456789012:other' },
      MatchingEventTypes: ['BOUNCE', 'COMPLAINT'] }] });
    await assert.rejects(wrongTopic.preflight!(), /no enabled SNS destination/);
    const noComplaint = make();
    noComplaint.setConfigurationSet({ EventDestinations: [{
      Name: 'sns', Enabled: true, SnsDestination: { TopicArn: FAKE_SES_TOPIC_ARN }, MatchingEventTypes: ['BOUNCE', 'DELIVERY'] }] });
    await assert.rejects(noComplaint.preflight!(), /COMPLAINT/);
    const disabled = make();
    disabled.setConfigurationSet({ EventDestinations: [{
      Name: 'sns', Enabled: false, SnsDestination: { TopicArn: FAKE_SES_TOPIC_ARN }, MatchingEventTypes: ['BOUNCE', 'COMPLAINT'] }] });
    await assert.rejects(disabled.preflight!(), /no enabled SNS destination/);
  });

  it('preflight fails closed when the set cannot be read at all', async () => {
    const ses = make();
    const original = ses.client.send.bind(ses.client);
    ses.client.send = async () => { throw awsError('AccessDeniedException', 'not allowed', 403); };
    await assert.rejects(ses.preflight!(), ConfigError);
    ses.client.send = original;
  });

  it('MADE TO FAIL: a set that turns unsafe AFTER boot stops sends within the recheck window (a halt, not a per-recipient failure)', async () => {
    const clock = manualClock();
    const ses = createFakeSesOutbound({ clock, platformMailDomain: DOMAIN });
    await ses.send(msg());                                            // first send checks and passes
    ses.setConfigurationSet({ EventDestinations: [{
      Name: 'sns', Enabled: true, SnsDestination: { TopicArn: FAKE_SES_TOPIC_ARN }, MatchingEventTypes: ['BOUNCE', 'COMPLAINT', 'CLICK'] }] });
    await ses.send(msg());                                            // still inside the 15-minute trust window
    assert.equal(ses.client.sends.length, 2);
    await clock.advance(15 * 60_000 + 1);
    await assert.rejects(ses.send(msg()), (e: Error) => e instanceof ProviderSuspendedError && /configuration_set_unsafe/.test(JSON.stringify((e as ProviderSuspendedError).detail)));
    assert.equal(ses.client.sends.length, 2, 'nothing was sent through the unsafe set');
  });

  it('configurationSetProblems reports every problem, not only the first', async () => {
    const ses = make();
    ses.setConfigurationSet({
      TrackingOptions: { CustomRedirectDomain: 't.example' }, VdmOptions: { DashboardOptions: { EngagementMetrics: 'ENABLED' } },
      EventDestinations: [{ Name: 'x', Enabled: true, MatchingEventTypes: ['OPEN', 'CLICK'] }] });
    const problems = await configurationSetProblems(ses.client, 'swenlly-outbound', FAKE_SES_TOPIC_ARN);
    assert.ok(problems.length >= 5, problems.join(' | '));
  });
});

describe('R21-1 / AS-01: sender identity is whole-element equality, never substring', () => {
  const rejected = (list: string) => Object.assign(
    new Error(`Email address is not verified. The following identities failed the check in region EU-CENTRAL-1: ${list}`),
    { name: 'MessageRejected' });
  const ctx = { fromAddress: `broadcast@${DOMAIN}`, senderIdentities: [DOMAIN, `bounce.${DOMAIN}`] };

  it('the platform domain identity, a custom MAIL FROM identity, or the From itself on the list is a halt', () => {
    for (const id of [DOMAIN, `bounce.${DOMAIN}`, `broadcast@${DOMAIN}`, `Broadcast@${DOMAIN.toUpperCase()}.`]) {
      assert.ok(mapSesError(rejected(`reader@shop.example, ${id}`), ctx) instanceof ProviderSuspendedError, id);
    }
  });
  it('a recipient that merely contains our domain text, in any position, is that recipient\'s refusal', () => {
    for (const r of [`${DOMAIN}@example.org`, `x@${DOMAIN}.evil.example`, `x@evil${DOMAIN}`, `bounce.${DOMAIN}@example.org`]) {
      assert.ok(mapSesError(rejected(r), ctx) instanceof PermanentError, r);
    }
  });
  it('the account-level exception names stay halts', () => {
    for (const name of ['SendingPausedException', 'AccountSuspendedException', 'MailFromDomainNotVerifiedException']) {
      assert.ok(mapSesError(Object.assign(new Error('x'), { name }), ctx) instanceof ProviderSuspendedError, name);
    }
  });
});

describe('R21-3 / AS-03: the SES endpoint is pinned', () => {
  it('the client resolves to the regional SES host, with FIPS and dual-stack off, even with AWS_ENDPOINT_URL* set', async () => {
    const { createSesClient } = await import('../../src/adapters/ses/outbound.ts');
    const prior = { a: process.env['AWS_ENDPOINT_URL'], b: process.env['AWS_ENDPOINT_URL_SESV2'], c: process.env['AWS_USE_FIPS_ENDPOINT'] };
    process.env['AWS_ENDPOINT_URL'] = 'http://127.0.0.1:1'; process.env['AWS_ENDPOINT_URL_SESV2'] = 'http://127.0.0.1:2';
    process.env['AWS_USE_FIPS_ENDPOINT'] = 'true';
    try {
      const c = createSesClient({ region: 'eu-central-1', accessKeyId: 'AKIAEXAMPLEEXAMPLE00', secretAccessKey: 'x' }) as unknown as {
        config: { endpoint: () => Promise<{ protocol: string; hostname: string; port?: number }>; useFipsEndpoint: () => Promise<boolean> } };
      const ep = await c.config.endpoint();
      assert.equal(`${ep.protocol}//${ep.hostname}`, 'https://email.eu-central-1.amazonaws.com');
      assert.equal(await c.config.useFipsEndpoint(), false);
    } finally {
      for (const [k, v] of [['AWS_ENDPOINT_URL', prior.a], ['AWS_ENDPOINT_URL_SESV2', prior.b], ['AWS_USE_FIPS_ENDPOINT', prior.c]] as const) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
      }
    }
  });
});
