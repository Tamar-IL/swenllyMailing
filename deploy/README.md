# Deploy — Swenlly Mailing on the shared host (`mailing.swenlly.com`)

One Docker Compose stack in this directory: `swenlly-mailing` (web + worker, `ROLE=both`) and
`mailing-db` (Postgres 16). It runs on **MainSwenlly**, a shared server whose ports 80/443 belong
to the whatsapp-web-client project's Caddy. Nothing here binds a host port.

```
internet ─443─▶ whatsapp-web-client-caddy-1 ──(network whatsapp-web-client_default)──▶ swenlly-mailing:3000
                                                                                         │
                                                         (network mailing-internal, no egress)
                                                                                         ▼
                                                                                     mailing-db:5432
```

## Rules this layout keeps (do not "simplify" them away)

| Rule | Why |
|---|---|
| No `ports:` on any service | Docker-published ports bypass ufw. Caddy reaches the app by container name. |
| Service names `swenlly-mailing`, `mailing-db` — never `app`, `db`, `web`, `caddy` | Every service name becomes a DNS alias on the networks it joins. The shared network already answers to `app` (the WhatsApp site); a second `app` would split its traffic. |
| `mailing-db` only on `mailing-internal` (`internal: true`) | No other project's container can reach the database; the database has no internet. |
| `mem_limit`, `cpus`, `oom_score_adj: 500` | Shared host with ~2 GB free and no swap: these containers are killed first, not the live sites. |
| Migrations as `mailing-migrate` (profile `ops`) with `migrate.env` | Only the migration run holds the schema-owner role; the long-running app never does. |
| `app.env` provider keys start EMPTY | `apps/api/src/config.ts` refuses to boot with an empty live credential. A placeholder string would boot and fail per request. |

## First install (run as root on the server)

```bash
git clone -b claude/cool-maxwell-jk8iw3 https://github.com/Tamar-IL/swenllyMailing.git /opt/swenlly-mailing
cd /opt/swenlly-mailing/deploy
./make-secrets.sh                 # db.env, migrate.env, app.env (600); never overwrites
nano app.env                      # fill the keys it listed — on the server, never in a chat
docker compose build              # needs the swap file on this host (see the server notes)
docker compose up -d mailing-db
docker compose --profile ops run --rm mailing-migrate
docker compose up -d swenlly-mailing
docker exec whatsapp-web-client-caddy-1 wget -qO- http://swenlly-mailing:3000/healthz
```

Then DNS (`mailing` A record, DNS only) and the Caddy block in `Caddyfile.snippet`, appended to
`/root/whatsapp-web-client/deploy/Caddyfile` with `>>` (the file is bind-mounted as a single file;
an editor that replaces it leaves the container reading the old copy), `caddy validate`, then
`caddy reload`, then commit the Caddyfile in the whatsapp-web-client repo.

## What to fill in `app.env`

| Key(s) | From |
|---|---|
| `MAILGUN_API_KEY`, `MAILGUN_WEBHOOK_SIGNING_KEY` | Mailgun → API keys / Webhook signing key |
| `MAILGUN_INBOUND_AUTHSERV_ID` | Mailgun's receiving MX host (`mxa.mailgun.org` US). Must be typed explicitly; see `docs/30-runbook.md`. |
| `PLATFORM_MAIL_DOMAIN` | Your Mailgun receiving domain (default `mg.swenlly.com`). |
| `BREVO_API_KEY` | Brevo → SMTP & API → API keys |
| `GOOGLE_OAUTH_*`, `GOOGLE_DRIVE_ROOT_FOLDER_ID` | The central Google account's OAuth client + refresh token (scope `drive.file`) |
| `ZOHO_*` | Zoho API console (WorkDrive, paid plan) |
| `OPERATOR_ALERT_EMAIL` | Where anomalies are mailed. Required whenever any provider is live. |

No key for a provider yet? Set that one `PROVIDER_*` to `fake` — the five switches are
independent. Do not leave a live provider with a dummy key.

Deliberately still OFF, each with its own go-live step in `docs/30-runbook.md`:
`INBOUND_AUTHRESULTS_VERIFIED=false` (until the live Mailgun capture), `BILLING_ENABLED=false`
(the upay adapter is not built), `GOOGLE_CONNECT_ENABLED=false`, `CANARY_INTERVAL_MS=0`.

## Provider URLs to configure (values come from `app.env`)

- **Mailgun inbound** — `create-tenant.ts` creates the route itself:
  `https://mailing.swenlly.com/hooks/inbound/<INBOUND_WEBHOOK_PATH_SECRET>/mime`
- **Brevo delivery events** → `https://mailing.swenlly.com/hooks/delivery/<DELIVERY_WEBHOOK_PATH_SECRET>`
  with header `X-Brevo-Token: <BREVO_WEBHOOK_TOKEN>`.
- **Mailgun DNS** for `PLATFORM_MAIL_DOMAIN` (MX/SPF/DKIM on the `mg` subdomain — never the apex
  `swenlly.com`, whose MX is Zoho Mail).

## First customer

```bash
cd /opt/swenlly-mailing/deploy
docker compose run --rm --no-deps swenlly-mailing node_modules/.bin/tsx scripts/create-tenant.ts \
  --slug <slug> --name "<display name>" --owner-email <owner@example.com>
```

It prints the generated owner password once. Idempotent: re-running retries a route that failed.

## Update to a new version

```bash
cd /opt/swenlly-mailing && git pull
cd deploy && docker compose build swenlly-mailing
docker compose --profile ops run --rm mailing-migrate
docker compose up -d swenlly-mailing
```

## Backups (both, together — they are useless apart)

```bash
mkdir -p /root/backups && chmod 700 /root/backups
docker exec swenlly-mailing-db pg_dump -U postgres -Fc swenlly > /root/backups/mailing-$(date +%F).dump
docker run --rm -v swenlly-mailing_mailing-blobs:/b:ro -v /root/backups:/o alpine tar czf /o/mailing-blobs-$(date +%F).tgz -C /b .
```

`PROVIDER_BLOB=fs` keeps every file's canonical bytes in the `mailing-blobs` volume on this one
disk — acceptable interim, not the production target (`docs/design/16-deploy.md` §2). Move to
`PROVIDER_BLOB=s3` (five `BLOB_S3_*` keys) before customers other than the founder upload files.

## Remove everything (does not touch any other project)

```bash
cd /opt/swenlly-mailing/deploy && docker compose down        # keeps the data volumes
docker compose down -v                                      # ALSO deletes the database and files
```

Then delete the `mailing.swenlly.com` block from the Caddyfile, validate, reload.
