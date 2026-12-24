/**
 * apps/api/src/adapters/ses/outbound.ts — the Amazon SES outbound adapter (FD-3, R20-1..R20-7;
 * `docs/design/19-advisor-ses.md`).
 *
 * NOT EXERCISED AGAINST A LIVE SES. There is no network to AWS from where this was written: the
 * tests drive THIS code through a fake SES client (`adapters/fakes/fakeSesClient.ts`) that models
 * the documented operation shapes, so what is proven is our code against the model, never the
 * model against AWS. The live-only list is `docs/30-runbook.md` §2b.
 *
 * WHAT IS DELIBERATELY ABSENT, as code and not as a doc (R20-3): no open/click tracking, no SES
 * subscription management, no `ListManagementOptions`, no `Content.Simple`, no `EmailTags`. The
 * filtered audience blocks AWS-hosted redirect and unsubscribe links; the configuration set is
 * checked at boot and again (cached) before sends, and a set that enables OPEN/CLICK, a tracking
 * domain, or VDM engagement metrics REFUSES to send.
 *
 * ONE PACER. The broadcast pacer is `domain/broadcast/pace.ts` (the F6 daily window, capped by
 * `senderCapabilities().dailyBudget`). It has no per-second dimension, and SES throttles per
 * second, so `SES_MAX_SEND_RATE` is honoured here as a MINIMUM SPACING between two sends — not a
 * second budget — which is the only thing a daily counter cannot express. A `Throttling` answer
 * still maps to `RateLimitedError` as the backstop.
 */
import {
  GetConfigurationSetCommand, GetConfigurationSetEventDestinationsCommand, SESv2Client, SendEmailCommand,
} from '@aws-sdk/client-sesv2';
import MailComposer from 'nodemailer/lib/mail-composer';
import type {
  DeliveryEvent, OutboundMailPort, OutboundMessage, RawRequest, SignatureResult,
} from '../../ports/types.ts';
import {
  AuthError, ConfigError, PayloadTooLargeError, PermanentError, ProviderError, ProviderSuspendedError,
  RateLimitedError, TransientError,
} from '../../lib/errors.ts';
import { sesEndpoint } from '../../lib/aws.ts';
import { createSnsVerifier, parseSesNotification, type SnsVerifier } from './sns.ts';

/** The shape of an SDK client we need: `send(command)`. A fake implements exactly this. */
export type SesClientLike = { send(command: unknown): Promise<unknown> };

export type SesConfig = {
  region: string;
  configurationSet: string;
  snsTopicArn: string;
  /** Messages per second; `Infinity` disables spacing (tests). */
  maxSendRate: number;
  /** The provider's daily ceiling the F6 pacer reads through `senderCapabilities`. */
  dailyBudget: number;
  maxAttachmentBytes: number;
  /** `FromEmailAddress` must be on this domain (the platform's verified SES identity). */
  platformMailDomain: string;
  /** null = no credentials: `send` fails with `AuthError`, exactly as Brevo does without a key. */
  client: SesClientLike | null;
  /** The injected clock. One clock for the spacer, the cert cache and the config-check cache. */
  nowMs: () => number;
  sleep: (ms: number) => Promise<void>;
  /** Overridable for tests; the defaults use `fetch` with a timeout, no redirects, a size cap. */
  fetchPem?: (url: string) => Promise<string>;
  confirmSubscription?: (url: string) => Promise<void>;
  /** How long a passing configuration-set check is trusted before the next send re-checks. */
  configRecheckMs?: number;
};

/** SES's own message cap (the raw message, after encoding). The 15 MB attachment cap fits well inside. */
export const SES_MAX_MESSAGE_BYTES = 40_000_000;

/** SES's daily window is ROLLING, not a fixed reset: a quota refusal is re-probed hourly. */
export const SES_DAILY_QUOTA_RETRY_MS = 60 * 60_000;
const SES_THROTTLE_RETRY_MS = 2_000;
const DEFAULT_CONFIG_RECHECK_MS = 15 * 60_000;

/**
 * Real client. Credentials, region AND endpoint are passed EXPLICITLY. `config.ts` is the only
 * reader of the environment for our own settings, but the SDK has its own readers: it would still
 * honour `AWS_ENDPOINT_URL` / `AWS_ENDPOINT_URL_SESV2` and a shared config file's `endpoint_url`
 * unless an endpoint is given (AS-03), so the endpoint is pinned to the regional SES host and FIPS /
 * dual-stack variants are switched off rather than left to ambient flags.
 */
export function createSesClient(opts: { region: string; accessKeyId: string; secretAccessKey: string }): SesClientLike {
  return new SESv2Client({
    region: opts.region,
    endpoint: sesEndpoint(opts.region),
    useFipsEndpoint: false,
    useDualstackEndpoint: false,
    credentials: { accessKeyId: opts.accessKeyId, secretAccessKey: opts.secretAccessKey },
    maxAttempts: 1,   // retries are the job queue's decision (it knows about pacing), not the SDK's
  });
}

// ---------------------------------------------------------------------------------------------
// MIME
// ---------------------------------------------------------------------------------------------

const HEADER_NAME = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;
/** Headers the composer owns; a caller-supplied copy would produce a duplicate or a forgery. */
const RESERVED_HEADERS = new Set([
  'from', 'to', 'cc', 'bcc', 'reply-to', 'subject', 'date', 'message-id', 'mime-version',
  'content-type', 'content-transfer-encoding', 'sender', 'return-path',
]);

/**
 * Build the raw RFC 5322 message. Exported because the fake client records it and the Hebrew-subject
 * round-trip test reads it: the bytes under test are the bytes that would go to SES.
 *
 * The composer does the parts that go wrong by hand: RFC 2047 encoded-words for a Hebrew subject or
 * display name, quoted-printable bodies, base64 attachments, header folding and CR/LF stripping.
 * Header NAMES are validated here (the composer sanitises values, not names), and a name the
 * composer owns is refused rather than silently dropped.
 */
export async function buildRawMime(msg: OutboundMessage, at?: Date): Promise<Buffer> {
  const headers: { key: string; value: string }[] = [];
  for (const h of msg.headers ?? []) {
    if (!HEADER_NAME.test(h.name) || RESERVED_HEADERS.has(h.name.toLowerCase())) {
      throw new PermanentError('ses', `refusing header ${JSON.stringify(h.name)}`, { header: h.name });
    }
    headers.push({ key: h.name, value: h.value });
  }
  const composer = new MailComposer({
    from: { name: msg.fromName, address: msg.fromAddress },
    to: msg.to,
    replyTo: msg.replyTo,
    subject: msg.subject,
    text: msg.textBody,
    ...(msg.htmlBody ? { html: msg.htmlBody } : {}),
    textEncoding: 'quoted-printable',
    // One clock: the Date header is the injected clock's, not the composer's own `new Date()`.
    ...(at ? { date: at } : {}),
    headers,
    attachments: [
      ...(msg.attachments ?? []).map((a) => ({
        filename: a.filename, content: a.content, contentType: a.contentType, contentDisposition: 'attachment' as const,
      })),
      // A content id puts the part in `multipart/related` beside the HTML that shows it, not in the list of attached files.
      ...(msg.inlinePictures ?? []).map((p) => ({
        filename: p.filename, content: p.content, contentType: p.contentType, contentDisposition: 'inline' as const, cid: p.cid,
      })),
    ],
  });
  return await new Promise<Buffer>((resolve, reject) => {
    composer.compile().build((err: Error | null, buf: Buffer) => (err ? reject(err) : resolve(buf)));
  });
}

// ---------------------------------------------------------------------------------------------
// Error mapping (R20-5)
// ---------------------------------------------------------------------------------------------

type AwsErrorLike = { name?: string; message?: string; $metadata?: { httpStatusCode?: number }; code?: string };

/**
 * Every SES failure becomes one of the closed error classes. Unknown means `PermanentError` — never
 * a success, never a retry of something that can never work (`lib/errors.ts`'s rule for adapters).
 */
export function mapSesError(
  err: unknown, ctx: { fromAddress: string; /** Our other sender identities: the platform domain, a custom MAIL FROM domain. */ senderIdentities?: string[] },
): Error {
  if (err instanceof ProviderError) return err;
  const e = (err ?? {}) as AwsErrorLike;
  const name = e.name ?? '';
  const message = typeof e.message === 'string' ? e.message : String(err);
  const status = e.$metadata?.httpStatusCode ?? null;

  if (name === 'SendingPausedException' || name === 'AccountSendingPausedException' || name === 'AccountSuspendedException') {
    return new ProviderSuspendedError('ses', { sesError: name });
  }
  if (name === 'TooManyRequestsException' || name === 'ThrottlingException' || name === 'Throttling') {
    if (/daily|quota/i.test(message)) {
      return new RateLimitedError('ses', SES_DAILY_QUOTA_RETRY_MS, { sesError: name, window: 'daily' });
    }
    return new RateLimitedError('ses', SES_THROTTLE_RETRY_MS, { sesError: name, window: 'rate' });
  }
  if (name === 'LimitExceededException') {
    return new RateLimitedError('ses', SES_DAILY_QUOTA_RETRY_MS, { sesError: name, window: 'daily' });
  }
  if (name === 'MailFromDomainNotVerifiedException') {
    // The sending identity itself is not usable: every later send fails identically.
    return new ProviderSuspendedError('ses', { sesError: name, reason: 'sender_identity_not_verified' });
  }
  if (name === 'MessageRejected') {
    // "Email address is not verified. The following identities failed the check: <list>". R21-1
    // (AS-01): the list names the RECIPIENT whenever the recipient must be verified (the sandbox),
    // and a recipient is tenant-chosen text. So an identity is OURS only by WHOLE-ELEMENT equality
    // with one of our sender identities, never by substring: `mg.swenlly.com@example.org` contains
    // the platform domain and is still somebody's recipient address. Only OUR identity on the list
    // means nothing will ever send (a halt); anything else is that recipient's refusal.
    const ours = new Set<string>([ctx.fromAddress.toLowerCase(),
      ...(ctx.senderIdentities ?? []).map((i) => i.toLowerCase())]);
    const fromDomain = ctx.fromAddress.split('@')[1]?.toLowerCase();
    if (fromDomain) ours.add(fromDomain);
    const listText = /identities failed the check[^:]*:\s*(.*)$/is.exec(message)?.[1] ?? '';
    const failed = listText.split(/[\s,;]+/).map((t) => t.replace(/^["'<(]+|["'>).]+$/g, '').toLowerCase()).filter(Boolean);
    if (failed.some((id) => ours.has(id))) {
      return new ProviderSuspendedError('ses', { sesError: name, reason: 'sender_identity_not_verified' });
    }
    return new PermanentError('ses', 'ses rejected the message', { sesError: name }, { code: 'permanent', status });
  }
  if (name === 'BadRequestException' || name === 'NotFoundException') {
    return new PermanentError('ses', `ses refused the request (${name})`, { sesError: name }, { status });
  }
  if (['UnrecognizedClientException', 'InvalidClientTokenId', 'SignatureDoesNotMatch', 'InvalidSignatureException',
    'AccessDeniedException', 'ExpiredTokenException', 'MissingAuthenticationToken'].includes(name)
    || status === 401 || status === 403) {
    return new AuthError('ses', 'SES rejected our credentials', { sesError: name });
  }
  if ((status !== null && status >= 500) || ['InternalFailure', 'ServiceUnavailable', 'TimeoutError', 'RequestTimeout'].includes(name)
    || ['ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'ECONNREFUSED', 'EAI_AGAIN'].includes(e.code ?? '')
    || name === 'NetworkingError') {
    return new TransientError('ses', `ses request failed (${name || e.code || status})`);
  }
  return new PermanentError('ses', `ses returned an unmapped error (${name || 'unknown'})`, { sesError: name }, { status });
}

// ---------------------------------------------------------------------------------------------
// Configuration-set check (R20-3)
// ---------------------------------------------------------------------------------------------

type EventDestination = {
  Enabled?: boolean; MatchingEventTypes?: string[];
  SnsDestination?: { TopicArn?: string };
};
type ConfigSetOutput = {
  TrackingOptions?: { CustomRedirectDomain?: string };
  VdmOptions?: { DashboardOptions?: { EngagementMetrics?: string } };
};

/**
 * The problems that make this configuration set unfit to send with. Empty means fit. Two classes:
 *
 *   tracking  — OPEN/CLICK on ANY destination (even a disabled one: it can be switched on without
 *               passing through us), a custom tracking domain, VDM engagement metrics. Each makes
 *               SES rewrite links or add a pixel, which the filtered audience blocks.
 *   delivery  — no enabled SNS destination to OUR topic carrying BOUNCE and COMPLAINT. Without it a
 *               complaint never reaches `suppressions`, which is a consent failure that looks like
 *               a healthy send path; the memo's founder step 3 is therefore enforced, not trusted.
 *
 * `GetConfigurationSet` carries tracking options; the destinations come from
 * `GetConfigurationSetEventDestinations` (a separate SESv2 operation), so both are read.
 */
export async function configurationSetProblems(
  client: SesClientLike, configurationSet: string, topicArn: string,
): Promise<string[]> {
  const set = await client.send(new GetConfigurationSetCommand({ ConfigurationSetName: configurationSet })) as ConfigSetOutput;
  const dest = await client.send(
    new GetConfigurationSetEventDestinationsCommand({ ConfigurationSetName: configurationSet }),
  ) as { EventDestinations?: EventDestination[] };

  const problems: string[] = [];
  const destinations = dest.EventDestinations ?? [];
  for (const d of destinations) {
    const types = (d.MatchingEventTypes ?? []).map((t) => t.toUpperCase());
    for (const t of ['OPEN', 'CLICK']) {
      if (types.includes(t)) problems.push(`an event destination enables ${t} tracking`);
    }
  }
  if (set.TrackingOptions?.CustomRedirectDomain) {
    problems.push('the configuration set has a tracking (redirect) domain set');
  }
  if (set.VdmOptions?.DashboardOptions?.EngagementMetrics === 'ENABLED') {
    problems.push('Virtual Deliverability Manager engagement metrics are enabled (open/click tracking)');
  }
  const covered = new Set<string>();
  for (const d of destinations) {
    if (d.Enabled === false || d.SnsDestination?.TopicArn !== topicArn) continue;
    for (const t of d.MatchingEventTypes ?? []) covered.add(t.toUpperCase());
  }
  for (const need of ['BOUNCE', 'COMPLAINT']) {
    if (!covered.has(need)) problems.push(`no enabled SNS destination to ${topicArn} carries ${need} events`);
  }
  return problems;
}

// ---------------------------------------------------------------------------------------------
// The adapter
// ---------------------------------------------------------------------------------------------

export function createSesOutbound(config: SesConfig): OutboundMailPort & { verifier: SnsVerifier } {
  const recheckMs = config.configRecheckMs ?? DEFAULT_CONFIG_RECHECK_MS;
  let checkedOkAt: number | null = null;
  let nextSendAt = 0;

  const verifier = createSnsVerifier({
    region: config.region, topicArn: config.snsTopicArn, nowMs: config.nowMs,
    fetchPem: config.fetchPem ?? ((url) => fetchBounded(url, 'application/x-pem-file')),
    confirmSubscription: config.confirmSubscription ?? (async (url) => { await fetchBounded(url, 'text/xml'); }),
  });

  async function checkConfiguration(): Promise<string[]> {
    if (!config.client) throw new AuthError('ses', 'AWS credentials are not configured');
    const problems = await configurationSetProblems(config.client, config.configurationSet, config.snsTopicArn);
    if (problems.length === 0) checkedOkAt = config.nowMs();
    else checkedOkAt = null;
    return problems;
  }

  /** Before a send: trust a recent pass, otherwise re-check, and REFUSE (as a halt) on a bad set. */
  async function ensureSafeToSend(): Promise<void> {
    if (checkedOkAt !== null && config.nowMs() - checkedOkAt < recheckMs) return;
    let problems: string[];
    try { problems = await checkConfiguration(); } catch (err) {
      if (err instanceof AuthError) throw err;
      // Cannot verify => do not send. Retryable: the next attempt checks again.
      throw new TransientError('ses', 'could not verify the SES configuration set before sending');
    }
    if (problems.length > 0) {
      throw new ProviderSuspendedError('ses', { reason: 'configuration_set_unsafe', problems });
    }
  }

  async function spaceSends(): Promise<void> {
    if (!Number.isFinite(config.maxSendRate) || config.maxSendRate <= 0) return;
    const gap = 1000 / config.maxSendRate;
    const now = config.nowMs();
    const slot = Math.max(now, nextSendAt);
    nextSendAt = slot + gap;
    if (slot > now) await config.sleep(slot - now);
  }

  return {
    provider: 'ses',
    verifier,

    async send(msg: OutboundMessage) {
      if (!config.client) throw new AuthError('ses', 'AWS credentials are not configured');

      const fromDomain = msg.fromAddress.split('@')[1]?.toLowerCase();
      if (fromDomain !== config.platformMailDomain.toLowerCase()) {
        throw new PermanentError('ses', 'the From address is not on the platform mail domain',
          { fromDomain: fromDomain ?? null });
      }
      const attachmentBytes = (msg.attachments ?? []).reduce((n, a) => n + a.content.length, 0)
        + (msg.inlinePictures ?? []).reduce((n, p) => n + p.content.length, 0);
      if (attachmentBytes > config.maxAttachmentBytes) {
        throw new PayloadTooLargeError('ses', config.maxAttachmentBytes, { attachmentBytes });
      }

      let raw: Buffer;
      try { raw = await buildRawMime(msg, new Date(config.nowMs())); } catch (err) {
        if (err instanceof PermanentError) throw err;
        throw new PermanentError('ses', 'could not build the MIME message', { cause: String(err) });
      }
      if (raw.length > SES_MAX_MESSAGE_BYTES) throw new PayloadTooLargeError('ses', SES_MAX_MESSAGE_BYTES, { rawBytes: raw.length });

      await ensureSafeToSend();
      await spaceSends();

      try {
        const out = await config.client.send(new SendEmailCommand({
          FromEmailAddress: msg.fromAddress,
          Destination: { ToAddresses: [msg.to] },
          Content: { Raw: { Data: raw } },
          ConfigurationSetName: config.configurationSet,
        })) as { MessageId?: string };
        if (!out.MessageId) throw new PermanentError('ses', 'send returned no MessageId');
        return { providerMessageId: out.MessageId };
      } catch (err) {
        throw mapSesError(err, { fromAddress: msg.fromAddress, senderIdentities: [config.platformMailDomain, `bounce.${config.platformMailDomain}`] /* custom MAIL FROM, runbook §2b */ });
      }
    },

    async verifyEventSignature(req: RawRequest): Promise<SignatureResult> {
      return verifier.verify(req.rawBody);
    },

    parseEvent(req: RawRequest): DeliveryEvent[] {
      return parseSesNotification(req.rawBody);
    },

    async handleControlMessage(req: RawRequest) {
      const r = await verifier.handleControl(req.rawBody);
      return { handled: r.handled };
    },

    async preflight() {
      let problems: string[];
      try { problems = await checkConfiguration(); } catch (err) {
        throw new ConfigError(
          `PROVIDER_OUTBOUND=ses: the SES configuration set ${JSON.stringify(config.configurationSet)} could not be `
          + `read (${err instanceof Error ? err.name : 'error'}) — refusing to start`);
      }
      if (problems.length > 0) {
        throw new ConfigError(
          `PROVIDER_OUTBOUND=ses: configuration set ${JSON.stringify(config.configurationSet)} is not fit to send `
          + `with (R20-3): ${problems.join('; ')}`, { problems });
      }
    },

    senderCapabilities() {
      return { maxAttachmentBytes: config.maxAttachmentBytes, dailyBudget: config.dailyBudget, inlinePictures: true, quotaWindow: 'rolling_24h' as const };
    },
  };
}

/** GET with a timeout, no redirects, and a small body cap: only ever called with an allowlisted SNS URL. */
async function fetchBounded(url: string, _expect: string): Promise<string> {
  const res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(5_000) });
  if (!res.ok) throw new TransientError('ses', `SNS host answered ${res.status}`);
  const text = await res.text();
  if (text.length > 64_000) throw new TransientError('ses', 'SNS response unexpectedly large');
  return text;
}

