# 78 — QA: FT-2 Phase 2 and Phase 3 final re-check

**Code:** HEAD `dff4ec5` (backend fix round `27e77b8`..`a7b2636`, web `37414e1`, `dff4ec5`). Product code was not touched.
**Where it ran:** a clean `git worktree` on a throwaway cluster (port 55478, removed afterwards).

## Verdicts
- **Phase 2: PASS**, with one Medium (M-1) that is a new defect, not a reopened finding.
- **Phase 3: PASS.** Every Phase 3 item in 76/77 is closed and traced to its value.
- M-1 should be fixed before the owner can reach it in real use. It does not reopen any 76/77 finding.

## Suites (clean worktree)
| Suite | Result |
|---|---|
| typecheck | clean |
| test:unit | 815 / 815 |
| test:db | 315 / 315 |
| test:ac | 859 / 859 (before my file) |
| test:web | 469 pass, 1 skipped (the `dist/` check), 0 fail |

Mutants (a gate that has never failed has not been tested), both reverted:
- `<ManualSetupButton />` removed from `ImportShell`: `ft2-routes.dom` fails 2.
- Server lock check in `updateDraft` disabled: `FT2.groups-audience-review` fails 1.

## Every 76/77 finding, traced
| # | Finding | Result | Trace |
|---|---|---|---|
| 1 | "הגדרה ידנית" on every route | Closed | `main.tsx` renders `AppRoutes` (the same table the test walks). `Shell` and `ImportShell` both render `ManualSetupButton`. The test walks all 19 paths plus an unknown one, with every API call 404, and fails when I remove the button from the import shell. |
| 2 | Locked draft read-only, server and client | Closed | Server: `updateDraft` throws `send_locked` -> 409 `broadcast_locked`, for audience-only PATCHes too (mutant fails). Client: `readOnly={reopenedPaused \|\| locked}` on both fields, picker `disabled`, add-file disabled, `persist` returns before any PATCH while `lockedRef` is set, and a 409 `broadcast_locked` shows the strip quietly. |
| 3 | Pause labels truthful | Closed | One `pauseView`; "stopped by the Swenlly team" is the `operator` entry only. Unknown or legacy codes fall to `legacy`/`unrecorded` ("no record of the reason"). Nothing in `src` writes `operator` or `unrecorded` (test reads the source). The copy never says "nothing was sent" except at 0, and never advises a second send (`notResumable(received)` warns against it). |
| 4 | "Already received" equal on screen and email | Closed | `received.ts` is the only list. The screen reads `handedOverCount` (list, detail, review), the pause mail reads `countHandedOver` -> `sentCount` -> `dashboardMail`, cancel reads it too. Test seeds delivered, bounced and complained: 5 everywhere, `outcomes.sent` stays 3. No other file carries the status list. |
| 5 | Resume landings | Closed | Step ①: `stepHref` goes to `/subscribers/import/<openBatchId>` only when `in_progress` and the id exists (API test: the id is the batch the owner can open, null once gone). Step ④: `/setup/test-email` is in the route table; `TestEmailScreen` reads `pendingTest` from the same setup read and shows `sentTo` and the "הגיע" button for a `sent` test. `sent_to` is write-once at the DB. |
| 6 | Expired step can be skipped | Closed | API: a skip made after the expiry is honoured, one made before it is not (N6); web `canSkip = status !== 'done'`. |
| 7 | F-H sign-ups only | Closed | API test: no import batch, active subscribers from sign-ups: step ① `done`, `activeSubscribers` set. Near-misses (pending, unsubscribed, the owner's own test address) do not count. The row copy has its own branch (`signedUp`) for it. |
| 8 | m-5 test-mail link | Closed | Footer token spells `testonlynotarealtokenherex`, the body says it is a sample, `List-Unsubscribe(-Post)` headers are removed. Both entrances (`/u/<slug>/<token>` one-click and the inbound `+unsub-` address) go through `handleUnsubscribe`, which answers it first and audits `unsubscribe.test_link`. Test covers both. |
| 9 | `has_body_html` in doc 20 | Closed | Moved to Phase 4 (migration 0342) with its §6.4 guard, in §4.1, §6.4, the grant table and the migration table. `latestName` is documented as `OwnerAuthoredText`. |

## End to end: `owner_inactive` mid-send (HTTP API and job runner)
Test: `apps/api/test/acceptance/QA78.owner-inactive-e2e.test.ts`, first case (passes).
5 subscribers, `daily_send_budget = 2`. First window: 2 sent. Owner disabled, next window: `paused / owner_inactive`. Owner re-enabled and signed in again. Then, through HTTP: `GET /review` (`resumable: true, alreadyReceived: 2, remaining: 3`), `POST /lint` (200), `POST /schedule` (`ok`), five more windows. Result: `sent`, **each of the 5 mailed exactly once, the last 3 in the resumed run**, `paced.sent = 5`.

### The `/lint` 500: reproduced on a real pause. It is a product bug.
On the happy path above `/lint` is 200, so the frontend's 500 did not come from the forging itself. The forging only produced a state that the product can also reach: **a non-draft row whose recomputed labelling facts include a false one.** `runLint` writes `has_advertising_label`, `has_sender_identification` and `has_optout_instructions` on any row, from the current tenant settings. The CHECK `broadcasts_sending_is_labelled` requires all three true for every status except `draft` and `cancelled`, so the UPDATE raises and the route returns 500 `internal_error`.

Real reproduction, no SQL on the broadcast: schedule a send, let the first window go, then the owner clears the sender line in settings (`PATCH /api/settings {senderIdentityLine: ''}`, accepted).
- `POST /lint` on the `sending` row: **500**.
- Same on the `paused` row after a real `owner_inactive` pause: **500**.
- **`POST /schedule` (the resume itself) on that paused row: 500**, where a draft gets a clean `lint_blocking` refusal. The owner is stuck on a paused send with no message.

Test: second case of `QA78.owner-inactive-e2e.test.ts` (fails today, shows all three).

## Findings
**M-1 (Medium). A non-draft broadcast can no longer be linted, resumed or refused cleanly once the sender line is cleared.** Cause: `runLint` persists the labelling facts without checking the status, against a CHECK that only holds for drafts. Reach: `/lint` on any `sending` or `paused` row (the composer calls it on open for every reopened pause, and swallows the error), and `schedule` on a resumable pause. Effect: 500 instead of a refusal; a paused send with a cleared sender line cannot be continued and the owner is not told why. Fix direction (not mine to make): `runLint` must not write the three facts on a non-draft row (return the findings only), and the resume path must return `lint_blocking` as a draft does. Add the second QA78 case as the regression.

**L-1 (Low). A pause with `owner_inactive` and a disabled account shows "not resumable" copy to whoever can see it** (`resumable` is false while the owner is off). Only reachable by an owner whose session survives the disable; the copy is neutral and truthful ("after the account is active"). No action needed.

**L-2 (Low, not verified). The Step ④ and import-resume flows were verified by DOM tests and recorded fixtures (`ft2-contract`, `ft2-resume.dom`), not in a real browser.** The Phase 4 assistant tool is still unbuilt, so "AI and manual share one read model" is proven at the data layer only, as in 76.

## Coverage gaps
- No test clears the sender line on a scheduled or paused row (M-1). Added.
- The pause mail's count is asserted by reading the source (`sentCount: handedOver`) and by the shared function, not by capturing a mail from a pause that has bounced recipients.

## Not verified
Concurrent interleavings (group delete against materialise), the `dist/` build in this run, a real browser, the Phase 4 assistant.
