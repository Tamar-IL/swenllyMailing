# Orchestrator Decision Record — Design Gate

Binding answers to every concern raised by the advisor (`12-advisor-memo.md`) and the architect
(`10-architecture.md §12`). Build agents follow this file; where it says **FOUNDER**, the item is
carried to the founder unresolved and the build proceeds under the stated stricter default.

**Governing rule** — `00-README.md` precedence rule 5 + PRD §9: the safety/consent invariants in
`docs/research/03` may only be made **stricter**, never relaxed. Every "resolved" row below is
either strictly stricter than the PRD, or the only reading under which an acceptance criterion is
implementable at all. Nothing here relaxes a control.

---

## Resolved by the orchestrator (build this; no founder input needed)

| # | Concern | Decision | Why this is not a founder question |
|---|---|---|---|
| A2 | Transactional mail needs a machine `Reply-To` | **Build it.** The locked `Reply-To` = owner rule governs **marketing broadcasts** — it exists for owner branding and replies. System mail (confirm / welcome / file delivery) uses `cust-<id>+confirm-<tok>@` / `+file-<tok>@` so the automation loop can close, with the owner's name still in `From`. | A "כן" reply that lands in the owner's mailbox cannot activate a subscriber. Under the literal reading AC-S2 is unimplementable, so this is the only reading in which the locked model works at all. |
| A3 | PRD Flow C dropped `research/03`'s allowlist-or-confirm; precedence rules appear to conflict | **Build the stricter reading.** Per-tenant `unknown_requester_policy`, default **`confirm`**: a confirmed subscriber or allowlisted address gets the file immediately; a genuinely unknown address gets a "reply to receive" confirmation first. | `00-README` rule 1 (PRD wins) is **scoped by** rule 5 (`03` is authoritative for safety controls, no PRD may relax them) and by PRD §9's own "stricter only" clause. The rules do not actually conflict — rule 5 is the narrower, controlling one. AC-F7 still asking for "allowlist/confirm status" confirms the control was meant to survive. Closes the one hole the share-to-verified-From property does not: a **leaked or forwarded `+file-` token**. |
| A5 | Does "retire the old copy" (PRD §8) mean revoke? | **Retire = no new shares on that copy.** Existing viewers keep working; nothing is revoked. | Revoking would strip access from everyone who already received the file, contradicting AC-F5's promise that a requester always receives a working share. |
| A7 | Complaint handling unspecified | **Spam complaint → UNSUBSCRIBED immediately + permanent suppression.** | Stricter than the PRD, which is permitted. Justified by the shared-sending-reputation risk (`research/06 §5.4`) that the platform-domain model creates. |
| A6 | AC-F4's "~20 MB attachment" is above real provider limits | **Threshold is config, not a constant.** `ATTACHMENT_MAX_BYTES` defaults to 15 MB and is reconciled against `outboundMail.senderCapabilities()` at live bring-up. | Base64 inflates ~33%, so a 20 MB file is ~27 MB on the wire against a commonly ~10 MB request cap. The PRD says "~20 MB"; honoring the tilde is engineering, not a scope change. **The live number is reported to the founder.** |
| A4 | AC-S3 (retain raw proof) vs §9 (short retention on raw inbound) | **Build both.** The two consent-bearing messages are copied into `consent_records` with a configurable legal-proof retention; **all other** raw inbound bodies purge on a short TTL. | Both requirements are satisfiable at once; only the *period* is contested. See F4 below for the part that is genuinely the founder's. |
| A12 | Own-domain sending: locked as a decision, absent from MVP scope | **Seam only.** Sender-identity resolution + the settings column exist; domain onboarding, DNS guidance and DKIM provisioning are not built. | PRD §6 does not list it in the MVP and it has no acceptance criterion. Building it unasked would widen the thin slice. |
| A9 | Login and password reset must be link-free | **Code-based auth, no HTTP links in any email we send.** | Forced by the product thesis: a link on an unwhitelisted domain does not load. A login flow that assumes links work is the exact failure this product routes around. |
| A13 | Plus-addressing may not survive every client | **Parser accepts both `+` and `-` as the separator, case-insensitively.** Measure survival in the live run. | Cheap defensive parsing now; the measurement is a live-credential item. |
| ADV1 | Central Drive identity | **A real Google user account with the `drive.file` scope only.** Never a service account (zero Drive storage quota since 2023-06-01); never `drive` or `drive.readonly`. | Advisor lesson, on file in `docs/lessons.md`. Strictly safer and factually forced. |
| ADV3 | NetFree de-whitelisting must be a config change | **`DeliveryLane` interface, all three lanes built in the MVP, uniform result object, per-tenant selection + global kill-switch with a test that flips it.** A raw provider URL is never the contract. | Advisor lesson. The alternative is a rewrite when the #1 external risk fires. |
| ADV4 | Central-account single point of failure | **Stay shardable without sharding:** `storage_accounts` table from the first migrations, credentials resolved per account row, provider ids never used as durable file identity. | Advisor lesson. The whole bill is one table + one indirection + one naming rule. |

## Carried to the founder (build proceeds under the stated default)

| # | Question | Default being built | What changes if the answer differs |
|---|---|---|---|
| **F1** | **AC-B3 reply-based unsubscribe is not implementable under the locked sending model** — `Reply-To` = owner means "הסר" lands in a mailbox we do not read. | Keep the lock. **Add** a pre-filled `mailto: cust-<id>+unsub-<token>@` button (link-free, same pattern as Button B) + an RFC 8058 `List-Unsubscribe` header, **and** a one-click "mark unsubscribed" in the dashboard for replies that reach the owner directly. | If the founder prefers, relax the `Reply-To` lock for broadcasts only and read unsubscribes directly. The additive default satisfies AC-B3's substance either way, so this does not block. |
| **F2** | **AC-F4 contradicts PRD §2 and §6.** AC-F4 requires the large-file lane to open for a recipient with **no Google account**; §6 lists that exact case as a deferred gap; §2 defines the email-only audience as Google-services-only. | Build the single code path (`permissions.create` to the DMARC-verified From). Mark AC-F4's no-Google-account half **live-credential-only and currently UNCONFIRMED**. | Amend AC-F4 to the Google-account path and split the gap out as a deferred AC-F4b. Does not change a line of code — only what QA is allowed to claim. |
| **F3** | **Google Drive account type** (PRD §11 Q2) — personal Gmail vs Workspace. | Account-type-agnostic code; `storage_accounts` makes the choice a row, not a rewrite. | Advisor recommends **Workspace**, because visitor sharing appears Workspace-admin-gated and a personal account has no support channel for a platform-wide SPOF. Migrating later changes every Drive file id and **silently kills every already-issued share** — so this is cheap now and expensive later. |
| **F4** | **Consent-record retention period** (PRD §9 + Amendment 13). | Config default **7 years** for consent records; short TTL for all other raw inbound. | A legal answer, not an engineering one. Registration is **not** a blocker (Amendment 13 abolished it) but retention and security duties are live. |
| **F5** | **Can the customer (the buyer) reach the dashboard at all?** Nothing in the PRD says whether the buyer is behind the same filter they are sending into. | Build the web dashboard as specified. | If a meaningful share of buyers is filtered, `app.swenlly.com` needs its own per-vendor whitelisting (the same manual process `research/08` flags for the embed page — **not on the P0 spike list**), or we need an email-only management surface, which is an uncosted scope item. **The architect and I both rate this the highest-value unknown.** |
| **F6** | **Brevo tier** (PRD §11 Q1, still open). | Paced sending designed in; the dashboard reports progress honestly. | On the free tier (300/day) one broadcast to 1,000 subscribers is a **four-day** operation. MVP item 3 is not a one-click experience until a paid tier is chosen. |

## Live-credential items (cannot be closed in this environment — QA must not claim them)

`AC-B2` (real DMARC alignment on a received message) · `AC-F4`'s no-Google-account half ·
`AC-F1`'s "the Zoho link resolves" half · `AC-F5`'s real threshold · `AC-B5` event shapes ·
the payload-shape halves of `AC-I2`/`AC-I3`. Everything else closes against the fakes.

Plus the three 30-minute live tests the advisor named as gates on the *live* run, not the build:
visitor-sharing OTP (personal vs Workspace) · `files.copy` + `permissions.create` under
`drive.file` alone · an authenticated Zoho `POST /api/v1/links` fetched from a filtered path.

---

## Round 2 — concerns raised by the product-designer (`11-ux-flows.md §8`)

### Resolved by the orchestrator

| # | Concern | Decision |
|---|---|---|
| **D6** | **AC-S2 read literally ships broken software.** "Replying **כן**… any other reply leaves them PENDING" means a real person answering `כן!`, `כן תודה`, `מאשר`, or with the quoted original beneath their reply stays PENDING forever and never gets on the list they asked to join. | **Normalize before matching, never widen consent.** Strip the quoted reply block, signatures, punctuation, niqqud and whitespace; match against a **small closed set** of Hebrew affirmatives. Anything that does not match sends **one** "we could not read that" clarification mail and the subscriber **remains PENDING**. Ambiguity never activates anyone — the failure mode stays "not subscribed", which is the legally safe direction. The closed set and the normalization rules are data, unit-tested, and listed in the data model doc. |
| **D4** | **Israeli spam-law labelling and sender-identification duties appear in no requirement and no AC.** Amendment 40 requires a advertising label, identification of the sender, and opt-out instructions. Nothing would have checked them. | **Add AC-B6** (a *new, stricter* criterion, which §9 permits): every broadcast carries the `פרסומת` label, the sender's identification, and opt-out instructions; the composer cannot send without them. Registered as a gap in the PRD, not a silent addition — **the Hebrew wording needs counsel review** (folded into founder question F4). |
| **D8** | Single opt-in offered as a **self-serve toggle** is a legal footgun at ₪1,000/message. | **Support-assisted for the MVP.** The mode is still recorded and displayed per customer (AC-S6 satisfied), but a customer cannot flip themselves to the weaker consent mode unattended. Stricter than the PRD; permitted. |
| **D5** | Unsubscribe keywords honored only on the unsubscribe address. | **Honor unsubscribe intent on *every* tenant address**, including the bare catch-all and the file-request addresses. Never make a person hunt for the right address to stop hearing from us. |
| **D12** | The self-test needs a real subscriber path without polluting the list. | **`is_test` flag** on subscribers. Excluded from consent counts, from legal reporting, and from broadcast segmentation. |

### Deferred (designed, not built)

| # | Item | Decision |
|---|---|---|
| **D9** | Daily email digest of dashboard activity | **Designed, not built in the MVP.** It is the natural hedge for founder question F5 (a filtered buyer who cannot open the dashboard) — but building an email-only management surface before we know whether buyers are filtered is uncosted scope. Kept in the design so it is a build task, not a redesign, the moment F5 is answered. |
| **D11** | Name personalisation in broadcasts | Not built. The designer argues against it; nothing in the PRD asks for it. |

---

## Round 3 — escalations from the backend engineer (Phases 0–2)

| # | Escalation | Decision |
|---|---|---|
| **B2** | Invented rule: a confirmation must come from the subscriber's **own** address; a `כן` from a different address confirms nobody. | **Adopted.** The `+confirm-<token>@` address is unguessable but a token can be forwarded, and the confirmation *is* the consent record. Same property as AC-F3, applied to consent. Strictly stricter. |
| **B3** | The unsubscribe acknowledgement's `Reply-To`: UX §4.3 says the owner's email, but its own copy invites the command "הצטרפות", which must reach a machine. | **Bare tenant address** (UX §4.0 rule 9 wins over §4.3). A command that lands in a mailbox we do not read is the AC-B3 defect again. |
| **B4** | A subscribe request from an already-ACTIVE address currently sends nothing. | **Send a short "you are already on the list" acknowledgement.** It is a direct reply to a DMARC-verified inbound request from that same address — the same class as the confirmation mail, not marketing — and the rate gate bounds it. Silence here is the "invisible automation" risk (PRD §10 risk 3) in miniature. |
| **B5** | D12's `is_test` is set when the requester equals `tenants.owner_email`. | **Adopted** as the MVP rule. |
| **B1** | `v_consent_proof` does not expose the raw request/confirmation texts AC-S3 asks for; the API reads `consent_records` under RLS instead. | **Add the two text columns to the view** in the dashboard phase (a new migration), so the proof screen has one read path and `security_invoker` still applies. |
| **B6** | `npm test` hung in ~half of runs: `DROP DATABASE … WITH (FORCE)` never settled although the server had finished — a lost socket wake-up. Bounded with an unref'd deadline; root cause not found. | **Accepted as bounded**; the deadline stays (comment in `test/helpers/db.ts` says why). Root cause is an open item for code review, not a build blocker. |

---

## Round 4 — escalations from Phases 5–7 (files, lanes, Sharing Engine)

| # | Escalation | Decision |
|---|---|---|
| **C1** | UX §4.6 writes the file-confirm address as `cust-<id>+file-<tok>+confirm-<nonce>@`, a double-plus form the §11 grammar rejects. Built on the existing `+confirm-<nonce>@` slot with the nonce stored on `file_requests`. | **Adopted; the grammar wins.** Identical recipient experience. UX §4.6 is to be reconciled to the grammar, not the reverse — one canonical address form is a security property (AC-I1). |
| **C2** | No HTTP upload route was registered — session auth is Phase 3, and an unauthenticated upload endpoint would be a hole. | **Correct call.** Wired in the post-merge integration step, behind session auth, along with the broadcast send route. |
| **C3** | Per-file rate limiting is keyed on the token, not the file id, because the rate gate runs as `swenlly_system`, which by design holds no grant on `file_request_tokens`. | **Accepted for the MVP.** One token per file today, so the buckets coincide. Widening a system-role grant to prettify a counter is the wrong trade. Recorded as a known limit. |
| **C4** | `file_requests` has no uniqueness on (tenant, file, requester); a person who requests twice appears twice in the AC-F7 ledger. | **Keep as-is.** The ledger records *decisions*, and two requests are two decisions. The dashboard may group by requester; the data must not collapse them. |
| **C5** | Phase-2 templates carry the same latent risk that bit Phase 5: an unbounded owner name can push a line past the 72-column rule `sendMailHandler` enforces, leaving the job `queued` forever and the recipient hearing nothing. | **Fix in the integration step** — apply `wrap72` to every template, with a test that renders each template with a 60-character Hebrew business name and asserts it sends. A mail that silently never sends is the worst failure this product can have. |
| **C6** | If Google degrades sharing *silently* (`shareCapSilent`) rather than erroring, the engine does not detect it; the requester is told a file is coming that may not open. Documented as a passing risk-probe test. | **A design gap, carried to the live run.** Phase 9 must measure which failure mode the real API exhibits; if silent, the engine gains a read-back verification after each grant. Added to the live-credential list. |

---

## Round 5 — escalations from Phase 4 (broadcast & outbound)

| # | Escalation | Decision |
|---|---|---|
| **E1** | `daily_send_budget` is unset for every tenant, so the effective cap is `min(300, provider budget)` — the free-tier number. | **As designed under F6.** A 1,000-person broadcast is a four-day operation until the founder picks a Brevo tier; the dashboard says so honestly rather than hiding it. |
| **E2** | No stuck-job reaper: if the process dies mid-`send_broadcast`, the job stays `running` forever and the broadcast sits in `sending`. Pre-existing gap across every job kind. | **Fix in the integration step** — a `locked_at` timeout sweep that returns a stale `running` job to `queued`, with a test that kills a run mid-flight and proves the sweep reclaims it. This is a live-bring-up blocker; a broadcast that can wedge forever is not shippable. |
| **E3** | `POST /u/:slug/:token` (one-click unsubscribe) is unauthenticated and state-changing with a bearer token in the URL path; `outbound_sends` is DUAL-class so `swenlly_system` can read every tenant's send log. | **Routed to the appsec gate** with the engineer's own analysis attached: blast radius is "one person stops receiving mail" (the fail-safe direction), the token is single-purpose by the address grammar, and DUAL-class is the only way a delivery event can find its tenant. Appsec decides whether token-in-URL logging needs redaction. |
| **E4** | Migration 0010 adds `outbound_sends`, which `14-data-model.md` does not describe, and it grows monotonically with no retention job. | **Data-model doc updated in the documentation step; retention job added in the integration step** alongside the existing purge handlers, same TTL family as `delivery_events`. |
| **E5** | The `פרסומת` label and footer wording are implemented as the designer wrote them and are not lawyer-reviewed. AC-B6 proves the mechanism, not the wording. | **Folded into F4** (counsel). The mechanism refusing to send without the label is the engineering deliverable; the words are counsel's. |
| **E6** | Hard bounce writes a **non-permanent** suppression (365 days) plus `BOUNCED`; only complaints are permanent. A permanent bounce would mean a mail server's bad week bars a person forever. | **Adopted.** The durable stop is the `BOUNCED` status and the rule that `BOUNCED → ACTIVE` is illegal — coming back costs a fresh DMARC-verified confirmation, which is itself the evidence the mailbox works. Stricter-and-fairer than a permanent row. |
| **E7** | Three edits to files owned by other phases: `sendMail.ts` now records system mail in `outbound_sends`; `confirm.ts` clears `hard_bounce` suppressions on a verified re-confirmation; the outbound fake maps budget exhaustion to `RateLimitedError` rather than `PermanentError`. | **All three adopted.** Each is the correct reading: an unattributable confirmation bounce keeps mailing a dead box; a DMARC-verified re-confirmation is proof of life; and marking recipients dead over a quota that resets tomorrow is the wrong failure direction. Verified compatible — 543/543 on the merged tree. |

---

## Round 6 — escalations from the backend integration pass and the merge

| # | Escalation | Decision |
|---|---|---|
| **G1** | Two green unit tests asserted a placeholder shape (`:lane:mailto`) the real grammar rejects; L-05 was **blocking the product's own generated two-button block** and never examining the raw pasted URL it is named for. Both rewritten against `buildFileBlock` itself. | **Adopted, and the pattern is the lesson:** a lint test that imitates the generator goes stale the moment the generator moves. Tests of a format drive the real producer, never a hand-written likeness. |
| **G2** | `send_broadcast` never resolves lane placeholders — a stored `{{swenlly:…}}` would ship to recipients as literal text. | **Shipping blocker; fixed in the wiring task** (resolve at send time per lane context, kill-switch-aware, with the fake ESP's captured bytes asserted). |
| **G3** | `filterLint`'s placeholder regex is looser than the resolver's, so the lint can believe a file is referenced where the resolver will leave literal text. | **Fixed in the wiring task:** the lint imports the resolver's parser; one source of truth; a malformed placeholder is a blocking finding. |
| **G4** | The four purge jobs (`purge_pending_subscribers`, `purge_raw_inbound`, `purge_webhook_nonces`, `purge_outbound_sends`) have **no scheduler** — nothing enqueues them. | **Routed to devops/platform** in the proof-gate round. Until scheduled, the retention invariants (AC-S5, §9 short retention) are implemented but not *running*. This must be closed before live bring-up, and the founder summary says so. |
| **G5** | Decision B4 (already-on-the-list ack) was recorded but never implemented; `subscribe.ts` returned silently. | **Fixed in the wiring task.** A decision that is recorded but not built is worse than no decision; the wiring task adds the template and the test. |
| **G6** | Merge interaction: Phase 4 moved the harness origin to https (RFC 8058); the dashboard's session-cookie test asserted the plain-http shape and failed on the merged tree. Code was correct on both sides (`__Host-` requires `Secure`). | **Test updated to the production shape.** Recorded here because a green test was changed after a merge and a reviewer should see why. |
| **G7** | Reaper design: lease + fencing token rather than heartbeat, because `claim` commits before the handler runs and `SKIP LOCKED` therefore says nothing about process liveness. | **Adopted.** The reasoning is in the queue code; `JOB_STALE_AFTER_MS` deliberately equals the broadcast stale-recipient window so a reclaim can never outrun its own recipients' locks. |

---

## Round 7 — backend contract gaps found by the Composer/Files frontend (not guessed around)

| # | Gap | Decision |
|---|---|---|
| **H1** | `GET /api/broadcasts/:id` carries no `scheduledAt`, so a reload during the L9 60-second cancel window loses the live countdown (the status chip stays correct). Worked around via router state. | **Add `scheduledAt` to the read shape** in the post-gate polish; the countdown must survive a reload. |
| **H2** | No endpoint retries a failed/disabled public-link lane after upload, though UX §2.6 mocks a `[נסו שוב עכשיו]` button. The frontend omitted the dead button rather than fake it. | **Correct call.** A retry endpoint is a post-MVP item; the explanation-only state is honest. Recorded as deferred. |
| **H3** | The send-confirmation modal's exclusion line shows only the *pending* count; the unsubscribed/bounced/suppressed breakdown is computed at materialisation inside the send job. | **Accepted for the MVP.** Materialisation is the truth and runs inside the job by design (AC-S4); a pre-send estimate that could disagree with it would be the "numbers are not true" failure the visual system forbids. The report screen shows the real breakdown after the fact. |

---

## Round 8 — the AI Red Team gate (Step 4), fixed by Trust & Safety

| # | Escalation | Decision |
|---|---|---|
| **A3 (tightened)** | RT-06 (`docs/review/22-red-team.md`, CRITICAL-adjacent MEDIUM): `confirmRequest.ts` completed A3's confirm loop by adding the requester to a TENANT-WIDE, non-expiring `requester_allowlist` entry — so `evaluateTrust` returned `allowlist` for that address against **every file the tenant owns**, not just the one just confirmed. One leaked `+file-` token (the cheapest source is the product's own broadcasts) plus one legitimate confirmation bought standing access to the tenant's whole library. | **A3's own text is read literally from here on: a file-request confirmation is consent about ONE named file, never a standing credential.** `evaluateTrust` now checks a per-file signal first — a prior GRANTED `file_requests` row for this exact `(tenant, file, requester)` — and returns `confirmed`, never `allowlist`, for it. The tenant-wide `requester_allowlist` table and `isAllowlisted`/`addToAllowlist` are UNCHANGED and still exist for their own purpose (an owner-curated allowlist, `research/03 §2` control 2) — `confirmRequest.ts` simply no longer writes to it. UX §4.6's "the step never repeats for them" still holds, scoped to the file just confirmed; every OTHER file costs a fresh round trip, which is what A3 promises. See `apps/api/src/domain/files/request.ts`'s `evaluateTrust` and `apps/api/src/domain/files/confirmRequest.ts`. |

---

## Round 9 — the critic (`docs/review/25-critic.md`)

| # | Finding | Decision |
|---|---|---|
| **C-1 (Fatal)** | **RT-01 is recorded as closed and is not.** The one path that still returns `pass` — the provider's `authentication-results` *field* with a matching authserv-id — is exactly the channel the red team showed a sender can occupy (Mailgun posts every MIME header as a form field), and the authserv-id is Mailgun's public identifier, so requiring an operator to type it is ceremony. The regression test covers the attacker writing our id into the **header**, not the **field**. | **Status corrected: RT-01 is OPEN, live-blocker.** Whether the provider's own result can be told apart from a sender-injected one is a fact only a real Mailgun payload gives (RFC 8601 §5 says a receiver strips prior A-R headers bearing its id; unverified for Mailgun). **Fix round 2 turns the unverified assumption into code:** an `INBOUND_AUTHRESULTS_VERIFIED` interlock, off by default, under which the auth gate can never grant `pass` — everything quarantines — until an operator has captured a live payload containing a *sender-injected* A-R header claiming our id and confirmed it is stripped or ranked below the provider's own. The runbook carries the exact procedure. The missing test case is added and passes only because the interlock quarantines. |
| **C-2 (Fatal)** | The four purge jobs are enqueued by nothing but tests; AC-S5 and §9's short-retention invariant do not execute. `progress.md` never said so. | **Fix round 2:** the worker's tick schedules the purge kinds on an interval (the reaper already lives there for the same reason — a scheduler that is itself a job cannot recover). `progress.md` corrected below. |
| **C-3 (Fatal)** | No tenant onboarding exists: the only `INSERT INTO tenants` is the dev seed, and `ensureRoute` (the Mailgun Routes call that makes the customer's address exist — PRD §6's first MVP bullet) is called by nothing. | **Fix round 2:** a `scripts/create-tenant.ts` operator CLI that creates the tenant + owner user and calls `ensureRoute` through the port, with a test that proves the route is provisioned. Self-serve signup was never MVP scope (§6 says "one real customer"); an operator CLI is the honest MVP shape. |
| **S-5** | A3's precedence argument ("rule 5 is narrower, so it wins") inverts `00-README`'s explicit *higher rule wins*; the conclusion was defensible on AC-F7's own text. | **Accepted; reasoning corrected.** A3 stands on AC-F7 requiring "allowlist/confirm status" in the audit log — a PRD-level requirement that only exists if the control exists — and on PRD §9's own "stricter only" clause. The specificity argument is withdrawn so it cannot become a precedent. |
| **S-7** | `/healthz` returns 200 with no database; a boot check against a nonexistent DB reported 18/23 green. | **Fix round 2:** `/healthz` checks the app pool; the boot check asserts it fails against a missing database before asserting anything else (the "make the gate fail once" rule, now in `CLAUDE.md` §3). |
| **S-2** | No deploy story; `PROVIDER_BLOB=s3` throws, so production would run the canonical bytes on a container's local disk — the architecture's answer to central-account extinction is currently anti-durable. | **Devops task:** CI workflow running every lane against a Postgres service, a Dockerfile, and the runbook stating plainly that the fs blob store is not production-durable and S3-class storage is a go-live prerequisite. Building the S3 adapter is deferred and named. |
| **S-1** | F1–F6 were recorded *for* the founder and never *put* to the founder. | **Accepted.** They are put explicitly in the closing summary, each with the default built and what changes. |
| **Lessons** | Five rows say the same rule; three should be culture. | **Promoted into `CLAUDE.md` §3** (gate-must-fail-once; trust rule at every entrance + unverified assumption is a blocker; implemented is not wired). |

