# Advisor memo: Amazon SES as outbound provider (FD-3)

Consulted before the build, per CLAUDE.md §1 ("Advisors before decisions"). Persisted verbatim by the orchestrator from the Advisor's hand-back, 2026-11-29.

## Verdict
**GO, with conditions.** SES costs 85–90% less than Brevo at every volume we would reach, and it is good enough provided five things are built first (listed under Build scope). The cost question is settled. The deliverability question is mostly about our domain's reputation, not about which provider we use. The real risk is that SES pauses sending for the whole AWS account. Brevo has the same risk, but SES's thresholds are published and strict.

## Cost table
Prices read 2026-11-29. SES: $0.10 per 1,000 emails, plus $0.12 per GB of attachment data. New accounts get up to $200 of free-tier credit, valid for 6 months. Brevo prices come from a third-party table (EmailTooltester, updated 2026); Brevo's own pricing page would not render.

| Emails/month | SES | Brevo Starter | Brevo Standard |
|---|---|---|---|
| 50k (roughly 3 tenants today) | **$5** | ~$69 (100k tier; a 60k tier is unverified) | ~$129 |
| 250k (our ~227k ceiling, perf §8) | **$25** | n/a (Starter stops at 100k) | >$169 (the 150k tier is $169; 250k is unpublished) |
| 1M | **$100** | n/a | Enterprise, about $10k/year (~$830/month) |

Reference points: Brevo is $29/$65 at 20k, $39/$75 at 40k, and $69/$129 at 100k. Dedicated IP: SES $24.95/month (managed: $15/month plus $0.08 per 1,000); Brevo $251/year. **We do not need a dedicated IP.** Below roughly 100k emails a day it would hurt more than help.

**Heavy-attachment case** (cap is `ATTACHMENT_MAX_BYTES` = 15 MB). Base64 inflates that to about 20.5 MB on the wire; assume SES bills the encoded size. That makes it about $2.50 per 1,000 maximum-size attachments. 2,500 file replies a month at the cap is about $6. Worst case, 250k broadcasts each carrying 1 MB is about $40. Even the attachment-heavy case stays below Brevo's base price. Hetzner's included egress (20 TB) covers our uploads to SES.

## Good-enough assessment
- **Deliverability.** With aligned DKIM and DMARC on `mg.swenlly.com`, Gmail and Outlook judge us mainly on **domain reputation**, and that carries across a provider switch. SES's shared IP pools are well maintained. No data shows SES does worse than Brevo's shared pool for a small, opt-in sender (memory, industry consensus). NetFree/Rimon filter mail by content and links, not by provider, so the filter spike result should hold. **This must be re-proven live.**
- **Sandbox.** Mail goes only to verified addresses, 200 per 24 hours, 1 per second. The production-access form asks for: Marketing or Transactional, website URL, contacts, and a confirmation that we send only to opted-in recipients and handle bounces and complaints. AWS answers within 96 hours. **Rejection risk:** "Marketing" requests from new accounts are often rejected or questioned. Mitigations: verify the domain first, make sure `swenlly.com` has a live site and privacy policy, and describe double opt-in, reply-based unsubscribe and SNS bounce handling. Expect a second round of questions.
- **Quota.** Per region, counts recipients, not messages. Increases go through a Support case. From memory, the typical starting point is 50k/day at 14/s, which covers our ceiling (227k/month is about 7.6k/day; a burst-day broadcast fits).
- **Pause thresholds (AWS docs).** Bounces: review at **5%**, possible pause at **10%**. Complaints: review at **0.1%**, possible pause at **0.5%**. These apply to the **whole account**: one tenant importing a stale list can stop sending for all. A pause in the middle of a broadcast rejects every later send. Our code does not handle that today (Build scope, item 4).

## Integration shape
- **Region: `eu-central-1` (Frankfurt).** Next to the Hetzner box, mature, covered by EU and Israel data-adequacy decisions. `il-central-1` exists for the API (no SMTP endpoint) but newer regions trail on features. Where the recipients are does not matter. **This is the one hard-to-reverse choice:** DKIM records, production access and quota are all per region.
- **SES v2 HTTPS API via `@aws-sdk/client-sesv2`, sending Raw MIME, not SMTP.** Raw MIME gives full control of `List-Unsubscribe` and `List-Unsubscribe-Post`, RFC 2047 UTF-8 Hebrew subjects, quoted-printable bodies, and attachments. Build the MIME with a mature composer (nodemailer's `MailComposer`) rather than by hand. Maximum message size is 40 MB, so the 15 MB cap fits.
- **DMARC alignment:** Easy DKIM: 3 CNAMEs on `mg.swenlly.com` (coexist with Brevo's selector). Custom MAIL FROM `bounce.mg.swenlly.com`: MX `feedback-smtp.eu-central-1.amazonses.com` plus SPF `v=spf1 include:amazonses.com ~all`. It **must be a subdomain**, because `mg.swenlly.com`'s MX belongs to Mailgun for inbound.
- **Events:** configuration set → SNS topic → HTTPS to our delivery webhook.

  | SES event | Our event |
  |---|---|
  | Bounce, Permanent | `hard_bounce` |
  | Bounce, Transient or Undetermined | `soft_bounce` |
  | Complaint | `complaint` |
  | Delivery | `delivered` |
  | Reject | `blocked` |
  | DeliveryDelay | `deferred` |

  One event per bounced recipient, with `providerEventId = SNS MessageId + ":" + recipient`. `mail.messageId` is the `providerMessageId` that `outbound_sends` already looks up, scoped by `provider`, so attribution works unchanged.
- **SNS verification:** SignatureVersion 2 (SHA256). `SigningCertURL` and `SubscribeURL` are **https only and host-allowlisted** to `sns.<region>.amazonaws.com` (otherwise an SSRF hole). Cache the certificate. `TopicArn` must equal the configured value. Confirm a `SubscriptionConfirmation` only for that topic. SNS posts `text/plain`, so the route's raw-body parser must accept it.

## Risks
1. **Tracking domains (filtered audience).** SES rewrites links and adds a tracking pixel only when the configuration set enables Open/Click. Never enable them, and **never use SES subscription management**: it injects an AWS-hosted unsubscribe link that filters block. Enforce this in code (Build scope, item 5).
2. **Late Brevo events get dropped.** `webhooks.delivery.ts` checks every request against the *single active* port. After switching to `PROVIDER_OUTBOUND=ses`, a Brevo complaint arriving hours later fails the check, returns 401, and is lost. That is a consent failure. Same in reverse on a fallback.
3. **Bounce emails loop into inbound.** SES email feedback forwarding sends bounce notices to the Return-Path or Source address. If that resolves to a `cust-*@` address on Mailgun, they come back as inbound mail. Turn off feedback forwarding once SNS works. Whether that needs identity-level notifications or a configuration set is unverified; check live.
4. **Account-wide pause**, above. No outbound bounce or complaint circuit breaker exists in `apps/api/src` today.
5. **Switching provider mid-broadcast.** Attribution is safe because provider is stored per row. Still, switch only between broadcasts, with the queue drained (environment change plus restart).
6. **Reply-based unsubscribe:** no conflict. Reply-To and `+unsub-` stay on the Mailgun MX.

## Build scope (backend)
1. `adapters/ses/outbound.ts` implementing `OutboundMailPort`; `adapters/ses/sns.ts` for verification and parsing, exported and shared with a `fakeSesOutbound`, matching how the Brevo parser is shared with its fake. Golden fixtures for SNS Bounce, Complaint, Delivery, Reject, DeliveryDelay and SubscriptionConfirmation, plus the older identity-notification shape (`notificationType`), all marked `unverified: true`.
2. **Port change:** `verifyEventSignature` returns `Promise<SignatureResult>` (certificate fetch is async). Update the Brevo adapter and fake.
3. **Delivery webhook routes by provider:** `/hooks/delivery/:provider/:secret`, with a registry of every *configured* outbound adapter. Keep the old path as an alias for Brevo.
4. **Error mapping:** Throttling → `RateLimitedError`; daily quota exceeded → `RateLimitedError`, retry when the window resets; `AccountSendingPausedException` or sending-paused rejection → new `ProviderSuspendedError`: **halts all broadcasts** and raises a critical anomaly, never fails recipients one by one; `MessageRejected` → `PermanentError`.
5. **Fail-closed boot check.** At startup, `GetConfigurationSet`; if any event destination includes OPEN or CLICK, or tracking options are set, refuse to send.
6. **Per-tenant outbound breaker.** Pause a tenant's broadcasts when its rolling hard-bounce rate exceeds 3% or its complaint rate exceeds 0.08%. Both sit under AWS's review lines.
7. **Config:** `PROVIDER_OUTBOUND` gains `ses`; `SES_REGION`, `SES_CONFIGURATION_SET`, `SES_SNS_TOPIC_ARN`, `SES_MAX_SEND_RATE`, least-privilege IAM keys scoped to `ses:SendRawEmail` on the identity. Regenerate env examples. The attachment canary runs against SES.
8. **Tests:** SNS signature made to fail (tampered body, foreign cert host, wrong TopicArn); a Brevo event accepted while SES is active; a pause mid-broadcast halts sending; Hebrew subject round-trips through MIME; boot check made to fail with OPEN enabled.
9. Runbook §2b (SES) and the DNS table rows.

## Founder steps for staging
1. Create the AWS account with MFA on root. Create an IAM user or role limited to SES.
2. In `eu-central-1`, create a domain identity for `mg.swenlly.com`, publish the 3 DKIM CNAMEs, set custom MAIL FROM `bounce.mg.swenlly.com` (MX plus SPF). Keep `_dmarc` at `p=none`.
3. Create the configuration set with **only** Bounce, Complaint, Delivery, Reject and DeliveryDelay events to an SNS topic. Subscribe `https://<APP_HOST>/hooks/delivery/ses/<secret>` and confirm the subscription is "Confirmed".
4. Enable account-level suppression for BOUNCE and COMPLAINT.
5. Submit the production-access request as Marketing, using the wording above. Allow up to 96 hours or more.
6. While still in the sandbox, test with verified seed addresses and the SES mailbox simulator.

**What only a live run can verify:** Gmail and Outlook inbox placement with `dmarc=pass` and both DKIM and SPF aligned; a real NetFree/Rimon recipient receives a broadcast and a 15 MB attachment; real SNS payload shapes and signatures; simulator bounce and complaint events arrive and suppress the address; the feedback-forwarding behaviour (risk 3); the actual starting quota.

## Assumptions and not verified
- Brevo prices are third-party figures; its 50k and 250k tiers are interpolated.
- Whether SES bills attachments on encoded or raw size is unconfirmed; encoded assumed.
- The starting production quota and the custom-headers behaviour in Simple content are from memory.
- Deliverability parity between SES and Brevo is industry consensus, not measured.

## Sources (read 2026-11-29 unless marked)
- https://aws.amazon.com/ses/pricing/
- https://docs.aws.amazon.com/ses/latest/dg/request-production-access.html
- https://docs.aws.amazon.com/ses/latest/dg/manage-sending-quotas.html
- https://docs.aws.amazon.com/ses/latest/dg/reputationdashboardmessages.html
- https://aws.amazon.com/about-aws/whats-new/2025/04/amazon-ses-attachments-sending-apis
- https://docs.aws.amazon.com/ses/latest/dg/attachments.html
- https://aws.amazon.com/about-aws/whats-new/2023/08/amazon-simple-email-service-israel-tel-aviv-region
- https://docs.aws.amazon.com/general/latest/gr/ses.html (search snippet only)
- https://www.emailtooltester.com/en/reviews/sendinblue/pricing/ (Brevo tiers, page dated 2026)
- https://moosend.com/blog/brevo-pricing/ and https://help.brevo.com/hc/en-us/articles/208589409 (search snippets)
- From memory: SNS SignatureVersion 2 procedure, default quota of 50k/day at 14/s, SES event JSON shapes, feedback-forwarding rules.
