# 97 - Critic: recheck 3 (N-3 fix, cost test, P7 wiring fixes, runbook section 13)

Critic, branch `claude/affectionate-wright-rnfmop` at `1d38aca`, 2026-12-20. Read-only on product code. I re-ran the 96 repros, added one new probe, made one mutation and restored it with `git checkout -- <file>` (`git status` was clean afterwards), and traced the two wiring values from env to the decision that reads them. I did not re-run `scripts/ci-local.sh`; it passed at the parent of `1d38aca`. Scratch: `/tmp/claude-0/s/185795450218/scratchpad/n2b/` and `/tmp/claude-0/s/185795450218/scratchpad/n3/`, on throwaway databases.

## Verdicts

- **Phase 6: PASS-with-founder-items.** N-3 is closed. Nothing in this round blocks the gate. S-1 below must be closed before `ASSISTANT_ENABLED=true` is set in any environment. It does not block the code gate.
- **Phase 7 docs: PASS-with-founder-items**, with two doc fixes (S-1's runbook half, and n-2). Both are small, and neither misleads an operator into an unsafe action.

## Per-item verdicts

| Item | Verdict | Basis |
|---|---|---|
| **N-3** guard measured the stored body | **CLOSED** | All three 96 repros (`n2b/tok.test.mts`: short emails 6,025, landlines 6,031, marks 6,087 tokenised code points, each from 6,000 stored) now return `draft_not_editable`, and the stored body still has 6,000 code points with the tail kept. Boundary repros (`n2b/bound.test.mts`): 6,001 Hebrew is refused, 6,000 emoji are editable, 6,001 emoji are refused. `isCutBody` is the one predicate: `boundToolOutput` cuts with it, and all four write guards ask it about the tokenised body. The field order matches the read tool in every guard: `{subject, body}` for drafts, `{name, subject, body}` for templates (including `create_draft`'s source). New probe `n3/order.test.mts`: the draft's subject holds 9 landlines, so the body's placeholders are numbered from 10 and the tokenised body is 6,009 code points from 5,999 stored. It is refused, so production is correct. **But see m-1:** no test pins that order. |
| Cost test rewrite (`1681f54`) | **PASS, not weaker** | The original intent: a 5xx is charged the input estimate only, and a timeout is also charged the 25,000-token output cap. The new test asserts the same input on both rows, an output difference of exactly 25,000 (the 5xx's output of 0 is asserted above it), and a cost below the timeout's. Both rows' cost comes from the same pure `costMicros(price, usage)` (`gateway.ts:147`). So in token terms the new test is stronger than `/5`, and it no longer depends on prompt length. The orchestrator recorded a mutation check (5xx charged the full cap). Nit: `assert.equal(r.costMicros, costMicros(price, r.usage))` would also pin how the cost is derived. It is optional. |
| Wiring bug 1: assistant DB login | **CLOSED (value traced)** | `DATABASE_ASSISTANT_URL` → `config.ts:1290` `db.assistantUrl` → `dbConfigFromConfig` (`db/fromConfig.ts`) → `main.ts:39` `createDb` → `pool.ts:101` `assistantPool` → `withAssistant` (`pool.ts:164-170`). No other `createDb` in `src/`. The scripts' `createDb` calls never run the assistant. `withAssistant` throws when the pool is absent and never falls back to the app pool, so a regression fails closed: the column allow-list and RLS role isolation do not depend on this hop. The table-driven unit test catches a dropped `config.db` field. `config.ts:954` already refuses an enabled assistant with no URL, so the second check in `dbConfigFromConfig` can only fire on a config object built by hand. That is harmless. |
| Wiring bug 2: loop log | **CLOSED** | `logger` is now a required field of `createAssistantRuntime`, so leaving it out is a compile error. `app.ts:372` passes the app logger. `loopLog` maps `turn_crashed` and `loop_failed` to `error` and everything else to `warn`. `FT2.assistant-log-wired` goes through the real `createApp`, then `createAssistantRuntime`, then the loop, over the HTTP route, and asserts both the `assistant.call_failed` line and that the probe text is absent. |
| Residual "main.ts with the assistant ON is covered only by boot-check, with the assistant off" | **Not a blocker under section 3, but Serious (S-1): gates enablement** | See S-1. It is not a section 3 blocker because no safety or consent control rests on the untested hop: if the hop is broken, every turn fails closed and is now logged. But the hop has a wider twin that no gate covers: a **wrong or missing password** for `swenlly_assistant`. |
| Runbook section 13 spot-check | **Accurate on the points I checked, with one omission (S-1) and stale line numbers (n-2)** | Checked against code: 13.1 step 3's `UPDATE` matches `loop.ts:142`. The key check is gated on `PROVIDER_LLM=openai` (`app.ts:379`). The 90 s and 30 s timings match `config.ts:593-594`. 13.2's retry runs from 1 s up to a 15 s maximum (`app.ts`). 13.4's switch checks are at `assistant.ts:49-51` and `gateway.ts:119-120`, and its `{"error":"disabled"}` and `owner_off` codes are correct. |

## New findings

### S-1 (Serious, gates `ASSISTANT_ENABLED=true`): no gate ever touches the assistant login
- **The gap.** `/healthz` pings only the app pool (`server.ts:37`, `pool.ts:183`). The boot preflight never opens the assistant pool. `boot-check.sh` runs `main.ts` with the assistant off, and in production mode it cannot turn the assistant on, because `config.ts:949` refuses `PROVIDER_LLM=fake`. So three broken states boot green, report healthy, and fail on every owner turn:
  1. `main.ts` drops the URL again;
  2. the `swenlly_assistant` password does not match;
  3. the role has no password because `first-boot.sh` ran before the URL was in the env file. The runbook itself names this case (line 1527).
- **The operator is misled.** Runbook 13.2, "Wrong database credentials at boot", says to "see which role fails: `swenlly_app` or `swenlly_system`". For the assistant login nothing fails at boot. The only signals are `assistant.turn_crashed` / `loop_failed` log lines after go-live.
- **What closes it:**
  1. **Code (small):** when `config.assistant.enabled`, the boot preflight (`app.ts`, beside `assertProviderIdKeysCoverDatabase`) runs one `db.withAssistant(<nil-uuid tenant>, null, tx => tx.query('SELECT 1'))`.
     - A `28P01` / `28000` failure joins the existing "cannot be reached" path, so health shows 503 `preflight pending` and the warning line names `swenlly_assistant`.
     - A missing pool is a `ConfigError`, exit 78.
  2. **Test 1, the gate seen to fail:** an acceptance test that builds `createApp` with `assistant: true` and a Db whose `assistantUrl` has a wrong password. It asserts that `/healthz` answers 503 and that the log names the role. A second case with a correct URL answers 200.
  3. **Test 2, the `main.ts` hop itself:** a `boot-check.sh` phase that boots the real `main.ts` with
     - `NODE_ENV=development`, `ROLE=web` and a localhost `APP_BASE_URL`, so it is not a live deployment and `PROVIDER_LLM=fake` is allowed;
     - `ASSISTANT_ENABLED=true` and `DATABASE_ASSISTANT_URL` set.
     
     It requires `/healthz` 200, then reboots with a wrong assistant password and requires 503. Because the preflight from step 1 opens the assistant pool, this phase exercises `main.ts`'s `dbConfigFromConfig` line, so it fails if that line regresses.
  4. **Runbook:** 13.2 gets one row for `swenlly_assistant`, and 13.3's go-live steps end with "send one owner message and see a reply" until the preflight lands.

### Minor
- **m-1: the guard's field order is a convention that no test pins.**
  - Mutation: in `update_draft` I changed `cutFor({ subject, body })` to `cutFor({ body, subject })`.
  - `assistant-long-body-n2.test.ts` still passed 13 of 13. My order probe got `update_draft ok` on a body that `get_draft` had cut, so the last 9 code points were lost.
  - Restored with `git checkout`, and `git status` was clean.
  - Fix: one test whose subject (or, for templates, name) holds contacts, so that only the read tool's order puts the body past the bound.
  - Better: derive the guard from the read tool's own projection (a `draftView(row)` / `templateView(row)` shared by `get_*` and the guard), so the order cannot drift.
- **n-1: `history.ts:76-89`.** `isCutBody` and its docblock were inserted between `boundToolOutput`'s docblock and the function, so `boundToolOutput`'s doc now sits on `isCutBody`. Move them.
- **n-2: runbook 13.2's exit-78 table cites `main.ts:65-67`, `72-75` and `78`.** After `64ec770` these are `72`, `76-80` and `83`. The header says "written against `c770617`". Update the numbers or the header.
- **n-3: `PROMPT_VERSION` is still `ft2-4` across a tool-description change.** It is acceptable because the version is unreleased and doc 25 records it. But any ft2-4 eval recording made before `d461fe3` cannot be told apart from one made after. Bump the version on the next re-record, or record a hash of the tool descriptions.

## Waiting on the founder (unchanged)
AI-7 credit or a written waiver; detector strict or Option B (94 section 2); the F-C copy items (95 n-4, the `group_name_taken` toast, the capacity line); the rest of 93's list.

## Lessons (appended to `docs/lessons.md`)
| Caught by | Symptom | Root cause | Rule |
|---|---|---|---|
| Critic (FT-2 P7, `97` S-1) | A wrong, missing or unwired assistant DB login boots green, passes `/healthz` and boot-check, and fails every owner turn | Health and preflight touch only the app pool, and boot-check runs with the optional feature off (and cannot turn it on in production mode) | Every credential the process holds for an enabled feature is opened once by the boot preflight, and boot-check runs once with each optional feature on, seen to fail with a bad credential |
