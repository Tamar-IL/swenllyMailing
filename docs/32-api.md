# API — Swenlly System 1

The dashboard HTTP API as built, derived from `apps/api/src/http/routes.manifest.ts` and
`apps/api/src/http/routes/*.ts` — not from `docs/design/11-ux-flows.md`, which describes intent,
not the wire contract. Where this document and the code disagree, the code wins.

**Base URL:** `APP_BASE_URL` (e.g. `https://app.swenlly.com`). All dashboard routes are under
`/api/`; the two webhooks and the one-click unsubscribe route are not (they carry their own
unguessable path secrets instead of a session).

---

## 1. How every request is authenticated and scoped

Every `/api/**` route is declared as data in one manifest (`routes.manifest.ts` =
`AUTH_ROUTES ++ DASHBOARD_ROUTES`) and registered by one function (`http/kernel.ts`
`registerRoutes`). This is not tidiness — it is what makes tenant isolation checkable
mechanically: **every route carrying a `resourceParam` is driven by `test/acceptance/AC-D2.tenant-isolation.test.ts`
with tenant A's session against a resource id owned by tenant B**, and a route registered outside
this manifest fails `test/arch/routes.test.ts` — a new endpoint cannot quietly escape the
isolation test.

**The pipeline, in order — the order is the security property:**

1. **CSRF.** Every state-changing verb (`POST`/`PATCH`/`DELETE`) requires the
   `X-Swenlly-CSRF` header. With no session yet (login, reset), the header need only be
   *present* — an HTML form cannot set a custom header, and this server registers no CORS
   plugin, so a cross-origin `fetch` is stopped by a preflight it never answers. With a session,
   the header's value must **match** `csrfTokenFor(sessionKey, sessionSecret)` — returned by
   `/api/auth/login` and `/api/auth/me` as `csrfToken`.
2. **Session.** The `__Host-swenlly_sid` cookie (`HttpOnly`, `Secure` when `APP_BASE_URL` is
   https, `SameSite=Lax`) resolves through `sessions → users → tenant_members → tenant_id`.
   Sliding 14-day / absolute 90-day expiry, enforced in SQL.
3. **`ctx.tenant(fn)`.** Every session-authenticated handler receives a `tenant()` closure that
   opens `db.withTenant(principal.tenantId, fn)` — it takes **no tenant argument**. A tenant id
   never comes from a request body, query string, or header; a handler has no way to name a
   different tenant even adversarially. This is why a cross-tenant probe returns **404, not
   403** — the row is not hidden by a check the handler performs, it is invisible to the
   transaction the handler runs in.

**Error shape**, uniform across the whole API: `{ "error": "<code>", "message": "<text>", ...detail }`.
An *unexpected* error is always `500 { "error": "internal_error" }` with **no further detail** —
a stack trace or a Postgres constraint-violation message in a response body is a schema map handed
to an attacker for free.

---

## 2. Auth (public — no session required)

| Method | Path | Request | Response | Notes |
|---|---|---|---|---|
| `POST` | `/api/auth/login` | `{ email, password }` | `200 { ok: true, csrfToken }` + `Set-Cookie` | **No enumeration**: unknown address, wrong password, disabled account, and locked account all answer identically `401 { error: "invalid_credentials" }`. Per-IP gate (20 attempts / 15 min, in-process — see `docs/30-runbook.md` §1 `TRUST_PROXY` note) in front of a DB-resident per-account lockout with exponential backoff. `429 { error: "too_many_attempts" }` on the IP gate. |
| `POST` | `/api/auth/logout` | — | `200 { ok: true }` | Public on purpose — signing out must succeed even with an already-dead session, so an owner is never stuck holding an unclearable cookie. Revokes the session row (instant, not eventual) and clears the cookie. |
| `POST` | `/api/auth/reset/request` | `{ email }` | `200 { ok: true, minIntervalSeconds }` | **Always 200**, whether or not the address exists — a differing response would be a lead list. Enqueues a `send_dashboard_mail` job carrying an 8-digit one-time code; the code is **never** in the HTTP response, a log line, or an audit-detail field. |
| `POST` | `/api/auth/reset/confirm` | `{ email, code, newPassword }` | `200 { ok: true }` + clears the cookie | `400 { error: "invalid_code" }` (wrong/expired/already-used code, or a code that has burned its 5-attempt budget) or `400 { error: "weak_password" }` (safe to distinguish — it's a fact about what the caller typed, not about server state). Every existing session is revoked on success; the owner signs in fresh with the new password. |

---

## 3. Identity + header (session)

| Method | Path | Response | Notes |
|---|---|---|---|
| `GET` | `/api/auth/me` | `{ user: {id, email, displayName}, tenant: {id, slug, displayName, ownerEmail, consentMode}, addresses: {subscribe, bare}, csrfToken }` | The two inbound addresses (`cust-<slug>+subscribe@<domain>`, bare `cust-<slug>@<domain>`) ship with identity because the header needs them on every screen. `csrfToken` here is the one every subsequent state-changing call must send. |
| `GET` | `/api/heartbeat` | `Heartbeat` — see `docs/30-runbook.md` / `domain/dashboard/home.ts` | Polled by the header. Cheap by design: one indexed `max()`. `state: 'listening' \| 'stale' \| 'unknown'`, decided server-side so the header, the "quiet" card, and the self-test can never disagree about what "listening" means. |

---

## 4. Home

| Method | Path | Response shape | Notes |
|---|---|---|---|
| `GET` | `/api/home` | `{ counters: HomeCounters, heartbeat, actionStrip: ActionStripCard[], checklist: ChecklistState, lastActivityAt, consentMode }` | `HomeCounters = { active, pending, unsubscribed, bounced, total, broadcastsSent30d, filesSent30d }` — every status key is seeded to zero even with no rows, so an empty tab renders `0`, never `undefined`. `ActionStripCard.kind ∈ {quarantine, approvals, bounces, broadcast_failed, rate_limited}`. |
| `GET` | `/api/activity` | `{ events: FeedEvent[], nextCursor }` | Query: `category ∈ {subscribe, broadcast, file, blocked}` (optional), `cursor`, `limit` (default 40). `FeedEvent` carries `type` (a closed vocabulary — `subscribe.requested`, `file.shared`, `broadcast.cancelled`, … 21 total, including the Drive connection tier's `file.shared_fallback` — the SAME `file_share.granted` audit row, rendered as this distinct type when `detail.degradedFrom === 'customer_drive'`, never folded into `file.shared`), `dmarc`, `detail`, and `sentMessages: SentMessageRef[]` — every message the system sent as a *consequence* of this event, for the verbatim-echo disclosure below. **An `audit_log.action` with no entry in `domain/dashboard/feed.ts`'s `ACTION_MAP` is invisible on this endpoint** — a real, tracked failure mode (PRD §10 risk 3), not a cosmetic gap. |
| `GET` | `/api/activity/messages/:id` | resource: `audit` | `{ available: true, template, to, at, subject, textBody, fromName, fromAddress, replyTo }` or `{ available: false, template, to, at }` for a template this version of the code can no longer render | `:id` must match `^\d{1,19}$` (an `audit_log.id`) or `404`. **Re-renders** the message from its template id and timestamp using the same code path `send_mail` used — never reads a stored copy — so what the owner sees is provably what was sent, not a paraphrase that could drift. |

---

## 5. Subscribers

| Method | Path | Request | Response | Notes |
|---|---|---|---|---|
| `GET` | `/api/subscribers` | query: `status ∈ {ACTIVE,PENDING,UNSUBSCRIBED,BOUNCED}`, `q`, `cursor`, `limit` (default 50) | `{ rows: SubscriberRow[], nextCursor, total }` | `status` outside the closed set is `400`. `SubscriberRow.name` is **always `null`** — deliberately: the only candidate name is an attacker-controllable `From` display name, so the system never invents one. |
| `GET` | `/api/subscribers/:id` | resource: `subscriber` | `{ subscriber: SubscriberRow, proof: ConsentProof \| null, timeline }` | `:id` must be a UUID or `404`. |
| `GET` | `/api/subscribers/:id/consent-proof` | resource: `subscriber` | `{ proof: ConsentProof, tenant: {displayName, slug}, producedAt }` | AC-S3's printable evidence, on its own route because the owner may hand it to a third party as proof of consent. `ConsentProof` carries `requestFromAddress`/`requestDmarc`/`requestRawText` and the same for the confirmation, plus `retainUntil` and a computed `complete: boolean` ("if proof is missing, the UI's only suggestion is removal, never send anyway"). **RT3-02 fix (fix round 6A, migration 0161):** `ConsentProof` also carries `trustBasis: 'dmarc_verified' | 'operator_release'`, `releasedByUserId`, `releasedAt`. `requestDmarc`/`confirmationDmarc` now ALWAYS report the message's real verdict — an operator-released record shows `trustBasis: 'operator_release'` with `requestDmarc` possibly `'fail'` and `complete: true` only because the release itself is recorded; a client MUST render `trustBasis`/`releasedByUserId`/`releasedAt` INSTEAD OF a verified badge whenever `trustBasis !== 'dmarc_verified'` — printing "verified" for an override is exactly the laundering RT3-02 found. **`releasedBy` (release-UI gap list item 2):** `{ userId, displayName, email } | null`, resolved off `releasedByUserId` — before this it was a bare `users.id` a client could not name, disclosed as a contract gap in `components/evidence.tsx`'s own doc comment ("anyone else's release renders as an unresolvable id"). Resolved via a `users` join scoped to the caller's own tenant (`db/policies/rls.sql`'s `tenant_member_read` policy, keyed off `tenant_members`, since `users` itself carries no `tenant_id`) — a `released_by` naming a foreign tenant's account (which an ordinary release can never produce, but the join refuses regardless, as defense in depth) resolves to `null`, never to that account's name. The SAME shape and the SAME join back `QuarantineRow.releasedBy` and `ApprovalRow.releasedBy` below. |
| `POST` | `/api/subscribers/:id/unsubscribe` | resource: `subscriber` | `{ kind: 'unsubscribed' \| 'already_unsubscribed' }` or `404` (`kind: 'not_found'`) | Decision F1's dashboard-side one-click "mark unsubscribed" for a reply that landed in the owner's own mailbox. Performs the *same* four writes as the inbound unsubscribe path (status, a **reversible** suppression, consent revocation, one acknowledgement mail) — `permanent = false` on the suppression is deliberate: a permanent row would make the schema itself refuse a genuine later re-opt-in. |

---

## 6. Broadcasts

Every write here calls straight into `domain/broadcast/compose.ts` — nothing in the HTTP layer
re-implements the send gate, the lint, or the 60-second cancel window.

| Method | Path | Request | Response | Notes |
|---|---|---|---|---|
| `GET` | `/api/broadcasts` | query: `cursor`, `limit` (default 50) | `{ rows: BroadcastSummary[], nextCursor }` | `BroadcastSummary` includes `scheduledAt` (decision H1, the persisted schedule time — `null` for a never-scheduled draft; free on this endpoint since it is one column already joined off `broadcasts`), `outcomes` (materialized/queued/sent/delivered/bounced/complained/skipped/noLongerActive) and `paced: {sent, total, nextWindowAt, estimatedCompletionAt}` — the ETA fields are honestly `null` until a real pacing scheduler exists; the UI renders the without-ETA form as correct, not degraded. |
| `GET` | `/api/broadcasts/:id` | resource: `broadcast` | `BroadcastReport` = `BroadcastSummary` + `{bodyText, bodyHtml, hasAdvertisingLabel, hasSenderIdentification, hasOptoutInstructions, lintFindings, failures: FailedRecipient[], unsubscribes}` | `404` if not found (own tenant only). Carries `scheduledAt` (decision H1 — added so a page reload during the cancel window doesn't lose the live countdown). |
| `POST` | `/api/broadcasts` | `{ subject?, bodyText, bodyHtml?, isSelfTest? }` | `201`-shaped `BroadcastRow` | `400` if `bodyText` is blank. No `:id` in the URL — nothing to isolate a tenant against yet. |
| `PATCH` | `/api/broadcasts/:id` | any of `{subject, bodyText, bodyHtml}` | updated `BroadcastRow` | resource: `broadcast`. `404` if not found; `409 { error: "broadcast_conflict" }` if the broadcast is not `draft` — editing is draft-only, enforced by `updateDraft` itself. |
| `POST` | `/api/broadcasts/:id/lint` | — | `LintOutcome` (persisted) | resource: `broadcast`. The composer's on-demand instant-feedback rail, running the **same** server-authoritative pass the real send gate re-runs — never a client-only lint the server disagrees with later. |
| `POST` | `/api/broadcasts/:id/acknowledge-warnings` | — | `{ ok: true }` | resource: `broadcast`. Acknowledges a *specific* finding set computed by the last lint run, not "dismiss all warnings forever". |
| `POST` | `/api/broadcasts/:id/schedule` | `{ at?, immediate? }` | `200` either `{ ok: true, broadcast, sendAt, jobId, lint }` **or** `{ ok: false, reason: 'lint_blocking' \| 'warnings_not_acknowledged' \| 'labelling_incomplete', lint }` | resource: `broadcast`. **A lint/labelling refusal is a normal `200`, not an HTTP error** — deliberately: throwing would roll back the transaction that recorded the refusal, destroying the very evidence (`broadcast.send_refused` audit row, the lint findings) the composer needs to show. Only a genuine *state* conflict (already scheduled, broadcast gone) is `409`/`404`. `immediate: true` skips the 60-second cancel window — reserved for the self-test path; a real send always gets the window. |
| `POST` | `/api/broadcasts/:id/cancel` | — | `{ cancelled: boolean, alreadySent: number }` | resource: `broadcast`. Works both for the 60-second cancel window and for "stop the rest" mid-way through a multi-day paced send. Queued-but-unsent recipients are marked `skipped` with `skip_reason='broadcast_cancelled'` — a cancellation reason the "who didn't receive it" report can show. |

---

## 7. Files

| Method | Path | Request | Response | Notes |
|---|---|---|---|---|
| `GET` | `/api/files` | query: `limit` (default 100), `offset`, `q` (name), `hidden=1` (only those taken off the list) | `{ files: FileSummary[], total: number, usage: FileUsage, driveEverConnected: boolean }` | `FileSummary.recipientCount` is **distinct recipients**, not grants — a re-request by the same address counts once. `usage = { bytesUsed, bytesQuota, fileCount, fileCountLimit }` (AppSec L-3, additive) — the SAME query the upload gate checks, so the number shown can never disagree with the number enforced. **`driveEverConnected`** (Drive connection tier, additive): `true` once the tenant has EVER had a `customer_drive` storage account, active or retired — gates the drive-source badge (UX §4.1's own rule: a tenant who has never touched this feature sees no new UI in Files, ever). |
| `POST` | `/api/files` | `multipart/form-data`, one file field | `{ file: FileDetail, summary, steps, publicLinkError }` **or** `413 { error: "upload_quota_exceeded" }` **or** `409 { error: "upload_file_limit_exceeded" }` | The one route with `bodyMode: 'raw'` — parsed by the same hand-rolled multipart parser the inbound webhook uses (`lib/multipart.ts`), never the JSON body parser. The per-tenant quota (AppSec L-3: `UPLOAD_QUOTA_BYTES_PER_TENANT` default 2 GiB, `UPLOAD_MAX_FILES_PER_TENANT` default 2000) is checked BEFORE any byte is written — a refused upload leaves nothing to clean up. Otherwise: uploads bytes to the platform's own canonical blob store *first* (content-addressed SHA-256); the public-link (Zoho) lane preparation is **best-effort** and reported as a partial-success `steps`/`publicLinkError` shape, never silently swallowed or falsely claimed successful. `FileDetail.readiness ∈ {ready, email_only, link_only, none}` — partial success is rendered as partial, never as a generic failure. |
| `GET` | `/api/files/:id` | resource: `file` | `{ file: FileDetail, summary, driveEverConnected: boolean }` | `FileDetail.paths = { publicLink: {url, audience:'filtered_internet'} \| null, requestAddress: {address, audience:'email_only'} \| null }` — the UI renders these directly; it never builds a URL or address itself, which would put the address grammar (architecture §11) in two places. |
| `PATCH` | `/api/files/:id` | resource: `file`; body `{ name?, hidden? }` | `{ file: { id, name, hidden } }` **or** `400 file_name_required` | Owner only, audited. The extension is kept. `hidden` takes the file off the list; links and request addresses already sent go on working, and it still counts as storage. |
| `POST` | `/api/files/:id/approve` | resource: `file` | `{ file: FileDetail }` | Owner only, audited (`file.published`). A file an **editor** uploads waits: `FileSummary.waiting = { addedBy }`, `paths` both null, upload `steps` say `waiting`, and the database refuses a request address or a public link for it (0383). An owner's approval makes both, and so does the owner's send of a message, or switching on an automation, that carries the file. |
| `GET` | `/api/files/:id/download` | resource: `file` | the bytes | Owner only, so a waiting file can be read before it is approved. Always `application/octet-stream` with `Content-Disposition: attachment`, `nosniff`, `no-store` and a sandbox policy: never shown inside the site. |
| `GET` | `/api/files/:id/recipients` | resource: `file`; query: `decision ∈ {sent,pending,denied}` | `{ summary, rows: FileLedgerRow[] }` | AC-F7 for one file: "who has received this file". `FileLedgerRow.decision` is a closed vocabulary (`sent_attachment`, `shared_drive`, `confirm_sent`, `approved_and_sent`, `denied_identity`, `denied_rate`, `denied_expired`, `revoked`); `revocable: true` **only** for a live Drive share — an attachment genuinely cannot be recalled, so the control is absent, never merely disabled, for that lane. **`authTrustBasis` (release-UI gap list item 3):** `'dmarc_verified' \| 'operator_release'` (`file_requests.auth_trust_basis`, migration 0162) — distinct from `trustBasis` (the REQUESTER's trust class: allowlist/confirmed/subscriber/policy_allow/unknown). A client MUST render `authTrustBasis`, never `dmarc` alone, as the identity column's verified/override badge: the fail-closed interlock quarantines a message regardless of its real verdict (migration 0110), so an `operator_release` row's REAL `dmarc` can legitimately read `pass` — rendering a green "verified" badge off `dmarc` alone for that row is the exact laundering RT3-02 closed on the consent certificate, reopened here until this field existed. Same rule as `ApprovalRow.authTrustBasis` below. |
| `GET` | `/api/file-log` | query: `decision`, `limit` (default 200) | `{ summary, rows: FileLedgerRow[] }` | The same ledger, across every file — the dashboard's global file journal. `FileLedgerRow.note` gains the value `'drive_fallback'` (Drive connection tier, additive) alongside the existing `'copy:<n>'` rotation note — a typed code, not the Hebrew sentence; the client renders it. |

---

## 7a. Customer-connected Google Drive (opt-in tier, `docs/design/17-drive-connection-architecture.md`)

**`GOOGLE_CONNECT_ENABLED=false` (the default) 404s all four routes** — a disabled feature looks,
to a client, exactly like a route that does not exist; it never returns `200` with a "disabled"
flag (orchestrator contract reconciliation). The Settings tile must be hidden on a 404, not
rendered in a disabled state.

| Method | Path | Request | Response | Notes |
|---|---|---|---|---|
| `GET` | `/api/integrations/drive` | — | `{ connected, accountEmail, accountType, status, connectedAt, lastErrorCode, filesStillCentral, degradedDeliveries7d }` | **Never returns a token, a Drive object id, or a `credential_ref`.** `accountType ∈ {'workspace','personal',null}` — from the OAuth `hd` claim at connect time (R13-2); `null` for a row connected before this field existed, or when the `openid`/`email` scopes' non-sensitive classification did not hold (§1.4's own stated fallback). `status` is `null` when never connected, else one of `storage_account_status` (`active`/`degraded`/`retired`/`revoked`/`suspended`). `filesStillCentral` is §4's convergence counter — files that would use this tenant's own Drive under the current preference but still live on the central account. `degradedDeliveries7d` is the trailing-week count of deliveries that fell back off this connection (§3.4). |
| `POST` | `/api/integrations/drive/connect` | — (CSRF-protected) | `{ authorizeUrl, expiresAt }` | Writes a single-use, 10-minute, session-bound `oauth_authorizations` row (architecture §1.3) and returns Google's own authorize URL, byte-exact scope set `openid email https://www.googleapis.com/auth/drive.file`, PKCE S256. The client does `location.assign(authorizeUrl)` — a full-page redirect, never a popup (UX §2 note 5). |
| `GET` | `/api/integrations/drive/callback` | Google's own redirect target — `?code&state` or `?error&state` | **Always `303`** to a FIXED internal path `/settings?drive=<outcome>`, `outcome ∈ {connected, access_denied, scope_refused, admin_blocked, already_connected, error}` | **No open redirect (security review #2):** the `Location` is built from the closed outcome enum alone — no request parameter, including `state`, ever reaches it. `state` is single-use (a rowcount-guarded consume, never read-then-write) and session-bound (`sha256(session cookie)`, recomputed and compared) — a replay, an expired/unknown state, or a state presented under a different session all produce the identical `error` outcome, never a distinguishing signal. `admin_blocked` is Google's `admin_policy_enforced` error specifically (UX §6.7's Workspace-admin-blocked screen). `already_connected` (RT6-03/R15-3, `docs/review/35-red-team-drive-pass2.md`) is architecture §1.6's "this Google account already backs another tenant" refusal — `storage_accounts_one_tenant_per_google_account` (migration 0211) caught and turned into a redirect, the just-issued grant best-effort revoked, `integration.connect_denied` audited with `reason: 'already_connected_elsewhere'` and no other tenant's id in the row. Every other Google `error` value, plus a missing refresh token, an unparseable id_token, or a token-exchange failure, is the generic `error` outcome. |
| `POST` | `/api/integrations/drive/disconnect` | — (CSRF-protected) | `{ ok: true }` **or** `409 { error: "not_connected" }` | The row goes `retired` **immediately**, inside this request — before any network call to Google. A `revoke_storage_credential` job then revokes the refresh token at Google and destroys the vault secret; on sustained failure (the job's retry budget exhausted) the secret is destroyed locally anyway and an operator is alerted (`integration.revoke_failed`) — a stated tradeoff: local destruction is guaranteed, remote revocation is best-effort. **Existing Drive shares are never touched** (A5) — `files_still_central`-style delivery continues to resolve exactly as before disconnect. |

**Sticky quota code and `lastErrorDetail` (R18-2).** `lastErrorCode: "storage_quota_exceeded"` never
changes to another code while the Drive is full: a later `auth`/`sharing_forbidden`/`credential_revoked`
is kept server-side in `last_error_detail` (not exposed here). It leaves only via the quota probe, a
byte write or the audited operator clearer (`docs/30-runbook.md` §2a). `sharing_forbidden` is written
only for account-level Google reasons; a recipient-specific 403 never changes this route's response.

**`connected` and `status` (R16-8).** `connected` is `true` **only** when `status === 'active'`
(Round 14 L1: "a new share can actually be granted on this account"). It is `false` for `degraded`,
`revoked` and `retired`, so a client must choose what to render from `status`, never from
`connected`. `status ∈ {'active','degraded','revoked','retired',null}` (`null`: never connected).
`lastErrorCode` is `null` or exactly one of: `storage_quota_exceeded` (`degraded`; the Drive is
full), `sharing_forbidden` (`degraded`; Google refuses to share from this Drive), `auth`
(`degraded`; a Drive 401/403 that is not a revoked grant), `share_quota_exceeded` (reserved; a
per-object sharing limit, normally handled by rotating the copy and not written), `credential_revoked`
(`revoked`). Clients map codes to copy by exact match and show generic copy for anything else.

**Fix round 4 behaviours behind these routes (R16, `docs/design/13-orchestrator-decisions.md` Round 16).**
`lastErrorCode = 'storage_quota_exceeded'` clears only by (a) a byte-writing success on that account
or (b) the daily check's Drive `about.get?fields=storageQuota` probe showing `limit - usage >=
DRIVE_QUOTA_HEADROOM_BYTES` (default 50 MB; unlimited quota clears) -- never by a permission grant
or a token refresh. A callback that replaces a quota-degraded row for the **same** Google account
runs the same probe with the fresh token: pass starts the new row `active`, otherwise `degraded`
with the same code and the original `last_error_at`. The callback's refusal paths and the revoke
job send no `/revoke` while any live row (any tenant) holds the same Google account; they audit
`integration.grant_discarded_not_revoked { reason }` instead. No response or alert carries provider
prose: alerts and audit rows hold typed `code`/`status` only.

---

## 8. Inbound log, quarantine, approval queue

| Method | Path | Request | Response | Notes |
|---|---|---|---|---|
| `GET` | `/api/inbound` | query: `limit` (default 100) | `{ all: InboundRow[], quarantine: QuarantineRow[], approvals: ApprovalRow[], footnote }` | All three tabs in one response — the approval-queue badge count has to agree with the rows behind it on every screen. `footnote = { droppedAtEntry, windowDays: 30 }`: an **honest** count — webhook-level rejections (bad signature, replay) are tenant-`null` by construction and never attributed to a tenant, because they never resolved to one; only messages that *did* reach a tenant and were then dropped (rate gate, unhandled intent) are counted per-tenant. **`QuarantineRow` id contract (RT3-03, fix round 6A):** each row carries BOTH `id` (`inbound_messages.id`, kept for backward compatibility — it is the same field `InboundRow` uses) and `quarantineId` (`inbound_quarantine.id`). **`quarantineId` is the ONLY id `/release`, `/dismiss` and the bulk-release filter accept.** Before this round the screen handed out only `id`, and posting it to either route was a 404 for every row, always (RT3-03) — a future client MUST read `quarantineId`, never `id`, for these two actions. **Disposition (release-UI gap list item 1, migration 0180):** `QuarantineRow` also carries `releasedAt: string \| null`, `dismissedAt: string \| null`, `releasedBy: { userId, displayName, email } \| null` (see §5's consent-proof entry for the join and its tenant boundary), and `releaseOutcome: { intent: string, detail: string } \| null` — the SAME `{ intent, detail }` `POST .../release` returned at the time, persisted so a RELOAD shows the same disposition the session that performed the action already showed, rather than an unactioned-looking row (`listQuarantine` has never filtered a disposed row out of the list — only the disposition itself was previously missing from the response). `releaseOutcome` is `null` until a release ever records one, including the rare case where `dispatch()` throws after the row is already marked released (`domain/inbound/release.ts`'s documented residual) — a client must treat that as "released, outcome unknown", never synthesize a fake detail. **`ApprovalRow` also carries `releasedBy`** (same shape and join as `ConsentProof.releasedBy` above), alongside its existing `releasedByUserId`/`authTrustBasis`. |
| `POST` | `/api/inbound/approvals/:id/approve` | `{ remember?: boolean }` | `{ kind: 'approved', delivered: boolean }` or `404` | resource: `file_request`. `remember: true` writes the requester to the tenant's own `requester_allowlist` (owner-curated, standing) — this is a *separate* mechanism from the per-file `confirmed` trust basis RT-06 (see `docs/31-decisions-log.md`) restricted the automatic confirm-loop to; an owner's explicit "remember this address" tick is the only thing that still grants standing tenant-wide trust. `delivered: false` with `kind: 'approved'` means the request stays `pending_confirmation` because no delivery hook was wired — never claimed as sent when it was not (§2.6's partial-success rule, applied across a phase boundary). |
| `POST` | `/api/inbound/approvals/:id/reject` | — | `{ kind: 'rejected' }` or `404` | resource: `file_request`. |
| `GET` | `/api/inbound/diagnostics` | query: `hours` (default 24) | `{ windowHours, total, counts: Record<WouldHaveBeen \| 'unknown', number>, observedAuthservIds: AuthservIdProvenance[], claimedBySendersUntrusted: ClaimedAuthservId[], configuredAuthservId, authresultsVerified }` | S-3, item 1 (`docs/review/25-critic.md`); **shape rewritten in fix round 6A, RT3-01/critic N-2.** `AuthservIdProvenance = { authservId, source: 'provider_field' \| 'provider_header', messageCount, distinctSenderDomains, headerCorroborated }` — PROVIDER-sourced ids only, the trusted "compare against `configuredAuthservId`" bucket; **RT4-04 (fix round 7A):** `source` is never produced as `'provider_header'` any more (a bare header claiming our id, with no corroborating field, is `sender_claimed` — see `diagnostics.ts#classifyAuthservIdSource`), the value is kept in the type only for schema/historical compatibility. `ClaimedAuthservId = { authservId, messageCount, distinctSenderDomains }` — ids read back out of text the adapter REJECTED (an unauthenticated sender's own claim); `docs/30-runbook.md` §2 says explicitly never to configure `MAILGUN_INBOUND_AUTHSERV_ID` from a value in this bucket. The OLD shape (`observedAuthservIds: string[]`, no untrusted bucket) let one unauthenticated message put an attacker-chosen string in front of the operator indistinguishably from a provider stamp (RT3-01) — see that finding for the full chain. **`authresultsVerified` (fix round 7A, RT4-01 rule 3):** the deployment's real `INBOUND_AUTHRESULTS_VERIFIED` — the client uses it to state bulk release's precondition on the button itself, before the operator tries it and gets a `409`. Tenant-scoped only; no platform-level variant exists (see `domain/dashboard/inbound.ts`'s module comment). |
| `POST` | `/api/inbound/quarantine/:id/release` | — | `{ kind: 'released', intent, detail }` \| `{ kind: 'already_released', releasedAt }` \| `{ kind: 'rate_limited', scopes }` \| `404` \| `409 body_purged` \| `409 already_dismissed` \| `409 address_no_longer_resolves` | resource: `quarantine`. S-3, item 2. `:id` is the `quarantineId` from `GET /api/inbound` (see above — NOT `id`). Re-runs the pipeline for this one message with the AUTH GATE ONLY overridden — see `domain/inbound/release.ts` for what is and is not bypassed. **RT3-02 fix (fix round 6A):** the produced consent/file-request row carries the message's REAL dmarc verdict (never forged to `pass`) plus `trust_basis`/`auth_trust_basis: 'operator_release'` and the releasing actor/timestamp — see §5's consent-proof entry. **RT4-01/RT4-02 (fix round 7A, `docs/review/31-red-team-pass4.md`; binding, `docs/design/13-orchestrator-decisions.md` Round 12) — READ THIS BEFORE TRUSTING WHAT `/release` DOES:** release unblocks a MESSAGE; it never manufactures consent. (a) **A released subscribe never activates**, regardless of the tenant's consent mode — `detail` is `confirmation_queued`, never `activated_single_opt_in`, for a released row; the subscriber reaches `ACTIVE` only once the subscriber's own "כן" reply DMARC-verifies for real, which writes an entirely separate, fully `dmarc_verified` consent record (`domain/subscribe/confirm.ts#recordVerifiedConfirmation`) — the original released row stays `pending` forever as an audit trail. (b) **The stored `request_dmarc`/`confirmation_dmarc` on an `operator_release` leg is NEVER `'pass'`** — a claimed pass is downgraded to `unparseable` (`domain/consent/records.ts#honestReleasedVerdict`); migration `0191`'s CHECK refuses the pair at the schema layer too. (c) **An `operator_release` consent record is never, by itself, sendable** — `domain/broadcast/materialize.ts` (and the `broadcast_recipients_guard_insert` trigger, migration `0192`) select only `trust_basis = 'dmarc_verified'`. Idempotent: a second call reports `already_released` rather than re-dispatching. **`detail`'s enumeration (release-UI gap list item 4):** previously an undocumented, hand-reverse-engineered string; now `DispatchDetail`, a typed union in `domain/inbound/pipeline.ts`, DERIVED from each handler's own result type rather than a second hand-maintained list (`apps/api/test/unit/dispatchDetail.test.ts` fails the build the moment this list and the type disagree, in either direction). The closed set, today (43): the preference centre by mail `preferences_menu`, `preferences_changed`, `preferences_unclear`, `preferences_ignored` (`domain/preferences/service.ts`), `confirmation_queued`, `activated_single_opt_in`, `already_active`, `suppressed`, `refused_platform_domain` (R21-1: a subscriber address on the platform mail domain), `activated`, `clarification_queued`, `clarification_suppressed`, `unknown_token`, `wrong_sender`, `unsubscribed`, `already_unsubscribed`, `unknown`, `token_sender_mismatch`, `queued`, `confirmation_pending`, `rejected`, `rejection_suppressed`, `file_confirmed`, `file_already_resolved`, `file_expired`, `file_wrong_sender`, `file_unreadable`, the replies to a sign-up form's mail `form_activated`, `form_details_saved`, `form_already_answered`, `form_clarification_queued`, `form_clarification_suppressed`, `form_declined`, `form_wrong_sender`, `form_not_verified`, `form_expired`, `form_suppressed` (`domain/forms/confirm.ts`; a release can never confirm one: `form_not_verified`), `unknown_intent`, and the FT-2 import replies `import_not_requested`, `import_declined`, `import_reply_ignored`, `import_attestation_not_releasable` (`domain/subscribe/importReply.ts`: an imported, unconfirmed person's reply is read before the intent switch; a release may carry an objection but can never confirm an owner attestation), and `unsubscribe_reason` (`domain/subscribe/reason.ts`: a removed person answered the optional question; the reason is counted and nothing else happens). `intent` is a separate, purely cosmetic Hebrew label (`classify.ts#intentLabel`) — never parsed; `detail` is the machine code. |
| `POST` | `/api/inbound/quarantine/:id/dismiss` | — | `{ kind: 'dismissed' }` \| `{ kind: 'already_dismissed' }` \| `404` \| `409 already_released` | resource: `quarantine_dismiss` — a SEPARATE kind from `/release`'s `quarantine` on purpose: the two are mutually exclusive dispositions of one row (migration 0110's own CHECK), so AC-D2's "one shared id per kind" smoke test needs its own row per kind (see `http/kernel.ts`'s `ResourceKind` doc). Closes the row with no action taken. `:id` is `quarantineId`, same as `/release`. |
| `POST` | `/api/inbound/quarantine/release` | `{ windowHours?: number (default 24), senderDomain?: string }` | `{ eligible: number, rows: { quarantineId, outcome: ReleaseOutcome }[], capped: boolean }` \| `409 bulk_requires_verified_authresults` | **New in fix round 6A, RT3-03 / S-3 gap 3** (`docs/review/28-red-team-pass3.md`, `docs/review/29-critic-final.md` §7(a)6); **gated and re-predicated in fix round 7A, RT4-01 rule 3.** No `:id` — a FILTER, not a single-row action, so it carries no `resourceParam`/`resource` (isolation comes from `ctx.tenant()` + RLS, same as every list route). **Returns `409 bulk_requires_verified_authresults` while `INBOUND_AUTHRESULTS_VERIFIED=false`** — before the live-verification procedure (`docs/30-runbook.md` §2) has been recorded, an operator has only the single-release path (one row, individually reviewed). Once verified, releases every quarantine row in the tenant's window whose authserv-id evidence is **PROVIDER-sourced AND genuinely read a pass** (`observed_authserv_id_source = 'provider_field' AND dmarc = 'pass'` — both read off the REAL stored evidence, never a hypothetical; a provider-sourced field that honestly reports `fail` stays excluded, and `would_have_been = 'pass'` is provably unreachable on any row that actually quarantined once verified, so it is no longer the predicate at all), optionally narrowed to one **provider-verified** sender domain (`dmarc_from_domain` — the domain the provider's own field evaluated, never the claimed `From:` header), oldest first, capped at `BULK_RELEASE_CAP` (200; `capped: true` when more were eligible). **Each row is individually loaded, re-checked and audited by the SAME `releaseQuarantine` a single call uses** — bulk is the single-release path called in a loop, never a second set of rules, and every row it releases is still subject to rule (a) above (never activates; a genuine confirmation is still required). Built for the S-3 failure this whole feature answers: a wrong `MAILGUN_INBOUND_AUTHSERV_ID` quarantining hours or days of traffic, where "curl one id at a time" does not survive. |

**The plain "approve" affordance stays exactly as strict as it always was.** A quarantined message
(failed sender verification) still has **no plain approve action anywhere** —
`listQuarantine`'s rows still carry no approval affordance, and `approveRequest` still only ever
matches a `file_requests` row in `pending_confirmation`. That state's own database `CHECK`
constraint (`file_requests_dmarc_result_check`, migration `0162`) no longer makes `dmarc_result =
'pass'` an unconditional precondition of the row existing — it also admits `auth_trust_basis =
'operator_release'` with the row's REAL (possibly non-`pass`) verdict, the identical RT3-02
laundering fix `consent_records` got; a client must render `authTrustBasis`, never `dmarc_result`
alone, as the verified/override badge (see §5's `authTrustBasis` entry). What IS new is the
release path above: a SEPARATE, individually-audited, operator-level override that re-runs every
other control (tenant resolution, the rate gate, sender-binding, A3) rather than skipping them —
see `domain/inbound/release.ts` for why this is not the same thing UX §2.8's rule refuses. **It
IS wired into the dashboard UI** (`apps/web/src/pages/Inbound.tsx`, `apps/web/src/components/
quarantine.tsx`) — single release, dismiss, and the bulk form all render there; this is not an
API-only surface.

---

## 9. Settings

| Method | Path | Request | Response | Notes |
|---|---|---|---|---|
| `GET` | `/api/settings` | — | `SettingsView` | `{ tenant: {..., consentMode, unknownRequesterPolicy}, settings: TenantSettings, consentModeEditable: false, unsubscribeCore, addresses, pendingReplyTo }`. `consentModeEditable` is a **literal `false`** (decision D8 — the app role cannot self-serve-downgrade consent mode), surfaced as an explicit flag rather than omitted, so the UI can say *why* the control is absent instead of showing a disabled toggle with no explanation. `settings` now also carries `digestEnabled` (boolean, default `true`) and `digestHourLocal` (integer 0-23, Asia/Jerusalem, default `8`) — **D9, built**: the owner's daily digest (`domain/digest/*`, `docs/design/11-ux-flows.md` §4.11), the F5 hedge for an owner who cannot open the dashboard at all. The literal `notificationsAvailable: false` this endpoint used to carry (D9 was "designed, not built") is gone; a real toggle replaced it. |
| `PATCH` | `/api/settings` | any of `{displayName, senderIdentityLine, unsubscribeIntro, welcomeText, digestEnabled, digestHourLocal}` | updated `SettingsView` or `400 { error: "invalid_settings", errors: string[] }` | `senderIdentityLine` (max 200 chars) is required before a broadcast may send at all (AC-B6/L-10); `unsubscribeIntro` (max 300) and `welcomeText` (max 400, nullable) are owner-editable wording placed around a **locked, non-editable core** (`unsubscribeCore`) — the mandatory removal instruction can never be reworded away. `digestHourLocal` must be an integer 0-23 or the patch is rejected; `digestEnabled: false` turns the daily digest off (no reply-based stop keyword — see `domain/mail/templates.ts`'s `owner_digest` template comment on why that would need `domain/inbound/classify.ts`, out of this change's scope). |
| `POST` | `/api/settings/reply-to/request` | `{ email }` | `{ ok: true, proposed, expiresAt }` or `400` | The reply-to address moves only after a code mailed to the **new** address comes back confirmed — never on the say-so of someone already logged in, since that would let a compromised session silently redirect the "כן" loop's replies. |
| `POST` | `/api/settings/reply-to/confirm` | `{ code }` | result of `confirmReplyToChange` or `400` | |

---

## 10. Self-test

| Method | Path | Response | Notes |
|---|---|---|---|
| `GET` | `/api/self-test` | `SelfTestState` | `{ armedAt, subscribeAddress, ownerEmail, status: 'idle'\|'waiting'\|'running'\|'complete'\|'blocked', lines: SelfTestLine[], unverifiedAttempts }`. `unverifiedAttempts` is a **count only**, never the underlying rows (RT-04's fix: an owner-facing verdict must never be driven by an unauthenticated row) — zero unless someone is actually spoofing the owner's address. |
| `POST` | `/api/self-test` | same `SelfTestState`, with `armedAt` now set | Arming sends **nothing** — the platform cannot mail from the owner's own mailbox, and the whole point of the self-test is that the owner watches their own real message arrive. This call only records "I am watching now" so the narration shows this run, not a stale one. |

---

## 11. Webhooks (not sessions — path-secret + provider-signature authenticated)

Registered directly in `apps/api/src/app.ts`, not through the dashboard route manifest — they
carry no tenant at the point of receipt and are reachable by the public internet.

| Method | Path | Auth | Response | Notes |
|---|---|---|---|---|
| `POST` | `/hooks/inbound/:secret/mime` (raw email; `/hooks/inbound/:secret` still accepts, but never passes the auth gate) | 32-byte unguessable path segment (constant-time compare) **then** `HMAC-SHA256(timestamp+token)` signature verify, freshness (≤300s), single-use nonce | always `200 { ok: true }` on any resolvable outcome (accepted, duplicate, or replay) | **Zero business logic** — captures the raw body before any parse, verifies, stores, and enqueues a `process_inbound` job in the same transaction, then returns. A bad path secret is `404` (an attacker probing for the endpoint learns nothing); a bad/missing/stale signature is `401` with one audit row and one anomaly, **never a 500** on attacker-controlled input. A replayed nonce is `200` with no action — 200 so the provider stops retrying, and the *absence* of a second action is the correct response to a replay. |
| `POST` | `/hooks/delivery/:provider/:secret` | same path-secret pattern, then the **named provider's own** `verifyEventSignature` (Brevo: shared token; SES: SNS signature, pinned `TopicArn`, certificate host allowlisted to `sns.<SES_REGION>.amazonaws.com`) | `200 { ok: true, received: n }`; `200 { ok: true, control: true }` for a verified SNS `SubscriptionConfirmation`; `404` for a wrong secret **or** a provider with no configured adapter; `401` on a failed verification (one audit row, one anomaly); `503` when verification could not complete (SNS certificate fetch failed) so the provider retries | `:provider` is `brevo` or `ses`. The route dispatches to every **configured** outbound adapter, not only the active one (R20-4): a Brevo complaint arriving after the switch to SES is still verified and applied. SNS posts `text/plain`; the raw bytes are kept. Same shape and reasoning as the inbound webhook. **This route cannot read any tenant table at all** — it runs on `swenlly_system`, which holds no GRANT on tenant-class tables; an attacker who defeats this route reaches a job queue, not a subscriber list. |
| `POST` | `/hooks/delivery/:secret` | alias for `/hooks/delivery/brevo/:secret` | as above | Kept so the URL already pasted into Brevo's dashboard keeps working. |

### 11a. Operator alert webhook (outbound — this platform is the SENDER, not a receiver)

`OPERATOR_ALERT_WEBHOOK_URL` (S-3, `docs/review/25-critic.md`): a single `POST` this platform
makes to the operator's own receiver on every deduped anomaly (`domain/alerts/alerts.ts`). Not a
route this API serves — documented here because the receiver's own implementation has to agree
with what `jobs/handlers/postOperatorWebhook.ts` actually sends.

| Header | Value |
|---|---|
| `x-swenlly-signature` | `sha256=<hex HMAC-SHA256(OPERATOR_ALERT_WEBHOOK_SECRET, "${timestamp}.${nonce}.${body}")>` |
| `x-swenlly-timestamp` | Unix seconds, from the platform's injected clock (CLAUDE.md §3, "one clock") |
| `x-swenlly-nonce` | An opaque, unique-but-not-secret string (`lib/ids.ts#correlationId`) — a new one per POST, including a retry of the same job |

**RT3-09(c) (`docs/review/28-red-team-pass3.md`):** the signature used to bind the body alone,
so a captured POST verified forever. It now binds `timestamp` and `nonce` too, matching the shape
of this platform's OWN inbound webhook contract (§6.1: timestamp + token + body). A receiver
SHOULD:

1. Recompute the signature over `${x-swenlly-timestamp}.${x-swenlly-nonce}.${raw body}` and
   reject on mismatch, exactly as for any HMAC-signed webhook.
2. **Reject a request whose `x-swenlly-timestamp` is more than 300 seconds from the receiver's
   own clock** — the same skew tolerance §6.1 already documents for the inbound webhook
   (`INBOUND_SIGNATURE_MAX_SKEW_SECONDS`'s default), kept identical here so an operator receiver
   need remember only one number for both directions.
3. Optionally track `x-swenlly-nonce` values it has already seen (the retry window is bounded by
   the queue's own backoff ceiling, 5 minutes — see `jobs/queue.ts#backoffMs`) to reject an exact
   replay outright, not merely a stale one. This platform does not require step 3 of a receiver —
   step 2 alone already bounds the replay window to the same 300s this system trusts for its own
   inbound traffic — but a receiver that wants defense in depth can add it for free: the nonce is
   already in the signed envelope.

A retried delivery (the job's own backoff on a non-2xx response or a network failure) sends a
**fresh** `x-swenlly-timestamp`/`x-swenlly-nonce` pair, signed over the same body — it is not a
replay of the earlier attempt, it is a new, independently-valid request.

---

## 12. One-click unsubscribe (RFC 8058)

| Method | Path | Auth | Response | Notes |
|---|---|---|---|---|
| `GET` | `/u/:slug/:token` | — | `405 { error: "method not allowed" }`, `Allow: POST` | RFC 8058 §3.1: a `GET` must **never** unsubscribe — link scanners, prefetchers, and antivirus proxies follow GETs. Answering `405` rather than `404` honestly tells a scanner "this exists, wrong method" rather than lying about existence. |
| `POST` | `/u/:slug/:token` | a 128-bit single-purpose token in the path (the **only** credential — the caller is Gmail's servers, not a browser with a session cookie, so there is no CSRF token and no session check) | always `200 { ok: true }` for any resolvable token, including one already unsubscribed | Calls the **same** `handleUnsubscribe` module the inbound `+unsub-<token>@` path uses — there is one unsubscribe implementation in this system, not two. A malformed or unknown token, or an unknown/inactive tenant slug, is `404`, indistinguishable from each other (the response must never reveal whether a token is live). **Flagged to AppSec** (decision E3) as an unauthenticated, state-changing bearer-token-in-URL route; reviewed and confirmed sound as designed — the blast radius is bounded to "one person stops receiving mail" (the fail-safe direction) and the token is single-purpose by the address grammar. |

---

## 13. Tenant scoping — the concrete guarantee

For every route above that carries a `resourceParam` (subscriber, broadcast, file, file_request,
audit), the isolation guarantee is not "the handler checks `tenant_id`" — it is that **the
transaction the handler runs in cannot see another tenant's row at all**, by forced PostgreSQL
row-level security (`docs/design/10-architecture.md` §5, `docs/design/14-data-model.md` §3). A
request for tenant B's resource ID, made with tenant A's session, is a `404` because the row is
invisible to `withTenant(A, ...)`, not because a comparison rejected it. `test/acceptance/AC-D2.tenant-isolation.test.ts`
drives this mechanically over the full route manifest — a new route with a `resourceParam` and no
corresponding tenant-B fixture in that test's resource-id map fails the build.

---

## 14. FT-2 assistant (chat)

Source: `apps/api/src/http/routes/assistant.ts`. Written against commit `c770617`. The chat is **polling, not streaming**: the
client posts a message, gets a `turnId`, and polls the turn about once a second (doc 20 §6.9).

**Who may call these.** A signed-in **owner** (a `member` role gets `403 owner_only` on the routes marked "owner"). Each route has a
*capability*: `read`, `prepare` (the assistant itself may prepare things) or `owner_commit` (only the human owner; the assistant
principal is refused). Nothing here sends mail or commits a list: the assistant only prepares, and the owner commits through the
usual review screens.

| Method | Path | Request | Response | Notes |
|---|---|---|---|---|
| `POST` | `/api/assistant/messages` | `{ text: string }`. Body limit **16 KiB** (`assistant.ts:25`). | `{ turnId, diverted }`. `diverted: true` means the server's gate found an address, phone or ID number and answered with a fixed sentence **without calling the model**; the turn is already `completed`. | Owner. Capability `prepare`. The loop runs after the reply is sent. **Errors:** `400 bad_request` (`text` missing or not a string); `400 message_too_long` (empty after trimming, or more than `messageMaxChars` characters, default 2,000; checked before anything is stored; the domain name for this is `context_too_long`); `403 owner_only`; `403 owner_off` (the owner switched the assistant off); `409 turn_in_progress` with `{ turnId }` (a turn is already running for this owner, so a second tab can poll that one); `429 rate_limited` with `{ retryAfterSeconds }` and the standard `Retry-After` header (the owner already made `ASSISTANT_TURNS_PER_HOUR` turns in the last hour, default 30; `retryAfterSeconds` is when the oldest one ages out); `503 disabled` (a kill switch is off, or the assistant is not configured). |
| `GET` | `/api/assistant/turns/:id` | query `after` (an event `seq`, default `0`) | `{ id, status, code, reply, events }` | Owner. Resource `assistant_turn`. `status` is `running`, `completed`, `failed` or `cancelled`. `code` is null, or the closed outcome code (below). `reply` is the assistant's text once the turn is no longer `running`, else null. `events` is the list after `after`: `{ seq, kind: 'effect'\|'card'\|'error', effect, refId, cardKind, code }`. A non-uuid id, an unknown turn, or another owner's turn is `404`. **Each poll also runs the watchdog** that fails a turn whose worker died. |
| `POST` | `/api/assistant/turns/:id/cancel` | `{}` | `{ cancelRequested: boolean }` | Owner. Capability `prepare`. Stops a running turn at its next step. `404` as above. |
| `GET` | `/api/assistant/conversation` | — | `{ messages, runningTurnId }` | What the panel shows after a reload. `messages` rows: `{ seq, role: 'owner', text }`, or for a diverted message `{ seq, role: 'owner', text: '', diverted: true, removedLines }` (the text is **never** kept); `{ seq, role: 'assistant', text }`; `{ seq, role: 'card', kind, id }`; `{ seq, role: 'notice', effects }`. `runningTurnId` lets the client resume polling. An archived conversation reads back as `{ messages: [], runningTurnId: null }`. |
| `DELETE` | `/api/assistant/conversation` | — | `{ cleared: true }` | Owner. Capability `owner_commit`. Deletes **every** conversation of this owner now, archived ones included. `409 turn_in_progress` (with `turnId`) while a turn is running. The usage ledger and the hourly count are kept. Audit `assistant.conversation_cleared`. |
| `GET` | `/api/assistant/config` | — | `{ available, ownerEnabled, providerRetention, messageMaxChars }` | Any signed-in user. `available` is false when `ASSISTANT_ENABLED` is off, the platform flag is off, or this tenant is disabled by the operator. `ownerEnabled` is false when the owner switched it off. `messageMaxChars` is the longest message the `POST` accepts (what the composer counts against); null if the runtime is absent. **`providerRetention` is an object `{ provider: 'fake'\|'openai', zdr: boolean, region: 'us'\|'eu' }`, or null** (`runtime.ts:14`, `assistant.ts:140`). Doc 20 §6.8 describes a string and a `conversationRetentionDays` field; the code returns neither. The web client does not read the field today. |
| `PATCH` | `/api/settings/assistant` | `{ enabled: boolean }` | `{ ownerEnabled }` | Owner. Capability `owner_commit`. The owner's own off-switch. Audit `assistant.owner_switch_set`. `400 bad_request` if `enabled` is not a boolean. |

**Terminal codes** (the `code` of a `failed` turn, and of an `error` event). The closed list is
`apps/api/src/domain/assistant/errors.ts:3-7`: `provider_unavailable`, `rate_limited`, `overloaded`, `timeout`, `deadline`,
`cancelled`, `refused`, `context_too_long`, `history_rejected`, `egress_blocked`, `cost_cap_upgrade`, `cost_cap_top_plan`, `cost_cap_platform`,
`disabled`, `owner_off`, `result_rejected`, `internal`. The screen groups them (`apps/web/src/lib/assistantLog.ts:124-144`):
`egress_blocked`, `context_too_long` and `history_rejected` (the provider refused the replayed history; doc 20 section 15.4b) mean the server archived the conversation and wrote a fixed notice into it (the
client keeps the visible log, shows the notice, and the next message starts a new conversation); the three `cost_cap_*`
show the upgrade, top-plan or "rests until tomorrow" note; `disabled` and `owner_off` show the "assistant is off" state;
`provider_unavailable` feeds the "assistant is resting" note; the rest show a generic error with a retry.

**HTTP error shape** is the uniform one (§1): `{ "error": "<code>", "message": "<text>", ...detail }`. Here the HTTP `error` for
two domain codes is renamed: `overloaded` becomes `turn_in_progress` and `context_too_long` becomes `message_too_long`
(`assistant.ts:27`); the `message` field still carries the domain code. Status map: `rate_limited` 429, `overloaded` 409,
`context_too_long` 400, `disabled` 503, `owner_off` 403, any other assistant code 500 (`assistant.ts:23`).

---

## 15. FT-2 setup state

Source: `apps/api/src/http/routes/setup.ts`. All owner-only (`403 owner_only` for a member). Progress itself is **derived** from
the owner's real records (saved lists, groups, templates, confirmed test sends); these routes write only the owner's choices.

| Method | Path | Request | Response | Notes |
|---|---|---|---|---|
| `GET` | `/api/setup` | — | `{ setup: SetupState }` | Capability `read`. Side effect: the first call writes the set-once F7 record in `setup_milestones` (`docs/30-runbook.md` §13.8). |
| `PATCH` | `/api/setup/mode` | `{ mode: 'assistant' \| 'manual' }` | `{ setup: SetupState }` | Capability `owner_commit`. Stores the owner's choice of how to set up. Idempotent. Anything else is `400 bad_request`. |
| `POST` | `/api/setup/:step/skip` | — | `{ setup }` | `:step` is one of `recipients`, `groups`, `template`, `test_email` (four literal routes; any other step is `404`). Idempotent. |
| `POST` | `/api/setup/:step/unskip` | — | `{ setup }` | Takes a skip back. Idempotent. |

`SetupState` (`domain/setup/state.ts:93-107`): `steps` (one per step: `step`, `status` one of `done`, `in_progress`,
`skipped`, `expired`, `not_started`, plus counts and ids the screen needs), `total`, `completedCount` (done or skipped),
`complete`, `nextStep` (null when complete), and three fields set by the route on every answer:

- `mode`: the **effective** mode the screen opens in. It is `manual` whenever the assistant is not effectively on (any of the four
  switches in `docs/30-runbook.md` §13.4), whatever the owner stored.
- `lastMode`: what the owner last chose (`assistant`, `manual`, or null). Kept while the assistant is off, so it applies again
  when the assistant is back.
- `commitAvailable`: whether an import could be committed **right now**. It is computed with the same check the commit route
  runs, with zero new people (`commitStatusOf(refusalFor(readCapacityGate(...), 0)) === 'available'`, `setup.ts:26`). It is
  false when `IMPORT_COMMIT_ENABLED` is off, when a trial list is held for operator review, when the account is suspended, or
  when the plan's recipient ceiling is already exceeded. The screen uses it to word an expired list honestly.

## Account: team, businesses, notices, business details

Source: `apps/api/src/http/routes/{team,account}.ts`, `domain/team/service.ts`.

**Who may call what.** The kernel refuses everybody but an owner on **every** session route, reads included, unless
`apps/api/src/http/editorAccess.ts` names the route for that person. A new route is therefore the owner's until it is added there with a
reason, and a role value the code does not know gets nothing.

- `member` (editor): the editor's list. `403 owner_only` for anything else.
- `member` with `areas` (any of `campaigns`, `automations`, `subscribers`, `files`, `reports`): the same list, cut to those areas.
- `viewer`: home figures, reports and sent campaign reports, with `peopleHidden: true` and nobody named. A draft is `404`; a switched-off automation's message keeps its numbers, `wordsHidden: true`.
- `bookkeeper`: plan and usage.

The last three get `403 role_refused`. Everybody has their own login details. Only an owner sends, whatever the list says.

**Which business.** The open business is on the session (`sessions.active_tenant_id`) and membership is checked on every request. A page
sends `x-swenlly-business: <id it shows>`; if the session has moved, the answer is `409 business_changed` and nothing runs.

| Method | Path | Request | Response | Notes |
|---|---|---|---|---|
| `POST` | `/api/auth/invite/check` | `{ email, code }` | `{ businessName, role, areas?, hasAccount }` | Public, rate limited. One answer, `400 invalid_code`, for every way a code can be wrong. |
| `POST` | `/api/auth/invite/accept` | `{ email, code, password, displayName }` | `{ ok, csrfToken }` and the cookie | Public. An existing account joins with its own password. |
| `GET` | `/api/businesses` | none | `{ businesses: { id, name, role, active }[] }` | The caller's own memberships. |
| `POST` | `/api/businesses/switch` | `{ businessId }` | `{ ok }` | `404` for a business they do not belong to. |
| `POST` | `/api/businesses/join` | `{ code }` | `{ ok, businessId }` | For a code sent to the caller's own address. |
| `GET` | `/api/team` | none | `{ members, invites, ownerAddress }` | Owner. |
| `POST` | `/api/team/invites` | `{ email, role, areas? }` | `{ members, invites }` | Owner. Single use, 7 days, stored as a hash. 25 people, 20 mails a day. `areas` only with `member`, never empty: `400 areas_invalid`. |
| `POST` | `/api/team/invites/:id/resend` | none | as above | A new code; the old one stops working. One a minute, five in all. |
| `DELETE` | `/api/team/invites/:id` | none | as above | |
| `PATCH` / `DELETE` | `/api/team/members/:id` | `{ role, areas? }` / none | as above, and for a removal `sessionsEnded` | `409 last_owner` when nobody would be left. `409 owner_address` for a smaller role or a removal of whoever holds the business's own address (`ownerAddress`): it moves first, with `reply-to/request` and `confirm`, which refuse an address of a non-owner of the team with `409 address_not_an_owner`. Inviting, checking and accepting answer the same. Sending no `areas` lifts the limit. Felt on the next request. |
| `GET` | `/api/settings/footer` | query: `displayName`, `senderIdentityLine`, `unsubscribeIntro` | `{ footer }` | Owner. Written by the function that writes the real footer; saves nothing. |
| `GET` | `/api/notices` | none | `{ items, unread }` | The home alerts, with `latestAt` and `unread`. |
| `POST` | `/api/notices/seen` | `{ shown: { [kind]: latestAt } }` | `{ items, unread }` | What was on screen, so what arrived meanwhile stays unread. |

`PATCH /api/settings` also takes `website`, `address`, `phone`, `contactPerson`, `timezone`, `notifyDone`, `notifyNewSubscribers`,
`notifyImport`, `notifyTrouble` and `askReason`. When the name, identity line or footer words change while approved messages wait, it
answers `409 approved_messages_affected` with `messages`, saves nothing, and is sent again with `approvedMessages: 'keep' | 'update'`.
`digestHourLocal` is an hour in `timezone`.

**Pictures and brand** (`/api/pictures/**`, `/api/brand`): routes, limits and rules in `docs/design/26` section 9.

**Not yet documented here.** The other FT-2 routes (imports `/api/imports/**` and `/api/subscribers/manual*`, groups
`/api/groups/**`, templates `/api/templates/**`, test sends `/api/test-sends/**`) are in `apps/api/src/http/routes/{imports,groups,templates,testSends}.ts`
and the route manifest, and are not written up in this file yet. The code is the contract until they are.

## 16. Sign-up forms

The rules live in `apps/api/src/domain/forms/`; the tables in migrations 0400-0402. A form never makes anybody active: a request waits in
`signup_form_submissions` (no `subscribers` row is written) until a DMARC-verified "כן" comes from that very address, whatever the
account's consent mode. The consent record then holds the form, its published version, the exact sentence and the time.

Owner routes (session; writes are owner-only and answer `{form}` unless noted):

| Route | What |
|---|---|
| `GET /api/forms` | `{forms, max, mailAddress}`, with counts per form (requests, confirmed, waiting, declined, expired, notSent) |
| `POST /api/forms {name, design}` | A draft from a ready design. `GET /api/form-designs`, `GET /api/form-designs/preview?design=` |
| `GET /api/forms/:id` · `PATCH {name}` · `DELETE` | One form; rename; close for good (people and their consent stay) |
| `POST /api/forms/:id/draft {content, rev}` | Autosave → `{rev, missing}`; `409 form_changed_elsewhere` on an old `rev` |
| `POST /api/forms/:id/publish {rev}` | Freezes a new version. `409 form_incomplete`, `group_gone`, `field_gone` |
| `POST /api/forms/:id/status {change}` | `pause`, `resume`, `archive`, `restore` |
| `POST /api/forms/:id/duplicate` | A draft copy under a free name |
| `GET /api/forms/:id/signups?state=&after=` | 50 at a time, `next` for more |
| `GET /api/forms/:id/preview?view=form\|thanks` · `/share` | The saved draft as HTML; link, mail address and the HTML to paste |

Public (no session, no cookie, no script; own CSP): `GET /f/:token`, `/f/:token/thanks`, `/f/:token/logo`, `POST /f/:token`
(url-encoded, small body limit). It takes a cross-origin POST because it acts for nobody signed in; the CSRF rule of every other route is
unchanged. A post without our signed stamp (a form pasted into another site) gets one more page with our own consent sentence and a button.

**Limits** (`domain/forms/limits.ts`, counted in `rate_counters`): per address (3 a day in an account, 6 anywhere), per network over all
accounts (IPv4 300 a day; IPv6 100 per /64, 200 per /56, 300 per /48; a fifth of it an hour), per form (300 an hour), per account (100 a day,
at most half from one network) and for the platform (5,000 a day). The room of a network and of an account grows with people who really
answered "כן" (once a person, ten a private mail domain), up to 1,500 and 2,000. Over a limit the page answers `429` with the sign-up mail
address; over the limit of an ADDRESS it answers as always and the job drops the request.

**Who is not asked** (`submit.ts`): anybody who said they did not ask, left (180 days, whichever way), bounced or complained, or has three
open questions, under any spelling of the address (`address_key`, 0403). That key only refuses; a subscriber is always the exact address.

**A form closes itself** (`health.ts`) on few answers, objections, dead addresses or complaints: `pausedReason` in the form, a mail to the
owner, alert `forms.auto_paused`. `forms.ceiling_reached` is the alert for a full account or platform. Opening it again starts a clean count.

**What was typed** only fills empty details and is marked (`profile.fromForm`). The confirmation mail quotes the consent sentence; the
evidence keeps page, mail and answer apart. A "yes" after the form was deleted joins the list without the form's groups.

A smart group can use `{kind: 'form', op: 'joined' | 'not_joined', formId | null}`.

## 17. The preference centre by mail

| Route | Who | What |
|---|---|---|
| `GET /api/preferences` | session, read | `{ config, groups, stats, address, limits }` |
| `POST /api/preferences/preview` | owner | body = a config (not saved); `{ mail: { subject, textBody } }` |
| `POST /api/preferences` | owner, audited | body = `{ enabled, pause, topicsOnly, topics: [{ groupId, name, about }] }`; returns the `GET` shape |
| `GET /api/subscribers/:id/preferences` | session, read | that person's last 20 answers |

Refusals are `400 { error }`: `topics_invalid`, `topics_too_many`, `topic_name`, `topic_about`, `topic_group`, `topic_twice`, `topics_required`.
`GET /api/broadcasts/:id/review` adds `audience.excluded.notChosen` and `.paused`; the broadcast report adds `held: { choice, pause }`
and the skip reasons `reader_choice`, `reader_pause`.

## A draft between an editor and an owner (2026-12-24)

| Route | Who | Body and answer |
|---|---|---|
| `POST /api/broadcasts/:id/ready` | session (an editor too), audited | `{ contentVersion }`; tells the owners by bell and mail. `409 content_changed`, `409 draft_unfinished`. Any later change of the words or the audience clears it (0432) |
| `POST /api/broadcasts/:id/return` | owner, audited | `{ note }`; `409 not_ready` |
| `POST /api/broadcasts/:id/test-to-me` | session (an editor too) | no body: the only recipient is the verified address of the person signed in; the test-send limits are shared |

`GET /api/broadcasts/:id/review` adds `ready: { at, by }` and `returned: { at, by, note }`; the campaigns list adds `readyAt` and `returnedAt`.
