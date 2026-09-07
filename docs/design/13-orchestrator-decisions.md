# Orchestrator Decision Record — Design Gate

Binding answers to every concern raised by the advisor (`12-advisor-memo.md`) and the architect
(`10-architecture.md §12`). Build agents follow this file; where it says **FOUNDER**, the item is
carried to the founder unresolved and the build proceeds under the stated stricter default.

**Governing rule** — `00-README.md` precedence rule 5 + PRD §9: the safety/consent invariants in
`docs/research/03` may only be made **stricter**, never relaxed. Every "resolved" row below is
either strictly stricter than the PRD, or the only reading under which an acceptance criterion is
implementable at all. Nothing here relaxes a control.

---

## Resolved by the orchestrator (build this; no founder input needed)

| # | Concern | Decision | Why this is not a founder question |
|---|---|---|---|
| A2 | Transactional mail needs a machine `Reply-To` | **Build it.** The locked `Reply-To` = owner rule governs **marketing broadcasts** — it exists for owner branding and replies. System mail (confirm / welcome / file delivery) uses `cust-<id>+confirm-<tok>@` / `+file-<tok>@` so the automation loop can close, with the owner's name still in `From`. | A "כן" reply that lands in the owner's mailbox cannot activate a subscriber. Under the literal reading AC-S2 is unimplementable, so this is the only reading in which the locked model works at all. |
| A3 | PRD Flow C dropped `research/03`'s allowlist-or-confirm; precedence rules appear to conflict | **Build the stricter reading.** Per-tenant `unknown_requester_policy`, default **`confirm`**: a confirmed subscriber or allowlisted address gets the file immediately; a genuinely unknown address gets a "reply to receive" confirmation first. | `00-README` rule 1 (PRD wins) is **scoped by** rule 5 (`03` is authoritative for safety controls, no PRD may relax them) and by PRD §9's own "stricter only" clause. The rules do not actually conflict — rule 5 is the narrower, controlling one. AC-F7 still asking for "allowlist/confirm status" confirms the control was meant to survive. Closes the one hole the share-to-verified-From property does not: a **leaked or forwarded `+file-` token**. |
| A5 | Does "retire the old copy" (PRD §8) mean revoke? | **Retire = no new shares on that copy.** Existing viewers keep working; nothing is revoked. | Revoking would strip access from everyone who already received the file, contradicting AC-F5's promise that a requester always receives a working share. |
| A7 | Complaint handling unspecified | **Spam complaint → UNSUBSCRIBED immediately + permanent suppression.** | Stricter than the PRD, which is permitted. Justified by the shared-sending-reputation risk (`research/06 §5.4`) that the platform-domain model creates. |
| A6 | AC-F4's "~20 MB attachment" is above real provider limits | **Threshold is config, not a constant.** `ATTACHMENT_MAX_BYTES` defaults to 15 MB and is reconciled against `outboundMail.senderCapabilities()` at live bring-up. | Base64 inflates ~33%, so a 20 MB file is ~27 MB on the wire against a commonly ~10 MB request cap. The PRD says "~20 MB"; honoring the tilde is engineering, not a scope change. **The live number is reported to the founder.** |
| A4 | AC-S3 (retain raw proof) vs §9 (short retention on raw inbound) | **Build both.** The two consent-bearing messages are copied into `consent_records` with a configurable legal-proof retention; **all other** raw inbound bodies purge on a short TTL. | Both requirements are satisfiable at once; only the *period* is contested. See F4 below for the part that is genuinely the founder's. |
| A12 | Own-domain sending: locked as a decision, absent from MVP scope | **Seam only.** Sender-identity resolution + the settings column exist; domain onboarding, DNS guidance and DKIM provisioning are not built. | PRD §6 does not list it in the MVP and it has no acceptance criterion. Building it unasked would widen the thin slice. |
| A9 | Login and password reset must be link-free | **Code-based auth, no HTTP links in any email we send.** | Forced by the product thesis: a link on an unwhitelisted domain does not load. A login flow that assumes links work is the exact failure this product routes around. |
| A13 | Plus-addressing may not survive every client | **Parser accepts both `+` and `-` as the separator, case-insensitively.** Measure survival in the live run. | Cheap defensive parsing now; the measurement is a live-credential item. |
| ADV1 | Central Drive identity | **A real Google user account with the `drive.file` scope only.** Never a service account (zero Drive storage quota since 2023-06-01); never `drive` or `drive.readonly`. | Advisor lesson, on file in `docs/lessons.md`. Strictly safer and factually forced. |
| ADV3 | NetFree de-whitelisting must be a config change | **`DeliveryLane` interface, all three lanes built in the MVP, uniform result object, per-tenant selection + global kill-switch with a test that flips it.** A raw provider URL is never the contract. | Advisor lesson. The alternative is a rewrite when the #1 external risk fires. |
| ADV4 | Central-account single point of failure | **Stay shardable without sharding:** `storage_accounts` table from the first migrations, credentials resolved per account row, provider ids never used as durable file identity. | Advisor lesson. The whole bill is one table + one indirection + one naming rule. |

## Carried to the founder (build proceeds under the stated default)

| # | Question | Default being built | What changes if the answer differs |
|---|---|---|---|
| **F1** | **AC-B3 reply-based unsubscribe is not implementable under the locked sending model** — `Reply-To` = owner means "הסר" lands in a mailbox we do not read. | Keep the lock. **Add** a pre-filled `mailto: cust-<id>+unsub-<token>@` button (link-free, same pattern as Button B) + an RFC 8058 `List-Unsubscribe` header, **and** a one-click "mark unsubscribed" in the dashboard for replies that reach the owner directly. | If the founder prefers, relax the `Reply-To` lock for broadcasts only and read unsubscribes directly. The additive default satisfies AC-B3's substance either way, so this does not block. |
| **F2** | **AC-F4 contradicts PRD §2 and §6.** AC-F4 requires the large-file lane to open for a recipient with **no Google account**; §6 lists that exact case as a deferred gap; §2 defines the email-only audience as Google-services-only. | Build the single code path (`permissions.create` to the DMARC-verified From). Mark AC-F4's no-Google-account half **live-credential-only and currently UNCONFIRMED**. | Amend AC-F4 to the Google-account path and split the gap out as a deferred AC-F4b. Does not change a line of code — only what QA is allowed to claim. |
| **F3** | **Google Drive account type** (PRD §11 Q2) — personal Gmail vs Workspace. | Account-type-agnostic code; `storage_accounts` makes the choice a row, not a rewrite. | Advisor recommends **Workspace**, because visitor sharing appears Workspace-admin-gated and a personal account has no support channel for a platform-wide SPOF. Migrating later changes every Drive file id and **silently kills every already-issued share** — so this is cheap now and expensive later. |
| **F4** | **Consent-record retention period** (PRD §9 + Amendment 13). | Config default **7 years** for consent records; short TTL for all other raw inbound. | A legal answer, not an engineering one. Registration is **not** a blocker (Amendment 13 abolished it) but retention and security duties are live. |
| **F5** | **Can the customer (the buyer) reach the dashboard at all?** Nothing in the PRD says whether the buyer is behind the same filter they are sending into. | Build the web dashboard as specified. | If a meaningful share of buyers is filtered, `app.swenlly.com` needs its own per-vendor whitelisting (the same manual process `research/08` flags for the embed page — **not on the P0 spike list**), or we need an email-only management surface, which is an uncosted scope item. **The architect and I both rate this the highest-value unknown.** |
| **F6** | **Brevo tier** (PRD §11 Q1, still open). | Paced sending designed in; the dashboard reports progress honestly. | On the free tier (300/day) one broadcast to 1,000 subscribers is a **four-day** operation. MVP item 3 is not a one-click experience until a paid tier is chosen. |

## Live-credential items (cannot be closed in this environment — QA must not claim them)

`AC-B2` (real DMARC alignment on a received message) · `AC-F4`'s no-Google-account half ·
`AC-F1`'s "the Zoho link resolves" half · `AC-F5`'s real threshold · `AC-B5` event shapes ·
the payload-shape halves of `AC-I2`/`AC-I3`. Everything else closes against the fakes.

Plus the three 30-minute live tests the advisor named as gates on the *live* run, not the build:
visitor-sharing OTP (personal vs Workspace) · `files.copy` + `permissions.create` under
`drive.file` alone · an authenticated Zoho `POST /api/v1/links` fetched from a filtered path.
