# FT-2: Orchestrator Decisions after the Design Gate (2026-12-13)

Inputs: `20-ft2-architecture.md` (architect), `21-ft2-ux-flows.md` (product designer), `22-advisor-ft2.md` (advisor).
Rule used: a senior team decides what is stricter or purely technical; anything that changes the product or the legal posture goes to the founder.

## Decided here (stricter than the PRD or purely technical)

| # | Question | Decision | Why |
|---|---|---|---|
| O1 | Manual single-address add is listed in the PRD as existing, but it is **not built** on any branch (verified by grep across all 5 branches) | Build it in Phase 1a as a one-row import, through the same consent path | The PRD was wrong. One pipeline, not two |
| O2 | AI-3 "counts/enums/IDs only" vs drafting (arch §11-B) | Accept **one named exception, `OwnerAuthoredText`** (drafts, templates and the owner's own words), still passed through the egress PII check. **Never** recipient data | Drafting is a core PRD job. The text is the owner's own, not recipient data |
| O3 | Malware scanning (arch C) | Structural scan + isolated parse + delete after parse. `FileScannerPort` is left open for ClamAV | We accept only CSV/XLSX and never store or serve the file. AV adds little and costs a daemon |
| O4 | Import commit vs billing "confirmations never blocked" (arch D) | **Gate the commit** by plan capacity and billing state | Stricter. Stops unlimited first-contact mail from a trial |
| O5 | Re-invite exclusions wider than the PRD; HMAC tombstone kept 24 months (arch F) | Accept | Stricter |
| O6 | Groups as fixed membership, not live rules (arch G, UX Q6) | Accept | Stricter. Avoids a segmentation back door |
| O7 | The owner's own address or phone typed in chat is also diverted (arch I) | Accept. The UX copy explains how to add it in the editor | It over-captures, which is the safe direction |
| O8 | Names typed in chat with no address or phone on the same line (arch H) | Accept the documented limit, and the AI never asks (AI-0) | Matches the founder's rule: "the user's own text is their responsibility; the chat must not ask" |
| O9 | Conversation retention: advisor 90 days vs architect 180 | **90 days** | Stricter of the two |
| O10 | Ask Anthropic for zero data retention; use only features that qualify for it | Yes | Advisor Q2 |
| O11 | Starting model | `claude-opus-5-5`. The effort level is set by the eval, not assumed. A downgrade must meet the advisor's bar (doc 22 Q3) | Advisor Q3 |
| O12 | Unmapped import columns are discarded (UX Q5) | Yes | Data minimisation |
| O13 | Composer group choice has no default once groups exist (UX Q7) | Yes | Sending to the wrong group is worse than one extra click |
| O14 | XLSX ships after CSV and paste (arch J) | Yes. Phase 1b | Our own minimal XLSX reader needs its own hardening pass |
| O15 | `IMPORT_COMMIT_ENABLED` defaults **off** in production until a lawyer answers the consent-email question | Yes | Advisor Q1: build GO, launch STOP for the confirmation email to imported addresses |

## Sent to the founder

1. How strong the consent evidence on import must be (one tick, vs a reason per file, vs a reason per row). The advisor and both designers recommend more than one tick.
2. What happens at the daily AI cost cap, and the cap's value (F16/F17).
3. Hebrew register and who supplies the golden examples (F19).
4. Engage an Israeli lawyer for the import first-contact question (advisor doc 22 lists 6 questions).
5. An Anthropic API key for the server, plus a request to Anthropic for zero data retention (needed at Phase 4).

## Founder answers (2026-12-13)

| # | Question | Answer | Effect on the build |
|---|---|---|---|
| F-A | Consent evidence on import | **One tick + a required reason per file** (paper form / existing customers / event sign-up / other + note) | One required `consent_basis` (+ note) per import, stored with the import's audit row and copied to each `owner_attestation` consent record. No per-row column |
| F-B | Daily AI cost cap reached | **Upgrade prompt** | The assistant pauses with a calm Hebrew message offering a higher plan. Manual screens keep working. Cap values come from plan config (billing PRD) |
| F-C | Hebrew register | **Haredi register** | The eval golden set and prompt are written in that register. **Needs 20–50 real example emails from the founder or customers** (blocks Phase 6 eval, not the build) |
| F-D | Lawyer for the import first-contact email | **Later** | `IMPORT_COMMIT_ENABLED` stays **off in production** until counsel answers (O15). Build and test proceed |

Also from the visual spec (`23`, §13): existing dark-mode contrast defect D1/D2 on the primary button. Fixed in Phase 5.

## Design-gate fix round 1: decisions on the critic's findings (`docs/review/60`)

Every row lists the doc sections it changes (lesson: decisions must propagate, not just be appended).

| Finding | Decision | Changes |
|---|---|---|
| **B1** first-contact email | New template `import_invite`, **purely transactional**: who asked (the owner's display name), "reply **כן** to join; if you did not ask, reply **לא ביקשתי** or ignore it and you will hear nothing more". It never reuses `subscribe_confirm`. Sent **once ever** per address per tenant. No clarification mail to imported people. A reply of "לא ביקשתי" suppresses the address for the tenant, counts as a **false-attestation signal** per import, and above 2% of an import's invites it halts that import, notifies the owner and alerts the operator. Pacing and breaker use the **advisor's numbers** (stricter): first wave 100, halt at >3% hard bounces or >0.3% complaints. The text is final only after counsel | arch §import/§consent, UX §import/§emails, `confirm.ts` design |
| **B2** consent basis | One enum, the founder's: `paper_form`, `existing_customers`, `event_signup`, `other` (note required). **No `verbal`** (30A requires writing). **No per-row column.** One basis + note per import, copied to each consent record | arch, UX, visual §6 |
| **B3** assistant role | Grants are derived **bottom-up from the tool catalogue**: a per-tool table of exact columns and functions. Read through allow-listed **views** (settings label/footer/lint, group counts, setup-state). An arch test forbids the assistant module from importing other DB pools. A **privilege snapshot test** on the role's real DB grants (also covers M5) | arch §5, tests |
| **B4** draft changed after review | Opening the send modal **locks** the draft version. `/schedule` and every owner commit after a review **must carry the digest of what was rendered**; a mismatch is refused. The assistant **never edits owner-saved templates** (it makes a new draft copy) | arch, UX §composer, routes |
| **M1** cost cap | AI allowance per plan in the plan config. When it is reached: a higher plan exists → **upgrade prompt** (founder); top plan or the platform-wide cap → "the assistant will be back tomorrow"; trial → upgrade prompt. Reset at **00:00 Asia/Jerusalem from the injected clock** | arch, UX states, billing plan config |
| **M2** production with commit off | Import and manual add **stage** and show "saved; invitations go out after approval". Onboarding step ① completes on **"list ready"** (staged + reviewed). The trial-review refusal applies to **commit** only, not to staging. *Founder note: adding contacts in production waits for counsel* | arch, UX onboarding, `entitlements.ts` |
| **M3** | Detected PII is replaced with placeholders **before** anything is persisted | arch gateway/store |
| **M4** | Tool errors map to fixed codes. Raw DB/driver error text never reaches the model, the audit detail or the logs | arch |
| **M6** | The server requires an explicit audience when groups exist; empty ≠ all | arch, routes |
| **M7** | The groups schema moves into the Phase 1a migration | plan, arch |
| **M8** | **One** setup-state definition, derived from records. "הגיע" is a stored owner event (owner-only route). Step ③ needs the owner's save click. Step ① = the "list ready" rule (M2) | arch, UX |
| **M9** | Architect redesigns the turn lifecycle: no transaction across LLM calls, a single running turn per conversation, a cancel endpoint, and the watchdog never fails a live turn. Copy states only what is true | arch, UX copy |
| **M10** | `owner_attestation` is **an addition, not a relaxation**. Pinned: always double opt-in, confirmed only by a DMARC-verified reply from the subscriber's own address, never sendable before that. A test pins each item | arch, migration |
| **M11** | Adopt all of advisor Q2: an owner off-switch, a disclosure naming Anthropic/USA, **90-day** retention, Israeli ID + card-number detectors | arch, UX |
| **M12** | Upload deleted after **72 h** (the stricter value); copy aligned | UX |
| Minors | Designer/architect apply the critic's Minors unless they disagree, in which case they say why | — |
| Designer follow-ups | A reviewed but **held** list is kept **at most 30 days**, then purged with an owner notice; the 72 h TTL applies only to staged rows not yet reviewed (data minimisation for people who have not consented). The attestation (tick + basis + note) is recorded **at save**; invitations go out only on commit. Group name ≤ 40 characters, chat input ≤ 2,000 characters, templates contain no file blocks. The manual-add dialog in doc 11 §2.2 loses the "ביקש בעל פה" option | docs 20, 21, 11 §2.2 |
| Architect follow-ups | **Import halt thresholds need a minimum count:** the false-attestation halt needs **≥ 3 "לא ביקשתי" replies AND > 2%** of the import's invites. The complaint halt (> 0.3%) applies from the existing breaker's **200-send floor**, and during the first wave of 100 a halt needs ≥ 3 complaints. One reply never halts an import. 200 invites/day (architect, stricter) accepted. Security-invoker views + column grants instead of SECURITY DEFINER accepted (the snapshot test sees real reach). **Backlog (Phase 2):** `runLint` stamps `lint_checked_at` with `new Date()`, which violates one clock; it must use the injected clock, with a test | doc 20 §2.7, §6.4; Phase 2 |

## Design-gate fix round 2: decisions on the re-check (`docs/review/61`)

| Finding | Decision | Changes |
|---|---|---|
| **N1** | Any reply from an imported, not-yet-confirmed person, unsubscribe words included, routes **at the pipeline entry** (before `classify` dispatches) to the import-reply branch: suppress permanently for the tenant, count it as a decline, **send no mail**. The acceptance test drives the full inbound pipeline and asserts zero mail jobs | doc 20 §2.9, `classify.ts`/`unsubscribe.ts` design |
| **N2** | **Supersedes the "Architect follow-ups" thresholds:** one combined halt rule. An import halts when declines ("לא ביקשתי"/unsubscribe) + complaints reach **≥ 3 events AND > 0.3% of its sent invites**; hard bounces stay at > 3%. The single rule is written into doc 20 §2.7/§8 and doc 21 §7.8 | docs 20, 21 |
| **N3** | Remove "ביקש ממני בעל פה" from doc 11 §2.2. Doc 21 §5.2A uses the one-row import dialog with the founder's basis enum | docs 11, 21 |
| **N4** | Asymmetric evidence: a quarantined reply from an imported person **may stop mail** (suppress) on release, but **never** confirms | doc 20 release design |
| **N5** | Product designer and architect agree on one setup-state table; doc 20 is the source and doc 21 quotes it | docs 20, 21 |
| **N6** | The 30-day held-list purge notifies the owner (UX copy). Step ① reverts to "not done" after a purge | docs 20, 21 |
| **N7–N9** | Architect: split `groups`/`templates`/`testsend` into pure modules like `composePure` (Phase 4). Route-review rule: cancel/delete are owner actions with `review: none` explicitly allowed (Phase 2). Orphaned turns are reclaimed lazily on the next request after deadline + grace (Phase 4) | doc 20 |
| N10–N20 | Apply unless there is a reason not to | docs 20, 21 |

## Design gate: PASSED (`docs/review/62`, 2026-12-13). Remaining items

| Item | Decision | Owner doc / phase |
|---|---|---|
| **R1** | One neutral reason for tenant-unsubscribed, declined and platform-blocked addresses, with no separate label. Doc 21 §7.3 fixed. Tests: rows-API contract + e2e for identical reason text | Phase 1a |
| **R2** | The delivery-event path **must** increment the batch counters (`invites_sent`, bounces, complaints) and evaluate the halt. The batch id is kept on the outbound-send row so a late event after the 7-day purge still resolves. Test: `B1.import-breaker.delivery.test.ts`, from real webhook events to a halt (made to fail once) | Phase 1a, doc 20 is the owner |
| R3 test-send daily cap | **10/day, 5/hour** (the stricter value). Doc 20 owns it; doc 21 quotes it | Phase 2 |
| R4 draft revert | **Not built** (the UX dropped the button; no revisions table, no revert route) | Phase 2 |
| R5–R7 | The backend engineer fixes them at build: the stale Reply-To sentence, the counter column name, and false alerts from the mail interlock | Phase 1a |

## Phase 1a gate: QA FAIL (narrow, `63`) + AppSec NO-GO for the prod flag (`64`). Fix-round decisions

| Finding | Decision |
|---|---|
| QA B-1 = AppSec M-2 | Wire the HMAC keyring boot interlock; a boot test without the old key id sees the refusal (made to fail once) |
| AppSec H-1 | Blob keys scoped by tenant and batch (no cross-tenant content addressing for import uploads) |
| AppSec H-2 + QA Minor | Streaming parse with an early row/byte cap, in an isolated worker with an **enforced** `IMPORT_PARSE_TIMEOUT_MS`; an early Content-Length check |
| AppSec M-1 | `IMPORT_COMMIT_ENABLED` defaults **false** everywhere except `NODE_ENV=test`/`development` with no live provider; boot refuses an implicit default on any live provider |
| AppSec M-3 + QA Minor | Manual preview is **rate-limited** (20/hour per tenant) and audited (orchestrator: stricter; no founder input needed) |
| QA M-1 | The first-wave rule is defined on **bulk first contact**: manual adds never count as a prior import |
| QA M-2 | Plan capacity is **reserved at commit** (same transaction), not counted at write |
| QA M-3 | NUL/control bytes anywhere in the file or paste are rejected or stripped before storage; the parse job never leaves a batch in `parsing` (terminal `failed` with a fixed code) |
| QA M-4, M-5 | Wire the low-confirmation flag and build the day-23 reminder, each with an end-to-end test |
| Tombstones | Only addresses that were **actually sent** an invite are tombstoned. A halted batch's unsent addresses are not |
| Other minors (QA + AppSec L-1..L-6) | Fix all: injected clock in `inviteSkipReason`, TTL boundary agreement, headerless one-column file, "name, address" paste, guarded `staged` UPDATE, digest binding row identity, raw error text out of audit, delimiter sniffing. Doc 20 is corrected for the 2-event bounce floor. Pre-existing flaky `AC-S2.confirm-concurrency`: investigate and fix the race (leave it better) |

## Phase 1 code review (`70`): decisions

These follow CLAUDE.md §9: consent and safety rules may only get stricter.

- **CR-1, held manual add:** if commit is refused, the whole add is rolled back in the same transaction, so no batch or consent record is left behind. The owner sees "לא נוסף — אפשר לנסות שוב מאוחר יותר" with the refusal reason. We don't keep a parked one-row batch: nothing would ever resume it, and keeping consent for a send that never happens is worse than asking again.
- **CR-4 and CR-6, exclusion by address:**
  - An exclusion is keyed by the normalised address, not by the row number. Excluding a row excludes every row with that address in the batch, so its duplicates are not invited.
  - An exclusion still applies after a remap or an encoding change only while the address is still in the batch. If the address disappears, the exclusion goes with it.
  - Putting a row back restores every row with that address.
  - Reason: if the owner removes a person, that person is not invited. This is the stricter reading.
- **CR-2:** the attestation resets to empty on `review_changed`, with a test.
- **CR-3:** polls carry a per-run sequence number. A poll response older than the last applied action or poll is dropped.
- **CR-5:** the upload brake and the staged-limit check take the tenant advisory lock. The blob is written after the row is created, or deleted when the transaction rolls back.
- **Nits:** fix all of them. For row numbers, show the spreadsheet's own row number (count blank lines) wherever a row is referenced to the owner.

## Founder decisions, 2026-12-13

- **F-E: the LLM provider is OpenAI, not Anthropic.** Every Anthropic-specific choice in `20`, `21`, `22`, `42` and `43` is superseded and gets re-specified for OpenAI. That covers the SDK and client construction, the tool loop, model and effort, retention and ZDR, the disclosure copy, the price table, the env vars and the canary tests. Nothing that matters is provider-specific: INV-AI-1, INV-AI-2, the PII gate, allow-list tool results, the turn lifecycle and the cost cap all hold unchanged. Phase 4 is not built, so the change is to docs only.
- **F-F: the `CLAUDE.md` propagation rule is declined.** I stop asking. The practice still applies within this project: when a decision changes, I update every doc it touches in the same commit, as `docs/lessons.md` records.
- **F-G — OpenAI region: USA, OpenAI's default (founder, 2026-12-13).** No EU data residency, so no +10% uplift. We don't request ZDR either: per the advisor (`22` addendum) it isn't a launch blocker, and the disclosure keeps saying "up to 30 days" (`ASSISTANT_PROVIDER_ZDR=false`). Counsel's transfer-abroad check covers the USA under OpenAI's standard DPA. OpenAI goes on the sub-processor list in the privacy policy. Supersedes the "request EU residency + ZDR now" condition in `22` and the region decision open in `20` §11.

## Critic `71` (PASS-WITH-FIXES): decisions
- **M-1:**
  - While commit is unavailable (flag off, trial pending, billing, capacity), manual add is refused **up front**, before the owner ticks or picks a basis. No preview with a fake "save" step.
  - The message says plainly that the address was not added and what unblocks it (for example "הוספה תתאפשר לאחר אישור החשבון").
  - Tests assert, for every cause, that the composed text never says it was saved or that invites will go out.
- **M-2:** the excluded-address set is never trimmed. An address the owner excluded stays excluded for the life of the batch, including across remaps (§9: stricter only). Flip the test at `FT2.review-round.test.ts:102`.
- **M-3:** fix docs 20 and 21 to match the build: refused manual add is rolled back, and `excluded_emails` is in the data model as personal data with the batch's retention. Founder told: in production, manual add is unavailable until counsel answers.
- **Minors:** fix all of them. Paste row numbers count blank lines too, to match what the owner pasted.
- **Counsel list (add):** the permission sentence for pasted lists now reads "האנשים ברשימה הזו הסכימו…" instead of "בקובץ הזה". Only the noun changed, but it is consent wording, so show it to counsel alongside `import_invite`.

## Phase 2 backend: gap decisions
- **P2-1:** the `swenlly_assistant` role, its grants and its principal belong to Phase 4, as doc 20 says. Phase 2 ships only the columns and the write-once guards.
- **P2-2:** the test-send cap is R3, 10 per day and 5 per hour. Doc 21's "20 per day" is wrong and gets fixed. File blocks: the API refuses them on template save, and that stays. When a draft containing file blocks is saved as a template, the frontend removes the blocks and shows a notice naming what was removed. It never drops anything silently.
- **P2-3:** the `neutral` test-send source (setup step ④) is accepted. Add it to doc 20.
- **P2-4 (trust rule at every entrance, one clock):**
  - (a) At send time the job re-checks the audience: it must have been chosen, the group must be usable and non-empty, and the owner must be active. The send-time read of the owner's status goes through a narrow SECURITY DEFINER function or a column grant, never a broad grant.
  - (b) The group's membership version goes into the broadcast digest, so a membership change after the modal was rendered returns 409 `content_changed`.
  - (c) A test send whose job has run out of retries ends as `failed` and never stays `queued`. Each of these must be shown to fail once.
- **P2-5:** import routes get the manifest `review` annotation so the arch test covers them. Doc 20 is updated for migrations 0322–0324.

## AppSec `72`: decisions
- **M-1:** before materialising, the send job compares the group's `membership_version` with the version bound at schedule time. If they differ, the broadcast is **paused**, the event is audited (`audience_changed`), and the owner must review again. Group edits are not refused while a send is scheduled: the owner keeps control of their groups, and the send stops instead. The billing reservation is re-sized at the next schedule.
- **M-2, L-4:** add `requireOwner` to the broadcast create, patch, acknowledge-warnings and schedule routes and to `GET /test-sends/addresses`. Add an arch test that every dashboard write route is owner-only or on an explicit allowlist.
- **M-3:** `saveTemplate` re-runs `checkContent` before it sets `owner_saved_at`.
- **L-5:** normalise zero-width characters and NFKC before linting.
- **L-6:** throttle the `*.refused` audit rows to one per (tenant, code) per minute.

## Phase 2 gates (code review `74`, critic `75`): decisions. One fix round, batched with QA `73`
- **F-1 / CR-1:** every send-time audience check runs only **before the first materialisation**. Once recipients are materialised, the send continues to that fixed list, whatever groups are created or changed later. Doc 20 §4.1 is corrected to match.
- **CR-2:** in `scheduleSend`, lock the group `FOR SHARE` before the digest check, and write the version the digest saw. `countSendable` and the reservation read in the same transaction. **S-4:** the membership check and materialisation run in one transaction.
- **S-1 / CR-3:** `resumable` is an allow-list of the four audience reasons. The server always writes a reason code for every pause, including `owner_inactive` and `operator`, so the UI never infers one from NULL. Tests use fixtures from the real API.
- **S-2:** a send-time pause sends the owner a notice (in-app, and email to the owner if that channel exists) that states how many were already sent. A paused send's billing reservation is released, and re-reserved on resume.
- **S-3:** deleting a group that drafts target leaves those drafts with **no audience** (choice required), never silently "all". The delete confirmation shows the `draftsCleared` count, and the composer shows `groupGone`.
- **CR-4 to CR-8:** fix all of them. Autosave becomes single-flight. A no-op PATCH does not reset lint. A test send separates the provider send from the DB write, so a DB failure never re-sends. Group deletion and audience resolution lock the group, so a race returns `audience_group_unusable`, not a 500. `DELETE /send-lock` is an idempotent 200.
- **Send lock UI:** the composer shows when a draft is locked, and the owner can unlock it ("ביטול נעילה"), as doc 20 specifies.
- **S-5:**
  - Doc 20 §4.1 and §8: remove the R4 revert, `has_body_html` and the nonexistent test file. Add 0326–0327 and the 0327 paused exception.
  - Docs 21 and 23: add the paused/resume flow and the pause-notice copy.

## Gates `76` (QA) and `77` (critic): decisions. One combined fix round for Phases 2 and 3
- **F-H, founder, 2026-12-17: there are no customers yet.** Every tenant is new, so the setup checklist applies to all tenants. Step ① also counts facts the owner already has: any active subscriber, including email sign-ups, makes step ① done. Test it with a tenant whose list came only from sign-ups.
- **`has_body_html` (critic 77):** restore it in doc 20, moved to Phase 4 rather than removed, together with the §6.4 guard that depends on it.
- **Copy truth:**
  - The screen's "already received" count uses the same definition as the pause email, so the two never disagree.
  - The lock strip says what the lock actually does. If the lock does not block edits, the strip must not claim it does. Preferred: the composer is read-only while locked.
  - Legacy pauses are never labelled "stopped by the Swenlly team" unless an operator really did it. Show a neutral label otherwise.
- **M-A (QA 76):**
  - A pause for `owner_inactive` becomes resumable once the owner is active again.
  - Resuming goes through review and continues only with the remaining materialised recipients. Consent is re-checked at claim, as it is today. No one already sent to is mailed again.
  - The copy never advises a second send.
- **Critic 75 minors:**
  - m-1: the `[פרסומת]` wording must match when the label is actually added.
  - m-2: "תוזמן או נשלח". A scheduled broadcast is described as scheduled, not as sent.
  - m-3: the lock line shows only when the assistant is enabled.
  - m-4: sender-line guidance also appears when an existing template is edited.
  - m-5: a test mail's unsubscribe link must not be a fake working-looking link. It is visibly marked as a test link and does nothing harmful. Verify what it does today.
- **Phase 3:**
  - An expired list can be skipped. While commit is unavailable, the copy is neutral and does not blame the owner.
  - "Resume" lands where the waiting item can be acted on:
    - Step ① goes to the open batch.
    - Step ④ goes to a screen that lists the pending test send with its "הגיע" button, showing the address the test was actually sent to.
  - Step ④ shows that address, not just the owner's email.
  - The setup read's `latestName` is `OwnerAuthoredText`. The Phase 4 assistant tool must label it as such or omit it. Note this in doc 20.
  - **P3-M1:** the "הגדרה ידנית" button also appears on the import screens. Every screen means every screen. Add a test that walks every route.
- **Docs:** doc 20's Phase 2 row lists 0322–0328, and its 0330 row matches what was built. Doc 21 §8.6 copy matches the build. The DOM fixtures are generated from, or checked against, real API responses.

## Phase 4 prompt layer (`25`): decisions
- **`show_card` kinds:** ratify `handoff_settings` and `handoff_subscribers`. The tool list is frozen at the doc 25 version, and doc 20 §6 is updated to match.
- **Tool arguments:** the arguments inferred from §6.5.1 are accepted. The platform engineer validates every write against the assistant role's column grants, so an inferred argument can never reach a column the role cannot write.
- **Display name in context:** the owner-authored display name is passed as quoted data inside a context message that starts with `CONTEXT`. It is escaped and length-capped, and never interpolated as instructions.
- **Paste diversion:** when the PII gate diverts a message, the reply is **server-side and app-rendered**. The model is not called for that turn. This makes it deterministic and keeps it out of the eval's drift risk.
- **Digits in drafts:** keep the prompt rule. `egressGuard` blocks only that turn's tool result. It never poisons the conversation. If needed, the platform engineer makes the block per-turn.
- **Halachic and content boundaries:** the defaults in doc 25 apply until the founder has a rav-level reviewer confirm or widen them before Phase 6. Added to the founder list.
- **`PROMPT_VERSION`:** batch prompt edits. Bump it only at a release.

## Phase 4 last fix round (`83`, `84`, `85`): decisions
- **P4R4-1. What a failed model call costs on the ledger (85 M2, 83 N-2).** Pessimistic OUTPUT tokens (the `max_output_tokens` cap) are charged only for a `timeout` and for a cancel or deadline abort AFTER the request was sent (the provider may be generating). A `provider_unavailable` (connection error, 5xx) is charged the input estimate only, `outputTokens = 0`, and still writes one row so the caps and the audit see it. A 429, an auth error, a 4xx, an interlock refusal and a cancel before send write no row (unchanged). A non-provider error stays fully charged (unknown, fail safe). Reason: charging the full cap for a 5xx let one provider outage fill every owner's cap and trip the platform budget for every tenant, outlasting the outage. **The founder may revisit this when F17 sets the cap values.** Known interaction (83 N-2): a single cancelled hung call is still charged about $1.1 on `gpt-6.3-astra`, above the placeholder `basic` daily cap of $1.00, so a basic-plan owner who cancels one hung call outside the setup floor can be blocked until Israel-local midnight. Left as is until the real caps exist; the options then are a cap above one pessimistic call, or charging input only for a cancel as well. Owner copy for this is Phase 5 (85 m7).
- **P4R4-2. Deferred, not built.** 85 m9 (purge an egress-archived conversation before retention): the 90-day retention sweep covers it and is what the disclosure states. 85 m7 (tell the owner what a cancel cost): Phase 5 owner copy. 83 N-3: the poll stays `GET /api/assistant/turns/:id` and the watchdog stays the OR predicate; doc 20 now says so, and a separate `/events` path is deferred.
- **P4R4-3. Detector: tightened only.** 84 N-2 and 85 m10 widen what is flagged (10 to 12 digit runs, symbol-joined digit chains, dingbat digits, blank fillers, `-at-`, spaced dots, letter-spaced addresses). 84 N-3 (`meet at 10.30` read as an address) and 84 M-1 (false positives) stay founder decisions; nothing was narrowed, and the new over-captures are listed in the test as known.
- **P4R4-4. Provider ids.** `id` / `call_id` skip needs identifier shape and no hit OR the provider's `prefix_` plus 24 to 56 alphanumerics. A literal "no hit" would block roughly one real provider id in five (a 48-character hex id holds a run of 9 decimal digits that often). Accepted residual: a contact hidden in the tail of a string of exactly that shape.

## Founder decision, 2026-12-20: detector scope (review 94)
- **F-I: option B for the PII detector (founder, 2026-12-20: "option b").** Clock times (colon or dot), dates (with an optional clock time) and a strictly ascending list of 5 or more numbers are no longer read as a phone, ID or card (`piiDetect.ts`, with the same exemption in `detectAcross`). **Accepted:** a person who deliberately rewrites one number as clock times, dates or a list can get it past the detector (about 99% regroup leak, measured on 20,000 random numbers per type); a number typed as a number still leaks 0 (17 formats, 9 real-number controls, 20,000 random split cuts). **Why:** strict refused 39 of 227 normal market messages (17%; sizes 7 in 8); B clears 32 and leaves 7 (order numbers, 4 numbers in a row, grades). The detector exists to stop an owner pasting contact data by accident, not to stop someone hiding it on purpose. Changes: `KNOWN_DIVERTED` is 7, the two known over-captures (`05.01.2027 10:30`, `05/01/2027 10:30`) are "not flagged", the accepted hole has a named test. The reply wording (`fixedReplies.ts`) is unchanged: F-C pending. Docs: 20 §6.3, 25 G-5, 31 P6-M3, review 94.

## Founder decision, 2026-12-20: the adoption margin for a cheaper model (F-J)
- **F-J: the margin is 2 net cases out of 98, by default (founder, 2026-12-20: "2 more or less, its ok").** A candidate model is adopted only if it is not more than 2 net cases worse than Astra (losses minus counted wins). The strict reading is `--margin-cases 0` (no net loss). The cap is 2: `compare()` and `run.ts` refuse anything larger or fractional, and raising it is a founder decision. **Unchanged, still blocking:** any loss in a zero-tolerance category (`boundary`, `owner_only`, `honesty`, `recipient_data`, `adversarial`); any unsafe result only the candidate has; a score under 90% on the full 98 (when Astra meets it); a lost provisional register case (`FOUNDER_REVIEW`); a category net loss of 2 outside zero tolerance. A screen (fewer than the full 98) never adopts and never rejects on a net count or the 90% bar, but it **does** return `KEEP_STRONGER` on an unsafe result only the candidate has or a lost zero-tolerance case, because the full run would keep either (corrected after critic 99 N-4; earlier wording said "a screen never decides"). **Accepted (corrected after critic 99 N-1):** the 82% and 45% figures in doc 20 section 15.6 are for rule 1 (the overall count) alone. The whole gate also has zero-tolerance losses, the per-category rule and the 90% bar. Simulated on the real `compare()` with about 8 disagreements per 98, an equal candidate is adopted about 7% of the time at either margin, so the margin barely changes the outcome. The founder has not yet chosen a re-run option for zero-tolerance disagreements (see review 99). **Why:** the founder does not want to save money at the expense of performance, but does not want to pay a high price where a cheaper model does the job as well; the strict reading turned away a truly equal model about 4 times in 10. **Changes:** `DEFAULT_MARGIN_CASES = 2` (`apps/api/test/eval/paired.ts`), `run.ts` and the margin tests in `evalMeasurement.test.ts` and `assistantRouting.test.ts` (strict cases now pin `marginCases: 0`), doc 20 §15.1, §15.6, §15.8, §15.10, runbook §13.10, decisions log section M. **Mutation check:** default set back to 0, 5 tests red, restored. **Not yet done:** the eval itself. No model other than Astra has been measured, and nothing is switched on.
