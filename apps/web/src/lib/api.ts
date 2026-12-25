/**
 * apps/web/src/lib/api.ts — the one way this app talks to the server.
 *
 * Three things it centralises, each because doing it per-call is where it gets forgotten:
 *
 *  1. **The CSRF header.** Every state-changing request carries `X-Swenlly-CSRF`; the server
 *     refuses it otherwise. The token comes from `/api/auth/me` and is bound to the session, so
 *     it is refreshed whenever identity is.
 *  2. **`credentials: 'same-origin'`.** The dashboard is served by the same Fastify process
 *     (architecture §1), so the session cookie travels without any cross-site relaxation. It is
 *     stated explicitly rather than left to the default, because the default has changed before.
 *  3. **A typed failure.** `ApiError` carries the status and the server's error code, so a
 *     screen can distinguish "your session ended" (§5.2: `הכניסה פגה`) from "that address is not
 *     valid" from "something broke" — three different sentences, and §5.2 requires each error to
 *     name its cause, its blast radius and its remedy.
 *
 * `fetch` rejects only on a network failure, so an HTTP 500 arrives as a resolved promise. That
 * is the classic silent-success bug and it is handled once, here.
 */

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly detail: Record<string, unknown>;
  constructor(status: number, code: string, message: string, detail: Record<string, unknown> = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
  /** The session is gone — the caller re-renders the login screen rather than an error card. */
  get isUnauthorized(): boolean { return this.status === 401; }
  get isNotFound(): boolean { return this.status === 404; }
  /** No connection at all, as opposed to a server that answered with a refusal. */
  get isOffline(): boolean { return this.status === 0; }
}

let csrfToken: string | null = null;
/** The business this page shows. The server refuses (409 `business_changed`) when another one was opened since, in any tab. */
let businessId: string | null = null;
let onBusinessChanged: () => void = () => {};
let onSessionEnded: () => void = () => {};
export const setBusiness = (id: string | null): void => { businessId = id; };
export const listenBusinessChanged = (fn: () => void): void => { onBusinessChanged = fn; };
export const listenSessionEnded = (fn: () => void): void => { onSessionEnded = fn; };
/** What every request carries, the uploads that do not go through `api()` included. */
export const pageHeaders = (write: boolean): Record<string, string> => ({
  accept: 'application/json', ...(write ? { 'x-swenlly-csrf': csrfToken ?? 'bootstrap' } : {}), ...(businessId === null ? {} : { 'x-swenlly-business': businessId }),
});
/** Every refused answer passes here, so no caller can forget to notice that the business changed or the session ended. */
export function refusal(status: number, body: Record<string, unknown>, fallback: string): ApiError {
  const code = typeof body['error'] === 'string' ? body['error'] : 'error';
  if (code === 'business_changed') onBusinessChanged();
  // A wrong password is a 401 too, with a code of its own.
  if (status === 401 && code === 'unauthorized') onSessionEnded();
  return new ApiError(status, code, typeof body['message'] === 'string' ? body['message'] : fallback, body);
}

export const setCsrfToken = (token: string | null): void => { csrfToken = token; };
export const getCsrfToken = (): string | null => csrfToken;

/**
 * Signed in again in another tab: the cookie is new and the token here is old, so the server refuses with `csrf_invalid`
 * BEFORE it does anything, and any request may be sent again. The auth provider says who the session belongs to now.
 */
export type Renewed = 'same' | 'otherBusiness' | 'other' | 'anonymous' | 'offline';
let renewal: (() => Promise<Renewed>) | null = null;
export const setCsrfRenewal = (fn: (() => Promise<Renewed>) | null): void => { renewal = fn; };

type Options = {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
  /** The token to send instead of this page's own. */
  csrf?: string;
  /** Ask in whatever business the session is now: only to find out which, or to come back to this page's own. */
  anyBusiness?: boolean;
};

export async function api<T>(path: string, options: Options = {}): Promise<T> {
  const method = options.method ?? 'GET';
  const headers = pageHeaders(method !== 'GET');
  if (options.csrf !== undefined) headers['x-swenlly-csrf'] = options.csrf;
  if (options.anyBusiness) delete headers['x-swenlly-business'];
  if (method !== 'GET') {
    headers['content-type'] = 'application/json';
    // Before the first `/api/auth/me` there is no session-bound token; the server accepts any
    // non-empty value on a pre-session route (login, reset) because the defence there is that a
    // cross-site form cannot set a custom header at all. See http/kernel.ts and `pageHeaders`.
  }

  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers,
      credentials: 'same-origin',
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      ...(options.signal ? { signal: options.signal } : {}),
    });
  } catch (cause) {
    // Distinguish "no network" from "the server said no": §5.2 gives them different sentences,
    // and telling an offline owner that their data is missing would be a lie.
    throw new ApiError(0, 'offline', 'network request failed', { cause: String(cause) });
  }

  if (response.status === 204) return undefined as T;

  let payload: unknown = null;
  let text: string;
  try { text = await response.text(); } catch (cause) { throw new ApiError(0, 'offline', 'the answer was cut off', { cause: String(cause) }); }
  if (text.length > 0) {
    try { payload = JSON.parse(text); } catch { payload = null; }
  }

  if (!response.ok) {
    const body = (payload ?? {}) as Record<string, unknown>;
    if (response.status === 403 && renewal && options.csrf === undefined) {
      if (body['error'] === 'csrf_invalid') {
        const now = await renewal();
        if (now === 'same') return api<T>(path, { ...options, csrf: csrfToken ?? '' });
        // Told as the server tells it when only the page's business is out of date, so every screen hears of it.
        if (now === 'otherBusiness') throw refusal(409, { error: 'business_changed' }, 'another business was opened in this browser');
        throw now === 'other' ? new ApiError(403, 'signed_in_as_other', 'the session belongs to somebody else')
          : now === 'anonymous' ? new ApiError(401, 'unauthorized', 'not signed in') : new ApiError(0, 'offline', 'network request failed');
      }
      // This person's role was changed while the page was open: what they may no longer do leaves the screen.
      if (body['error'] === 'owner_only' || body['error'] === 'role_refused') void renewal();
    }
    throw refusal(response.status, body, response.statusText);
  }
  return payload as T;
}

/**
 * `POST /api/files` — the one dashboard write that is NOT JSON. `AC-D2.write-routes.test.ts`
 * builds the request the same way: `multipart/form-data`, one `file` field, the CSRF header, and
 * `credentials: 'same-origin'` — everything `api()` above gives a JSON call, given here by hand
 * because `FormData` needs to set its own `Content-Type` boundary and must not be JSON-stringified.
 */
export async function uploadFile(file: File): Promise<UploadResult> {
  const body = new FormData();
  body.append('file', file, file.name);

  let response: Response;
  try {
    response = await fetch('/api/files', {
      method: 'POST',
      headers: pageHeaders(true),
      credentials: 'same-origin',
      body,
    });
  } catch (cause) {
    throw new ApiError(0, 'offline', 'network request failed', { cause: String(cause) });
  }

  const text = await response.text();
  let payload: unknown = null;
  if (text.length > 0) {
    try { payload = JSON.parse(text); } catch { payload = null; }
  }
  if (!response.ok) {
    const errBody = (payload ?? {}) as Record<string, unknown>;
    throw refusal(response.status, errBody, response.statusText);
  }
  return payload as UploadResult;
}

// ---------------------------------------------------------------------------------------------
// The response shapes, mirroring apps/api/src/domain/dashboard/**.
//
// Hand-written rather than generated, and deliberately: the server's types are the contract, and
// re-declaring them here is what makes a breaking change to that contract a TYPE ERROR in the
// screens rather than an `undefined` in production. When these drift, the drift is the bug.
// ---------------------------------------------------------------------------------------------

export type SubscriberStatus = 'ACTIVE' | 'PENDING' | 'UNSUBSCRIBED' | 'BOUNCED';

/** `member` is an editor: prepares, never sends or changes who receives. */
export type Role = 'owner' | 'member' | 'viewer' | 'bookkeeper';
/** What an owner may limit an editor to. */
export type Area = 'campaigns' | 'automations' | 'subscribers' | 'files' | 'reports';
export type Me = {
  /** `areas`: only for an editor; `null` = no limit. What it opens: `lib/access.ts`. */
  user: { id: string; email: string; displayName: string; role: Role; areas?: Area[] | null; uiLang?: 'he' | 'en' | null };
  tenant: {
    id: string; slug: string; displayName: string; ownerEmail: string;
    consentMode: 'double_opt_in' | 'single_opt_in';
    /** Absent (false) until Phase 4: nothing that mentions the assistant is shown without it. */
    assistantEnabled: boolean;
    /** The clock the business works by; Israel when absent. */
    timezone?: string;
  };
  addresses: { subscribe: string; bare: string };
  csrfToken: string;
};

export type Heartbeat = {
  lastInboundAt: string | null;
  checkedAt: string;
  state: 'listening' | 'stale' | 'unknown';
};

export type ActionStripCard = {
  cause?: 'complaint' | 'bounce';
  kind: 'sending_stopped' | 'broadcast_paused' | 'quarantine' | 'approvals' | 'bounces' | 'broadcast_failed' | 'rate_limited' | 'files_waiting' | 'drafts_ready' | 'drafts_returned';
  severity: 'warn' | 'danger';
  count: number;
  latestAt?: string;
  broadcastId?: string;
  subject?: string;
};

export type HomeData = {
  counters: {
    active: number; pending: number; unsubscribed: number; bounced: number; total: number;
    /** Among `pending`: added by an import, and their invitation did not leave yet. */
    notInvited?: number;
    broadcastsSent30d: number; filesSent30d: number;
  };
  heartbeat: Heartbeat;
  actionStrip: ActionStripCard[];
  checklist: {
    addressReady: boolean; selfTestPassed: boolean; selfTestAt: string | null;
    firstBroadcastSent: boolean; complete: boolean;
  };
  lastActivityAt: string | null;
  consentMode: 'double_opt_in' | 'single_opt_in';
};

export type SentMessageRef = { auditId: string; template: string; to: string | null; at: string };

export type FeedEvent = {
  id: string;
  at: string;
  type: string;
  category: 'subscribe' | 'broadcast' | 'file' | 'blocked';
  actorEmail: string | null;
  subscriberId: string | null;
  broadcastId: string | null;
  fileId: string | null;
  dmarc: string | null;
  detail: Record<string, unknown>;
  sentMessages: SentMessageRef[];
};

export type FeedPage = { events: FeedEvent[]; nextCursor: string | null };

export type SentMessageBody = {
  available: boolean;
  template: string;
  to: string | null;
  at: string;
  subject?: string;
  textBody?: string;
  fromName?: string;
  fromAddress?: string;
  replyTo?: string;
};

export type SubscriberRow = {
  id: string;
  email: string;
  name: string | null;
  status: SubscriberStatus;
  source: string;
  isTest: boolean;
  activatedAt: string | null;
  unsubscribedAt: string | null;
  pendingExpiresAt: string | null;
  /** An import added them and the invitation did not leave yet: when it is due. */
  inviteDueAt?: string | null;
  createdAt: string;
  lastMessage: { status: string; at: string } | null;
};

/** A row of the list: the person, and what the owner keeps about them. */
export type PeopleRow = SubscriberRow & { groups: { id: string; name: string }[]; fields: Record<string, string>; lastSentAt: string | null };
/** `counts` per status under the same filter; `null` on a later page (the first one has said it). */
export type SubscriberPage = { rows: PeopleRow[]; nextCursor: string | null; total: number; counts: Record<SubscriberStatus, number> | null };
export type SubscriberProfile = {
  groups: { id: string; name: string; smart: boolean }[]; fields: Record<string, string>; lastSentAt: string | null;
  /** Typed into a public form and not touched since: `name`, or a field's id. */
  fromForm?: string[];
  /** `null` also for a member: the note is the owner's own. */
  note: string | null; noteAt: string | null;
};

export type ConsentProof = {
  subscriberId: string;
  email: string;
  status: SubscriberStatus;
  consentRecordId: string | null;
  mode: 'double_opt_in' | 'single_opt_in' | null;
  state: 'pending' | 'confirmed' | 'revoked' | null;
  requestedAt: string | null;
  requestFromAddress: string | null;
  requestDmarc: string | null;
  requestRawText: string | null;
  confirmedAt: string | null;
  confirmationFromAddress: string | null;
  confirmationDmarc: string | null;
  confirmationRawText: string | null;
  retainUntil: string | null;
  complete: boolean;
  /**
   * RT3-02 (fix round 6A): `requestDmarc`/`confirmationDmarc` above now ALWAYS report the real
   * verdict — an operator-released record can legitimately show `'fail'` here. `trustBasis`
   * distinguishes that case, and `components/evidence.tsx`'s `ConsentCertificate`/`ReleaseNotice`
   * render it, plus `releasedByUserId`/`releasedAt`, INSTEAD OF a verified badge whenever it is
   * not `'dmarc_verified'`.
   */
  trustBasis: 'dmarc_verified' | 'operator_release';
  releasedByUserId: string | null;
  releasedAt: string | null;
  /** Release-UI gap list item 2: `releasedByUserId` resolved to a name — `null` until a release
   *  ever touches this record. `ReleaseNotice` renders this instead of the bare uuid it used to
   *  be limited to (see its own doc comment, which named this exact contract gap). */
  releasedBy: { userId: string; displayName: string; email: string } | null;
  /** FT-2: `owner_attestation` = the owner's own statement (no verified request leg); the web
   *  certificate must not render a verified-request badge for it. Optional for older payloads. */
  requestKind?: 'inbound_email' | 'owner_attestation' | 'web_form';
  consentBasis?: string | null;
};

export type SubscriberDetail = {
  subscriber: SubscriberRow;
  profile: SubscriberProfile;
  proof: ConsentProof | null;
  timeline: FeedEvent[];
};

export type ConsentProofPage = {
  proof: ConsentProof;
  tenant: { displayName: string; slug: string };
  producedAt: string;
};

export type BroadcastSummary = {
  /** Waiting out Shabbat or a festival until this moment. */
  heldUntil?: string | null;
  automationId?: string | null;
  id: string;
  subject: string;
  status: 'draft' | 'scheduled' | 'sending' | 'paused' | 'sent' | 'cancelled' | 'failed';
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  /** H1: the persisted schedule time, so the L9 cancel countdown survives a reload. */
  scheduledAt: string | null;
  recipientCount: number;
  /** Why a `paused` broadcast was paused at send time; null/absent otherwise. */
  pausedReason?: string | null;
  /**
   * The server's own answer to "can the owner continue this pause now" and the two counts, with the
   * pause email's definition. `lib/ft2.ts` (`pauseView`) is the only reader; nothing is derived here.
   */
  resumable: boolean;
  alreadyReceived: number;
  remaining: number;
  /** FT-2: the draft was made by the assistant (the row's `ai_assisted`). Absent on an older API = false. */
  aiAssisted?: boolean;
  lintStatus: 'unchecked' | 'warn' | 'pass';
  outcomes: {
    materialized: number; queued: number; sent: number; delivered: number;
    bounced: number; complained: number; skipped: number; noLongerActive: number;
  };
  paced: { sent: number; total: number; nextWindowAt: string | null; estimatedCompletionAt: string | null; waitingOnLimit?: boolean };
};

export type BroadcastReport = BroadcastSummary & {
  held?: { choice: number; pause: number };
  design?: EmailDesign | null;
  subjectB?: string | null;
  variants?: VariantResult[];
  bodyText: string;
  bodyHtml: string | null;
  hasAdvertisingLabel: boolean;
  hasSenderIdentification: boolean;
  hasOptoutInstructions: boolean;
  lintFindings: unknown[];
  failures: { email: string; status: string; reason: string | null; at: string | null }[];
  unsubscribes: { email: string; at: string }[];
  unsubscribesTotal: number;
  /** The two lists are empty because this person sees numbers and not people. */
  peopleHidden?: true;
  /** A draft again since it went out: the numbers without the words. */
  wordsHidden?: true;
};

// ---------------------------------------------------------------------------------------------
// The composer's write path (§2.4, AC-B4, AC-B6) — mirrors apps/api/src/domain/broadcast/**
// ---------------------------------------------------------------------------------------------

export type LintSeverity = 'block' | 'warn' | 'info';

/** One finding from the server-authoritative lint (`filterLint.ts`). `message` is the Hebrew
 * "what · why · fix" sentence, the three parts joined by ` · ` — see `splitLintMessage`. */
export type LintFinding = {
  rule: string;
  severity: LintSeverity;
  message: string;
  detail?: Record<string, unknown>;
};

/** AC-B6's three duties, computed from what the message actually contains (never a settings flag). */
export type LintLabelling = {
  advertisingLabel: boolean;
  senderIdentification: boolean;
  optoutInstructions: boolean;
};

export type LintOutcome = {
  findings: LintFinding[];
  blocking: LintFinding[];
  warnings: LintFinding[];
  status: 'pass' | 'warn';
  /** False when any blocking finding is present — the composer's disabled `שליחה`. */
  sendable: boolean;
  labelling: LintLabelling;
};

/** The draft row, as `POST /api/broadcasts`, `PATCH /api/broadcasts/:id` and the `broadcast` half
 * of a schedule outcome all return it — `domain/broadcast/compose.ts`'s `BroadcastRow`. */
/** Parts of a designed draft that were begun and not finished, by their place in the whole message. Never sent. */
export type Unfinished = { frame?: Omit<EmailDesign, 'blocks'>; blocks: { at: number; block: DesignBlock }[] };

export type DraftBroadcast = {
  id: string;
  subject: string;
  bodyText: string;
  bodyHtml: string | null;
  status: BroadcastSummary['status'];
  lintStatus: 'unchecked' | 'warn' | 'pass';
  lintFindings: LintFinding[];
  lintWarningsAcknowledged: boolean;
  hasAdvertisingLabel: boolean;
  hasSenderIdentification: boolean;
  hasOptoutInstructions: boolean;
  isSelfTest: boolean;
  scheduledAt: string | null;
  recipientCount: number;
  /** FT-2: `null` = not chosen, never "everyone". */
  audienceKind?: 'all' | 'group' | null;
  audienceGroupId?: string | null;
  contentDigest?: string;
  /** Blocks. When present, `bodyText` is derived by the server and is never edited directly. */
  design?: EmailDesign | null;
  unfinished?: Unfinished | null;
  contentVersion?: number;
  subjectB?: string | null;
  automationId?: string | null;
  /** FT-2: made by the assistant. Absent = false. */
  aiAssisted?: boolean;
};

export type ScheduleRefusalReason =
  | 'lint_blocking' | 'warnings_not_acknowledged' | 'labelling_incomplete'
  // Subscription billing (`docs/06-prd-subscription-billing.md` §5.2–§5.4).
  | 'billing_inactive' | 'trial_review_pending' | 'subscriber_limit_exceeded' | 'send_quota_exceeded';

/** The numbers a billing refusal carries, for the composer to name them. */
export type BillingRefusal =
  | { reason: 'billing_inactive'; state: string }
  | { reason: 'trial_review_pending' }
  | { reason: 'subscriber_limit_exceeded'; active: number; ceiling: number; planLimit: number }
  | { reason: 'send_quota_exceeded'; needed: number; remaining: number; resetsAt: string };

/** `POST /api/broadcasts/:id/schedule` — a refusal is a 200 carrying `ok: false`, not an HTTP
 * error (`compose.ts`: "a refusal is a return value, not a throw"). Only a state conflict
 * (already scheduled, broadcast gone) reaches the client as a 409. */
export type ScheduleOutcome =
  | { ok: true; broadcast: DraftBroadcast; sendAt: string; jobId: string | null; lint: LintOutcome }
  | { ok: false; reason: ScheduleRefusalReason; lint: LintOutcome; billing?: BillingRefusal }
  /** Refused before the lint ran (the audience, or a stale digest): there is no lint to show. */
  | { ok: false; reason: 'audience_unchosen' | 'audience_group_unusable' | 'audience_empty' | 'content_changed'; lint?: undefined; billing?: undefined };

export type CancelOutcome = { cancelled: boolean; alreadySent: number };

export type FileSummary = {
  id: string; name: string; sizeBytes: number; contentType: string | null;
  createdAt: string; status: 'active' | 'deleted'; recipientCount: number; hasPublicLink: boolean;
  /** Off the owner's list; links and request addresses still work. */
  hidden?: boolean;
  /** An editor added it and no owner approved it yet: it has no link and no request address. */
  waiting?: { addedBy: string | null } | null;
  /**
   * Drive connection tier, UX §4.1 — additive. Which store the file's live copy actually lives in:
   * `'customer_drive'` / `'central'` for a private-share file, `null` for one that has only ever
   * gone out as an attachment (§4.1: "a file that only ever goes out as an attachment has no Drive
   * home to badge" — the closed two-value badge set never renders for this case).
   */
  driveSource: 'customer_drive' | 'central' | null;
};

/** AppSec L-3: `GET /api/files`'s additive usage-against-quota field — see `domain/dashboard/files.ts`. */
export type FileUsage = { bytesUsed: number; bytesQuota: number; fileCount: number; fileCountLimit: number };

/**
 * `GET /api/files` — the list plus the tenant's current usage against the upload quota.
 *
 * `driveEverConnected` is UX §4.1's whole gating rule made a field: the badge column renders only
 * for a tenant that has connected a Drive account at least once, ever (including one currently
 * disconnected) — a tenant who never opens the feature sees nothing new here, additive field.
 */
export type FilesListResponse = { files: FileSummary[]; total?: number; usage: FileUsage; driveEverConnected: boolean };

export type FileDetail = FileSummary & {
  paths: {
    publicLink: { url: string; audience: 'filtered_internet' } | null;
    requestAddress: { address: string; audience: 'email_only' } | null;
  };
  readiness: 'ready' | 'email_only' | 'link_only' | 'none';
};

/** `POST /api/files` — `domain/files/upload.ts`'s `UploadResult`, plus the file detail and its
 * ledger summary so the response IS the block "exactly as the files screen expects" (dashboard.ts
 * route comment). `steps.publicLink` is the one that can read `skipped_disabled` (the filtered-
 * internet lane is off for this tenant — the "no Button A" case) or `failed` (a transient error;
 * step 1 and 3 never fail independently — the upload itself would have thrown). */
export type UploadResult = {
  file: FileDetail;
  summary: { recipients: number; denied: number; pending: number };
  steps: { stored: 'ok'; publicLink: 'ok' | 'skipped_disabled' | 'failed' | 'waiting'; requestAddress: 'ok' | 'waiting' };
  publicLinkError: string | null;
};

export type FileLedgerRow = {
  id: string; at: string; fileId: string; fileName: string; requesterEmail: string;
  dmarc: string; trustBasis: string; decision: string;
  /**
   * `note?.startsWith('copy:')` is the existing rotation convention (§2.7's `עותק 2`). Drive
   * connection tier UX §4.3 adds a SECOND value to this same free-form column for the fallback-
   * delivery ledger row: `'drive_fallback'` exactly (no suffix data needed, unlike `copy:{n}`) —
   * chosen to extend the established prefix convention rather than invent a second field, since
   * architecture §3.1 names the underlying signal (`degradedFrom: 'customer_drive'` on the audit
   * detail) but not the ledger `note` string itself. Confirm the literal value with
   * backend-engineer; `FileLedgerTable`'s renderer is the one place this constant lives.
   */
  note: string | null; revocable: boolean;
  /** Release-UI gap list item 3: distinct from `trustBasis` (the requester's trust class) — this
   *  is whether the row's evidence is a genuine DMARC pass or an operator override. MUST be
   *  rendered instead of `dmarc` alone for the identity badge: the fail-closed interlock
   *  quarantines regardless of the real verdict, so an `operator_release` row's `dmarc` can
   *  legitimately read `'pass'` — see `docs/32-api.md` §7. */
  authTrustBasis: 'dmarc_verified' | 'operator_release';
};

export type FileLedger = {
  summary: { recipients: number; denied: number; pending: number };
  rows: FileLedgerRow[];
};

export type InboundRow = {
  id: string; receivedAt: string; fromAddress: string | null; recipient: string;
  subject: string | null; intent: string | null;
  status: 'received' | 'processing' | 'processed' | 'quarantined' | 'dropped';
  dmarc: string; bodyPurged: boolean;
};

/** Gap list item 2 — `{ userId, displayName, email }`, resolved off a bare `released_by`/
 *  `released_by_user_id` uuid via a tenant-scoped `users` join (`docs/32-api.md` §5/§8). */
export type ReleasedByUser = { userId: string; displayName: string; email: string };

export type InboundData = {
  all: InboundRow[];
  /**
   * RT3-03 (fix round 6A): `quarantineId` (`inbound_quarantine.id`) is the ONLY id
   * `/api/inbound/quarantine/:id/release|dismiss` and the bulk-release filter accept — `id` stays
   * `inbound_messages.id` for backward compatibility with `InboundRow`. A future release/dismiss
   * affordance on this screen MUST read `quarantineId`, never `id` — see `docs/32-api.md` §8.
   *
   * Gap list item 1 (migration 0180): `releasedAt`/`dismissedAt`/`releaseOutcome` are the row's
   * OWN persisted disposition, additive to the `id`/`quarantineId` contract above — a reload now
   * shows the same thing the session that performed the action already showed, instead of only
   * `pages/Inbound.tsx`'s own session-local `disposition` map (which stays, as a same-session
   * fallback for the instant between a release/dismiss response and this list's next refetch).
   */
  quarantine: (InboundRow & {
    quarantineId: string; reason: string; quarantinedAt: string;
    releasedAt: string | null;
    dismissedAt: string | null;
    releasedBy: ReleasedByUser | null;
    releaseOutcome: { intent: string; detail: string } | null;
  })[];
  approvals: {
    id: string; requestedAt: string; requesterEmail: string; fileId: string;
    fileName: string; dmarc: string; trustBasis: string;
    /** RT3-02 (fix round 6A): distinguishes a released row from a real DMARC-verified one — see
     *  `docs/32-api.md` §8. MUST be rendered instead of `dmarc` alone (gap list item 3). */
    authTrustBasis: 'dmarc_verified' | 'operator_release';
    releasedByUserId: string | null; releasedAt: string | null;
    /** Gap list item 2: `releasedByUserId` resolved to a name. */
    releasedBy: ReleasedByUser | null;
  }[];
  footnote: { droppedAtEntry: number; windowDays: number };
};

// ---------------------------------------------------------------------------------------------
// Quarantine release / dismiss / bulk-release / diagnostics (RT3-03, fix round 6A) —
// docs/32-api.md §8. Release is an AUDITED OPERATOR OVERRIDE (Round 11 RT3-03 product decision),
// never a plain "trust this address" toggle — see `docs/design/13-orchestrator-decisions.md`.
// ---------------------------------------------------------------------------------------------

/**
 * The 200-body union `POST /api/inbound/quarantine/:id/release` returns. A purged body, an
 * already-dismissed row, an address that no longer resolves, or an unknown id all arrive as a
 * 409/404 `ApiError` instead (`docs/32-api.md` §8) — NOT part of this union.
 *
 * `detail` on `released` is one of `dispatch()`'s internal handler-result codes
 * (`apps/api/src/domain/inbound/pipeline.ts`, e.g. `confirmation_queued`, `file_confirmed`,
 * `already_active`) — a machine code, not a Hebrew sentence, and NOT documented in `docs/32-api.md`
 * (a contract gap: its exact enumeration had to be read out of the handler source). The renderer
 * maps the codes this build found and falls back to the raw string for anything unmapped, rather
 * than swallowing an unrecognised result silently.
 */
export type QuarantineReleaseOutcome =
  | { kind: 'released'; intent: string; detail: string }
  | { kind: 'already_released'; releasedAt: string }
  | { kind: 'rate_limited'; scopes: string[] };

export type QuarantineDismissOutcome =
  | { kind: 'dismissed' }
  | { kind: 'already_dismissed' };

/** One row of a bulk release's outcome — the SAME union a single `/release` call can produce,
 * plus the dispositions that can only happen when a whole window is swept at once (a row already
 * gone, or disposed of by someone else, between the eligibility scan and this row's turn). */
export type BulkReleaseRowOutcome =
  | QuarantineReleaseOutcome
  | { kind: 'not_found' }
  | { kind: 'body_purged' }
  | { kind: 'already_dismissed' }
  | { kind: 'address_no_longer_resolves' };

/**
 * `POST /api/inbound/quarantine/release` — RT3-03's bulk form, capped at `BULK_RELEASE_CAP` (200).
 *
 * `eligible` is NOT a true count beyond the cap: the server queries `LIMIT 201` to decide
 * `capped` cheaply, so when `capped` is true `eligible` reads exactly 201 regardless of how many
 * rows actually matched — never render it as an exact total in that case (§32-api.md §8's own
 * "may exceed rows.length when the cap was hit" note, read precisely).
 */
export type BulkReleaseResult = {
  eligible: number;
  rows: { quarantineId: string; outcome: BulkReleaseRowOutcome }[];
  capped: boolean;
};

/** `GET /api/inbound/diagnostics` — PROVIDER-sourced ids only; the trusted bucket. */
export type AuthservIdProvenance = {
  authservId: string;
  source: 'provider_field' | 'provider_header';
  messageCount: number;
  distinctSenderDomains: number;
  /**
   * True only when EVERY `provider_field` message carrying this id was also accompanied by an
   * agreeing `Authentication-Results` HEADER. `false` is the runbook §2 step (d) alarm — "field-only
   * passes, no corroborating header ever" — and settles nothing by itself; only the live forged-
   * header test (runbook §2 step (e)) can.
   */
  headerCorroborated: boolean;
};

/** The untrusted mirror — ids read back out of REJECTED sender text. Never provider evidence;
 * the runbook says explicitly never to configure the trusted authserv id from this bucket. */
export type ClaimedAuthservId = {
  authservId: string;
  messageCount: number;
  distinctSenderDomains: number;
};

export type QuarantineDiagnostics = {
  windowHours: number;
  total: number;
  /** Keyed by `would_have_been` (`pass`/`fail`/`absent`/`unparseable`/`injection_suspected`) or
   * `'unknown'` for a row predating this diagnostic. */
  counts: Record<string, number>;
  observedAuthservIds: AuthservIdProvenance[];
  claimedBySendersUntrusted: ClaimedAuthservId[];
  configuredAuthservId: string;
  /** RT4-01 rule 3 (fix round 7A): the deployment's real `INBOUND_AUTHRESULTS_VERIFIED` —
   *  bulk release (`POST /api/inbound/quarantine/release`) refuses with `409
   *  bulk_requires_verified_authresults` while this is `false`. */
  authresultsVerified: boolean;
};

export type SettingsView = {
  tenant: {
    id: string; slug: string; displayName: string; ownerEmail: string;
    consentMode: 'double_opt_in' | 'single_opt_in';
    unknownRequesterPolicy: 'confirm' | 'allow';
  };
  settings: {
    senderIdentityLine: string; commercialLabel: boolean;
    unsubscribeIntro: string; welcomeText: string | null;
    /** D9 — built. Asia/Jerusalem local hour, 0-23; default true / 8. */
    digestEnabled: boolean; digestHourLocal: number;
    website: string; address: string; phone: string; contactPerson: string; timezone: string;
    notifyDone: boolean; notifyNewSubscribers: boolean; notifyImport: boolean; notifyTrouble: boolean;
    askReason: boolean;
  };
  consentModeEditable: false;
  unsubscribeCore: string;
  addresses: { kind: 'subscribe' | 'bare'; address: string }[];
  pendingReplyTo: { proposed: string; expiresAt: string } | null;
};

// ---------------------------------------------------------------------------------------------
// Customer-connected Google Drive (docs/design/17-drive-connection-architecture.md,
// docs/design/18-drive-connection-ux.md) — the opt-in tier from Round 13 / FD-1.
//
// `apps/api` has no `domain/integrations/**` yet (backend-engineer builds it in parallel): the
// types below are written from the ARCHITECTURE DOC's contract, not from server code, per this
// change's own brief ("build against that contract, not against their in-progress code"). Two
// deliberate departures from the doc's own prose, both flagged in the handoff report rather than
// silently assumed:
//
//  1. **camelCase, not the doc's `account_email`/`files_still_central` spelling.** Every other
//     type in this file mirrors `domain/dashboard/**` in camelCase (`FileUsage.bytesUsed`, not
//     `bytes_used`) even where the architecture prose for THAT feature used snake_case for
//     readability — the JSON wire format across this whole app is camelCase. Applying the doc's
//     literal spelling here would be the one endpoint in the product that breaks the pattern.
//  2. **`accountType` is additive to architecture §1.2's GET row** (which lists only
//     `connected`/`account_email`/`status`/`connected_at`/`last_error_code`/
//     `files_still_central`). It is required by `13-orchestrator-decisions.md` Round 13's BINDING
//     R13-2 reconciliation (derive personal/workspace from the OAuth `hd` claim; UX §3.1 places
//     three sentences on it) — R13-2 is where this field's existence comes from, §1.2's row simply
//     predates it. Confirm the exact key name with backend-engineer; this is the one point in this
//     file that is inferred from a binding decision rather than read off an enumerated response.
// ---------------------------------------------------------------------------------------------

export type DriveAccountStatus = 'active' | 'degraded' | 'revoked' | 'retired';
export type DriveAccountType = 'personal' | 'workspace';

export type DriveConnection = {
  connected: boolean;
  /** `null` only when never connected. */
  status: DriveAccountStatus | null;
  accountEmail: string | null;
  /**
   * R13-2: derived server-side from the OAuth `hd` claim (present only for a Workspace-hosted
   * account). `null` when not connected, OR when the partial-consent path (UX §6.2 — the owner
   * declined the `openid`/`email` scope) left identity undetermined: §6.2's own copy says "we
   * cannot show which address this is connected to", which the honest reading extends to account
   * type too, rather than guessing personal by default.
   */
  accountType: DriveAccountType | null;
  connectedAt: string | null;
  lastErrorCode: string | null;
  /** Architecture §4: convergence count, not a migration — UX §3's `files_still_central` line. */
  filesStillCentral: number;
};

export type DriveConnectResponse = { authorizeUrl: string; expiresAt: string };

/**
 * The OAuth-return outcome the settings screen must render immediately (UX §6.1, §6.2, §6.7).
 *
 * CONTRACT GAP, flagged in the handoff report: architecture §1.2/§7 control 2 says the callback
 * replies `303` to "a fixed internal path" with **no `returnTo` parameter** (that is the
 * open-redirect control), but the doc never names how the OUTCOME itself reaches that page. Since
 * UX §6 requires seven distinct renderings on return and most of them (denied, scope-refused,
 * admin-blocked) leave no persisted row to distinguish from "never connected", SOME signal must
 * travel with the redirect. Assumed here: a `drive` query parameter on `/settings`, mirroring this
 * app's existing convention of encoding screen state in the query string
 * (`/subscribers?status=BOUNCED`) rather than a new mechanism. `parseDriveConnectOutcome` in
 * `components/drive.tsx` is the ONE place this assumption lives, so re-pointing it at whatever
 * backend-engineer actually sends is a one-function change, not a rewrite.
 */
export type DriveConnectOutcome =
  | 'connected' | 'denied' | 'scope_refused' | 'partial_consent' | 'admin_blocked'
  // RT6-03/R15-3 (`docs/review/35-red-team-drive-pass2.md`): architecture §1.6's "this Google
  // account already backs another tenant" refusal.
  | 'already_connected' | 'error';

export type SelfTestState = {
  armedAt: string | null;
  subscribeAddress: string;
  ownerEmail: string;
  status: 'idle' | 'waiting' | 'running' | 'complete' | 'blocked';
  lines: {
    at: string; step: string; address: string | null;
    sentMessageAuditId: string | null; detail: Record<string, unknown>;
  }[];
};

// ---------------------------------------------------------------------------------------------
// FT-2 Phase 1: import. Mirrors apps/api/src/http/routes/imports.ts and
// domain/import/service.ts `batchView`. Recipient data only ever travels between this screen and
// those routes: nothing here is sent to the assistant or to any LLM.
// ---------------------------------------------------------------------------------------------

export type ImportStatus =
  | 'uploaded' | 'parsing' | 'failed' | 'staged' | 'mapped' | 'ready'
  | 'committing' | 'committed' | 'halted' | 'expired' | 'cancelled';

export type ConsentBasis = 'paper_form' | 'existing_customers' | 'event_signup' | 'other';

export type ImportMapping = {
  email: number; name: number | null; group: number | null; groupName?: string | null;
  /** Columns that go into the owner's own fields. */
  fields?: { fieldId: string; column: number }[];
};

export type ImportBatch = {
  /** It says "working" but no job is: it failed, and can be run again. */
  stalled?: boolean;
  /** {fieldId: cells that could not be read}. */
  fieldIssues?: Record<string, number>;
  /** The owner clicked "import", and it waits for our approval of the account. It goes on by itself. */
  waitingForApprovalSince?: string | null;
  /** The pace of the invitations. Absent from a list of batches. */
  invites?: { plan: { first: number; later: number; laterAfterHours: number } | null; notInvited: number; nextInviteAt: string | null };
  /** When the owner put the file's details on people who were already on the list. */
  fieldsUpdatedAt?: string | null;
  id: string;
  filename: string | null;
  sheetCount: number | null;
  encodingOverride: 'utf-8' | 'windows-1255' | null;
  /** First rows of the file (cells cut at 80 characters); only while staged or mapped, and only from GET /:id. */
  sample?: string[][];
  source: string;
  status: ImportStatus;
  errorCode: string | null;
  rowCount: number;
  detectedEncoding: string | null;
  headers: string[] | null;
  mapping: ImportMapping | null;
  /** Owner-facing class counts. `not_invitable` is the merged R1 class. */
  counts: Record<string, number>;
  suggestedMapping: ImportMapping | null;
  /** Columns whose heading is the name of an own field. Only while there is no mapping yet, and only from GET /:id. */
  suggestedFields?: { fieldId: string; column: number }[];
  reviewDigest: string | null;
  consentBasis: ConsentBasis | null;
  readyAt: string | null;
  readyExpiresAt: string | null;
  stagedExpiresAt: string;
  committedAt: string | null;
  haltedAt: string | null;
  haltReason: 'bounce' | 'objection' | 'operator' | null;
  progress: {
    invitesScheduled: number; invitesSent: number; confirmed: number; objections: number;
    bounces: number; estimatedFinishAt: string | null;
  };
  commitEnabled: boolean;
  createdAt: string;
};

export type ImportConfig = {
  commitEnabled: boolean;
  xlsxEnabled: boolean;
  stagedTtlHours: number;
  readyTtlDays: number;
  maxRows: number;
  maxBytes: number;
  maxBytesXlsx?: number;
  consentBasisOptions: ConsentBasis[];
  attestationVersion: number;
  attestationText: string;
  inviteGraceMinutes?: number;
  pendingTtlDays?: number;
};

export type ImportRow = {
  rowNo: number; email: string | null; name: string | null; group: string | null; class: string;
  /** An owner-excluded row stays in the `new` list so it can be put back. */
  excluded: boolean;
  duplicateOfRow: number | null;
};
export type ImportRowsPage = { rows: ImportRow[]; page: number; pageSize: number; total: number };

export type GroupEntry = { value: string; count: number; reserved: boolean; existing: boolean; skipped: boolean; closed?: 'archived' | 'smart' | null };

export type GroupUse = { how: string; id: string; name: string | null; status: string | null; at: string | null; blocksDelete: boolean };
export type GroupUses = { uses: GroupUse[]; sentTo: number; canDelete: boolean; digest: string };

export type ManualPreview = { email: string; name: string | null; class: string; reviewDigest: string };

/**
 * `POST /api/imports` — multipart, one `file` field. Same hand-built request as `uploadFile`
 * (FormData sets its own boundary), different route and response.
 */
export async function uploadImportFile(file: File): Promise<ImportBatch> {
  const body = new FormData();
  body.append('file', file, file.name);
  // The client's declaration of what it sends: the server refuses a CSV at the CSV cap before buffering.
  const kind = file.name.toLowerCase().endsWith('.xlsx') ? 'xlsx' : 'csv';

  let response: Response;
  try {
    response = await fetch(`/api/imports?kind=${kind}`, {
      method: 'POST',
      headers: pageHeaders(true),
      credentials: 'same-origin',
      body,
    });
  } catch (cause) {
    throw new ApiError(0, 'offline', 'network request failed', { cause: String(cause) });
  }

  const text = await response.text();
  let payload: unknown = null;
  if (text.length > 0) {
    try { payload = JSON.parse(text); } catch { payload = null; }
  }
  if (!response.ok) {
    const errBody = (payload ?? {}) as Record<string, unknown>;
    throw refusal(response.status, errBody, response.statusText);
  }
  return payload as ImportBatch;
}

// ---------------------------------------------------------------------------------------------
// FT-2 Phase 2: groups, templates, test sends, the review-bound send.
// Mirrors apps/api/src/domain/{groups,templates,testsend}/service.ts and the dashboard review route.
// ---------------------------------------------------------------------------------------------

export type GroupView = {
  /** Drafts aimed at this group: they lose their audience if it is deleted (S-3). Absent until the API sends it. */
  draftsTargeting?: number;
  id: string;
  name: string;
  nameOrigin: 'owner_typed' | 'assistant' | 'import_value';
  createdByAssistant: boolean;
  /** `false` = an assistant proposal the owner has not saved: it cannot be chosen as an audience. */
  ownerSaved: boolean;
  createdAt: string;
  archivedAt: string | null;
  members: number;
  active: number;
  pending: number;
  /** Only on `GET /api/groups/:id`: who would really receive, and the digest to save an assistant group. */
  sendable?: number;
  contentDigest?: string;
  /** Smart group: the rule decides the members; hand edits are refused (`409 group_is_smart`). */
  rule?: GroupRule | null;
  ruleSyncedAt?: string | null;
};

export type GroupMemberRow = {
  subscriberId: string; email: string; status: string; addedAt: string; source: 'import' | 'manual' | 'rule' | 'form' | 'preference';
};
export type GroupMembersPage = { rows: GroupMemberRow[]; total: number; page: number };

export type MembershipEffect = {
  added: number; alreadyIn: number; removed: number; notIn: number; addActive: number; addPending: number;
};
export type MembershipPreview = { groupId: string; effect: MembershipEffect; reviewDigest: string };

export type TemplateView = {
  id: string;
  name: string;
  subject: string;
  bodyText: string;
  design?: EmailDesign | null;
  contentVersion: number;
  lintStatus: 'unchecked' | 'warn' | 'pass';
  lintFindings: LintFinding[];
  assistantDraft: boolean;
  createdByAssistant: boolean;
  derivedFromTemplateId: string | null;
  createdAt: string;
  updatedAt: string;
  lastUsedAt: string | null;
  contentDigest: string;
};

export type TemplateSaved = { template: TemplateView; warnings: LintFinding[] };

export type TestSendStatus = 'queued' | 'sent' | 'failed';
export type TestSource = 'draft' | 'template' | 'neutral';
export type TestSendView = {
  id: string; sourceKind: TestSource; status: TestSendStatus; requestedAt: string;
  sentAt: string | null; failedAt: string | null; failureCode: string | null; confirmedAt: string | null;
  /** The address it really went to (null until sent). */
  sentTo: string | null;
};
export type TestAddress = { id: string | null; email: string; kind: 'login' | 'verified' };
export type TestAddresses = {
  addresses: TestAddress[];
  /** Not known for an editor: they are told when the limit is reached. */
  limits: { perHour: number; perDay: number; hourRemaining: number; dayRemaining: number } | null;
};

export type AudienceKind = 'all' | 'group';
export type AudienceChoice = { kind: AudienceKind | null; groupId: string | null };

/** `GET /api/broadcasts/:id/review`: the one payload the send modal renders from. */
export type BroadcastReview = {
  id: string;
  status: BroadcastSummary['status'];
  contentVersion: number;
  contentDigest: string;
  /** FT-2: made by the assistant (survives edits). Absent = false. */
  aiAssisted?: boolean;
  /** Why a `paused` broadcast was paused at send time; absent otherwise. */
  pausedReason?: string | null;
  /** See `BroadcastSummary.resumable`. */
  resumable: boolean;
  alreadyReceived: number;
  remaining: number;
  subject: string;
  bodyText: string;
  bodyHtml: string | null;
  design?: EmailDesign | null;
  unfinished?: Unfinished | null;
  subjectB?: string | null;
  /** The owner's private name. Never sent to anyone. */
  internalName?: string | null;
  automationId?: string | null;
  /** Now is Shabbat or a festival: a send confirmed now waits until this moment. */
  restUntil?: string | null;
  sendLockedAt: string | null;
  ready?: Handover['ready']; returned?: Handover['returned'];
  fromTemplateId: string | null;
  /** How long this send takes at today's limit. */
  pace?: { days: number | null; today: number; perDay: number; ahead: number; people: number; dailyLimit: number; finishAt: string | null };
  audience: {
    kind: AudienceKind | null; groupId: string | null; groupName: string | null; groupArchived: boolean;
    /** The chosen group was deleted: the draft has NO audience and the owner must choose (S-3). */
    groupGone?: boolean;
    choiceRequired: boolean; sendable: number;
    /** Counts of people left out, by reason (an object, not a number). */
    excluded: { pending: number; unsubscribed: number; bounced: number; suppressed: number; test: number; notChosen?: number; paused?: number };
  };
};

/** The pre-lint refusals `schedule` returns as `{ ok: false, reason }` with no lint attached. */
export type AudienceRefusalReason = 'audience_unchosen' | 'audience_group_unusable' | 'audience_empty';

/** A draft an editor called ready for an owner, or one the owner gave back. */
export type Handover = { ready: { at: string; by: string | null } | null; returned: { at: string; by: string | null; note: string | null } | null };

/** `GET /api/templates`: the list plus what a NEW template is written around. */
export type TemplateList = { templates: TemplateView[]; footerPreview: string; senderIdentificationConfigured: boolean };

// ---------------------------------------------------------------------------------------------
// Email designer, smart groups, automations, reports (docs/design/26-email-designer-and-growth.md).
// Mirrors apps/api/src/domain/{design/model,groups/rules,automations/service,dashboard/reports}.ts.
// ---------------------------------------------------------------------------------------------

export type PaletteId = 'navy' | 'forest' | 'wine' | 'gold' | 'teal' | 'plum' | 'slate' | 'royal'
  | 'sky' | 'olive' | 'brick' | 'berry' | 'ink' | 'cream';
export type PictureFacts = { pictureId: string; sha256: string; width: number; height: number; bytes: number; kind: 'jpeg' | 'png' };
export type PictureRef = PictureFacts & { alt: string };
export type PictureView = {
  id: string; name: string; altText: string; contentType: string; width: number; height: number; sizeBytes: number; sha256: string; createdAt: string; usedIn: number;
};
export type PictureList = { pictures: PictureView[]; total: number; hasMore: boolean; limits: { pictureBytes: number; messageBytes: number; perTenant: number; sendable: boolean } };
export type PictureUse = { kind: 'broadcast' | 'template' | 'brand' | 'form'; id: string; title: string; status: string | null };
export type PictureDetail = { picture: PictureView; uses: PictureUse[]; usesTotal: number };
export type Brand = Pick<EmailDesign, 'palette' | 'accent' | 'font' | 'masthead'> & { logo: PictureFacts | null };
export type BrandAnswer = { brand: Brand; saved: boolean };
export type BlockAudience = { groupId: string; mode: 'in' | 'not_in' } | null;
export type HeroLook = 'dark' | 'light' | 'frame' | 'side';
/** `band`, `look` and `shape` are left out where a block is ordinary, as it is stored. */
type BlockOf<K extends string, F> = { id: string; type: K; showTo: BlockAudience; band?: 'tint' } & F;
export type DesignBlock =
  | BlockOf<'hero', { kicker: string; title: string; subtitle: string; picture?: PictureRef; look?: HeroLook }>
  | BlockOf<'heading', { text: string; level: 1 | 2; align: 'start' | 'center'; look?: 'rule' }>
  | BlockOf<'text', { text: string; align: 'start' | 'center'; size: 'small' | 'normal' | 'large' }>
  | BlockOf<'list', { style: 'bullet' | 'check' | 'number'; items: string[] }>
  | BlockOf<'button', { label: string; action: 'link' | 'reply'; url: string; replySubject: string; style: 'solid' | 'outline'; shape?: 'pill' | 'wide' }>
  | BlockOf<'callout', { title: string; text: string; tone: 'accent' | 'success' | 'warning' | 'neutral' }>
  | BlockOf<'product', { title: string; description: string; price: string; oldPrice: string; note: string; picture?: PictureRef }>
  | BlockOf<'coupon', { title: string; code: string; note: string }>
  | BlockOf<'event', { title: string; date: string; time: string; place: string; note: string }>
  | BlockOf<'columns', { columns: { title: string; text: string }[] }>
  | BlockOf<'quote', { text: string; author: string }>
  | BlockOf<'divider', { look?: 'short' | 'dots' }>
  | BlockOf<'prices', { title: string; rows: { name: string; note: string; price: string }[] }>
  | BlockOf<'details', { title: string; rows: { label: string; value: string }[] }>
  | BlockOf<'steps', { title: string; rows: { title: string; text: string }[] }>
  | BlockOf<'stats', { rows: { value: string; label: string }[] }>
  | BlockOf<'spacer', { size: 'small' | 'medium' | 'large' }>
  | BlockOf<'file', { fileId: string; name: string; sizeText: string; requestAddress: string }>
  /** `picture` is absent only in the editor, until one is chosen; such a block is never sent. */
  | BlockOf<'picture', { picture?: PictureRef; size: 'full' | 'medium' | 'small'; caption: string; url: string }>
  | BlockOf<'pictureText', { picture?: PictureRef; side: 'start' | 'end'; title: string; text: string; url: string }>;
export type BlockType = DesignBlock['type'];
export type EmailDesign = {
  version: 1; palette: PaletteId; accent: string | null; font: 'modern' | 'classic'; masthead: boolean; logo?: PictureFacts; preheader: string; blocks: DesignBlock[];
};
export type GalleryCategory = 'sale' | 'food' | 'books' | 'event' | 'season' | 'news' | 'community' | 'giving' | 'learning' | 'service' | 'welcome' | 'work';
/** `find`: more words a ready design is searched by. `blocks`: how many parts it has. */
export type GallerySummary = { key: string; name: string; category: GalleryCategory; subject: string; find: string; blocks: number };
export type GalleryList = { items: GallerySummary[]; branded: boolean };
export type GalleryItem = GallerySummary & { design: EmailDesign; spots: string[]; branded: EmailDesign | null };

/** What a smart group and the list's filter ask about a person. The server's list: apps/api/src/domain/groups/conditions.ts. */
export type CountOp = 'at_least' | 'at_most' | 'exactly';
export type RuleCondition =
  | { kind: 'joined'; op: 'within' | 'before' | 'ago'; days: number }
  | { kind: 'joined'; op: 'between'; from: string | null; to: string | null }
  | { kind: 'group'; op: 'in' | 'not_in'; groupId: string }
  | { kind: 'groups'; op: 'any' | 'all' | 'none'; groupIds: string[] }
  | { kind: 'broadcast'; op: 'received' | 'not_received'; broadcastId: string }
  | { kind: 'mailed' | 'wrote'; op: 'within' | 'not_within'; days: number }
  | { kind: 'mail_count' | 'file_count' | 'bounce_count'; op: CountOp; count: number; days: number | null }
  | { kind: 'source'; op: 'is' | 'is_not'; value: 'inbound_email' | 'web_form' | 'import' | 'file' | 'hand' | 'api' }
  | { kind: 'import'; op: 'from' | 'not_from'; batchId: string }
  | { kind: 'form'; op: 'joined' | 'not_joined'; formId: string | null }
  | { kind: 'file'; op: 'requested' | 'not_requested'; fileId: string | null; days?: number }
  | { kind: 'automation'; op: 'started' | 'not_started' | 'inside' | 'finished'; automationId: string }
  | { kind: 'field'; op: string; fieldId: string; value?: string | number | string[] }
  | { kind: 'address'; op: string; value: string }
  | { kind: 'name'; op: string; value?: string }
  | { kind: 'topic'; op: 'chosen' | 'not_chosen' | 'left_out'; groupId: string }
  | { kind: 'choice'; op: 'paused' | 'not_paused' | 'general_off' | 'general_on' }
  | { kind: 'activity'; op: 'silent'; days: number };
export type RuleSet = { match: 'all' | 'any' | 'none'; conditions: RuleCondition[] };
/** One set of conditions, written plainly; or several, each a set of its own. */
export type GroupRule = RuleSet | { match: 'all' | 'any'; conditions: ({ kind: 'set' } & RuleSet)[] };
export type RuleOption = { id: string; name: string; gone: boolean };
export type RuleOptions = {
  groups: (RuleOption & { smart: boolean })[]; broadcasts: RuleOption[]; files: RuleOption[]; forms: RuleOption[]; automations: RuleOption[];
  imports: { id: string; name?: string | null; at: string; people: number; gone: boolean }[]; topics: RuleOption[]; pause: boolean;
};

export type TriggerKind = 'subscribed' | 'joined_group' | 'file_requested' | 'any_file_requested' | 'fixed_date' | 'yearly_date'
  | 'left_group' | 'field_set' | 'form_confirmed' | 'date_offset' | 'quiet';
export type FlowStepKind = 'message' | 'check' | 'add_to_group' | 'remove_from_group' | 'move_to_group' | 'set_field' | 'clear_field' | 'notify_owner';
export type LeftReason = 'removed' | 'left_group' | 'file' | 'group' | 'came_back' | 'field_changed' | 'date_changed' | 'active_again';
export type FlowCondition = {
  kind: 'file' | 'group' | 'message'; groupId: string | null; groupName: string | null; fileId: string | null; fileName: string | null;
  messageId: string | null; messageSubject: string | null;
};
/** The list is flat and already in the order things happen; a step in a path names its condition in `parentId`. */
export type AutomationStep = {
  id: string; kind: FlowStepKind; position: number; delayMinutes: number; parentId: string | null; path: 'yes' | 'no' | null;
  number: number | null; broadcastId: string | null; subject: string | null; designed: boolean;
  lintStatus: 'unchecked' | 'warn' | 'pass' | null; heldUntil: string | null;
  condition: FlowCondition | null; groupId: string | null; groupName: string | null; note: string | null;
  /** A move: out of this group, into `groupId`. */
  fromGroupId: string | null; fromGroupName: string | null;
  /** A step that sets or clears one of the owner's own fields. The value is as the field keeps it. */
  fieldId: string | null; fieldName: string | null; fieldKind: 'text' | 'date' | 'number' | null; fieldValue: string | null;
  sent: number; waiting: number; upcoming: number; skipped: number; left: Partial<Record<LeftReason, number>>; answers: { yes: number; no: number } | null;
  /** What it points at is archived or gone: the automation cannot be turned on like this. */
  broken: 'group' | 'file' | 'field' | 'message' | null;
};
export type AutomationExit = { kind: 'file' | 'group'; fileId: string | null; fileName: string | null; groupId: string | null; groupName: string | null; broken: boolean };
/** Why the messages of automations wait, when they do. */
export type SendingStop = 'approval' | 'inactive' | 'people' | 'quota';
/** What stands beside an automation on its own page: the mailing that holds its group still, and others that are on with the same start. */
export type AutomationBeside = { heldBy: { id: string; subject: string | null } | null; alsoOn: string[] };
export type AutomationView = {
  id: string; name: string; status: 'draft' | 'active' | 'paused';
  trigger: {
    kind: TriggerKind; groupId: string | null; groupName: string | null; fileId: string | null; fileName: string | null;
    at: string | null; fieldId: string | null; fieldName: string | null; people: number | null; byDate: boolean; maxRepeatMonths: number; /** Our own mail or time alone moves people across the edge of its smart group. */ movesByItself: boolean;
    fieldKind: 'text' | 'date' | 'number' | null; formId: string | null; formName: string | null;
    /** `field_set`: the value it was set to, `null` = any. `days`: after the date (before it when negative), or without a sign of life. */
    value: string | null; days: number | null; broken: boolean;
  };
  /** `null`: once per person. N: again when they come back, at most once in N months. */
  repeatMonths: number | null;
  exits: AutomationExit[]; activatedAt: string | null; createdAt: string; steps: AutomationStep[];
  people: { active: number; finished: number; left: number }; planLimitedAt: string | null; reviewDigest: string;
};
export type DateFieldOption = { id: string; name: string };
export type StepProblem = { broadcastId: string; position: number; reason: 'lint_blocking' | 'warnings_not_acknowledged' | 'labelling_incomplete'; findings: LintFinding[] };
export type FlowProblem = { stepId: string | null; code: 'group_unusable' | 'file_unusable' | 'message_unusable' | 'loop' | 'repeat_too_long'; through?: string[]; max?: number };
export type ActivateOutcome =
  | { ok: true; automation: AutomationView }
  | { ok: false; reason: 'no_steps' | 'trigger_unusable' | 'trigger_busy' | 'date_past' }
  | { ok: false; reason: 'steps_refused'; problems: StepProblem[] }
  | { ok: false; reason: 'flow_refused'; problems: FlowProblem[] };
export type TrialEntry = {
  stepId: string; kind: FlowStepKind; at: string; goesAt: string; result: 'happens' | 'yes' | 'no' | 'already' | 'not_now'; chosen: boolean;
};
export type Trial = {
  person: { subscriberId: string; email: string; name: string | null } | null; startsAt: string; entries: TrialEntry[]; stoppedBy: LeftReason | null;
};

export type ResultNumbers = { sent: number; bounced: number; complained: number; unsubscribed: number; fileRequests: number };
export type VariantResult = ResultNumbers & { variant: 'a' | 'b'; subject: string };
export type CopyOutcome = { broadcast: DraftBroadcast; droppedFiles: number; droppedConditions: number; groupId?: string };

// ---------------------------------------------------------------------------------------------
// The account: businesses, team, plan and usage, the bell (apps/api/src/http/routes/{team,account}.ts)
// ---------------------------------------------------------------------------------------------

export type Business = { id: string; name: string; role: Role; active: boolean };
export type TeamMember = { userId: string; email: string; displayName: string; role: Role; areas: Area[] | null; joinedAt: string; you: boolean };
export type TeamInvite = { id: string; email: string; role: Role; areas: Area[] | null; invitedBy: string | null; lastSentAt: string; expiresAt: string; expired: boolean };
/** `ownerAddress`: where the business's own mail goes, which names subscribers at times. */
export type TeamView = { members: TeamMember[]; invites: TeamInvite[]; ownerAddress: string };
export type InviteSeen = { businessName: string; role: Role; areas?: Area[]; hasAccount: boolean };
export type ApprovedMessage = { id: string; subject: string; kind: 'broadcast' | 'automation'; scheduledAt: string | null };
export type Notice = ActionStripCard & { latestAt: string; unread: boolean };
export type Notices = { items: Notice[]; unread: number };
export type BillingView = {
  enabled: boolean;
  state: 'trialing' | 'active' | 'past_due' | 'trial_expired' | 'suspended' | 'canceled';
  plan: { code: string; nameHe: string; priceAgorot: number; isTrial: boolean };
  period: { start: string; end: string };
  nextCharge: { at: string; amountAgorot: number; isRetry: boolean } | null;
  cancelAtPeriodEnd: boolean; paymentMethodLabel: string | null; hasPaymentMethod: boolean; trialSendsApproved: boolean | null;
  usage: {
    sends: { used: number; sent: number; reserved: number; limit: number };
    activeSubscribers: { count: number; limit: number; ceiling: number };
    storage: { usedBytes: number; limitBytes: number };
  };
};

/** `GET /api/sending-capacity`: today's use of the daily sending limit. */
export type SendingCapacity = {
  dailyLimit: number; reserved: number; usedToday: number; roomToday: number; perDay: number;
  waitingMail: number; committed: number; windowEndsAt: string;
  /** Days a mailing to the plan's largest list takes; `null` = the limit is zero. */
  fullListDays: number | null;
};
