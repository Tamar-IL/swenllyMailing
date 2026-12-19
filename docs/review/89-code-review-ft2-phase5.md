# 89 — Code review, FT-2 Phase 5 (assistant UX), `51cf05d..f3400fe`

Reviewer: code-reviewer, clean context. Read-only. Scope: backend (0346 migration, RLS, setup milestones, card-before-reply,
Retry-After, messageMaxChars) and the whole `apps/web` Phase 5 surface. Method: read every changed source file line by line;
traced the 409/400/429/egress/diverted paths, the poll lifecycle, sessionStorage writes and every place the UI calls
`/api/assistant/messages`. I did not re-run the suites (other reviewers share the tree) and did not read the 1,071-line e2e script
or the CSS beyond skimming; findings below are from the source, not from runs.

## Verdict: approve-with-fixes

No blocker. The two majors are small, local, and each is a wrong-behaviour bug that the current tests do not pin. Fix them before
the gate closes; the rest can ride.

Checked and found sound: INV-AI-2 on the client (the only text sent to `/api/assistant/messages` is what the owner typed or a fixed
chip label; paste and file go to `/api/imports/*` only, in `useImportIntake`); the import-review card shows counts and a link, never
rows; no `dangerouslySetInnerHTML` anywhere in `src`, all model and owner text renders as React text nodes (assistant text through
`IsolatedAddresses`, which only wraps `<bdi>`); a diverted message renders no text (only `removedLines`) and clears the draft and
the stored draft; timers: the poll uses chained `sleep` with a token, the unmount effect bumps the token and wakes the sleeper,
the helper timer is cleared; the 409 path adopts the running turn and reloads first; `message_too_long` keeps the text and
focuses the box; egress restart does not refetch the now-empty conversation; migration 0346 has RLS forced via the rls.sql list,
no grant to `swenlly_assistant`, no default clock, and a CHECK tying the three completed columns together; the set-once writes are
race-safe (`ON CONFLICT DO NOTHING`, and `UPDATE ... WHERE completed_at IS NULL` re-evaluates under the row lock in READ COMMITTED);
Retry-After index math is right (the (n-limit+1)-th oldest is `rows[n-limit]`; the strict `>` in the window query agrees with the
exact ageing-out second) and is pinned by a test with a manual clock.

## Major

### M1. `retry` after a failed SEND resends the wrong message
`apps/web/src/lib/assistant.tsx:451-460` (and the row at 441-442).
`retry()` prefers the last `owner` row in the log and only falls back to `lastSent.current` when the log has none. On a failed
POST (500, network, 401) no owner row is added (the optimistic row is added only after success, line 423), so the last owner row is
the PREVIOUS, already-answered message.
Scenario: owner sends "A", gets a reply. Types "B", the network drops, the row "send failed" shows `נסו שוב`. They press it: "A"
is posted again (a second model turn, a second cost, a confusing duplicate), while "B" sits in the box. The same happens when the
last owner item is a diverted marker (type `withheld`, skipped by the loop), so a failed re-send after a paste goes back past it.
The test `ft2-assistant.dom.test.tsx:529` passes only because the log is empty there, so the `lastSent` fallback happens to be
right. It asserts the mock count (`posted.length === 2`), not which text was posted.
Fix: track what the retry is for. Simplest: `const t = lastSent.current ?? <last owner row>`, with `lastSent` set on every `doSend`
and cleared only when a turn completes OK (so the terminal-error retry resends the same text it was for). Add the test: one answered
message, then a failed send of a second text; assert `fake.posted` is `[A, B, B]`, not `[A, B, A]`.

### M2. Settings "delete conversation" leaves the history on screen
`apps/web/src/components/assistantSettings.tsx:37-46`.
`clear()` calls `deleteConversation()` then `as.reloadConversation()`. `reloadConversation` only replaces `server` and drops
transient locals. It does not clear `frozen` (the pre-restart log, which holds owner text), the non-transient `locals` (the app's
welcome-back lines, step turns, error rows), `chipsDone`, `welcomed`, or the `RESTART_KEY` flag. `newConversation()` in the same
file's provider does all of that.
Scenario: owner whose conversation was restarted after `egress_blocked` (so `frozen` holds the old messages) goes to Settings,
confirms "delete the conversation", sees the success toast, opens the panel: the old messages are still there, in memory, for as
long as the tab lives. The toast says cleared; the screen disagrees. For a privacy control this is the wrong direction to fail.
Fix: call `as.newConversation()` (it returns false on 409 and already shows `noNew`/toast) instead of re-implementing; keep the
`setConfirm(false)`/toast around it. Test: restart the conversation (egress), clear from Settings, assert the panel is empty.

## Minor

### m1. A signed-out owner's draft and restart flag survive in the tab
`apps/web/src/lib/assistant.tsx:140,144`; `lib/hooks.tsx:54-58` (signOut), `lib/assistantLog.ts:147-158`.
`swenlly.assistant.draft` (any text that does not match the coarse address/number regex, so names and business text are
included) and `swenlly.assistant.restarted` are in `sessionStorage` and nothing clears them on sign-out. A second owner signing in
on the same tab (shared family computer, which is this market) gets the first owner's half-typed message in the box.
Fix: `signOut` (and a 401 that flips to anonymous) removes both keys; or key them by tenant id. Test: sign out, sign in, box empty.

### m2. A failed first conversation load can never adopt a running turn
`apps/web/src/lib/assistant.tsx:372-385` vs `217-228`.
`resumed.current = true` is set before the fetch. If the first `fetchConversation` fails, the panel offers `נסו שוב`, which calls
`reloadConversation` (returns a boolean, drops `runningTurnId`). The conversation then loads but a turn that is still running is not
polled; the owner sees a quiet log, the composer is enabled, and the first send gets a 409 and adopts it. Works out, but a turn
that finished while they waited shows no outcome line and no `busyDone`. Fix: have the retry path reuse the resume routine (extract
it, call it from both) or make `reloadConversation` return `runningTurnId` and start the poll when none is running.

### m3. First-session mode records the default, not what the owner used, in two cases
`apps/api/src/domain/setup/service.ts:101-103,115-122`.
(a) `setSetupMode` records the raw requested mode. With the assistant off for the tenant, `PATCH {mode:'assistant'}` writes
`first_session_mode='assistant'` although the effective mode, and what the owner got, is manual; `observeSetupMilestones` uses the
effective mode, so the two writers disagree. (b) A tenant first observed while the platform kill switch is on is stored as
`manual` for good, then looks like a manual-first customer in the 30-day comparison once the assistant is switched on.
Neither is a bug in the gate sense, but F7 exists to compare modes and these rows pollute it. Fix: in `setSetupMode` record the
effective mode (it has `withSetupMode`'s inputs available in the route; pass it in), and consider a `first_session_source =
'assistant_unavailable'` value (or skipping the insert while unavailable) so those rows can be excluded. State the choice in the
doc 20 section 14 note.

### m4. `completed_when_first_seen` is derived by comparing two timestamps
`apps/api/src/domain/setup/service.ts:132`. `(first_session_at = $3)` is true only if both writes carry the same clock reading.
`recordFirstSession` already returns whether THIS call inserted the row, and `observeSetupMilestones` discards it. Use it
(`wroteFirst`) and pass a boolean parameter. With the real clock, two requests in one millisecond, or a retried request, would
mislabel a late completion as "already complete". Tests use a manual clock so they cannot see it.

### m5. `GET /api/setup` now writes
`apps/api/src/http/routes/setup.ts:22-24`. Every poll of the owner's setup (the assistant calls `refetch` after each effect and
terminal) runs an `INSERT ... ON CONFLICT DO NOTHING` and, until completion, nothing else; after completion an `UPDATE ... WHERE
completed_at IS NULL` that matches no row. Cheap, but it is a write on a route registered with capability `read`. If a read-only
or viewer capability ever reaches this route, it will fail on the INSERT. `requireOwner` guards it today. Add a one-line comment on
the route stating why `read` is still correct, or skip the write path when the row is known to exist (a SELECT first).

### m6. `String.replace` with owner-authored text as the replacement
`apps/web/src/pages/Start.tsx:32` (`greeting.replace('{name}', name)`); also `assistantCards.tsx:209` builds
`"${a.card.groupTitle}: ${g.name}"` by concatenation.
A display name containing `$&` or `$'` is expanded by `replace`, which can repeat parts of the template (display-only, React still
escapes it). Use a function replacer `() => name`. The group name concatenation breaks the file's own rule from `bidi.tsx` (r4,
"sentences are never concatenated"): a Latin group name next to a Hebrew prefix reorders the colon. Render the name through
`UserText`/`bdi dir="auto"` as the slot of an interpolated template.

### m7. `IsolatedAddresses` regex is quadratic on a long unbroken token
`apps/web/src/lib/bidi.tsx:107-113`. Measured here: 32,000 `a` characters take about 0.5 s in `split`, 8,000 take 30 ms. The input is
model output (bounded by `ASSISTANT_MAX_OUTPUT_TOKENS`), not owner text, so the exposure is small, but this is lesson 197's shape.
Fix: anchor on `@` (split on `\S+@\S+` after a cheap `includes('@')` guard) or cap the token class length (`{1,64}`).

### m8. Meta/ctrl-click on a setup row is swallowed in assistant mode
`apps/web/src/components/setup.tsx:164`. `onOpen` calls `preventDefault()` for every click, including middle, ctrl and meta clicks,
so "open in new tab" does nothing on a real link. Guard with `e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey`.

### m9. Mobile sheet marks the toast region inert
`apps/web/src/components/assistant.tsx:387-394`. The effect sets `inert` on every sibling of the sheet, which includes the `Toast`
host. A toast fired while the sheet is open (mode toast, "cleared") is not announced to assistive tech. Exclude the toast host.

## Nits

- `lib/assistant.tsx:118-121` `sleep`: when a new poll starts, an older loop's pending timer later runs `wake.current = null`,
  clobbering the new loop's wake handle, so the visibility wake-up is lost for that loop until its next sleep. Compare before nulling.
- `lib/assistant.tsx:98` / `newConversation` and the Settings `clear` path both exist; after M2 only one should.
- `components/assistant.tsx:44-53` `useModalOpen` runs `querySelector` on every DOM mutation under `body` (every streamed row, every
  keystroke re-render). Fine now; observe `childList` on direct `body` children only if profiling ever complains.
- `components/assistant.tsx:367-378` Esc listener is on `document`, so Esc inside a page widget behind a desktop panel also closes
  the panel. Scope it to the panel's `onKeyDown`.
- `Start.tsx:50-57` records `setMode('assistant')` on mere arrival; documented, but a failed PATCH is never retried
  (`recorded.current` stays true), so the next login lands on `/start` again. Acceptable; mention in the handoff.
- `lib/setup.tsx` `setMode` increments `latest.current` then `apply`: fine, but add a test that a slower in-flight `GET` cannot
  overwrite the PATCH answer (the guard exists, nothing exercises it).

## Tests

- Strengths: fixtures are checked against the real API shape and enums (`helpers/contract.ts`, enum read from the migration and
  `ASSISTANT_ERROR_CODES`), which answers the lesson "UI branches tested with fixtures produced by the real API"; the milestones
  acceptance test runs real routes and RLS and was made to prove the assistant role has no privilege.
- Gaps (each maps to a finding): no test pins WHICH text a retry sends (M1); no test deletes from Settings after a restart (M2);
  no sign-out clears the draft (m1); no test where the first conversation load fails while a turn runs (m2); `completed_when_first_seen`
  is only tested under a frozen clock (m4). The 409 flat body (`turnId`) is only in the web fake, not asserted against a real
  response in the web suite; the API side has its own test, so this is covered, but the contract helper has no rule for error bodies.

## Style and consistency

Matches the surrounding code: strings in `heAssistant.ts`, no Hebrew in components, `F-C pending` marks kept, comments explain the
why. One mild inconsistency: `Start.tsx` and `assistantCards.tsx` import `useId`/`React.ReactNode` in a second statement
(`assistantCards.tsx:13,31`); merge them.

## Needs the founder or another gate (not decided here)

Security of the sessionStorage choice (draft of non-matching text persisted) is an AppSec call; I flag m1 only as a correctness
leak across users. The F-C Haredi-register copy review is unchanged and still blocks the design-review gate.
