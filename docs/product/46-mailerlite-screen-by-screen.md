# 46. MailerLite, screen by screen (from the founder's own account)

Date: 2026-12-24. Source: four screenshots of the founder's live MailerLite account (menu, Subscribers, Campaigns, Account settings), checked
against our code. This replaces the "top 20" list in `45` as the yardstick; 45 was built from public pages and reviews. What sits behind a tab
that was not opened in the screenshots is not known from them.

**Correction to 45.** Pictures are not blocked by a locked founder decision. The PRD asks for a warning (AC-B4); the hard block came from the UX
doc (11, L-01), and the filter spike's result form has no picture result. Pictures are a product choice and become allowed, with rules (wave 1C).

**State at the end of the first build night.** "Ahead" and "behind" are for our customer: a business whose readers sit behind filtered mail,
mostly Hebrew, often mail-only. This compares screens we saw in four screenshots; nobody has yet run both products side by side.

| MailerLite screen or tab | Us at the start | Us now | Against them |
|---|---|---|---|
| Campaigns: tabs, counts, search, filter, sort, thumbnails, bulk, row menu, folders | One list, newest 50 | Built | Even |
| Subscribers: list, bulk, sort | Newest 50 | Built | Even |
| Fields | Missing | Built | Even |
| Segments, suggested segments | Smart groups only | Field conditions and suggestions | Even on use, fewer kinds of condition |
| History | Not listed | Built | Even |
| Clean up inactive | Missing | Built, by requests and replies | Different: we do not guess from opens |
| Stats and reports | One page, 12 months | Dates, comparison, CSV | Behind on opens and clicks, by choice |
| Pictures, logo, brand styles, file manager | Missing | Built; pictures need Amazon SES | Even once SES is connected. No design tool or stock pictures |
| My templates | No thumbnails | Built | Behind on quantity |
| Company profile, plan usage, users, notifications | Mostly missing | Built. No real payment provider | Behind on payment and on roles (owner and editor only) |
| Unsubscribe page, preference centre | Intro texts | Reasons and topics, all by mail | Ahead for mail-only readers |
| Automations with conditions | Missing | Conditions, exit, yearly dates, trial run | Behind: no drawn canvas, fewer triggers |
| Forms | Sign-up kit | Hosted and embedded forms | Behind: no pop-up, fewer designs |
| Integrations, API, webhooks | Missing | API and signed webhooks | Behind: no ready connections to shops |
| Help, notifications bell, business switcher | Missing | Built | Even |
| Owner interface in other languages | Hebrew | Hebrew and English. Readers' mail is Hebrew | Behind on number of languages |
| Domains (own sending domain) | Backend seam | Still a seam | **Behind. Needs the founder's mail provider account** |
| Products, Sites | Outside the PRD | Not built | Founder's decision |
| Link tracking, opens | A promise to the reader | Stays out | Different on purpose |

**Not proven, whatever the table says:** real mail clients and filters, a live assistant eval, a delivery through a real provider, a release on a
real server, and English wording read by a native speaker.
