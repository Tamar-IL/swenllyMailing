# Kickoff Brief — Swenlly System 1 (Email-Marketing Platform)

The instruction that starts the build, kept so any agent joining later reads what was actually
asked rather than inferring it.

## The instruction
Build **Swenlly System 1 — the filter-proof email-marketing platform**, as specified in
`docs/01-prd-email-marketing.md`. Read in this order first: `CLAUDE.md` → `docs/00-README.md`
→ this brief → `docs/01-prd-email-marketing.md` → `docs/06-prd-subscription-billing.md` →
`docs/research/`.

**This is not a greenfield brief.** Discovery is complete and validated (audience, the founder's
real filter spike, and the API-feasibility spikes). Build what is specified; where you believe a
decision is wrong, **say so and wait** — do not silently build something else.

**Skip Step 0 and Step 1 of the orchestration protocol.** Intake and discovery are done — that
is what `docs/` is. Start at **Step 2 (Design gate)**: product-designer + ui-visual-designer
define the screens (the dashboard, the subscribe/confirm emails, the two file-share buttons),
then build to the PRD's acceptance criteria, running the proof gates (QA, code-review,
eval where the automations' output quality matters, trust-safety, AI red team on the
inbound-email attack surface, critic).

## Locked decisions (do not relitigate)
- **Audience & bet:** email is the filter-proof transport; two audiences (email-only → private
  Drive share; filtered-internet → Zoho public link). See `docs/research/04`.
- **Architecture:** one platform domain + per-customer inbound addresses (Mailgun); files in the
  platform's central Google Drive + Zoho WorkDrive; **no per-customer OAuth by default**;
  reactive auto-duplication past the Drive share cap. See `docs/research/06`, `07`.
- **Consent:** double opt-in (reply **"כן"**) is the default; ₪1,000/msg law. Safety invariants
  in `docs/research/03` may only be made stricter.
- **Sending model (founder, 2026-09-07 — resolves PRD 01 §11 Q1):** send from the **platform
  domain**, with the `From` showing the **owner's name** and `Reply-To` = the owner's email
  (default). **If the customer has added their own domain, send from that domain** (their
  DKIM + branding). The owner's own Gmail is **not** the default path.
- **Zoho:** founder holds a **paid Zoho plan** → WorkDrive API is available.
- **Outbound provider:** Brevo for the MVP; SES when volume requires.
- **Business model (founder, 2026-10-25):** **subscription with monthly payment** — one flat
  monthly plan per customer, tiered by active subscribers / broadcast sends / storage, billed in
  ₪ (VAT-inclusive) through an Israeli payment provider with tokenized recurring charges and
  emailed tax invoices. **Payment provider: UPAY (upay.co.il)** (founder, 2026-10-25) — its developer docs must be
  obtained from UPAY (the readme.io link first given is a different, crypto company). Own Google Drive
  connection is included on every plan. Spec + acceptance criteria: `docs/06-prd-subscription-billing.md`.
  Billing may never weaken a consent invariant (unsubscribe works in every billing state).

## Right-size the team
This is an AI-adjacent SaaS, not an LLM product. Likely agents: software-architect,
product-designer, ui-visual-designer, backend-engineer, frontend-engineer, database-engineer,
appsec-engineer (inbound email + PII + consent + payments), platform/devops (how it runs & ships),
qa-engineer, code-reviewer, trust-safety + ai-red-team (the inbound-email/spoofing surface),
technical-writer. Deploy the ones each stage needs; state which and why.

## First P0 spikes (from the research, do these early)
1. Stand up the platform domain with SPF/DKIM/DMARC; send a real broadcast into a filtered
   inbox and confirm it lands (the founder can test on a real filtered device).
2. Confirm the Zoho WorkDrive API creates a public link on the founder's paid plan.
3. Verify Google Drive visitor-sharing (no-Google-account open via email-OTP) on the chosen
   central account type; build reactive auto-duplication on the quota error.
4. **UPAY filter spike:** confirm UPAY's hosted payment page loads and completes a test charge
   on a real NetFree and Rimon device (`docs/06-prd-subscription-billing.md §10`). If it fails,
   raise it to the founder before building. Also budget the paid Brevo tier / SES: paid plans
   outgrow the free 300/day on day one.

## How to work
Plan your own sprints. Build one phase at a time; a phase is not "done" until you have actually
**run it** and shown it works. Commit + push after every chunk; append a 3-line note to
`docs/progress.md`. Run the proof gates before calling anything done.
## Design bar — NON-NEGOTIABLE (founder's top priority)

The UI/UX must be **world-class and international-standard.** This is the founder's #1 priority
— the team owns that bar and must not under-invest. Treat design as a first-class workstream,
not a finishing touch.

- **Design gate before engineering.** Deploy **product-designer + ui-visual-designer** first.
  Produce a real visual contract — `docs/03-design-language.md` + `docs/design-tokens.css`
  (color, type, spacing, radius, shadow, motion, components) — and validate it BEFORE building
  screens. Hold it to the standard of the Conductor's `docs/design-system.md`.
- **Hebrew-first & RTL-first.** This is a Hebrew product for an Israeli audience. RTL layout,
  Hebrew typography, and Hebrew copy are first-class from the first screen — never bolted on.
- **Audience-appropriate aesthetic.** Clean, calm, trustworthy, highly legible for a
  non-technical Haredi audience. Restraint over flash; the "invisible magic" must feel
  effortless and dependable. Light + dark, both first-class.
- **Accessibility (WCAG AA)** and **mobile-first responsiveness** are requirements, verified
  with a real audit (e.g. axe), not assumed.
- **The critic + a design-review gate check visual quality before anything ships.** A screen
  that isn't world-class fails the gate and gets redone.
