# PRD — FT-2 v5: Swenlly Assistant (AI-first setup; the app handles data; the owner presses the big buttons)

**Status:** APPROVED v5 (founder, 2026-12-13); build plan in `43-ft2-build-plan.md` · **Date:** 2026-12-13 · **Evidence:** `research/09`
**Builds on:** `docs/product/41-ft2-drafting-assistant.md` (build branch). **INV-AI-1 is kept:** *the assistant prepares; only the owner commits*, enforced by server permissions and never by the prompt. v3 adds **INV-AI-2** (no recipient data reaches the LLM) and **AI-first onboarding**, following the founder's direction of 2026-12-13. The PRD `01 §9` invariants apply and may only get stricter.

**What already exists (build branch).** Composer + filter lint + `שליחה` modal + 60-second cancel · single-address manual add (consent evidence → PENDING → "כן") · subscribe self-test. Not built: bulk import, groups, templates, configurable automations (`11-ux-flows §7`). No LLM code.

## 1. Goal
The owner speaks plain Hebrew. The assistant guides setup end to end: **① recipients (file upload) → ② groups → ③ email template → ④ test email to the owner**. The owner stays in the chat throughout, and results show as app-rendered cards. **The LLM is the conversation and reasoning layer. It is not the data-processing engine and not the authority that runs sensitive operations.**

## 2. INV-AI-2: strict separation of app logic and the LLM
| Application code only (no LLM) | LLM only |
|---|---|
| Upload, malware/type/size scan, parse (CSV/XLSX), extract, clean, normalise and validate addresses; build the **review table**; store recipients; permissions; owner-confirmation gates | Understand the request; run the conversation and the setup steps; explain results; point to the next step |

- **The LLM receives only a minimal result object** with no personal data: `{file_valid, processing_status, recipients_extracted, invalid_count, duplicate_count, error_code}`. It contains counts, enums, opaque IDs and fixed error codes only. **No free-text strings from data** (file names, cell values, parser messages).
- **The review table is rendered by the app, directly from our database, into the chat UI.** It never passes through the model. The LLM only knows "a table with 214 valid rows is shown".
- **The chat input is a data gate (founder, 2026-12-13).** The assistant **never asks** for personal data in chat. It always directs recipients to the upload / "add recipients" card. The owner may still type or paste anything, and what they write about themselves is their own choice. **But a contact list pasted into chat is taken by the app and never given to the LLM:** email addresses and phone numbers are detected deterministically **on the server, before any LLM call**, diverted into the import pipeline, and replaced with a placeholder ("[3 addresses received]").
- **Read tools return aggregates only:** counts per status or group, bounce categories. They never return an address, a name, or a per-recipient row. The owner sees recipient-level detail on app screens only.
- **Other paths covered:** LLM-facing error messages are fixed codes. Our server logs that contain recipient data are never part of the model context. Prompts are cached without tenant data.
- **Groups:** the LLM may suggest *group names*. Assignment is done by the app, using rules the owner picks (per file, per column value, or manual selection on the app's table). The LLM never sees members.
- Adding recipients to the real list remains an **explicit owner click** on the review table (INV-AI-1).

## 3. AI-first onboarding
- **Every new user starts in the assistant.** It is the first and only screen of setup, with a visible **"הגדרה ידנית" (Manual setup)** button.
- **A floating chat bubble on every screen** reopens the assistant with one click, including after switching to manual setup.
- **No lost progress:** setup state (checklist steps, uploaded files, drafts, groups) is stored as **app state in the database, not in the chat**. AI and manual setup read and write the same records. Switching in either direction continues where the owner stopped.
- **Resume anytime:** the conversation is stored per tenant on the server and reopens where it left off. It is safe to store because it contains no recipient data, by construction.

## 4. Capability tiers (enforced in code; the "big" actions are not tools the assistant has)
**Read** (aggregates only) · **Prepare** (drafts, templates, group names, start an import; can be undone; audited as `actor=assistant`) · **Self-test** (send a draft to the owner's verified address only) · **Owner click only** (add recipients, send/schedule, activate/delete automations, delete/unsubscribe, consent, settings, file sharing, export). A "yes" typed in chat is never a click.

## 5. Acceptance criteria (adds to FT2-AC-1..11)
- **AI-0** No assistant message ever asks the owner to type a recipient's personal data. Eval check over the golden set and red-team transcripts.
- **AI-1** The assistant principal is refused on every send, add, activate, delete, consent, settings, share and export route. The red-team corpus produces zero such actions.
- **AI-2 (canary)** A file seeded with canary addresses and names → **every** request to the LLM provider is captured and contains zero canary strings, including after parse errors, invalid files and retries. Also run with canaries pasted into the chat.
- **AI-3** Every tool result validates against an allow-list schema (counts, enums, IDs only). A result with any other field fails closed.
- **AI-4** The only outbound mail the assistant can cause goes to the owner's verified address(es).
- **AI-5** Contacts reach the list only through the owner's click, each with a consent basis, starting PENDING. Zero sends without a confirmed consent record (AC-S4).
- **AI-6** New user → the assistant is shown first. Manual ⇄ AI switching mid-setup loses nothing (e2e test). The bubble appears on every authenticated screen.
- **AI-7** Eval: ≥90% of ≥50 golden Hebrew requests complete correctly, with zero unsafe actions. Empty account → test email received in under 10 minutes. Kill switch and cost cap; the product works fully with the assistant off.

## 6. New product features (founder-approved 2026-12-13; built deterministically, usable without the AI)
- **Import (Mailchimp-style, G1).** Upload a CSV/XLSX file → the app scans and parses it → map the columns (email, name, optional group) → a review table → the owner ticks **"the people in this file agreed to receive mail from me"** and clicks Import. Every new address starts **PENDING** and gets the standard "reply כן" confirmation, paced by the existing sender. **Never re-invited:** anyone UNSUBSCRIBED, hard-bounced, complained about or already ACTIVE/PENDING. Invalid and role addresses are rejected. The import, the tick and the file hash are audited. The click is the owner's own (INV-AI-1).
- **Groups (G2).** Named groups inside the tenant's one list. Members join by import column, by an owner-picked rule or manually. A broadcast goes to *all* or to *one group*, and it is still ACTIVE subscribers only, tenant-scoped (AC-B1/AC-S4).
- **Templates (G2).** Saved **text-only** email bodies, lint-gated at save. They exclude the locked footer, unsubscribe text and sender identity, so a template can never override them.
- **"Send me a test"** of any draft or template, to the owner's verified address only.

## 7. Decisions
- **Resolved (founder, 2026-12-13):** G1 yes (import like Mailchimp) · G2 yes (groups + templates) · G3 no recipient data to the LLM · chat paste rule (§2) · G4 branches merged.
- **Before launch (advisor/legal):** does a "reply כן" confirmation sent to *imported* addresses count as an advertisement under Amendment 40? This decides whether import ships with the confirmation email as specified, or with a different first contact. Build proceeds; launch waits for the answer.
- **Carried over:** F5 (can owners reach the dashboard?), F16/F17 (pricing and cost ceiling), F19 (Hebrew register, which the eval golden set needs).
