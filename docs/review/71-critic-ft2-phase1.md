# 71: Critic, final gate on FT-2 Phase 1 (import)

**Reviewer:** Critic · **Date:** 2026-12-13 · **Code:** `8ed1209` (fixes `b8d0eb3` backend, `0b01cea` + `8ed1209` frontend) · **Inputs:** 42, 43 row 1, design 20/21/24, reviews 63–70, lessons

## Verdict: PASS-WITH-FIXES

The engineering is good. Each finding from 69 and 70 is closed in code and, for the safety items, I traced the value end to end. Two Majors remain, and both sit where a decision met the owner. (1) The production-default manual add tells the owner two opposite things. (2) One CR-6 choice quietly drops an exclusion the owner made, which the row-keyed code it replaced did not do. The docs also still describe the manual-add behaviour that CR-1 removed (third occurrence of this lesson). None of these can send mail to anyone who should not get it today, and the commit flag stays off in production. Fix M-1, M-2 and M-3 before Phase 2 builds on the import surface. They do not need a full re-gate: a critic re-check of the diff is enough.

## Suites (fresh, on `8ed1209`, local cluster started for this run and stopped after)

typecheck clean · test:unit 775/775 · test:web 286/286 (includes the new DOM lane) · test:ac 750/750 · test:db 295/295.

## Were 69/70 closed? (traced, not taken on the tests' word)

| Finding | Status | How I checked it |
|---|---|---|
| 70-1 / 69 F-2: held manual add left a consent record | **Closed** | `manualAdd` calls `drop()` on every `startCommit` refusal (`service.ts:925-931`). `holdAlert:false` suppresses the trial alert only for the batch being dropped. `FT2.review-round` asserts no batch, no consent record, no subscriber and an empty `/api/imports` for flag-off, trial, billing and capacity, and that a retry works. |
| 70-2: attestation survived `review_changed` | **Closed** | `setAttestation(EMPTY_ATTESTATION)`. The DOM test drives a real 409. |
| 70-3: stale poll overwrote an action | **Closed** | `sequence.ts`: every run takes a number, and `supersede()` on each action answer makes polls already in flight stale. DOM test included. |
| 70-4 / 70-6: exclusion followed the row, and duplicates were invited | **Closed, but see M-2** | `excluded_emails` on the batch. `classifyBatch` excludes every would-be-`new` row with that address, so a later duplicate becomes `owner_excluded` and not `new`. Emails are lowercased in `normaliseEmail` and the set stores `email::text`, so case cannot slip past. Cancel, every purge branch and the migration back-fill clear or carry the set. |
| 70-5: check-then-insert limits; blob orphaned | **Closed for concurrency, partial for the blob** (m-1) | Tenant advisory lock taken before both checks, with a 5-way concurrency test. The blob is deleted on an in-function failure only. |
| 69 F-1: stale sample after encoding override | **Closed** | The route returns `batchViewFull` (carries `sample`), and `applyBatch` takes it. DOM test included. |
| 69 F-3: 44px group tick | Closed (CSS). Not re-measured in a browser |
| 69 F-4: transient blob error killed the batch | **Closed** | Only `NotFoundError` is terminal. The S3 adapter maps 404 to it (`blob-s3/blobStore.ts:104`). `lastAttempt` reads `attempts >= maxAttempts` after the claim increments it (`queue.ts:174`), so the last try ends `failed` and never stays in `parsing`. |
| Nits: row numbers, `columnLetter`, `\u` escapes, XLSX crash code, single cap source, `busyRow`, DOM tests | **Closed** | CSV: `info.lines` minus newlines inside quoted cells. XLSX: the `<row r>` attribute. `tableFromRecords` keeps `rowNumbers` aligned with `rows` on both branches (header and headerless). |

**Consent and safety invariants:** I found nothing that weakens them, except M-2, a narrow regression in what the owner's exclusion covers. CR-1 is stricter. The one-clock rule holds (no new `now()`; the dead `now` parameter was removed rather than left unused).

## Major

**M-1. In production, manual add contradicts itself, and the button promises something that does not happen.** With `IMPORT_COMMIT_ENABLED` off, which is the production default until counsel answers, `held` is true, so the confirm button reads **`שמירת הכתובת`** ("save the address"). The owner fills in the tick and the basis and presses it. The server then rolls everything back (CR-1), and `manualNotice` composes `manualNotAdded` with `heldText(cause)`. I rendered the result for each cause:
- `flag_off` and `trial`: `לא נוסף — אפשר לנסות שוב מאוחר יותר. הרשימה תישמר. ההזמנות יישלחו אחרי אישור. עד אז אף אחד מהם לא יקבל מייל.` ("Not added." followed by "The list will be saved; invitations go out after approval.")
- `billing`: `… הרשימה נשמרה ולא נשלח אף מייל.` ("the list *was* saved").

Each sentence after the first is false, since nothing was saved. The tests check only `capacity` and `billing`, and only that the text *includes* the reason, so no test catches the contradiction. The cause: CR-1 changed the outcome from "kept" to "rolled back", but the copy layer reused the file-import "held" sentences, and the button label still assumes a save. "Try again later" also has no horizon with the flag off: in production the add can never succeed, and the owner only finds out after attesting.

**Fix:**
- When `!config.commitEnabled`, do not open the attestation step. Show plain copy up front saying that adding one address is not available yet and that a file or paste can be saved. Remove `manualSave` from the dialog.
- For the refusals that can still happen (trial, billing, capacity), use manual-specific reasons that never say "saved".
- Add a test that renders every `HeldCause` through `manualNotice` and asserts the text contains none of `נשמר`, `תישמר` or `נשמרה`.
- Rename the `saved_held` outcome for manual add to something like `refused`. The name itself is the stale assumption.

**M-2. An exclusion the owner made disappears silently after a remap round-trip.** `saveMapping` prunes `excluded_emails` down to the addresses present under the new mapping (`service.ts:360`). Scenario: the owner excludes x, maps the wrong column by mistake, then maps back. x is now `new` again and will be invited. `FT2.review-round.test.ts:102` pins this as intended ("x is NOT silently still excluded when it returns"). The row-keyed code that CR-6 replaced kept x excluded on that round-trip, so for this path the fix is *less* strict, which CLAUDE.md §9 forbids. The prune also buys no data minimisation, because `import_rows.raw` still holds the address until the batch is purged.

**Fix:** never prune. Keep the set for the life of the batch, applied only to addresses present (which `classifyBatch` already does), and clear it with the rows as today. Invert the test. Amend doc 24 CR-4/6 ("goes with it") so it says the exclusion stays dormant and comes back with the address.

**M-3. The decisions were not propagated to the design docs** (lessons rows "decisions appended, not propagated": this is the third occurrence). Doc 24 CR-1 says a refused manual add is rolled back. The docs still specify the opposite:
- `docs/design/21` §7.7 (line ~737: "applies equally to manual single-address add"; line ~745: the dialog's held result `הכתובת נשמרה. ההזמנה תישלח אחרי אישור.`), §5.2A (line ~346: "The result is a reviewed `ready` list; invitations follow §7.7"), and the paste card for one address (line ~511: "behind the same hold").
- `docs/design/20` line ~860: "in production the owner can save the address (step ① done), and the invitation waits for counsel".
- `docs/design/20` §2 data model (lines ~152–154): `excluded_emails` is not listed. `import_batches` is described as the int-only summary anchor but now holds addresses (PII), retained until `retain_until`. The dropped `import_rows.owner_excluded` / migration 0319 comment is not mentioned.

The b8d0eb3 doc diff added only the export note. **Fix:** amend these sections in one commit, with each one pointing to doc 24 CR-1 / CR-4/6. Also record a product consequence the founder has not seen: *in production, until counsel answers, an owner cannot add a single address at all, and step ① can then be completed only by a file or paste, or skipped.* That is a fair consequence of a stricter rule, but it is a change to what the product does and should appear in the founder summary.

## Minor

- **m-1. The blob can still outlive its transaction.** `createFromBytes` deletes the blob only if the enqueue or audit throws inside the function. If the outer `COMMIT` fails, or anything after `return` fails, the uploaded PII file is left with no row, and no sweep will ever find it. The 72 h upload deletion (M12) then does not hold for that file. Fix: a periodic reaper over the `import/` scope for keys with no batch, or a post-commit hook. The S3 `put` also runs while the tenant lock and a DB connection are held, which serialises uploads per tenant and is acceptable at this scale.
- **m-2. The audit trail of a refused manual add is half there.** `markReady` writes `import.ready … granted` (basis, attestation version) for a batch that `drop()` then deletes. No matching refusal event is recorded, so an auditor sees a granted attestation for a batch that never existed. Fix: audit `import.manual_refused {reason}` next to the `drop()`.
- **m-3.** The exclusion audit records only `rowNo`, although the action now covers every row with that address. Add `rowsAffected`. On the review card, `excluded` counts rows, not people: removing one person who appears twice shows "2".
- **m-4.** Two concurrent row toggles can apply their answers out of order, because `supersede()` orders actions against polls but not against each other. The result fails closed (stale digest, then `review_changed`, then the attestation resets), but the owner is asked to tick again for no reason they can see. Either serialise row actions or sequence the action answers as well.
- **m-5.** A trial owner's manual add is refused with "try later", and no operator signal is raised (`holdAlert:false`). Approval comes from the first-broadcast review, so this is not a dead end, but the copy should say what unblocks it (falls under M-1).
- **m-6.** Pasted text is numbered 1..n and skips blank lines, so "duplicate of row k" may not match the line in the owner's textarea. This is acceptable by decision, but say "item k" rather than "row k" for pastes.

## What is genuinely good

- CR-1 was carried into code with the right instinct: a consent record for a send that will never happen is worse than asking again. The acceptance test checks all four refusal causes and the retry.
- The transient-blob fix is careful: the not-found case is typed, retries are bounded by the queue's own counter, and nothing is ever stranded in `parsing`. The tests drive transient, transient-forever and not-found.
- Row numbers are correct where it is hard to get them right: multi-line quoted CSV cells and XLSX's sparse `<row r>`.
- The commit messages report mutation testing honestly ("16 mutants, 15 caught", and they name the survivor). This is the culture working.
- The DOM test lane now exists and pins the three stateful regressions that QA found by hand.

## Not verified

No browser re-run of the 0b01cea/8ed1209 screens (44 px tick, tab bar, refusal copy on a device). I rendered the copy through `manualNotice` only. I did not test the S3 403-for-missing-key behaviour (AuthError is retried and then ends in `parse_failed`, which is bounded and acceptable).

## Lesson (for `docs/lessons.md`; this commit is limited to this file by instruction)

| 2026-12-13 | Critic (FT-2 1, `71`) | A safety fix changed manual add from "kept as held" to "rolled back", and the copy layer kept composing the old "the list will be saved" sentence, under a button labelled "save" | The behaviour changed in the service; the strings that promise that behaviour live in a shared helper nobody re-read | When an outcome changes (kept to dropped, sent to held), grep every user-visible string and label for the old promise, and test every cause variant through the final composed text, asserting what it must NOT say. |
