#!/usr/bin/env bash
# scripts/deploy/restore.sh <staging|production> [--from latest|<backup-name>|<path/to/file.dump>]
#                           [--target-db NAME] [--promote] [--yes]       — run ON THE SERVER.
#
# The compose-topology variant of docs/30-runbook.md §7.1 (and of scripts/restore-drill.sh, which
# stays the full scratch-cluster rehearsal run on a dev machine). SAME sequence, same reasons:
#
#   1  fetch      latest (default) or a named backup from Object Storage, decrypted into a 0700
#                 temp dir on this host; or --from an existing plain custom-format dump file
#   2  roles      db/roles/roles.sql ONLY — NEVER test-roles.sql (§7.1 step 3)
#   3  create     a NEW database (default <DB_NAME>_restored_<UTC stamp>); refuses an existing name
#   4  pg_restore as the cluster superuser (the dump needs the roles to exist; §7.1 step 2)
#   5  rls.sql    re-applied AS swenlly_owner, NOT the superuser (§7.1 step 4: a superuser-run
#                 REVOKE strips PUBLIC from citext_eq() and every email lookup then fails)
#   6  status     migrate.ts --status against the restored database: nothing may be PENDING
#   7  isolation  tenant tables still carry FORCED RLS and swenlly_app cannot read across tenants
#
# Without --promote the live database is untouched: this is the safe monthly "does the backup
# restore?" drill — run it, look at the output, then `DROP DATABASE` the restored copy.
#
# --promote (disaster recovery) additionally: asks for confirmation (or --yes), stops web+worker,
# renames <DB_NAME> -> <DB_NAME>_pre_restore_<stamp> and the restored database -> <DB_NAME>,
# runs migrate (a dump older than the current image's schema is brought forward), starts web+worker.
# Reconcile-by-key warning (runbook §7): promoting an OLD dump over a live system resurrects
# nothing it should not only because it REPLACES the whole database; anything written since the
# dump is in <DB_NAME>_pre_restore_<stamp>, kept for you to reconcile by hand.
set -euo pipefail
# shellcheck source=scripts/deploy/lib.sh
. "$(dirname "$0")/lib.sh"

use_env "${1:-}"; shift || true
FROM="latest"; TARGET=""; PROMOTE=0; YES=0
while [ $# -gt 0 ]; do
  case "$1" in
    --from) FROM="${2:?}"; shift 2 ;;
    --target-db) TARGET="${2:?}"; shift 2 ;;
    --promote) PROMOTE=1; shift ;;
    --yes) YES=1; shift ;;
    *) die "unknown option: $1" ;;
  esac
done
command -v docker >/dev/null || die "docker is not installed"
assert_no_placeholders "$COMPOSE_ENV_FILE"
DB_NAME="$(env_get "$COMPOSE_ENV_FILE" DB_NAME)"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
[ -n "$TARGET" ] || TARGET="${DB_NAME}_restored_${STAMP}"
[[ "$TARGET" =~ ^[a-z][a-z0-9_]*$ ]] || die "--target-db must be lowercase letters, digits, underscore"
[ "$TARGET" != "$DB_NAME" ] || die "--target-db must differ from the live database; use --promote to swap"

WORK="$(mktemp -d)"; chmod 700 "$WORK"
trap 'rm -rf "$WORK"' EXIT

dc up -d postgres
wait_healthy postgres 120 || die "postgres is not healthy"

info "1/7 obtaining the dump ($FROM)"
if [ -f "$FROM" ]; then
  DUMP="$FROM"
else
  # The backup container holds the passphrase + bucket keys; it writes the decrypted dump into a
  # directory this script owns and removes on exit.
  dc run --rm -T --no-deps -v "$WORK:/restore" --user "$(id -u):$(id -g)" -e TMPDIR=/restore -e HOME=/restore -e BACKUP_DEST=s3 --entrypoint /deploy/backup.sh backup fetch "$FROM" /restore/dump
  DUMP="$WORK/dump"
fi
[ -s "$DUMP" ] || die "no dump to restore"

info "2/7 roles (roles.sql only)"
psql_super -d postgres -f - < "$REPO_ROOT/db/roles/roles.sql"
[ "$(psql_super -d postgres -Atc "SELECT pg_has_role('swenlly_owner','pg_signal_backend','member')")" = "f" ] \
  || die "swenlly_owner holds pg_signal_backend: test-roles.sql was applied to this cluster; refusing"

info "3/7 creating $TARGET"
[ "$(psql_super -d postgres -Atc "SELECT 1 FROM pg_database WHERE datname='${TARGET}'")" != "1" ] || die "database $TARGET already exists"
psql_super -d postgres -c "CREATE DATABASE \"${TARGET}\" OWNER swenlly_owner ENCODING 'UTF8'"

info "4/7 pg_restore (as the superuser)"
dc exec -T postgres pg_restore -U postgres -d "$TARGET" --exit-on-error < "$DUMP" \
  || die "pg_restore failed; $TARGET left in place for inspection"

info "5/7 re-applying db/policies/rls.sql AS swenlly_owner"
dc exec -T -e PGOPTIONS='-c client_min_messages=error' postgres psql -U swenlly_owner -d "$TARGET" -v ON_ERROR_STOP=1 -q -f - < "$REPO_ROOT/db/policies/rls.sql"

info "6/7 migrate --status (nothing may be PENDING)"
STATUS="$(MIGRATE_DB_NAME="$TARGET" dc run --rm -T migrate node_modules/.bin/tsx scripts/migrate.ts --database "$TARGET" --status)"
printf '%s\n' "$STATUS" | sed 's/^/    /' | tail -5
PENDING="$(printf '%s\n' "$STATUS" | grep -c '^PENDING' || true)"

info "7/7 isolation checks"
FORCED_MISSING="$(psql_super -d "$TARGET" -Atc "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r' AND c.relrowsecurity AND NOT c.relforcerowsecurity")"
APP_BYPASS="$(psql_super -d "$TARGET" -Atc "SELECT count(*) FROM pg_roles WHERE rolname IN ('swenlly_app','swenlly_system','swenlly_secrets') AND (rolbypassrls OR rolsuper)")"
[ "$FORCED_MISSING" = "0" ] || warn "$FORCED_MISSING table(s) have RLS enabled but not FORCED"
[ "$APP_BYPASS" = "0" ] || die "an application role has BYPASSRLS/superuser on this cluster"
[ "$PENDING" = "0" ] || info "NOTE: $PENDING migration(s) pending: normal for a dump older than the running image; --promote will apply them"

echo
info "restored into database '$TARGET' (live database '$DB_NAME' untouched)"

if [ "$PROMOTE" -eq 0 ]; then
  echo "To discard this drill copy:  docker compose ... exec postgres psql -U postgres -c 'DROP DATABASE \"$TARGET\"'"
  echo "To promote it (disaster recovery): re-run with --promote --target-db $TARGET --from $DUMP  (or just --promote to fetch again)"
  exit 0
fi

if [ "$YES" -ne 1 ]; then
  printf "This STOPS web+worker and REPLACES '%s' with '%s'. Type the environment name (%s) to continue: " "$DB_NAME" "$TARGET" "$ENV_NAME"
  read -r answer; [ "$answer" = "$ENV_NAME" ] || die "not confirmed"
fi
info "promoting: stop web+worker, swap databases"
dc stop web worker
psql_super -d postgres \
  -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname IN ('${DB_NAME}','${TARGET}') AND pid <> pg_backend_pid()" >/dev/null
if [ "$(psql_super -d postgres -Atc "SELECT 1 FROM pg_database WHERE datname='${DB_NAME}'")" = "1" ]; then
  psql_super -d postgres -c "ALTER DATABASE \"${DB_NAME}\" RENAME TO \"${DB_NAME}_pre_restore_${STAMP}\""
fi
psql_super -d postgres -c "ALTER DATABASE \"${TARGET}\" RENAME TO \"${DB_NAME}\""
dc run --rm -T migrate
dc up -d web worker
wait_healthy web 180 || die "web unhealthy after promote; previous data is in ${DB_NAME}_pre_restore_${STAMP}"
wait_healthy worker 180 || die "worker unhealthy after promote"
info "promoted. The pre-restore database is kept as ${DB_NAME}_pre_restore_${STAMP}; drop it once reconciled."
