# 80 — QA: FT-2 Phase 4 (assistant core)

**Code:** branch `claude/nifty-bardeen-98hkdt`, HEAD `f02e2f5` (application code as at `457e42b`). No repository file was changed; repro scripts were kept outside the repository.
**Spec:** doc 42 §5 (AI-0..AI-7), doc 41 FT2-AC-1..11, doc 20 §6–§8 and §13, doc 43 Phase 4.

## Verdict: FAIL until B-1 is fixed; M-1 to M-3 should be fixed with it.
The isolation core is sound: no route to recipient data at the model, no tool acting outside its tenant, no assistant commit. The weaknesses are lifecycle correctness, PII-gate coverage and test gaps.

## Suites
typecheck clean; unit 901/901; db 364/364; ac 892/892; web 470 pass, 1 skipped. The assistant DB and acceptance files (64 tests) ran 6×: 63 stable, and one environmental failure (E-1).

**E-1 (environment).** The shared `swenlly_test_template` was rebuilt by a parallel fix session whose `rls.sql` already drops the assistant's UPDATE on `assistant_usage` (AppSec 81 L6), so the privilege-snapshot test fails against HEAD's snapshot. Not a defect at HEAD; rebuild the template from one tree before a gate run.

## Criterion → test map
| Criterion | Proven by | Strength |
|---|---|---|
| AI-0 no message asks for recipient data | prompt unit tests | Weak (eval is Phase 6) |
| AI-1 assistant refused on owner-commit actions | `arch/assistantBoundary` (tags, owner-commit table, import closure, privilege snapshot, negative controls); 6 role-refusal statements | Good for the boundary; no per-operation attempt with an audit row (FT2-AC-2) |
| AI-2 canary | `assistant-canary-sweep`, `FT2.assistant-conversation`, `assistantGateway` | Strong for tools, wire and rows; chat-pasted names (M-4) and obfuscated addresses (M-5) untested |
| AI-3 result allow-list, fail closed | strict zod results; sweep success rows; three `result_rejected` end the turn | Strong; latent flaw m-4 |
| AI-4 only mail is to the owner's verified address | job queued, `sent_at` null; no test runs the job | **Fails in practice (B-1)** |
| AI-5 contacts reach the list only by the owner's click | `assertNeverCommitted` per turn; Phase 1 import suites; role snapshot | Good |
| AI-6 assistant first, manual ⇄ AI | `PATCH /api/setup/mode` probed; UI is Phase 5 | Route only |
| AI-7 eval, test email < 10 min, kill switch, cost cap | switch and cap tested | **Test email fails (B-1)**; eval Phase 6 |
| FT2-AC-5 cross-tenant cache isolation | none | **Missing (M-6)** |
| Append-only history, call n a byte prefix of call n+1 | none | **Missing (M-6)** |
| FT2-AC-6 no name or address to the provider | sweep, gateway | Good for addresses and phones |
| FT2-AC-7 footer, label, sender not alterable | tool surface; `cleanSubject`; lint authoritative (forged footer, label, link probed) | Good |
| FT2-AC-10 cost cap | `assistant-turns` | Good |
| FT2-AC-11 kill switches | `assistant-turns` controls | Good in the loop; POST and `/config` ignore the platform flag (m-2) |
| §6.11 lifecycle | `assistant-turns`, `FT2.assistant-conversation` | Partial (M-1, M-2, m-1) |
| Retention | `assistant-retention`, retention job test; boundary re-probed | Good |
| Key rotation | `assistant-key-rotation`, `assistantConfigBoot` | Good; `app.ts` wiring untested (known) |

## Blocker
**B-1. The assistant's test email is never sent, and the owner is told it was.** `0342_assistant_controls_views.sql:115-121` (the `test_sends_assistant_insert` trigger forces `requested_by_user_id` and `verified_address_id` to NULL); `testsend/service.ts:88-92` (`resolveTestRecipient` returns null with no user and no verified address); `jobs/handlers/sendOwnerTest.ts` (settles the send as failed `address_not_verified`); `tools/registry.ts` `sendTestToOwner`. Repro: owner with a configured sender, fake model calls `send_test_to_owner {source:'neutral', id:null}`, then drain the worker. Expected one mail to the owner; actual: turn `completed` with `test_queued`, row failed `address_not_verified`, zero mails. The owner's own `POST /api/test-sends` works. Tests stopped at "queued". **Fix direction:** the job resolves the owner's own verified login address for `requested_by='assistant'` rows; a test drains the worker and asserts the mail.

## Major
- **M-1. The watchdog reaps a live turn.** `service.ts:133` uses `deadline + grace < now OR heartbeat + grace < now`; doc 20 §6.11 rule 6 requires AND with a row lock. Repro: begin a turn, advance 31 s, reap → reaped (expected 0). Same as code review 79 M1.
- **M-2. A loop resuming after a reap or cancel still writes rows and runs tools.** `loop.ts` after `gateway.call`; doc 20 rule 5 requires a status check at every step. Repro: reap during a gated model call, then release a `create_group` call → group created, `group_created` event after the `error` event. "Cancel between two tool calls" is not implemented. Same family as 79 M2.
- **M-3. Concurrent first messages return a 500.** `service.ts activeConversation`: `FOR UPDATE` on an absent row locks nothing; the unique index raises a raw `23505`. Three concurrent first POSTs gave 200, 500, 500 in 10/10 trials. Expected one 200 and 409s.
- **M-4. Pasted recipient names are stored in `assistant_messages`** and returned by `GET /conversation` (`service.ts redact`). Doc 20 §6.3 removes the whole line. The model never sees it. Same as T&S 82 H-3.
- **M-5. The PII gate misses obfuscated addresses that doc 20 §6.3 lists** (`at/dot`, `שטרודל/נקודה`, spaced `@`). Same as T&S 82 H-1.
- **M-6. Two designed tests do not exist:** the two-tenant cache-prefix isolation test (FT2-AC-5, §6.10) and the call-n-is-a-byte-prefix-of-call-n+1 test (§6.8).

## Minor
- **m-1.** A second POST during a turn returns `409 overloaded` without `turnId`; doc 20 wants `turn_in_progress` with the running `turnId`. Empty/over-long messages return `413 context_too_long`; doc 20 says `400 message_too_long`. Poll URL is `/turns/:id`, not `/turns/:id/events`.
- **m-2.** The platform kill switch is not checked at POST or `/config` (`/config` says `available:true`; a pasted address still stages an import). The loop does stop all model calls.
- **m-3.** `GET /api/assistant/turns/:id` and `/config` do not `requireOwner` (79 m7, 81 L4).
- **m-4.** Latent: a write tool whose result fails its allow-list still persists the write (savepoint released, not rolled back); effects are dropped, so the notice says nothing was done.
- **m-5.** The assistant can UPDATE `assistant_usage` (81 L6).
- **m-6.** `piiTokens`: the same value twice gets two tokens; subject and body use separate maps (doc 20 §6.3.1, N16; 82 L-2).
- **m-7.** No audit row for `PATCH /api/settings/assistant` or `DELETE /api/assistant/conversation`.
- **m-8.** `LABEL_KEYS` skips short strings under several keys; defence in depth only, since `scrubItem` redacts model output.
- **m-9.** Exceeding `maxLlmCalls` is reported as `context_too_long`; a crash inside `runTurn` leaves the turn `running` until reaped; the retention sweep stops at the first failing tenant (79 m1); a diverted-only exchange does not refresh `last_active_at`.
- **m-10.** Group names accept U+202E and zero-width characters (owner-visible display spoofing).
- **m-11.** Known and accepted: every `incomplete` → `refused`; every 5xx → `provider_unavailable`; no §7 "guard removed plus buggy tool" variant; stale 0341 comment; `app.ts` key preflight untested.

## Verified working
All 15 tools' validation (foreign ids, malformed args, reserved and over-long names, stale versions, locked drafts, token lookalikes, contact details in text, test-send rate limit, forged label/footer/link caught by lint); cost windows at Israel-local midnight, month and year rolls, DST days; retention boundaries; the kill switches in the loop; the setup mode route; `guardFetch` exact URL and parameter refusals; capability tags; 409 for a second POST once a conversation exists; no commit from any model-called path.

## Not verified
No live model run (reasoning-item replay still unobserved); no UI (Phase 5); no eval or red-team corpus (Phase 6); no mutation testing. Each of B-1, M-1, M-2 and M-3 needs a regression test that fails on today's code.
