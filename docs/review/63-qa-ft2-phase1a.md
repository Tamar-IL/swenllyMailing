# QA: FT-2 Phase 1a, import backend (commits 08a6a8e..91ed097)

**Reviewer:** QA Engineer · **Date:** 2026-12-13 · **Branch:** `claude/inspiring-cerf-32488n` (HEAD `91ed097` plus the QA test commit)
**Spec:** docs 24 (binding), 20 (Phase 1a), 21 §5/§7, 62 (named tests), 42, PRD AC-S1..S6/AC-B1/AC-D2.

## Verdict: FAIL (narrow). One Blocker, five Majors. Everything else holds.

The pipeline itself is solid: every named test from doc 62 exists and passes, the N1 interlock holds end to end, the breaker is fed from real webhook events, cross-tenant isolation passes (AC-D2), and a double click on commit is safe. The Blocker is a control that is described as fail-closed and is not wired. The Majors are four reproduced defects and one named mitigation that nothing runs. No product code was changed. Re-gate after the fixes below.

## Suites (run on this HEAD, fresh cluster)

| Suite | Result |
|---|---|
| typecheck (api + web) | clean |
| test:unit | 729 / 729 |
| test:db | 290 / 290 |
| test:ac | 686 / 687. The one failure is `AC-S2.confirm-concurrency` (see Minor m1; not touched by 1a) |
| test:web | 211 pass, 1 skipped, 0 fail (212) |
| New: `test/acceptance/QA63.import-phase1a.test.ts` | 12 tests: 3 pass, 9 fail. The 9 failures are the reproductions below. They make `test:ac` red until fixed, on purpose |

Each reproduction was made to fail on the current code and its premise checked (for example QA-4 first with a weak threshold that passed for the wrong reason, then tightened to a 20 h window where the first-import and later-import shapes differ).

## Findings

### Blocker

**B-1 (QA-9). The HMAC keyring interlock is implemented and not wired.** `missingKeyIds()` (lib/contactHmac.ts) and the SQL function `import_hmac_key_ids_in_use()` have no caller anywhere in `src/` or `scripts/`; only a unit test calls `missingKeyIds`. The file header and doc 20 say "a database that references a key id the config no longer has fails closed". It does not. Rotating `CONTACT_HMAC_KEYS` and dropping the old id makes every `contact_attempts` and block-list lookup return "not found", so every previously invited or objecting address classifies `new` and is invited again, with no error. This is the "unverified assumption is a blocker" rule in CLAUDE.md §3.
*Repro:* `node --test --import tsx apps/api/test/acceptance/QA63.import-phase1a.test.ts` (QA-9, a wiring test).
*Fix:* call it at boot in `main.ts` / `app.ts` on the system pool with the injected clock; refuse to start (and make `/readyz` red) if any id is missing. Add a test that boots with a ring missing a used id and sees the refusal (made to fail once). Add unit tests for rotation: write under k1, ring `{k1,k2}` current k2 still finds it, ring `{k2}` refuses.

### Major

**M-1 (QA-4). A manual add before the first real import removes the first-wave hold.** `commitBatchJob` sets `firstImport` from "no other batch with `committed_at`", and a `manual_one` batch counts. After one manual add, a 300-row import had 167 invites due inside 20 h; a true first import has 100, then a 24 h hold (doc 20 §2.7, risk #1 mitigation, advisor numbers).
*Fix:* exclude `source = 'manual_one'` from the `prior` query. Test: QA-4.

**M-2 (QA-6). The plan ceiling is checked against rows that do not exist yet.** `checkCapacity` counts `subscribers`, but the subscribers of a batch that has been committed are created later by the job. Two quick commits (6 + 6 new) on a 10-subscriber plan (hard ceiling 11) both got 202 and 12 subscribers were created. The job never re-checks.
*Fix:* count `committing` batches' unplaced `new` rows in the check (sum of `counts.new` of committing/committed batches minus their placed rows), under a per-tenant lock (`SELECT ... FROM tenants ... FOR UPDATE`) so two commits serialise; or re-check in `commitChunk` and stop at the ceiling. Test: QA-6.

**M-3 (QA-1, QA-2). A NUL character in a cell strands the batch in `parsing` forever.** The scanner only looks at the first 8 KiB, and the paste route skips the scanner. `JSON.stringify` writes `\u0000`, Postgres refuses it in `::jsonb`, the exception escapes `parseBatchJob` after the batch was claimed, and the retry returns early because the status is no longer `uploaded`. The owner sees "parsing" until the 72 h sweep, and the stranded batch counts against the 3-batch cap.
*Fix:* strip or reject `\u0000` in `decodeBytes` (reject whole file as `parse_failed` is stricter), and wrap the insert phase of `parseBatchJob` so any throw runs `fail('parse_failed')`. Tests: QA-1, QA-2.

**M-4. The low-confirmation flag (doc 20 §2.7 table, risk #1 and #8 mitigation) is not wired.** `IMPORT_LOW_CONFIRM_FLAG_PCT` is parsed into config and read nowhere; no job, alert class or test. Doc 20 lists it as a named mitigation, and risk #8 says the closed reply vocabulary is acceptable because this flag catches weak lists. Self-reported by the engineer; confirmed by grep (`lowConfirmFlagPct` appears only in `config.ts`).
*Fix:* a scheduled step: batches `committed`/`halted` whose last invite is 7 days old, `confirmed / invites_sent < 20%`, raise `import.low_confirmation` (operator alert, no halt) once per batch. Test with the injected clock at the 7-day and 20% boundaries. Does not block staging with the flag off; blocks turning `IMPORT_COMMIT_ENABLED` on.

**M-5. Day-23 held-list reminder is not built, and doc 20 §2.8 names its test** ("the reminder fires at expiry minus 7 d under a controlled clock"). Self-reported. Mitigated: the day-30 purge does raise the owner notice (`import.ready_expired`, tested). With the production default `IMPORT_COMMIT_ENABLED=false` every saved list sits in `ready` until it is purged, so this is the path every production owner takes. Rated Major for the flag-off default; not a launch-blocker for staging.
*Fix:* raise `import.ready_expiring` at `ready_expires_at - 7 d`, once per batch, from the same sweep; test it.

### Minor

- **m1. `AC-S2.confirm-concurrency` is flaky** (3 isolated runs: fail, pass, pass; failed once in the full run). The loser sometimes sees `unknown_token` rather than `already_active` depending on whether it reads before or after the winner commits. `confirm.ts` is untouched by 1a, so this predates the branch. Fix the test to accept either loser outcome, or order the race deterministically.
- **m2 (QA-10). One clock:** `inviteSkipReason` compares `suppressions.expires_at` to `new Date()`, not the injected clock. A temporary suppression in force on the injected clock still gets the invite (reproduced; the test clock is in the past relative to the wall clock). No production effect while the two agree, but it is the exact shape CLAUDE.md §3 names. Fix: pass `deps.clock.now()`.
- **m3 (QA-7). TTL boundary disagreement.** At exactly `ready_expires_at`, commit refuses (`<=`) while the sweep keeps the batch (`<`), so for one tick the owner sees a "ready" list that cannot be committed. Make both `<=` (or both `<`).
- **m4 (QA-8). Headerless one-column file:** the first address is read as the header and silently dropped (3 rows in, 2 staged). The headers are shown to the owner, so it is visible, but a row is lost. Detect "header looks like an address" and keep it as data.
- **m5 (QA-8). Paste "name, address"** (the format `pasteToCsv`'s comment promises) splits on the comma, so the name becomes its own `invalid_syntax` row and is not kept: `{new:1, invalid_syntax:1}`. Parse pasted lines as lines, then split name from address.
- **m6. Tombstone is written at schedule time**, so addresses of a halted batch that were never mailed are tombstoned for 24 months and can never be re-imported. Conservative and consistent with "once ever", but an owner who fixes their list after a halt cannot re-invite those people. Product decision; record it in the UX copy for the halt screen.
- **m7. `IMPORT_PARSE_TIMEOUT_MS` is not enforced.** Measured: worst adversarial 5 MB inputs (unterminated quote, quote soup, 5 MB of commas, 2.4M rows, 5M blank lines) all end under 1 s, so the practical risk is low. Remove the key or enforce it in the job.
- **m8. Request-path cost at 50k rows** (measured): mapping 3.0 s, ready 2.0 s, commit 1.8 s inside the HTTP transaction (reclassification each time); commit job 57 s in chunks of 500. Acceptable, but at the default 200 invites/day a 50k import is paced over 250 days, so `import_rows` (addresses) are retained that long. Judgement call for the founder; not a defect.
- **m9. Manual-add and preview have no rate limit and are a one-bit oracle** for the platform-wide block list (`not_invitable` vs `new` for an address the tenant has not suppressed). Neutral class was accepted (R1); a rate limit on `/api/subscribers/manual/preview` is cheap. Also, repeated manual adds with the commit flag off leave unbounded `ready` batches (the staged cap counts only pre-ready states). Read from code, not run. AppSec to confirm.
- **m10. The `SECURITY DEFINER` block-list functions** are granted to the tenant app role: `record_import_objection` lets any code on that pool add a hash to the global list. Accepted deviation; add the privilege-snapshot assertion for these three functions.

## Self-reported deviations: judgement

| Deviation | Verdict |
|---|---|
| 2-event bounce floor | Accept. Doc 20 contradicts itself; the worked example wins. It is looser than the stated rule at 30 sent (1 bounce = 3.3%); doc 20 must be corrected. |
| Invite lint yields only L-10 | Accept; asserted by `importInvite.test.ts`. |
| Invites carry no `subscriber_id` on `outbound_sends` | Accept; proven by the post-purge complaint test (R2). |
| Block list as SECURITY DEFINER | Accept with m10. |
| Enqueue interlock skips system-pool callers | Accept: `sendMailHandler` repeats the check under `withTenant` (code read; the interlock test drives `enqueueMail`, not a system-pool producer, so that half is unproven by a test). |
| Commit-time reclassification in the request transaction | Accept (m8). |
| No unit tests for HMAC rotation/config | Not accepted: see B-1. |

## Verified (pass)

Real-pipeline reply handling for כן / לא ביקשתי / הסר / empty / other / mismatched token (existing) and, new in QA-3, **quarantine release of each class** (released objection suppresses with zero mail and does not touch the platform list; released כן never confirms); concurrent double commit (one 202, one 409, one invite each); rows-API neutrality (R1); digest mismatch 409 with refreshed counts; staged 72 h / held 30 d on the injected clock; tombstone survives the AC-S5 purge; flag off holds the list and refuses commit and manual add; trial refused with operator alert; `verbal` refused; cross-tenant ids 404 (AC-D2); Windows-1255, BOM, UTF-16 decode; adversarial CSV bounded under 1 s.

## Not verified

XLSX (Phase 1b); web UI; billing over-capacity message text; a real provider; concurrency of commit against a simultaneous suppression beyond the recount in `startCommit`; HMAC rotation end to end (blocked by B-1).

## Lessons to append to `docs/lessons.md` (orchestrator)
- FT-2 1a QA | A boot interlock was written, unit-tested and documented as fail-closed, and nothing calls it | the contract test proved the function, not the boot | Every interlock ships with a test that boots without the precondition and sees the refusal, made to fail once.
- FT-2 1a QA | A capacity gate counted rows that a queued job had not created yet | the gate and the writer are in different transactions | A quota is reserved at the decision, not counted at the write.
- FT-2 1a QA | "First import" meant "no earlier committed batch", and a one-row manual add counted | a flag defined by absence of any prior row | Define a pacing rule on the thing it protects (bulk first contact), not on the first row of any kind.
