#!/usr/bin/env bash
# Creates db.env, migrate.env and app.env (mode 600) with fresh random secrets, from
# app.env.example. All-or-nothing and never overwrites: if any of the three exists, it changes
# nothing, so the database passwords in the three files can never drift apart. Prints no secret.
set -euo pipefail
cd "$(dirname "$0")"
umask 077

for f in db.env migrate.env app.env; do
  if [ -e "$f" ]; then echo "refusing: deploy/$f already exists — nothing was changed." >&2; exit 1; fi
done
command -v openssl >/dev/null || { echo "openssl is required" >&2; exit 1; }
# All-or-nothing: any failure from here on removes whatever this run already wrote.
trap 'rc=$?; if [ $rc -ne 0 ]; then rm -f db.env migrate.env app.env; echo "failed — no file was kept." >&2; fi' EXIT
gen() { openssl rand -hex 32; }   # hex: URL-safe inside postgres:// and inside a webhook path

POSTGRES_PASSWORD=$(gen); OWNER=$(gen); APP=$(gen); SYSTEM=$(gen); SECRETS=$(gen)

cat > db.env <<ENV
POSTGRES_PASSWORD=${POSTGRES_PASSWORD}
MAILING_OWNER_PASSWORD=${OWNER}
MAILING_APP_PASSWORD=${APP}
MAILING_SYSTEM_PASSWORD=${SYSTEM}
MAILING_SECRETS_PASSWORD=${SECRETS}
ENV

cat > migrate.env <<ENV
DATABASE_OWNER_URL=postgres://swenlly_owner:${OWNER}@mailing-db:5432/swenlly
SWENLLY_DB=swenlly
ENV

sed -e "s/__MAILING_APP_PASSWORD__/${APP}/" \
    -e "s/__MAILING_SYSTEM_PASSWORD__/${SYSTEM}/" \
    -e "s/__MAILING_SECRETS_PASSWORD__/${SECRETS}/" \
    -e "s/__SESSION_SECRET__/$(gen)/" \
    -e "s/__INBOUND_WEBHOOK_PATH_SECRET__/$(gen)/" \
    -e "s/__DELIVERY_WEBHOOK_PATH_SECRET__/$(gen)/" \
    -e "s/__BREVO_WEBHOOK_TOKEN__/$(gen)/" \
    app.env.example > app.env

if grep -qE '^[A-Z0-9_]+=.*__[A-Z_]+__' app.env; then echo "a placeholder was left unfilled in app.env" >&2; exit 1; fi
chmod 600 db.env migrate.env app.env
echo "created deploy/db.env, deploy/migrate.env, deploy/app.env (mode 600)."
echo "still empty in app.env (fill them on this server, with an editor):"
grep -nE '^(MAILGUN_WEBHOOK_SIGNING_KEY|MAILGUN_API_KEY|MAILGUN_INBOUND_AUTHSERV_ID|BREVO_API_KEY|GOOGLE_OAUTH_CLIENT_ID|GOOGLE_OAUTH_CLIENT_SECRET|GOOGLE_OAUTH_REFRESH_TOKEN|GOOGLE_DRIVE_ROOT_FOLDER_ID|ZOHO_CLIENT_ID|ZOHO_CLIENT_SECRET|ZOHO_REFRESH_TOKEN|ZOHO_TEAM_FOLDER_ID|OPERATOR_ALERT_EMAIL)=$' app.env | sed 's/^/  line /'
