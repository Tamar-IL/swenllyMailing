/**
 * apps/api/src/ports/types.ts — the shared vocabulary of the port layer (architecture §3.1).
 *
 * These types are provider-agnostic on purpose: `domain/**` imports from here and from nowhere
 * inside `adapters/**`. A Mailgun field name or a Brevo status code that reaches this file is a
 * design bug.
 */

export type Verdict = 'pass' | 'fail' | 'softfail' | 'neutral' | 'none' | 'absent' | 'unparseable';

/**
 * Where the auth verdicts came from. The distinction is security-relevant, not diagnostic:
 * `field` is the provider's own structured result; `header` is an `Authentication-Results`
 * header that passed the authserv-id test of §6.2; `none` means we have nothing, which the
 * gate treats exactly like a fail. `verified` means WE checked the sender's DKIM signature against
 * DNS ourselves (`adapters/mailgun/verifySender.ts`) and read nobody else's verdict.
 */
export type AuthSource = 'field' | 'header' | 'verified' | 'none';

export type AuthResults = {
  spf: Verdict;
  dkim: Verdict;
  dmarc: Verdict;
  /** The domain DMARC evaluated (`header.from=`), for the alignment check in §6.2. */
  dmarcFromDomain: string | null;
  source: AuthSource;
  /** The raw text we parsed, kept for the quarantine record. Never re-parsed downstream. */
  raw: string | null;
  /** Two headers claiming our authserv-id. Recorded; does not by itself change the verdict. */
  ambiguous: boolean;
  /**
   * RT2-02 (AI red team, pass 2): the trusted field carried a claimed `dmarc=pass` without the
   * SPF/DKIM clauses or `header.from` a genuine provider stamp always carries alongside it — a
   * three-token forgery, not evidence. Optional so every existing construction site (fixtures,
   * the JSON/header-only shapes, which are never trusted for `pass` anyway) is unaffected;
   * `authGate.ts` reads it only to name the refusal reason precisely. Never true once `dmarc`
   * has been downgraded away from `pass` for this reason.
   */
  incomplete?: boolean;
  /**
   * RT3-01 (AI red team, pass 3) / critic N-2: true only when the TRUSTED field reading (`source
   * === 'field'`, our own authserv-id matched) was corroborated by an agreeing
   * `Authentication-Results` HEADER also present on the same message — RFC 8601's normal shape.
   * Optional so every existing construction site is unaffected; never true when `source` is not
   * `'field'`. `domain/inbound/diagnostics.ts` reads it to flag "field-only, no corroborating
   * header ever" as an explicit alarm rather than a silent, unqualified `pass` count — the one
   * channel this codebase cannot otherwise tell a genuine provider stamp from a sender who
   * copied the shape (see `authGate.ts`'s C-1 interlock doc comment for why that gap cannot be
   * closed by this flag alone).
   */
  headerCorroborated?: boolean;
};

export type Header = { name: string; value: string };

export type AttachmentRef = {
  filename: string;
  contentType: string;
  sizeBytes: number;
  /** Present only when the adapter had the bytes in hand; large ones are fetched on demand. */
  content?: Buffer;
};

/** Exactly what a webhook handler has before anything is trusted: bytes and headers. */
export type RawRequest = {
  headers: Readonly<Record<string, string | string[] | undefined>>;
  rawBody: Buffer;
  contentType: string | null;
};

export type SignatureResult =
  | { ok: true }
  | {
      ok: false;
      reason: 'missing_fields' | 'malformed' | 'mismatch' | 'stale' | 'not_configured'
        /** The message names a topic or a certificate host that is not the one we configured (R20-7). */
        | 'untrusted_origin'
        /** Verification could not complete for a reason that is not the sender's fault (a certificate
         *  fetch failed). The route answers 503 so the provider retries, rather than 401 and lose it. */
        | 'unavailable';
    };

export type InboundMessage = {
  providerMessageId: string;
  /**
   * The provider's single-use delivery value — Mailgun's `token`. It is what
   * `webhook_nonces` stores for replay protection (§6.1 step 5), so it belongs on the
   * normalized message rather than being re-extracted from provider-specific fields by the
   * route. `null` when the provider offers no such value, which the route treats as
   * "no replay protection available" and refuses.
   */
  nonce: string | null;
  /** The full `cust-<slug>+intent@domain` address as received. Tenant resolution's only input. */
  recipient: string;
  from: string;
  fromDomain: string | null;
  fromDisplayName: string | null;
  subject: string;
  textBody: string;
  strippedText: string;
  headers: Header[];
  attachments: AttachmentRef[];
  auth: AuthResults;
  receivedAt: Date;
  sizeBytes: number;
};

export type RouteSpec = { pattern: string; forwardUrl: string; description?: string };
export type RouteHandle = { id: string; pattern: string };

export interface InboundMailPort {
  readonly provider: string;
  verifySignature(req: RawRequest, opts?: { nowMs?: number }): SignatureResult;
  parse(req: RawRequest): InboundMessage;
  /**
   * What the webhook route calls: `parse`, plus whatever has to be awaited before `auth` can be
   * believed. The live adapter verifies the sender's DKIM signature here (DNS lookups), and never
   * returns a `pass` it did not establish itself.
   */
  receive(req: RawRequest): Promise<InboundMessage>;
  ensureRoute(spec: RouteSpec): Promise<RouteHandle>;
}

// ---------------------------------------------------------------------------------------------

export type OutboundAttachment = { filename: string; contentType: string; content: Buffer };

/** A picture the HTML part shows as `cid:<cid>`. It travels inside the message (multipart/related), never as a link. */
export type OutboundInlinePicture = { cid: string; filename: string; contentType: string; content: Buffer };

export type OutboundMessage = {
  to: string;
  fromName: string;
  fromAddress: string;
  replyTo: string;
  subject: string;
  textBody: string;
  htmlBody?: string;
  headers?: Header[];
  attachments?: OutboundAttachment[];
  inlinePictures?: OutboundInlinePicture[];
  /** For the daily-limit meter only, never sent: whose message this is (`null` = the platform's) and whether it is a mailing. */
  meter?: { holdId?: string; holdMs?: number; tenantId: string | null; mailing: boolean };
  /** Our own idempotency handle, echoed back on delivery events where the provider allows it. */
  tag?: string;
};

export type DeliveryEventType =
  | 'delivered' | 'hard_bounce' | 'soft_bounce' | 'complaint' | 'blocked' | 'deferred' | 'unsubscribed';

export type DeliveryEvent = {
  providerEventId: string;
  type: DeliveryEventType;
  email: string;
  occurredAt: Date;
  providerMessageId: string | null;
  reason: string | null;
};

export interface OutboundMailPort {
  readonly provider: string;
  send(msg: OutboundMessage): Promise<{ providerMessageId: string }>;
  /** Async since R20-4: SNS verification fetches a certificate. Brevo's shared-token check is
   *  synchronous underneath and simply resolves. */
  verifyEventSignature(req: RawRequest): Promise<SignatureResult>;
  parseEvent(req: RawRequest): DeliveryEvent[];
  /** `inlinePictures`: this provider can carry `OutboundMessage.inlinePictures`. Absent = it cannot, and `send` refuses them. */
  /** `quotaWindow`: how the provider counts `dailyBudget`. Absent = `calendar_day`. */
  senderCapabilities(): { maxAttachmentBytes: number; dailyBudget: number; inlinePictures?: boolean; quotaWindow?: 'calendar_day' | 'rolling_24h' };
  /**
   * OPTIONAL, called by the delivery route AFTER `verifyEventSignature` succeeded: a provider
   * control message that is not an event (SNS `SubscriptionConfirmation`). `handled: true` means
   * "this was a control message, do not parse it for events".
   */
  handleControlMessage?(req: RawRequest): Promise<{ handled: boolean }>;
  /**
   * OPTIONAL, called once at boot (`app.listen()`) and before sends it cannot vouch for: verify
   * that the provider account is configured the way our consent/filter story requires, and THROW
   * `ConfigError` if it is not (R20-3: SES tracking must be off).
   */
  preflight?(): Promise<void>;
}

// ---------------------------------------------------------------------------------------------

export type BlobRef = { key: string; sizeBytes: number; sha256: string };

export type StorageAccountRef = { id: string; rootFolderId: string | null };

/** ADV4: a provider object id is a LOCATION beneath `files.id`, never a durable identity. */
export type ExternalRef = { storageAccountId: string; externalId: string };

export interface PrivateSharePort {
  readonly provider: string;
  upload(input: { blob: BlobRef; name: string; folder: string; account: StorageAccountRef }): Promise<ExternalRef>;
  copy(ref: ExternalRef, name: string): Promise<ExternalRef>;
  addViewer(ref: ExternalRef, email: string): Promise<{ permissionId: string; openUrl: string }>;
  revokeViewer(ref: ExternalRef, permissionId: string): Promise<void>;
  delete(ref: ExternalRef): Promise<void>;
}

export interface PublicLinkPort {
  readonly provider: string;
  upload(input: { blob: BlobRef; name: string; folder: string; account: StorageAccountRef }): Promise<ExternalRef>;
  createPublicLink(ref: ExternalRef, opts: { allowDownload: boolean }): Promise<{ linkId: string; url: string }>;
  revokeLink(linkId: string): Promise<void>;
}

export interface BlobStorePort {
  readonly provider: string;
  /**
   * `scope` (tenantId/batchId, both uuids) stores the bytes under `scoped/<scope>/<sha256>` instead of
   * the shared content-addressed key, so a caller can delete its own copy without touching another
   * tenant's identical bytes (AppSec H-1). Used for import uploads.
   */
  put(bytes: Buffer, meta?: { sha256?: string; scope?: string }): Promise<BlobRef>;
  get(ref: BlobRef | { key: string }): Promise<Buffer>;
  size(ref: BlobRef | { key: string }): Promise<number>;
  delete(ref: BlobRef | { key: string }): Promise<void>;
}

export type Ports = {
  inboundMail: InboundMailPort;
  outboundMail: OutboundMailPort;
  privateShare: PrivateSharePort;
  publicLink: PublicLinkPort;
  blobStore: BlobStorePort;
};

/**
 * The Drive connection tier's two seams, kept SEPARATE from `Ports` above rather than added to it
 * (architecture §2.2's own words: KMS is "the first [port] that is not a provider of PRODUCT
 * function" — nothing in `config.providers.*` selects it, every deployment gets the local adapter
 * today). `composition.ts` builds both unconditionally (cheap, no I/O at construction time); only
 * `app.ts`'s route wiring gates on `config.driveConnect.enabled`.
 */
/**
 * R16-1: a Drive's own storage numbers, from `about.get?fields=storageQuota`. `limitBytes` is
 * `null` for an UNLIMITED quota (Google omits `limit`); `usageBytes` is always present.
 */
export type StorageQuota = { usageBytes: number; limitBytes: number | null };

/** The read-only quota probe the daily check uses to prove a full Drive has room again. */
export interface DriveQuotaPort {
  readonly provider: 'gdrive';
  getStorageQuota(accessToken: string): Promise<StorageQuota>;
}

export type { KeyManagementPort, SealedDek } from './kms.ts';
export type { OAuthClientPort, GoogleTokenResponse, IdTokenClaims } from './oauth.ts';
