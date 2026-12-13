# 72 — AppSec gate: FT-2 Phase 2 backend (bb09da6^..014d5b5)

**Verdict: GO, with 3 should-fix items.** No Critical or High findings.

**What was run:** 143 existing tests (arch/review, FT2.*, AC-D2.*) on a throwaway cluster, plus a probe against the real routes:
- 9 concurrent test sends returned 5×200 and 4×429.
- A verified address belonging to another tenant returned 409.
- A draft belonging to another tenant returned 404.
- The membership version bumps on bulk insert and on a delete cascade. It does not bump on unsubscribe, which is the safe direction.

**Not verified:** a live member-role session (nothing creates members yet).

## Medium
1. **Membership can change after a broadcast is scheduled.** The send digest binds `membership_version` only at schedule time (`groups/service.ts:286`, `broadcast/compose.ts:~440`), but materialisation later reads live membership. Confirmed by the probe: after scheduling, a membership change returned 200, so the recipients differ from the reviewed audience. The billing reservation (`entitlements.ts:82`) is also undersized.
2. **Broadcast routes are not owner-only.** `dashboard.ts:465` (acknowledge-warnings), `:491` (schedule), and POST/PATCH `/api/broadcasts` (`:398`, `:419`) lack `requireOwner`.
3. **Template save skips the content check.** `templates/service.ts:203` (`saveTemplate`) does not re-run `checkContent` before it sets `owner_saved_at`, so a Phase 4 assistant row could carry opt-out, label or sender-identity text, or a lint-blocking finding.

## Low
4. `GET /api/test-sends/addresses` (`testSends.ts:23`) has no `requireOwner`. This is a consistency gap only.
5. The template lint uses regexes, so zero-width characters or alternate spellings slip past it. Impact is cosmetic, because the real footer is always appended.
6. The `*.refused` audit paths are not throttled.

## Confirmed clean
- **Isolation:** checked under RLS, with composite foreign keys.
- **Digests:** every `review` route recomputes the digest under `FOR UPDATE`. The arch test enforces this.
- **Send-time re-check:** it runs first, before any side effect, at the only entrance and on every retry.
- **`users.status` grant:** column-only, and the policy still applies.
- **Test-send recipients:** only the owner's login address or a verified owner address, both re-resolved inside the job.
  - Body keys that name an address are refused.
  - The caps are taken under an advisory lock, on the injected clock.
  - CR/LF is stripped from headers.
- **INV-AI-2:** the audit log holds only counts, ids and codes, and the new code has no logger calls.
