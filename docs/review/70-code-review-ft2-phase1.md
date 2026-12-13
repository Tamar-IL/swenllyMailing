# 70 — Code review: FT-2 Phase 1 (import)

**Verdict: APPROVE-WITH-FIXES.** Fix items 1 and 2 first, then item 3.

**Tests run:** the API suites import-core, import-xlsx and import-config (61 tests) and the web suite import.test.tsx (67 tests). All green. The DB and acceptance suites were not run.

**One-clock check:** the import code has no SQL `now()`. `audit()` uses `tx.now()`.

## Must fix
1. **A held manual add is a dead end, never wired up.**
   - If `startCommit` refuses (flag off, trial pending, capacity, billing), `manualAdd` (`service.ts:902-906`) leaves a `manual_one` batch in status `ready`.
   - `listOpenBatches` (`:654`) filters these batches out, and no job ever commits them.
   - Meanwhile the UI tells the owner the add is "held". In fact nothing is ever sent, and the consent record sits there until the TTL purge.
   - No test covers this path.
2. **The attestation survives a changed review.** `ImportBatch.tsx:~215` runs `setAttestation((a) => ({ ...a }))`, which changes nothing. After `review_changed` the tick stays on the new counts, so one click submits the changed list.

## Should fix
3. **A stale poll can overwrite an action's response.** `hooks.tsx:111-134` keeps a fixed requestId for each effect, so an older poll can land after a newer action. Overlapping slow polls can also apply out of order.
4. **A duplicate of an excluded row gets invited.** When the owner excludes row 1, a later duplicate of the same address becomes `new` and is invited (`classify.ts:~87`; the test at `FT2.review-controls.test.ts:100` pins this behaviour).
5. **Two limits are check-then-insert with no lock:** the upload brake and `maxStagedPerTenant` (`service.ts:~156-163`). The blob is also written before the commit, so it is orphaned if the transaction rolls back.
6. **An exclusion follows the row number, not the address.** It is keyed by `row_no` and survives a remap or an encoding override, so it can end up applying to a different address.

## Nits
- `classify.ts:~104` has a dead `now` parameter.
- `decode.ts:20` writes invisible characters literally; use `\u` escapes.
- `parseIsolated.ts` maps an XLSX worker crash to `malformed_csv`.
- `columnLetter(27)` returns "BB"; it should be "AB".
- Row numbers skip blank lines, so they don't match the spreadsheet.
- The `MAX_*` caps are defined both in `parseXlsx.ts` and in config.
- `busyRow` tracks only one row at a time.
- The stateful screens have no DOM tests.

## Checked, no issue
- `zipCentral` caps, CRC check and duplicate-name refusal.
- Guarded transitions in the parse job.
- Commit-chunk idempotency.
- The purge sweep uses the injected clock.
- Migrations 0318–0320 are additive.
