# 75: Critic, gate on FT-2 Phase 2 (groups, audience, digests and send lock, templates, test send, paused-resume)

**Reviewer:** Critic · **Date:** 2026-12-13 · **Code:** `3c802c1` (diff `869ec84..3c802c1`) · **Inputs:** 42, 43 row 2, design 20/21/24, review 72, lessons (rows 168, 182 and the "implemented is not wired" rows)

## Verdict: PASS-WITH-FIXES (F-1 blocks closing the phase; S-1 to S-5 are fixed before Phase 3 builds on this; Critic re-checks)

The core is well built. The group conjunct in `materialize` only narrows the set and leaves the AC-B1/AC-S4 trigger untouched. The digest binds the membership version. A test send carries no address. Template checks normalise the text before they match, and file blocks are removed with a notice, never dropped silently (P2-2). On a paused broadcast the database freezes the text and allows only the audience to change. Mutants were shown failing. I found nothing that weakens consent: every audience is still ACTIVE, consented and unsuppressed.

The defects sit in the newest layer, the send-time pause and its resume. That layer was built in three rounds (P2-4a, then AppSec M-1, then resume). Each round reasoned about a paused broadcast as one that had not sent anything yet. A broadcast paced over several windows breaks that assumption, and the owner-facing copy repeats it as a promise.

I traced the findings by reading the code. I did not run them: no local cluster was up and this review is read-only. QA and code review run in parallel, so I don't repeat line-level work here.

## Fatal

### F-1. A broadcast already being sent is stranded for good when the owner creates their first group, and the copy then tells them "nothing was sent"
- **Code.** `sendTimeRefusal` (`domain/broadcast/audience.ts`) runs `audience_unchosen` **without** the `!materialized` guard that the group checks have: `if (input.audienceKind === null && await hasChoosableGroups(...)) return 'audience_unchosen'`. The send job calls it at step 0 of **every** run (`sendBroadcast.ts:105`). That includes each pacing continuation (`pauseUntilNextWindow` → `reEnqueue`) and each batch continuation of a broadcast in `sending`.
- **Scenario.** Every broadcast from a tenant with no groups has a NULL audience. A new sender's daily cap spreads a large list across several days. Midway, the owner imports a file with a group column (an owner commit creates owner-saved groups) or creates a group. The next window pauses the broadcast with `audience_unchosen`. Because it is already materialised, `paused_reason` is written as NULL, so the API and the DB CHECK both treat it as **not resumable**. The remaining recipients never get it, and nothing lets the owner continue.
- **What the owner is told.** The list strip shows `reasons.unknown`, "…ולכן לא נשלח כלום", but part of the list was already mailed. It also offers "בדיקה ושליחה מחדש", which dead-ends (see S-1). The `notResumable` text tells the owner "אפשר לכתוב אותו מחדש". An owner who follows that advice sends a **second copy to everyone who already got the first**. In a filtered market that means complaints and reputation damage. `owner_inactive` mid-send is a correct, stricter stop, but it shows the same false "nothing was sent".
- **Why it got through.** Doc 20 §4.1 says the same thing ("nothing is sent"), and its unchosen clause has no materialisation limit either. So the design and the code agree, and both are wrong. `FT2.send-time-recheck` only pauses broadcasts that were never materialised.
- **Fix.**
  1. Run the audience checks only before materialisation. The audience is fixed at that point, as the function's own header says. Keep `owner_inactive` at every run.
  2. Build the pause copy from the report's sent count: "נשלח ל-{sent} מתוך {total}; השאר לא נשלח". Never say "nothing was sent" without checking.
  3. Add a test: a paced NULL-audience broadcast, a group created between windows, and the broadcast completes. Add a second test: a mid-send `owner_inactive` pause whose copy contains the sent count and never says "לא נשלח כלום".

## Serious

### S-1. The UI's rule for "can this pause be resumed?" depends on a value the server can never send
- The job writes `paused_reason = NULL` for `owner_inactive`, and the CHECK in 0327 forbids storing that reason. The web code decides resumability with `pausedReason !== 'owner_inactive'` (`Broadcasts.tsx:105`; `Composer.tsx:181` maps null to `'unknown'`, so `resumable = true`).
- The DOM test `ft2-send.dom.test.tsx:400` mocks `pausedReason: 'owner_inactive'`, which the API cannot produce. As a result `pausedBroadcast.notResumable` and `reasons.owner_inactive` are **dead strings**. Every pause that cannot be resumed instead shows a resume button and an enabled Send button, which then fails at `send-lock` with "לא הצלחנו לנעול את הטיוטה". The `he.ts` comment "The API does not expose WHY…" is also stale.
- **Fix:** the API returns `resumable: boolean` and a display reason (store `owner_inactive` as its own value, or derive it), and the UI branches on those. Build the DOM fixture from the real `GET /review` response shape, not from hand-written JSON.

### S-2. Send-time pauses are silent, and the owner's own routine actions cause them
- Nothing tells the owner when a scheduled send pauses: no mail and no alert. The only signal is a strip on the Broadcasts page. F5 is still open ("can owners reach the dashboard?"), so an owner who works by email only never finds out.
- The triggers are ordinary owner actions:
  - an import into the target group, a manual add or remove, or an erasure cascade causes `audience_changed`. That happens even when the sendable set does not change (an import of PENDING people only) or only narrows (a removal).
  - creating a group or importing with a group column causes `audience_unchosen`.
- No action warns that it will stop a scheduled send.
- A paused row keeps its whole billing reservation (`sendsUsedInPeriod` releases only `sent/cancelled/failed`). An abandoned pause therefore holds quota for the rest of the period.
- **Fix:**
  1. Send the owner a fixed-template notice at pause time (no recipient data).
  2. Warn at the action ("יש דיוור מתוזמן לקבוצה הזו. שינוי יעצור אותו עד שתבדקו שוב").
  3. Consider pausing on additions only. A removal only narrows the audience, so ignoring it is still at least as strict.
  4. Release the reservation when the broadcast pauses, and reserve again at re-schedule (the upsert already does that).

### S-3. Deleting a group silently widens a draft's audience to the whole list
- `deleteGroup` sets every referencing draft to `audience_kind = NULL`. If no other choosable group is left, NULL means "everyone", and schedule accepts it.
- The owner wrote to one group and now has a draft addressed to all. The composer shows no picker (`hasGroups` is false). `he.audience.groupGone` is never rendered: `AudiencePicker` is never passed `'gone'`, which is implemented but not wired. `draftsCleared` is returned and never shown.
- Only the send modal's "כל הנרשמים הפעילים — N" line catches this, and only if the owner reads it. This is the M6 concern again: an audience the owner did not choose.
- **Fix:** refuse to delete a group that drafts still reference, and offer archive instead (as is already done for sent broadcasts). Or keep those drafts in a state that forces a choice. Show `draftsCleared` in the toast.

### S-4. The check and the action are in different transactions
- `sendTimeRefusal`, including the M-1 version compare, commits in one `withTenant` transaction.
- `holdIfStopped` runs next, and `materializeRecipients` runs in a **second** transaction.
- A membership change that commits between them is materialised without a pause. That is exactly the case M-1 exists to stop.
- **Fix:** repeat the version compare inside the transaction that materialises (`SELECT … FOR SHARE` on the group row), and pause from there.

### S-5. Docs 20, 21 and 24 do not match the build (lesson 168, again)
**Doc 20 §4.1:**
- It still specifies `has_body_html`, `broadcast_revisions`, the revert route and its test. That contradicts its own migration table and decision R4 ("not built"). A Phase 4 engineer reading §4.1 would build them.
- The trigger bullet omits the 0327 paused exception (the paused case keeps lint and changes only the audience).
- The send-time bullet carries the F-1 error.
- It specifies a composer "ביטול נעילה" button, which was not built.
- It names `test/acceptance/B4.review-bound-commits.test.ts`, which does not exist.

**Doc 20 §8:** the Phase 2 row says "DB 0322–0325". 0326 and 0327 are missing.

**Docs 21 and 23:** they say nothing about the paused or resumed broadcast: not the list strip, not the read-only reopen, not the six reason strings. The whole owner flow is undocumented `[new copy]`.

**Fix:** propagate the changes, and list in doc 24 which sections each P2 decision changes.

## Minor
- **m-1.** Two template strings say the `[פרסומת]` label is added to "every broadcast": `tmpl.subjectHelp`, and `tmpl.refusal.template_has_label` ("מתווסף אוטומטית לנושא של כל דיוור"). That is true only when `advertisingLabel` is on. Show the help only when the label is on.
- **m-2.** `groups.inUseBody`, "דיוור שכבר תוזמן או נשלח נשלח אל הקבוצה", says a scheduled broadcast "was sent". It wasn't.
- **m-3.** `sendModal.lockLine` makes a promise about an assistant that does not exist before Phase 4, and still won't when the assistant is off (AI-7). Show it only when the assistant is enabled.
- **m-4.** The sender-line guidance (`senderMissing*`) appears only on a **new** template. Editing an existing template after the sender line was cleared in settings gets a generic lint block. Use the same banner for both.
- **m-5 (not verified).** A test mail's footer carries the placeholder unsubscribe token `aaaa…`. The neutral test exists so the owner can check that footer. I did not check what happens if the owner tries the unsubscribe on it. It should answer with something honest, not silence.

## The owner's experience, end to end
- **Choosing the audience:** clear and enforced at both entrances (schedule and send time), except for S-3's silent widening.
- **Pause and resume:** coherent only for a pause before anything was sent, with a reason the owner can fix. It is broken for a broadcast paused mid-send (F-1), for any pause that cannot be resumed (S-1), and when nobody is looking at the dashboard (S-2).
- **Template sender-line guidance:** good for new templates; see m-4.
- **Test-send limits:** consistent across code, doc 20 and doc 21 (10 per day, 5 per hour), with honest wait times.

## Is Phase 2 ready for the Phase 4 assistant?
Mostly, at the data layer:
- `created_by_actor`, `owner_saved_at` (write-once) and `derived_from_template_id` are in place.
- Assistant-made groups and templates cannot be used until the owner saves them.
- The owner's save of a template checks the content again (M-3).
- The explicit-audience rule counts only owner-saved groups.

Not ready:
1. **The send lock has nothing reading it.** Its only consumer is the Phase 4 assistant `UPDATE` policy. No owner screen shows `sendLockedAt` and there is no unlock. A closed tab leaves the lock on until the owner edits the draft, so in Phase 4 `update_draft` would return `draft_locked` with no visible cause. Build the lock indicator and unlock before Phase 4. The Phase 4 gate must show the policy refusing the assistant with the lock set and allowing it with the lock clear.
2. **An owner saving an assistant-proposed group** is one more way to cause F-1 and S-2. Fix those first.

## Proposed lessons for `docs/lessons.md` (the orchestrator appends them; this commit is the review file only)
- Critic (FT-2 2, `75`): a send-time re-check paused a broadcast that was half sent, and its copy said "nothing was sent". **Root cause:** each round of the pause logic assumed a paused broadcast had sent nothing, and paced sends re-enter the same check every window. **Rule:** every check that runs on each job run names which phase it applies to (before or after the first send), and any "nothing was sent" sentence is computed from the sent count, never assumed.
- Critic (FT-2 2, `75`): the UI branched on `pausedReason === 'owner_inactive'`, a value the database CHECK forbids, and a hand-written mock kept the test green. **Rule:** UI branches on an enum are tested against fixtures produced by the real API, and every UI branch value must be one the server can actually emit (grep the writer, not the type).
