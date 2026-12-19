# 88 - QA report: FT-2 Phase 6 (cross-phase, Phases 1-5)

Author: qa-engineer. Branch `claude/affectionate-wright-rnfmop`, HEAD f3400fe at start.
Scope: every AI-0..AI-7 criterion (doc 42 section 5) and every FT2-AC-1..11 (doc 41 section 7), plus the
Phase 5 UI and the flows that cross the API/UI line. No product code was changed.

## Verdict: FAIL (conditional)

One MAJOR defect (D-3) makes the headline flow unusable by default: a draft made by the assistant cannot be
scheduled or sent until the owner re-saves its subject. Everything else is PROVEN or has a named gap.
The verdict flips to PASS when D-3 is fixed and the two currently-todo tests are enabled.

## Defects

| Id | Sev | Summary | Where |
|---|---|---|---|
| D-3 | MAJOR | An assistant draft is stored without the `[פרסומת]` label. Lint L-09 then blocks `POST /lint` and `/schedule` (`lint_blocking`) until the owner edits the subject (PATCH runs `applyAdvertisingLabel`). In the composer: "חסימה אחת: חסר הסימון 'פרסומת' בנושא", send disabled, while the preview misleadingly shows `[פרסומת] ...`. | `apps/api/src/domain/assistant/tools/registry.ts` create_draft (~213-221): strips the label via `cleanSubject` and inserts directly instead of going through `createDraft()` / `applyAdvertisingLabel` (`apps/api/src/domain/broadcast/compose.ts:253`). Repro: e2e step S9; todo test in `FT2.ac3-ac4-ai-draft-send-path.test.ts`. |
| D-2 | minor | React duplicate keys `s1`, `s3` after an egress restart: the frozen old log and the new conversation both restart at seq 1, rows are keyed `s${seq}`. React warns children may be duplicated or omitted. Visible duplication was not observed. | `apps/web/src/lib/assistantLog.ts:40`. Repro: e2e "browser problems"; todo test in `apps/web/test/ft2-phase6-qa.pure.test.ts`. |
| D-1 | minor | `get_setup_state` returns `mode: 'assistant'` as a constant, even when the owner is in manual mode. The model can be told the wrong mode. | `registry.ts` getSetupState. Todo test 5 in `FT2.ai6-mode-switch-loses-nothing.test.ts`. |
| D-4 | minor / spec gap | FT2-AC-1 asks for drafts "labelled AI-drafted / editable diff". `ai_assisted` is written by a trigger but never read by the API or UI; no label on broadcast drafts in the composer or list (chips exist only for groups and templates). | API and web broadcast views. |

Spec notes (not defects): the `assistant.capability_refused` audit row of doc 20 section 6.4/6.5 is unbuildable
because no tool can attempt a refused operation; the boundary is proven at the DB instead. Schedule refusals return
HTTP 200 with `{ok:false, reason}`; the web handles it. The route-list test of the bubble excludes the 404 route
while the real browser shows the pill there too (harmless).

## Traceability matrix

Verdict legend: PROVEN, PARTIAL, PENDING (owned by another gate, not QA).

| Criterion | Proving tests | Verdict |
|---|---|---|
| AI-0 no recipient data in model-facing text / fixed UI strings clean | `ft2-assistant-prompt` (fixed replies pass tripwires); new web test over every string of `heAssistant.ts` with a negative control | PARTIAL: golden Hebrew eval pending (eval-engineer) |
| AI-1 assistant cannot commit | NEW `FT2.ai1-capability-boundary` (all 58 owner-commit routes, parity with `ownerCommit.table`, negative controls, grant matrix); `arch/assistantBoundary`; `assistant-turns` role refusals; mutation M1 | PROVEN (audit-row clause unbuildable, see notes) |
| AI-2 no recipient data to the LLM | `assistant-canary-sweep`, `assistantGateway`, `FT2.assistant-conversation`, `FT2.assistant-diverted-privacy`, `assistant-turns`; NEW `FT2.ai2-file-failures-canary`; e2e S2 (zero model calls, no address on page); mutations A, B, E1 | PROVEN |
| AI-3 tool results are allow-listed | `assistant-guardrails-r3` (result_rejected), `FT2.assistant-conversation`, canary sweep; mutation B | PROVEN |
| AI-4 test mail goes only to the owner | `FT2.assistant-conversation` B-1 regression; NEW ai7 tests (neutral and draft); DB trigger tests; mutation E | PROVEN |
| AI-5 import is committed by the owner only | Phase 1 import suites; `assertNeverCommitted`; e2e S2b (owner commit creates PENDING subscribers); `FT2.assistant-conversation` owner commit | PROVEN |
| AI-6 switching modes loses nothing | NEW `FT2.ai6-mode-switch-loses-nothing`; e2e S1, S6, S8 (bubble on every route); `ft2-assistant.dom`; `FT2.setup-mode` | PROVEN (D-1 todo) |
| AI-7 empty account to test email under 10 min; assistant off does not stop the product | NEW `FT2.ai7-empty-account-and-assistant-off` (injected clock, owner-only, three switches, restore); `assistant-turns` cost cap; mutations C, D | PARTIAL: the 90% golden-set eval is pending (eval-engineer); F17 cap values are a founder item |
| FT2-AC-1 draft appears, editable, labelled, nothing sent | `FT2.assistant-conversation`; e2e S9 | PARTIAL: label/diff not built (D-4); D-3 blocks sending |
| FT2-AC-2 capability boundary | as AI-1 | PROVEN |
| FT2-AC-3 owner schedules, 60 s cancel window | NEW `FT2.ac3-ac4-ai-draft-send-path`; mutation M-F (window 0) | PROVEN for the path, with the D-3 caveat |
| FT2-AC-4 provenance and audit | same new file: `ai_assisted` true/false and survives edits; audit row actor_type user with the owner id | PROVEN as recorded; nothing reads or shows it (D-4) |
| FT2-AC-5 stable prefix across tenants | `assistant-lifecycle` "QA M-6 / FT2-AC-5" (two tenants, byte-identical prefix) | PROVEN (not mutated) |
| FT2-AC-6 no canary leak | sweep and gateway | PROVEN |
| FT2-AC-7 lint authoritative | `cleanSubject`, lint tests | PROVEN (D-3 is the side effect) |
| FT2-AC-8 Hebrew quality | none by QA | PENDING eval-engineer |
| FT2-AC-9 agent safety | none by QA | PENDING ai-red-team |
| FT2-AC-10 cost cap | `assistant-turns` tests 8 and 9; mutation D | PROVEN (cap values: founder F17) |
| FT2-AC-11 kill switches | `assistant-turns`; `FT2.assistant-conversation` QA m-2; NEW ai7; mutation C | PROVEN |
| F7 instrumentation | `FT2.setup-milestones` (real routes); e2e S1/S7: `first_session_mode` stays assistant after a switch, `completed_mode` is manual at completion | PROVEN |

## Cross-boundary flows (Phase 5 against the real API)

NEW `FT2.web-client-real-api.test.ts` runs the web's real `lib/api.ts` and `lib/assistantApi.ts` against the real
app (fetch bridged through `inject`) and validates every answer with the web `checkFixture`: config, diverted
paste (only `removedLines`), draft turn, failed turn, 409 adoption via `runningTurnOf`, 400 `message_too_long`
with code-point parity (100 emoji accepted, 101 refused), 429 with `retryAfterOf`, egress restart line equal to
the web constant, setup mode and delete. Real browser (Playwright, API in-process, Vite on :5173), file
`apps/web/test/e2e/ft2-phase6-realstack.e2e.mjs`: S1 to S8 pass, S9 fails by design and demonstrates D-3.

## Tests added

API acceptance (`apps/api/test/acceptance/`): `FT2.ai1-capability-boundary` (6), `FT2.web-client-real-api` (10),
`FT2.ai6-mode-switch-loses-nothing` (5 + 1 todo for D-1), `FT2.ai7-empty-account-and-assistant-off` (5),
`FT2.ac3-ac4-ai-draft-send-path` (3 + 1 todo for D-3), `FT2.ai2-file-failures-canary` (5).
Web: `apps/web/test/ft2-phase6-qa.pure.test.ts` (3 + 1 todo for D-2).
Real-stack e2e harness: `apps/web/test/e2e/ft2-phase6-realstack.e2e.mjs` (9 steps; screenshots and
`results.json` in `docs/review/screens-ft2-phase6/`).
Run: `npx tsx apps/web/test/e2e/ft2-phase6-realstack.e2e.mjs`.
The three todo tests are the regression tests for D-1, D-2, D-3; enable them when fixed.

## Mutations (each temporarily applied, observed red, restored; git diff showed zero product changes)

M1 grant UPDATE(send_locked_at) on broadcasts to the assistant: ai1 red. (An earlier grant of UPDATE(status,
scheduled_at) stayed green because RLS WITH CHECK still blocks: defense in depth, noted.)
M2 HTTP code overloaded mapped wrongly in `assistant.ts`: web-client real-API test red (4).
M-E1 PII gate disabled in `service.ts`: e2e S2 red.
M-E2 web `runningTurnOf` returns null: e2e S4 red.
MUT-A `egressHits` returns []: `assistantGateway` (11) and `FT2.assistant-diverted-privacy` red.
MUT-B `toolOutputHits` check removed: `assistant-guardrails-r3` M-3 (3) red.
MUT-C platform kill switch ignored on POST: "QA m-2" red.
MUT-D cost-cap comparison widened: `assistant-turns` 8 and 9 red.
MUT-E `resolveTestRecipient` returns an attacker address: ai7 (a) 1 and 2 red.
M-F cancel window set to 0 in `compose.ts`: AC-3 window test red.
Not mutated: `FT2.ai2-file-failures-canary` (negative control only), AC-5 prefix test.

## Suite results (at report time)

typecheck clean. Baseline at HEAD before my files: unit 1136, db 404, ac 911, web 600, all green.
With my files: web 604 tests, 603 pass, 0 fail, 1 todo. AC suite: 947 tests, 945 pass, 0 fail, 2 todo (my todos for D-1 and D-3; the count also includes other reviewers' concurrent files).

## Not verified

Live OpenAI behaviour and reasoning-item replay (tests are offline). Golden Hebrew eval at 90% (eval-engineer).
Red team (ai-red-team). Screen reader and real devices. The F-C Haredi-register copy review (founder). The 49 axe
"incomplete" contrast items. Large-import performance. Per-plan cap values (F17). The S8 route list may fall back
to a static list if the routes import fails.
