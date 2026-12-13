# 74 — Code review: FT-2 Phase 2 (869ec84..3c802c1)

**Verdict: REQUEST-CHANGES.** Items 1 and 2 block. The rest are fixes.

**What was run:** API ft2-pure 17/17 and web ft2 81/81. The DB-backed suites were not run, so the trigger and migration findings come from reading the code only.

## Must fix
1. **A broadcast already sending can pause itself, with no way back.**
   - Where: `audience.ts`, `sendTimeRefusal`. The `audience_unchosen` check is not guarded by `materialized`.
   - How it happens: an older broadcast with no audience starts a multi-day send. If the owner creates a group partway through, the next window pauses the send.
   - Why it is stuck: `paused_reason` is NULL once the broadcast is materialized, so it cannot be resumed.
2. **The membership version can change between review and scheduling (M-1 race).**
   - Where: `scheduleSend` (`compose.ts` ~543) re-reads `scheduled_membership_version` in a fresh subquery. The digest was checked against an earlier snapshot, and the group row is not locked.
   - Effect: the stored baseline can be a version the owner never reviewed. `countSendable` and the reservation are affected the same way.

## Should fix
3. **The paused-resume check is dead code.** `Composer.tsx:181` uses `resumable = pausedReason !== 'owner_inactive'`, but the server sends NULL, mapped to `'unknown'`, for non-resumable pauses. Every pause therefore looks resumable, and resuming fails with a 409.
4. **Autosave is not serialised** (`Composer.tsx:213-240`). Two early saves create two drafts. A modal audience change also sends a second PATCH.
5. **A no-op PATCH resets lint and the acknowledgement**, while the digest stays unchanged.
6. **`sendOwnerTest`: a DB failure after a successful send** is marked failed and retried, so the test mail is sent twice.
7. **Deleting a group races with a draft PATCH**, which returns a 500 (FK 23503) instead of `audience_group_unusable`.
8. **DELETE `/send-lock` returns 409** for a non-reviewable status. The documented contract is an idempotent 200.

## Nits
- Migration 0327 duplicates the trigger body.
- Check the purge role's UPDATE grant on `groups`.

**Missing tests:** items 1, 2, 3, 4 and 6 have no test that pins them.
