# 44: FT-2 handoff (for a new session)

**Branch:** `claude/inspiring-cerf-32488n`. Push only there. Never open a PR unless the founder asks.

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
  - Not built yet:
    - the registry-driven canary sweep over every tool, and the audit/log-capture scan;
    - a tool-fixture arch test;
    - a full-conversation test through the real route;
    - the conversation retention sweep job (the config exists, nothing deletes);
    - the `last_mode` setup field;
  - Built after that (branch ft2-b-config): the SDK env-var tripwire (`test/arch/openaiSdkEnv.test.ts`) and the AS-03 hostile-env test; boot-refusal tests (fake on a live deployment, `OPENAI_CUSTOM_HEADERS`, `OPENAI_ADMIN_KEY`, key set); `deploy-env` assistant tests; `guardFetch` refuses a query string or fragment; provider-id key rotation (conversations keep their recorded key id, boot refuses a key set that drops one still in use, `domain/assistant/keyring.ts`).
  - Design gaps are listed in doc 20 §13. They include:
    - the new `v_assistant_setup_facts` view and `assistant_platform_spend` table;
    - placeholder plan caps;
    - the lint re-implemented instead of imported from `compose.ts`.
- **Next:**
  1. Finish the "Not built" items above.
  2. Run the Phase 4 gates: code review, QA, AppSec, and trust-safety on the canary.
  3. Phase 5 (assistant UX), Phase 6 (eval and red team), Phase 7 (docs).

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
