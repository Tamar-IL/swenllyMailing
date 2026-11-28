#!/usr/bin/env bash
# scripts/deploy/restart.sh <staging|production> — re-create web THEN worker so they re-read their
# env file, with the same health gates release.sh uses. Use it after editing deploy/hetzner/env/<env>.env
# (flipping INBOUND_AUTHRESULTS_VERIFIED, GOOGLE_CONNECT_ENABLED, a rotated provider key...).
# No image change, no migration, no backup. A plain `docker compose restart` does NOT re-read env_file.
set -euo pipefail
# shellcheck source=scripts/deploy/lib.sh
. "$(dirname "$0")/lib.sh"
use_env "${1:-}"
preflight_env
dc config -q
info "re-creating web"
dc up -d --force-recreate --no-deps web
wait_healthy web 180 || die "web did not become healthy: revert your env edit and run this again"
info "re-creating worker"
dc up -d --force-recreate --no-deps worker
wait_healthy worker 180 || die "worker did not become healthy"
info "done. INBOUND_AUTHRESULTS_VERIFIED=$(env_get "$APP_ENV_FILE" INBOUND_AUTHRESULTS_VERIFIED) GOOGLE_CONNECT_ENABLED=$(env_get "$APP_ENV_FILE" GOOGLE_CONNECT_ENABLED)"
