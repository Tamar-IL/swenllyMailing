/**
 * apps/api/src/adapters/mailgun/inbound.ts — the real Mailgun inbound adapter.
 *
 * Two of its three methods are PURE and are exercised for real by the test suite:
 *   - `verifySignature` is HMAC-SHA256 over `timestamp + token`, compared with
 *     `crypto.timingSafeEqual`. No network, no credentials beyond the signing key the test
 *     supplies, so AC-I3 is closed against this code and not against a mock of it.
 *   - `parse` is bytes -> `InboundMessage`, including the §6.2 auth-results rule.
 *
 * The third, `ensureRoute`, is the only networked method. There are no credentials in this
 * environment, so it is written against the documented Routes API shape and left honest: it
 * performs the real call and maps real errors. It is NOT exercised here and it does NOT fake a
 * success — a missing API key throws `AuthError` rather than pretending a route exists.
 *
 * UNVERIFIED against a live payload (architecture §10.1): the exact multipart field names, and
 * the structured auth-results field. The names below are the documented ones from
 * `research/05 §1`; Phase 9 re-records them.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import type {
  Header, InboundMailPort, InboundMessage, RawRequest, RouteHandle, RouteSpec, SignatureResult,
} from '../../ports/types.ts';
import { boundaryOf, parseMultipart, parseUrlEncoded, type MultipartBody } from '../../lib/multipart.ts';
import { readAuthResults } from './authResults.ts';
import { parseAddress } from '../../lib/emailAddress.ts';
import { AuthError, PermanentError, TransientError } from '../../lib/errors.ts';

export type MailgunInboundConfig = {
  signingKey: string | null;
  authservId: string;
  maxSkewSeconds: number;
  apiKey?: string | null;
  /** Region base URL; `config.ts` is the only place it is validated (host allowlist). */
  apiBaseUrl?: string;
};

/** Decode the body once. Kept separate so `verifySignature` and `parse` see identical bytes. */
export function decodeBody(req: RawRequest): MultipartBody {
  const boundary = boundaryOf(req.contentType);
  if (boundary) return parseMultipart(req.rawBody, boundary);
  if (req.contentType && /^application\/x-www-form-urlencoded\b/i.test(req.contentType)) {
    return parseUrlEncoded(req.rawBody);
  }
  throw new PermanentError('mailgun', 'unsupported inbound content type');
}

/** Mailgun's `message-headers` field: a JSON array of `[name, value]` pairs, top-first. */
export function parseMessageHeaders(raw: string | undefined): Header[] {
  if (!raw || raw.trim() === '') return [];
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return []; }
  if (!Array.isArray(parsed)) return [];
  const out: Header[] = [];
  for (const entry of parsed) {
    if (Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'string') {
      out.push({ name: entry[0], value: entry[1] });
    }
  }
  return out;
}

export function createMailgunInbound(config: MailgunInboundConfig): InboundMailPort {
  const apiBaseUrl = config.apiBaseUrl ?? 'https://api.mailgun.net/v3';

  function verifySignature(req: RawRequest, opts: { nowMs?: number } = {}): SignatureResult {
    if (!config.signingKey) return { ok: false, reason: 'not_configured' };

    let body: MultipartBody;
    try { body = decodeBody(req); } catch { return { ok: false, reason: 'malformed' }; }

    const timestamp = body.fields.get('timestamp');
    const token = body.fields.get('token');
    const signature = body.fields.get('signature');
    if (!timestamp || !token || !signature) return { ok: false, reason: 'missing_fields' };

    // §6.1 step 4 — freshness first: a stale triple is rejected even if it verifies, which is
    // what bounds the replay window the nonce store then closes.
    const ts = Number(timestamp);
    if (!Number.isFinite(ts)) return { ok: false, reason: 'malformed' };
    const nowSeconds = Math.floor((opts.nowMs ?? Date.now()) / 1000);
    if (Math.abs(nowSeconds - ts) > config.maxSkewSeconds) return { ok: false, reason: 'stale' };

    if (!/^[0-9a-f]+$/i.test(signature) || signature.length % 2 !== 0) return { ok: false, reason: 'malformed' };

    const expected = createHmac('sha256', config.signingKey).update(`${timestamp}${token}`).digest();
    const given = Buffer.from(signature, 'hex');
    // timingSafeEqual throws on a length mismatch, so the length is compared first — a
    // wrong-length signature is a mismatch, not a 500.
    if (given.length !== expected.length) return { ok: false, reason: 'mismatch' };
    return timingSafeEqual(given, expected) ? { ok: true } : { ok: false, reason: 'mismatch' };
  }

  function parse(req: RawRequest): InboundMessage {
    const body = decodeBody(req);
    const f = (name: string): string => body.fields.get(name) ?? '';

    const headers = parseMessageHeaders(body.fields.get('message-headers'));
    const auth = readAuthResults(body.fields, headers, config.authservId);

    // `from` is the RFC 5322 From; `sender` is the envelope. The auth gate is about the From,
    // because that is the identity the recipient sees (research/03 §2).
    const from = parseAddress(f('from') || f('sender'));

    const timestamp = Number(f('timestamp'));
    const receivedAt = Number.isFinite(timestamp) && timestamp > 0 ? new Date(timestamp * 1000) : new Date(0);

    const attachments = body.files.map((file) => ({
      filename: file.filename,
      contentType: file.contentType,
      sizeBytes: file.content.length,
      content: file.content,
    }));

    return {
      providerMessageId: f('Message-Id') || f('message-id') || f('token'),
      nonce: body.fields.get('token') ?? null,
      recipient: f('recipient').trim().toLowerCase(),
      from: from?.address ?? '',
      fromDomain: from?.domain ?? null,
      fromDisplayName: from?.displayName ?? null,
      subject: f('subject'),
      textBody: f('body-plain'),
      strippedText: f('stripped-text') || f('body-plain'),
      headers,
      attachments,
      auth,
      receivedAt,
      sizeBytes: req.rawBody.length,
    };
  }

  async function ensureRoute(spec: RouteSpec): Promise<RouteHandle> {
    if (!config.apiKey) throw new AuthError('mailgun', 'MAILGUN_API_KEY is not configured; cannot provision a route');
    const auth = Buffer.from(`api:${config.apiKey}`).toString('base64');
    const form = new URLSearchParams({
      priority: '0',
      description: spec.description ?? 'swenlly inbound',
      expression: spec.pattern,
      action: `forward("${spec.forwardUrl}")`,
    });
    // A second action, `stop()`, keeps a later catch-all route from double-delivering.
    form.append('action', 'stop()');

    let res: Response;
    try {
      res = await fetch(`${apiBaseUrl}/routes`, {
        method: 'POST',
        headers: { authorization: `Basic ${auth}`, 'content-type': 'application/x-www-form-urlencoded' },
        body: form,
      });
    } catch (cause) {
      throw new TransientError('mailgun', `routes request failed: ${String(cause)}`);
    }

    if (res.status === 401 || res.status === 403) throw new AuthError('mailgun', 'routes API rejected our credentials');
    if (res.status >= 500) throw new TransientError('mailgun', `routes API returned ${res.status}`);
    if (!res.ok) throw new PermanentError('mailgun', `routes API returned ${res.status}`);

    const json = (await res.json()) as { route?: { id?: string; expression?: string } };
    const id = json.route?.id;
    if (!id) throw new PermanentError('mailgun', 'routes API returned no route id');
    return { id, pattern: json.route?.expression ?? spec.pattern };
  }

  return { provider: 'mailgun', verifySignature, parse, ensureRoute };
}

/** Sign a payload the way Mailgun does. Used by the fake provider and by the contract fixtures. */
export function signMailgun(signingKey: string, timestamp: string, token: string): string {
  return createHmac('sha256', signingKey).update(`${timestamp}${token}`).digest('hex');
}
