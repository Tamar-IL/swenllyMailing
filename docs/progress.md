# Progress

**2026-12-25: Laiby interface, first phase.** Built the design system, showcase, workspace port, Subscribers, Campaigns and Import in `app/`, with design rules and QA.
Everything runs on mock data in the browser; no mail is sent and no AI model is called.
Next: founder review of the four screens, then the server side behind `app/src/data/types.ts`.

**2026-12-25: Joining by mail, with a server.** One verified mail joins at once; every group has its own address and editable reply; every mail carries a way out. New Groups screen, sign-in and live updates; `server/` on PostgreSQL.
Not done: campaign sending and scheduling on the server, live test with Mailgun and Brevo, hosting.
Next: domain, provider accounts and hosting, then campaign sending.

**2026-12-25: Campaign sending, on the server.** Planning, sending, live progress, delivery results, test mail to the owner and pictures in mail. The calendar is checked at every batch; nobody gets a mail twice.
Not done: live test with Mailgun and Brevo, hosting, real AI answers. Drafts still live in the browser that wrote them.
Next: domain, provider accounts and hosting; then a first real send to a small list.

**2026-12-27: Ready to host on `laiby.app`.** Founder bought the domain and chose this version. Added the image, the stack and its guide in `deploy/`; the server now refuses to start with a missing or unusable setting; mail asks Brevo for no tracking. Join addresses are `<studio>@laiby.app`.
Checked: all tests on real PostgreSQL, a production start from the image's own file layout, a forged mail held, backup and restore. Not checked: `docker build` (no Docker here), live Mailgun and Brevo, a real filter.
Next: the founder's accounts and DNS, then the list in `deploy/README.md` step 6. Open: Brevo may pass links through its own address.

**2026-12-29: Files by mail, and a studio's own domain.** A button in a mail opens a ready mail named after the file, and an automation answers with the file. New screens "קבצים" and "דומיין"; Laiby explains where to buy a domain (Cloudflare) and how to connect it.
Checked: server tests on PGlite and PostgreSQL, browser QA, and an end-to-end run of both; two independent reviews, all findings fixed. Not checked: live Mailgun and Brevo, `docker build`, a real filter.
Differs from the PRD for now: files are attachments under 4 MB (Brevo's limit). Larger files through Google Drive or Zoho WorkDrive (AC-F1, F4 to F6) are not built.
Next: the founder's accounts and DNS, then the list in `deploy/README.md` step 6.

**2026-12-29: The system standard, and support.** The whole system was checked against the founder's standard: `docs/system-standard.md`. Automatic replies, files and codes now wait for Shabbat and festivals too. Added a message to support. The switch between the two menus is two icons, and the line drawing left the pine menu.
Checked: server tests on PGlite and PostgreSQL, browser QA, three end-to-end runs, Hebcal live. Not checked: live Mailgun and Brevo.
Next: the founder chooses the order of what is missing.

**2026-12-29: Files travel inside the mail.** Founder's decision: a file is attached to every copy, not only sent on request. The button "לפי בקשה" stays as a choice for a file. Laiby now opens a domain when asked ("חברי את …") and gives its DNS records in the chat.
Asked for or raised by the founder, not built: large files by a private Google Drive share; Amazon SES in place of Brevo (recommended, not decided); people's messages as tickets inside Laiby instead of mail to the owner.
Later the same day: filters do not touch attachments, only outside links (founder), so an attached file no longer shows an address to ask again.
Amazon SES is already approved: the older system's account left the sandbox on 2026-12-23, 50,000 mails a day, region eu-north-1 (Stockholm). Laiby needs `laiby.app` verified there, and a sending adapter; the older branch `claude/security-package-updates` has one to port (`apps/api/src/adapters/ses`).
Google Drive (founder's direction): each owner may connect their own Google account, and Laiby must not be able to see their Drive, so only the `drive.file` permission (files Laiby itself put there). A shared account may serve owners who did not connect one. The older branch has this too (`adapters/gdrive`, `docs/design/17`).

**2026-12-29: People, permissions and protection.** The header of both menus follows the founder's picture (two bubbles | angle brackets). Built the first group of the standard: Google sign-in and One Tap, users who may belong to several businesses, four roles with exact abilities for one person, invitations, a second step (passkey or authenticator app, recovery codes) for whoever manages or sends, sessions the person can end, Sentry on both sides, a sign of life from every job and a fuller `/health`. New screens "צוות והרשאות" and "החשבון שלי".
Checked: server tests on PGlite and PostgreSQL, browser QA, four end-to-end runs (passkeys with Chrome's virtual device, Google with a stand-in), the prototype comparison, two independent reviews with all findings fixed except those named here. Not checked: real Google, Sentry and a real uptime monitor, which need the founder's accounts.
Open: a draft stays in the browser of whoever wrote it, so staff cannot hand one to a manager to send. A quiet session ends after 12 hours, not 30 minutes. Sending does not ask for the second step again. Source maps are not uploaded to Sentry. Escape closes the recovery codes without a question; new ones can be made in the account.
Next: the founder's Google client ID and Sentry DSN; then group 2 of `docs/system-standard.md`.

**2026-12-29: Amazon carries the mail.** Founder's decision. Amazon SES now sends, receives, reports and opens the studios' domains, in place of Brevo and Mailgun, which stay as a fallback. One command prepares the account (`server/src/amazon-setup.ts`).
Checked: the signing against Amazon's published example and its own library (botocore), server tests with a stand-in for Amazon, browser QA and end-to-end runs. Not checked: the live account.
Next: the founder makes the key (`deploy/README.md` step 1); then Drive for large files, after one Drive file was opened on a filtered device.

**2026-12-29: What is kept.** Built the second group of the standard: activity log, created and edited by, a 30-day trash, a full export, and corrections for Claude (founder only). Deleting no longer asks first where it can be undone; it still asks when a scheduled mail is affected or nothing can bring the item back.
The studio may now take back its own removal of a person for 30 days, instead of one hour. Whoever left, complained or bounced, also after that removal, cannot be restored.
Checked: 195 server tests on PostgreSQL, browser QA (318), five end-to-end runs, the prototype comparison, two independent reviews with the findings fixed. Not checked: an export of a very large business; live accounts.
Open: drafts and their trash live in one browser. The address of a request deleted for good stays in the activity log.
Sentry: the project `laiby` is open, and test errors from the server and a screen arrived without the address written in them. The jobs now share one alarm, to fit the free plan. Source maps are not uploaded, so errors of the screens show packed code.
Next: Google client ID in the server's settings; then group 3.

**2026-12-29: Tickets.** Founder's decision: no support mail in their own mailbox. `SUPPORT_EMAIL` is gone, and `FOUNDER_EMAIL` is now required. Questions from the app and mail to `support@` wait on the screen "פניות לתמיכה", and are answered there.
Files and Loom links go both ways: from the app, by mail, and with an answer.
Open: a Loom link may be blocked for the person who gets it on a filtered connection; there is no notice outside Laiby that a ticket waits, only the number in the menu.

**2026-12-29: The third group of the standard.** Hebrew dates and festivals beside every date, a bell, erasing a person for good, axe checks on every screen, public accessibility and privacy statements (drafts), and the list of people as a table of the business's own: fields, conditions, columns, saved views, a file to take away.
Checked: server tests on PGlite and PostgreSQL, browser QA (405), five end-to-end runs, the prototype comparison, two independent reviews with the findings fixed. Not checked: live accounts; screen readers by ear.
Open: the details in `app/src/data/legal.ts`, and a lawyer and an accessibility expert for both texts. Pictures on a record are not built. Changing `SECRET_KEY` makes the marks of erased people useless.
Next: the founder's API key for the assistant, the Google client ID, and the live server.

**2026-12-29: Anyone can open a business.** Founder's decision. After a code or Google, a new person gives a name, sees their address and whether it is free, and may name a domain they already have; it then waits on the screen "דומיין". Off until the founder turns it on in the new screen "עסקים", where businesses are also stopped, resumed and trusted. New businesses start with limits, and any business whose mail comes back or is marked as spam is stopped automatically (`server/README.md`).
Checked: server tests on PGlite and PostgreSQL 16, upgrade of an existing database, browser QA, six end-to-end runs, a security review whose must-fix findings were closed and tested. Not checked: the fixes were not reviewed a second time; live mail; a real filter.
Open before marketing: terms of use and a privacy policy, written with a lawyer.

**2026-12-29: Drafts of the whole business, and pictures of people.** Drafts, their versions and their trash moved from the browser to the server, with autosave, the log, handing over to whoever may send, and a choice between two versions when two people wrote at once. Drafts that waited in a browser move by themselves. A person on the list can have a picture, private to the business. "Open sign-up", from the other branch, is merged; a new business has small limits for both.
Checked: 305 server tests on PGlite and on PostgreSQL 16, the upgrade of a database made by the live version, browser QA (430), nine end-to-end runs, the prototype comparison (nothing in the workspace changed), a security review and a code review with every finding fixed and tested. Not checked: the fixes were not reviewed a second time; live mail and real Google; a real filter.
Open: the live server still runs `c7c7a99` and has none of this (`deploy/README.md`, "Update"). The conversation with Laiby stays in the browser of whoever had it, on purpose.
Next: the Google client ID, the live mail checklist, and then the AI assistant.

**2026-12-30: Homepage and packages.** A visitor to the plain address sees a homepage with a price by list size, built like MailerLite's: free (250 people, 2,500 mails), business (10 mails for each person, team of 3), pro (no mail quota), 14 trial days, 10% off for a year. Sign-in moved to `#/enter`. The limits are real on the server. The prices are a proposal the founder has not confirmed (MailerLite's dollar prices at 3.32, with 18% VAT). Not done: paying (waits for UPAY's documents), terms of use (with the lawyer).

**2026-12-30: Laiby really writes, and prices in dollars.** Seven choices of model were compared on 24 to 36 Hebrew requests (`docs/model-comparison.md`); the best one writes and changes mails in the workspace. It never sends, and a mail with an unfilled gap such as [תאריך] cannot be sent. Each package has a number of requests a month, and all businesses together have a ceiling of dollars a day. Prices are MailerLite's, in dollars before VAT, with the sum including VAT under each.
Checked: against the real model in a browser, once; the rest with a stand-in. Not done: signup forms and flows are still examples; the numbers of requests (10, 100, 500; 50 in the trial) are a proposal the founder has not confirmed; the privacy text now names OpenAI and waits for the lawyer, as do prices shown before VAT.
Next: the server's own OpenAI key (`deploy/ai-key.sh`), then paying.
