#!/usr/bin/env bash
# scripts/deploy/first-boot.sh <staging|production> [options]   — run ON THE SERVER, as the deploy user.
#
# Brings an empty server's stack up for the first time. Every step is idempotent, so a half-done
# first boot is fixed by fixing the cause and running this again:
#
#   1  preflight        env files complete, shape-checked, no `replace-me` left, docker present
#   2  validate         `docker compose config` + `caddy validate` against the real files
#   3  pull + build     the release image (IMAGE:IMAGE_TAG) and the backup sidecar
#   4  postgres up      waits for the healthcheck
#   5  roles            db/roles/roles.sql ONLY (never test-roles.sql: pg_signal_backend is a
#                       test-harness grant, docs/30-runbook.md §7.1 step 3), then role PASSWORDS
#   6  database         CREATE DATABASE + the REVOKE/GRANT block from scripts/db-up.sh, INCLUDING
#                       swenlly_secrets (O-1, R15-6: without it the Drive tier cannot read its vault)
#   7  migrate          the one-shot migrate service (swenlly_owner, forward-only, checksummed)
#   8  start            web, worker, caddy, backup; wait for health
#   9  probes           Object Storage PUT/GET/DELETE for BOTH buckets, via the real adapter/CLI
#  10  tenant           (optional) scripts/create-tenant.ts for the founder's first tenant
#  11  public check     GET https://APP_HOST/healthz through Caddy
#
# Options:
#   --tenant-slug S --tenant-name N --owner-email E   create the first tenant (all three or none)
#   --no-public-check                                  skip step 11 (DNS not pointed yet)
#
# Secrets: read from the env files at run time. Passwords reach Postgres on stdin, never argv.
set -euo pipefail
# shellcheck source=scripts/deploy/lib.sh
. "$(dirname "$0")/lib.sh"

use_env "${1:-}"; shift || true
SLUG=""; TNAME=""; OEMAIL=""; PUBLIC_CHECK=1
while [ $# -gt 0 ]; do
  case "$1" in
    --tenant-slug)  SLUG="${2:?}"; shift 2 ;;
    --tenant-name)  TNAME="${2:?}"; shift 2 ;;
    --owner-email)  OEMAIL="${2:?}"; shift 2 ;;
    --no-public-check) PUBLIC_CHECK=0; shift ;;
    *) die "unknown option: $1" ;;
  esac
done
if [ -n "$SLUG$TNAME$OEMAIL" ] && { [ -z "$SLUG" ] || [ -z "$TNAME" ] || [ -z "$OEMAIL" ]; }; then
  die "--tenant-slug, --tenant-name and --owner-email go together"
fi

info "1/11 preflight ($ENV_NAME)"
preflight_env
[ "$(env_get "$APP_ENV_FILE" INBOUND_AUTHRESULTS_VERIFIED)" = "false" ] \
  || warn "INBOUND_AUTHRESULTS_VERIFIED is not false: first boot is meant to start in the quarantine-everything state (runbook §2)"
APP_HOST="$(env_get "$COMPOSE_ENV_FILE" APP_HOST)"
if git -C "$REPO_ROOT" rev-parse --git-dir >/dev/null 2>&1; then
  at="$(git -C "$REPO_ROOT" describe --tags --exact-match HEAD 2>/dev/null || true)"
  [ "$at" = "$(env_get "$COMPOSE_ENV_FILE" IMAGE_TAG)" ] \
    || warn "this checkout is at '${at:-no tag}' but IMAGE_TAG is $(env_get "$COMPOSE_ENV_FILE" IMAGE_TAG): compose files and image should be the same release"
fi
DB_NAME="$(env_get "$COMPOSE_ENV_FILE" DB_NAME)"
[[ "$DB_NAME" =~ ^[a-z][a-z0-9_]*$ ]] || die "DB_NAME must be lowercase letters, digits, underscore"

info "2/11 validating compose + Caddyfile"
dc config -q
dc run --rm -T --no-deps caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null

info "3/11 pulling images and building the backup sidecar"
dc pull postgres caddy migrate web
dc build backup

info "4/11 starting postgres"
dc up -d postgres
wait_healthy postgres 120 || die "postgres did not become healthy"

info "5/11 roles (db/roles/roles.sql only) and role passwords"
psql_super -d postgres -f - < "$REPO_ROOT/db/roles/roles.sql"
# Passwords: roles.sql creates the four roles password-less (architecture §5: trust auth in dev/
# test). Over a TCP docker network that would let any container log in as any role, so each role
# gets the password from its URL. Validated alphanumeric above, so no quoting can break out.
set_password() { # role url
  local pw; pw="$(url_password "$2")"
  [[ "$pw" =~ ^[A-Za-z0-9]{16,}$ ]] || die "refusing a non-alphanumeric or short password for $1"
  printf "ALTER ROLE %s PASSWORD '%s';\n" "$1" "$pw" | psql_super -d postgres
}
set_password swenlly_app     "$(env_get "$APP_ENV_FILE" DATABASE_URL)"
set_password swenlly_system  "$(env_get "$APP_ENV_FILE" DATABASE_SYSTEM_URL)"
set_password swenlly_secrets "$(env_get "$APP_ENV_FILE" DATABASE_SECRETS_URL)"
# FT-2 Phase 4: the assistant principal. It ships OFF, so its URL may be absent from an older env file: then the role
# keeps no password and cannot log in over TCP (the image's pg_hba requires scram-sha-256).
assistant_url="$(env_get "$APP_ENV_FILE" DATABASE_ASSISTANT_URL || true)"
if [ -n "$assistant_url" ]; then set_password swenlly_assistant "$assistant_url"; fi
OWNER_PW="$(env_get "$COMPOSE_ENV_FILE" DB_OWNER_PASSWORD)"
[[ "$OWNER_PW" =~ ^[A-Za-z0-9]{16,}$ ]] || die "DB_OWNER_PASSWORD must be 16+ alphanumerics"
printf "ALTER ROLE swenlly_owner PASSWORD '%s';\n" "$OWNER_PW" | psql_super -d postgres
unset OWNER_PW

info "6/11 database $DB_NAME"
if [ "$(psql_super -d postgres -Atc "SELECT 1 FROM pg_database WHERE datname='${DB_NAME}'")" != "1" ]; then
  info "createdb $DB_NAME"
  psql_super -d postgres -c "CREATE DATABASE \"${DB_NAME}\" OWNER swenlly_owner ENCODING 'UTF8'"
fi
# MIRROR of scripts/db-up.sh's create_db_if_missing (per-database: `GRANT ... ON SCHEMA public`
# cannot live in roles.sql, which runs against `postgres`). swenlly_secrets is in BOTH lists.
# apps/api/test/unit/deploy-env.test.ts asserts this block equals db-up.sh's, so the two cannot
# drift apart silently (CLAUDE.md §3: a trust rule applies at every entrance).
psql_super -d "${DB_NAME}" \
  -c "REVOKE ALL ON SCHEMA public FROM PUBLIC;" \
  -c "GRANT ALL ON SCHEMA public TO swenlly_owner;" \
  -c "GRANT USAGE ON SCHEMA public TO swenlly_app, swenlly_system, swenlly_secrets, swenlly_assistant;" \
  -c "GRANT CONNECT ON DATABASE \"${DB_NAME}\" TO swenlly_app, swenlly_system, swenlly_secrets, swenlly_assistant;"

info "7/11 migrate"
dc run --rm -T migrate

info "8/11 starting web, worker, caddy, backup"
dc up -d web worker caddy backup
wait_healthy web 180 || die "web did not become healthy (docs: docker compose logs web)"
wait_healthy worker 180 || die "worker did not become healthy"

info "9/11 Object Storage probes"
# The blob bucket through the REAL adapter (config.ts + adapters/blob-s3, path-style as configured),
# so a wrong endpoint style or key fails here, not on the first customer upload.
dc run --rm -T --no-deps web node_modules/.bin/tsx scripts/deploy/blob-probe.ts
dc run --rm -T --no-deps -e BACKUP_DEST=s3 --entrypoint /deploy/backup.sh backup probe

if [ -n "$SLUG" ]; then
  info "10/11 creating tenant '$SLUG' (talks to the REAL Mailgun Routes API)"
  # DATABASE_URL comes from the env_file; no --database/--local, so scripts/lib/dbTarget.ts takes
  # its real-deployment branch (and refuses to guess a database if the URL were unset).
  dc run --rm -T --no-deps web node_modules/.bin/tsx scripts/create-tenant.ts \
    --slug "$SLUG" --name "$TNAME" --owner-email "$OEMAIL"
  echo "   (a generated owner password was printed above, once: save it now)"
else
  info "10/11 no tenant requested (re-run with --tenant-slug/--tenant-name/--owner-email, or run create-tenant.ts yourself: README)"
fi

if [ "$PUBLIC_CHECK" -eq 1 ]; then
  info "11/11 GET https://$APP_HOST/healthz through Caddy (certificate issuance can take ~30 s)"
  public_health "https://$APP_HOST" || die "https://$APP_HOST/healthz did not answer: is the DNS A record for $APP_HOST pointing at this server, and are 80/443 open? (re-run with --no-public-check to skip)"
else
  info "11/11 public check skipped"
fi
mkdir -p "$STATE_DIR"; env_get "$COMPOSE_ENV_FILE" IMAGE_TAG > "$STATE_DIR/$ENV_NAME.current_tag"
info "first boot complete. Next: the checklist in deploy/hetzner/README.md"
