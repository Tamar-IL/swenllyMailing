# Laiby against the founder's system standard

Checked on 2026-12-29 by reading the code and running the tests. The standard is the founder's `system-build-standards` skill, plus "a message to support".
**Done** = built and tested here. **Part** = something is missing, named in the row. **No** = not built.

| # | Requirement | State | What exists | What is missing |
|---|---|---|---|---|
| 1 | Google sign-in and One Tap | Built, not live | The button and One Tap; the server checks signature, audience, issuer, time, verified address and a question tied to the browser. The mailed code stays, for filtered connections | Needs a Google client ID, then a try with real Google |
| 2 | Sentry, uptime, alerts | Built, not live | Sentry on both sides with addresses and text removed; the screens report through our own server. `GET /health` names what works, 503 when something does not. The jobs give one shared sign of life. The project `laiby` exists in Sentry, and a real error from the server and from a screen arrived with the address in it removed | The DSN in the live server's settings, and a monitor on `/health` once the site is up. Source maps are not uploaded. No performance tracing |
| 3 | No messages on Shabbat or Yom Tov | Done, one gap | Mail to many stops from 14:00 on the eve until 8:00 after. Every other mail asks Hebcal in that window, and waits on any doubt. Our calendar agreed with Hebcal's on every day of 2026–2046 | Holding and releasing are not written to the activity log. Outside the window Hebcal is not asked, on purpose: its faults must not stop ordinary days |
| 4 | Airtable-style data screens | Mostly done | Subscribers: the business's own fields (text, number, date, choice, yes or no), chosen columns, conditions joined by all or any, three sort levels, views the team shares as tabs, a CSV of what is on the screen, and an import that fills the fields. Campaigns: tabs, search, calendar | Pictures on a record. The CSV button is for managers, but every member who may see the list already has it on their screen |
| 5 | Created and edited by; activity log | Done | A log by day, with tabs and a filter by person, open to managers. Who added and who last changed each person, group, file and mail, written by the database itself | What happened before 2026-12-29 has no name beside it. Holding a mail for Shabbat is not in the log |
| 6 | Dashboard with quick actions | Done | Overview: next mail, growth, reply rates, what needs attention, recent mails, new mail | — |
| 7 | "Send to Claude" corrections, without an API | Done | Point at any element, write, and copy the open list for Claude. Only for the person in `FOUNDER_EMAIL`; the content of what was pointed at is not copied | The AI workspace in reference mode has no button, on purpose |
| 8 | Roles, permissions, invitations | Done | Four roles, and exact abilities for one person; invite only; every role tested against every ability on the server; removal closes open pages at once; changes are recorded and told to the other full managers | A draft stays in the browser of whoever wrote it, so staff cannot yet hand a draft to a manager to send |
| 9 | Trash with 30-day restore | Done | One screen for groups, files, people the studio removed, dismissed requests and drafts. Whoever asked to leave, complained or was blocked never appears and cannot be restored | Drafts and their trash stay in the browser that wrote them |
| 10 | Backups and full export | Part | Export of everything in one ZIP (tables for Excel, mails, files) after a fresh second step. `deploy/backup.sh`: daily copy, checked, kept 14 days; a restore was tried | Copies away from the server, encryption, 30 days |
| 11 | Full security | Part | See below | See below |
| 12 | Accessibility and privacy, Israel | Built, texts are drafts | Automatic axe checks on every screen, computer and phone; keyboard, focus, contrast, reduced motion; consent record; the way out in every mail; a full manager can erase a person for good, and an old file cannot bring them back; an accessibility statement and a privacy policy, public pages | The business's details in `app/src/data/legal.ts`, and a check of both texts by a lawyer and an accessibility expert |
| 13 | Hebrew dates | Done | Beside every date and in the scheduling calendar, with the names of festivals. Each person may choose Gregorian, Hebrew or both. Compared with Hebcal over six years | The Hebrew day changes at midnight, not at sunset |
| 14 | Notifications in the app | Done | A bell with a number, new and earlier, and a choice of what to hear about. Each role hears only what it may see | Nothing is sent outside Laiby |
| 15 | Warning when scheduling for Shabbat or Yom Tov | Done | Such a time cannot be chosen, and the reason is shown. This is stricter than a warning | — |
| 16 | A message to support | Done | From both menus, from Laiby and by mail to `support@`. All become tickets on a screen for `FOUNDER_EMAIL` only; the answer leaves by mail and a reply joins the ticket. Nothing reaches the founder's own mailbox | Not tried with a live mail account |

## Security in detail

**Exists:** hashed session tokens in an `HttpOnly` cookie, codes limited by address and by visitor, origin check on every change, row-level security, parameterised queries,
input checked on the server, content security policy, HSTS, signed incoming hooks, secrets only in the environment, no known faults in the packages (`npm audit`, both sides).

**Added since:** a second step (passkey or authenticator app, ten recovery codes) that managers and senders cannot skip, asked again after 30 minutes for changes to the team or the account; a list of open sessions and "sign out everywhere"; notice of a sign-in from a new browser; a limit of requests for each person.

**Differs from the standard on purpose:** a quiet session ends after 12 hours, not 30 minutes: a studio's page stays open all day to show who joined. What is sensitive asks again after 30 minutes.

**Missing:** a firewall in front;
automatic scans for faults and secrets; a scan of uploaded files; a written plan for an incident; an outside security test.

## Another build in this repository

The branch `claude/sleepy-goldberg-v918p9` holds an older and larger build. By its own notes it has team invitations, viewer and bookkeeper roles, exports, alerts, automations, forms and an AI assistant.
A text search found no Sentry and no Hebcal there either. It was not run or tested for this check. The founder chose the present build on 2026-12-27; parts of the other may be worth bringing over.

## Order proposed

1. **Before the first customer:** ~~Google sign-in, users and roles, two-step sign-in, Sentry and uptime~~ (built 2026-12-29), copies away from the server.
2. ~~Activity log with created and edited by, 30-day trash, full export, corrections to Claude~~ (built 2026-12-29).
3. ~~The rest of the data screens, Hebrew dates everywhere, notifications, accessibility statement and privacy policy~~ (built 2026-12-29).
