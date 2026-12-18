# 81 — AppSec gate: FT-2 Phase 4 assistant core (branch claude/nifty-bardeen-98hkdt, HEAD 457e42b)

**Verdict: GO with 3 should-fix items (M1–M3). No Critical or High findings.** The boundary that matters held up under review. It is enforced by the database role, not by prompts or route tags. No path was found to another tenant's data, an address column, or an owner-commit write.

**Method:** static review of the code and SQL, against doc 20 §6 and §8. The exploit scenarios below were not run against a live server, and the test suites were not run by this reviewer. The DELETE-reset in M1 is a code-reading conclusion and needs a probe.

## What held up
- **Role boundary.** `swenlly_assistant` is `NOSUPERUSER NOBYPASSRLS` and a member of no role (`db/roles/roles.sql:52`). It gets `REVOKE ALL` before an allow-list of column grants (`rls.sql:511-513`). It has no address column, no `body_html`, no `sent_to`, no DELETE anywhere, no EXECUTE on the purge function, and no SELECT on `audit_log`. Views are `security_invoker`. `statement_timeout` is 5s.
- **Tenant isolation.** Every assistant-table policy is `tenant_id = app_current_tenant()`. `withAssistant` validates both ids as UUIDs and sets the GUC with a bind parameter (`pool.ts:164-176`). Every route query filters by the principal's tenant. Foreign ids give 404.
- **Provenance triggers** pin `ai_assisted`, `created_by_actor`, `requested_by`, `verified_address_id` and `name_origin` (`0342:80-125`). Update policies limit the assistant to unlocked, plain-text drafts and unsaved assistant templates. `content_version` bumps and the acknowledgement reset on content change (0323/0328).
- **Jobs and kill switches.** The only job the role can insert is `send_owner_test` with a one-key payload. `assistant_disabled_at` is guarded against both roles. Controls are re-checked before every model call.
- **OpenAI adapter.** Explicit client options only. `OPENAI_CUSTOM_HEADERS` and `OPENAI_ADMIN_KEY` refuse boot. `guardFetch` allows only a POST whose URL equals `{base}/responses` with a string body, plus the key allow-list, `store:false` and function-only tools. Errors map to a closed code set. The base URL is an exact-hostname allow-list over https.
- **Tools.** Strict zod input and result schemas; a failed result is `result_rejected` and never reaches the model; write tools are checked against `WRITE_COLUMNS`.
- **Retention DELETE** is a `SECURITY INVOKER` function run as the app role inside `withTenant`; the usage ledger is kept deliberately and live turns are skipped.

## Medium

### M1. DELETE /api/assistant/conversation resets the turns-per-hour limit and the one-running-turn rule
**Where:** `assistant.ts:104-110`; `service.ts` (rate count); `0341:70-72` (cascade). The turns-per-hour count reads `assistant_turns`, which cascades from the conversation, and DELETE has no throttle.
**Exploit:** a loop of POST message, DELETE conversation, POST message never reaches the 30/hour count, and each POST starts a fresh conversation while the previous model call is still in flight and billed. The result is N concurrent model calls per tenant, bounded only by the cost cap, and the "overshoot is at most one call" comment in `cost.ts` no longer holds.
**Fix:** count turns from a table that survives the delete; refuse DELETE (409) while a turn is running, or cancel it first; consider a rate limit on DELETE and POST.

### M2. Failed, aborted and retried model calls are not metered
**Where:** `gateway.ts:call` (`record` runs only after a successful respond); `llm.ts` (`maxRetries: 2`).
A call that times out, is cancelled or fails after generation started still bills the platform, up to `max_output_tokens`. POST then cancel, repeated, is unmetered, and the SDK's retries may each bill.
**Fix:** on a thrown call write a pessimistic usage row with `outcome` = the error code; count retries or own them in the loop; cap cancels per hour.

### M3. POST /api/assistant/messages has no per-route body limit, and the length check allocates the whole string
**Where:** `assistant.ts:34-37`; `service.ts` (`[...text].length`); `server.ts:75` (30 MB global cap).
A 30M-character string passes the type check and is then spread into an array; a few parallel requests could exhaust memory (estimated, not measured).
**Fix:** `bodyLimit` of about 16 KB on the route; check `text.length` before spreading; count with a bounded loop.

## Low
- **L1. Redirects.** `guardFetch.ts:30` lets the SDK follow redirects. The key is not leaked cross-origin, but a 3xx would send the guarded body to an unchecked URL. Fix: `redirect: 'error'`.
- **L2. Boot refusal blocks emergency key revocation.** Dropping a compromised provider-id key refuses boot while active conversations record it. Fix: a runbook step or operator script that archives those conversations first.
- **L3. Silent fallback to the fixed "fake" key** in `gateway.ts providerIds` when no key resolves. Unreachable in a live config today; make it throw for `openai`.
- **L4. Turn poll and cancel are tenant-scoped, not user-scoped.** The poll is not owner-only; cancel filters by tenant only. Unexploitable today (random ids, no `member` role creatable). Fix: join on `user_id`, `requireOwner` on the poll.
- **L5. `OPENAI_BASE_URL` allow-list skipped under `NODE_ENV=test`.** Safe, because test refuses every live provider; keep the arch test.
- **L6. Compromised-loop blast radius.** The assistant role can UPDATE `assistant_usage`, the global spend row and the turn cap columns. Consider insert-only for the ledger.
- **L7. Logger redaction depth.** Add `OPENAI_API_KEY` and `*.*.*.apiKey`.

## Not verified
A live OpenAI call and real redirect behaviour; Postgres behaviour of the grants beyond reading the SQL; two simultaneous first POSTs for a new user; actual memory use for M3; the test suites.

## Must-fix before ship
Nothing blocks. M1 and M2 should be fixed before the assistant is enabled for real tenants with a paid provider, because together they defeat the cost control. M3 is small and goes with them.
