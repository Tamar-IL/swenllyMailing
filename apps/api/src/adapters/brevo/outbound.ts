/**
 * apps/api/src/adapters/brevo/outbound.ts — the real Brevo (Sendinblue) outbound adapter.
 *
 * NOT EXERCISED IN THIS ENVIRONMENT. There are no credentials and outbound HTTPS to Brevo is not
 * available, so this adapter is written against the documented v3 API shape (`research/05 §4`)
 * and is deliberately thin. It does not fake a success anywhere: with no API key it throws
 * `AuthError` on the first call rather than returning a plausible message id.
 *
 * UNVERIFIED (architecture §10.1, retired in Phase 9): the real attachment size cap, the exact
 * webhook event names, and whether `messageId` comes back in the shape read below. Every one of
 * those is a golden fixture marked `unverified: true` in
 * `apps/api/test/fixtures/providers/manifest.json`.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import type {
  DeliveryEvent, DeliveryEventType, OutboundMailPort, OutboundMessage, RawRequest, SignatureResult,
} from '../../ports/types.ts';
import {
  AuthError, PayloadTooLargeError, PermanentError, RateLimitedError, TransientError,
} from '../../lib/errors.ts';

export type BrevoConfig = {
  apiKey: string | null;
  webhookToken: string | null;
  baseUrl?: string;
  /** A6: the lane threshold is config, reconciled against this at live bring-up. */
  maxAttachmentBytes: number;
  dailyBudget: number;
};

/** Brevo's event names -> our closed set. An unknown event is dropped, never guessed. */
const EVENT_MAP: Record<string, DeliveryEventType> = {
  delivered: 'delivered',
  hard_bounce: 'hard_bounce',
  soft_bounce: 'soft_bounce',
  spam: 'complaint',
  complaint: 'complaint',
  blocked: 'blocked',
  deferred: 'deferred',
  unsubscribed: 'unsubscribed',
  invalid_email: 'hard_bounce',
  error: 'blocked',
};

export function createBrevoOutbound(config: BrevoConfig): OutboundMailPort {
  const baseUrl = config.baseUrl ?? 'https://api.brevo.com/v3';

  return {
    provider: 'brevo',

    async send(msg: OutboundMessage) {
      if (!config.apiKey) throw new AuthError('brevo', 'BREVO_API_KEY is not configured');

      // Brevo's documented v3 send API has no field for a picture inside the message: an attachment with the same name is
      // not shown in the HTML by every mail program. Refused rather than sent with holes; the send gate says so earlier (L-01).
      if ((msg.inlinePictures ?? []).length > 0) throw new PermanentError('brevo', 'this provider cannot carry inline pictures');

      const attachmentBytes = (msg.attachments ?? []).reduce((n, a) => n + a.content.length, 0);
      // Checked before the request so we raise the typed error the lane selector branches on,
      // rather than discovering it as an opaque 413 mid-broadcast.
      if (attachmentBytes > config.maxAttachmentBytes) {
        throw new PayloadTooLargeError('brevo', config.maxAttachmentBytes, { attachmentBytes });
      }

      const payload = {
        sender: { name: msg.fromName, email: msg.fromAddress },
        to: [{ email: msg.to }],
        replyTo: { email: msg.replyTo },
        subject: msg.subject,
        textContent: msg.textBody,
        ...(msg.htmlBody ? { htmlContent: msg.htmlBody } : {}),
        ...(msg.headers && msg.headers.length > 0
          ? { headers: Object.fromEntries(msg.headers.map((h) => [h.name, h.value])) }
          : {}),
        ...(msg.attachments && msg.attachments.length > 0
          ? { attachment: msg.attachments.map((a) => ({ name: a.filename, content: a.content.toString('base64') })) }
          : {}),
        ...(msg.tag ? { tags: [msg.tag] } : {}),
      };

      let res: Response;
      try {
        res = await fetch(`${baseUrl}/smtp/email`, {
          method: 'POST',
          headers: { 'api-key': config.apiKey, 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify(payload),
        });
      } catch (cause) {
        throw new TransientError('brevo', `send request failed: ${String(cause)}`);
      }

      if (res.status === 401 || res.status === 403) throw new AuthError('brevo', 'BREVO_API_KEY was rejected');
      if (res.status === 413) throw new PayloadTooLargeError('brevo', config.maxAttachmentBytes);
      if (res.status === 429) {
        const retryAfter = Number(res.headers.get('retry-after') ?? '60');
        throw new RateLimitedError('brevo', (Number.isFinite(retryAfter) ? retryAfter : 60) * 1000);
      }
      if (res.status >= 500) throw new TransientError('brevo', `send returned ${res.status}`);
      if (!res.ok) throw new PermanentError('brevo', `send returned ${res.status}`);

      const json = (await res.json()) as { messageId?: string };
      if (!json.messageId) throw new PermanentError('brevo', 'send returned no messageId');
      return { providerMessageId: json.messageId };
    },

    /**
     * Brevo signs webhooks with a shared token. Compared with `timingSafeEqual` on equal-length
     * buffers, same as the inbound path — a shared secret compared with `===` is a timing oracle.
     */
    async verifyEventSignature(req: RawRequest): Promise<SignatureResult> {
      if (!config.webhookToken) return { ok: false, reason: 'not_configured' };
      const header = req.headers['x-brevo-token'] ?? req.headers['x-sib-token'];
      const given = Array.isArray(header) ? header[0] : header;
      if (!given) return { ok: false, reason: 'missing_fields' };
      const a = Buffer.from(given);
      const b = Buffer.from(config.webhookToken);
      if (a.length !== b.length) return { ok: false, reason: 'mismatch' };
      return timingSafeEqual(a, b) ? { ok: true } : { ok: false, reason: 'mismatch' };
    },

    parseEvent(req: RawRequest): DeliveryEvent[] {
      return parseBrevoEvents(req.rawBody);
    },

    senderCapabilities() {
      return { maxAttachmentBytes: config.maxAttachmentBytes, dailyBudget: config.dailyBudget, inlinePictures: false, quotaWindow: 'calendar_day' as const };
    },
  };
}

/**
 * The webhook wire shape, parsed once and exported.
 *
 * `adapters/fakes/fakeOutbound.ts` imports THIS function rather than modelling the payload a
 * second time. Architecture §3.3's fidelity discipline says the fakes are built to replay the
 * golden fixtures and the real adapters parse the same fixtures; sharing the parser makes that
 * structural instead of aspirational — a fake that accepted a shape the adapter cannot read would
 * be exactly the "wrong model, green tests, broken product" failure §10.1 names as the biggest
 * risk in the plan.
 *
 * UNVERIFIED (Phase 9 retires this): the event names in `EVENT_MAP`, the timestamp field, and
 * whether `message-id` is echoed back. All three are listed in the fixture manifest.
 */
export function parseBrevoEvents(rawBody: Buffer): DeliveryEvent[] {
  let payload: unknown;
  try { payload = JSON.parse(rawBody.toString('utf8')); } catch { return []; }
  const items = Array.isArray(payload) ? payload : [payload];
  const out: DeliveryEvent[] = [];
  for (const raw of items) {
    if (!raw || typeof raw !== 'object') continue;
    const e = raw as Record<string, unknown>;
    const type = EVENT_MAP[String(e['event'] ?? '').toLowerCase()];
    const email = typeof e['email'] === 'string' ? e['email'] : null;
    if (!type || !email) continue;   // unknown shape: dropped, never guessed
    const tsRaw = e['ts_event'] ?? e['ts'] ?? e['date'];
    const occurredAt = typeof tsRaw === 'number' ? new Date(tsRaw * 1000)
      : typeof tsRaw === 'string' ? new Date(tsRaw) : new Date(0);
    out.push({
      providerEventId: String(e['id'] ?? `${email}:${type}:${occurredAt.getTime()}`),
      type, email, occurredAt,
      providerMessageId: typeof e['message-id'] === 'string' ? e['message-id'] : null,
      reason: typeof e['reason'] === 'string' ? e['reason'] : null,
    });
  }
  return out;
}

/**
 * Serialize normalized events back into Brevo's wire shape. Exists so the FAKE can emit a payload
 * the real parser reads — the fake never hands the domain a pre-parsed object, it hands it bytes,
 * which is what the provider does.
 */
export function encodeBrevoEvents(events: readonly DeliveryEvent[]): Buffer {
  const inverse = Object.fromEntries(
    Object.entries(EVENT_MAP).map(([name, type]) => [type, name]),
  ) as Record<DeliveryEventType, string>;
  return Buffer.from(JSON.stringify(events.map((e) => ({
    event: inverse[e.type] ?? e.type,
    email: e.email,
    id: e.providerEventId,
    ts_event: Math.floor(e.occurredAt.getTime() / 1000),
    ...(e.providerMessageId ? { 'message-id': e.providerMessageId } : {}),
    ...(e.reason ? { reason: e.reason } : {}),
  }))), 'utf8');
}

/** Exported for the contract test: how Brevo computes the webhook token comparison material. */
export const brevoTokenDigest = (token: string): string => createHmac('sha256', token).update('brevo').digest('hex');
