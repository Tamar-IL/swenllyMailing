# 79 — Code review: FT-2 Phase 4 assistant core (branch claude/nifty-bardeen-98hkdt)

**Scope:** `git diff 6619555^..HEAD -- apps/ db/` (bb03512, 59860ca, 470b48e, 7f8183f, df92241, 9e7c7d2). Read in full: `domain/assistant/{egressGuard,gateway,loop,service,history,keyring,retention,controls}.ts`, `tools/registry.ts`, `http/routes/assistant.ts`, the setup service/route/state changes, `adapters/openai/{guardFetch,llm}.ts`, `adapters/fakes/fakeLlm.ts`, migrations 0343/0344, the `rls.sql` and `config.ts` diffs.
**Tests run by the reviewer:** `assistantGateway.test.ts` and `guardFetch.test.ts`, 35/35. Findings are verified by reading unless stated otherwise.

## Verdict: PASS WITH FIXES
Both invariants hold in the code. **INV-AI-2:** the egress guard is a closed-path tripwire; the server-UUID exemption is tight (only `id`/`*_id`, only inside `function_call_output.output` and `function_call.arguments`, exact lowercase UUID, and server-issued for model arguments); model output is scrubbed before persistence; tool results are tokenised and schema-checked; `guardFetch` pins the URL exactly. **INV-AI-1:** the registry has no send, schedule, import, delete or confirm path, and writes are limited to `WRITE_COLUMNS`. The problems are in turn lifecycle and concurrency. M1 and M2 must be fixed before merge or held behind the flag with a tracked issue.

## Blocker
None.

## Major
**M1. The watchdog reaps a healthy turn during any model call longer than about 30 s.** `service.ts:131-133`, `loop.ts:88`. The reaper fails a turn when `heartbeat_at + grace < now` (grace 30 s), but the heartbeat is written only at the top of each iteration, never during the call; a 30–90 s call is legitimate under the 90 s deadline. Every client poll runs the reaper. The loop then keeps writing (usage, assistant item, tool runs, messages) unguarded, so the owner sees "deadline" while a draft appears, and can start a new turn while the zombie loop still writes into the same conversation. **Fix:** heartbeat on an interval with the cancel poller, or reap on `deadline_at + grace` only; guard every loop write (M2); add a test with a slow call longer than the grace.

**M2. Loop writes after the turn has gone terminal are unguarded.** `loop.ts:115`, `:130-136`. Only the turn-row update is conditional on `status='running'`; `assistant_messages` and `assistant_turn_events` writes are not. A cancel, deadline or conversation DELETE between response and writes corrupts history, or (after DELETE) raises an FK error that escapes `runTurn`, leaves the turn `running` until reaped, after tool side effects committed. **Fix:** `SELECT 1 … WHERE id=$1 AND status='running' FOR UPDATE` in the same transaction as each write; route failures to `finish('internal')`.

**M3. A diverted (PII-gated) message ignores a running turn and races the loop on `seq`.** `service.ts:75-101`. The diverted path inserts a `completed` turn, so the one-running-turn index does not stop it; `seq` is `max+1` with no lock, and the loop and reaper never take the conversation lock. Concurrent writes hit `UNIQUE(conversation_id, seq)`: a 500 for the owner, or M2 for the loop. **Fix:** the loop and reaper take the conversation row lock before `addMessage` (or reject a diverted POST while a turn runs); add a concurrent test.

## Minor
- **m1.** `retention.ts:25-30`: one tenant's persistent error aborts the whole sweep every run, so later tenants' chat text outlives the stated retention. Catch per tenant, log, continue, rethrow an aggregate.
- **m2.** `loop.ts:118-139`: a cancel or deadline after the model response still runs the tools. Check `why` before each `runTool`.
- **m3.** `loop.ts:122-126` vs `:130-136`: the tool's effects and its `tool_result` row commit in two transactions; a crash between them makes the reaper report "interrupted" for something that happened. Write them in one transaction.
- **m4.** `service.ts:37-52`: archiving a conversation (model/prompt/project/key change) while a turn runs allows a second concurrent turn for the same owner. Skip archiving while a turn runs, or index per tenant and user.
- **m5.** `gateway.ts:88-92`: failed provider calls are not in the cost ledger (same as AppSec 81 M2).
- **m6.** `routes/assistant.ts:110`: DELETE conversation neither cancels nor waits for a running turn (same family as AppSec 81 M1).
- **m7.** `routes/assistant.ts:58-71`: the turn poll is tenant-scoped, not owner/user-scoped (same as AppSec 81 L4).
- **m8.** `gateway.ts:58-65`: the provider-id fallback can silently use the public "fake" key; make it throw when real keys are configured and none resolves (same as AppSec 81 L3).

## Nits
- Remove dead-code silencers and unused imports: `void ranOk` (`loop.ts:137`), `void windowsAt` (`service.ts:166`), `void checkControls; void uploadWithBlobCleanup` (`routes/assistant.ts:134`), `void TOOL_TIERS` (`registry.ts:372`).
- `gateway.ts:46`: `bad_request` maps to `refused`, which tells the owner the model refused; `internal` is more honest.
- `egressGuard.ts:15,83`: comment that `LABEL_KEYS` is safe because model-written `function_call.name` is redacted by `scrubItem` before persistence.
- `service.ts:128-133`: prefer `make_interval(secs => $4 / 1000.0)` to string concatenation.
- `keyring.ts:20-26`: one transaction per tenant at boot is O(tenants); note it.
- `setup/service.ts withSetupMode`: sequential awaits instead of `Promise.all` on one transaction.
- `0343`: the "no EXECUTE for swenlly_assistant" claim looks true; the privilege snapshot test was not run by the reviewer.

## Checked and correct
Migration 0344 and `setSetupMode`; the retention function (cutoff, live-turn skip, ledger kept, SECURITY INVOKER in `withTenant`); the `fake` key-id refusal plus the archive rule; the `guardFetch` exact URL; the `create_draft`/`save_template` tenant check.

## Tests to add with the fixes
1. A model call longer than the watchdog grace (M1). 2. A diverted POST concurrent with a running turn (M3). 3. A cancel or DELETE between model response and tool execution (M2, m2, m6). 4. The retention sweep with one tenant throwing (m1).
