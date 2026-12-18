# 85 — Code review: FT-2 Phase 4 fix rounds (`a085a01..HEAD`, apps/ and db/)

Branch `claude/nifty-bardeen-98hkdt`. Read-only review. The reviewer ran the assistant integration and `FT2.assistant-*` acceptance suites, the prompt, guardFetch, gateway and piiDetect unit tests, and the arch tests: all pass. In the full unit directory one unrelated timing test (`import-core.test.ts` "EARLY CAP 2.5M rows", 4.3 s) failed under machine load. Not verified: real concurrency beyond the existing tests, `statement_timeout`/`lock_timeout`, pool size relative to concurrent turns, the web client's handling of the new codes (Phase 5).

## Verdict: approve with fixes
The turn-lifecycle locking holds: no deadlock, lost write or revived turn found. No Blocker. M1 and M2 must be fixed before Phase 4 closes.

## Major
**M1. `detectPii` is quadratic on long strings with no whitespace; one owner can stall the API process.** `piiDetect.ts` email regex `/[^\s<>"'(),;:]+@[^\s<>"'(),;]+/g`; also `cuts.some(...)` in `piiTokens.ts cutsOf`. Measured: `detectPii('a'.repeat(60000))` 2.1 s; `tokeniseFields({body:'x'.repeat(60000)})` 4.7 s; `tokeniseFields({body:'⟦ '.repeat(30000)})` 1.5 s; `detectPii('a'.repeat(16000))` 150 ms. A `get_draft` on such a body runs the detector several times (tokenise, `runTool` walk, the loop re-check, the egress walk), blocking the event loop for every tenant. The old regex had the same shape; the rewrite runs it more often. **Fix:** anchor on each `@` and expand both ways (linear), or cap the scanned unbroken run; sorted-pointer mark check in `cutsOf`; a unit test with a time bound.

**M2. The pessimistic ledger charges full output for failures that almost certainly generated nothing** (`gateway.ts MAY_HAVE_BILLED`). `provider_unavailable` (connection refusals, 5xx) and an immediate `cancelled` each write input ≈ request size plus `max_output_tokens`. During an outage every owner re-send adds a full-price row; owners hit their caps and `cost_cap_platform` can trip for every tenant, outlasting the outage. **Fix options:** pessimistic only for `timeout` and a cancel/abort after the response began; input-only for connection errors and early 5xx; or a distinct outcome counted at a discount. Record the decision.

## Minor
- **m1.** `reapStaleTurns` takes `FOR UPDATE` on the conversation on every poll, even when nothing is stale; polls queue behind the loop's tool transaction and hold pool connections. Do a non-locking staleness check first, lock only when needed, re-check after locking.
- **m2.** `assistant-lifecycle.test.ts:144` is titled "(loop, reaper, POST)" but runs three `addMessage` loops; the conversation → turn lock order is not exercised across loop, reaper, cancel and DELETE. Rename, or add a gated interleaving test.
- **m3.** Migration 0345 has no direct assertion that `requested_by_user_id` equals the conversation's user, or that a foreign or missing `conversation_id` gives NULL. The SQL looks correct.
- **m4.** `loop.ts:211-214` re-walks tool output that `runTool` already checked: dead code that also worsens M1. Keep one check.
- **m5.** `runTool(ctx, name, rawArgs, registry = TOOL_REGISTRY)` exposes a test-only parameter on a production function; export an inner `runToolWith` for tests instead.
- **m6.** The pessimistic usage object (`JSON.stringify(params)`) is built before every call; make it lazy.
- **m7.** An owner cancel is charged at full pessimistic cost; state it in the decisions log and the owner copy.
- **m8.** The cancel poller's ticks are not awaited, so a slow database stacks connections; add an in-flight flag.
- **m9.** An egress-archived conversation keeps the offending stored text until retention; consider redacting or purging it early, and check against the retention disclosure.
- **m10.** Phones of 10–12 digits not starting with 0 or `+` pass (`212 555 1234`, `1-212-555-1234`, `44 20 7946 0958`, a bare 12-digit run). Doc 20 §6.3 says "9–10 digits with any separators" and the prompt promises "8 or more digits". Pre-existing. Widen the rule, or correct the claims with the tradeoff stated.
- **m11.** `stripBidi` in `import/decode.ts` now also strips U+2060, U+061C and U+180E, which changes import normalisation with no import test pinning it.

## Nits
`stopped('gone')` returns `'internal'` with no log line; the `why() as AssistantErrorCode | null ?? …` cast should be a narrowed type; `removed_lines` counts every non-blank line (rename to `dropped_lines` or comment); email masking rebuilds the string per match.

## Traced and found correct
Lock order (conversation then turn) across `guard`, `finish`, `addMessage`, `reapStaleTurns`, `beginTurn`, `clearConversation` and the tool step, with no cycle against the poller, `record` and `requestCancel`; the heartbeat via the poller (`lost`/`cancelled` mapping); `runTurn` never throws; finish paths, including one synthetic answer per dangling call and the egress archive with the fixed notice in one transaction; the tool step's single transaction with savepoint rollback; POST concurrency (`ON CONFLICT DO NOTHING`, 409 `turn_in_progress` with `turnId`, hourly count across deletes); the ledger's no-row cases and the insert-only grant; migration 0345; the route changes (`requireOwner`, 16 KB body limit, status mapping, no diverted text in GET, audited DELETE and owner switch); `piiTokens` shared map and `⟦` neutralising, bounded fail-safe; the closed id exemption and position-only audit paths; `safeDisplayName` cut-then-check with the context-row backstop.

## Do the new tests exercise what they claim?
Mostly yes, and all ran green. Exceptions: m2 (title overclaims) and m3 (no trigger-level assertion).

## Suggested order
1. M1, M2. 2. m1, m4, m8. 3. m2, m3. 4. The rest.
