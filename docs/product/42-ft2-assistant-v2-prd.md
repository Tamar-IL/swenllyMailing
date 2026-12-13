# PRD — FT-2 v2: Swenlly Assistant (does the setup work; the owner presses the big buttons)

**Status:** DRAFT v2, awaiting founder approval · **Date:** 2026-12-13 · **Evidence:** `research/09`
**Builds on:** `docs/product/41-ft2-drafting-assistant.md` (build branch, 2026-11-29). **INV-AI-1 is kept unchanged:** *"the assistant prepares; only the owner commits"*, enforced by server permissions and never by the prompt. v2 widens **what it prepares**, following the founder's 2026-12-13 direction. It does not change who commits. The PRD `01 §9` invariants apply and may only get stricter.

**What already exists (build branch).** Composer + filter lint L-01..L-11 + `שליחה` modal + 60-second cancel · single-address manual add (consent evidence required → PENDING → "כן") · the subscribe self-test. **Not built, and deliberately excluded by earlier decisions:** bulk import, groups/segments, templates, scheduling, configurable automations (`11-ux-flows §7`). No LLM code anywhere yet.

**Goal.** The owner speaks plain Hebrew, and the assistant runs setup end to end: **① subscribers → ② groups → ③ email template → ④ test email to the owner**. The assistant works in a side panel next to a setup checklist. Its results appear as editable cards and previews (tables, a template preview), not as chat text.

**Capability tiers (enforced in code; the "big" actions are simply not tools the assistant has).**
| Tier | The assistant may | Notes |
|---|---|---|
| **Read** | Explain the dashboard and reports, counts, "why did this bounce?" | Under tenant RLS |
| **Prepare** (drafts only; can be undone) | Clean up a pasted list into a **review table**, propose groups and memberships, write/edit text-only templates and broadcast drafts | Nothing reaches a real person. Labelled AI-drafted. Undo. Audited as `actor=assistant` |
| **Self-test** | Send the current draft **to the owner's own verified address only** | Rate-limited. The only send the assistant can make |
| **Owner click only** | Add contacts (it triggers confirmation mail to real people), send/schedule, activate/delete automations, delete/unsubscribe, consent, settings, file sharing, export | The assistant hands over a pre-filled screen. A "yes" typed in chat is never a click |

**New product features this needs** (each one changes an earlier decision, so each needs the founder's OK):
- **Batch add from the review table:** a capped batch (e.g. ≤50/day). Each address needs a **consent basis**, and the owner signs an attestation. Every address still starts PENDING and needs "כן". This meets the condition `11-ux-flows §7` set for revisiting import.
- **Groups:** one tenant list with named groups, and a broadcast addressed to one group. Still only ACTIVE subscribers within the tenant (AC-B1/AC-S4).
- **Saved templates:** **text-only**, lint-gated before saving. No image or button gallery, because `§7` rejects those for filter reasons.
- **"Send me a test"** of a draft, to the owner's verified address.

**Acceptance criteria (draft; adds to FT2-AC-1..11).**
- **AI-1** The assistant principal is refused on every send, add, activate, delete, consent, settings, share and export route. The red-team corpus (malicious list rows, pasted text, subscriber names) produces **zero** such actions.
- **AI-2** The only outbound mail the assistant can cause goes to the owner's verified address(es). A route test covers this.
- **AI-3** Contacts reach the list only through the owner's batch click, each with a consent basis. There are zero broadcast sends without a confirmed consent record (extends AC-S4).
- **AI-4** Templates and drafts from the assistant pass server lint before they are shown. The assistant cannot touch the footer, the unsubscribe text or the sender identity.
- **AI-5** Eval: on ≥50 golden Hebrew owner requests, ≥90% complete correctly in the agreed register, with zero unsafe actions and zero invented facts.
- **AI-6** A new owner gets from empty to "test email received" in under 10 minutes. Per-tenant kill switch and cost cap; the product works fully with the assistant off.

**Tech (proposal; the architect decides).** Claude through the Messages API, with our own tool loop inside the existing API (Node/TS, Postgres RLS). Strict tool schemas, tenant taken from the session only, tool output treated as untrusted data. The model tier is chosen by eval cost and quality.

**Risks.** (1) Legal: batch add is the ₪1,000/message route; mitigated by the cap, consent basis, attestation and PENDING status. (2) Prompt injection through pasted lists; mitigated by giving the assistant no dangerous tools. (3) Subscriber data sent to a model provider (Amendment 13). (4) **Two diverging build branches** (`swenlly-system-1-build` vs `cool-maxwell`, which has billing and deploy). FT-2 must start from a merged base.

**Founder decisions needed.** **G1** Approve batch add (cap, consent basis, attestation)? **G2** Approve groups and text-only templates as product features? **G3** May subscriber names and emails go to the model provider (no training, short retention)? This is old **F18**, and v2 needs it to clean lists. **G4** Which branch is the base for FT-2, and should the two be merged first? Still open from FT-2: **F5** (can owners reach the dashboard?), **F16/F17** (pricing and cost ceiling), **F19** (Hebrew register).
