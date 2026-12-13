# PRD — Swenlly Email-Marketing Platform

**Status:** Approved for build (Discovery complete and validated — see `docs/research/07`).
**Owner:** Product Manager · **Date:** 2026-09-07
**Precedence:** This PRD wins over all research docs; see `00-README.md` for the full order.
**Grounded in:** `research/00`, `03`, `04`, `06`, `07` (+ founder decisions locked 2026-09-07).

> **One-line thesis.** Every link-centric ESP is *functionally broken* inside the Israeli
> Haredi kosher-internet filter, which whitelists domains, kills public links, and strips
> images. **Email itself is the filter-proof transport.** Swenlly is a normal-feeling email
> marketing platform whose subscribe form and file links are replaced by *inbound email*, so
> it works where Mailchimp cannot — and it does so lawfully under a ₪1,000-per-message spam
> regime.

---

## 1. Problem

- The target audience runs **kosher-filtered internet** (NetFree / Rimon / Netspark) or is
  **email-only** (Google services only, no general web). Filters work on a **domain whitelist**:
  a Mailchimp campaign arrives as a wall of dead links and stripped images; a "click here to
  confirm / unsubscribe / view file" link on a random SaaS domain simply does not load; tracking
  pixels never fire. The link-centric web that every major ESP is built on **does not function
  here** (`research/01 §1`).
- The people who most need to reach this audience — small Haredi businesses, community orgs,
  yeshivot, content creators — **do not have a whitelisted custom domain** or the expertise to
  provision one. Today they hand-roll with Gmail + Make/Integromat, or buy the entrenched local
  incumbent **שלח מסר (Shlach Meser)**, which sells filter-visible 20 MB file mailings but not
  the automations (`research/00 §2`, `research/04 §2`).
- Doing this *wrong* is expensive and illegal: Israel's anti-spam law (Amendment 40) is an
  **opt-in** regime with **₪1,000 per message** in statutory damages, no proof of harm required
  (`research/01 §4`). A single careless blast to a few hundred people is six-figure NIS exposure.

**Why now:** the audience is ~1.45M people (14% of Israel), the fastest-growing segment in the
developed world, very young, with ~88% on personal email — reportedly their best-performing
digital channel *because it beats the filter* (`research/01 §1`).

---

## 2. Users

Two audiences on the recipient side; one buyer.

| Actor | Who | What they need |
|---|---|---|
| **Customer** (the buyer) | A Haredi business / org / creator who wants to build a list and send | A list they can grow without a working web form; broadcasts that land inside the filter; a way to distribute files to both recipient types; proof they stayed lawful |
| **Recipient — email-only** | Google services only (Gmail/Drive); no general web or external links | Receives broadcasts in the inbox; receives files as a **private Google Drive share** (opened inside Drive; **no Google account required** — email-OTP visitor access) or as a small attachment |
| **Recipient — filtered-internet** | NetFree/Rimon/Netspark: email + whitelisted sites | Receives broadcasts in the inbox; receives files via a **Zoho WorkDrive public link** — the one public-link type that passes NetFree — or a small attachment |

**Primary job-to-be-done:** *"From an address people can email, let me grow a consenting list
and deliver broadcasts and files that actually arrive inside the filter — without owning a
domain or touching Make."*

---

## 3. Goals & non-goals

**Goals**
1. Grow a subscriber list from **inbound email**, lawfully (double opt-in + consent log).
2. Send **filter-safe broadcasts** (image-light / link-light) that land in the inbox.
3. Distribute a file to **both** recipient audiences from one upload, via the two-button pattern.
4. Make the "invisible" inbox automations **legible and trustworthy** to a non-technical owner.
5. Never expose a private file to a forged request; never send marketing without proof of consent.

**Non-goals (MVP)**
- Open/click analytics (broken under filters — replaced by reply/bounce/delivery signals).
- Segmentation, A/B testing, drip automations, template gallery, landing pages.
- Per-customer Google/Microsoft OAuth (**explicitly out of the default** — see `research/06 §2`;
  survives only as the post-MVP "own account" power tier).
- Team seats / multi-user accounts.
- The non-profit "campaigning" compliance mode (fast-follow, flagged in `research/01 §4`).
- The standalone branded embed **file-sharing** product — that is `02-prd-file-sharing.md`;
  this PRD consumes its delivery engine but does not own the standalone product surface.

---

## 4. Feature set

### 4a. Table-stakes (assemble, do not invent — `research/01 §2`)
- Contact/list management (add, remove, view, consent status, tags optional-later).
- A simple broadcast composer that is **image-light / link-light by construction**.
- Reply-based unsubscribe (a link-based one would not load).
- SPF/DKIM/DMARC on the platform sending domain (via Brevo domain authentication).
- A legibility-first dashboard: subscribers, consent status, sends, delivery/bounce signals.

### 4b. Differentiator 1 — Inbox-driven subscribe (double opt-in)
Someone emails the customer's dedicated address with the subscribe intent → system sends a
confirmation → on confirm, they are added, a consent record is written, and a welcome is sent.
The *inbound email is the express consent*; the confirmation reply is the audit-grade proof.

### 4c. Differentiator 2 — Two-button file auto-share
The customer uploads a file inside the platform; the system auto-generates **two buttons** to
put in a broadcast:
- **Button A — Zoho WorkDrive public link** (for filtered-internet recipients).
- **Button B — "request by email"** (a pre-filled `mailto:` for email-only recipients) → the
  inbound request is verified (DMARC) → the file is **privately shared via Google Drive** to the
  requester's own address (or attached, if small) → auto-duplicated past the share cap → replied.

> The full standalone version of this capability (custom message text, expiry, the Swenlly
> branded embed page, the central-vs-own-account choice) lives in `02-prd-file-sharing.md`. In
> **this** PRD, file auto-share is scoped to the two buttons a customer drops into a broadcast.

---

## 5. User flows

### Flow A — Inbound subscribe with double opt-in
```
1. Recipient emails  cust-<id>+subscribe@<platform-domain>   (or the bare cust-<id>@ with
   the subscribe keyword "הצטרפות")  ──▶  Mailgun Route  ──▶  inbound webhook
2. AUTH GATE: require DMARC pass (from Mailgun's auth-results payload). Fail/absent → quarantine,
   no action.  RATE GATE: per-sender / per-customer caps; over limit → drop + dashboard anomaly.
3. INTENT = subscribe.  Write a PENDING subscriber row + a pending consent record.
   (NEVER add to the sendable list yet.)
4. Send a confirmation email: "reply כן to confirm."  [reply-based, because a link may not load]
5. Recipient replies "כן"  ──▶  inbound webhook  ──▶  match to the pending row.
6. Activate subscriber (status=active); write the confirmed consent record (sender, timestamp,
   raw inbound text of both the request and the confirmation); send the welcome email.
7. Unconfirmed rows expire on a short TTL (purge forged/never-confirmed sign-ups).
```
- **Default = double opt-in.** Configurable down to single confirmed opt-in (auto-add + immediate
  confirmation + reply-to-opt-out) per customer, but **double is the shipped default** given the
  ₪1,000/msg exposure (`research/01 §4`, `research/03 §3`).
- Subscribe-by-keyword to the bare catch-all is allowed **into the pending/confirm flow only** —
  double opt-in is the real gate, so a mis-parse cannot produce a non-consented send.

### Flow B — Filter-safe broadcast
```
1. Customer composes a broadcast (plain, image-light, link-light).  System warns on heavy
   images / raw external links that will die in the filter.
2. Segment = this customer's ACTIVE subscribers only (tenant-scoped; no cross-tenant read).
3. Send via Brevo from the platform domain (SPF/DKIM/DMARC aligned).  Reply-based unsubscribe
   footer in every message.  Per-tenant send log written.
4. Delivery/bounce/complaint signals stream back to the dashboard (no open/click pixels).
```

### Flow C — Two-button file auto-share
```
UPLOAD (customer, in-app):
  Customer uploads file F  ──▶  stored in the platform's CENTRAL store, under this tenant's folder
  System returns TWO buttons to paste into a broadcast:
    A) Zoho WorkDrive public link  (create-external-link via WorkDrive API)   [filtered users]
    B) mailto: cust-<id>+file-<opaque-token>@<platform-domain>                [email-only users]
       — the file identity is the TOKEN, minted by us, never the email body.

REQUEST (email-only recipient clicks Button B, sends the pre-filled email):
  1. Mailgun Route ──▶ webhook.  AUTH GATE (DMARC pass) + RATE GATE (per sender/customer/file).
  2. Resolve file F from the +file-<token> address (lookup, not body text).
  3. Deliver to the requester's OWN address:
        file ≤ ~20 MB  → attach directly to the reply
        larger         → Google Drive private share to that address (email-OTP visitor, no
                          Google account required)
  4. SHARING ENGINE: if the active Drive copy is near the share cap, auto-duplicate the file to a
     new Drive ID, retire the old copy, share the new one — transparently. (Detail in §8.)
  5. Reply to the requester with the file / the private-share link.  Audit-log every decision.
```
- **Sharing to the requester's own address is the anti-theft property:** a forged request can
  only ever share the file *back to the address in the DMARC-verified From* — an attacker cannot
  redirect someone else's file to themselves (`research/04 §Auto-share`, `research/03 §2`).

---

## 6. MVP thin-slice vs deferred

**MVP — IN (prove the whole seam end-to-end for one real customer):**
1. Platform domain + a per-customer inbound address provisioned via **Mailgun Routes**
   (`cust-<id>+subscribe@`, `cust-<id>+file-<token>@`, bare `cust-<id>@` catch-all).
2. **Inbound subscribe → double opt-in (reply "כן") → consent log → welcome.**
3. **One filter-safe broadcast** to active subscribers, sent from the platform domain via Brevo.
4. **Two-button file auto-share:** Button A (Zoho public link) + Button B (email-request →
   DMARC-verify → Drive private share **or** ≤20 MB attachment → reply), with **reactive
   auto-duplication** past the Drive share cap.
5. **A legibility-first dashboard:** subscribers + consent status, broadcasts sent, delivery/
   bounce signals, file-share audit trail, inbound anomaly flags.
6. **Monthly subscription billing** (founder 2026-10-25): plans, trial, tokenized recurring
   charge, quotas, dunning, emailed tax invoices — specified in `06-prd-subscription-billing.md`
   with its own acceptance criteria (AC-P/C/L/Q/X/FP/BD).

**Deferred (say so explicitly):**
- The Swenlly-branded **embed page** for files (P0 *dependency* is filter-whitelisting of
  swenlly.com; until then the raw Zoho link is the filter-passing fallback) → `02-prd`.
- Per-customer **"own Google/Zoho account / own domain"** power tier (`research/06 §2`).
- Open/click analytics; segmentation; A/B; drip; templates; landing pages; team seats.
- Non-profit campaigning compliance mode.
- Large file + recipient with **no Google account at all** — the one real gap; small slice, not
  an MVP blocker (`research/04 §File-size reality`).
- Scaling past Brevo's send tier / SES migration.

---

## 7. Acceptance criteria (testable — the QA/eval gate checks against these)

Each is written as a user-visible, verifiable outcome. IDs are stable for regression tracking.

### AC-INBOUND (addressing & auth)
- **AC-I1** An email to `cust-<id>+subscribe@` resolves to exactly that customer's tenant; an
  email to an unknown/unresolvable local-part is dropped and never acted on.
- **AC-I2** An inbound message whose Mailgun auth-results show **DMARC fail or DMARC absent** is
  quarantined: it produces **no** subscribe, **no** file share, and a dashboard entry — verified
  by sending a spoofed-From test message and asserting zero side effects.
- **AC-I3** Inbound webhook calls are rejected unless the Mailgun request signature verifies
  (an unsigned/forged POST to the webhook produces no action) (`research/03 §risk 6`).
- **AC-I4** Rate limits are enforced per sender, per customer, and per file; exceeding a limit
  drops further messages and raises a dashboard anomaly, without affecting other tenants.

### AC-SUBSCRIBE (double opt-in + consent)
- **AC-S1** A valid subscribe email creates a subscriber in **PENDING** state and sends a
  confirmation; the subscriber is **NOT** on the sendable list at this point (assert no broadcast
  can reach a pending subscriber).
- **AC-S2** Replying **"כן"** to the confirmation moves the subscriber to **ACTIVE** and sends a
  welcome; any other/absent reply leaves them PENDING.
- **AC-S3** A confirmed subscription writes a consent record containing: sender address,
  request timestamp + raw request text, confirmation timestamp + raw confirmation text. This
  record is retrievable from the dashboard as proof of consent.
- **AC-S4** No marketing/broadcast message is ever sent to a PENDING or unconfirmed address —
  provable from the send log against the consent log (zero sends without a matching confirmed
  consent record).
- **AC-S5** Unconfirmed PENDING rows are purged after the configured TTL (forged/never-confirmed
  sign-ups do not accumulate).
- **AC-S6** The consent default is **double opt-in**; a customer may switch to single confirmed
  opt-in, and the active mode is recorded per customer and shown in the dashboard.

### AC-BROADCAST
- **AC-B1** A broadcast can only be addressed to `subscribers WHERE tenant_id = self`; there is
  no code path by which customer A's broadcast reaches customer B's subscribers (cross-tenant
  isolation test).
- **AC-B2** Every broadcast is sent from the platform domain with SPF/DKIM/DMARC aligned
  (verified against the received message's Authentication-Results).
- **AC-B3** Every broadcast contains a **reply-based unsubscribe** instruction; a reply
  unsubscribe moves the subscriber to UNSUBSCRIBED and stops all further sends to them.
- **AC-B4** The composer warns the customer when a broadcast contains raw external links or heavy
  images likely to be blocked/stripped by the filter (a filter-safety lint).
- **AC-B5** Delivery, bounce, and complaint signals for a broadcast appear on the dashboard; a
  hard bounce suppresses the address from future sends.

### AC-FILESHARE
- **AC-F1** Uploading a file returns **both** a Button-A Zoho WorkDrive public link (resolves to
  that file) and a Button-B `mailto:` whose address carries the file's **opaque token**.
- **AC-F2** The file delivered by an email request is chosen **only** from the `+file-<token>`
  address, never from the email subject/body — a request whose body names a *different* file
  still receives only the token's file (body-injection test).
- **AC-F3** A DMARC-verified email request delivers the file **to the sender's own From address
  only** — a request cannot cause the file to be shared to any third address.
- **AC-F4** Files ≤ ~20 MB are delivered as a direct attachment; larger files as a Google Drive
  private share to the requester's address, openable by a recipient with **no Google account**
  via email-OTP (verified with a non-Google test address).
- **AC-F5** When the active Drive copy reaches the share cap, the system auto-duplicates to a new
  copy and shares from it; the requester always receives a working share, and no request fails
  with a raw quota error (simulated by forcing the quota-exceeded path). See §8.
- **AC-F6** Auto-duplication is **idempotent and serialized per (tenant, file)**: concurrent
  requests at the cap boundary never create more than one new copy per intent and never overshoot
  the ceiling (concurrency test).
- **AC-F7** Every share decision is written to the audit log (sender, DMARC result, allowlist/
  confirm status, file, tenant, timestamp) and is queryable as "who has received this file."

### AC-DASHBOARD
- **AC-D1** The dashboard shows, per customer: subscriber count by consent status, broadcasts
  sent, delivery/bounce signals, the file-share audit trail, and inbound anomaly flags — legible
  enough that a non-technical owner can confirm "the automation happened."
- **AC-D2** A customer can only ever see their own tenant's data (isolation, same test basis as
  AC-B1).
- **AC-D3** The dashboard shows the customer's plan, billing state, and usage vs limits — see
  `06-prd-subscription-billing.md` AC-BD1.

---

## 8. The Drive share-cap → auto-duplication requirement (behavioral spec)

Google's per-file direct-share ceiling is an **undocumented, velocity-based anti-abuse trigger**
(the founder observed ~350; the documented Workspace ceiling is ~600) — so the system **must not
hard-code a threshold**. Required behavior (from `research/06 §6`, `research/05 §1`, `research/07`):

- The Sharing Engine tracks, per (tenant, file), the active Drive copy and its share count in a
  `share_map` that is the **source of truth** (not the Drive folder).
- On each email-only share request it adds the requester as a viewer on the active copy. It
  **detects the `sharingRateLimitExceeded`-class quota error reactively** (and/or a conservative
  operating threshold with headroom), then provisions the next copy: `files.copy` → new Drive ID
  → retire old copy → share the requester on the new copy.
- The "near cap → duplicate" branch is **serialized per (tenant, file)** (advisory lock / queue)
  and **idempotent** (keyed on a copy-intent id) so concurrent requests cannot double-provision
  or overshoot.
- Re-sharing on a fresh copy is **paced**, not blasted, to avoid re-triggering the velocity
  trigger on the new file.
- Only the **email-only / private-Drive-share lane** hits this cap. The Zoho public-link lane
  (one link, unlimited openers) and the attachment lane have no per-recipient share.

---

## 9. Safety & consent controls (invariants — a PRD may only make these stricter)

From `research/03` and `research/06 §4`; **none may be relaxed**:

| Control | Where | Invariant |
|---|---|---|
| **DMARC pass required on inbound** | Auth gate | No subscribe and no file share ever acts on a DMARC-fail/absent message. |
| **Double opt-in before any send** | Subscribe action | Auto-add = auto-send-confirmation only; ACTIVE only on confirmation. Consent logged. |
| **File identity from token, not body** | File-request | The `+file-<token>` address selects the file; body text never does. |
| **Share to the requester's own address** | File-request | The file goes only to the DMARC-verified From; forged requests can't redirect it. |
| **Rate limits + anomaly alerting** | Rate gate | Per sender / customer / file; surfaces on the dashboard. |
| **Audit log every decision** | `audit_log` | Sender, DMARC result, consent/confirm status, file, tenant, timestamp. |
| **Webhook signature verification** | Ingest | Unsigned/forged inbound webhook POSTs are rejected. |
| **Short retention on raw inbound + pending rows** | Data | Purge unconfirmed sign-ups and raw intent-matching content on a short TTL. |

**Data-controller note:** subscriber PII and the share audit trail now live wholly in Swenlly's
store, making the **platform the primary data controller** for Israeli Privacy Protection Law /
Amendment 13 (`research/06 §5`) — retention/registration obligations sit with the platform.
Flag to advisor before launch.

---

## 10. Top risks

1. **NetFree whitelisting of the Zoho public link is a third-party policy we don't control**
   (`research/06 §7.1`, `research/07`). The entire filtered-internet lane rests on it. It tested
   positive in the founder's spike, but if it changes, that lane collapses to attachment-only.
   *Mitigate:* keep the delivery lane **pluggable**; re-verify and monitor continuously.
2. **Legal exposure under the ₪1,000/msg opt-in regime.** One misclassified "subscribe" or a
   bulk import = statutory damages. *Mitigate:* double opt-in as a shipped default and a product
   invariant, hard consent log, zero pre-confirmation sends (AC-S4).
3. **Usability of invisible automation** (Cagan "usable?" — the top design risk in
   `research/01 §1`). If owners don't trust the magic happened, or recipients don't understand
   "reply to get the file," adoption stalls regardless of engineering. *Mitigate:* obsessive
   legibility (the dashboard, plain-language confirmations); test with real Haredi users early.

*Secondary, tracked:* central-account single-point-of-failure (one Google/Zoho suspension = a
platform-wide outage; `research/06 §7.7`); shared sending reputation once on platform infra
(`research/06 §5.4`); Zoho download speed (`research/06 §7.2`).

---

## 11. Open questions for the founder (unresolved — not guessed)

1. **Sending volume & Brevo tier.** MVP sends from the platform domain via Brevo (free = 300/day).
   What real daily volume do live customers need — i.e., when do we budget the SES migration
   (`research/05 §4`)? *Update 2026-10-25:* the monthly plans in `06 §4` exceed the free tier
   with a single paying customer, so a paid Brevo tier or SES is needed at billing launch.
2. **Google Drive account type for the central store.** Personal Gmail (pilot, cheaper) vs
   Workspace (higher soft-abuse ceiling, admin control of visitor sharing)? Visitor-sharing-on
   for a *personal* account is **UNCONFIRMED** and must be verified live (`research/05 §1`).
3. **First-party Drive scope & Google policy.** Confirm the exact Drive scope the platform's own
   account uses and that a single self-owned account stays outside external-user CASA — advisor
   consult + a documented citation before locking (`research/06 §2`, `§7.4`).
4. **Non-profit campaigning mode.** A meaningful slice of the market are amutot with a lawful
   no-prior-consent path (`research/01 §4`). Ship the double-opt-in default now and add this as a
   fast-follow toggle, or is it needed at launch?
5. **Beachhead buyer.** Which incumbent are we displacing first — Shlach Meser, פרוג-listed
   systems, or Gmail+Make hand-rollers — and is the first buyer a business, an org, or a creator
   (`research/01 §8`)?
