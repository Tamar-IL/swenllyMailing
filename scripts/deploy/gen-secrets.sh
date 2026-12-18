#!/usr/bin/env bash
# scripts/deploy/gen-secrets.sh <staging|production> — create the two real env files from the
# .example files if they are missing, and fill every secret that can be GENERATED. Provider
# credentials (Mailgun, Brevo, Google, Zoho, Object Storage) are never invented: they stay
# `replace-me` until the operator pastes real ones, and first-boot.sh/release.sh refuse to run
# while any remain.
#
# Idempotent: only a value that is literally `replace-me` is ever replaced, so re-running never
# rotates a secret that is already set (rotating DB passwords or TOKEN_KEK blindly would lock you
# out of the database or of stored customer tokens).
set -euo pipefail
# shellcheck source=scripts/deploy/lib.sh
. "$(dirname "$0")/lib.sh"

ENV_NAME="${1:-}"
case "$ENV_NAME" in staging|production) ;; *) die "usage: gen-secrets.sh <staging|production>" ;; esac
APP_ENV_FILE="$DEPLOY_DIR/env/$ENV_NAME.env"
COMPOSE_ENV_FILE="$DEPLOY_DIR/env/$ENV_NAME.compose.env"
command -v openssl >/dev/null || die "openssl is required"

umask 077
for pair in "$APP_ENV_FILE:$APP_ENV_FILE.example" "$COMPOSE_ENV_FILE:$COMPOSE_ENV_FILE.example"; do
  f="${pair%%:*}"; ex="${pair#*:}"
  if [ ! -f "$f" ]; then cp "$ex" "$f"; info "created $f from the example"; fi
  chmod 600 "$f"
done

hex()  { openssl rand -hex "$1"; }
fill() { # fill FILE KEY VALUE — only when currently the placeholder
  if [ "$(env_get "$1" "$2")" = "replace-me" ]; then env_set "$1" "$2" "$3"; info "generated $2"; fi
}

fill "$APP_ENV_FILE" SESSION_SECRET                 "$(hex 32)"
fill "$APP_ENV_FILE" INBOUND_WEBHOOK_PATH_SECRET    "$(hex 32)"
fill "$APP_ENV_FILE" DELIVERY_WEBHOOK_PATH_SECRET   "$(hex 32)"
fill "$APP_ENV_FILE" TOKEN_KEK                      "$(openssl rand -base64 32)"
# FT-2: the contact HMAC key set (re-invite tombstones, platform block list). Generated ONCE; rotating
# it is a deliberate operator act (config.ts refuses a key set that drops a key id still in use).
fill "$APP_ENV_FILE" CONTACT_HMAC_KEYS              "{\"k1\":\"$(openssl rand -base64 32)\"}"

# Database passwords: hex => alphanumeric => safe in a URL and in the SQL first-boot.sh builds.
fill "$COMPOSE_ENV_FILE" POSTGRES_PASSWORD   "$(hex 24)"
fill "$COMPOSE_ENV_FILE" DB_OWNER_PASSWORD   "$(hex 24)"
fill "$COMPOSE_ENV_FILE" BACKUP_PASSPHRASE   "$(hex 32)"

db_name="$(env_get "$COMPOSE_ENV_FILE" DB_NAME)"
for pair in DATABASE_URL:swenlly_app DATABASE_SYSTEM_URL:swenlly_system DATABASE_SECRETS_URL:swenlly_secrets DATABASE_ASSISTANT_URL:swenlly_assistant; do
  key="${pair%%:*}"; role="${pair#*:}"
  cur="$(env_get "$APP_ENV_FILE" "$key" || true)"
  [ -n "$cur" ] || continue
  if [ "$(url_password "$cur")" = "replace-me" ]; then
    env_set "$APP_ENV_FILE" "$key" "postgres://${role}:$(hex 24)@postgres:5432/${db_name}"
    info "generated the $role password in $key"
  fi
done

remaining="$( { grep -h '=replace-me' "$APP_ENV_FILE" "$COMPOSE_ENV_FILE" || true; } | sed 's/=replace-me.*//' | sort -u | tr '\n' ' ')"
echo
if [ -n "$remaining" ]; then
  echo "Still to fill by hand (provider credentials only you can supply): $remaining"
else
  echo "No placeholders remain."
fi
echo "Back up BACKUP_PASSPHRASE and TOKEN_KEK somewhere OFF this server: without them the backups / stored customer tokens cannot be read."
