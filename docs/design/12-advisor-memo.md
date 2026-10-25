# Advisor Memo — Five Pre-Build Decisions (Swenlly System 1)

**Role:** Advisor / Consultant · **Date:** 2026-09-07
**Consulted:** before the Design gate closes, per `CLAUDE.md §6` ("advisor before expensive or
hard-to-reverse decisions").
**Scope:** PRD `01` §11 Q2, §11 Q3, §9, §10 risk 1, and `research/06 §7.7`. No design, no code.

> **Verification honesty.** `WebSearch` worked this session. `WebFetch` to
> `support.google.com` and `developers.google.com` was **blocked by the network egress
> proxy** (same restriction `research/05` hit). Every claim below is therefore sourced from
> search-result snippets that quote Google's own pages, plus corroborating secondary
> sources. Items I could not corroborate are marked **UNVERIFIED** and must not be treated
> as settled. Where I say "get a citation on file," I mean a human opens the primary page
> and pastes the quote into this repo.

---

## 0. Executive summary — the five calls

| # | Decision | Recommendation | Reversal cost if wrong |
|---|---|---|---|
| 1 | Drive central account type | **Google Workspace Business Starter. Do not pilot on personal Gmail.** | Medium-high, customer-visible (every issued Drive share breaks) |
| 2 | Drive scope / CASA | **Use `drive.file` (non-sensitive) — do not rely on the "self-owned account" argument at all.** | Low if done now; high if you ship on `drive` and get caught in verification |
| 3 | Central-account SPOF | **Accept for MVP. Buy insurance, not shards: stay *shardable*, add a canary + a cold standby.** | Low now; a suspension without a recovery path is an existential outage |
| 4 | Data-controller obligations | **4 items block launch, 3 are fast-follow. Israeli privacy counsel is required — 2-3h of it.** | Regulatory, not technical — unbounded and not reversible by refactor |
| 5 | NetFree / Zoho lane risk | **Make the lane an interface with 3 implementations from day one + a daily canary.** | Low now (~1-2 days of work); a rewrite later under time pressure |

**Two things I think should block the build**, both cheap to fix today, both expensive to
discover in week 6 — see §6.

---

## 1. Google Drive central account type (PRD §11 Q2)

### The decision
Personal Gmail (cheap, fast) vs. Google Workspace (~$7-14/user/month) as the platform's
central Drive for the **email-only lane** (private Drive share to the requester).

### RECOMMENDATION: **Google Workspace Business Starter. Do not pilot on personal Gmail.**

Three independent constraints converge on Workspace, and any one of them alone is enough:

1. **Visitor sharing (email-OTP for non-Google recipients) looks like a Workspace-only,
   admin-gated feature.** Google's own visitor-sharing documentation is written entirely in
   Workspace-admin terms ("Allow sharing to non-Google users with visitor sharing" sits in
   the *Admin* knowledge base). Search synthesis of Google's support content states plainly
   that visitor sharing "is available only when the Google Workspace organization and its
   policies allow it; a sender cannot enable the feature from an ordinary personal Drive
   account," and Google's consumer-facing "Share files with non-Google Accounts" guidance
   still steers a personal-account user to `accounts.google.com/signupwithoutgmail` — i.e.
   *the recipient makes a Google account*. **This is corroborating, not primary — mark it
   UNVERIFIED-PENDING-LIVE-TEST** (§1 test below). But the direction of the evidence is
   one-way, and `research/05 §1` already flagged it UNCONFIRMED for personal accounts.
2. **Service accounts now have zero Drive storage.** Google zeroed the storage quota for
   service accounts (new SAs from 2023-06-01; hardened for SAs created after ~2025-04-15),
   with the error text *"Service Accounts do not have storage quota. Leverage shared drives
   or use OAuth delegation instead."* **Shared drives are a Workspace feature and
   domain-wide delegation requires a Workspace domain.** So on personal Gmail your only
   automation credential is a long-lived user OAuth refresh token on a consumer account —
   the most fragile credential shape available, with no admin console, no audit log, no
   recovery path, and no second pair of hands if it gets locked.
3. **Operational recoverability.** A personal Gmail account that trips an abuse trigger has
   *no* support channel. A Workspace account has an admin console, an audit log, a support
   SLA, and a documented appeal path. Given that this single account is the platform's SPOF
   (§3), buying a support channel for ~$8/month is not a cost decision, it is insurance.

The counter-argument for personal ("cheaper, faster to pilot") is worth roughly $100/year
and about two hours of setup. That is not a real tradeoff against the migration cost below.

### Cheapest live test that settles it — do this before any sharing-engine code (30 minutes)
1. Create/obtain a mailbox at a **non-Google** provider (Proton, mailbox.org, Fastmail — an
   address with **no** Google Account attached; confirm by attempting sign-in at
   `accounts.google.com` and seeing "couldn't find your Google Account").
2. From the **personal** Gmail account, upload a >25 MB file and `permissions.create` (or the
   UI equivalent) `type=user, role=reader, emailAddress=<that address>`.
3. Open the invitation email in that non-Google mailbox and try to open the file.
   - **Presents a PIN/OTP and then opens the file** → personal accounts support visitor
     sharing; the constraint in (1) is dissolved (constraints 2 and 3 still stand).
   - **Demands Google sign-in / account creation** → AC-F4 is **unsatisfiable on personal
     Gmail**. Decision closed.
4. Repeat identically on a **Workspace trial** (Business Starter has a free trial) with
   visitor sharing enabled in the Admin console. Record both results in `docs/lessons.md`.

This is the highest-value 30 minutes available to this project right now. It costs nothing
and it retires the largest UNCONFIRMED item in the whole discovery record.

### What breaks if we pilot on personal and migrate later
- **Every Drive file ID changes.** `files.copy` into a new account produces new IDs; you
  cannot move a file between a consumer account and a Workspace account without a new ID for
  the recipient-facing object.
- **Every already-issued private share dies.** Any recipient who received a Drive share
  during the pilot loses access silently. For a product whose entire promise is "the file
  actually arrives," a silent mass revocation is the worst possible customer-visible failure.
- `share_map` must be fully re-provisioned; every active copy re-created and every live
  grant re-issued **at a paced rate** (§`06 §6`) — you cannot re-share 300 recipients in an
  hour without tripping the very velocity trigger the Sharing Engine exists to dodge. Budget
  days, not minutes.
- OAuth client, consent screen, and credential storage all change shape (user refresh token →
  service account + shared drive, or SA + DWD).
- **Reversal cost: MEDIUM-HIGH and customer-visible.** Not architecture rework — data
  migration plus a customer-trust event. Cheap to avoid, annoying to survive.

### What would change my mind
- The live test in step 3 shows personal Gmail **does** do OTP visitor sharing, **and** the
  founder accepts a consumer-account refresh token as the platform's production credential
  with no admin console. Then personal Gmail is defensible for a single-pilot-customer MVP
  only, with Workspace explicitly budgeted before customer #2.
- Or: the founder decides (per §6, item A below) that the email-only audience is
  Gmail-native by definition, so visitor sharing is not load-bearing at all. Constraint (1)
  goes away — but (2) and (3) still point at Workspace.

**Sources:** [Google Drive Help — Share documents with visitors](https://support.google.com/drive/answer/9195194) ·
[Google Workspace Admin — Allow sharing to non-Google users with visitor sharing](https://knowledge.workspace.google.com/admin/drive/allow-sharing-to-non-google-users-with-visitor-sharing) ·
[Google Drive Help — Share files with non-Google Accounts](https://support.google.com/drive/answer/6033939) ·
[Google Developer forums — StorageQuotaExceeded for service account](https://discuss.google.dev/t/storagequotaexceeded-the-users-drive-storage-quota-has-been-exceeded-for-service-account/104375) ·
[n8n issue #26050 — Service Accounts do not have storage quota](https://github.com/n8n-io/n8n/issues/26050)
(all via search snippets; direct fetch egress-blocked)

---

## 2. First-party Drive scope & Google policy / CASA (PRD §11 Q3)

### The decision
`research/06 §2` asserts that a single self-owned Google account acting on its own data
stays outside the external-user restricted-scope verification / CASA regime. Do we lock that
in, and with which scope?

### RECOMMENDATION: **Stop relying on the "self-owned account" argument. Use the
`https://www.googleapis.com/auth/drive.file` scope, which is classified non-sensitive and
needs no verification and no CASA regardless of who owns the account.**

This is the important move. The `06 §2` argument is *probably* right, but it is a piece of
**reasoning about Google's policy**, not a rule Google publishes in those words. Betting the
platform on a policy inference is the kind of thing you regret in six months when a Trust &
Safety reviewer disagrees. There is a strictly better option that makes the question moot.

**How safe is the `06 §2` claim, honestly?**
- The *direction* is right. Google's OAuth verification help does enumerate exceptions
  including **personal use**, **development/testing/staging**, **service-owned data only**,
  **internal use within an organization**, and **domain-wide installation**. Two of those
  plausibly cover us.
- But each has a sharp edge for *this* product:
  - **"Service-owned data only"** is documented as applying when the app uses a *service
    account* accessing *its own* data and no user data. §1 constraint (2) shows a service
    account **cannot own Drive storage** without a Workspace shared drive — so on personal
    Gmail this exception is **not reachable**, and on Workspace it is reachable only in the
    SA-plus-shared-drive shape. `06 §2` does not notice this. **This is the gap in the claim.**
  - **"Personal use"** is documented with a **fewer-than-100-users** ceiling. We have exactly
    one consenting user (ourselves) forever, so we fit — but "personal use" is an awkward
    label to hang a commercial platform on, and an app in *Testing* publishing status has
    its **refresh tokens expire every 7 days**, which would be a weekly platform-wide
    outage. **UNVERIFIED** whether that 7-day expiry applies with only non-sensitive scopes;
    it is a known landmine either way.
- Net: I rate the `06 §2` claim **"likely correct, but load-bearing on an unpublished
  inference, with one factual gap."** Do not lock a build on it.

### The exact scope I would use
```
https://www.googleapis.com/auth/drive.file
```
- Google's own scope-selection guidance classifies `drive.file` as **Recommended /
  non-sensitive** — "the smallest scope of authorization access," requiring only basic app
  verification (brand verification), **not** the restricted-scope security assessment.
- It grants exactly what the Sharing Engine needs and nothing else: create files the app
  uploads, `files.copy` those files, and `permissions.create` on them. It **cannot** read or
  list anything else in the account — so a breach of our credential does not expose the
  founder's other Drive contents. Least privilege, for free.
- **Do NOT request** `https://www.googleapis.com/auth/drive` or `drive.readonly`. Both are
  restricted; either one drags the entire OAuth client into verification + CASA
  (`research/03 §1`: $500-$75,000+, annually, 6-12 week first cycle). One careless scope
  string in a config file is all it takes — this belongs in code review as a hard rule.
- **Design rule that falls out of this:** *every* file must enter the central Drive
  **through the API**, never by dragging into the Drive web UI. `drive.file` cannot see
  files it did not create. Write this into the runbook; it is a silent-failure trap.

### What must be on file before we lock it
A human (not an agent — the fetch is egress-blocked here) opens each page and pastes the
exact quote + retrieval date into a `docs/decisions/` note:
1. **`Choose Google Drive API scopes`** (developers.google.com/workspace/drive/api/guides/api-specific-auth)
   — the row showing `drive.file` classified non-sensitive/recommended. **This is the
   load-bearing citation.**
2. **`When is verification not needed`** (support.google.com/cloud/answer/13464323) — the
   full exception list, verbatim, including the personal-use user ceiling.
3. **`Restricted scope verification`** (developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification)
   — the sentence defining what triggers CASA, to prove `drive.file` is not in it.
4. A **screenshot of the OAuth consent screen** at publish time showing the granted scope
   list contains only `drive.file`. This is the evidence that survives a policy change.

### Reversal cost
- Choosing `drive.file` now and finding it insufficient later: **LOW.** You widen the scope,
  re-consent once, and *then* face verification. Nothing built is wasted.
- Shipping on `drive` and getting pulled into verification: **HIGH.** 6-12 weeks and real
  money (`research/03 §1`), during which the email-only lane may be blocked. Asymmetric —
  which is exactly why you take the narrow scope.

### What I could not verify
- Whether `files.copy` on a `drive.file`-created file reliably yields a copy that remains
  within `drive.file` visibility. I believe yes (the app created it), but **UNVERIFIED** —
  this must be in the Drive spike, because the entire auto-duplication mechanic (§8 of the
  PRD) depends on it. **If this fails, `drive.file` is not viable and the CASA question
  comes straight back.** Test it in the same 30-minute session as §1.
- The 7-day refresh-token expiry rule's interaction with publishing status and
  non-sensitive-only scopes. **UNVERIFIED.**

**Sources:** [Choose Google Drive API scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth) ·
[Google Cloud — When is verification not needed](https://support.google.com/cloud/answer/13464323) ·
[Google Cloud — OAuth App Verification Help Center](https://support.google.com/cloud/answer/13463073) ·
[Google — Restricted scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification) ·
[Google Cloud — Requesting minimum scopes](https://support.google.com/cloud/answer/13807380)
(search snippets only; direct fetch egress-blocked)

---

## 3. Central-account single point of failure (`research/06 §7.7`)

### The decision
One Google + one Zoho account serves every tenant. One suspension = platform-wide outage.
Accept for MVP, or shard now?

### RECOMMENDATION: **Accept it for the MVP. Do not shard. But the design must stay
*shardable*, and you must buy two cheap pieces of insurance now: a heartbeat canary and a
cold standby account.**

Sharding now is premature — with one pilot customer it adds account-selection logic,
cross-account copy/migration, and per-account quota accounting to solve a problem you do not
yet have. `06 §7.7` is right to say "don't prematurely shard." But "accept the risk" is only
a real decision if it comes with a detection signal and a recovery path, and right now it
has neither. Accepting an undetected, unrecoverable SPOF is not risk acceptance; it is
risk denial.

### What "must stay shardable" concretely costs now (this is the whole ask — it is small)
1. **`share_map` already carries the account identity.** Add a `storage_account_id` column
   (Drive and Zoho alike) to `share_map` / `files` from the first migration. Populate it with
   a single constant today. Cost: **one column and one FK.** Retro-fitting it later means
   backfilling every row while live shares point at an implicit account — that is the
   expensive version.
2. **Credentials are looked up by account id, never read from a global env var.** A
   `StorageAccount` record holds the credential reference; the Sharing Engine asks the record,
   not the environment. Cost: **one indirection, ~an hour.**
3. **No code assumes "the" Drive account.** No singleton `DRIVE_CLIENT`. Cost: zero if done
   now, a day of grep-and-pray later.
4. **Never expose a raw Drive/Zoho ID as the durable identity of a file to any customer or
   recipient.** The opaque `+file-<token>` is the identity; the storage object is an
   implementation detail behind `share_map`. The PRD already says this — make it a reviewed
   invariant, because it is what makes account migration possible at all.

That is the complete "stay shardable" bill: **one column, one indirection, one naming
discipline.** Do it. Then genuinely do not shard.

### Specific early-warning signal (what you build instead of sharding)
A **storage-account heartbeat job**, every 15 minutes, per account, that performs a real
round-trip — not a ping:
- **Drive:** `files.create` a 1 KB canary → `permissions.create` granting a
  platform-controlled probe address → read the permission back → delete. Assert 2xx.
- **Zoho:** upload a 1 KB canary → `POST /api/v1/links` create an external link → HTTP GET
  the resulting public URL from an *external, non-Zoho egress path* and assert the bytes
  come back → delete.
- **Alert conditions, all page-worthy:** any 401/403 (credential revoked or account
  suspended), any `sharingRateLimitExceeded`-class error **on the canary** (means the whole
  account is throttled, not just one hot file), storage quota above **80%**, and — the one
  people forget — **the heartbeat not running at all** (dead-man's switch; a silent cron is
  the most common way this class of monitoring fails).
- **Leading indicators, dashboarded, not paged:** daily count of `permissions.create` calls
  per account (fair-use proximity), duplication events per day (rising = velocity pressure),
  and the error-rate ratio of share calls.

### Pre-planned recovery path (write it as a runbook before launch, not during the outage)
1. **Standby exists in advance.** A **second Google Workspace account and a second Zoho
   account, provisioned, credentialed, canary-green, and idle.** Cost ~$10-20/month. This is
   the single highest-leverage purchase on this list: without it, "recovery" means signing up
   for accounts during an outage with the founder's credit card and a support ticket queue.
   **Do not use the same payment method, recovery phone, or recovery email as the primary
   account** — correlated suspension is a real Google failure mode.
2. **Flip:** mark the primary `StorageAccount` as `SUSPENDED`; the Sharing Engine routes all
   *new* shares to the standby. With §3.1-3.3 in place this is a row update, not a deploy.
3. **Re-provision:** a background job re-uploads active files to the standby and re-issues
   grants for recently-active recipients, **paced** (`06 §6`) — never bulk-blasted, or you
   burn the standby the same way.
4. **Degrade loudly, not silently.** While re-provisioning, the email-only lane falls back to
   attachment-for-small-files and an honest "your file is being prepared, we'll email it
   within X" reply. Silence is worse than a delay for this audience.
5. **Accept the truth in the SLA.** With one account, RTO is realistically hours, not
   minutes. Say so to the first customer rather than implying five nines.

**Additionally — reduce the odds, not just the blast radius:** the strongest ToS/fair-use
protection available is to **route as much volume as possible away from the Drive
per-recipient-share lane**. Every file under the attachment threshold that goes as an
attachment is one fewer `permissions.create`. Consider raising the attachment threshold to
the maximum the receiving side reliably accepts (test against Gmail's 25 MB receive limit)
rather than the conservative ~20 MB — measured, not guessed.

### Reversal cost
- Accepting the SPOF **with** the four shardability measures + canary + standby: **LOW.**
  Sharding later is then an incremental feature.
- Accepting it **without** them: a suspension is a **multi-day, all-tenant outage with
  permanent loss of every issued share** — effectively unrecoverable for a young product's
  reputation. That asymmetry is why the small bill above is not optional.

### What would change my mind
- Evidence that Google/Zoho fair-use limits bite at volumes we will actually reach in the
  MVP (say, <2,000 shares/month) — I have **no data** on where automated bulk sharing trips
  a ToS review, and `research/05 §1` confirms Google does not publish it. **UNVERIFIED.** If
  the canary shows account-level throttling within the first month, shard immediately and
  I withdraw "don't shard."
- The founder signing a customer with a hard uptime commitment, or a second customer whose
  file volume alone approaches the observed ~350-share trigger. Either one moves sharding
  from premature to due.

---

## 4. Data-controller obligations (PRD §9, `research/06 §5`)

### The decision
Subscriber PII and the share audit trail live wholly in Swenlly's store. What must exist
before launch?

### RECOMMENDATION: **Four items block launch, three are fast-follow. Buy 2-3 hours of
Israeli privacy counsel before the first live customer — this is where I explicitly stop.**

**I am not a lawyer.** What follows is an engineering-grade checklist of what to have ready
*for* counsel, plus where I believe the technical work must land regardless. Treat the legal
characterisations as items to confirm, not conclusions.

**One correction to the research record, and it matters.** `research/03 §4` describes an
Israeli **"database-registration"** regime. Amendment 13, in force **14 August 2025**,
**substantially narrowed that** — the general obligation to register databases in the public
registry was removed for most organisations, replaced by a **notification** duty for
controllers processing sensitive data on **more than 100,000 people**, plus a **DPO**
appointment duty for defined categories (public bodies, data brokers, entities whose core
activity is processing especially sensitive data, systematic monitoring). It also
substantially raised administrative fines and enforcement powers. **A pilot-stage Swenlly is
very unlikely to hit the 100,000-person threshold**, so "register the database" is probably
**not** a launch blocker — but the *security, transparency, and data-subject-rights*
obligations apply from record one, and the fines are much larger than before. Build the plan
against those, not against registration. **This characterisation needs counsel to confirm.**

### BLOCKS LAUNCH (must exist before the first non-founder subscriber's data is stored)

1. **A written retention policy, enforced in code, with a passing test.**
   `research/03 §4` and PRD §9 already mandate short TTLs. Make them concrete numbers, in
   config, with a scheduled purge job and a test that proves rows actually disappear:
   - raw inbound message bodies used for intent-matching — days, not months;
   - PENDING/unconfirmed subscriber rows — a short TTL (AC-S5 already requires this);
   - **confirmed** consent records — retained *longer on purpose*, because they are the
     ₪1,000/msg legal defence. Name the number and the reason.
   - `audit_log` — a defined horizon, not "forever by default."
   A retention policy that exists only in a document is the most common finding in any
   privacy review. Ship it as a cron job plus a test or it does not count.

2. **A hard-delete path for a subscriber, exercised end-to-end.**
   "Delete this subscriber" must remove them from `subscribers`, suppress them permanently
   from all sends, and be reflected in the audit trail — while making a **deliberate,
   documented decision** about the one genuinely hard conflict: *deleting the consent record
   destroys your defence against a ₪1,000/msg claim from that same person.* My read: keep a
   **minimised consent tombstone** (hashed address + consent timestamps + consent mode, no
   raw body text) after erasure, and have counsel bless that shape. This tension is real and
   is exactly what counsel is for. Also needed: access/export for a data subject, even if it
   is a manual runbook at MVP scale.

3. **A customer-facing DPA (or equivalent) + privacy policy, and a decision on the
   controller/processor split.**
   PRD §9 asserts Swenlly is the **primary data controller**. I would push back slightly:
   the honest structure is likely **joint or dual-role** — the customer determines *who is on
   their list and why they are mailed*, Swenlly determines the platform's own processing,
   security, and retention. Getting this wrong in the contract is worse than getting it
   wrong in the docs, because it decides **who is liable when a customer bulk-imports a
   bought list**. Non-negotiable contract terms for the customer agreement:
   - the customer warrants lawful consent for anything they import;
   - a prohibition on uploading special-category data through the file lane;
   - Swenlly's sub-processor list disclosed (**Mailgun, Brevo, Google, Zoho**, plus hosting);
   - the retention and deletion terms from item 1.
   **Counsel drafts this. Do not ship a self-written DPA.**

4. **An incident/breach response procedure with a named owner and a clock.**
   Amendment 13 tightened enforcement; a breach duty exists and there are notification
   timelines (GDPR's 72 hours applies separately for any EU-resident subscribers —
   `research/03 §4`). One page: who is called, what is preserved, how affected subscribers
   and customers are identified from `audit_log`, who notifies the Privacy Protection
   Authority, and by when. **Confirm the exact Israeli notification trigger and deadline with
   counsel** — I will not guess it.
   *Corollary the PRD should absorb:* the `audit_log` answering "who received which private
   file" is, as `research/03 §4` notes, **potentially more sensitive than the files
   themselves**. It deserves the strictest access controls and the shortest defensible
   retention of anything in the system.

### FAST-FOLLOW (weeks after launch, not blocking)
5. **Formal security documentation** — the "reasonable security measures" write-up
   (encryption at rest via KMS, TLS in transit, access control, logging). The *controls*
   must exist at launch (they are already in `03`/PRD §9); the *document* can follow.
6. **DPO / notification-threshold monitoring** — a recurring check of whether volume crosses
   the 100,000-sensitive-data-subjects notification threshold or the DPO-appointment
   categories. A calendar reminder, not a project.
7. **Cross-border transfer analysis** — Google, Zoho, Mailgun, and Brevo will process
   Israeli residents' PII outside Israel. Israel benefits from an EU adequacy decision,
   which simplifies the EU leg, but the Israeli-law transfer rules still need a look.
   Confirm with counsel; not a launch blocker at pilot scale.

### Where real legal counsel is required (I will not guess these)
- The **controller vs. joint-controller vs. processor** characterisation for a
  multi-tenant ESP under the Israeli PPL — this drives liability allocation and the DPA.
- The **exact breach-notification trigger and deadline** under Amendment 13.
- Whether **consent-record retention after an erasure request** is lawful and in what
  minimised form (item 2's tension).
- Whether Swenlly's activity falls into any **DPO-triggering category** (I do not think
  "systematic monitoring" is met — but "I do not think so" is not a legal opinion).
- The interaction of the **Amendment 40 anti-spam regime** (₪1,000/msg) with the
  platform-as-sender model: **when Swenlly sends from *its own* domain on a customer's
  behalf, who is the "sender" for statutory-damages purposes?** This is, in my view, the
  **single most valuable question to put to counsel** — it is a direct, uncapped financial
  exposure created by a decision the founder already locked (`00-README` precedence rule 2),
  and no amount of engineering resolves it.

### Reversal cost
Regulatory exposure is **not reversible by refactor**. Retention and deletion are cheap to
build in the first schema and painful to retro-fit across a live dataset (you cannot delete
what you failed to model). The DPA/liability split is cheap to draft now and very expensive
to renegotiate after a customer's bad import triggers a claim. **2-3 hours of counsel is the
cheapest line item in this memo.**

### What would change my mind
- Counsel saying Swenlly is a pure **processor** — that shifts a real share of liability to
  customers and downgrades items 2 and 3 in scope (though not to zero).
- A decision to launch with **exactly one design-partner customer under a bespoke signed
  agreement** — that makes item 3's general DPA a fast-follow, since one negotiated contract
  covers it. Items 1, 2, and 4 still block.

**Sources:** [law.co.il — Major amendment to Israeli privacy law takes effect](https://www.law.co.il/en/news/2025/08/05/major-amendment-israeli-privacy-law-set-take-effect/) ·
[Compliance & Risks — Israel's new data protection rules enter into force](https://www.complianceandrisks.com/blog/new-data-protection-rules-in-israel/) ·
[Linklaters — Data Protected: Israel](https://www.linklaters.com/en/insights/data-protected/data-protected---israel) ·
[Library of Congress — Israel: Amendment to Privacy Protection Law goes into effect](https://www.loc.gov/item/global-legal-monitor/2025-11-17/israel-amendment-to-privacy-protection-law-goes-into-effect/) ·
[BigID — What Israel's Amendment 13 means for businesses](https://bigid.com/blog/what-israel-amendment-13-means-for-businesses-in-2025/)
(secondary legal commentary; **not legal advice**)

---

## 5. The #1 external risk: NetFree whitelisting of Zoho WorkDrive public links (PRD §10 risk 1)

### The decision
The whole filtered-internet lane rests on a third-party whitelist policy. What does "keep the
delivery lane pluggable" have to *mean* so that collapsing to attachment-only is a config
change, and how do we learn it broke from a canary rather than from a customer?

### RECOMMENDATION: **Define a `DeliveryLane` interface with three implementations from day
one, select it by per-tenant config with a global kill-switch, and run a real end-to-end
canary daily from a filtered egress path.**

"Pluggable" is a word that means nothing until it has a signature. Concretely:

**(a) One interface, three implementations, built together.**
```
DeliveryLane.deliver(tenant, file, recipient_context) -> DeliveryResult
```
- `ZohoPublicLinkLane` — upload + `POST /api/v1/links`, returns a URL.
- `AttachmentLane` — returns bytes to attach (with a size ceiling).
- `DrivePrivateShareLane` — the email-only lane.

`DeliveryResult` must be **uniform** — `{kind: link|attachment|pending, url?, bytes?,
human_message}` — so the broadcast composer and the reply builder never branch on lane type.
The trap to avoid: a "Button A URL" string threaded through the composer, the broadcast
model, the reply template, and the dashboard. Once a *URL* is the contract, every consumer
assumes a link exists, and removing the link becomes a rewrite. **The contract must be a
`DeliveryResult`, not a URL.** This is the single most important sentence in this section.
Build all three implementations in the MVP — `AttachmentLane` is trivial and it is the
fallback; a fallback you have never run in production is not a fallback.

**(b) Lane selection is data, not code.** A `tenant.filtered_lane_strategy` column plus a
**global kill-switch** config. Flipping the platform to attachment-only must be **one config
value changed and a job that stops emitting Button A**, with no deploy. Test it: a QA case
that sets the kill-switch and asserts the broadcast composer emits no Zoho link, that
existing broadcasts degrade gracefully, and that recipients get an honest alternative.

**(c) Button A must be able to *not exist*.** The composer needs a first-class "this
broadcast has no filtered-internet link" rendering — a Hebrew instruction to reply for the
file — not an empty `<a href>`. Design this now; it is a design-time decision, and designing
it later means re-opening the composer UX under pressure.

**(d) Never let a Zoho URL be the durable identity of a file.** `share_map` already holds
this. Enforce it: the customer's stable handle is the platform file id; the Zoho link is a
regenerable artifact. Otherwise a lane swap orphans every previously sent broadcast.

**(e) Keep a named candidate #2 host on the shelf.** Do not build it — spend one hour
identifying which other public-link host NetFree whitelists (the founder's own filter spike
methodology can test candidates in minutes each) and record the answer in the repo. Knowing
the answer *before* you need it converts a two-week panic into a one-week port.

### Continuous monitoring — learn it from a canary
**A daily (recommend 2x daily) end-to-end filtered-lane canary:**
1. Create a canary file in the central Zoho account; generate a fresh external link.
2. **From an egress path actually behind the filter**, HTTP GET that link and assert the
   bytes come back and the content hash matches.
3. Record `{timestamp, http_status, latency, bytes_ok, throughput_KBps}` in a time series.
4. Alert on: non-2xx, a filter interstitial/block page in the body (assert the **content
   hash**, not just status — a filter block page returns 200), and throughput dropping below
   a floor (`06 §7.2` already flags 100-250 KB/s; sustained degradation is an early signal).

**The hard part, and I want to be honest about it: step 2.** You need an egress path that is
genuinely NetFree-filtered. Options, in order of fidelity:
- **A real filtered connection** — a NetFree-subscribed line/device at the founder's or a
  design partner's location running a tiny agent that reports canary results back by
  **email** (fitting, and it traverses the same transport the product depends on). Highest
  fidelity, some setup.
- **A NetFree-configured DNS/proxy endpoint** the canary resolves through, if NetFree offers
  one. **UNVERIFIED — I could not confirm whether NetFree exposes a testable resolver or a
  published whitelist API.** Worth 30 minutes to find out; it would make this monitoring
  trivial.
- **A weakest-form fallback:** a scheduled *manual* check by a Haredi design partner, logged.
  Better than nothing, and honest about being manual.

**Also monitor the leading indicator, not just the outcome:** a rise in "I can't open the
link" replies to a tenant's inbound address. Add a lightweight classifier bucket for that
complaint pattern in the inbound pipeline and surface it as a dashboard anomaly. **Customers
will notice before a daily canary does**, so capture their signal structurally rather than
hoping it reaches the founder by WhatsApp.

**And re-verify on change, not only on schedule:** any Zoho-side change to link format,
domain, or CDN host silently invalidates the whitelist assumption (whitelists are
domain-based per `research/01 §1`). The canary catches this **only if it uses a freshly
generated link every run** — never a cached one. Design detail, easy to get wrong.

### Reversal cost
- With (a)-(d) in place: collapsing to attachment-only is **a config flip plus a composer
  message change — hours.** The product degrades (large files for filtered users become
  "reply to receive," which is slower and loses the one-click promise) but does not break.
- Without them: the Zoho link is woven through composer, broadcast records, reply templates,
  and dashboard — a **multi-week rewrite executed under customer-facing outage pressure**,
  which is the worst condition in which to do architectural work.
- The cost of (a)-(d) now: **roughly 1-2 days**, most of which is work you would do anyway
  because the attachment lane is already in the MVP scope.

### What would change my mind
- Nothing about (a)-(d) — the cost is ~1-2 days and the downside is a rewrite; this is a
  clear-cut asymmetry. I would only relax (e) if the founder's filter spike showed
  **multiple** hosts already passing, which would mean the lane is not single-threaded.
- On monitoring: if NetFree publishes a whitelist API or a testable resolver, replace the
  filtered-egress agent with a direct query and drop the fidelity concern entirely.

---

## 6. Two things I think should block the build

**A. An internal contradiction in the PRD that changes the §1 decision — resolve before
Design closes.**
- **AC-F4** requires large files to be openable by a recipient with **no Google account**
  via email-OTP, "verified with a non-Google test address."
- **§6 Deferred** says: *"Large file + recipient with no Google account at all — the one
  real gap; small slice, not an MVP blocker."*
- **§2** defines the email-only audience as *"Google services only (Gmail/Drive)"* — i.e.
  **they have Google accounts by definition.**

These cannot all be true. Either AC-F4 is over-specified (and the whole visitor-sharing
question is an edge case, not a load-bearing requirement), or §6 is wrong. **QA will build
against AC-F4 and it may be unsatisfiable on a personal account.** My recommendation: amend
**AC-F4** to require the Google-account path as the acceptance criterion, and add a separate
**AC-F4b** for the visitor-sharing/OTP path marked *deferred, verify-only*. This is a
founder/PM call — I am flagging it, not making it. **It costs one paragraph now and a
failed gate in week 6 otherwise.**

**B. The three 30-minute live tests that gate real engineering time.** All three are cheap,
all three can invalidate a load-bearing assumption, and all three are currently untested:
1. Visitor-sharing OTP on a **personal** account vs. Workspace (§1) — decides the account type.
2. `files.copy` + `permissions.create` under **`drive.file` scope only** (§2) — decides
   whether the CASA question is genuinely closed *and* whether the Sharing Engine works.
3. An authenticated **Zoho WorkDrive `POST /api/v1/links`** call on the founder's paid plan,
   plus fetching the resulting link from a filtered path (§5) — confirms the paid-plan
   question `research/05 §2` left open and seeds the canary.

**Do not let the Build gate open before these three run.** They are hours of work protecting
weeks of it. Record all three results in `docs/lessons.md` per `CLAUDE.md §7`.

---

## 7. What I deliberately did not advise on
- **Brevo tier / send volume (§11 Q1)**, **non-profit campaigning mode (§11 Q4)**, and
  **beachhead buyer (§11 Q5)** — cheap and reversible (Q1), a scoped feature toggle (Q4), or
  a go-to-market call that is the founder's to make (Q5). None needs an advisor. Proceed.
- Anything about **how** to build the Sharing Engine, the schema, or the pipeline — that is
  the architect's and engineers' work, and re-deciding it here would be exactly the
  boundary violation the org map warns about.
