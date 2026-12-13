# FT-2: Orchestrator Decisions after the Design Gate (2026-12-13)

Inputs: `20-ft2-architecture.md` (architect), `21-ft2-ux-flows.md` (product designer), `22-advisor-ft2.md` (advisor).
Rule used: a senior team decides what is stricter or purely technical; anything that changes the product or the legal posture goes to the founder.

## Decided here (stricter than the PRD or purely technical)

| # | Question | Decision | Why |
|---|---|---|---|
| O1 | Manual single-address add is listed in the PRD as existing, but it is **not built** on any branch (verified by grep across all 5 branches) | Build it in Phase 1a as a one-row import, through the same consent path | The PRD was wrong. One pipeline, not two |
| O2 | AI-3 "counts/enums/IDs only" vs drafting (arch §11-B) | Accept **one named exception, `OwnerAuthoredText`** (drafts, templates and the owner's own words), still passed through the egress PII check. **Never** recipient data | Drafting is a core PRD job. The text is the owner's own, not recipient data |
| O3 | Malware scanning (arch C) | Structural scan + isolated parse + delete after parse. `FileScannerPort` is left open for ClamAV | We accept only CSV/XLSX and never store or serve the file. AV adds little and costs a daemon |
| O4 | Import commit vs billing "confirmations never blocked" (arch D) | **Gate the commit** by plan capacity and billing state | Stricter. Stops unlimited first-contact mail from a trial |
| O5 | Re-invite exclusions wider than the PRD; HMAC tombstone kept 24 months (arch F) | Accept | Stricter |
| O6 | Groups as fixed membership, not live rules (arch G, UX Q6) | Accept | Stricter. Avoids a segmentation back door |
| O7 | The owner's own address or phone typed in chat is also diverted (arch I) | Accept. The UX copy explains how to add it in the editor | It over-captures, which is the safe direction |
| O8 | Names typed in chat with no address or phone on the same line (arch H) | Accept the documented limit, and the AI never asks (AI-0) | Matches the founder's rule: "the user's own text is their responsibility; the chat must not ask" |
| O9 | Conversation retention: advisor 90 days vs architect 180 | **90 days** | Stricter of the two |
| O10 | Ask Anthropic for zero data retention; use only features that qualify for it | Yes | Advisor Q2 |
| O11 | Starting model | `claude-opus-5-5`. The effort level is set by the eval, not assumed. A downgrade must meet the advisor's bar (doc 22 Q3) | Advisor Q3 |
| O12 | Unmapped import columns are discarded (UX Q5) | Yes | Data minimisation |
| O13 | Composer group choice has no default once groups exist (UX Q7) | Yes | Sending to the wrong group is worse than one extra click |
| O14 | XLSX ships after CSV and paste (arch J) | Yes. Phase 1b | Our own minimal XLSX reader needs its own hardening pass |
| O15 | `IMPORT_COMMIT_ENABLED` defaults **off** in production until a lawyer answers the consent-email question | Yes | Advisor Q1: build GO, launch STOP for the confirmation email to imported addresses |

## Sent to the founder

1. How strong the consent evidence on import must be (one tick, vs a reason per file, vs a reason per row). The advisor and both designers recommend more than one tick.
2. What happens at the daily AI cost cap, and the cap's value (F16/F17).
3. Hebrew register and who supplies the golden examples (F19).
4. Engage an Israeli lawyer for the import first-contact question (advisor doc 22 lists 6 questions).
5. An Anthropic API key for the server, plus a request to Anthropic for zero data retention (needed at Phase 4).

## Founder answers (2026-12-13)

| # | Question | Answer | Effect on the build |
|---|---|---|---|
| F-A | Consent evidence on import | **One tick + a required reason per file** (paper form / existing customers / event sign-up / other + note) | One required `consent_basis` (+ note) per import, stored with the import's audit row and copied to each `owner_attestation` consent record. No per-row column |
| F-B | Daily AI cost cap reached | **Upgrade prompt** | The assistant pauses with a calm Hebrew message offering a higher plan. Manual screens keep working. Cap values come from plan config (billing PRD) |
| F-C | Hebrew register | **Haredi register** | The eval golden set and prompt are written in that register. **Needs 20–50 real example emails from the founder or customers** (blocks Phase 6 eval, not the build) |
| F-D | Lawyer for the import first-contact email | **Later** | `IMPORT_COMMIT_ENABLED` stays **off in production** until counsel answers (O15). Build and test proceed |

Also from the visual spec (`23`, §13): existing dark-mode contrast defect D1/D2 on the primary button. Fixed in Phase 5.
