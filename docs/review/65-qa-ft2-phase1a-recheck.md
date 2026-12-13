# QA re-gate: FT-2 Phase 1a (fix commits 8db6d74, e187d07, ecf60cb, 5c5d7f0; HEAD 5c5d7f0)

**Reviewer:** QA Engineer · **Date:** 2026-12-13 · **Prior report:** `63-qa-ft2-phase1a.md` (FAIL, narrow)

## Verdict: PASS

The Blocker and all five Majors are closed. Each fix was read, the value traced from producer to the decision that reads it, and the control mutated once to confirm a test goes red. No product code was changed by QA. Two Minor/Info findings are new (below); neither blocks.

## Suites (fresh run on 5c5d7f0, `npm run db:up` first)

| Suite | Result |
|---|---|
| typecheck (api + web) | clean |
| test:unit | 740 / 740 |
| test:db | 295 / 295 |
| test:ac | 712 / 712 (includes QA63 reproductions, now green; AC-S2 race green 8 of 8 isolated reruns) |

## Findings from 63: closed?

| # | Finding | Closed | Trace and mutation |
|---|---|---|---|
| B-1 | Keyring interlock unwired | Yes | `createApp.preflight()` calls `assertKeyringCoversDatabase`; `listen()` calls `preflight()`; `main.ts` calls `listen()` and maps `ConfigError` to exit 78. Reads `contact_attempts` per tenant under RLS (a cross-tenant read would see nothing) plus the block-list function. Mutations: remove the call from `preflight`, and empty the per-tenant loop. Both turn `FT2.gate-fixes` boot test red. Rotation unit tests exist (k1 still found under {k1,k2}; k1 dropped is named). |
| M-1 | Manual add removes first-wave hold | Yes | `commitBatchJob` prior query excludes `manual_one`. Mutation: QA-4 and the gate-fixes M-1 test fail. |
| M-2 | Capacity counted unplaced rows | Yes | `checkCapacity` adds `committing` batches' unplaced `new` rows under an advisory lock. Mutation (drop the unplaced term): QA-6 fails. |
| M-3 | NUL strands batch in `parsing` | Yes | `decodeBytes` rejects NUL; other C0 controls stripped; `parseBatchJob` catch runs `fail('parse_failed')`. Mutation (remove NUL check): unit and QA-1/2 fail. See N-2 for the catch. |
| M-4 | Low-confirmation flag unwired | Yes | Sweep reads `last_invite_due_at` (written per chunk at service.ts:541) and `invites_sent`, raises `import.low_confirmation` once. Mutations on the 20% boundary and the 7-day window both fail the end-to-end test. |
| M-5 | Day-23 reminder | Yes | Sweep sets `ready_reminder_at` once and raises `import.ready_expiring`. Mutations on the 7-day offset and the anomaly kind both fail. |
| m1 | AC-S2 flake | Yes (see below) | |
| m2 | One clock | Yes | Mutation back to `new Date()` fails QA-10. |
| m3, m4, m5, m7 | TTL boundary, headerless column, name+address paste, timeout enforced | Yes | Covered by QA-7/QA-8 (now green) and the worker-termination unit test. |
| m6 | Tombstone at schedule time | Yes | Now written in `sendMail` after the send. Mutation (write it at commit again): halted-batch test fails. |
| m9, m10 | Preview rate limit, definer privileges | Yes | 20/hour on the injected clock, forged-digest add counts too; privilege snapshot test added. |

## Deviations checked

- **IMPORT_INVITE_GRACE_MINUTES=15 (added to every invite delay):** no regression found. It is additive in `inviteDelayMs`, applied once in `commitChunk`, and `retain_until` and `last_invite_due_at` derive from the delayed due time, so the 24 h and 7 day windows stay consistent. All first-wave and QA-4 timing tests pass with it. Side effect: a single manual add now mails its invite about 15 min later. Intended (undo window) but it is a visible product behaviour; UX copy for the manual-add confirmation should say "within about 15 minutes".
- **Live boot requires explicit IMPORT_COMMIT_ENABLED:** correct and fail-closed. Unset on a live deployment (live provider or non-loopback base URL) is a `ConfigError`; production and staging env examples now carry `IMPORT_COMMIT_ENABLED=false`, and the fixtures that boot a live config pin it. Unset with nothing live in `production` resolves to off, with no refusal (acceptable).
- **AC-S2 race test accepts three loser outcomes: correct, not a weakening.** `unknown_token` is a legitimate loser path (the loser's first read happens after the winner consumed the token; dropped, audited, no mail). The invariants that matter are unchanged and still asserted: exactly one `activated`, exactly one loser, one welcome, one granted audit pair, the loser recorded. The `already` bucket cannot be satisfied by a failed winner because exactly one `activated` is also required. I confirmed it still bites: removing the `lost_confirm_race` guard fails the test in about half the runs (the other half the loser never reaches the guard, so that guard's coverage is probabilistic; the invariants are not).

## New findings

- **N-1 (Info). The capacity advisory lock is not exercised by a test.** Two truly concurrent commits (Promise.all) on the QA-6 shape returned 202/409 both with and without the lock, so another serialisation (the batch row lock or commit state) already covers it; the lock is belt and braces. Unproven, not a defect.
- **N-2 (Minor). The "never stuck in parsing" backstop has no independent test.** Removing the `catch -> fail('parse_failed')` leaves every test green, because QA-1/2 are now stopped earlier by the NUL rejection. A future throw from another source in the insert phase would strand a batch again with nothing noticing. Add a test that forces a throw in the insert phase (inject a failing blob read or insert) and asserts a terminal `failed`.
- Test-run note: concurrent mutation runs must not share the working tree with a suite run; the first full-suite attempt was started in the background and I waited for it to finish before any mutation.

## Not verified

XLSX (Phase 1b), the web UI, a real provider, and the production default of the flag under a real deploy. Day-23 and day-7 sweeps are proven on the injected clock only.
