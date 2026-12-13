# Critic: FT-2 design gate (Phase 0)

**Reviewer:** Critic · **Date:** 2026-12-13 · **Branch:** `claude/inspiring-cerf-32488n`
**Package:** `product/42` (PRD v5), `product/43` (plan), `design/20` (arch), `21` (UX), `22` (advisor), `23` (visual), `24` (orchestrator + founder decisions).
**Checked against code:** `db/migrations/0005`, `0161`, `0192`; `db/roles/roles.sql`; `db/policies/rls.sql`; `domain/broadcast/{materialize,compose}.ts`; `domain/subscribe/confirm.ts`; `domain/consent/records.ts`; `domain/billing/entitlements.ts`; `lib/hebrew.ts#readReply`; `http/routes.manifest.ts`, `http/routes/dashboard.ts`.

## Verdict: PASS-WITH-FIXES (conditional)

The overall design is right. Deterministic features come first. A dedicated NOBYPASSRLS DB role holds the assistant. Tool results go through a closed allow-list schema. A wire-level recording transport proves AI-2. The group conjunct can only narrow, so the `0192` trigger stays byte-identical. Imports force double opt-in. Re-invites are blocked by a tombstone. None of that needs a rethink.

The package is not yet one consistent spec, though. The founder's answers were added to `24` but never applied to `20`, `21` or `23`. The advisor's Q1/Q2 conditions were mostly dropped without any decision row. Two INV-AI-1 entrances are open.

**Condition:** each Blocker is fixed **in the docs** before the phase it gates starts. B1 and B2 gate Phase 1a. B4 gates Phase 2. B3 gates Phase 4. Each Major is fixed before its phase's gate. No code is needed to close any of them.

---

## Blockers

### B1. Advisor Q1 (import first contact) was not reconciled with the architecture. The flag only hides it.
**Where:** `22 §Q1` conditions 1–7 vs `20 §2.7` vs `24 O15`, where only the flag was adopted.
**Failure scenario.** Counsel answers "a purely transactional confirmation is OK" and someone sets `IMPORT_COMMIT_ENABLED=true`. Three things then go wrong:
1. `20 §2.7` reuses the existing `subscribe_confirm` template, which says "we received a request from this address". For an imported person that is false, so the first contact is misleading. Advisor condition 4 explicitly forbids this.
2. An imported person replies "לא ביקשתי" or "מי אתם?". `readReply` returns `unreadable`, and `handleConfirm` → `sendClarificationOnce` mails them a **second** unsolicited email (`confirm.ts:107`). That breaks advisor condition 5 ("send once, ever").
3. Nothing records that reply as a false-attestation signal, and nothing suppresses the address. A complaint is still the only thing that trips the breaker.

The pacing values also disagree with the advisor's, and nobody decided between them. Arch: breaker after ≥50 invites, 5% bounce, 200/day. Advisor: first wave of at most 100 or 10%, 3% bounce, complaints plus "לא ביקשתי" > 0.3%, 500/day, and a tenant flag when fewer than 20% confirm.

**Fix.** Add a row to `24` for every one of advisor conditions 1–7 (accept, or reject with a reason). At minimum:
- a separate `import_confirm` template (4.1b);
- for `subscribers.source='import'`, no clarification mail: an `unreadable` reply is a silent no-op;
- a new reply word `לא ביקשתי` that adds a permanent tenant suppression, increments the import's breaker counter, and (stricter) adds a platform-wide "never send import confirmation" HMAC entry;
- one chosen set of breaker and wave numbers.

Also note the semantic gap. The advisor's flag allows commit with the email off. `O15` turns commit off entirely. Under AC-S5 the advisor's version could not work anyway: PENDING rows with no invite are purged after 7 days. Write that down so nobody "relaxes" O15 into the advisor's version later.

### B2. Three incompatible consent-basis enums, one of them legally wrong.
**Where:** founder `24 F-A` (paper form / existing customers / event sign-up / other + note) · `20 §2.7` (`verbal | paper_form | existing_customer | other`) · `21 §7.3` ("ביקשו ממני בעל פה או בהודעה") · `22 §Q1.2` ("spoken, unrecorded consent does not qualify, and the UI must say so").
**Failure scenario.** The arch enum is persisted into `consent_records.request_raw_text` and `import_batches.consent_basis`, and those are legal proof kept for 7 years. An owner picks `verbal`. We then store a signed admission that consent was **not** in writing (30A(b) requires "בכתב") and send a first-contact email on the strength of it. The founder never offered `verbal`, and the UX offers it as the second option.
**Fix.** Adopt F-A exactly: `paper_form | existing_customer | event_signup | other` (note required for `other`). Remove `verbal` from the arch enum, the UX options, and the legacy manual-add options (`11 §2.2` "ביקש ממני בעל פה"), because O1 routes manual add through the same path. Add the UI line from the advisor: "הסכמה בעל פה בלי תיעוד בכתב לא מספיקה". For `existing_customer`, show the three 30A(c) conditions as the option's explanatory text (still one tick, as the founder decided). Remove the optional per-row `consent_evidence` column (`20 §2.5/§2.7/§11-E`). The founder said "No per-row column", and it would put free-text PII into 7-year consent records.

### B3. The assistant role's grant table cannot run the tool catalogue. The build will widen it under pressure.
**Where:** `20 §6.4` (grants) vs `20 §6.5` (tools) vs the existing domain functions.
**Failure scenario.** Several tools need things the role is not granted:
- `create_draft` uses `applyAdvertisingLabel(broadcastSettings(tenant))`, and `save_template` lints "with the rendered locked footer" (`compose.ts#footerFor` reads `tenants`). The role has **no grant on `tenants`**.
- The tenant context (display name) also comes from `tenants`.
- `list_groups.member_count` needs `group_members`, which is "nothing".
- `get_setup_state.test_email` derives from a `testsend.sent` **audit row**, but the role only has `INSERT` on `audit_log`.
- `get_broadcast_report` needs `broadcast_recipients` or delivery events, which are not granted.
- `update_draft`: the existing `updateDraft` writes `body_html, lint_status, lint_findings, lint_warnings_acknowledged, has_*`. Only `(subject, body_text, ai_assisted, from_template_id)` are granted.

Phase 4 hits `42501` on nearly every tool. The fastest fix is to widen grants table by table, or to call the domain function under `withTenant`. Either one quietly removes the boundary. The second variant is worse. Suppose the engineer writes an assistant-only update that touches only `subject/body_text`. Then the owner's earlier `lint_warnings_acknowledged=true` survives onto text the assistant rewrote, and `scheduleSend` honours an acknowledgement given for different content.
**Fix.** Before Phase 4, add a per-tool table to `20 §6.5` listing the exact columns, views and functions each tool touches. Grant to match:
- column grants on `tenants(id, display_name, slug, consent_mode, settings-subset-for-footer)`;
- `SECURITY DEFINER` count functions that return `int` only, for group members and report counts;
- a setup-state view granted to the role;
- an assistant draft update that also resets every lint and acknowledgement column, with those columns granted.

Add an arch test that the **transitive** import closure of `domain/assistant/**` never reaches `withTenant`, `withSystem`, `withSecrets` or the app pool. A direct-import rule is not enough, because a domain function can open its own transaction.

### B4. INV-AI-1 hole: the owner can commit content the assistant changed after the owner reviewed it.
**Where:** `20 §6.4` (assistant `UPDATE` on `broadcasts` with `WITH CHECK status='draft'`; `UPDATE` on **all** `templates`), `20 §6.9` (async turn), existing `POST /api/broadcasts/:id/schedule` (body is `{at, immediate}` only, with no content binding).
**Failure scenario.** The owner types "תקצר את זה", closes the panel and opens the composer. The turn is still running server-side. The owner clicks שליחה, and the modal shows version 1. The turn finishes and updates the draft to version 2. The owner confirms, and version 2 goes out. Import has a `reviewDigest` (`20 §2.7`). Send, which is the higher-stakes commit, has none.

The templates grant has the same problem. The assistant can rewrite an owner-saved template that the owner later "uses" on trust, and templates have no version to Undo to (`21 §6` lists no such action).
**Fix.**
- Make `schedule` require a `contentDigest` (sha256 over subject, body_text, audience) computed by the modal from what it rendered. Return 409 `content_changed` on mismatch. Test it with a concurrent assistant update.
- Add a templates policy `USING (created_by_actor='assistant' AND owner_saved_at IS NULL)`. The column is needed anyway for the "טיוטה מהעוזר" chip.
- The assistant may never update a draft whose send modal is open: refuse while `send_intent_at` is within the last N minutes. If that is too complex, the digest alone is enough.

---

## Major

### M1. The founder's cost-cap answer (F-B, "upgrade prompt") is not in any design doc, and it is not buildable as stated.
`21 §4.5` says "יחזור מחר ב-08:00 … Not an upsell". `23 §4.4` says "No button (no upsell in v1)". `20 §6.8` says "resting until tomorrow". `24 F-B` says "cap values come from plan config (billing PRD)", but `06-prd-subscription-billing.md §4` has no AI cap on any plan.
**Failures:**
- Business is the top plan, so there is nothing to upgrade to.
- The platform-wide daily cap would show every tenant an upsell for our own budget.
- A trial owner in their first session is told to pay. The advisor's pessimistic setup cost is ~$6, so a low daily cap will hit during onboarding (UX F6).
- "08:00" has no defined clock or timezone. Under the one-clock rule, the cap window must come from the injected clock, with an Asia/Jerusalem day boundary stated.

**Fix:**
- Add `assistant_daily_microusd` and `assistant_monthly_microusd` to the plan config.
- Define cap states separately: tenant cap on a non-top plan shows the upgrade prompt; top plan or platform cap shows "rests until {local reset}", with no upsell.
- Set the trial and first-24h cap at or above the pessimistic setup cost.
- Update `21 §4.5` and `23 §4.4` copy and the button.

### M2. The production state with commit off is undesigned, and trial-review blocks every new tenant's import.
With `IMPORT_COMMIT_ENABLED=false` in production (O15/F-D), nothing in `21/23` says what the review screen's `ייבוא 197 נרשמים` button does, what the assistant says, or how step ① completes.

O1 builds manual add "as a one-row import, same commit path", so manual add is also dead in production. That is correct legally, since it is also first contact, but nobody decided it. The result: AI-first onboarding's first, non-skippable step (`21 §2.3`) cannot be completed by import or manual add in production.

Separately, `20 §2.8` refuses commit "in trial-review". In code that is `trialing && sendsApprovedAt === null` (`entitlements.ts:68`), which is true for **every** new tenant until an operator approves its first broadcast. So even with the flag on, every new user's first import returns 409.

**Fix:**
- Design the "import prepared, sending invitations not yet available" state: copy, a disabled button with its reason, and assistant behaviour.
- Make step ① skippable via "share my signup address" whenever commit is off.
- State explicitly that manual add sits behind the same flag.
- Replace the trial-review condition with the trial's 500 cap. If operator review of a trial tenant's first import is wanted, decide it in `24` and design the wait state.

### M3. INV-AI-2 at the conversation-history entrance: `OwnerAuthoredText` × egress-guard ordering.
`20 §6.2` validates a tool result, persists it as `assistant_messages(role='tool_result')`, and only then lets `gateway.egressGuard` scan the outgoing request.
**Failures:**
- A draft with an address in it (an owner pasted "לפרטים: moshe@x.co.il" into the composer) is stored in conversation history. That falsifies `20 §6.8`'s "no recipient data by construction".
- Every later request rebuilt from those rows hits `egress_blocked` forever. The conversation is bricked until "start over".
- Haredi business mail almost always ends with the owner's own phone number. The guard blocks `get_draft` and `update_draft` on most real drafts, which kills the core drafting job.

**Fix:**
- Tokenise detector hits inside `OwnerAuthoredText` **at the tool boundary, before persistence**, as stable placeholders (`⟦טלפון 1⟧`, `⟦כתובת 1⟧`). Restore them app-side when the model's text is written back to the draft. If the model drops or duplicates a token, refuse the write and show the draft unchanged.
- Keep `egressGuard` as the final tripwire.
- Test: after the canary flow, scan all `assistant_*` rows with the detectors and expect zero hits.

### M4. INV-AI-2 at the error entrance: tool exceptions are unspecified.
`20 §6.6` closes *provider* errors only. A tool that throws (Postgres `23505`, whose DETAIL reads `Key (tenant_id, name)=(…, <group name>)`, where the name may be an `import_value` cell; a domain `BroadcastGateError` carrying a message; a parser error) has no stated path. That error can reach `tool_result`, the audit `detail`, the operator alert or the log. Lesson R16-4 says provider prose leaks through `last_error`; this is the same class of leak.
**Fix.** `registry.run` catches everything and maps it to the closed `ErrorCode`. `err.message`, `err.detail` and `err.where` are never forwarded, persisted or logged from `domain/assistant/**`; log `{code, tool, sqlstate}` only. Add a canary case that forces a unique violation on an `import_value` group name.

### M5. The AI-1 capability test can stay green while the boundary erodes.
`20 §6.4` relies on a hand-maintained route→operation table and a self-declared `capability` tag.
**Failures:**
- A new mutating route tagged `prepare` or `read` is never tested.
- A row mapped to the wrong or a no-op function passes, because the negative control asserts "succeeds", not "state changed".
- The real boundary is the DB role's effective privileges, and nothing snapshots them.

**Fix:**
- Add an arch test that `POST/PATCH/DELETE` routes cannot be `read`.
- The negative control must assert the intended state change happened under `withTenant`.
- Add a privilege snapshot test: `has_table_privilege` / `has_column_privilege` for `swenlly_assistant` over every table and column, compared with a checked-in file. A grant added anywhere fails the test until it is reviewed. Prove it fails by adding one grant on purpose.

### M6. O13 ("no default audience once groups exist") is enforced in the UI only.
`broadcasts.audience_group_id NULL` means "all". The server cannot tell "owner chose all" from "never chose". Assistant-created drafts start with NULL. Any client bug, an old tab, or a hand-off sends to everyone. This breaks the "trust rule at every entrance" rule.
**Fix.** Add `audience_kind enum('all','group') NULL`. `scheduleSend` refuses `audience_unchosen` when the tenant has ≥1 non-archived group and `audience_kind IS NULL`. The assistant has no grant on `audience_kind`. Add it to the B4 digest.

### M7. Phase ordering: Phase 1a writes to a Phase 2 schema.
`20 §2.1/§2.7` and `21 §7.3` have import commit create groups and write `group_members` ("one group per value of column C"). Groups (`0320`) are Phase 2 in both `43` and `20 §10.1`.
**Fix.** Either move `0320` and the groups panel into 1a, or ship 1a with the group mapping hidden and add import-time assignment in Phase 2. State which.

### M8. The setup-state contract has two incompatible versions.
`20 §5` derives state from records and stores only `last_mode, skipped_steps, dismissed_at`. `21 §3` specifies a stored `setup_state` with `test_confirmed_at`, `imports[]` and step enums.
**Failures:**
- Step ④ "done" is the owner's `הגיע` click in UX F4, which the arch has no column for. The arch marks it done on `testsend.sent`, which is exactly the "✔ while it sat in spam" lie F4 rejects.
- Step ③ becomes done when the *assistant* inserts a template (prepare tier), before the owner presses שמירה (`21 §10` row 8).
- Step ① becomes done on "any non-test subscriber", which includes an unconfirmed inbound PENDING or an UNSUBSCRIBED row, while UX defines it as the owner's click.
- `21 §2.3` calls step ① not skippable, but `§2.5` adds a skip.

**Fix.** One table in `20 §5`, owned by the architect:
- stored `test_confirmed_at`;
- `templates.owner_saved_at`;
- step ① = an import committed by the owner or a manual add (or skipped);
- step ③ = `owner_saved_at IS NOT NULL`.

`21 §3` then points to it.

### M9. Turn lifecycle: transactions, deadlines, honesty of "לא בוצעה שום פעולה", and concurrency.
`20 §6.2` wraps the whole loop in `withAssistant()`. Up to 8 LLM calls × (30 s × 3 attempts) could hold one DB transaction open for minutes against `statement_timeout=30s` and the pool. The 120 s watchdog can mark a turn `failed` while it is still running, and the turn then writes afterwards.

UX error and stop copy (`21 §4.5`, `§11.2`) promises "לא בוצעה שום פעולה", even though prepare tools may already have run. No cancel endpoint exists (`§4.5` "Stopped"). Two tabs, or a retry, can run two turns in one conversation and interleave `tool_use`/`tool_result`, which makes the API return 400.

**Fix:**
- One transaction per tool call and per persistence step.
- A turn deadline (AbortController, e.g. 90 s) shorter than the watchdog.
- A `POST …/turns/:id/cancel`.
- Error and stop copy built from the turn's event log ("הוכנה קבוצה אחת; שום דבר לא נשלח").
- At most one running turn per conversation (partial unique index).

### M10. The consent-record change (`0311`) is a relaxation described as "widening" and needs precise constraints.
Today's CHECK requires `request_dmarc='pass'` for every confirmed `dmarc_verified` row (`0161`). An `owner_attestation` row has `request_dmarc='absent'`, yet carries `trust_basis='dmarc_verified'` by column default. It becomes sendable under the unchanged `0192` predicate.

That is acceptable, but only if the CHECK pins the shape:
- `request_kind='owner_attestation'` ⇒ `mode='double_opt_in'` in **every** state, so `confirmSingleOptIn` (`records.ts:256`) can never confirm it;
- `request_inbound_message_id IS NULL`;
- confirmed ⇒ `confirmation_dmarc='pass' AND confirmation_from_address = email`.

`v_consent_proof` must also not render a "verified request" badge for the attestation half.

**Fix.** Write the CHECK in `20 §2.7` as above and record it in `24` as a named relaxation, with founder acknowledgement as `CLAUDE.md` §9 requires. Add negative tests: `confirmSingleOptIn` on an attestation row and a release-only confirmation must leave it unsendable.

### M11. Advisor Q2 (Amendment 13) conditions were dropped without a decision.
- No owner-facing "assistant off" setting. `20 §6.6` makes the tenant flag operator-only. Advisor Q2 asks for Settings → `העוזר`.
- The first message and `ⓘ` text (`21 §2.4/§4.4`) do not name the provider or the transfer abroad ("Anthropic, ארה"ב").
- O9 (90 days) is not carried through: `20 §6.8` and `§8` still default to 180. Implemented is not wired.
- The Israeli ID (checksum) and card (Luhn) detectors (`22 §Q2` product defaults) are missing from `20 §6.3`.

**Fix.** A row in `24` for each item, then edit `20/21/23` to match.

### M12. Retention copy contradicts the architecture: the owner is told a false deletion date.
`21 §2.6/§5.2-C/§5.5` and `23 §5.2-C` say "הקובץ יימחק אוטומטית בעוד 7 ימים". `20 §2.6` expires staged rows after **72 h** (`IMPORT_STAGED_TTL_HOURS`). `21 §7.1` says the file "נשמר רק עד שתאשרו", but `20 §2.3` deletes the blob right after parsing. Stating a retention period is itself an Amendment 13 transparency duty.
**Fix.** Copy reads `{ttl}` from config: "הרשימה תימחק בעוד {n} שעות/ימים אם לא תאשרו". Say "the file itself is deleted after reading". Pick one TTL.

---

## Minor

1. **Proposed tests that cannot fail as written.** AI-2's canary test (`20 §7`) is driven by a script: a tool the script never calls is never canaried. Make it registry-driven (every registered tool runs against a canary-seeded tenant) and add an arch test that a tool with no canary case fails. The FT2-AC-5 cache test should assert the prefix bytes match *and* that the tenant suffix starts after the last `cache_control` breakpoint.
2. **Cut for v1:** `ASSISTANT_REFUSAL_FALLBACK` / server-side fallback beta (`20 §6.6`). Its ZDR eligibility is unverified (O10 requires ZDR-eligible features only), and a fallback model conflicts with model-bound thinking replay (`§10.2` risk 7). Also cut the per-row `consent_evidence` column (B2) and the per-process circuit breaker on top of SDK retries plus the cost cap. Keep one: SDK retries plus the turn deadline.
3. **Duplicate "test" mechanisms.** The existing `/api/self-test` (L2, `selfTest.ts`) and the new `/api/test-sends` / `sendOwnerTest` both exist, and setup step ④ ignores the existing one. Say which one survives.
4. **Test send:** `21 §9.5` lets the owner pick one verified address, but `20 §4` sends to all verified addresses. Pass `verifiedAddressId` (an id, never an address) to keep AI-4. Rate limit: 5/h (UX) vs 10/day (arch). Subject prefix: `בדיקה: ` vs `[בדיקה]`.
5. **Small contradictions:**
   - group name length 40 (UX) vs 60 (arch);
   - chat max 2,000 vs 4,000 chars;
   - import state enums (`21 §15`) vs `20 §2.6`;
   - `21 §3` "the read tool never receives names" vs `20 §6.5` `list_groups` returning `OwnerAuthoredText` names;
   - `21 §6` "Rename a group it created" vs no `UPDATE` grant on `groups`;
   - `21 §5.2-E` join-rule select inside a chat card vs "membership applied once, at commit";
   - templates may contain `{{swenlly:file:…}}` (`20 §4`) vs "file block is not saved in a template" (`21 §9.2`).

   Fix each with a one-line decision.
6. **XLSX copy while `IMPORT_XLSX_ENABLED=false`.** Card A and the upload page say "קובץ אקסל או CSV" and "גררו לכאן קובץ אקסל". Copy must follow the flag.
7. **`import_batches.consent_note`** is owner free text and may name people. `20 §2.6` calls the batch row "kept (no PII)". Give the note the consent-record retention, not "kept".
8. **`CONTACT_HMAC_KEY` rotation** silently re-enables re-invites, because every old tombstone stops matching. Document the key as non-rotatable, or store `key_id` and check all live keys.
9. **Optimistic owner bubble** (`21 §4.5` "appears at once") shows raw pasted addresses until the server's rewrite arrives. Render the server's gated text only, or hide the bubble until the POST returns.
10. **Lookalike group names.** An assistant-named group such as "כל הנרשמים" could be mistaken for the "all" option in the audience selector. Reserve that prefix, or always render group options as `קבוצה: …`.
11. **Haredi register (F-C)** applies to fixed UI copy, not only to the prompt. The 7 `[new copy]` strings in `23`, all of `21`'s copy and the 4.1b template need register review before the Phase 5 design gate. `43` lists F19 against Phase 6 only.
12. **`/start` vs F5.** AI-first for every user ships while F5 is unanswered. `21 F7`'s instrumentation (first-session mode choice, completion by mode) is not in `43`. Add it to Phase 5.

---

## What is genuinely good
- **Enforcement sits in the database.** The new role follows the `swenlly_system` precedent, and `0192`'s predicate and trigger stay untouched. Groups can only narrow, and the ⊆ property test is the right proof.
- **Imports are stricter than the PRD everywhere it matters:** forced double opt-in on single-opt-in tenants, any existing row or suppression excluded, a 24-month tombstone that outlives the AC-S5 purge, `pending_expires_at` tied to the paced invite time, and a stale-card `409 review_changed`.
- **AI-2 is tested at the wire level** against the real adapter, with retries recorded as separate attempts and a negative control that removes both guards. That is a gate that has been observed to fail.
- **The lesson trail was actually applied:** explicit SDK `baseURL`/`apiKey` (AS-03), boot-to-wire key test (R17-1), closed error codes (R16-4), the env and role-generator commit rule (QA4-05).
- **UX "two voices"** (`העוזר` vs `מהמערכת`). Commit happens only on a full screen. The setup path never needs the model. "Cards survive every failure" is a frontend test.

## Lessons to append to `docs/lessons.md` (orchestrator: I am read-only)
- FT-2 design gate (Critic) | Founder answers were recorded in the decisions doc but never applied to the architecture, UX or visual docs, so three docs specified the opposite (cost cap, consent enum) | Decisions were appended, not propagated | A decision row lists every doc section it changes, and the gate checks those sections, not the row.
- FT-2 design gate (Critic) | A privilege boundary (assistant DB role) was specified as a grant table without checking the reads and writes of the domain functions the tools reuse | The boundary was designed top-down from the threat, not bottom-up from the call graph | A capability boundary ships with a per-entry-point table of the exact columns and functions it touches, plus a privilege snapshot test.
- FT-2 design gate (Critic) | The import commit had a review digest; the send commit, which is higher stakes, did not, so an async assistant could change a draft between review and click | "Owner commits" was enforced on *who* clicks, not on *what* they saw | Every owner_commit that follows a review binds to a digest of what was rendered.
