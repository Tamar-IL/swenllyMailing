# Laiby server

People join by mailing an address, get one reply, and appear on the owner's screen at once. Campaigns are planned, sent and counted here. Node 22 runs the TypeScript directly; there is no build step.

## Try it on your computer

```bash
cd app && npm install && npm run build && cd ../server && npm install
npm run tenant -- "סטודיו אגוז" egoz owner@example.com
npm start
```

Open http://localhost:8787 and sign in with the owner's address. Without provider keys, mail (including the sign-in code) is printed in the terminal, not sent. Data is kept in `server/data`.

## Settings

Environment variables, or a `.env` file here (never committed). With `NODE_ENV=production` the server refuses to start when a setting not marked optional is missing or cannot work, and lists every problem. To put it on a server, see `deploy/README.md`.

| Name | Meaning |
|---|---|
| `DATABASE_URL` | PostgreSQL, `postgres://…`. The user must be allowed to create the role `laiby_app` on the first start |
| `AMAZON_KEY_ID`, `AMAZON_SECRET` | An access key of the Amazon account that carries the mail, with `deploy/amazon-policy.json` |
| `AMAZON_ACCOUNT` | The 12 digits of that account |
| `AMAZON_REGION` | Optional. `eu-north-1` (Stockholm) unless said otherwise. The approval to send is for one region |
| `MAIL_DOMAIN` | The domain of all join addresses: `laiby.app` |
| `FOUNDER_EMAIL` | The one person who runs Laiby: the address they sign in with, outside `MAIL_DOMAIN`. Only they see the tickets and the corrections tool. No support mail is sent to it |
| `PUBLIC_URL` | The address of the site: `https://laiby.app`. Pictures in mail are loaded from it |
| `PROXIES` | How many proxies stand in front of the server, usually `1`. A wrong number lets one visitor use up everyone's sign-in tries |
| `SECRET_KEY` | 32 characters or more. Locks the secrets of authenticator apps in the database, and the marks of people who were erased. Changing it makes old marks useless, so an old file could bring those people back |
| `OPENAI_KEY` | Optional. Laiby really writes. Without it the workspace shows marked examples |
| `LAIBY_DAILY_USD` | Optional. The most all businesses together may cost in 24 hours: 5 dollars unless said otherwise |
| `LAIBY_MODEL` | Optional. A model and its effort. The default won the comparison in `docs/model-comparison.md` |
| `GOOGLE_CLIENT_ID` | Optional. Opens "Sign in with Google" and One Tap |
| `SENTRY_DSN` | Optional. Errors of the server and the screens, and one sign of life for all the jobs |
| `RELEASE` | Optional. The version shown by `/health` and written on error reports |
| `PORT` | Default 8787 |

## Connecting the mail

Amazon SES carries it both ways. Laiby itself was not yet tried with the live account.

- **Setup:** `node src/amazon-setup.ts` makes everything in the account and prints the DNS records. Safe to run again.
- **Sending** (`amazon.ts`): each mail is built here and sent alone, at 80% of the speed the account allows. Opens and clicks are never followed.
- **Receiving:** Amazon keeps an arriving mail in a private store (`laiby-mail-<account>`) and sends a signed notice to `/hooks/amazon`. Only the mail of Laiby's own domains is taken in: the rule names them one by one. Laiby checks the signature, reads the mail and deletes it. Every five minutes it also takes in mail older than ten minutes whose notice never came. Leftovers go after 14 days.
- **Reports** come the same way: accepted, delivered, returned, complaint.
- **Without Amazon:** set `BREVO_KEY`, `BREVO_HOOK_TOKEN`, `MAILGUN_SIGNING_KEY` and, for the studios' domains, `MAILGUN_API_KEY` and `MAILGUN_REGION` (`eu` or `us`). Mailgun forwards to `/hooks/mail/mime`; Brevo reports to `/hooks/brevo`.

Run **one** server process: live updates and the sign-in limit are kept in its memory. The mail queue itself is safe with several.

## People and permissions

- A person comes in with a mailed code or with Google. Only someone who is in a business, or was invited, gets a code. An invitation needs no secret link: holding the invited mailbox is the proof.
- Four roles, and a personal choice of abilities for each person. One table, `app/src/data/roles.ts`, serves the screens and the server. The server reads the role again on **every** request, and refuses what it does not know.
- Whoever manages, sends, imports or connects a domain needs a second step: a passkey, or an authenticator app. Nothing opens before it. Changes to the team and to the account's protection ask for it again after 30 minutes.
- A session ends after 12 quiet hours or after 7 days, and at once when a person is removed or signs out everywhere.
- `src/account.ts` is the person, `src/team.ts` the business's team, `src/second.ts` the codes, `src/google.ts` Google's token, `src/monitor.ts` the reports.

A browser test of all of it: `node scripts/e2e-team.cjs`.

## What happens to a mail

| Mail | Result |
|---|---|
| Verified, to a join address | On the list; the address's reply goes out |
| Sender or recipient cannot be verified, or older than two days | Held for the owner. No mail goes out |
| "הסרה" and similar, first line or subject | Removed, verified or not |
| From someone already on the list, or an answer from someone who left | Forwarded to the owner |
| Automatic mail, bounces, more than 5 a day from one sender | Ignored |

"Verified" means DMARC, checked here on the raw message. Outlook does not sign the recipient line, so its mail counts only within an hour and never brings back someone who left.

**Accepted risk:** a forged "הסרה" can remove a person. The other choice is to keep mailing someone who asked to stop. The record says when the sender was not verified.

## How a campaign is sent

1. The owner approves the mail; the content is checked and stored as it is. The approval names the save that was on the screen (`rev`), so a draft that changed meanwhile is not sent.
2. At its time, the recipients are written down, one row per person. That row is why nobody gets the same mail twice.
3. Mail goes out 25 at a time. Before each batch the calendar and each person's status are read again. At 14:00 before Shabbat or a festival the send stops, and goes on at 8:00 on the next open day.
4. A mail that could not start within an hour of its time returns to draft, and the owner is told by mail.

| Trouble | What happens |
|---|---|
| No answer from Amazon, or a crash | Tried again after 10 and 20 minutes, unless Amazon reports meanwhile that it has the mail. Amazon has no key against second copies, so when that report is late too, one person may get two. After that it is counted as not delivered, unless a report says otherwise |
| Amazon is unreachable, too busy, or the daily limit is used up | Everything waits and goes on by itself, for up to five days |
| A studio's own domain stopped working | Its mail waits, the domain is looked at, and the rest leaves from our address. Other studios go on |
| The server is down | Amazon repeats its reports for up to an hour, and arriving mail waits in the store for 14 days |
| Address refused | Counted as not delivered; the others go on |
| Hard bounce or complaint | The person is blocked |

Every mail ends with the unsubscribe line, which cannot be hidden or restyled. Decorative images are not sent; the owner's own pictures are made lighter, stored here and shown to whoever has their random address.

## Files

`campaigns.ts` planning, sending, counting · `render.ts` blocks to mail · `media.ts` pictures · `inbound.ts` receiving and joining · `people.ts` what the owner sees and does · `mail.ts` building, queue, Brevo · `amazon.ts` Amazon both ways · `aws.ts` signing requests · `http.ts` web, sign-in, live updates · `schema.sql` tables; PostgreSQL itself keeps studios apart

## Checks

```bash
npm run check
node scripts/e2e.cjs
node scripts/e2e-campaigns.cjs
node scripts/e2e-files.cjs
node scripts/e2e-team.cjs
node scripts/e2e-keep.cjs
node scripts/e2e-drafts.cjs
node scripts/e2e-safe.cjs
node scripts/e2e-faces.cjs
node scripts/e2e-opening.cjs
```

`TEST_DATABASE_URL=postgres://…` runs the tests on a real PostgreSQL. **It empties that database.**

## Drafts

`src/drafts.ts` on this side, `app/src/data/drafts.ts` in the browser. A draft is a row in `campaigns` that was not sent: `doc` is what is being written, `history` its versions, and `content` stays what was approved. Forms and flows are kept the same way (`kind`) and are never sent.

- **Saving:** a second after the last change. Each save names the one it started from; when someone else saved in between the server answers 409, and the writer sees both versions and chooses. The other one stays among the versions.
- **Handing over:** whoever may write asks for a send (`handDraft`), with a note. Whoever may send plans, sends or returns it (`returnDraft`).
- **Old drafts:** those that were in a browser, and its trash, move here at the first visit after the change.
- **Private:** the conversation with Laiby stays in the browser of whoever had it.
- **What goes out:** a draft that is saved while someone has the send dialog open must be looked at again. Another time for a planned mail (`move`) never touches its words; new words enter it only from a dialog that shows them.
- **Whose page:** every change names the person and the business the page was opened for (`x-laiby-space`). The server refuses it when the session has moved to another business.
- **Without a connection:** the words wait in the browser, also when another page of it is open, and are tried again after longer and longer waits. A draft is not deleted while some of it was not saved.
- **Limits:** 300 open drafts in a business and 8 MB of present text together, because every screen reads them; 1.5 MB of versions in one, 150 MB in all. Old versions make room first.

## Pictures of people

`src/faces.ts`. PNG or JPEG up to 300 KB and 1024 pixels, checked by the bytes; the screen sends a small square without what the camera wrote into the file.
Unlike pictures in a mail they have no public address: only whoever is signed in to the business sees them. A replaced or removed one waits a day for undo and is then deleted. Erasing a person deletes all of theirs at once. An address that the studio wrote into a mail of its own stays there; the dialog names those mails.

## Files by mail

`src/files.ts`. A file in a mail is attached to every copy (up to 7 MB together). The owner may choose a button instead, for those who want it.
Each file has an address, `<studio>+<code>@…`. The button opens a ready mail to it, and the file comes back as an attachment.
The sender must pass DMARC; only the address chooses the file; it goes only to that sender. A person on the list gets it at once; anyone else answers one mail first.
Nobody is added to the list. Limits are in `FILE_LIMIT`; every decision is in `audit`. A file is under 4 MB, because some mailboxes refuse heavy mail and Brevo takes no more.

## A studio's own domain

`src/domains.ts`. Used only when the mail service and our proof record (`_laiby.<domain>`) both agree. Rechecked every six hours; after two misses the studio goes back
to our domain and its owner gets a mail. A domain that already has mailboxes is refused, and `mail.<domain>` is offered.

`node scripts/e2e-files.cjs` runs both in a real browser against the real server.

## What is kept

- **Log:** `audit`, read by `src/activity.ts`. Full managers see all; managers see all but the team and sign-ins; others nothing.
- **Trash:** 30 days, then the hourly clean-up deletes for good. A person returns only if the studio removed them and they have not left, complained or bounced since.
- **Export:** `src/export.ts`, full managers only, after a fresh second step. The link works once, for two minutes, in the same session; one export at a time.
- **Erasing a person:** `erase_person` in `schema.sql`, full managers only. What stays is a keyed mark of the address, so an old file cannot bring them back; a proven mail from them can.
- **Fields and views:** `src/fields.ts`, by the rules in `app/src/data/table.ts`. A deleted field and its values wait 30 days in the trash.
- **Bell:** `src/notices.ts` reads the same log. What is alike is counted by day in SQL.
- **Opening a business:** `src/opening.ts`. Off until whoever runs Laiby (`FOUNDER_EMAIL`) turns it on in the screen "עסקים"; the founder can always open one. Someone who proves an address by a code or by Google and belongs nowhere gets a pass of one hour (`openings`, cookie `laiby_open`), and nothing else is stored until `POST /auth/open`. An invitation from a business that opened itself is offered there, never accepted silently.
- **New businesses (`self and not trusted`) share little:** 200 mails a day, doubling after each good day up to 20,000; 5,000 people by import; 40 MB each of files, pictures in mails, pictures of people, and drafts; 10 invitations and 10 hand-approved joins a day; 3 domains a day. The founder lifts all of it with "עסק מוכר". Openings: 100 a day in all, 10 from one place, 3 from one private mail domain. Codes to unknown people: 400 a day, and none after 25 came back.
- **Packages:** `src/plans.ts` enforces, `app/src/data/plans.ts` holds every number and price. `tenants.plan` null means no limit (the founder, and studios the operator opened). A business that opened by itself gets 14 trial days (`trial_until`), then falls to `free`. Checked before a send, a schedule (by the package of that day), an import, a person added by hand and an invitation. Never on joining, leaving or replies. Nothing is sent to part of a list. **Paying is not connected:** a request in `#/plan` becomes a ticket, and the founder sets the package in "עסקים".
- **Laiby writes:** `src/laiby.ts` decides who, how much and what leaves; `src/writer.ts` holds the instructions and reads the answer. Mail addresses and phone numbers are replaced by marks before the text leaves, and the list of subscribers is never sent. The model returns words only: looks, files, pictures, links and HTML stay with their blocks. It has no way to send. `writings` keeps who, when and the cost, never the words. Each request holds the most it can cost until its real price is known, so many at once cannot pass the ceiling; one business can use half of it. A phone number, an address or a link that nobody gave becomes a gap, and a mail with a gap is not sent. To compare models again: `eval/run.ts`, then `eval/judge.ts`; it costs real money.
- **Automatic stop, for every business:** in seven days 3 spam marks above 0.3%, or more than 10% returned out of 50 or more. Campaigns, invitations and hand approvals stop, the owner gets a mail and the founder a ticket. Answers to people who write in go on.
- **Tickets:** `src/tickets.ts`, for `FOUNDER_EMAIL` only. Messages from inside the app and mail to `support@`, `info@`, `abuse@` and the like. The answer leaves from `support@`, and a reply to it joins the same ticket. Nothing is mailed to whoever runs Laiby. At most 20 an hour from one sender, 200 from strangers and 100 that are unproven; the rest waits in the mail store. Suspected spam is deleted after 30 days. Files are kept in the database (`ticket_files`): up to 5 of 10 MB each from inside the app, and whatever came by mail. They are deleted 90 days after the ticket is closed, or 7 days when the sender is not a proven customer; such senders share 50 MB a day. A program, a file of suspected spam, or one there is no room for is named in the ticket and not kept. An answer carries up to 7 MB. A Loom video is a link.
- **Corrections:** `src/corrections.ts`, for `FOUNDER_EMAIL` only. The tenant role has no access to the table.
