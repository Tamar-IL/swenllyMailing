# 44: FT-2 handoff (for a new session)

**Branch:** `claude/nifty-bardeen-98hkdt` (continues `claude/inspiring-cerf-32488n`). Push only to the branch your session names. Never open a PR unless the founder asks.

## Where things stand (2026-12-18)
- **Phase 1, import:** done. Gates 63–71 passed.
- **Phase 2, groups, templates and test send:** done. Gates 72–78 passed.
- **Phase 3, setup checklist and manual setup:** done. Gates 76–78 passed.
- **Phase 4, assistant core:** built and pushed (bb03512, 59860ca). Its gates have not run yet.
  - Built:
    - the prompt layer (`apps/api/src/domain/assistant/prompt/`, doc `25`);
    - migrations 0340–0342 and the `swenlly_assistant` role;
    - the gateway, the `adapters/openai` adapter with `guardFetch`, and the fake provider;
    - the PII gate and egress guard, and the 15 tools with the turn loop;
    - kill switches, the cost ledger, and six chat routes plus `PATCH /api/settings/assistant`;
    - a `capability` tag on every route.
  - Suites: unit 866, db 335, ac 861, web 470, typecheck clean.
  - The AI-2 canary passes, retry path included. Its negative controls were seen to fail.
  - Live smoke (2 calls, no tenant data):
    - all 15 strict schemas were accepted, and `store:false` was confirmed;
    - the cache-write path was fixed;
    - the reasoning-item replay (`encrypted_content`) is still unverified;
    - plain Node needs `NODE_USE_ENV_PROXY=1` and the CA bundle.
  - Finished on 2026-12-18 (`claude/nifty-bardeen-98hkdt`). Suites: unit 901, db 364, ac 892, web 470, typecheck clean. The assistant DB files passed 5 repeat runs.
    - **A flaky `egress_blocked` was a real bug.** A random UUID in a tool result read as a 9-digit identity number. The fix is a closed field-path rule in `egressGuard.ts` (doc 20 §6.6); the detector is unchanged.
    - The registry-driven canary sweep (`test/integration/assistant-canary-sweep.test.ts`), with the shared fixture table and its arch test. It scans the wire, the `assistant_*`, usage and audit rows, jobs and logs.
    - The full conversation through the six chat routes plus the owner import routes (`test/acceptance/FT2.assistant-conversation.test.ts`).
    - The conversation retention sweep (0343, job `purge_assistant_conversations`; it skips a conversation only while a turn is running and inside its deadline) and `last_mode` (0344 `setup_preferences`, `PATCH /api/setup/mode`).
    - The SDK env-var tripwire, the AS-03 hostile-env test, boot-refusal tests and the `deploy-env` assistant tests.
    - `guardFetch` now refuses a query string or fragment. It had let them through.
    - Provider-id key rotation. The loop had never passed the recorded key id; it does now. `domain/assistant/keyring.ts` refuses the boot if a key still in use is dropped.
    - The loop ends a `refusal` or `incomplete` response as `refused`, and stores and runs nothing from it. `create_draft` and `save_template` return `not_found` for a foreign template id.
  - Known gaps, still open:
    - `incomplete_details.reason` is not on the port, so every incomplete response maps to `refused`. Doc 20 splits these by reason.
    - The adapter maps every 5xx to `provider_unavailable`. Doc 20 maps 503 to `overloaded`.
    - The doc 20 §7 "guard removed plus a buggy tool" negative-control variant is not built. Mutation and planted-canary checks cover its intent.
    - The `app.ts` preflight wiring of the key boot check has no test.
    - There is no web UI for the setup mode.
    - The `0341` comment "any difference archives it" is stale for the key id.
  - Design gaps are listed in doc 20 §13. They include:
    - the new `v_assistant_setup_facts` view and `assistant_platform_spend` table;
    - placeholder plan caps;
    - the lint re-implemented instead of imported from `compose.ts`.
- **Next:**
  1. Run the Phase 4 gates: code review, QA, AppSec, and trust-safety on the canary.
  2. Phase 5 (assistant UX), Phase 6 (eval and red team), Phase 7 (docs).

## Read first
1. `CLAUDE.md`: the org protocol.
2. `docs/product/42-ft2-assistant-v2-prd.md`: the PRD.
3. `docs/product/43-ft2-build-plan.md`: the build plan.
4. `docs/design/20-ft2-architecture.md`, `21` (UX), `23` (visual), `25` (prompt).
5. `docs/design/24-ft2-orchestrator-decisions.md`: every decision. Founder decisions are marked F-A … F-H.
6. `docs/lessons.md`. `docs/review/` holds the gate reports.

## Key founder decisions
- **LLM provider:** OpenAI (F-E), in the US region, with no ZDR (F-G). The model is `gpt-6.3-astra`.
- **No customers yet (F-H).**
- **`CLAUDE.md`:** no new rules (F-F).
- **Security requirement:** recipient data never reaches the LLM (INV-AI-2). The assistant prepares; only the owner commits (INV-AI-1).

## Environment
- The OpenAI key is saved as a network secret on the account's Default environment, for `api.openai.com`. The proxy injects it. Code that needs `OPENAI_API_KEY` gets the placeholder `proxy-injected`. Tests stay offline (`PROVIDER_LLM=fake`, `recordingFetch`).
- Agents use throwaway databases and stop whatever they start.

## Waiting on the founder
- A rav-level review of the halachic and content boundaries in doc `25`.
- 20–50 example emails in the Haredi register.
- Per-plan AI cost-cap values (F17).
- Counsel: `import_invite`, the paste consent wording, and OpenAI's DPA.
- A choice between the two deploy setups.
