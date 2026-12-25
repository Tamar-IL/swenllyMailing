# Decisions Log — Swenlly System 1

An ADR-style index of every material decision made during the build. This document does not
restate the reasoning in full — each entry links to where the full reasoning lives
(`docs/design/13-orchestrator-decisions.md`'s eight rounds, `docs/design/12-advisor-memo.md`, or
`docs/design/10-architecture.md` §12) and gives just enough context to know whether a decision
still applies to the code as it stands, and what would change if it were revisited.

**Governing rule for every entry below** (`docs/00-README.md` precedence rule 5 + PRD §9): the
safety/consent invariants in `docs/research/03` may only be made **stricter**, never relaxed. Every
"resolved" decision here is either strictly stricter than the PRD's literal text, or the only
reading under which an acceptance criterion is implementable at all — none of them weakens a
control.

---

## How to read this log

- **Status** `BUILT` — implemented and covered by a passing test, as of `577fee7` (the branch tip
  this doc was written against). `OPEN` — carried to the founder unresolved; the code proceeds
  under a stated default, which the entry names. `NOT BUILT` — a decision that names something to
  build later, deliberately deferred.
- **Link** points to the row/section in the source document that carries the full reasoning.
- Ids are stable and match the ids used in `docs/design/13-orchestrator-decisions.md`,
  `docs/design/12-advisor-memo.md`, and `docs/lessons.md` — grep any of those files for the id to
  find the original discussion.

---

## A. Resolved by the orchestrator (Design gate — no founder input needed)

| Id | Date | Context | Decision | Consequence | Status | Link |
|---|---|---|---|---|---|---|
| A2 | 2026-09-07 | The locked `Reply-To`=owner rule, read literally, means a "כן" confirmation reply lands in the owner's mailbox — AC-S2 would be unimplementable. | System mail (confirm/welcome/file delivery) uses a machine `Reply-To` (`cust-<id>+confirm-<tok>@`/`+file-<tok>@`); only marketing broadcasts use the owner's email as `Reply-To`. | The automation loop closes; the owner's `From` name still appears on every message. | BUILT — `domain/tenant/senderIdentity.ts` | `13-orchestrator-decisions.md` row A2 |
| A3 | 2026-09-07 | PRD Flow C dropped `research/03`'s allowlist-or-confirm control; the precedence rules appeared to conflict. | Per-tenant `unknown_requester_policy`, default `confirm`: a confirmed subscriber or allowlisted address gets the file immediately, a genuinely unknown address gets a confirm-first round trip. | Closes the one hole "share only to the verified From" does not: a leaked/forwarded `+file-` token from an unknown address. | BUILT — then **tightened** in round 8 (see A3-tightened below, RT-06) | `13-orchestrator-decisions.md` row A3 |
| A4 | 2026-09-07 | AC-S3 requires raw consent-proof text retained; §9 requires short retention on raw inbound content generally. | Both built: the two consent-bearing messages are copied into `consent_records` on the long (F4) clock; all other raw inbound purges on the short (`RAW_INBOUND_TTL_DAYS`) clock. | The two requirements only looked contradictory — see `db/migrations/0009_retention.sql`. | BUILT | `13-orchestrator-decisions.md` row A4; `docs/30-runbook.md` §6 |
| A5 | 2026-09-07 | Does PRD §8's "retire the old [Drive] copy" mean revoke? | Retire = no new shares on that copy; existing viewers keep working, nothing is revoked. | Consistent with AC-F5's promise that a requester "always receives a working share" — revoking would strip access from people who already have it. | BUILT — `file_copies.state='retired'`, `file_shares.revoked_at` stays NULL during rotation | `13-orchestrator-decisions.md` row A5; `14-data-model.md` §4 |
| A6 | 2026-09-07 | PRD's "~20 MB attachment" is above what ESP APIs commonly allow once base64 inflation (~33%) is accounted for. | `ATTACHMENT_MAX_BYTES` is config (default 15 MB), reconciled against `outboundMail.senderCapabilities()`'s real number at live bring-up — never a hard-coded 20 MB. | The real number is reported to the founder once Brevo credentials exist; AC-F4's number may move. | BUILT (config); **live reconciliation not yet done** | `13-orchestrator-decisions.md` row A6; `docs/30-runbook.md` §1 |
| A7 | 2026-09-07 | Complaint handling was unspecified in the PRD. | A spam complaint moves the subscriber to UNSUBSCRIBED immediately and adds a **permanent** suppression — stricter than a hard bounce's 365-day one (E6). | Justified by the shared-sending-reputation risk of the locked platform-domain model. | BUILT | `13-orchestrator-decisions.md` row A7 |
| A9 | 2026-09-07 | Login and password reset must not depend on a link loading (the product's whole thesis is that links don't load for this audience). | Code-based auth throughout: an 8-digit one-time code, typed in, never a link. | Constrains the designer's flows; no HTTP link appears in any email the platform sends to an owner. | BUILT — `domain/auth/login.ts`, `http/routes/auth.ts` | `13-orchestrator-decisions.md` row A9 |
| A12 | 2026-09-07 | Own-domain sending is a locked founder decision but absent from the MVP scope list and has no acceptance criterion. | Build the seam only: sender-identity resolution + a settings column exist; domain onboarding, DNS guidance, and DKIM provisioning are **not** built. | Widening this unasked would expand the thin slice beyond what was asked for. | BUILT (seam) / **NOT BUILT** (onboarding) | `13-orchestrator-decisions.md` row A12; architecture §12.12 |
| A13 | 2026-09-07 | `+`-addressing (`cust-<id>+file-<tok>@`) may not survive every sending client or filter-side rewriting. | The address parser accepts both `+` and `-` as the separator, case-insensitively. | Cheap defensive parsing now; **whether `+` actually survives a real filtered client has never been measured** — a named live-run item. | BUILT (parser); **live measurement not done** | `13-orchestrator-decisions.md` row A13 |
| ADV1 | 2026-09-07 | Design was about to lock a Google **service account** as the central Drive identity. | The central Drive identity must be a real Google *user* account (Workspace recommended), never a bare service account — service accounts have had zero Drive storage quota since 2023-06-01. | Prevented locking an unbuildable design; folded into F3 below for the account-type question itself. | BUILT (constraint honored in code — `GOOGLE_OAUTH_REFRESH_TOKEN` is documented as a user-account token, never a service-account key) | `lessons.md` 2026-09-07 (Advisor); `13-orchestrator-decisions.md` row ADV1 |
| ADV3 | 2026-09-07 | The #1 external risk (PRD §10) is NetFree de-whitelisting the Zoho public link; a raw provider URL in the data model would make that a rewrite. | `DeliveryLane` interface, all three lanes (public-link/private-share/attachment) built in the MVP, a uniform result object, per-tenant selection + a global kill switch, with a dedicated test that flips the switch and asserts the product still delivers. | De-whitelisting Zoho becomes a config change (`LANE_PUBLIC_LINK_ENABLED=false`), not a rewrite. | BUILT — `domain/delivery/lane.ts`, `lanes.ts`; kill-switch test in Phase 5 | `13-orchestrator-decisions.md` row ADV3; `docs/design/10-architecture.md` §3.0 |
| ADV4 | 2026-09-07 | One Google account + one Zoho account serve every tenant; a suspension of either is a platform-wide outage with no recovery path costed. | Stay shardable without sharding: `storage_accounts` from the first migration, credentials resolved per account row, a provider object id never used as durable file identity. | The whole "stay shardable" bill is one table, one indirection, one naming rule — paid up front rather than retrofitted during an outage. | BUILT (the shardable schema); **the heartbeat canary, the automated failover/re-provisioning job, and the warm standby account are NOT built** | `13-orchestrator-decisions.md` row ADV4; `docs/design/12-advisor-memo.md` §3; `docs/30-runbook.md` §4 |

## B. Round 2 — product-designer escalations (UX flows)

| Id | Context | Decision | Status | Link |
|---|---|---|---|---|
| D4 | Israeli spam-law (Amendment 40) labelling/sender-ID/opt-out duties appeared in no requirement or AC. | Added **AC-B6** (a new, stricter criterion) — every broadcast carries the `פרסומת` label, sender identification, and opt-out instructions; the composer cannot send without them. **The Hebrew wording is not counsel-reviewed** (folded into founder question F4). | BUILT (mechanism); wording NOT counsel-reviewed | `13-orchestrator-decisions.md` round 2, row D4 |
| D5 | Unsubscribe keywords were honored only on the dedicated unsubscribe address. | Honor unsubscribe intent on **every** tenant address, including the bare catch-all and file-request addresses. | BUILT | round 2, row D5 |
| D6 | AC-S2 read literally ("reply כן… any other reply leaves them PENDING") strands a real person who writes "כן!", "כן תודה", or replies above a quoted original. | Normalize (strip quoting/signature/punctuation/niqqud), then match a small **closed set** of Hebrew affirmatives. Anything unmatched sends one clarification and the subscriber stays PENDING — ambiguity never activates anyone. | BUILT — `domain/subscribe/hebrewConfirm.ts` | round 2, row D6; this is AC-S2's "closed / amended" status in `README.md` §5 |
| D8 | Self-serve single-opt-in toggle is a legal footgun at ₪1,000/message. | Support-assisted for the MVP: the mode is recorded and shown (AC-S6), but `swenlly_app` cannot itself weaken it — `tenants_guard_consent_mode` raises on the attempt. | BUILT | round 2, row D8 |
| D9 | A daily email digest is the natural hedge for founder question F5 (a filtered buyer who can't open the dashboard). | Designed, not built — building an email-only management surface before F5 is answered would be uncosted scope. | NOT BUILT (by design) | round 2, row D9 |
| D11 | Name personalization in broadcasts. | Not built; the designer argued against it and nothing in the PRD asks for it. | NOT BUILT | round 2, row D11 |
| D12 | The self-test needs a real subscriber path without polluting the tenant's real list. | An `is_test` flag on subscribers, excluded from consent counts, legal reporting, and broadcast segmentation. | BUILT | round 2, row D12 |

## C. Round 3 — backend engineer escalations (Phases 0–2)

| Id | Context | Decision | Status | Link |
|---|---|---|---|---|
| B2 | Should a "כן" from a different address than the original request confirm the subscription? | No — the `+confirm-<token>@` address is unguessable but forwardable, and the confirmation *is* the consent record; a confirmation must come from the subscriber's own address (same property as AC-F3, applied to consent). | BUILT | round 3, row B2 |
| B3 | The unsubscribe acknowledgement's `Reply-To`: UX said the owner's email, but its own copy invites the command "הצטרפות", which must reach a machine. | Bare tenant address wins — a command landing in a mailbox nobody reads is the AC-B3 defect again. | BUILT | round 3, row B3 |
| B4 | A subscribe request from an already-ACTIVE address sent nothing. | Send a short "you're already on the list" acknowledgement — a direct DMARC-verified reply, not marketing, bounded by the rate gate. | BUILT (was recorded but not implemented until decision G5 below closed the gap) | round 3, row B4; round 6, row G5 |
| B5 | How is D12's `is_test` flag set? | When the requester's address equals `tenants.owner_email`. | BUILT | round 3, row B5 |
| B6 | `npm test` hung in ~half of runs — `DROP DATABASE … WITH (FORCE)` never settled, a lost socket wake-up. | Accepted as bounded: every teardown network call gets a deadline and destroys its socket on timeout. Root cause not fully closed. | BUILT (mitigation); root cause partially closed in code review round (see M2 below) | round 3, row B6; `docs/lessons.md` 2026-09-08 |

## D. Round 4 — files, lanes, Sharing Engine escalations (Phases 5–7)

| Id | Context | Decision | Status | Link |
|---|---|---|---|---|
| C1 | UX wrote the file-confirm address as a double-plus form (`+file-<tok>+confirm-<nonce>@`) the grammar rejects. | The address grammar wins — one canonical address form is itself a security property (AC-I1); built on the existing `+confirm-<nonce>@` slot with the nonce stored on `file_requests`. | BUILT | round 4, row C1 |
| C2 | No HTTP upload route existed yet (session auth was a later phase; an unauthenticated upload would be a hole). | Correct to defer — wired in the integration step, behind session auth, alongside the broadcast send route. | BUILT | round 4, row C2 |
| C3 | Per-file rate limiting is keyed on the request token, not the file id, because the rate gate runs as `swenlly_system`, which holds no grant on `file_request_tokens` by design. | Accepted for the MVP — one token per file today, so the buckets coincide. Widening a system-role grant to prettify a counter was rejected as the wrong trade. | BUILT (accepted limit) | round 4, row C3; `docs/30-runbook.md` §9 |
| C4 | `file_requests` has no uniqueness on `(tenant, file, requester)` — a repeat requester appears twice in the AC-F7 ledger. | Keep as-is — the ledger records *decisions*, and two requests are two decisions; the dashboard may group visually, the data must not collapse them. | BUILT | round 4, row C4 |
| C5 | An unbounded owner name can push a template line past the 72-column rule, leaving a refusal mail `queued` forever with the recipient hearing nothing. | Fixed in the integration step: `wrap72` applied to every template, tested against a pathologically long Hebrew business name. | BUILT | round 4, row C5; `docs/lessons.md` 2026-09-08 |
| C6 | If Google degrades sharing *silently* rather than erroring (`shareCapSilent`), the engine cannot detect it and tells the requester a file is coming that may not open. | A design gap, carried to the live run — Phase 9 must measure the real failure mode; if silent, the engine needs a read-back verification after each grant. | NOT BUILT (live-only measurement, then a build task) | round 4, row C6; `README.md` §6 |

## E. Round 5 — broadcast & outbound escalations (Phase 4)

| Id | Context | Decision | Status | Link |
|---|---|---|---|---|
| E1 | `daily_send_budget` is unset per tenant, so the effective cap is `min(300, provider budget)` — the free-tier number. | As designed under F6 — a 1,000-person broadcast is a 4-day operation until a paid tier is chosen; the dashboard says so. | BUILT (honest reporting); tier choice OPEN (F6) | round 5, row E1 |
| E2 | No stuck-job reaper: a process death mid-`send_broadcast` leaves the job `running` and the broadcast `sending` forever. | A `locked_at` lease + `JOB_STALE_AFTER_MS` timeout sweep returns a stale job to `queued`; tested by killing a run mid-flight. | BUILT — `jobs/queue.ts` `reapStale` | round 5, row E2; `docs/lessons.md` 2026-09-08 |
| E3 | The one-click unsubscribe route is unauthenticated and state-changing with a bearer token in the URL; `outbound_sends` is DUAL-class so `swenlly_system` can read every tenant's send log. | Routed to the AppSec gate with the engineer's own risk analysis attached. | BUILT — **AppSec reviewed and confirmed sound as designed**, no change requested (I-2 in `docs/review/20-appsec.md`) | round 5, row E3; `20-appsec.md` I-1/I-2 |
| E4 | Migration 0010 added `outbound_sends`, undocumented in the data-model doc, growing with no retention job. | Data-model doc updated; a retention job (`purge_outbound_sends`) added, same TTL family as the others. | BUILT | round 5, row E4 |
| E5 | The `פרסומת` label and footer wording are implemented as the designer wrote them, not lawyer-reviewed. | Folded into F4 (counsel) — the mechanism refusing to send without the label is engineering's deliverable; the wording is counsel's. | BUILT (mechanism); wording NOT counsel-reviewed | round 5, row E5 |
| E6 | Should a hard bounce suppress permanently? | No — 365-day (`BOUNCE_SUPPRESSION_DAYS`) suppression, not permanent; only a spam complaint (A7) is permanent. A permanent bounce would bar someone forever over one bad mail-server day. | BUILT | round 5, row E6 |
| E7 | Three cross-phase edits: `sendMail.ts` recording system mail in `outbound_sends`; `confirm.ts` clearing `hard_bounce` suppressions on a re-confirmation; the fake outbound mapping budget exhaustion to `RateLimitedError`. | All three adopted as the correct reading. Verified compatible on the merged tree (543/543 at that point). | BUILT | round 5, row E7 |

## F. Round 6 — backend integration pass and merge escalations

| Id | Context | Decision | Status | Link |
|---|---|---|---|---|
| G1 | A lint test (L-05) asserted a placeholder shape the real grammar rejects, and never examined a real hand-pasted URL. | Rewritten against the real generator (`buildFileBlock`) — the lesson: a lint test drives the real producer, never a hand-typed imitation. | BUILT | round 6, row G1 |
| G2 | `send_broadcast` never resolved a stored `{{swenlly:...}}` lane placeholder — a recipient could receive the literal token as text. | Fixed: placeholders resolved at send time, per lane context, kill-switch-aware. | BUILT | round 6, row G2 |
| G3 | The composer's filter-lint used its own looser placeholder regex than the resolver, so the lint could pass a body the resolver would leave broken. | Fixed: the lint imports the resolver's own parser — one source of truth. | BUILT | round 6, row G3 |
| **G4** | The four purge jobs have no scheduler — nothing enqueues them. | Routed to devops/platform for the proof-gate round. **Not resolved by the end of this build.** | **NOT BUILT — this is the single most important operational gap left open.** | round 6, row G4; `docs/30-runbook.md` §3; `README.md` §6 |
| G5 | Decision B4 (already-on-the-list acknowledgement) was recorded but never implemented. | Fixed: the template and a test were added in the wiring task. | BUILT | round 6, row G5 |
| G6 | Phase 4 moved the harness origin to https; a session-cookie test asserted the plain-http shape and failed post-merge — code was correct on both sides. | Test updated to the production (https) shape. | BUILT (test fix) | round 6, row G6 |
| G7 | Reaper design choice: lease+fencing-token vs. heartbeat. | Lease+fencing token adopted — `claim` commits before the handler runs, so `SKIP LOCKED` says nothing about process liveness; a heartbeat adds its own failure mode (a busy event loop stalls it while the job is healthy). | BUILT — `JOB_STALE_AFTER_MS` deliberately equals `BROADCAST_STALE_SENDING_MINUTES` | round 6, row G7 |

## G. Round 7 — frontend contract gaps (Composer/Files)

| Id | Context | Decision | Status | Link |
|---|---|---|---|---|
| H1 | `GET /api/broadcasts/:id` carried no `scheduledAt`, so a page reload during the 60-second cancel window lost the live countdown. | Add `scheduledAt` to the read shape — the countdown must survive a reload. | BUILT — `BroadcastRow.scheduledAt` | round 7, row H1 |
| H2 | No endpoint retries a disabled/failed public-link lane after upload, though the UX mocked a retry button. | Correct call to omit it — a retry endpoint is post-MVP; the frontend shows an honest explanation instead of a fake button. | NOT BUILT (deferred, by design) | round 7, row H2 |
| H3 | The send-confirmation modal can only show the *pending* exclusion count pre-send; the real breakdown (unsubscribed/bounced/suppressed) is computed inside the send job at materialization. | Accepted — materialization is the truth and must run inside the job (AC-S4); a pre-send estimate that could disagree with it would itself be a "the numbers lie" failure. The report screen shows the real breakdown after the fact. | BUILT (by design) | round 7, row H3 |

## H. Round 8 — the AI Red Team gate, fixed by Trust & Safety

Each row here is one of the eight findings in `docs/review/22-red-team.md`, closed in the
"Trust & Safety defenses" merge (807/807 green). Full technical detail is in `docs/lessons.md`
(2026-09-08 entries) and the amendment text in `docs/design/10-architecture.md` §6.2.

| Id | Severity | Symptom | Fix | Status |
|---|---|---|---|---|
| RT-01 | CRITICAL | The DMARC gate's "structured field" path never checked the authserv-id at all — a sender writing their own `authentication-results:` header (which Mailgun posts as an ordinary form field) bypassed the gate entirely: a spoofed `From` could mint a subscriber and collect a file. | The authserv-id rule now applies to **every** entry point that reads an auth-results value; only a value whose *own embedded* authserv-id matches `MAILGUN_INBOUND_AUTHSERV_ID` exactly can produce a `pass` — everything else downgrades to `unparseable`, and disagreement between two sources is `ambiguous` (refused). `MAILGUN_INBOUND_AUTHSERV_ID` must now be explicitly set in the raw production environment, never inherited from the schema default. | BUILT — `adapters/mailgun/authResults.ts`, `config.ts` |
| RT-02 | HIGH | A tenant slug ending in a reserved intent word (e.g. `shop-subscribe`) let an empty mail to tenant B's catch-all enroll the sender on tenant A's list. | Reserved intent words and token-shaped suffixes excluded from tenant slugs (migration `0060`); the parser tries an exact-slug match before any dash-fallback reading; an address that resolves ambiguously is dropped and audited, never guessed. | BUILT |
| RT-03/04 | MEDIUM | 24 spoofed messages wrote 24 permanent audit rows and dashboard anomalies with zero throttling, and made the owner's self-test falsely report their own address as "unverifiable". | The refusal path (before the auth gate) now has its own meter, keyed on something the sender cannot cheaply vary; an owner-facing verdict is never driven by an unauthenticated row; a per-tenant `QUARANTINE_AUDIT_CEILING` folds a flood into one anomaly's occurrence count instead of new rows. | BUILT |
| RT-05 | MEDIUM | One mailbox sent 12 messages against a per-sender limit of 4 with zero drops — sub-addressing and fresh local parts at an attacker-owned domain are free and all pass DMARC, so the limit was per-string, not per-actor. | Sender scopes strip sub-addresses before hashing and chain narrow-to-wide (per-sender **and** per-sending-domain, `RATE_LIMIT_DOMAIN_TENANT`) so a capped actor cannot drain the tenant's whole budget through address variation. | BUILT |
| RT-06 | MEDIUM | Confirming ONE leaked `+file-` token bought the confirmer standing (`allowlist`) access to the **whole tenant's file library**, not just the file just confirmed — A3's confirm loop wrote to the tenant-wide `requester_allowlist` table. | A3 is read literally from here on: a file-request confirmation is consent about one named file, never a standing credential. `evaluateTrust` checks for a prior **per-file** granted request first and returns `confirmed` (never `allowlist`) for it; the tenant-wide allowlist table is unchanged and still exists for its own separate purpose (an owner-curated allowlist), but the confirm flow no longer writes to it. | BUILT — this is **A3-tightened** |
| RT-07 | LOW–MEDIUM | A stranger's blank mail to a harvested `+unsub-<token>@` address unsubscribed a real subscriber, revoked their consent record, and mailed them an unsolicited acknowledgement — the unsubscribe path never compared the token's owner against the verified sender. | Every state change driven by a token now compares it against the verified `From`, or records an explicit, reasoned exception for why it does not (a token identifies a row, never a person, by default). | BUILT |
| RT-08 | LOW (conditional) | Mailgun signs `timestamp+token`, not the body — the nonce was the only thing binding a triple to a specific message, and `webhook_nonces.seen_at` was written from the app's injected clock but swept by SQL `now()`, with the two windows sized to abut *exactly* (zero margin). A clock disagreement let an observed triple be replayed with a forged body. | The scheduled sweep now takes the same injected clock `claimNonce` wrote `seen_at` from as an explicit parameter; retention widened to have real margin over the skew window (config-enforced: retention must be strictly greater than skew). **Disclosed residual, not closed by any fix:** an out-of-band caller that sweeps the table without threading a clock through it is not protected — only the scheduled handler path is, and the regression test states this limit explicitly rather than silently loosening its own assertion. | BUILT (scheduled path); residual disclosed, not eliminable |

## I. Post-gate fixes (QA / code-review / appsec rounds)

| Id | Source | Symptom | Fix | Status |
|---|---|---|---|---|
| M1 | Code review | `createTestDatabase().drop()` silently treated a failed `DROP DATABASE` as success. | The `DROP DATABASE` error is now surfaced rather than swallowed; `swenlly_owner` was granted `pg_signal_backend`. | BUILT |
| M2 | Code review | The `npm test` intermittent hang (B6 above) — a plausible root cause identified with kernel-level evidence, not fully closed. | Bounded (the B6 deadline mitigation); root cause remains partially open. | BUILT (mitigation); root cause NOT fully closed |
| M3 | Code review | A losing transaction in a concurrent double-confirm race proceeded as if it had won, risking a duplicate welcome email and a duplicate consent-granted audit row. | Closed — see "double-confirm race closed" in `docs/progress.md`'s fix-round-1 entry. | BUILT |
| M-1 (AppSec) | AppSec | No security response headers anywhere (`X-Frame-Options`, CSP, `X-Content-Type-Options`, `Referrer-Policy`, HSTS) — a clickjacking exposure on the authenticated dashboard. | `@fastify/helmet` added with a strict CSP (`default-src 'self'`, no `unsafe-inline`/`unsafe-eval`), `frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and conditional HSTS gated on `isSecureOrigin(config)`. Verified live by `scripts/boot-check.sh`. | BUILT |
| M-2 (AppSec) | AppSec | `trustProxy` was unconditionally `true`, correct only behind a header-overwriting LB/CDN. | `TRUST_PROXY` is now an explicit config flag, default `false`; documented in `docs/30-runbook.md` §1 as a deploy-topology decision the schema cannot verify for itself. | BUILT |
| L-1..L-3 (AppSec) | AppSec | Minor: an unused `@fastify/multipart` dependency; no per-tenant upload storage quota; the residual (already-accepted) risk that Mailgun's signature covers `timestamp+token`, not the body. | L-1/L-2 are Low-severity, no-fix-requested/optional notes; see `docs/review/20-appsec.md` for the full text. | NOT BUILT (accepted, Low severity) — see `docs/30-runbook.md` §9 |

---

## J. Legal / data-protection items (Advisor §4 — not orchestrator decisions, tracked here because they gate launch)

The advisor's memo (`docs/design/12-advisor-memo.md` §4) names four items that **block launch**
and three that are fast-follow. None of these is a code decision this build made — they are
listed here because a technical-writer pass would otherwise let them silently disappear between
the advisor memo and a founder who has moved on to the next thing.

| Item | Status | Note |
|---|---|---|
| A written, enforced retention policy with a passing test | BUILT (the mechanism) | `db/migrations/0009_retention.sql` + `0040`/`0061`; the *schedule* that runs it is G4, NOT BUILT — see §F above |
| A hard-delete path for a subscriber, exercised end-to-end | **NOT BUILT** | The advisor's proposed shape — a minimized consent tombstone (hashed address + consent timestamps, no raw text) surviving erasure — has not been implemented or reviewed by counsel |
| A customer-facing DPA/privacy policy + a controller/processor split decision | **NOT BUILT** | Advisor recommends pushing back on PRD §9's "Swenlly is sole controller" framing toward a joint/dual-role model; requires counsel, not engineering |
| An incident/breach response procedure with a named owner and a clock | **NOT BUILT** | No runbook entry exists yet; `docs/30-runbook.md` does not cover this — a gap in this very pass, flagged rather than invented |
| Formal "reasonable security measures" documentation (fast-follow) | PARTIAL | The controls exist (encryption at rest via disk encryption + RLS, TLS in transit, access control, audit logging); the write-up documenting them as such does not |
| DPO/notification-threshold monitoring (fast-follow) | **NOT BUILT** | A calendar reminder, not a project — track the 100,000-sensitive-data-subject Amendment 13 threshold |
| Cross-border transfer analysis (fast-follow) | **NOT BUILT** | Mailgun/Brevo/Google/Zoho all process Israeli residents' data outside Israel; not a launch blocker at pilot scale per the advisor |

---

## K. Open founder questions (F1–F6)

Carried unresolved from `docs/design/13-orchestrator-decisions.md`. The build proceeds under the
stated default in every case; none of these blocks demonstrating the product against the fakes,
but F1/F3/F5/F6 each materially change what "done" means for a real customer.

| Id | Question | Default built | What changes if the answer differs |
|---|---|---|---|
| **F1** | AC-B3 (reply-based unsubscribe) is not implementable under the locked `Reply-To=owner` sending model — a "הסר" reply lands in a mailbox nobody reads. | Keep the lock. Added: a pre-filled `mailto: cust-<id>+unsub-<token>@` button (link-free, same pattern as Button B) + an RFC 8058 `List-Unsubscribe` header + a dashboard one-click "mark unsubscribed" for replies that do reach the owner. | If the founder prefers, relax `Reply-To` for broadcasts only and read unsubscribes directly — the additive default already satisfies AC-B3's substance either way, so this is not a blocking question. |
| **F2** | AC-F4 requires the large-file lane to work for a recipient with **no Google account**; PRD §6 lists that exact case as a deferred gap; PRD §2 defines the email-only audience as Google-services-only — these three statements are not simultaneously true. | Build the single code path (`permissions.create` to the DMARC-verified From). Mark AC-F4's no-Google-account half **live-credential-only and currently UNCONFIRMED**. | If the live visitor-sharing OTP test (README §6, item 1) fails on the account type chosen, amend AC-F4 to the Google-account path and split the no-account case out as a deferred AC-F4b — no code changes, only what QA is allowed to claim. |
| **F3** | Google Drive account type for the central store — personal Gmail vs. Google Workspace (PRD §11 Q2). | Account-type-agnostic code; `storage_accounts` (ADV4) makes the choice a row, not a rewrite. | Advisor recommends **Workspace** — migrating later changes every Drive file id and silently kills every already-issued share (a customer-visible mass revocation), so this is cheap to decide now and expensive to reverse later. Settle with the live visitor-sharing OTP test. |
| **F4** | Consent-record retention period (PRD §9 + Amendment 13) — and, folded in here, the Hebrew wording of the AC-B6 labelling (D4/E5) and the "who is the sender for statutory-damages purposes" question the advisor rates the single most valuable question for counsel. | Config default **7 years** (`CONSENT_EVIDENCE_RETENTION_YEARS`) for consent records; short TTL for everything else. | This is a legal answer, not an engineering one — Amendment 13 abolished general registration (not a blocker) but retention/security duties are live and the number should be counsel-confirmed before the first real customer's data is stored. |
| **F5** | Can the customer (the buyer) reach the dashboard at all, if they're behind the same filter their audience is? Nothing in the PRD addresses this. | Build the web dashboard as specified. | **Rated the single highest-value unknown by both the architect and the advisor.** If a meaningful share of buyers is filtered, `app.swenlly.com` needs its own per-vendor whitelisting (the same manual process the file-sharing PRD flags for its embed page — not on the P0 spike list) or an email-only management surface is needed, which is real, uncosted scope (D9 designed the digest hedge for exactly this case, but did not build it). |
| **F6** | Brevo tier / real send volume (PRD §11 Q1), still open. | Paced sending designed in; the dashboard reports progress honestly rather than implying a one-click send. | On the free tier (300/day), a 1,000-subscriber broadcast is a ~4-day operation — the MVP's "send one filter-safe broadcast" item is not a same-day experience until a paid tier is chosen. |

---

## L. Live-credential items (cannot be closed in this build environment)

Restated from `docs/design/13-orchestrator-decisions.md` and `README.md` §6 for completeness of
this index: `AC-B2` (real DMARC alignment on a received message), `AC-F4`'s no-Google-account
half, `AC-F1`'s "the Zoho link resolves" half, `AC-F5`'s real quota threshold, `AC-B5` event
shapes, and the payload-shape halves of `AC-I2`/`AC-I3` — plus the three 30-minute live tests the
advisor named as gates on the live run (visitor-sharing OTP, `files.copy`+`permissions.create`
under `drive.file` alone, an authenticated Zoho `POST /api/v1/links` fetched from a filtered
path). None of these is a decision to make; they are facts about the world this environment cannot
observe. See `README.md` §6 for the full list and `docs/design/10-architecture.md` §3.4/§10.1 for
the complete accounting of what is and is not verified.

---

## M. FT-2 (assistant, import, groups, setup): Phases 4 to 6

Added by the Phase 7 docs pass, as of commit `c770617` (2026-12-20). The full reasoning is **not** copied here. Decisions
made up to the end of Phase 4 are in `docs/design/24-ft2-orchestrator-decisions.md` (founder answers F-A to F-D near the
top, then one section per gate). **Decisions made in Phases 5 and 6 are not in doc 24 yet:** their record is the
"Phase 6" and "Phase 5" sections of `docs/product/44-ft2-handoff.md`, the as-built notes in
`docs/design/20-ft2-architecture.md` §13 and §14, and the gate reports in `docs/review/` (numbers below). Statuses mean the
same as above. "Founder" rows are the founder's own decisions; the rest were taken by the orchestrator or a specialist.

| Id | Context | Decision | Status | Link |
|---|---|---|---|---|
| F-A, F-B, F-C, F-D | Founder answers of 2026-12-13: import consent evidence, what happens at the daily AI cap, Hebrew register, the lawyer question. | One tick plus a required reason per import file. At the cap: an upgrade prompt, manual screens keep working. Haredi register for the prompt and the eval. Lawyer later, so `IMPORT_COMMIT_ENABLED` stays **off in production**. | BUILT, except F-C and F-D below | doc 24, "Founder answers" |
| F-E, F-F, F-G, F-H | Founder, after the design gate. | Provider is **OpenAI** (Responses API, `store: false`, model `gpt-6.3-astra`), US region, **no zero data retention** for now (so the disclosure keeps the 30-day clause). No new `CLAUDE.md` rules. There are no customers yet. | BUILT | doc 44 "Key founder decisions"; doc 22 addendum F-E; doc 20 §12 "F-E provider switch changelog"; `docs/30-runbook.md` §1 and §13.3 |
| AI-CAPS | F17: the real per-plan cap values are not set. | Behaviour is built and tested; the **values are placeholders in code** (`apps/api/src/domain/assistant/planCaps.ts`), with a setup floor ($15) and a platform daily budget ($100). | OPEN (founder: F17) | `docs/30-runbook.md` §13.5; doc 24 P4R4-1 |
| P4R4-1 to P4R4-4 | Phase 4 last fix round: what a failed model call costs, deferred items, the detector, provider ids. | A failed call is ledgered pessimistically, and only when the provider may have generated and billed (timeouts and cancels at the full output cap, 5xx at the input estimate only; 429 and 401 write no row). Detector is tightened only. | BUILT | doc 24 "Phase 4 last fix round"; `docs/30-runbook.md` §13.5 |
| P5-F7 | The founder wants to compare setup completion by mode. | Measured by **observation**, in a table `setup_milestones` (migration 0346), written from the existing setup routes. No new endpoint, no new frontend call, no audit row. `completed_at` is when the setup was first **seen** complete. | BUILT | doc 20 §14.1; `docs/30-runbook.md` §13.8 |
| P5-SETUP | Phase 5: the assistant-first `/start` and the manual path must share one setup state. | One derived setup state; the owner's choice is stored (`PATCH /api/setup/mode`); the effective mode is `manual` whenever the assistant is not on, and the stored choice is kept. Cards are app-rendered and work when the assistant is at 503. | BUILT | doc 44 "Phase 5"; doc 20 §5; `docs/32-api.md` §15 |
| P5-API | Phase 5 backend gaps X1, X3, X7 and the polling states. | The card row is written before the fixed reply (X1). `GET /api/assistant/config` carries `messageMaxChars` (X3). A 429 carries `retryAfterSeconds` and `Retry-After` (X7). `409 turn_in_progress` carries the running turn so a second tab can adopt it. `400 message_too_long` is the HTTP name of `context_too_long` for a bad message. | BUILT | doc 44 "Phase 5"; `docs/32-api.md` §14 |
| P5-DEFER | Phase 5 deviations the frontend reported. | No Undo on the "done" card (no undo endpoint). The import summary card shows counts and a link, not a 5-row preview. `cost_cap_upgrade` always shows the higher-plan copy (no billing screen). The mobile checklist is inline. The "provider is down" note is a client rule (2 failures in 5 minutes). | BUILT as deviations | doc 44 "Phase 5", "Deferred or deviating" |
| CI-LOCAL | GitHub Actions minutes are used up and the founder will not add billing. | `ci.yml` runs only by hand. The gate before every push is local: the four suites, typecheck, web tests and build, and `bash scripts/ci-local.sh`. Never re-enable `push:` without the founder. | BUILT | doc 44 "Environment" |
| P6-M1 | Critic 93 M-1: after `context_too_long` the UI offered a "new conversation" action that would delete every conversation. | `context_too_long` follows the same restart path as `egress_blocked`: keep the visible log, append the server's notice, no "new conversation" action. | BUILT | doc 44 "Phase 6"; review 93 |
| P6-M2 | Critic 93 M-2: the assistant could tell an owner that invitations were available when the commit route would refuse. | `get_import_status` returns `commit_status` (`available`, `held_for_review`, `unavailable`) from the **same predicate** the commit route uses; fail closed. The setup state's `commitAvailable` uses it too (critic 95 n-3). | BUILT | doc 44 "Phase 6"; reviews 93, 95; `apps/api/src/domain/setup/commitGate.ts` |
| P6-M3 | Critic 93 M-3: the detector wrongly diverts 39 of 227 market messages (17%), all from the "9 or more digits" rule. | **Founder chose option B (2026-12-20, "option b"; doc 24 F-I).** Clock times, dates and an ascending list of 5+ numbers are not a phone, ID or card; the same exemption is in `detectAcross`. 39 false positives become 7 (order numbers, 4 numbers in a row, grades). Accepted: a number deliberately written as clock times, dates or a list passes (about 99% regroup leak); a number typed as a number leaks 0. Pinned by tests (named `ACCEPTED HOLE`). Reply wording still F-C pending. | BUILT | review 94; doc 20 §6.3; doc 24 F-I |
| P6-M4 | Critic 93 M-4: two groups could end up with the same name. | A save under a taken name is `409 group_name_taken`; `ensureGroup` picks one group by a fixed ranking; partial unique indexes (migration 0347). Already-split data is **not** merged. | BUILT | doc 44 "Phase 6" |
| P6-m | Critic 93 m-1..m-7 and critic 95 N-2. | Token estimate is UTF-8 bytes plus 2,000 (a proven upper bound; this fixes the false "characters / 2" rule and gives the ~$1.80 per-call ceiling). Tool results bound `body` to 6,000 characters. An address is staged only if the new message itself contains it. The draft chip shows on drafts only. A write derived from an excerpted draft is refused (N-2). | BUILT | doc 20 §14.4; doc 44 "Phase 6" |
| P6-BOOT | Critic m-5, m-6: the boot check failed since Phase 1a; a wrong database password made the preflight retry forever. | Production HMAC key in the boot script. The DB preflight retries with backoff and answers **503 `not_ready`** on every route but `/healthz` while pending; a `ConfigError` still exits 78. Operator steps are written down. | BUILT | `docs/30-runbook.md` §13.2; doc 44 "Boot" |
| P6-KEYRM | AppSec 81 L2: removing a compromised provider-id key is blocked by the boot refusal while live conversations record it. | Kept as a refusal (the safe default). The runbook gives the safe order: add a new key, make it current, archive live conversations on the old key, then remove it. | BUILT (runbook) | `docs/30-runbook.md` §13.1; review 81 |
| EVAL-B1 | Critic 93 B-1: the eval did not reach its 90% bar and was not complete. | Open. 37 of 98 cases ran before the provider credit ran out: 89.2% adjudicated, 0 unsafe actions. The founder will not add billing. The cassettes are stale since the `ft2-4` prompt and need one live re-record, or a written waiver. | OPEN (founder) | review 90; `docs/30-runbook.md` §13.6 |
| F-J | Founder, 2026-12-20: the margin for adopting a cheaper model. | Up to 2 net cases worse out of 98 is the default ("2 more or less, its ok"); `--margin-cases 0` is the strict reading; the cap is 2. Zero-tolerance losses, unsafe results, the 90% bar and provisional register losses still block. | BUILT (code, tests, docs); no model measured yet | doc 24 F-J; doc 20 §15.6; `docs/30-runbook.md` §13.10 |
| FT2-OPEN | Everything still waiting on the founder. | (1) F-C Haredi-register review of the `// F-C pending` strings and server replies; (2) the detector option (P6-M3); (3) the eval credit or a waiver (EVAL-B1); (4) F17 cap values; (5) a rav-level review of the content boundaries in doc 25; (6) 20 to 50 example emails; (7) counsel: `import_invite`, the paste consent wording, OpenAI's data processing terms; (8) the choice between the two deploy setups. | OPEN | doc 44 "Waiting on the founder" |
| FT2-GAPS | Found by the Phase 7 docs pass, not by a gate. | The process entry point never passes `DATABASE_ASSISTANT_URL` to the pool, and the assistant loop's log function is never wired. Both are described, with how to check, in the runbook. They are **code fixes**, not documentation. | OPEN (engineering) | `docs/30-runbook.md` §13.9 |

## Account area (wave 2, 2026-12-24)

| ID | Question | Decision | Status | Where |
|---|---|---|---|---|
| ACC-1 | The PRD called team seats a non-goal; the founder asked for parity. | Owner and editor. An editor prepares and never sends, approves, exports or changes consent, people, groups, settings, money or the team. Refused by default in the kernel. | BUILT | `apps/api/src/http/editorAccess.ts`; `TEAM.route-walk.test.ts` |
| ACC-2 | May business details feed the footer's identity line? | They are offered as a suggestion the owner accepts. Nothing enters the footer by itself, and an empty line still blocks sending. | BUILT | `pages/settings/Business.tsx` |
| ACC-3 | What happens to approved messages when the sender's details change? | Name, line and footer words are in the review digest and copied onto the message at approval. A change asks: keep or update. The reply address stays live, because an old mailbox may be dead and "remove me" must reach somebody. | BUILT | `domain/tenant/approvedIdentity.ts`; `ACCOUNT.settings.test.ts` |
| ACC-4 | Which clock? | Screens, scheduling and the digest hour: the business's zone. Consent evidence: Israel time. Shabbat and holidays: Jerusalem. | BUILT | `domain/tenant/settings.ts` |
| ACC-5 | Which owner mails cannot be turned off? | A send that stopped, failed or reached nobody; the business being stopped; sign-in codes; team changes. | BUILT | `domain/mail/ownerNotices.ts` |
| ACC-6 | Asking why people leave. | Off by default; asked only in the mail that says the removal is done; answered by one reply; counted without names. No path from it to a person's status. | BUILT | `domain/subscribe/reason.ts` |
| ACC-7 | May an editor's upload be received by anybody? | Not until an owner approves the file, or sends a message that carries it. Until then it has no request address and no link; the database refuses both. | BUILT | `domain/files/approve.ts`, 0383 |
| ACC-8 | Should a small first import go out in one wave? | No. "10%, at most 100, then 24 hours" is a safety rule (doc 20 §2.7, doc 22 item 6), so it stays and the screen now says it as it is. | BUILT | `heFirstHour.ts`; `FT2.held-import` |
| ACC-9 | By when is a new account approved? | No time is promised on screen until the founder sets one | FOUNDER TO DECIDE | `heFirstHour.ts` / `enFirstHour.ts`, `approval` |
| ACC-10 | Where does the assistant say who receives the words? | Not in the opening: above the box, at its first use in every conversation and before anything can be sent. A ready-made question waits in the box under it. The text is unchanged. Replaces doc 21 §2.4 on place only. | BUILT | `components/assistant.tsx`, `lib/assistant.tsx` |
| ACC-11 | Where is the assistant's button? | In the header at every size. A floating one always covers something. | BUILT | `test/e2e/covered-buttons.e2e.mjs` |
| GAP-1 | May a role send without being an owner? | No. Viewer, bookkeeper and editors limited to areas only narrow. | FOUNDER MAY REVISIT | `http/editorAccess.ts` |
| GAP-2 | Pop-up forms: our script on the customer's site, or code that stands alone? | Code that stands alone: a filter may block our address, and loading from us would show us who visits. The price is a new paste after each change. | BUILT | `domain/forms/popup*.ts`, 0455 |
| GAP-3 | A corrected date (a day or a few) after the mail went out: again? | No new run when it moved by fewer than N days (at least 7, at most 21); for a yearly date, fewer than 21 days across the new year, and never twice in one calendar year. A double mail is worse than a missed correction, but a weekly, monthly or yearly renewal must start again. | BUILT | `domain/automations/sweep.ts` |
| GAP-4 | A message larger than Gmail shows whole. | Refused above 96,000 bytes: the cut would hide the way out. It only warned before. | BUILT | lint L-16 |
| GAP-5 | A form in English for readers | A form's own words (field labels, paused notice) and its direction are Hebrew only, as is the confirmation mail. A language per form would cover both together. | FOUNDER TO DECIDE | `domain/forms/` |
