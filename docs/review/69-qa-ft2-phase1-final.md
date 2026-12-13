# QA final gate: FT-2 Phase 1 (import: CSV, XLSX, paste, manual add, review controls, screens)

**Reviewer:** QA Engineer · **Date:** 2026-12-13 · **Code:** `7b5aeef` (HEAD `e2567fb` adds only docs 70/24) · **Prior gates:** 63, 65 (QA); 64, 66, 67, 68 (AppSec); 70 (code review)

## Verdict: FAIL (narrow). Two Majors; everything else passes

The end-to-end commit, replies, halt, the 390px review controls and the XLSX flow all work. Two Majors block turning the flag on: one new (F-1, the encoding control shows the owner a stale sample) and one already known from doc 70 and still open at this commit (F-2, a held manual add leaves an invisible consent record). No product code was changed.

## Suites (fresh, `npm run db:up` first, on HEAD)

| Suite | Result |
|---|---|
| typecheck (api + web) | clean |
| test:unit | 772 / 772 |
| test:db | 295 / 295 |
| test:ac | 735 / 735 |
| test:web | 279 / 279 |

## 1. Real commit, HTTP API + job runner (scratch test, not added to the repo: it passes)

`IMPORT_COMMIT_ENABLED=true`, `BILLING_ENABLED=true`, tenant on a paid non-trial plan (`insertPlan` + `activate`), injected clock, fake outbound, first wave 30. Everything through `inject` on the real routes, `worker.drain()` for jobs.

| Step | Observed |
|---|---|
| Upload BOM-UTF-8 CSV (Hebrew filename, name + group columns, 47 rows) | `staged`, 47 rows, filename kept |
| Map email/name/group | 44 new, 1 duplicate, 1 invalid, 1 role |
| Exclude row 5; untick group `ספקים` | counts 43 new / 1 excluded; digest moves |
| `ready` with the old digest | 409 `review_changed` |
| `ready` with the new digest | 200; zero subscribers, zero mail |
| `commit` | 202; 43 PENDING subscribers; excluded row NOT created |
| Clock +10 min | zero invites (grace window holds) |
| Clock past grace | exactly 30 invites (first wave); +1 h still 30 |
| Clock +25 h | the remaining 13 go; `invitesSent` 43 |
| Unticked group | never created, never joined; those people were still invited (the tick controls the group, not the invite; matches the existing API test) |
| Excluded address, role address | zero mail |
| "כן" reply | ACTIVE, one welcome |
| "הסר" reply | UNSUBSCRIBED, suppression `import_declined` permanent, **zero mail** |
| 1 hard bounce on 43 sent | still `committed` |
| 2nd hard bounce (4.6% over 3%, 30+ sent) | `halted`, reason `bounce` |

## 2. Browser at 390px (Playwright, he-IL, touch, DSF 1, isolated DB, fake providers)

| Check | Result |
|---|---|
| Upload, mapping, review, ready, progress screens: horizontal overflow | none (scrollWidth 390 on each) |
| Exclude / restore (card layout on mobile) | work by touch; 128x44 and 70x44; counts 60 to 59 to 60; "הוצאו על ידכם" shown |
| Search (match, no-match message, clear) | work; no overflow |
| Group tick | works; API confirms `skipped: true`; DB: `ספקים` group never created |
| Attest + basis + import button (48px, full width) | works; progress screen shows 0 of 59, no overflow |
| Encoding override success (UTF-8 to Windows and back) | toast shown, round trip exact on the server; **but see F-1** |
| `encoding_inexact` refusal (bidi mark in a name) | message shown in an alert, select returns to UTF-8, nothing changed, 409 |

## 3. XLSX through the browser (`IMPORT_XLSX_ENABLED=true`)

Real producers, not the hand-built helper: an openpyxl file (RTL sheet, bold header, Hebrew names, `דוא"ל` header, a phone column, a second sheet) and the same file round-tripped through LibreOffice. Both: sheet note shown, no encoding select, roles auto-detected (name, email, group, skip), Hebrew names intact, 40 new / role / invalid / duplicate classified, groups panel shows both groups, commit succeeds, DB holds `קהילה` and `ספקים` with 20 members each and the Hebrew `display_name`. No overflow at 390px. (Re-uploading the LibreOffice copy after the first was committed gives 40 `already_on_list`, as it should.)

## Findings

### Major

**F-1. The encoding override does not refresh the sample columns (new).** Steps: upload a UTF-8 CSV with Hebrew names, open mapping, choose "עברית (Windows)". Expected: the sample cells change (the server's cells are now garbled: `׳“׳ ׳™ ׳›׳”׳`), so the owner can see the effect. Actual: the toast "הקובץ נקרא מחדש" appears but the sample still shows `דני כהן` until a page reload (verified after 2.5 s, 6 s, and after reload it updates). Switching back is equally stale. Cause: `ImportBatch.tsx:40-42` sets `sample` only from `query.data`; the override response goes through `onBatch = setLocal` and its `sample` is dropped (`:137`). The control exists so the owner can see whether the text is fixed; today it cannot. Screenshot: `docs/review/screens-ft2-import/69-stale-sample-after-encoding-override-390.png`. No test added: the stateful screens have no DOM tests (doc 70 nit); a red test would block the suite.

**F-2. A held manual add leaves an invisible consent record (known: doc 70 item 1, decision CR-1; still open at this commit).** Reproduced with the flag off: `POST /api/subscribers/manual` returns 409 `commit_unavailable`, but a `manual_one` batch in `ready` with the attestation stays; `GET /api/imports` lists nothing, no job will ever commit it. Fix is decided (roll the whole add back). Doc 70 item 2 (attestation survives `review_changed`) I did not re-verify.

### Minor

**F-3. Group tick target is small on mobile.** The label is 77x25 px and the checkbox 13 px; the `li` is 44 px but only the label is tappable. Doc 21 asks 44x44 for row actions and chips. Exclude/restore, search and the import button all meet it.

**F-4. A transient blob read error kills the batch.** `service.ts:245` treats any `blobStore.get` error as terminal `blob_missing`. With the S3 store a transient error would fail a good upload for good instead of retrying. (I met this in the browser pass only because a stray second server shared the dev database and its own in-memory blob store claimed the parse jobs; not a product defect, but it shows the catch is too wide.)

### Info

- PRD row 1 "CSV-injection-safe export": `lib/csvExport.ts` exists and is unit-tested against `=cmd|...`, but no route or screen calls it (progress.md says so). Nothing exports yet, so nothing is unsafe; the criterion is met for the library only.
- Environment: a server (pid 22517 chain, started 20:41, not mine) is still running against the shared dev database `swenlly`. Any second server on that database steals its jobs. I used a throwaway database `swenlly_qa69` (dropped) and stopped only my own process.

## Row 1 acceptance criteria

| Criterion | Status |
|---|---|
| Upload with type/size limits, safe parse (CSV, XLSX) | Met (suites, real XLSX and CSV in browser) |
| Normalise / validate, column mapping, review table | Met |
| Permission tick + consent basis at `ready`, stale digest refused, `verbal` refused | Met (e2e and suites) |
| Commit behind `IMPORT_COMMIT_ENABLED` | Met; with the flag off the manual add leaves debris (F-2) |
| PENDING + waved `import_invite` (grace, first wave, 24 h hold) | Met (section 1) |
| Replies: no clarification mail, "לא ביקשתי", "הסר" zero mail, "כן" confirms | Met |
| Suppression of unsubscribed/bounced/complained; never re-invited | Met (suites; halt rule trips at threshold) |
| Audit | Met (suites assert `import.*` rows) |
| CSV-injection-safe export | Library only, no caller (Info) |
| Groups schema + import-time group assignment, group tick | Met |
| Manual add as a one-row import, same flag | Met on the happy path; held path not met (F-2) |
| Review controls usable on mobile | Met except F-1 (stale sample) and F-3 (small tick target) |

## Not verified

A real Hebrew Excel / Windows-1255 export from a real machine (my cp1255 and xlsx files come from Python and LibreOffice); a real mail provider; the day-7 and day-23 sweeps in a browser; desktop width (only 390px this pass); doc 70 items 2 to 6 beyond what the suites already cover. Gates observed failing on purpose: the stale-sample check (compared DOM against the API), the flag-off path (F-2 repro), and the halt threshold (1 bounce stays `committed`, 2 halts).
