# Critic: FT-2 design gate re-check (fix round 1)

**Reviewer:** Critic · **Date:** 2026-12-13 · **Branch:** `claude/inspiring-cerf-32488n` (HEAD `cafec14`)
**Re-checked:** `design/20` (incl. §12), `21` (incl. §16), `23 §14`, `24` (fix round 1, designer and architect follow-ups), `product/43`, plus `design/11 §2.2`.
**Checked against code:** `lib/hebrew.ts#readReply` and `UNSUBSCRIBE_BASES`; `domain/inbound/classify.ts`, `pipeline.ts`, `authGate.ts`; `domain/subscribe/{confirm,unsubscribe}.ts`; `domain/files/confirmRequest.ts`; `domain/billing/{entitlements,renewal}.ts`, `scripts/billing.ts`; `jobs/queue.ts`; `db/migrations/0005`, `0007`, `0008`, `0010`; `db/policies/rls.sql`; `broadcast/outboundGate.ts`.

## Verdict: FAIL (narrow). All fixes are doc-only; one short round should close it.

The fix round is substantial, and most of it is good work. B3, B4, M9 and M10 are now designed better than I asked for. The bottom-up grant table found eight real defects in the code. The `broadcasts_content_change` trigger moves the acknowledgement reset into the database. The turn lifecycle has honest copy built from events. The attestation shape CHECK has a pin test for each clause.

**Two Blockers remain, and both sit in B1's area, which gates Phase 1a:**
- **N1 (new, code-backed).** A "הסר" reply to an import invitation never reaches the new import branch. It triggers a second mail.
- **N2 (B1 residual).** The import halt thresholds exist in three incompatible versions.

The Phase 2–4 design (B3, B4, M9) passes now, subject to the residual Majors below being assigned as stated.

---

## Re-check table: original findings

| ID | Status | Evidence / residual |
|---|---|---|
| **B1** first contact | **Partially closed** | Closed: `import_invite` template, once-ever key, no clarification mail, `not_requested` reading, platform block list, "do not relax O15" note (`20 §2.7`, `§2.7.1`, `§2.9`; `21 §7.5`). **Open:** N1 ("הסר" path), N2 (thresholds), N4 (quarantined objections are lost). |
| **B2** consent enum | **Partially closed** | Closed in `20 §2.5/§2.7/§11 A,E`, `21 §7.3`, `23 §6.3`; a server test posts `verbal` and expects 400. **Open:** `11 §2.2` still offers `ביקש ממני בעל פה` with free-text evidence and "the normal confirmation", and `21 §5.2A` opens that dialog "unchanged" (N3). |
| **B3** assistant grants | **Closed** (minor residuals) | `20 §6.4` (union table) and `§6.5.1` (per-tool, 8 code findings). Security-invoker views only, no SECURITY DEFINER. Privilege snapshot shown to fail. Import-closure test. Residuals: N7 (Major), N10, N11 (Minor). |
| **B4** review-bound commits | **Closed** | `20 §4.1`: digest table, `content_version`, send lock with no SQL clock, the DB trigger, `FOR UPDATE` before the digest recompute, B4 tests 1–6 in Phase 2 (`43`, `20 §10.1`). `21 §8.5` matches. Residuals: N8, N18. |
| **M1** cost cap | **Closed** | `20 §6.6/§6.8` has three closed codes, an $8 trial/24 h floor, and an Asia/Jerusalem window from the injected clock. `21 §4.5` has five copy variants. The values themselves wait on F17 (tracked in `43`). |
| **M2** commit off in prod | **Closed** | `20 §2.7.1`, `§2.8` (trial-review kept deliberately, with the consequence stated), `21 §7.7`. Residual: N19. |
| **M3** PII in owner text | **Closed** | `20 §6.3.1`: tokenise before persistence, restore by re-deriving at `based_on_version`, three refusals, zero-hit scan. Residual: N16. |
| **M4** tool errors | **Closed** | `20 §6.5`: closed mapping, assistant-only logger, arch test on `.message/.detail`, a canary on `23505`. |
| **M5** AI-1 erosion | **Closed** | `20 §6.4`: `stateProbe` negative control, a write route cannot be `read`, `prepare` writes are diffed, privilege snapshot. |
| **M6** explicit audience | **Closed** | `20 §3.1` (`audience_kind`, `audience_unchosen`, no assistant grant), in the digest. Small drift: arch counts "≥1 *owner-saved* group", UX `21 §8.5` says "≥1 group". Align the UX. |
| **M7** phase order | **Closed** | 0314 is in 1a, `ai_assisted` was renumbered to 0320 (`20 §9`, `§10.1`; `43` Phase 1). |
| **M8** setup state | **Partially closed** | `20 §5` is now one owner-event table. `21 §2.3/§3` still disagrees on steps ②, ④ and the ① skip rule, and the view needs config and clock inputs (N5). |
| **M9** turn lifecycle | **Closed** (one residual) | `20 §6.2/§6.11`: no tx across LLM calls, partial unique index, 90 s deadline with AbortController, cancel, conditional writes, watchdog after deadline+grace, synthetic `interrupted`, effect-built copy, tests. `21 §4.5` matches. Residual: N9. |
| **M10** attestation record | **Closed** | `20 §2.7.2` P1–P6 with a pin test per clause, `release.ts` refusal, certificate wording. Note: the founder acknowledgement (`43`) should explicitly gate **flipping `IMPORT_COMMIT_ENABLED`**, not the build. No attestation row can exist in production before then. |
| **M11** Amendment 13 | **Closed** | `20 §6.3` (ID/Luhn), `§6.6` (owner off-switch), `§6.8` (90 days, static disclosure); `21 §2.4/§4.4/§4.6`; `23 §14.5–6`. Residual: N20. |
| **M12** retention copy | **Partially closed** | `20 §2.6` has 72 h unreviewed, 30 d held, a config endpoint and an owner notice. `21 §7.7` still has the `{hold}` question open and no copy states the 30-day deletion (N6). |
| Minor 1, 2, 3, 6, 7, 8, 9, 10 | Closed | `20 §7`, `§6.10`, `§6.6`, `§4`, `§2.6`, `§2.7`, `§6.2`, `§3.1`; `21 §5.2A`, `§4.5`, `§8.3/§8.5`. |
| Minor 4 | Partially closed | Day limit: arch 20/day vs UX "10/day, one decision for UX and arch" (N14). |
| Minor 5 | Partially closed | Assistant group rename: arch has the tool and `UPDATE(name)`, UX says the assistant has no rename (N13). The join-rule select differs only in wording (harmless). |
| Minor 11, 12 | Closed | Assigned to the Phase 5 design gate in `43`. |

---

## New findings (ranked)

### Blockers (gate Phase 1a)

**N1. A "הסר"/"stop"/"remove" reply to `import_invite` sends a second mail. The B1 test as specified cannot see it.**
`classify.ts:44` returns the `unsubscribe` intent for an unsubscribe keyword **on any address, including the `+confirm-` slot, before the slot switch**. `pipeline.ts` then calls `handleUnsubscribe`, which finds the PENDING imported subscriber by From. That handler:
- sets the subscriber to UNSUBSCRIBED;
- writes a **non-permanent** `unsubscribe` suppression;
- enqueues **`unsubscribe_ack`** (`unsubscribe.ts:188`), whose copy invites "הצטרפות".

So `handleConfirm`, and therefore `handleImportReply` in `20 §2.9`, never sees the reply. This breaks "once ever" (advisor condition 5 / B1), `declined` is never counted, and the suppression reason is wrong. The arch table's "today's behaviour: clarification" row for inbound subscribers is also factually wrong.

The test in `B1.import-replies.test.ts` is specified at the handler level. It would pass while production sends the ack.

*Fix:*
- Branch `handleUnsubscribe` (keyword and token paths) on `subscribers.source='import' AND status='PENDING'`: permanent `import_declined` suppression, `declined += 1`, **no ack**.
- Correct the §2.9 table.
- Specify the B1 test as driving `processInbound` end-to-end, with assertions on the queue, for each reply class including empty, `הסר`, `stop`, `לא ביקשתי`, `הצטרפות` and free text.

**N2. The import halt thresholds have three incompatible specifications (B1 residual; a recurrence of the "decisions appended, not propagated" lesson).**
- `20 §2.7` table, the note under it and the `§8` config: `(complaints + not_requested) > 0.3%`, "no floor", "one 'לא ביקשתי' in a 100-invite first wave halts", bounce floor 30.
- `21 §7.8`: `לא ביקשתי > 2%`, bounces `> 3%`, complaints `> 0.3%`.
- `24 Architect follow-ups` (latest; its own Changes column says `20 §2.7`, which was not edited): `≥ 3 AND > 2%` for objections, complaints from a 200-send floor, `≥ 3` complaints during the first wave.

Also, the follow-up is **looser than B1's own "advisor's numbers (stricter)"** for any import above about 700 invites. At 5,000 invites the advisor's rule halts at 16 objections; the follow-up needs 101. I am not re-litigating the orchestrator's call, but it is labelled as accepting the architect's view and is not recorded as a loosening.

*Fix:*
- One table in `20 §2.7` and the matching config keys in `§8` (e.g. `IMPORT_BREAKER_MIN_EVENTS`). `21 §7.8` points to that table.
- Boundary tests: 2 vs 3 objections on a 100-invite wave, and a 1,000-invite import at the percentage edge.
- A reconciliation that keeps B1's strictness and removes the one-reply trigger: halt at `count ≥ 3 AND (complaints + not_requested) > 0.3%`. If the orchestrator keeps the 2%, record it in `24` as a deliberate loosening of B1.

### Major (each assigned to a phase, with a test)

**N3. B2 is not propagated to the legacy manual-add dialog (Phase 1a, FE).** `11 §2.2` still reads `ביקש ממני בעל פה` / free-text evidence / "sends the normal confirmation". `21 §5.2A` says `כתובת אחת` opens "the existing manual-add dialog (11 §2.2) **unchanged**". `24`'s designer follow-up says `11 §2.2` changes, and it did not change. The server's 400 on `verbal` protects the data, but the UI would ship an option that fails.
*Fix:* amend `11 §2.2` (or add a superseded-by note) and replace "unchanged" in `21 §5.2A`. Test: an e2e check that the manual-add dialog offers exactly the four enum labels.

**N4. Objections that land in quarantine are lost, and the operator cannot honour them (Phase 1a).** Only `dmarc=pass` reaches handlers (`authGate.ts:119`). A `לא ביקשתי`/`הסר` from a domain without aligned DMARC is quarantined. `20 §2.7.2` then has `release.ts` refuse **any** release whose live consent is an attestation. The evidence bar for *granting* consent is being applied to *stopping* mail.
*Fix:* keep the refusal for the affirmative path only. A released objection or unsubscribe applies the **tenant** suppression and the counters, but not the platform block list, so a forged message cannot block someone across tenants. Test: release a quarantined `לא ביקשתי` → suppressed, no mail, no block-list row.

**N5. The setup-state contract still has two versions (M8 residual; Phase 3).**
| Point | `21 §2.3/§3` | `20 §5` |
|---|---|---|
| Step ② done | "≥1 group" (an unsaved assistant group counts) | owner-saved group |
| Step ④ skippable | No | yes |
| Step ① skip | for any owner who only shares the signup address | only while commit is off |

Also, `v_setup_state` is said to return `status`, but `in_progress` needs a time cutoff (`staged_expires_at`; the one-clock rule) and the skip rule needs a config flag. Neither belongs in SQL.
*Fix:* `21` copies `20 §5` verbatim. The view returns raw timestamps and ids. `state.ts` computes status with the injected clock and config. Test: the Phase 3 e2e covers each row of `20 §5`.

**N6. The held-list retention is decided but not disclosed (M12 residual; Phase 1a FE).**
- `21 §7.7` still says "Needs a decision" and uses `{hold}`. The held-state copy never says the list is deleted after `{readyTtlDays}`. `20 §2.7.1` assigns the "שמורה עד {ready_expires_at}" copy to UX, and UX has not written it.
- Step ① is "done" even after the held list is purged (`20 §5`: "survives the batch's later expired"), so the checklist shows ✔ over nothing.

*Fix:* add the copy to `21 §7.7` and the card D variant 2. On expiry of the only ready batch, step ① shows `פג תוקף` / re-opens. Test: the ready-TTL purge test asserts the step state and the notice.

**N7. The import-closure test fails by construction against the allowed imports (B3 residual; Phase 4).** `20 §1` allows `domain/{groups,templates,testsend}` through `tools/*.ts`. Those modules will hold the owner-commit functions (`group save`, `membership`, `template save`, `test confirm`) and import `audit/log.ts`, which the closure test forbids. The likely outcome under deadline is that someone weakens the test.
*Fix:* specify the split now, as was done for `composePure.ts`: `groups/prepare.ts`, `templates/prepare.ts`, `testsend/request.ts` hold only what the tools call. The closure fixture covers one of them.

**N8. The manifest `review` arch test contradicts itself (B4 residual; Phase 2).**
- It fails any route that takes a broadcast, template, group or import `:id` and declares `review: none`.
- Yet the doc's own example of `none` is "cancel", and `cancelBroadcast` (`dashboard.ts`), group and template delete, import delete and `DELETE …/send-lock` all take such an `:id` with nothing to digest.

*Fix:* a checked-in allow-list of `none` exceptions, each with a justification. The test fails on any `:id` route that is not on it.

**N9. An orphaned turn locks the conversation until a poll happens to hit it (M9 residual; Phase 4).** The watchdog runs only in `GET …/turns/:id/events`. After a process death with the tab closed, nobody polls that id. Every later `POST /messages` returns `409 turn_in_progress`, and the "another tab" UX state has no turn id to poll.
*Fix:* `POST /messages` (and the conversation GET) runs the same watchdog predicate before inserting, and the 409 returns the running `turnId`. Test: kill the loop, close the poller, and wait past deadline+grace; a new POST succeeds.

### Minor
- **N10.** `test_sends.requested_by` has no assistant grant and no pinning trigger (`20 §6.4` lists triggers for broadcasts, templates and groups only), so every assistant test send fails its own `WITH CHECK (requested_by='assistant')`. Add `test_sends_assistant_insert`.
- **N11.** `templates.content_version` exists, but no trigger bumps it or resets the template lint. `update_template`'s `based_on_version` check and the M3 restore are therefore inert for templates. Add `templates_content_change`.
- **N12.** `suppression_reason` (`0005`) has no `not_requested` or `import_declined`, and `20 §9` adds neither. `ADD VALUE` needs its own migration (as with 0340). The same applies to the new audit actions.
- **N13.** The assistant `rename_group` exists in arch (tool + grant) and is absent in UX (`21 §5.2E`, `§6`). Pick one; UX's is stricter. The snapshot must match the choice.
- **N14.** The test-send day limit is 20 in arch and 10 in UX.
- **N15.** `platform_blocked` is shown as "לא ניתן להזמין" (arch) vs folded into "ביקש להסיר את עצמו בעבר" (UX). The UX version is false for an objection made to another tenant. Both versions are a cross-tenant oracle: an owner can learn that an address objected somewhere. Use one neutral reason and accept the residual in `24`.
- **N16.** M3 placeholders are numbered "within that text". If subject and body are tokenised separately, a token the model moves between them restores the wrong value. Use one map over (subject, body), or refuse cross-field moves.
- **N17.** The reserved prefix `כל`, matched as a string prefix, blocks common words (`כללי`, `כלים`). `import_value` group names that hit a reserved word have no defined path in the commit job. Match on word boundaries, and resolve at review time.
- **N18.** `21 §6` offers `החזרה לגרסה הקודמת` after an assistant edit. The arch stores only `content_version`, with no prior text. Store the prior subject and body per `draft_updated` effect, or drop the button.
- **N19.** A trial tenant's `ready` list waits on `approveTrialSends`, which is per tenant, not per broadcast as `21 §7.7` says. Nothing tells the operator a list is waiting, so it can purge silently at 30 days. Raise an operator alert on `ready` while `trial_review_pending`.
- **N20.** The ID detector (5–9 digits passing the ת"ז check) matches about 10% of all such numbers (prices, postal codes). In chat the match is removed rather than restored. Put numbers in the Phase 6 golden set and accept or tune the rate.

---

## Gate conditions
- **N1 and N2** are fixed in `20`/`21`/`24` before Phase 1a starts. With them, **N3, N4, N6** (Phase 1a), **N5** (Phase 3), **N8** (Phase 2) and **N7, N9** (Phase 4) are each fixed in the doc before that phase's gate, with the test named above.
- After that, this gate becomes **PASS**. Re-check scope: N1–N9 only.

## What is genuinely good
- Every decision row in `24` now lists the sections it changes. The one row that broke that rule (N2) is the exception that proves the rule works.
- `20 §6.5.1` is exemplary. Reading the domain functions surfaced eight defects that would each have produced a `42501` or a silent widening in Phase 4: `TenantRow.ownerEmail`, `runLint` persisting state with `new Date()`, `body_html` being what actually gets sent, `audit()` naming ungranted columns, `RETURNING` needing SELECT, `rate_counters`, and billing caps.
- Moving the acknowledgement reset into a trigger, so it applies at every entrance, and binding the send to a digest computed under `FOR UPDATE` is the correct closure of B4.
- The M9 copy rule is honest: "לנרשמים לא נשלח דבר" is always true; anything else comes from the event log.

## Lessons to append to `docs/lessons.md` (orchestrator: I am read-only)
- FT-2 design re-check (Critic) | A reply-handling change was designed at the handler it meant to change (`handleConfirm`), but the classifier upstream routes unsubscribe keywords on any address to a different handler that mails an ack | The flow was traced from the handler, not from the entry point | Trace every input class from the pipeline entry. A "zero mails" acceptance test drives the full pipeline and asserts on the queue.
- FT-2 design re-check (Critic) | A threshold decision added to `24` after `20` was finalised left three incompatible halt rules | Same root cause as the first FT-2 lesson, recurring within one round | Promote to `CLAUDE.md`: a decision row is not "done" until the gate diff shows each listed section changed.
- FT-2 design re-check (Critic) | Objections in quarantine could never be honoured, because release was refused for attestation rows | The evidence bar for *granting* consent was applied to *stopping* mail | Evidence is asymmetric: strong for anything that starts mail, weak for anything that stops it (tenant-scoped).
