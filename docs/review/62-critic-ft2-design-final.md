# Critic: FT-2 design gate, final re-check (fix round 2)

**Reviewer:** Critic · **Date:** 2026-12-13 · **Branch:** `claude/inspiring-cerf-32488n` (HEAD `2fc9e98`)
**Re-checked:** `design/20` (§2.4–§2.9, §3.1, §4, §4.1, §5, §6.3–§6.5.1, §6.11, §9, round-2 changelog), `21` (§2.3, §3, §5.2A, §6, §7.3, §7.7, §7.8, §9.5, §17), `23 §14.1`, `11 §2.2`, `24 §Design-gate fix round 2`, `43`.
**Checked against code:** `domain/inbound/{classify,pipeline,release}.ts` (`dispatch` is the single function that both `processInbound` and `release.ts:191` call); `domain/subscribe/unsubscribe.ts`; `domain/mail/send.ts#enqueueMail` (callers and their pools); `jobs/handlers/{sendMail,digest}.ts`; `domain/deliveryevents/events.ts`; `db/migrations/0010`.

## Verdict: PASS

No Blocker remains. Two Majors remain. Both are assigned to Phase 1a with a named test (below), and each must be fixed in the doc before the Phase 1a gate.

N1 is now closed at the right place. The import branch sits at the top of `dispatch()`, which I verified is the one entry point for both the normal and the release paths. It is backed by a fail-closed interlock in `enqueueMail`, and the end-to-end test drives `processInbound` and asserts on the queue (10 rows plus an inbound regression row). The halt rule is now one table, its looser and stricter points against the advisor are stated honestly, and it has boundary tests. That is the standard this gate asked for.

---

## Closure table

| ID | Status | Evidence |
|---|---|---|
| **B1** | **Closed** | `20 §2.7` (one halt table, boundary tests), `§2.9` (dispatch-entry routing, interlock, asymmetric release, pipeline test). `21 §7.5/§7.8` match. `24 N1/N2` match. |
| **B2** | **Closed** | `11 §2.2` superseded note (four bases, no verbal option, `import_invite`); `21 §5.2A` one-row import dialog with an e2e test on the four labels. |
| **M8** | **Closed** | `20 §5` adds skip and revert columns; the view returns raw facts and `deriveSetupState` computes status with the injected clock. `21 §3` quotes the table verbatim; `21 §2.3` is copy only. |
| **M12** | **Closed** | `20 §2.6` (30-day held-list deletion with a notice; step ① shows `פג תוקף`); `21 §7.7` states `ready_expires_at` on every held screen; `23 §14.1` items 10–11. |
| Minor 4 | **Open** (see N14) | The day limit crossed between the two docs (see below). |
| Minor 5 | **Closed** | Assistant rename dropped everywhere (`20 §6.4/§6.5`, `21 §5.2E`, `23 §14.1` item 12). |
| **N1** | **Closed** | `20 §2.9`, verified against `classify.ts:44`, `unsubscribe.ts:183–188`, `release.ts:191`. Every existing `enqueueMail` caller runs under `withTenant`, so the interlock's subscriber lookup is reachable (`digest.ts:80`). |
| **N2** | **Closed** | `20 §2.7/§8`: `objections ≥ 3 AND > 0.3%`, bounces `> 3%` from 30 sent; it supersedes `24`'s follow-up row. `21 §7.8` points to it. |
| **N3** | **Closed** | `11 §2.2`, `21 §5.2A`. |
| **N4** | **Closed** | `20 §2.7.2`, `§2.9` Release; test rows 9–10. A released objection does not write the platform list. |
| **N5** | **Closed** | As M8. |
| **N6** | **Closed** | As M12; purge test asserts step state and notice. |
| **N7** | **Closed** | `20 §1`, `§6.4`: `groups/prepare`, `templates/prepare`, `testsend/request`; closure fixture covers `prepare.ts → audit/log.ts`. |
| **N8** | **Closed** | `20 §4.1` allow-list `http/reviewNone.allowlist.ts`, shown to fail. |
| **N9** | **Closed** | `20 §6.11` rule 6: the reclaim also runs on POST and on the conversation GET, the 409 carries `turnId`, plus a test. |
| **N10, N11, N12, N16, N17, N19, N20** | **Closed** | `20 §6.4` (pin trigger, `templates_content_change`), `§9` 0305, `§6.3.1` (one map), `§3.1` (whole-word match, resolved at review), `§2.8` (operator alerts), `§6.3` (8–9 digits, measured in Phase 6). |
| **N13** | **Closed** | As Minor 5. |
| **N14** | **Open (Minor)** | The edits crossed. `20 §4` and `§8` now say **10/day** ("the UX value"). `21 §9.5` and `§17` now say **20/day** ("as in 20"). |
| **N15** | **Open (Major, see R1)** | The edits crossed. |
| **N18** | **Open (Minor, see R3)** | The edits crossed. |

---

## Remaining findings

### Major (Phase 1a, each with a named test)

**R1 (N15 residual): the owner-visible "not invitable" class is still split in UX, and the arch API cannot feed the UX.**
- `20 §2.4` merges `suppressed`, `previously_invited` and `platform_blocked` into one class, `not_invitable`. The rows API "never returns the underlying one".
- `21 §7.3` still renders separate chips: `suppressed_unsub` ("ביקש להסיר את עצמו בעבר", now "folding in declines here *or elsewhere*", which is false for another tenant's objection), `suppressed_unreachable`, and a **distinct** "לא ניתן להזמין את הכתובת הזו" for the platform block.
- Rendering the platform block distinctly is the cross-tenant oracle N15 was meant to remove. The UX also needs sub-classes that the API will not return.

*Fix:* `21 §7.3` gets one chip, `לא ניתן להזמין ({n})`, with one neutral sentence for all three classes. Bounce and suppression detail stay in the subscribers screen, not in the import review.
*Tests (Phase 1a):*
- `GET /api/imports/:id/rows` never returns `suppressed`/`previously_invited`/`platform_blocked` (contract test).
- An e2e in which a platform-blocked address and a tenant-unsubscribed address render byte-identical reason text.

**R2 (new; implemented-is-not-wired): nothing writes the inputs of the bounce and complaint halts.**
- `import_batches.invites_sent`, `bounces` and `complaints` are breaker inputs (`20 §2.6/§2.7`). No section says who writes them.
- The plumbing exists in code: `sendMail.ts:73` logs system mail to `outbound_sends` with `template_id` and `subscriber_id`, and `events.ts` attributes bounces and complaints through that table and suppresses the address.
- But no design step increments the batch counters or evaluates the breaker on a delivery event. Without that step, the **bounce halt, which mitigates risk #1 (shared-domain deliverability), never trips**, and the complaint term of the objection rule is always 0.
- A second gap: `outbound_sends.subscriber_id` is `ON DELETE SET NULL`, so a late complaint that arrives after the 7-day AC-S5 purge loses its batch.

*Fix:*
- The `sendMail` handler for `import_invite` increments `invites_sent`.
- `outbound_sends` gains `import_batch_id` (or the invite payload carries it into the send-log row).
- `applyDeliveryEvent` (or `events.ts`) increments `bounces`/`complaints` for `template_id='import_invite'` rows and evaluates the §2.7 breaker in the same `withTenant` transaction.

*Test (Phase 1a, `test/acceptance/B1.import-breaker.delivery.test.ts`):*
- With a fake provider, 30 invites are sent and 2 hard-bounce events arrive through the real webhook handler → batch `halted (bounce)`, queued invites cancelled.
- 3 complaint events on 100 invites → `halted (objection)`.
- A complaint delivered after the subscriber was purged is still counted.
- Shown to fail by removing the counter write.

### Minor
- **R3 (N18 crossed).** `20 §4.1` builds `broadcast_revisions`, a revert route and an assistant `INSERT` grant. `21 §6` drops the revert button and says "the system keeps no prior text". Pick one. Removing the table and grant is the stricter choice (smaller assistant privilege surface, nothing left built but unused). Otherwise restore the button in `21 §6`. Either way the privilege snapshot must match.
- **R4 (N14 crossed).** Pick 10 or 20 test sends per day in `24` and make both docs match.
- **R5.** `20 §2.7`'s invitation bullet still says Reply-To "so every reply reaches `handleConfirm`". After N1 that is stale: it reaches `dispatch`, then `handleImportReply`.
- **R6.** `20 §2.9` increments `import_batches.objections`, but the §2.6 schema has `not_requested` and `declined` (no `objections` column), and `21 §7.4` shows a "ביקשו לא להיות ברשימה" count. Name the columns once: keep both counters and compute `objections` from them.
- **R7.** `enqueueMail`'s interlock raises an operator alert for any non-allowed template to an imported PENDING person. A `files/request.ts` reply from such a person with a forwarded file token would be paged as a "routing bug". Either accept that noise or let the file path through, since it is the person's own request.

---

## What is genuinely good
- N1 was fixed at the correct layer, `dispatch`, not `classify` and not one handler. A mail-chokepoint interlock was added, and the "shown to fail" design shows that each control alone holds.
- The halt rule records its own trade-off against the advisor instead of calling itself "stricter".
- `21 §3` quotes `20 §5` verbatim with a "replace, never edit" rule. That is the propagation lesson applied as a mechanism, not a promise.

## Lessons to append to `docs/lessons.md` (orchestrator: I am read-only)
- FT-2 final re-check (Critic) | Three disagreements (test-send day cap, the "not invitable" label, draft revert) were fixed in parallel by the architect and the designer, and each adopted the other's round-1 value, so the docs still disagree in the opposite direction | Both owners resolved the same row independently | A disagreement fix names ONE owning doc that changes first; the other doc quotes it afterwards, never re-decides.
- FT-2 final re-check (Critic) | A breaker had thresholds, config keys and boundary tests, but nothing incremented its counters from delivery events | Tests were written for the decision function, not for the path that feeds it | Every breaker or threshold control ships with an end-to-end test from the real event source (the webhook) to the halt.
