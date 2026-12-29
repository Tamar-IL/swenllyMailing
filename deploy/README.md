# Putting Laiby on `laiby.app`

One stack, `laiby`: the site (`laiby-web`) and its database (`laiby-db`). It runs on the shared server whose ports 80 and 443
belong to the Caddy of whatsapp-web-client. It opens no port of its own, and does not touch the older system at `mailing.swenlly.com`.

**Not yet tried:** `docker build` on the real server, and live Mailgun and Brevo accounts. Everything else here was run; see `docs/progress.md`.

## Addresses

| Address | Use |
|---|---|
| `https://laiby.app` | The site |
| `<studio>@laiby.app`, `<studio>.<group>@laiby.app` | Joining. **The address is the sign-up form**, so it is as short as possible |
| `laiby@laiby.app` | Sign-in codes |
| `info@`, `support@`, `postmaster@`, `abuse@` | Reserved: no studio can take them. Mailgun forwards them to your own mailbox (step 2) |

Mail to all of `laiby.app` goes to Mailgun, so do not also connect a Zoho or Google mailbox to this domain.
Do not change the mail domain after the first address is printed: the old addresses would stop working.

## 1. Accounts

1. **Mailgun:** add the domain `laiby.app`, region **EU**.
2. **Brevo:** Senders & Domains → add and authenticate `laiby.app`.
3. **Cloudflare → DNS:** enter the records both show. Mail records and the site records are all **DNS only** (grey cloud).

| Record | Rule |
|---|---|
| MX on `laiby.app` | Mailgun's two hosts only |
| SPF (TXT, `v=spf1 …`) | **One** record on the name. If both ask for one, join them: `v=spf1 include:<mailgun's> include:<brevo's> ~all` |
| DKIM | One from each service. They have different names and live side by side |
| DMARC (TXT on `_dmarc`) | One record. Start with `p=none`; move to `p=quarantine` after two quiet weeks |
| A on `laiby.app` and `www` | The server's IP address. Add these last, just before step 4 |

## 2. Mailgun routes

**First route, priority 0:** forward to your own mailbox, and tick **Stop**. Expression:

```
match_recipient("^(info|support|postmaster|abuse)@laiby.app$")
```

**Second route, priority 10:** forward to `https://laiby.app/hooks/mail/mime`, and tick **Stop**. Expression:

```
match_recipient(".*@laiby.app")
```

The address must end in `/mime`: only then does the whole signed message arrive.

## 3. Brevo settings

- **Tracking:** Settings → Transactional emails → Tracking: turn tracking off, or choose anonymous. If the account offers
  per-contact tracking consent, turn that on; the server already asks for no tracking.
  Brevo may still add an open pixel and pass **links and buttons through its own address, which a filter can block**. Check a real mail in step 6.
- **Authorized IPs:** if blocking of unknown addresses is on, add the server's IP address.

## 4. Install, on the server

```bash
git clone -b claude/quirky-heisenberg-s8ggaz https://github.com/Tamar-IL/swenllyMailing.git /opt/laiby
cd /opt/laiby/deploy
./make-secrets.sh
nano laiby.env              # MAILGUN_SIGNING_KEY (HTTP webhook signing key) and BREVO_KEY; MAILGUN_API_KEY to open "דומיין". Never in a chat
docker compose build
RELEASE=$(git rev-parse --short HEAD) docker compose up -d
docker compose logs laiby-web   # "Laiby is running on https://laiby.app"
```

The server refuses to start while a setting is missing or wrong, and says which.

Then the public address. Append with `>>`: that file is mounted alone, and an editor that replaces it leaves Caddy reading the old copy.

```bash
cat Caddyfile.snippet >> /root/whatsapp-web-client/deploy/Caddyfile
docker exec whatsapp-web-client-caddy-1 caddy validate --config /etc/caddy/Caddyfile
docker exec whatsapp-web-client-caddy-1 caddy reload --config /etc/caddy/Caddyfile
curl https://laiby.app/health
./brevo-webhook.sh
```

If Cloudflare's orange cloud is ever turned on for the site, change `PROXIES` to `2` and run `docker compose up -d`.

### Domains of the studios

With `MAILGUN_API_KEY` set, the screen "דומיין" opens a studio's own domain at Brevo and Mailgun, shows its records, checks them and
adds its Mailgun route (priority 20) by itself. Without the key the screen still guides the purchase, and connecting stays closed.
Mailgun and Brevo plans limit how many domains one account may hold; check yours before offering this widely.

## 5. Open a studio

```bash
docker compose exec laiby-web node src/tenant.ts "סטודיו אגוז" egoz owner@example.com
```

The owner signs in at `https://laiby.app` with a code sent by mail, chooses a second step, and invites the team from "צוות והרשאות". There is no password.

Someone who lost the second step **and** the recovery codes: a full manager of the business resets it from the team screen. When that person is the only one, or belongs to another business too, first make sure by phone who is asking, and then:

```bash
docker compose exec laiby-web node src/tenant.ts reset-second owner@example.com
```

## 6. Before the first customer

Do each one from an ordinary mailbox **and** from a filtered device.

- [ ] The sign-in code arrives, and not in spam
- [ ] A mail to `<studio>@laiby.app` adds the sender, and the reply arrives
- [ ] The reply's details show SPF, DKIM and DMARC as `pass`
- [ ] A mail to many (2 or 3 people) arrives; a picture is seen; **a button opens behind the filter**
- [ ] A mail with an **attached file** arrives in Gmail and on a filtered device, with the file
- [ ] A mail with a **file button**: the button opens a ready mail; the file comes back to a person on the list, and to a stranger after one answer. Try a file close to 4 MB
- [ ] A test domain connects through "דומיין", and a mail sent from it shows `pass`
- [ ] "הסרה" removes the person, and the next mail does not reach them
- [ ] The campaign shows the mail as delivered, so Brevo's reports arrive
- [ ] A mail to `info@laiby.app` reaches your own mailbox
- [ ] A backup was made and restored (below)

Then start small and raise the number week by week: the domain has no history. Brevo's free plan sends 300 mails a day.

## 7. Google, errors and alerts

**Google sign-in.** In Google Cloud: APIs & Services → Credentials → Create OAuth client ID → Web application. Authorized JavaScript origins: `https://laiby.app` (nothing after it).
No redirect address and no client secret are needed. Put the client ID in `GOOGLE_CLIENT_ID`. On the consent screen, publish the app. Where a filter blocks Google, the button does not appear and the mailed code still works.

**Errors (Sentry).** Create one project (type: Node.js), and put its DSN in `SENTRY_DSN`. The server and the screens both report to it; the screens go through `https://laiby.app/monitor`, because filters may block Sentry itself.
Mail addresses, names and mail text are removed before anything is sent. In the project: Alerts → notify by mail on a new error.
Error places in the screens show the packed file, because source maps are not uploaded.

**Is it alive?** Point a monitor (Sentry Uptime, or any other) at `https://laiby.app/health` every minute or so, with an alert after two failures. It answers 200 with what works, or 503 with what does not.
The jobs (letters, campaigns, domains, tidy) also give Sentry one shared sign of life every five minutes, `laiby-jobs`. A job that fails or falls silent raises an alarm even while the site answers; `/health` names which. It appears in Sentry → Crons after the first minutes. Sentry's free plan has one such alarm and one uptime monitor, which is what Laiby needs.

- [ ] Google signs in an invited address
- [ ] A test error reaches Sentry, and holds no address
- [ ] Stop `laiby-web` for five minutes: the alert arrives

## Every day

```bash
/opt/laiby/deploy/backup.sh                                            # by hand
echo '17 2 * * * root /opt/laiby/deploy/backup.sh' > /etc/cron.d/laiby   # every night
```

Copies stay on the same disk, so also copy `/root/backups/laiby` to another place. To try one, restore it beside the live data:

```bash
docker compose exec laiby-db createdb -U laiby trial
docker compose exec -T laiby-db pg_restore -U laiby -d trial < /root/backups/laiby/<file>.dump
docker compose exec laiby-db psql -U laiby trial -c "select count(*) from subscribers"
docker compose exec laiby-db dropdb -U laiby trial
```

Update: `git pull && docker compose build && RELEASE=$(git rev-parse --short HEAD) docker compose up -d`. Back up first. The database updates itself at start.
Stop: `docker compose down`. This keeps the data; **`down -v` deletes it**.

**A copy from before there were teams** needs one new line in `laiby.env` before the update, or the server will not start: `echo "SECRET_KEY=$(openssl rand -hex 32)" >> laiby.env`.
Its owner becomes the first full manager by itself, and everyone signs in once more. Keep `SECRET_KEY` apart from the backups: a backup without it still opens, but everyone must set a new second step.
