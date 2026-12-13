# 77: Critic, re-check of FT-2 Phase 2 and first look at Phase 3 (setup checklist and manual setup)

**Reviewer:** Critic · **Date:** 2026-12-13 · **Code:** `b6ec851` · **Phase 2 fixes:** `dd8f55c`, `b952b16`, `96c50cd`, `ecb59bf`, `cfd0017` · **Phase 3:** `7df45cf..b6ec851` · **Inputs:** reviews 73/74/75, 43 row 3, design 20 §5, 21, 24, lessons (the two rows from `75`, "decision rows list the sections they change", "implemented is not wired, values too")

I read the code and did not run it. QA runs in parallel, so line-level checks are theirs. This review is read-only, and this commit contains only this file.

## Verdicts
- **Phase 2: PASS-WITH-FIXES.** F-1 is closed. What remains is documentation and copy, plus one Phase 4 safety guard that the doc fix round deleted (P2-S1). None of it blocks Phase 3. P2-S1 must be fixed before Phase 4 starts.
- **Phase 3: PASS-WITH-FIXES.** P3-F1 blocks shipping the checklist. P3-S1 to P3-S3 must be fixed before Phase 3 closes, and P3-S4 before Phase 4 builds on it. The base itself is sound: the state is derived from records, the derivation is pure, it uses the injected clock, and skips are owner-only and idempotent. The defects are in **which records count** and **where the rows link**.

---

# Phase 2 re-check

## Q1. Is F-1 closed? Yes.
- `sendTimeRefusal` now returns before every audience check once `input.materialized` is set (`audience.ts`). `owner_inactive` still runs on every job run. The check has moved into the same transaction that materialises, and that transaction locks the group with `FOR SHARE`, which also closes S-4.
- The regression test asked for in 75 exists: `QA73.phase2-repro.test.ts`, "F-1 … NOT paused by a group the owner creates mid-send". It covers a paced NULL-audience send, a group saved between windows, and asserts `sent` 5/5.
- The second requested test also exists: `ft2-send.dom.test.tsx:401-426` (owner_inactive with 40 sent, and the count line never says "לא נשלח כלום"). There is also a string-level guard (`ft2-p2.pure.test.ts:108-115`).
- **Consequence I checked:** every audience pause now happens before anything is materialised, so the pause notice email's count is always 0 in practice, and "עדיין לא נשלחו הודעות" is true. The only pause that can happen mid-send is `owner_inactive`, and that one sends no email. The new email does not promise anything the system doesn't do.
- **Residual:** see P2-m1.

## Q2. Are the 74 and 75 findings closed?
| Finding | State | Note |
|---|---|---|
| 75 F-1 / 74 #1 | **Closed** | above |
| 75 S-1 / 74 #3 | **Closed in code; lesson half-applied** | 0328 makes every pause carry a code. The CHECK uses `(status='paused') = (paused_reason IS NOT NULL)`, and the UI uses an allow-list (`isResumablePause`). Doc 24 says "Tests use fixtures from the real API", but the DOM fixtures are still hand-written JSON (`ft2-send.dom.test.tsx:375-380`). P2-m4 shows a mismatch those fixtures could not catch. |
| 75 S-2 | **Partly closed** | (1) The notice is built. (4) The reservation is released on pause and re-reserved on resume (`FT2.phase2-gates` test 1). (2) Warning at the action and (3) pausing only on additions are **not built, and no disposition is recorded** in doc 24 (lesson row 72). Now that the pause emails the owner, I accept them as deferred, but doc 24 must say so. |
| 75 S-3 | **Closed** | `audience_group_gone` is set, and schedule refuses with `audience_unchosen` even when no group is left. The composer shows `groupGone`, and the delete dialog and toast show the draft count. |
| 75 S-4 / 74 #2 | **Closed** | `FOR SHARE` in both `resolveAudience` and the materialising transaction |
| 75 S-5 | **Partly closed, and one deletion was wrong** | See P2-S1 and P2-S2 |
| 74 #4 to #8 | Closed per the code. QA 73 owns verification. | #6 settles as `send_unconfirmed` and has its own honest copy (`testSend.failedUnconfirmed`) |
| 75 m-1 to m-4 | **Open, with no disposition** | `tmpl.subjectHelp` and `template_has_label` still say "בכל דיוור". `groups.inUseBody` still says "תוזמן או נשלח נשלח". `sendModal.lockLine` is still rendered unconditionally and promises an assistant that does not exist. The sender banner is still `isNew` only (`TemplateEditor.tsx:141`). |

## Serious

### P2-S1. The fix round deleted `has_body_html`, which is Phase 4's HTML-draft guard, not part of the revert feature
- Doc 20 §4.1 now reads "(no `has_body_html` column is built)". Doc 24's S-5 row groups it with the R4 revert.
- **My 75 S-5 made the same mistake**: it listed `has_body_html` among the R4 leftovers. It is not one of them. §6.5.1 finding 3 is the reason it exists. `updateDraft` writes `body_html`, and a broadcast with HTML is **sent as HTML**, so an assistant edit to `body_text` would leave the old HTML going out under the owner's name.
- §6.4 (line 534) still uses the column in the assistant's UPDATE policy (`AND NOT has_body_html`) and in its SELECT grant. So the doc now contradicts itself, and a Phase 4 engineer who reads §4.1 first will drop the guard.
- **Fix:**
  1. Restore `has_body_html` (or an equivalent policy predicate) in §4.1 as a **Phase 4** column.
  2. Correct the doc 24 S-5 row.
  3. Delete only `broadcast_revisions` from §6.4 (lines 535 and 551) and from N18 (line 952).
  4. The Phase 4 gate must show the assistant refused on a draft that has HTML.

### P2-S2. Doc 20 still does not match the build in §8 and §9 (lesson "a decision row is not done until the diff shows each section changed", third occurrence)
- §10.1, Phase 2 row (line 841): it still says "DB 0322–0325" and "**B4 concurrency tests**". Doc 24 named §8 explicitly ("Add 0326–0327"), and the change was not made.
- §9 row 0330 (line 823): it still says `setup_progress`, which was not built. 0331 is missing.
- Doc 21 §8.6 quotes the delete-dialog copy as `{n} טיוטות מכוונות…`, which `cfd0017` replaced with `מספר הטיוטות…: {n}`. It also does not quote the text of the pause notice email, although the commit title says it does.
- **Fix:** apply these edits, and have the gate diff check each section named in the decision row.

## Minor
- **P2-m1. A mid-send `owner_inactive` pause still has no way forward except a duplicate send.**
  - `notResumable` now says "אחרי שיופעל אפשר לכתוב דיוור חדש".
  - A new broadcast goes to the people already counted in "{n} אנשים כבר קיבלו אותו". That is the harm F-1 named, now rarer and visible, but still the recommended path.
  - The list is materialised and fixed, so after reactivation `owner_inactive` can safely become resumable (back to `sending`, no audience change). Make it resumable, or have the copy warn that a new broadcast reaches those {n} again.
- **P2-m2. The `operator` backfill mislabels history.**
  - 0328 sets every legacy `paused_reason IS NULL` row to `operator`, and the UI shows "הדיוור הופסק על ידי צוות Swenlly".
  - No code writes `operator`. The legacy NULL rows were `owner_inactive` pauses and F-1's stranded mid-send pauses. Our staff did not stop them.
  - Backfill from the `broadcast.send_refused` audit row's `detail.reason`, or use an honest "unknown" code.
- **P2-m3. The lock strip's copy contradicts the behaviour.**
  - `composerFt2.locked` says "אי אפשר לערוך אותה עד שתבטלו את הנעילה".
  - The composer never disables editing on `lockedAt` (`Composer.tsx:194,494`), and doc 20 §4.1 says an owner edit clears the lock. The lock restricts the **assistant**, not the owner.
  - Say what it does: "the draft is locked for review; your edit unlocks it".
  - The strip also stays up after an edit has cleared the lock server-side.
- **P2-m4. Two sent counts.**
  - The pause email counts `sent, delivered, bounced, complained`. The screen's `sentLine` uses `paced.sent`, which is `sent, delivered` only (`0008`, line 30).
  - Complained recipients **did** get the mail. A mid-send pause where every recipient so far bounced or complained shows "עוד לא נשלח כלום", which is false.
  - This is lesson 75-1 in another form: the copy is computed from a count, but not from the count that means "left the building". Use one definition for both surfaces.
- **P2-m5.** The resumable allow-list is now copied five times: `audience.ts`, `ft2.ts`, two SQL literals in `compose.ts`, and the 0328 trigger. Lesson row 35 says one exported definition. At minimum, add a test asserting the code list equals the trigger's list.

---

# Phase 3, first look

## What is genuinely good
- "Done" is **derived**: `v_setup_state` returns raw facts, and `deriveSetupState` is pure and takes `now` from the injected clock. The one-clock test (a staged list stops counting at 72 h before any sweep) is exactly the right test.
- An unsaved assistant group or template is only `in_progress`. That is an owner-event rule, and it is tested.
- Skips are their own table with an audit row, owner-only, idempotent, and the tenant comes from the session (tests for 404, 401, 403 and a tenant named in the body).
- `הגדרה ידנית` is in the app header on every screen, with a text label, not in a menu. It meets the letter of the founder requirement.
- No lost progress holds by construction: both paths write the same rows, and the checklist reads only from them.
- `AssistantSlot` renders nothing rather than a dead control.

## Fatal

### P3-F1. Every existing tenant's Home now says they have no recipients, and the new checklist replaces their completed one
- Step ① is done only through an `import_batches` row. Steps ② to ④ need tables that FT-2 created. So every tenant from before FT-2 reads **"0 מתוך 4 הושלמו"**, with `נרשמים — עוד לא · אפשר להעלות קובץ או להוסיף כתובת אחת`, directly above a tile showing hundreds of ACTIVE subscribers.
- Home swaps out their finished 3-step checklist for this one (`Home.tsx:83-86`). The setup strip then appears on `/subscribers`, on groups, on templates, and on **the composer they use for every broadcast**.
- New tenants hit the same lie. In this market the main sign-up channel is the email address. An owner with 50 people who signed up by email still sees ① "not started" until they find "דילוג".
- Nothing in docs 20, 21 or 24 addresses tenants who already exist. No flag gates the feature.
- **Fix** (part of it is a founder decision, so raise it as one):
  1. Decide who setup applies to. For example, it is not shown to a tenant who has a sent broadcast or who existed before FT-2.
  2. Make ① true to the list: ∃ ACTIVE, non-test subscriber ⇒ ① done (or a distinct "יש לכם {n} נרשמים" state that counts as complete). Owners collect sign-ups, and the "owner event" rule was written for imports, not to deny that a list exists.
  3. Add an acceptance test: a tenant with ACTIVE sign-ups and a sent broadcast sees no setup strip and no regressed Home.

## Serious

### P3-S1. An expired list cannot be skipped, so in production (commit off) step ① becomes a loop the owner cannot leave
- `expired` ranks above a stored skip (`state.ts`), and the UI hides the skip button on `expired` (`setup.tsx`, `canSkip`). Doc 20's own table says ① is skippable "**yes, always**", and doc 21 §3 still quotes that.
- In production `IMPORT_COMMIT_ENABLED` stays off until counsel approves (decision M2), so **every** saved list is held and purged at day 30.
- An owner who finished setup goes from 4/4 back to 3/4 and cannot skip again. Manual add is refused while commit is off. The only way out is to re-import, which is held and expires again 30 days later.
- The copy then blames the owner: "הרשימה נמחקה כי **לא נשלחה בזמן**". The hold was ours. Doc 20 line 161's own wording is the honest one: "…נמחקה כי ההזמנות עוד לא זמינות".
- **Fix:**
  1. `expired` is shown (it is a fact the owner must see), but a skip **after** the expiry is honoured: it ranks below done and above expired whenever `skipped_at > expired_at`.
  2. Offer skip on the expired row.
  3. When commit is off, use the copy that names the cause.
  4. Update doc 20 §5 and the doc 21 §3 quote together.

### P3-S2. "Resume" lands on the wrong screen for exactly the two steps that have something to resume
The founder asked for resume. The rows that say there is something waiting link to places where it isn't:
- **① in progress.** The row says "יש ייבוא שמחכה לאישור שלכם", and its link is `/subscribers/import`, a **fresh upload screen** that does not list the waiting batch. The waiting batch appears only as a banner on `/subscribers`. `stepsForPath('/subscribers/import')` also returns `[]`, so the strip disappears on the screen where step ① actually happens. Doc 21 §2.6 specifies a Home card, "יש ייבוא שמחכה לאישור שלכם: {n} כתובות. [המשך]". It is not built, and `b6ec851` dropped the one call that could have fed it.
- **④ in progress.** The row says "מחכה לאישור שהגיע". The only "הגיע" button lives in the in-memory result of `TestSendButton` (`testSend.tsx:117-121`). Once the owner navigates away, **no screen lists a pending test send**. The step stays `in_progress` until the owner sends a second test. The same gap will block the Phase 5 assistant card ("a typed הגיע does nothing").
- **Fix:**
  1. Row ① links to the waiting batch when there is one (`/subscribers/import/:id`, id from `GET /api/setup` or `/api/imports`), and the strip maps the import routes to `recipients`.
  2. Add a read of the latest pending test send and render its "הגיע" on the step-④ screen.
  3. Write a DOM or e2e test per row: in progress → click the row → the waiting thing is on screen and actionable.

### P3-S3. Step ④ names the wrong address
- Done and not started both render `{address}` from `me.tenant.ownerEmail`.
- A test send goes to a **chosen verified address** (`test_sends.verified_address_id`; doc 23 has a picker for two or more), which need not be the owner email, and the owner email need not be verified at all.
- "נשלח אל {ownerEmail}" is then a false statement about history.
- **Fix:** return the confirmed send's address label (or nothing) from the setup read. Before a send, do not name an address.

### P3-S4. The shared read model now carries owner-authored text, and Phase 4 is told to reuse it as is
- `state.ts` and `service.ts` say the assistant's `get_setup_state` "comes here".
- Doc 21 §3 and AI-3 say that tool returns **only enums and counts**. `SetupState` now also carries `latestName` (a template name, `OwnerAuthoredText` under O2/M3, which must be tokenised), plus dates.
- Passing it through unchanged sends owner text to the model without the M3 tokeniser, and it widens the assistant role's grants (`templates.name`, `import_batches.counts`), which doc 20 §6.4 does not list.
- **Fix:** add an explicit `toAssistantSetup()` projection with an allow-list schema now, and add the view's columns to the §6.4 per-tool table (lesson "capability boundary bottom-up"). The Phase 4 gate must assert the tool output has no string fields.

## Minor
- **P3-m1. The manual button does nothing for some users.**
  - For a member (where `/api/setup` returns 403), and for an owner whose setup is complete, `הגדרה ידנית` goes to `/#setup`, where there is no checklist. That is a control that does nothing, which is what `AssistantSlot` was careful to avoid.
  - Either keep the founder's "always" and land on a useful page (a "setup is complete" line with the four rows still re-openable), or confirm with the founder that "always" means "while there is setup to do".
- **P3-m2.** Finishing the 4 steps fires "ההגדרה הושלמה", and then Home shows the **old** 3-step checklist (self-test, first broadcast), if that one is incomplete. Doc 21 §2.3 says the checklist is replaced by the "send the first broadcast" card. Two checklists in sequence read as moving the goalposts.
- **P3-m3.** Between `ready_expires_at` and the sweep, ① stays done and shows "שמורה עד {a date in the past}". Compare against `now` in `deriveSetupState`, as the 72 h staged rule already does.
- **P3-m4.** ③ is `in_progress` whenever **any** draft broadcast exists, with the copy "יש טיוטה שעוד לא נשמרה כתבנית". For an owner writing an ordinary broadcast, that is a nudge dressed as a fact. Apply it only to drafts created in setup or by the assistant, or soften the copy.
- **P3-m5.** Doc 24 has no Phase 3 decisions: `last_mode` deferred, a per-row skip control on every step, expired ranking above skip, step ④ excluding failed sends, the manual button in the global header. Each one deviates from doc 21 §2.2/§2.5/§3. The doc 21 §3 "verbatim" quote no longer matches doc 20 §5 as built.

## Is Phase 3 a sound base for Phase 4 and 5?
**Mostly yes, once P3-S4 is fixed.**
- The derived model, `refetch()` on the provider (the bubble can refresh without a route change) and `AssistantSlot` are the right seams.
- **Phase 5 still needs data that does not exist yet:** "first ever login" and "assistant effectively enabled" for the §2.1 landing rule (doc 20 defers `last_mode` to Phase 4; that is acceptable, but list it in the Phase 4 plan), and mode-aware row clicks (in AI mode a row appends a card; today `StepRow` is a hard `Link`).
- **P3-F1 matters more in Phase 5:** an AI-first default for "new users" needs a definition of new user, and today the checklist cannot tell a new tenant from an established one.

## Lessons applied
- **75-1 (phase-scoped checks, counts not assumptions):** applied to the send job, and P2-m4 shows the next step. A computed count must be the right count. "Received" and "sent" differ by bounced and complained.
- **75-2 (fixtures from the real API; grep the writer):** the writer side is applied (`operator` has no writer, P2-m2). The fixture side is not (S-1 row above).
- **"Implemented is not wired, values too":** P3-S2 is a link, not a value, of the same kind. The state is true, and the place it sends the owner cannot act on it.
- **"Decision rows list the sections they change":** P2-S2 and P3-m5 are its third and fourth occurrence. The founder approval needed to promote it to CLAUDE.md is still pending; this review supports promoting it.

## Proposed lessons for `docs/lessons.md` (the orchestrator appends them; this commit is the review file only)
- Critic (FT-2 2/3, `77`): a doc fix round deleted a safety column (`has_body_html`) because the critic grouped it with a dropped feature (R4 revert), and the guard it backed is in a later phase. **Rule:** before deleting a column or rule from a design doc as "not built", grep the doc for every reader of it, later phases included. A guard scheduled for a later phase is moved, not removed.
- Critic (FT-2 3, `77`): an onboarding checklist that is derived from new-feature tables reported "0 of 4" to every established tenant and replaced their completed checklist. **Rule:** a derived progress model states which tenants it applies to and counts the facts the owner already has (sign-ups count as recipients), with a test on a tenant from before the feature.
- Critic (FT-2 3, `77`): checklist rows that said "something is waiting for you" linked to screens that could not show it (a fresh upload page, a test-send button whose confirm lives in memory). **Rule:** every in-progress state ships with a test that clicks the row and finds the waiting item actionable on the landing screen.
