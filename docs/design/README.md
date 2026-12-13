# Design Docs — Index

The Design-gate (Step 2) and build-time design record for Swenlly System 1. Read
`docs/00-README.md` and `docs/01-prd-email-marketing.md` first — everything here builds on those
and defers to them on product scope (see `00-README.md`'s precedence rules).

| Doc | Owner | What it is | Read it for |
|---|---|---|---|
| **`10-architecture.md`** | software-architect | The system shape: stack decisions and rejections, the module/boundary map, the five-port provider layer and its fakes, the Sharing Engine algorithm, forced-RLS multi-tenancy, inbound webhook security, auth/config/secrets, the nine build phases, and §12's concerns for the founder. | The single most load-bearing document in this list — nearly everything else either implements or reacts to it. |
| **`11-ux-flows.md`** | product-designer | Every RTL Hebrew screen, the eleven mail templates, and the self-test's design as the answer to "invisible automation" (PRD §10 risk 3). | What the dashboard and every outbound email are supposed to say and look like. **`docs/32-api.md` documents the wire contract as built** — where the two disagree, the API doc (derived from code) wins. |
| **`12-advisor-memo.md`** | advisor | Five pre-build, hard-to-reverse calls: Drive account type, Drive OAuth scope/CASA, central-account single-point-of-failure, data-controller/legal obligations, and the NetFree-whitelisting risk — each with a recommendation, a reversal-cost analysis, and a cheap live test that would settle it. | Why the Google/Zoho integration is shaped the way it is, and the three 30-minute live tests still outstanding (see `README.md` §6 at the repo root). |
| **`13-orchestrator-decisions.md`** | orchestrator | Binding answers to every concern raised by the advisor and by architecture §12, across eight rounds as the build progressed — resolved-without-founder-input decisions, questions carried to the founder (F1–F6) under a stated default, and the live-credential item list. | The **primary source** for `docs/31-decisions-log.md`'s ADR-style index — read the decisions log first for a summary, come here for the full reasoning behind any one row. |
| **`14-data-model.md`** | database-engineer | The 28 tables, the two RLS traps (foreign keys bypass row security; views run with owner rights) and how they're closed, the subscriber/file-copy/broadcast state machines, and a table mapping every acceptance criterion to the schema mechanism that enforces it. | How the invariants are enforced *in the database* rather than trusted to application code — the "silently wrong success" failure mode this product is built to avoid. |
| **`15-visual-system.md`** | ui-visual-designer | The RTL-aware design tokens, typography, and component visual rules. | Pixel/token-level detail behind the UX flows. |
| `16-deploy.md` | Deploy shape: one image, two roles, blob durability, backups, health checks, restore drill. |
| `17-drive-connection-architecture.md` | Customer-connected Google Drive tier: OAuth/PKCE, token custody (envelope encryption, `swenlly_secrets` role), lane resolution, fallback, fake Google server. |
| `18-drive-connection-ux.md` | The same tier's experience: Settings states, honest account-type note, failure states, Hebrew copy. |

## Reading this alongside the build

- **The advisor memo and the orchestrator decisions overlap by design** — every advisor
  recommendation that became a binding build decision has a row in `13-orchestrator-decisions.md`
  (ids `ADV1`, `ADV3`, `ADV4`, and founder questions `F3`/`F4`). The advisor memo is the *why*;
  the decision record is the *what got built*.
- **These documents describe the design as proposed at the Design gate.** Several things changed
  during the build in response to what engineers, QA, the AI Red Team, and code review actually
  found — most visibly, `10-architecture.md` §6.2 carries a dated amendment (2026-09-08, after
  RT-01) that materially tightens the DMARC auth-gate rule beyond what the original section text
  says. Where a design doc and the shipped code disagree, **the code wins** and the disagreement
  should be flagged — `docs/31-decisions-log.md` is where that reconciliation is tracked.
- For what was actually built, how to run it, and its acceptance-criteria status, start at the
  repository root `README.md` instead of here.
- `19-advisor-ses.md` — Advisor memo on Amazon SES as outbound provider (FD-3): GO with conditions, cost table, integration shape, build scope, founder steps.
