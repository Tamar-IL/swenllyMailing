# 76 — QA: FT-2 Phase 2 re-gate and Phase 3 first gate (setup checklist, manual setup)

**Code:** `b6ec851` (Phase 2 fixes `dd8f55c b952b16 96c50cd ecb59bf cfd0017`; Phase 3 `7df45cf ecd059a 9560bc4 2ec3ef7 753d141 fb28baa 020f216 b6ec851`). Product code was not touched.
**Where it ran:** a clean `git worktree` on a throwaway cluster (port 55476) and a throwaway API on a throwaway port. All of it was removed afterwards.

## Verdicts
- **Phase 2 re-gate: PASS.** Every finding in 73, 74 and 75 that the decisions in doc 24 accepted is closed and traced to the value that the decision reads. One Medium (M-A) and two Low findings remain; none reopens a finding.
- **Phase 3: FAIL (narrow).** One Medium: the "הגדרה ידנית" button is missing on the two import screens (P3-M1). The founder's wording is "on every screen". The rest of Phase 3 holds.

## Suites (clean worktree)
| Suite | Result |
|---|---|
| typecheck | clean |
| test:unit | 808 / 808 |
| test:db | 315 / 315 |
| test:ac | 841 / 841 (includes the four QA73 reproductions, now green) |
| test:web | 419 pass, 1 skipped (the `dist/` check; the build was run separately and succeeds) |

Mutants (a gate that has never failed has not been tested):
- `templatesDoneCount + draftsCount` in the template rule: `ft2-setup-state` unit fails 1, `FT2.setup-state` acceptance fails 1.
- The `expired` precedence disabled: unit fails 3.
Both were reverted.

## Phase 2: every finding traced
| Finding | Status | How I checked it |
|---|---|---|
| QA H-1 / Critic F-1 / CR-1 (mid-send stranding) | Closed | `sendTimeRefusal` returns after `owner_inactive` when `materialized` (`audience.ts`). QA73 F-1 passes: 2 sent, group created, 3 more windows, `sent`, 5 of 5. I also ran the group creation by hand. |
| QA M-1 / Critic S-3 (group delete = "everyone") | Closed | `audience_group_gone` column (0328). `schedule` refuses with `audience_unchosen` even with no group left. Covered by QA73 S-3 and `FT2.phase2-gates` S-3. |
| QA M-2 / Critic S-1 / CR-3 (dead resumable branch) | Closed | There is exactly one writer of `status='paused'` (`pauseForRefusal`) and it always writes a reason. The DB CHECK requires `(status='paused') = (reason IS NOT NULL)` and an allow-list of six values. `resumable` is the four-value allow-list. I read the real API output (below): `pausedReason: "owner_inactive"` on list, detail and review. |
| QA M-3 / Critic S-4 / CR-2 (check and materialise in separate transactions) | Closed by reading, interleaving not forced | The check and `materializeRecipients` now run in one transaction with the group `FOR SHARE`. `scheduleSend` locks the group before the digest check and re-reads. I could not force two connections to interleave. The group trigger needs the group row, so the lock does serialise it. Residual risk is low. |
| QA L-1 / CR-8 (`DELETE /send-lock`) | Closed | QA73 test passes. |
| QA L-2 / CR-5 (no-op PATCH resets lint) | Closed | QA73 test passes. |
| QA L-3 (opt-out wording) | Closed per commit; not re-probed beyond the existing lint tests | |
| QA L-4 / Critic S-2 (paused keeps reservation) | Closed | `pauseForRefusal` zeroes the reservation while nothing is materialised, and the schedule re-reserves. `FT2.phase2-gates` asserts both. A materialised pause keeps it, which is correct because the send still owes those recipients. |
| Critic S-2 (silent pause) | Closed | A `send_dashboard_mail` job in the pause transaction, with `sentCount`. `owner_inactive` is deliberately not mailed (the owner is disabled). |
| CR-6 (test mail sent twice) | Closed | `dispatched_at` is committed before the provider call. A retry that finds it set settles `send_unconfirmed`. A crash between the claim and the provider call also ends `send_unconfirmed`: it errs toward "not sent", which is the safe direction. |
| CR-7 (draft PATCH racing a group delete returns 500) | Closed | `resolveAudience` takes `FOR SHARE`. Race not forced; the sequential case returns 404. |
| CR-4 (autosave) and the send-lock UI | Closed (web tests, not exercised in a browser) | Single-flight queue in `Composer.tsx`; `unlock`, `groupGone` and `draftsCleared` are all rendered. |
| Critic S-5 docs | Not re-verified line by line | Doc 24 and the commit list say they were updated; I spot-read that 24 carries the decisions. |

### The changed QA73 assertion is legitimate
The S-3 test first asserted `r.status !== 200`. It now asserts `[r.body.ok, r.body.reason] == [false, 'audience_unchosen']`. I checked the contract: `scheduleSend` returns `{ok:false, reason}` and the route returns it as a 200 (the comment at `dashboard.ts:75-90` explains why: the refusal audit row must commit). Every other refusal (`content_changed`, `audience_empty`, `lint_blocking`) already works that way, so the old assertion could only pass by changing the contract. The new one is stricter, because it names the reason. It does not weaken the intent: the draft is not scheduled. I did not check how the composer UI handles that `ok:false` in a browser. I would add one line to the test that the broadcast is still `draft` and no `send_broadcast` job exists; I did not, because the product assertion is already sufficient.

### Mid-send pause with N > 0 sent: reachable, and run
The only post-materialisation refusal left is `owner_inactive` (the audience checks stop at materialisation). I ran it: 5 subscribers, budget 2, 2 sent, owner disabled, next window.
- State `paused / owner_inactive`, 2 sent, 3 still queued. The list, detail and review all return `pausedReason: "owner_inactive"` and `paced: {sent: 2, total: 5}`.
- The copy is true: `sentLine(2)` reads "2 אנשים כבר קיבלו אותו", with no "nothing was sent" claim. This closes the critic's F-1 copy finding.
- No notice is mailed (the owner is disabled), and the reservation stays.
- **Finding M-A (below):** after the owner is active again, nothing finishes the other 3. Three more days of windows sent none.

### New findings, Phase 2
**M-A (Medium). A mid-send pause cannot be resumed, and its copy advises a second send.** `owner_inactive` is deliberately non-resumable (doc 24 S-1), and that is right for a disabled account. But once the account is active again, the remaining recipients are stranded, and the reopened screen says `notResumable`: "אחרי שיופעל אפשר לכתוב דיוור חדש" (`he.ts:1755`). Written fresh to the same audience, that mails the people who already got it. It is the same hazard as critic F-1, in a narrower case. The decision is the founder's or the orchestrator's: either allow resume for `owner_inactive` once the owner is active, resuming to the same recipients, or have the copy say that a new broadcast must exclude the people already mailed (the sent count is shown just above it). Not reproduced as a failing test, because the current behaviour is the decided one.

**L-A (Low). A change that the decisions did not ask for: `audience_changed` is checked only before the list exists.** That is per F-1/CR-1. After materialisation, a member who unsubscribes is still excluded at claim time; a member added is simply not mailed. Both are fine. Noted so that nobody reads the missing pause as a hole.

**L-B (Low). Not re-verified:** Critic minors m-1 to m-5 are not in the decisions and I did not check them. m-5 (the unsubscribe link in a test mail carries a placeholder token) is still unanswered.

## Phase 3

### Each step: done, revert, expiry
Checked through the real routes on the injected clock (the existing `FT2.setup-state` tests, plus my own run with real data in the browser).
| Step | Done when | Reverts when | Result |
|---|---|---|---|
| ① recipients | a batch with `owner_ready_at` and status `ready/committing/committed/halted` (paste, file or manual add) | the only such batch is purged: `expired` (never `not_started`); a staged list is `in_progress` only until its 72 h, read against the injected clock with no sweep | PASS. A cancelled batch and a refused manual add do not count. See P3-L1 for the 30-day boundary. |
| ② groups | at least one non-archived group the owner saved | the last one archived | PASS. An unsaved assistant proposal is `in_progress`. Another tenant's group never counts. |
| ③ template | at least one owner-saved template | none while a template exists | PASS. A draft broadcast or an unsaved assistant template is only `in_progress`. |
| ④ test email | the owner clicked "הגיע" | never (test sends are not deleted); a failed send is not "waiting" | PASS. Another tenant's click never counts. |

Precedence is `done`, then `expired`, then `skipped`, then `in_progress`, then `not_started`. An expired list outranks a stored skip (N6): checked. Skip all four: `complete`. A skipped step that later gets its record shows `done`, and an un-skip afterwards leaves it `done`.

### Skip, unskip, owner-only, tenant isolation
- Skip and unskip are idempotent. The second call writes no second audit row. The DB refuses a duplicate `(tenant, step)` and an unknown step. An unknown step in the URL is 404.
- Member session: 403 on all three routes, nothing written. Signed out: 401 (the CSRF gate answers a bare POST with 403 first). `requireOwner` is on every route.
- Tenant comes from the session only: a body or query naming another tenant changes nothing. `v_setup_state` is `security_invoker` under RLS. `swenlly_app` has SELECT, INSERT and DELETE on the skips table (no UPDATE), per `rls.sql`.

### AI and manual switching cannot lose progress
- Setup state is derived only from records. There is no "step done" column anywhere: migration 0330 adds only `setup_step_skips` (the owner's skip choice) and a raw-facts view with no `now()`. There is no `last_mode`, no conversation pointer and no dismissal column.
- One read model: `getSetupState` is the single function (`deriveSetupState` is pure), and the route, the skip routes and the future assistant read tool all go through it. `ft2-setup.dom` and the web code read only `/api/setup`.
- A write by either path is a record (batch, group, template, test send) that the other path then sees. Phase 4 does not exist yet, so the AI side is verified at the data layer only. That is what the criterion needs, but the assistant read tool is unbuilt, so "wired" is unproven end to end.

### Browser pass (real Chrome, the real API, data: a saved 12-address paste list, a saved group, a skipped step)
Checklist on Home at 390 px and 1280 px: 4 steps in order, "2 מתוך 4 הושלמו" with the segmented bar, the saved list line ("12 נשמרו · שמורה עד 13/01/2027 · הזמנות יישלחו אחרי אישור"), the next step highlighted, and skipped step 4 shown as "דולג" with "ביטול הדילוג". No horizontal overflow at either width on any of 14 routes. Layout is correct in RTL. The console showed several 404 resource loads during the run; I did not trace which URLs, so they are unexplained (no page error was thrown).
Screenshots from my run were kept out of the repo.

Manual button, counted on each route at both widths:
| Route | Button |
|---|---|
| `/`, `/subscribers`, `/subscribers/groups`, `/broadcasts`, `/broadcasts/new`, `/broadcasts/templates`, `/broadcasts/templates/new`, `/files`, `/file-log`, `/inbound`, `/settings`, unknown path (redirects home) | present, visible, links to `/#setup` |
| **`/subscribers/import`**, **`/subscribers/import/:id`** | **absent** |

### Findings, Phase 3
**P3-M1 (Medium). The "הגדרה ידנית" button is missing on the import screens.** `ImportShell` (`components/import.tsx:39`) is a separate shell with only a back link, and the button lives in `Shell.tsx`. Doc 21 §2.2 says "always visible, never in a menu", and the founder's requirement is every screen. The import flow is a full-screen flow by design (doc 21 line 58), but that decision did not mention the button, and the import is the screen where an owner is most likely to be stuck. Fix: render `ManualSetupButton` in `ImportShell`'s bar, or record an explicit exemption in doc 24 with the founder's agreement. The existing DOM test checks only inside `Shell`, so it passes. (The login screen is anonymous, so it is out of scope.)

**P3-L1 (Low). One clock: a held list past 30 days still reads "done" until the sweep runs.** `v_setup_state` counts status `ready` without comparing `ready_expires_at` to the injected clock, whereas the staged list does compare (72 h). `PURGE_INTERVAL_MS` defaults to one hour, so the checklist can be wrong by up to an hour, and in that window commit answers 409. Reproduced: `apps/api/test/acceptance/QA76.phase3-repro.test.ts` (fails until fixed: `expected 'done'`). Fix: pass `recipientsReadyExpiresAt` into the `done` rule and treat a `ready` list past its date as expired, as the staged rule does.

**P3-L2 (Low). Phase 3 cannot show "assistant welcome-back" or a mode switch** because the assistant is unbuilt (Phase 4/5). Doc 21 §2.6 rows are untestable now; the data side is sound.

## Not verified
- Any real provider; a member-role UI session (no UI creates members; the API tests cover 403).
- Two-connection interleaving for S-4/CR-2/CR-7 (read, lock shown by reading only).
- Phase 2 doc propagation (S-5) beyond a spot read; critic minors m-1 to m-5.
- Dark mode and a real phone. The 390 px pass is a Chrome viewport, not a device.

## Side effect to disclose
My first `migrate` command ran before I had pointed it at my own cluster, so it applied the five pending migrations (0327 to 0331, all from this branch) to the shared dev cluster's `swenlly` and `swenlly_test_template` databases (port 55432). They are the branch's own additive migrations, and nothing else on that cluster was touched. Anyone sharing that cluster will find it already migrated.

## Reproduction tests
`/home/user/swenllyMailing/apps/api/test/acceptance/QA76.phase3-repro.test.ts`: 1 test, fails until P3-L1 is fixed. It is committed on purpose.
