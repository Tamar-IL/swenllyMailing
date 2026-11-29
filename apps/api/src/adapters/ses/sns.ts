/**
 * apps/api/src/adapters/ses/sns.ts — verifying and reading Amazon SNS messages that carry SES
 * delivery events (R20-7, `docs/design/19-advisor-ses.md`).
 *
 * NOT EXERCISED AGAINST A LIVE SNS. Everything here is written against the documented message
 * shapes and the documented signing procedure; every golden fixture in
 * `apps/api/test/fixtures/providers/ses/` is hand-built and marked `unverified: true`, and a live
 * capture replaces each one (`docs/30-runbook.md` §2b's go-live list).
 *
 * THE THREAT. An SNS message arrives on a public URL and says "this address complained" or
 * "this address bounced". Believing a forgery suppresses a real subscriber (annoying); believing a
 * forged `SubscriptionConfirmation` makes US fetch a URL the sender chose (an SSRF) and subscribes
 * a stranger's topic to our endpoint. So, in this order and failing closed at each step:
 *
 *   1  the body is JSON with every field the signature covers                 → malformed
 *   2  `TopicArn` is EXACTLY the configured topic (pinned)                    → untrusted_origin
 *   3  `SigningCertURL` is https, no credentials/port, host EXACTLY
 *      `sns.<SES_REGION>.amazonaws.com`, path ends `.pem`                     → untrusted_origin
 *   4  the certificate is fetched (cached, TTL) and the signature over the
 *      canonical string verifies (SignatureVersion 1 = SHA1, 2 = SHA256)      → mismatch
 *   5  only then is anything read, and a `SubscriptionConfirmation` is acted on
 *      only when its `SubscribeURL` host is the same allowlisted SNS host.
 *
 * Step 2 precedes step 4 on purpose: a message for someone else's topic is refused without a
 * network round trip, and a signature that verifies for a topic we did not configure is still not
 * ours. Step 3 precedes the fetch because the cert URL is attacker-chosen input until it has been
 * checked — fetching it first is the whole SSRF.
 *
 * SignatureVersion 1 (SHA1) is accepted because SNS still signs with it unless the topic's
 * `SignatureVersion` attribute is set to 2. The runbook tells the founder to set 2; this verifier
 * does not refuse 1, because refusing it would drop every event from a topic left at the default.
 */
import { X509Certificate, createPublicKey, createVerify, type KeyObject } from 'node:crypto';
import type { DeliveryEvent, DeliveryEventType, SignatureResult } from '../../ports/types.ts';

export { SES_REGIONS, parseSnsTopicArn, snsHost } from '../../lib/aws.ts';
import { snsHost } from '../../lib/aws.ts';

/**
 * https only, host EXACTLY `sns.<region>.amazonaws.com`, no userinfo, no non-default port. A
 * `startsWith`/`endsWith` test on the string is the bug this function exists to avoid
 * (`https://sns.eu-central-1.amazonaws.com.evil.example/`, `…@evil.example/`).
 */
export function isAllowedSnsUrl(raw: unknown, region: string, opts: { pemPath?: boolean } = {}): boolean {
  if (typeof raw !== 'string' || raw.length > 2048) return false;
  let u: URL;
  try { u = new URL(raw); } catch { return false; }
  if (u.protocol !== 'https:') return false;
  if (u.username !== '' || u.password !== '') return false;
  if (u.port !== '' && u.port !== '443') return false;
  if (u.hostname !== snsHost(region)) return false;
  // R21-5 (AS-05): a real SNS certificate URL is a bare path. A query or fragment would make one
  // certificate many cache keys (one unauthenticated AWS fetch per request, and the genuine entry
  // evicted). `?` / `#` are checked on the raw string too because `new URL` normalises a lone
  // trailing `?` or `#` to an empty `search` / `hash`. A SubscribeURL, by contrast, legitimately
  // carries `?Action=ConfirmSubscription&...`, so only the certificate form forbids a query; a
  // fragment is never meaningful to either.
  if (u.hash !== '' || raw.includes('#')) return false;
  if (opts.pemPath && (u.search !== '' || raw.includes('?'))) return false;
  if (opts.pemPath && !u.pathname.endsWith('.pem')) return false;
  return true;
}

/** The normalised form of an ALREADY-ALLOWLISTED URL: what is fetched and what the cache is keyed by. */
export const normalizedSnsUrl = (raw: string): string => new URL(raw).href;

export type SnsMessage = {
  Type: 'Notification' | 'SubscriptionConfirmation' | 'UnsubscribeConfirmation';
  MessageId: string;
  TopicArn: string;
  Message: string;
  Timestamp: string;
  SignatureVersion: '1' | '2';
  Signature: string;
  SigningCertURL: string;
  Subject?: string;
  Token?: string;
  SubscribeURL?: string;
};

const TYPES = new Set(['Notification', 'SubscriptionConfirmation', 'UnsubscribeConfirmation']);

/** Parse the envelope; `null` for anything that is not a complete, correctly-typed SNS message. */
export function parseSnsEnvelope(rawBody: Buffer): SnsMessage | null {
  let j: unknown;
  try { j = JSON.parse(rawBody.toString('utf8')); } catch { return null; }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return null;
  const o = j as Record<string, unknown>;
  const str = (k: string): string | null => (typeof o[k] === 'string' ? (o[k] as string) : null);
  const type = str('Type');
  if (!type || !TYPES.has(type)) return null;
  for (const k of ['MessageId', 'TopicArn', 'Message', 'Timestamp', 'SignatureVersion', 'Signature', 'SigningCertURL']) {
    if (str(k) === null) return null;
  }
  if (str('SignatureVersion') !== '1' && str('SignatureVersion') !== '2') return null;
  if (type !== 'Notification' && (str('Token') === null || str('SubscribeURL') === null)) return null;
  return o as unknown as SnsMessage;
}

/**
 * The canonical string SNS signs: `Key\nValue\n` for each field below, in this order, with
 * `Subject` only when present. The field LISTS are the documented ones; getting an order wrong
 * fails closed (the signature will not verify), never open.
 */
export function stringToSign(m: SnsMessage): string {
  const fields: [string, string | undefined][] = m.Type === 'Notification'
    ? [['Message', m.Message], ['MessageId', m.MessageId], ['Subject', m.Subject], ['Timestamp', m.Timestamp],
       ['TopicArn', m.TopicArn], ['Type', m.Type]]
    : [['Message', m.Message], ['MessageId', m.MessageId], ['SubscribeURL', m.SubscribeURL], ['Timestamp', m.Timestamp],
       ['Token', m.Token], ['TopicArn', m.TopicArn], ['Type', m.Type]];
  return fields.filter(([, v]) => v !== undefined).map(([k, v]) => `${k}\n${v}\n`).join('');
}

export type SnsVerifierOptions = {
  region: string;
  topicArn: string;
  /** Injected clock (milliseconds) — the certificate cache TTL and validity check read it. */
  nowMs: () => number;
  /** Fetch a PEM from an ALREADY-ALLOWLISTED url. Never called with anything else. */
  fetchPem: (url: string) => Promise<string>;
  /** GET an ALREADY-ALLOWLISTED SubscribeURL. */
  confirmSubscription: (url: string) => Promise<void>;
  certCacheTtlMs?: number;
};

export type SnsVerifier = {
  verify(rawBody: Buffer): Promise<SignatureResult>;
  /**
   * After `verify` succeeded: act on a `SubscriptionConfirmation`. `handled: false` means "this is
   * an ordinary message, parse it for events".
   */
  handleControl(rawBody: Buffer): Promise<{ handled: boolean; action?: 'confirmed' | 'ignored' }>;
};

const CERT_CACHE_MAX = 8;

export function createSnsVerifier(opts: SnsVerifierOptions): SnsVerifier {
  const ttl = opts.certCacheTtlMs ?? 3_600_000;
  const cache = new Map<string, { key: KeyObject; at: number }>();

  async function certKey(url: string): Promise<KeyObject | null> {
    const hit = cache.get(url);
    if (hit && opts.nowMs() - hit.at < ttl) return hit.key;
    const pem = await opts.fetchPem(url);   // a throw here is an upstream failure, handled by the caller
    let key: KeyObject;
    try {
      // A real SNS certificate is an X.509 certificate; its validity window is checked against the
      // INJECTED clock. A bare public key (the test fakes) has no window and skips this branch.
      if (pem.includes('BEGIN CERTIFICATE')) {
        const x = new X509Certificate(pem);
        const now = opts.nowMs();
        if (now < Date.parse(x.validFrom) || now > Date.parse(x.validTo)) return null;
        key = x.publicKey;
      } else {
        key = createPublicKey(pem);
      }
    } catch { return null; }
    if (cache.size >= CERT_CACHE_MAX) cache.delete(cache.keys().next().value as string);
    cache.set(url, { key, at: opts.nowMs() });
    return key;
  }

  return {
    async verify(rawBody) {
      const m = parseSnsEnvelope(rawBody);
      if (!m) return { ok: false, reason: rawBody.length === 0 ? 'missing_fields' : 'malformed' };

      if (m.TopicArn !== opts.topicArn) return { ok: false, reason: 'untrusted_origin' };
      if (!isAllowedSnsUrl(m.SigningCertURL, opts.region, { pemPath: true })) {
        return { ok: false, reason: 'untrusted_origin' };
      }

      let key: KeyObject | null;
      try { key = await certKey(normalizedSnsUrl(m.SigningCertURL)); } catch { return { ok: false, reason: 'unavailable' }; }
      if (!key) return { ok: false, reason: 'malformed' };

      let sig: Buffer;
      try { sig = Buffer.from(m.Signature, 'base64'); } catch { return { ok: false, reason: 'malformed' }; }
      const verifier = createVerify(m.SignatureVersion === '2' ? 'RSA-SHA256' : 'RSA-SHA1');
      verifier.update(stringToSign(m), 'utf8');
      let good = false;
      try { good = verifier.verify(key, sig); } catch { good = false; }
      return good ? { ok: true } : { ok: false, reason: 'mismatch' };
    },

    async handleControl(rawBody) {
      const m = parseSnsEnvelope(rawBody);
      if (!m || m.Type === 'Notification') return { handled: false };
      if (m.Type === 'UnsubscribeConfirmation') return { handled: true, action: 'ignored' };
      // The topic was pinned and the signature verified before this is reached; the SubscribeURL
      // is still re-checked, because a signed message from OUR topic is not a licence to fetch an
      // arbitrary URL.
      if (m.TopicArn !== opts.topicArn || !isAllowedSnsUrl(m.SubscribeURL, opts.region)) {
        return { handled: true, action: 'ignored' };
      }
      await opts.confirmSubscription(normalizedSnsUrl(m.SubscribeURL!));
      return { handled: true, action: 'confirmed' };
    },
  };
}

// ---------------------------------------------------------------------------------------------
// SES event JSON → our events
// ---------------------------------------------------------------------------------------------

/**
 * One event per recipient, `providerEventId = SNS MessageId + ":" + recipient` (so an SNS retry of
 * the same message is the same event, and two recipients of one message are two events), and
 * `providerMessageId = mail.messageId` — the id `outbound_sends` was written under at send time.
 *
 * Reads both shapes: event publishing (`eventType`) and the older identity notification
 * (`notificationType`). An event type we do not map (`Send`, `Open`, `Click`, `Rendering Failure`)
 * is dropped, never guessed at.
 */
export function parseSesNotification(rawBody: Buffer): DeliveryEvent[] {
  const env = parseSnsEnvelope(rawBody);
  if (!env || env.Type !== 'Notification') return [];
  let body: unknown;
  try { body = JSON.parse(env.Message); } catch { return []; }
  if (!body || typeof body !== 'object') return [];
  const e = body as Record<string, unknown>;
  const kind = typeof e['eventType'] === 'string' ? e['eventType'] : typeof e['notificationType'] === 'string' ? e['notificationType'] : '';
  const mail = (e['mail'] && typeof e['mail'] === 'object' ? e['mail'] : {}) as Record<string, unknown>;
  const providerMessageId = typeof mail['messageId'] === 'string' ? mail['messageId'] : null;
  const envelopeAt = new Date(env.Timestamp);
  const at = (v: unknown): Date => {
    const d = typeof v === 'string' ? new Date(v) : envelopeAt;
    return Number.isNaN(d.getTime()) ? new Date(0) : d;
  };
  const obj = (k: string): Record<string, unknown> => (e[k] && typeof e[k] === 'object' ? e[k] as Record<string, unknown> : {});
  const addr = (r: unknown): string | null => {
    if (typeof r === 'string') return r;
    if (r && typeof r === 'object' && typeof (r as Record<string, unknown>)['emailAddress'] === 'string') {
      return (r as Record<string, string>)['emailAddress']!;
    }
    return null;
  };
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  const out: DeliveryEvent[] = [];
  const push = (type: DeliveryEventType, recipient: string | null, occurredAt: Date, reason: string | null) => {
    if (!recipient || !recipient.includes('@')) return;
    out.push({ providerEventId: `${env.MessageId}:${recipient}`, type, email: recipient, occurredAt, providerMessageId, reason });
  };

  switch (kind) {
    case 'Bounce': {
      const b = obj('bounce');
      const type: DeliveryEventType = b['bounceType'] === 'Permanent' ? 'hard_bounce' : 'soft_bounce';
      for (const r of list(b['bouncedRecipients'])) {
        const dc = r && typeof r === 'object' ? (r as Record<string, unknown>)['diagnosticCode'] : null;
        push(type, addr(r), at(b['timestamp']), typeof dc === 'string' ? dc.slice(0, 500)
          : typeof b['bounceSubType'] === 'string' ? b['bounceSubType'] : null);
      }
      break;
    }
    case 'Complaint': {
      const c = obj('complaint');
      for (const r of list(c['complainedRecipients'])) {
        push('complaint', addr(r), at(c['timestamp']),
          typeof c['complaintFeedbackType'] === 'string' ? c['complaintFeedbackType'] : null);
      }
      break;
    }
    case 'Delivery': {
      const d = obj('delivery');
      for (const r of list(d['recipients'])) push('delivered', addr(r), at(d['timestamp']), null);
      break;
    }
    case 'Reject': {
      const rj = obj('reject');
      for (const r of list(mail['destination'])) {
        push('blocked', addr(r), at(mail['timestamp']), typeof rj['reason'] === 'string' ? rj['reason'] : null);
      }
      break;
    }
    case 'DeliveryDelay': {
      const dd = obj('deliveryDelay');
      for (const r of list(dd['delayedRecipients'])) {
        const dc = r && typeof r === 'object' ? (r as Record<string, unknown>)['diagnosticCode'] : null;
        push('deferred', addr(r), at(dd['timestamp']),
          typeof dc === 'string' ? dc.slice(0, 500) : typeof dd['delayType'] === 'string' ? dd['delayType'] : null);
      }
      break;
    }
    default: break;   // Send / Open / Click / Rendering Failure / anything new: dropped
  }
  return out;
}
