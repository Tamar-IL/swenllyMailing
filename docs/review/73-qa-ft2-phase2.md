# 73 — QA gate: FT-2 Phase 2 (groups, audience, digests and send lock, templates, test send, resume)

**Verdict: FAIL.** One High defect (reproduced) strands a broadcast that is already sending. Two Medium and several Low defects are also reproduced. The security and consent controls held under every attack I tried.

**Code:** `3c802c1`. Product code was not touched.

**Where it ran:** a clean `git worktree` at `3c802c1` on a throwaway cluster (`/tmp/qa73pg`, port 55473). Other agents were changing the shared checkout while I worked: a Phase 3 working tree appeared and HEAD moved to `28a77aa`, with docs only. So the results below come from the clean worktree. The cluster and worktree were removed afterwards.

## Suites (clean worktree)
| Suite | Result |
|---|---|
| typecheck | clean |
| test:unit | 792 / 792 |
| test:web | 380 pass, 1 skipped (a `dist/` check; needs `web:build`) |
| test:db | 315 / 315 (a first run showed 1 failure on the `swenlly_secrets` schema ACL; cause: I had recreated the template DB by hand without the `db-up.sh` grants; it passed after `db-up.sh`) |
| test:ac | 803 / 803 existing tests pass. The 4 failing are my reproduction tests (see below) |

## Verified end to end (HTTP API + job runner)
| Check | Result |
|---|---|
| Cross-tenant isolation | PASS. Tenant B got 404 or 4xx on 22 routes using A's group, template, test-send and broadcast ids. B could not add A's subscriber to B's group, or point a draft at A's group. Direct SQL as B: no rows, and inserts and updates were refused. |
| AC-S4 for groups | PASS. Every group-broadcast recipient joins to a consent record; there are no orphan rows. |
| Group broadcast materialises exactly the active, consented members | PASS. Group of {active, pending, unsubscribed, hard-bounced-suppressed}; recipients = the one active, unsuppressed member. A non-member and the other tenant's subscribers were not mailed. The review screen's excluded counts matched. An unsubscribe after scheduling is also excluded. |
| Stale digest | PASS. A content edit after review gives 409, a membership change gives 409, a missing digest gives 400, and a stale membership-preview digest gives 409. No job was queued and the broadcast stayed `draft`. |
| `audience_changed` and resume | PASS. A member added after scheduling pauses the broadcast; nobody is mailed; the audit row `send_time / audience_changed` is written. Group edits stay allowed. A paused text edit is refused (409). The old digest on resume is 409; a fresh digest from `GET /review` resumes it and the new member is mailed. |
| Test-send caps | PASS. 9 concurrent requests gave 5×200 and 4×429, and the refused ones queued no job. The hour is a rolling 60 minutes (59 min still capped, 61 min free). The day cap (10) holds, and its midnight is Asia/Jerusalem. |
| Verified owner address only | PASS. A body naming an address is 400. An unverified, foreign-tenant or non-owner-email verification is 409. An address whose verification was revoked after the request but before the job ran was **not** mailed. |
| "הגיע" confirm | PASS. 409 before the mail was sent, 200 after, idempotent (keeps the first timestamp), 404 for another tenant, 409 on a failed test send. |
| Exhausted retries | PASS. The test send went queued, queued, failed, and stayed failed; nothing was sent. |
| Template lint at save | PASS with one Low (L-3). Refused: file block (plain, zero-width and full-width), opt-out phrase, `[פרסומת]` label, sender-identity line, empty body, oversize body, name or subject too long. With no sender line, the save is `template_lint_blocked` (rule L-10, `missing: sender_identification`), and `GET /api/templates` reports `senderIdentificationConfigured: false`. |

Gates shown to fail: with the `audience_changed` comparison removed, `FT2.send-time-recheck` fails 4 tests. With `TEST_SEND_PER_HOUR` set to 6, the cap test fails. Both mutants were reverted. The control for H-1 is below.

## Findings

### High
**H-1. A broadcast already being sent is stranded when the owner creates a group.** (Critic F-1: reproduced, not just read.)
- Repro: `QA73.phase2-repro.test.ts`, "F-1". A tenant with a daily budget of 2 and 5 subscribers schedules a no-audience broadcast; 2 go out and it is `sending`. The owner then creates a group. At the next window the job pauses it with `paused_reason = NULL`, so it cannot be resumed; the other 3 recipients are never mailed.
- Expected: the broadcast finishes. Actual: `paused`, with a null reason.
- Control: the same test without the group creation finishes as `sent`.
- Cause: `sendTimeRefusal` (`domain/broadcast/audience.ts:82`) checks `audience_unchosen` without the `!materialized` guard the group checks have.
- Why it matters: the owner is told "nothing was sent", and the advice to rewrite the broadcast sends a second copy to the people already mailed.

### Medium
**M-1. Deleting a group silently turns its drafts into "everyone".** (Critic S-3: reproduced.)
- Repro: "S-3". A draft addressed to one group; the group is deleted; with no other group left, `audience_kind` is NULL and `POST /schedule` returns 200. It would mail the whole list.
- Cause: `deleteGroup` sets drafts to NULL.
- Expected: refuse the delete, or force a fresh choice.

**M-2. The "not resumable" branch in the UI is dead code.** (Critic S-1: confirmed by reading, not run in a browser.)
- The API gives `pausedReason: null` for `owner_inactive`, but `Composer.tsx:181` and `Broadcasts.tsx:105` test for the string `'owner_inactive'`. Every pause looks resumable, and resume then fails.

**M-3. The send-time check and materialisation run in separate transactions** (Critic S-4; code review 74 #2). Read only; I could not force the interleaving. A membership change between the two would be sent without a pause. Needs a test with two connections.

### Low
- **L-1.** `DELETE /api/broadcasts/:id/send-lock` returns 409 once the broadcast has left draft. The route comment says "idempotent". Closing the modal after a successful schedule hits this. Repro: "review 74 #8".
- **L-2.** A PATCH that changes nothing resets `lint_status` to `unchecked`, while `content_version` stays put. Repro: "review 74 #5".
- **L-3.** The opt-out check misses wording that differs from the footer's, for example `להסרה שלחו מייל ריק`. The saved template then holds a second, non-working opt-out line. The real footer is still appended, so this is cosmetic (AppSec L-5 residue).
- **L-4.** A paused broadcast keeps its billing reservation (Critic S-2). Not tested.
- **L-5.** A PENDING member who confirms after scheduling becomes sendable without a membership-version change. This is the same as the "all" audience and is not a Phase 2 regression. Noted only; not tested.

## Acceptance criteria (build plan row 2, doc 20 §8 row 2, doc 24 P2 and AppSec 72)
| Criterion | Status |
|---|---|
| Cross-tenant group id; isolation | Met |
| AC-B1 / AC-S4 with groups | Met |
| AC-Q1 (reservation sized to the group) | Met by the existing resume re-size test; I did not probe it further |
| ⊆ property: recipients(group) ⊆ recipients(all) | **Not met as written.** The design asks for a property test over random memberships. Only example-based subset checks exist |
| M6: explicit audience once groups exist, empty is not all | Met at schedule and at send time. **Breaks** after a group delete (M-1) and mid-send (H-1) |
| Review digests on every post-review owner commit; send lock | Met. The race in M-3 is unproven |
| B4 concurrency tests (assistant updates, items 1–3, 5) | Deferred to Phase 4 by P2-1. No `B4.review-bound-commits.test.ts` exists, although doc 20 names it |
| Templates: text only, lint at save, locked footer, assistant save re-checks | Met (L-3 aside) |
| Test send: verified owner address only, caps 10/day and 5/hour, "הגיע" | Met |
| P2-4c: exhausted retries end `failed` | Met |
| AppSec 72 M-1 (pause on membership change), M-2 (owner-only), M-3, L-4 to L-6 | Met; M-1 is only as good as H-1 and M-3 allow |

## Not verified
- A member-role (non-owner) session: nothing creates members, so I did not test it. The existing test covers it with direct SQL.
- Code review 74 #6 (a test mail sent twice after a database failure) and #7 (a draft PATCH racing a group delete). The sequential PATCH to a missing group gives 404, which is correct. The race was not tried.
- The browser UI (the web unit and DOM tests pass; no live run). Any real provider.

## Reproduction tests
`/home/user/swenllyMailing/apps/api/test/acceptance/QA73.phase2-repro.test.ts` asserts the correct behaviour, so its 4 tests fail until H-1, M-1, L-1 and L-2 are fixed. They are committed on purpose.
