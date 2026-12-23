/**
 * apps/api/src/adapters/fakes/fakeInbound.ts — the deterministic inbound provider.
 *
 * A note on what is faked and what is NOT, because it is the difference between a test that
 * proves something and a test that proves nothing:
 *
 *   - What Mailgun DOES is POST a multipart payload. That is what this fake models: it BUILDS
 *     payloads, applying the scenario's mutations (unsigned, corrupt signature, stale timestamp,
 *     replayed token, auth field absent, an attacker's forged `Authentication-Results` header).
 *   - What WE do is verify and parse that payload. That is our own security-critical code, so
 *     `verifySignature` and `parse` here delegate to the REAL Mailgun adapter. Substituting a
 *     mock for our own signature check would make AC-I3 pass against nothing.
 *
 * So the fake differs from the real adapter in exactly one behaviour — `ensureRoute`, the only
 * networked method — plus the payload-generation helper the tests drive it with.
 */
import type {
  InboundMailPort, InboundMessage, RawRequest, RouteHandle, RouteSpec, SignatureResult, Verdict,
} from '../../ports/types.ts';
import { createMailgunInbound, signMailgun } from '../mailgun/inbound.ts';
import { type ProviderScenario, baseScenario, rngId, seededRng, type Rng } from './scenarios.ts';
import type { Clock } from '../../lib/clock.ts';

export type InboundSpec = {
  /** the full `cust-<slug>+intent@domain` address */
  to: string;
  from: string;
  subject?: string;
  body?: string;
  strippedText?: string;
  messageId?: string;
  headers?: [string, string][];
  attachments?: { filename: string; contentType: string; content: Buffer }[];
  /** Override the scenario for this one message. */
  scenario?: ProviderScenario;
};

export type FakeInboundMail = InboundMailPort & {
  /** Build the signed multipart RawRequest the provider would POST for this message. */
  buildRequest: (spec: InboundSpec) => RawRequest;
  routes: RouteHandle[];
  scenario: ProviderScenario;
};

const AUTH_METHODS = (spf: Verdict, dkim: Verdict, dmarc: Verdict, domain: string): string =>
  `spf=${spf} smtp.mailfrom=${domain}; dkim=${dkim} header.d=${domain}; dmarc=${dmarc} header.from=${domain}`;

function multipartBody(boundary: string, fields: [string, string][], files: InboundSpec['attachments'] = []): Buffer {
  const chunks: Buffer[] = [];
  for (const [name, value] of fields) {
    chunks.push(Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n`, 'utf8'));
    chunks.push(Buffer.from(value, 'utf8'));
    chunks.push(Buffer.from('\r\n', 'utf8'));
  }
  for (const [i, file] of (files ?? []).entries()) {
    chunks.push(Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="attachment-${i + 1}"; filename="${file.filename}"\r\n` +
      `Content-Type: ${file.contentType}\r\n\r\n`, 'utf8'));
    chunks.push(file.content);
    chunks.push(Buffer.from('\r\n', 'utf8'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'));
  return Buffer.concat(chunks);
}

export function createFakeInbound(options: {
  signingKey: string;
  authservId: string;
  maxSkewSeconds: number;
  clock: Clock;
  scenario?: ProviderScenario;
  seed?: string;
}): FakeInboundMail {
  const scenario = options.scenario ?? baseScenario('fake');
  const rng: Rng = seededRng(options.seed ?? scenario.name);
  const real = createMailgunInbound({
    signingKey: options.signingKey,
    authservId: options.authservId,
    maxSkewSeconds: options.maxSkewSeconds,
    apiKey: null,
  });
  const routes: RouteHandle[] = [];

  function buildRequest(spec: InboundSpec): RawRequest {
    const s = spec.scenario ?? scenario;
    const inbound = s.inbound;
    const fromDomain = spec.from.slice(spec.from.lastIndexOf('@') + 1).toLowerCase();

    const nowSeconds = Math.floor(options.clock.epochMs() / 1000);
    const timestamp = String(nowSeconds + inbound.timestampSkewSeconds);
    const token = inbound.fixedToken ?? rngId(rng, 'tok');

    // Headers, TOP-FIRST — the order a real MTA hands them over, and the order §6.2's
    // "take the topmost" rule depends on.
    const headers: [string, string][] = [];
    if (inbound.authMode === 'header' || inbound.authMode === 'both') {
      headers.push(['Authentication-Results',
        `${options.authservId}; ${AUTH_METHODS(inbound.spf, inbound.dkim, inbound.dmarc, fromDomain)}`]);
      if (inbound.duplicateOwnAuthHeader) {
        headers.push(['Authentication-Results',
          `${options.authservId}; ${AUTH_METHODS('fail', 'fail', 'fail', fromDomain)}`]);
      }
    }
    if (inbound.injectForeignAuthHeader) {
      // The attack: written by the sender, claiming a foreign authserv-id, asserting a pass for
      // the domain they are impersonating. §6.2 must ignore it entirely.
      headers.push(['Authentication-Results',
        `spoofed-relay.attacker.example; ${AUTH_METHODS('pass', 'pass', 'pass', fromDomain)}`]);
    }
    headers.push(['From', spec.from], ['To', spec.to], ['Subject', spec.subject ?? '']);
    for (const h of spec.headers ?? []) headers.push(h);

    const fields: [string, string][] = [
      ['recipient', spec.to],
      ['sender', spec.from],
      ['from', spec.from],
      ['subject', spec.subject ?? ''],
      ['body-plain', spec.body ?? ''],
      ['stripped-text', spec.strippedText ?? spec.body ?? ''],
      ['message-headers', JSON.stringify(headers)],
      ['Message-Id', spec.messageId ?? rngId(rng, 'msg')],
      ['timestamp', timestamp],
      ['token', token],
    ];

    if (inbound.authMode === 'field' || inbound.authMode === 'both') {
      fields.push(['authentication-results',
        `${options.authservId}; ${AUTH_METHODS(inbound.spf, inbound.dkim, inbound.dmarc, fromDomain)}`]);
    }

    if (inbound.signature !== 'missing') {
      let signature = signMailgun(options.signingKey, timestamp, token);
      if (inbound.signature === 'corrupt') {
        // Flip the last nibble: same length, valid hex, wrong value — the case a naive
        // length-only check would wave through.
        const last = signature.slice(-1);
        signature = signature.slice(0, -1) + (last === '0' ? '1' : '0');
      }
      fields.push(['signature', signature]);
    }

    const boundary = `----swenllyfake${rngId(rng, '')}`;
    return {
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      rawBody: multipartBody(boundary, fields, spec.attachments),
      contentType: `multipart/form-data; boundary=${boundary}`,
    };
  }

  return {
    // Deliberately 'mailgun', not 'fake-inbound': this object PRODUCES Mailgun-shaped payloads and
    // reads them with Mailgun's own verifier and parser, so `inbound_messages.provider` and the
    // idempotency key it participates in must say what the payload actually is. A test that wants
    // to know it is holding the fake looks at the object, not at a string in a database column.
    provider: 'mailgun',
    verifySignature: (req: RawRequest, opts?: { nowMs?: number }): SignatureResult =>
      real.verifySignature(req, { nowMs: opts?.nowMs ?? options.clock.epochMs() }),
    parse: (req: RawRequest): InboundMessage => real.parse(req),
    // The fake posts the PARSED form, whose `auth` is the scenario's to choose. The live adapter
    // refuses a `pass` from that form; `AC-I2.verified-sender.test.ts` drives the live one.
    receive: async (req: RawRequest): Promise<InboundMessage> => real.parse(req),
    ensureRoute: async (spec: RouteSpec): Promise<RouteHandle> => {
      const handle = { id: rngId(rng, 'route'), pattern: spec.pattern };
      routes.push(handle);
      return handle;
    },
    buildRequest,
    routes,
    scenario,
  };
}
