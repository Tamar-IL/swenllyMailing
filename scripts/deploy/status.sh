#!/usr/bin/env bash
# scripts/deploy/status.sh <staging|production> — one screen of "is it working": container health,
# the web /healthz through Caddy, the newest backups, and the interlock state. Read-only.
set -euo pipefail
# shellcheck source=scripts/deploy/lib.sh
. "$(dirname "$0")/lib.sh"
use_env "${1:-}"
APP_HOST="$(env_get "$COMPOSE_ENV_FILE" APP_HOST)"

info "containers"
dc ps --format 'table {{.Service}}\t{{.State}}\t{{.Status}}'
echo
info "GET https://$APP_HOST/healthz (web; the body also reports the worker when ROLE includes it)"
curl -fsS --max-time 8 "https://$APP_HOST/healthz" && echo || echo "(unreachable)"
echo
info "worker liveness (the container healthcheck: liveness-file freshness)"
dc exec -T worker node scripts/docker-healthcheck.mjs && echo "worker: healthy" || echo "worker: UNHEALTHY"
echo
info "interlock: INBOUND_AUTHRESULTS_VERIFIED=$(env_get "$APP_ENV_FILE" INBOUND_AUTHRESULTS_VERIFIED) (false = every inbound quarantines; docs/30-runbook.md §2)"
info "GOOGLE_CONNECT_ENABLED=$(env_get "$APP_ENV_FILE" GOOGLE_CONNECT_ENABLED)"
echo
info "newest backups"
dc run --rm -T --no-deps -e BACKUP_DEST=s3 --entrypoint /deploy/backup.sh backup list | tail -n 5
