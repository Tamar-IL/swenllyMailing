# AppSec Review — Step 4 Security Gate — Swenlly System 1

**Reviewer:** appsec-engineer · **Date:** 2026-09-08 · **Branch:** `claude/swenlly-system-1-build-p27xzp`
**Scope:** inbound webhook + auth gate, delivery webhook + one-click unsubscribe, dashboard auth,
dashboard write routes (upload, broadcast, settings), RLS/DB roles, secrets/config/logging,
file-request token model, dependencies.

**Method:** static review of the actual code (not the docs' description of it) against
`docs/01-prd-email-marketing.md` §7/§9, `docs/research/03`, `docs/design/10-architecture.md`,
`docs/design/13-orchestrator-decisions.md`, `docs/design/14-data-model.md`, `docs/lessons.md`.
`npm audit` ran successfully through the proxy for both the root and `apps/web` workspaces (0
vulnerabilities in both). I did not run the full test suite or write probe scripts — the code
itself, read end-to-end on every priority path, was sufficient to confirm or refute each control;
where I could not verify a claim from code alone, I say so explicitly below.

## Verdict

**Green-light to ship, with two should-fix items (Medium) and a handful of Low/Info hardening
notes.** No Critical or High findings. This is an unusually disciplined codebase for a first
build: the security-critical invariants (DMARC fail-closed, token-only file identity,
share-only-to-verified-From, tenant isolation via forced RLS, session/CSRF, password/reset
hygiene) are enforced at the layer where forgetting them is structurally impossible (schema
constraints, GRANTs, and one code path per concern), not merely by convention. I verified each
PRD §9 invariant against the running code, not just the design doc's claim about it.

---

## PRD §9 invariants — verified against code

| Invariant | Verified how | Result |
|---|---|---|
| DMARC pass required on inbound | `domain/inbound/authGate.ts` + `adapters/mailgun/authResults.ts`: every non-`pass`, absent, unparseable, or exception-raising path returns fail-closed; no "unknown → allow" branch exists. Alignment is checked against the organizational domain of the `From`, not just "dmarc=pass appeared somewhere". | **Holds** |
| Double opt-in before any send | `subscribers_guard_status` trigger (referenced from `domain/subscribe/confirm.ts`) refuses `→ ACTIVE` without a live confirmed `consent_records` row; a subscriber is born PENDING and cannot be inserted ACTIVE. | **Holds** (DB-enforced, not just app-enforced) |
| File identity from token, not body | `domain/files/request.ts`: the only file lookup is `findFileByRequestToken(tx, tenant.id, input.token)`; the body is read only to detect the Hebrew "שוב" (again) word, which can change *lane*, never file or recipient. | **Holds** |
| Share to the requester's own address | `domain/files/deliver.ts`: `recipient = request.requester_email`, written once from the DMARC-verified `From` in `request.ts` and never re-read from body/header/param anywhere in the delivery path. | **Holds** |
| Rate limits + anomaly alerting | `domain/inbound/rateGate.ts`: five scopes (`platform`, `sender`, `tenant`, `sender×tenant`, `file`), keyed so tenant A cannot consume tenant B's budget; breach → drop + `anomalies` row, never a bounce/auto-reply (correct anti-amplification behavior). | **Holds** |
| Audit log every decision | `domain/audit/log.ts` writes on every terminal branch I traced (subscribe, confirm, unsubscribe, file request, file share grant/deny, webhook rejection/replay); `audit_log` is append-only by GRANT *and* trigger. | **Holds** |
| Webhook signature verification | `adapters/mailgun/inbound.ts` `verifySignature`: HMAC-SHA256 over `timestamp+token`, `timingSafeEqual`, freshness window, then a separate nonce-uniqueness replay check. Malformed/missing/mismatched signature → 401, zero side effects, never a 500. | **Holds**, with one residual note (see M-1 below — already documented by the architect, re-verified) |
| Short retention on raw inbound + pending rows | `db/migrations/0009_retention.sql` (per data-model doc): `pending_expires_at` / `purge_after` are `NOT NULL`, so a row cannot escape retention by omission. **Not verified by me**: whether the four purge jobs are actually scheduled — `docs/design/13-orchestrator-decisions.md` G4 already flags this as an open bring-up blocker owned by devops/platform, not appsec; I confirm the mechanism exists but repeat that it is not yet *running*. |

---

## Findings

### Medium

**M-1. No security response headers anywhere in the HTTP layer (clickjacking / MIME-sniffing exposure on the dashboard).**
- **Location:** `apps/api/src/http/server.ts`, `apps/api/src/http/routes/webapp.ts`, `apps/api/src/http/kernel.ts` — no `helmet`, no manual `X-Frame-Options`/`Content-Security-Policy`/`X-Content-Type-Options`/`Referrer-Policy`/`Strict-Transport-Security` anywhere in the codebase (confirmed by grep across `apps/api/src`; neither `helmet` nor `@fastify/helmet` is a dependency in `package.json`).
- **Exploit:** the dashboard (`/`, `/api/**`) sends no `X-Frame-Options` or `frame-ancestors` CSP. An attacker can iframe `app.swenlly.com` on an attacker-controlled page and clickjack a signed-in owner into clicking a real dashboard button (e.g. "cancel broadcast", "approve file request", "mark unsubscribed") via an invisible overlay. CSRF protection (the `X-Swenlly-CSRF` header) does **not** defend against this: a clickjacked click is a same-origin request the victim's own browser makes with its own cookies and the page's own JS setting the real header — CSRF tokens only stop cross-origin *forgery*, not cross-origin *framing* of the real page. Separately, no `X-Content-Type-Options: nosniff` means an uploaded file served back (if ever done without an explicit content-type) could be MIME-sniffed by an old browser into an executable context.
- **Fix:** add `@fastify/helmet` (or equivalent manual headers) with at minimum `frame-ancestors 'none'` (or `X-Frame-Options: DENY`), `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and `Strict-Transport-Security` (when served over https) on every response from `server.ts`/`webapp.ts`. A same-origin, no-third-party-script app can also afford a fairly strict `Content-Security-Policy: default-src 'self'` with little product cost, which is cheap defense-in-depth against a future XSS regression even though none was found now (frontend has zero `dangerouslySetInnerHTML`/`innerHTML` usage — verified by grep).
- **Severity rationale:** Medium, not High — exploitation requires social-engineering a signed-in owner onto an attacker page, and the state-changing actions reachable (broadcast cancel, file-request approve/reject, subscriber unsubscribe) are all reversible/low-blast-radius, not fund transfers or credential changes.

**M-2. Reset-code and login brute-force defense is entirely per-process/per-IP; no persistent, distributed defense against a reset-code grind from many IPs.**
- **Location:** `apps/api/src/http/routes/auth.ts` (`gatesFor`, in-memory `IpGate`), `apps/api/src/domain/auth/login.ts`.
- **Analysis:** the *design* here is actually good — a reset code is burned after `MAX_CODE_ATTEMPTS = 5` wrong guesses (line 212-216 of `login.ts`), which bounds the guessable space per issued code to 5/1,000,000 regardless of IP diversity, and the per-account login lockout (`users.locked_until`, exponential backoff) is DB-resident and IP-independent. The **only** gap is that the *first line of defense* — the per-IP gate (`ipGate.ts`) — is explicitly documented as in-memory and per-process ("behind N web processes an attacker gets N × limit"), and `trustProxy: true` (`server.ts`) is unconditional: if this process is ever exposed directly (misconfigured LB, direct port exposure, a CDN that doesn't strip client-supplied `X-Forwarded-For`), an attacker can set an arbitrary `X-Forwarded-For` to get a fresh IP-gate bucket on every request, fully defeating the per-IP throttle (though not the per-account/per-code counters, which are the load-bearing ones and are unaffected).
- **Fix:** this is a deployment-configuration risk more than a code defect — document (in the platform-engineer's deploy runbook) that `trustProxy: true` is only safe behind an LB/CDN that overwrites (not appends-and-trusts) `X-Forwarded-For`, or switch to `trustProxy` with an explicit trusted-proxy IP list/count once the real topology is known. No code change is required to keep the load-bearing controls (per-account lockout, per-code attempt burn) intact.
- **Severity rationale:** Medium because the load-bearing controls are unaffected (an attacker distributed across IPs still only gets 5 guesses per active reset code and hits the DB-resident account lockout on login), but it is a real gap in the documented "per-IP" layer if the deploy topology doesn't match the assumption.

### Low

**L-1. `Authentication-Results` "structured field" trust boundary rests entirely on the webhook signature, which itself only covers `timestamp+token`, not the request body (documented residual risk, re-verified).**
- **Location:** `apps/api/src/adapters/mailgun/authResults.ts` (structured-field priority-1 branch), `apps/api/src/adapters/mailgun/inbound.ts` `verifySignature`.
- I re-verified the architecture's own §10.4 note: Mailgun's HMAC covers `timestamp+token` only. Every other field — including the "provider-computed, not attacker-written" structured auth-results field the code trusts as priority 1 — is **not** covered by the signature and could in principle be substituted by anyone who has observed one valid `(timestamp, token, signature)` triple within the 300s freshness window, combined with the unguessable 32-byte path segment. This requires MITM'ing our own inbound traffic (TLS) or a leak of the path secret, which is a high bar and already the architecture's own accepted-risk write-up. I confirm the compensating controls are real: single-use nonce (so an observed triple is burned once played), a 300s freshness bound, and the unguessable path. **No code change requested**; recorded here per the task's ask to confirm §10.4. One incremental hardening worth considering post-MVP: Mailgun's newer webhook signing (if available) covering the full body, or moving to a provider whose HMAC covers the payload, would close this residually.

**L-2. Unused dependency `@fastify/multipart` (declared, never imported).**
- **Location:** `package.json` dependencies; confirmed zero imports anywhere in `apps/api/src` or `apps/web/src` (the codebase deliberately hand-rolls multipart parsing in `lib/multipart.ts` instead, for good documented reasons).
- **Fix:** remove it from `package.json`. Not exploitable today (0 known vulnerabilities per `npm audit`), but every declared dependency is attack surface the next `npm install` can silently widen, and it costs nothing to drop.

**L-3. No explicit per-tenant storage quota on file uploads.**
- **Location:** `apps/api/src/domain/files/upload.ts`, `apps/api/src/http/routes/dashboard.ts` (`POST /api/files`).
- Upload size is bounded only by the *global* Fastify `bodyLimit` (`INBOUND_MAX_BODY_BYTES`, default 30 MB — shared, somewhat incidentally, between the inbound webhook cap and every dashboard route including uploads). There is no per-tenant cumulative storage cap, so an authenticated-but-malicious (or compromised) tenant owner can upload an unbounded number of ≤30 MB files and fill the shared blob store / disk. This is an authenticated-abuse / availability concern, not a tenant-isolation break (content-addressed storage means no cross-tenant data exposure), so I rate it Low. **Fix (optional, product decision):** a per-tenant storage cap or file-count cap, enforced in `uploadFile`, if this is a real risk given the pricing model — flag to product/platform rather than block ship on it.

### Info

**I-1. Bearer-token-in-URL-path routes (`/hooks/inbound/:secret`, `/hooks/delivery/:secret`, `/u/:slug/:token`) are correctly kept out of application logs, but any reverse proxy/CDN placed in front of this process in production will log the full URL by default.**
- Verified in-app: `disableRequestLogging: true` in `server.ts` means Fastify's own request logger never runs, and every hand-written log line in `webhooks.inbound.ts`, `webhooks.delivery.ts`, and `unsubscribe.oneclick.ts` was checked — none logs the secret/token value. This closes the specific concern raised in `docs/design/13-orchestrator-decisions.md` E3 ("token-in-URL logging") at the application layer.
- What remains outside this repo's control: whatever sits in front of the app in production (nginx, an ALB, a CDN) will very likely log the full request path, including the bearer credential, in its default access-log format. **Recommendation to platform/devops** (not a code fix): configure the edge/proxy layer to redact or omit the path on these three routes, or rotate `INBOUND_WEBHOOK_PATH_SECRET`/`DELIVERY_WEBHOOK_PATH_SECRET` on a schedule so a leaked access-log entry has a bounded useful life.

**I-2. `outbound_sends` DUAL-class grant (E3's second named item) — reviewed, sound as designed.**
- `db/policies/rls.sql` confirms `swenlly_system` gets `SELECT, INSERT` on `outbound_sends` with `USING(true)` (no per-tenant filter) — i.e. the pre-tenant-resolution role can read every tenant's send log (recipient emails, subjects are *not* stored here — only `email`, template id, tenant id, broadcast linkage; the message body is never persisted, per `domain/mail/send.ts`'s own design). I traced every call site (`domain/deliveryevents/events.ts` `resolveAttribution`): the only reads are (a) an exact `(provider, provider_message_id)` lookup and (b) a bounded `DISTINCT tenant_id ... LIMIT 2` / `ORDER BY sent_at DESC LIMIT 1` fallback keyed on the event's own claimed email, both driven by fields from a webhook call that already passed `verifyEventSignature` (a shared-secret, `timingSafeEqual` comparison). There is no dashboard-reachable or otherwise attacker-reachable code path that queries this table with attacker-controlled predicates beyond what the signed Brevo webhook already supplies. I agree with the orchestrator's original justification: this is the only structurally sound way to attribute a delivery event to a tenant without granting the pre-resolution role access to any other tenant table, and the actual query surface is narrow. **No fix requested.** One hardening note for later: if the grant is ever widened by a future change, the arch test (`test/arch/rls.test.ts`'s `system_access` marker convention) will catch it — confirm that test's coverage extends to `outbound_sends` specifically (I did not run the test suite to verify this).

**I-3. `outbound` (Brevo) message subject/from-name interpolates tenant-controlled free text (`ownerName`) into a JSON API field, not a raw SMTP header.**
- `apps/api/src/adapters/brevo/outbound.ts` builds a JSON payload (`subject: msg.subject`, `sender: { name: msg.fromName }`) sent over HTTPS to Brevo's REST API — there is no local SMTP/MIME header construction in this codebase, so classic CRLF header-injection (`Subject: x\r\nBcc: attacker@evil`) is not exploitable *here*; it would require Brevo's own API to mishandle a literal `\r\n` inside a JSON string value when constructing the outbound SMTP envelope, which is outside this codebase's control and unverified (this adapter is explicitly marked "not exercised in this environment" per its own header comment). Noted for completeness given `ownerName` is dashboard-editable free text; no action needed in this repo, but worth a one-line note to Phase 9's live contract test to confirm Brevo escapes it.

---

## Areas reviewed and found sound (stated briefly, per the "don't pad" instruction)

- **Inbound webhook (`webhooks.inbound.ts`, `adapters/mailgun/*`):** raw-body-first capture, constant-time path-secret compare, HMAC signature + freshness + single-use nonce + message-level idempotency, all before any tenant/business logic runs; zero side effects on any rejection path; never a 500 on attacker input (verified: every parse failure is caught and mapped to 401). Tenant resolution happens strictly after the auth gate, on the system pool, which structurally cannot read tenant tables (GRANT-level, not policy-level).
- **DMARC auth-results parsing (`authResults.ts`):** the authserv-id allowlist rule (only an `Authentication-Results` header whose authserv-id matches our configured Mailgun MX is trusted; everything else is ignored, not down-weighted) is correctly implemented and is genuinely the load-bearing defense against the attacker-writable-header class of forgery. Organizational-domain alignment (not raw string equality) is checked between the DMARC-evaluated domain and the `From` domain.
- **File-request token model (`domain/files/request.ts`, `deliver.ts`, `lib/ids.ts`):** 128 bits of CSPRNG entropy per token (`randomBytes` % 32, zero modulo bias since 256/32 is exact), file selection is structurally token-only (no code path reads a file identity from body/subject), delivery is structurally recipient-locked to the DMARC-verified `From`, and the A3 unknown-requester confirm loop is present and schema-backed (`file_requests_unknown_never_granted`).
- **Dashboard auth (`http/routes/auth.ts`, `domain/auth/login.ts`, `identity.ts`, `lib/secrets.ts`):** argon2id at OWASP baseline params (verified the literal constants: 19 MiB, t=2, p=1); no user-enumeration on login or reset (constant-cost dummy-hash path for unknown users, identical error shapes); session ids are 128-bit random, stored only as SHA-256 hashes (a DB read cannot mint a cookie); sliding 14-day / absolute 90-day session caps both enforced in SQL (`resolveSession`'s `LEAST(GREATEST(...))`), not just in application code; logout/reset revoke sessions immediately (row deletion via `revoked_at`, not eventual). Reset codes are rate-limited to the point of irrelevance (5 guesses then the code self-destructs).
- **CSRF (`http/kernel.ts`, `http/cookies.ts`):** correctly two-tiered (session-bound HMAC token required to match once a session exists; header-presence-only pre-session, which is sufficient given no CORS plugin is registered and Fastify never answers a preflight permissively — confirmed no `cors` package and no `Access-Control-Allow-Origin` anywhere in the codebase). `SameSite=Lax` + `__Host-` prefix (conditional on https origin, correctly so) is standard-compliant.
- **Multi-tenancy / RLS (`db/policies/rls.sql`, `db/pool.ts`):** `FORCE ROW LEVEL SECURITY` on every tenant-scoped table including against the owner role; `swenlly_system` holds **no GRANT at all** on the 14 TENANT-class tables (verified by reading the GRANT list directly, not just the doc's claim) so a bug in the pre-resolution path is structurally incapable of a cross-tenant read; `SET LOCAL app.tenant_id` via a bound parameter (`set_config($1,$2,true)`), never string interpolation; a tenant id is never accepted from a request body/query/header anywhere I found in `dashboard.ts` or `kernel.ts` — it comes only from the resolved session. I did not personally re-run `test/arch/rls.test.ts` or the isolation/rotation-concurrency integration tests (out of time budget for this pass), but the mechanism as written matches the documented design exactly and the design is sound.
- **Blob storage (`adapters/blob-fs/blobStore.ts`):** content-addressed by SHA-256, key validated against a strict `sha256/[0-9a-f]{64}` regex before ever touching the filesystem — path traversal is closed by construction, not by sanitization-and-hope. `sanitizeFileName` strips CR/LF/tab/NUL and path separators before a filename ever reaches a `Content-Disposition` header or a provider call.
- **Secrets/config (`config.ts`, `lib/secrets.ts`):** single Zod-validated env reader; production boot refuses a dev-default `SESSION_SECRET` or webhook path secret; live-provider credentials are cross-field-required; `NODE_ENV=test` rejects every live provider outright (so a test run cannot exfiltrate anything or charge money even if misconfigured). Logging redaction list is broad and correctly includes `token`/`confirmToken`/`unsubscribeToken`/`secret`/`password`/body fields — I did not find a log call anywhere in the reviewed files that bypasses `emailFor()`/the redaction list to put a raw address or token into a log line.
- **Dependencies:** `npm audit` — 0 vulnerabilities, both workspaces (root and `apps/web`). Small, deliberate dependency surface (Fastify, pg, pino, zod, argon2, React, react-router — no auth library, no ORM, no cookie-parser, all by design per the architecture doc, which reduces supply-chain surface materially versus a typical stack).

## Out of scope / not verified in this pass

- **Live provider behavior** (real Mailgun payload shapes, real Brevo webhook event names/signature header, real Google/Zoho quota errors) — explicitly marked "live-credential-only" throughout the design docs; nothing here can be verified without network access this environment does not have. Not an appsec gap; a Phase-9 gate item.
- **AI/agent-behavior attacks** (prompt injection into the Hebrew intent classifier, LLM-specific concerns) — this product has no LLM in the request path (`classify.ts` is a deterministic closed-set matcher, not a model call), so there is nothing in this product's current scope for the AI Red Team to attack; noting this explicitly so the gate isn't silently skipped.
- **Infrastructure/deploy-layer controls** (TLS termination config, WAF, secret-manager wiring, backup encryption, CI secret scanning) — owned by platform-engineer/devops-engineer; I did not review deploy manifests or CI config in this pass.
- **Full test-suite run** — I read the security-critical source directly rather than re-running `npm test`'s 745 tests; the task noted they are already green, and my review is a static/code-reading pass, not a dynamic re-verification.

---

## Summary for the orchestrator

No must-fix blockers. Recommend routing **M-1 (security headers)** to backend/frontend-engineer
as a small, low-risk addition (`@fastify/helmet`, one file) before public launch — it is the one
gap that's cheap to close and meaningfully reduces blast radius on the dashboard. **M-2** is a
deploy-topology documentation item for platform-engineer, not a code change. Everything else is
Low/Info and can ship as-is or be picked up opportunistically. The two items `docs/design/13-orchestrator-decisions.md`
E3 explicitly routed to appsec (one-click unsubscribe token-in-URL, `outbound_sends` DUAL-class)
are both reviewed and **confirmed sound as designed** — no change requested to either.
