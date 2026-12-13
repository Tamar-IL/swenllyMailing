# Swenlly — Product Docs Index

> **This repository = System 1 (the email-marketing platform), `docs/01`.** System 2
> (standalone file-sharing) now lives in its own repo, **`swenllyShare`** — build it there.
> See `docs/05-kickoff-brief.md` to start the build here.

**Swenlly** is a filter-proof email-marketing and file-distribution platform for the Israeli
Haredi market, where kosher internet filters (NetFree / Rimon / Netspark) whitelist domains,
kill public links, and strip images — breaking every link-centric ESP (Mailchimp, Brevo,
MailerLite). Swenlly's bet: **email is the one transport that reliably passes the filter**, so
the product automates both directions of it — inbound (people email a per-customer address to
*subscribe* or to *request a file*) and outbound (broadcasts and file delivery that actually
land inside the filter). It serves two distinct blocked audiences with different delivery
mechanics — **email-only** users (Google services only → private Google Drive share, no Google
account needed via email-OTP) and **filtered-internet** users (NetFree etc. → a Zoho WorkDrive
public link, the one public-link type that passes) — from a single platform-owned domain with
per-customer inbound addresses, and a *central* platform-owned Google Drive + Zoho WorkDrive
(no per-customer OAuth by default). Double opt-in is the default because Israel's anti-spam law
carries ₪1,000-per-message statutory damages.

---

## Reading order

**Product & discovery:**
1. **`00-README.md`** (this file) — product summary, reading order, precedence rules.
2. **`01-prd-email-marketing.md`** — the email-marketing platform PRD: the subscriber list, the
   double-opt-in auto-subscribe automation, filter-safe broadcasts, and the two-button file
   auto-share automation. This is the flagship product.
3. **`06-prd-subscription-billing.md`** — the monthly subscription model: plans, recurring
   payment, quotas, dunning, filter-proof billing, and the billing safety invariants.
4. **System 2 (standalone file-sharing)** now lives in the separate **`swenllyShare`** repo
   (built on the same filter-proof principle; shares this discovery record).
5. **`docs/research/00`–`08`** — the validated discovery record. `00` (synthesis),
   `04` (refined problem model), `06` (integration architecture), `07` (feasibility verdict)
   are the load-bearing ones; `01`/`02`/`03`/`05` hold the detail.

**Design & the build record** — see **`docs/design/README.md`** for the full index (architecture,
UX flows, advisor memo, orchestrator decision record, data model, visual system).

**Once the build exists** (System 1 is built — read these against the running code, not before):
5. **`../README.md`** (repo root) — what was built, how to run it from a fresh clone, the
   acceptance-criteria status table, and what is not proven yet.
6. **`30-runbook.md`** — every environment variable, the DNS/provider setup checklist, the
   scheduling gap that must be closed before launch, storage-account failover, and known limits.
7. **`31-decisions-log.md`** — an ADR-style index of every material decision, including the six
   open founder questions (F1–F6).
8. **`32-api.md`** — the dashboard HTTP API as built, derived from the route manifest and the
   handler code, not from the UX doc.
9. **`progress.md`** / **`lessons.md`** — the append-only build log and the regression-lesson
   ledger (`CLAUDE.md` §7's self-improving loop).
10. **`review/20-appsec.md`, `21-code-review.md`, `22-red-team.md`** — the Step-4 proof-gate
    reports. Read these as a snapshot of the codebase **at the time each gate ran** — several of
    their findings were fixed afterward; `31-decisions-log.md` §H/§I tracks which.

**Future tracks** (briefs only — not in the current build; see **`docs/product/README.md`**):
11. **`product/40-ft1-domains-per-customer.md`** — FT-1, a domain for every customer.
12. **`product/41-ft2-drafting-assistant.md`** — FT-2, an AI assistant that drafts and never sends.
    These are PM briefs for a later design gate. They rank below the PRDs and may only make the
    safety/consent invariants stricter (precedence rule 5).

---

## Precedence rules (which document wins when they disagree)

Discovery was iterative; later documents corrected earlier ones. When two sources conflict,
the **higher** rule here wins:

1. **The PRDs (`01-prd-email-marketing.md`, `06-prd-subscription-billing.md`) win over all
   research docs.** They are the committed product definition; research is the evidence base
   behind them. Where the billing PRD and `01-prd` touch the same behavior, `01-prd §9`'s safety
   & consent invariants win — billing never weakens them.
2. **Founder decisions locked on/after 2026-09-07 win over any research doc.** Specifically:
   the platform owns one domain with per-customer inbound addresses (Mailgun); files live in
   the platform's central Google Drive + Zoho WorkDrive; **no per-customer OAuth by default**;
   outbound sends from the platform domain via **Brevo** for the MVP; double opt-in (reply
   **"כן"**) is the default consent flow; the founder holds a **paid Zoho plan** (WorkDrive API
   available). These supersede the earlier "connect your own Google account" assumption in
   `04 §Auto-join`. **Sending model (founder 2026-09-07, final):** send from the platform
   domain with `From` = owner's name and `Reply-To` = owner's email; **if the customer added
   their own domain, send from that domain.** Owner's own Gmail is not the default.
   **Business model (founder 2026-10-25):** subscription model with **monthly payment** — flat
   monthly plans per customer, tiered by limits (`06-prd-subscription-billing.md`).
3. **`06-integration-architecture.md` and `07-feasibility-verdict.md` win over `00`–`05`**
   for architecture, delivery lanes, and buildability — they validate the refined model. `06`
   explicitly states it supersedes `04`'s per-customer-OAuth assumption; `07` records the GO.
4. **`04-refined-problem-model.md` wins over `00`–`03`** on audience and delivery mechanics
   (the two-audience split and the two-button file-share pattern come from the founder's real
   filter spike).
5. **`03-security-privacy-risks.md` is authoritative for the safety/consent controls** (DMARC
   gate, double opt-in, allowlist-or-confirm, rate limits, audit log). No PRD may relax these;
   a PRD may only make them stricter.

**Unresolved items are carried as Open Questions inside each PRD, never silently resolved.**
The quality gates (QA, eval, code-review, critic) check work against the **Acceptance
Criteria** sections of `01-prd-email-marketing.md` and `06-prd-subscription-billing.md`.
