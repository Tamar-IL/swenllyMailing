# FT-2 Build Plan: Assistant + Import + Groups + Templates

**Source:** `42-ft2-assistant-v2-prd.md` (approved v5) · **Date:** 2026-12-13 · **Branch:** `claude/inspiring-cerf-32488n`
**Rule:** each phase is "done" only after it has run, its tests pass, and its gate has passed. Commit, push and add a progress note after every chunk.

**Order principle:** first the **deterministic features** (they work without the AI and are the base the AI stands on), then the **AI layer** on top. The AI is a conversation over tools that already exist and are tested.

| # | Phase | Work | Owner agents | Gate |
|---|---|---|---|---|
| **0** | **Design gate** | Architecture: the assistant service and the LLM gateway, the server-side PII gate, tool allow-list result schemas, the assistant principal + capability boundary, setup-state model, conversation store, import pipeline + file scanning, groups/templates data model. UX + visuals: AI-first onboarding, floating bubble, chat cards, import review table, groups, templates, manual ⇄ AI switch. Advisor: the legal question (confirmation email to imported addresses), Amendment 13 for chat text, model and cost envelope. | software-architect, product-designer, ui-visual-designer, advisor | Architecture review + design review |
| **1** | **Import** (no AI) | Upload → type/size limits + safe parse (CSV/XLSX) → normalise/validate → column mapping → review table → permission tick → PENDING + paced confirmation; suppression of unsubscribed/bounced/complained; audit; CSV-injection-safe export | database-engineer, backend-engineer, frontend-engineer, appsec-engineer | QA + AppSec (file upload is untrusted input) |
| **2** | **Groups + templates + "send me a test"** | Groups schema + RLS, membership rules, broadcast-to-group in `materialize`; text-only templates (lint at save, locked footer outside them); test send to the owner's verified address | database-engineer, backend-engineer, frontend-engineer | QA (incl. cross-tenant isolation + AC-S4 for groups) |
| **3** | **Setup state + manual setup** | One setup-state model (checklist steps) that both paths read and write; the manual setup screens; no lost progress | backend-engineer, frontend-engineer | QA e2e |
| **4** | **Assistant core** | Messages-API tool loop; server PII gate on chat input (addresses/phones → import pipeline); tools that return counts/enums/IDs only, validated against an allow-list schema (fail closed); assistant principal refused on all owner-only routes; conversation persistence; kill switch + per-tenant cost cap | ai-llm-platform-engineer, prompt-engineer, backend-engineer, trust-safety-engineer | Code review + canary payload test (AI-2) |
| **5** | **Assistant UX** | AI-first onboarding as the default for new users; floating bubble on every screen; app-rendered cards (the review table never passes through the model); resume conversation | frontend-engineer, ui-visual-designer | Design review, axe (WCAG AA), RTL, mobile |
| **6** | **Proof gates** | QA → code-reviewer → eval-engineer (golden Hebrew set, ≥90%) → ai-red-team (injection via files/chat, canaries, capability boundary) → critic | qa, code-reviewer, eval, ai-red-team, critic | All AI-0..AI-7 + FT2-AC pass |
| **7** | **Docs** | Runbook (model key, kill switch, cost cap), API docs, decisions log, founder summary | technical-writer | — |

**Not deployed:** devops/platform (the existing deploy is reused), performance-engineer (unless import of large files measures slow), a new requisition (none needed).

**Blocked on the founder (does not stop the build):** F19 Hebrew register (Phase 6 eval), F16/F17 pricing and cost ceiling (Phase 4 cap value), F5 dashboard reachability, the legal question (blocks launch, not build). Needs at Phase 4: **an Anthropic API key** for the server.
