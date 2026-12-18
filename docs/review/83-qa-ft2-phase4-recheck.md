# 83 — QA re-check: FT-2 Phase 4 (after fix rounds for gates 79, 80, 81, 82)

**Code:** branch `claude/nifty-bardeen-98hkdt`, HEAD `5903396`. No repository file changed; probes and mutation copies were kept outside the repository and used throwaway databases.

## Verdict: PASS, with three conditions. B-1 is fixed; no blocker remains.
Every finding of report 80 is fixed with a regression test, or explicitly accepted. Open: a test gap (N-1), a cost-cap decision (N-2, decide before real traffic), and doc drift (N-3). None blocks Phase 5 or 6.

## Suites (HEAD)
typecheck clean; unit 1037/1037 (was 901); db 399/399 (364); ac 900/900 (892); web 470 pass, 1 skipped. The assistant files (312 tests) ran 3× with no failure. The E-1 template mismatch did not recur.

## Status of the 80 findings
| ID | Status | Evidence |
|---|---|---|
| B-1 test email never sent | **Fixed** | Migration 0345 sets `requested_by_user_id` from `app.conversation_id` (same tenant only). The worker sends exactly one mail to the owner; the acceptance test drains the worker and asserts it. |
| M-1 watchdog reaps a live turn | **Fixed** | Poller heartbeat; a live loop in a slow call was reaped 0 times over +60 s; a turn with no loop is still reaped at +31 s. Mutation fails 4 tests. |
| M-2 writes after reap/cancel | **Fixed** | Lock conversation, then turn, then check status/cancel/deadline at every step. |
| M-3 concurrent first messages 500 | **Fixed** | 200, 409, 409 in 10/10 trials. |
| M-4 pasted names stored | **Fixed** | Diverted row is `{text:"", diverted:true, removed_lines:N}`; nothing from the paste in any `assistant_*` row or GET. Mutation fails 6 tests. |
| M-5 obfuscated addresses | **Fixed** | at/dot, (at)(dot), [at][dot], AT/DOT, שטרודל/נקודה, `משה@דוגמה`, `＠`, `%40`, `&#64;` detected. Residual L-1. |
| M-6 missing tests | **Fixed** | FT2-AC-5 two-tenant prefix test and the §6.8 byte-prefix test exist and pass (not mutation-checked). |
| m-1 codes | **Fixed** | 409 `turn_in_progress` with the running `turnId` (also for a diverted message and DELETE while running); 400 `message_too_long`. Poll URL unchanged (N-3). |
| m-2 platform flag | **Fixed** | POST 503, paste 503, `/config` `available:false`. |
| m-3 owner scoping | **Fixed** | Member reads/cancels get 403; member `/conversation` is its own (empty). |
| m-4 rejected result persisted | **Fixed** | Savepoint rolled back. |
| m-5 ledger UPDATE grant | **Fixed** | SELECT, INSERT only. |
| m-6 per-field token map | **Fixed** | `tokeniseFields`. |
| m-7 audit rows | **Fixed** | `assistant.owner_switch_set`, `assistant.conversation_cleared`. |
| m-8 `LABEL_KEYS` | **Fixed** | Identifier shape only. |
| m-9 assorted | **Fixed** | `maxLlmCalls` → `internal`; crash → `internal`; retention continues past a failing tenant; diverted exchange refreshes `last_active_at`. |
| m-10 name spoofing | **Fixed** | Bidi and zero-width stripped; invisible-only → `name_required`. |
| m-11 accepted | Unchanged | |

## New behaviour probed (no regression)
409/400 codes; a body over 16 KB gets Fastify's own 413 envelope (cosmetic); pessimistic usage rows for `timeout`, `cancelled`, `provider_unavailable` (one row each, 12,760 in, 25,000 out, 275,520 micro-USD) and none for `rate_limited`, `auth`, `bad_request`, the interlock or a cancel before send; `maxRetries: 0` (one fetch, one ledger row); archive on egress block with the fixed reply, an empty GET and a working next message; result walk and rollback; DELETE 409 while running and the hourly count surviving deletes; kill switches, mode route and `guardFetch` unchanged.

Mutation checks (fix reverted in a scratch copy): poller heartbeat, diverted text, pessimistic ledger and result walk each fail tests. **Changing the adapter's `maxRetries` default from 0 to 2 fails no test (N-1).**

## New findings
- **N-1 (Minor, test gap).** Production does not pass `maxRetries`, so "one attempt is one ledger row" rests on the adapter default alone. Add a test that builds the adapter without `maxRetries`, answers 500, and asserts one fetch.
- **N-2 (product decision before real traffic).** A pessimistic row is at least about $1.0 on `gpt-6.3-astra`; one cancel of a hung call wrote 1,102,144 micro-USD, above the `basic` placeholder cap of 1,000,000/day (F17). A basic-plan owner who cancels once, or hits one 5xx or timeout, outside the setup floor may be blocked until Israel-local midnight. Follows the spec's pessimistic rule; PM and founder to confirm, or charge input only for cancelled/failed calls.
- **N-3 (Minor, doc drift).** Doc 20 §6.2 and §6.11 rule 6 still name `/turns/:id/events` and an AND watchdog predicate; the code and the "As built" bullets differ. Rename the route or record the deferral.
- **L-1 (Low).** Not detected: `moshe @ example . com`, letter-spaced addresses, digits spelled in words. `id`/`call_id` bypass the scan by design.

## Criterion → test map (updated)
AI-0 weak (eval Phase 6); AI-1 good (no per-operation audit-row attempt, FT2-AC-2); AI-2 strong; AI-3 strong, mutation-checked; **AI-4 now proven**; AI-5 good; AI-6 route only (UI Phase 5); AI-7 good (eval Phase 6; N-2 open); FT2-AC-5 present; §6.8 byte prefix present; FT2-AC-6 strong; FT2-AC-7 good; FT2-AC-10 good (N-1); FT2-AC-11 good; §6.11 lifecycle good; retention good; key rotation good (`app.ts` wiring untested, known).

## Not verified
No live model run (reasoning-item replay unobserved); no UI; no eval or red-team corpus; the two M-6 tests and B-1's regression test were not run against pre-fix code.
