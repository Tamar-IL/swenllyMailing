#!/usr/bin/env bash
# scripts/ci-local.sh — the same command sequence as .github/workflows/ci.yml, step for step,
# run locally against a real TCP Postgres 16 instead of GitHub's service container.
#
# WHY THIS EXISTS: there is no way to execute GitHub Actions itself in this build environment, so
# the workflow is validated two other ways (see the devops report) — actionlint, and by running
# every command it issues, in order, for real. This script IS that second validation, kept as a
# file rather than a one-off transcript so the next person who touches ci.yml can re-run the same
# proof instead of trusting the diff.
#
# WHY TCP, NOT THE UNIX SOCKET scripts/db-up.sh's cluster answers on: the whole point of this
# script is to exercise the PGHOST/PGPORT code path a managed Postgres in staging/production (and
# GitHub's postgres: service, which only speaks TCP) actually uses — apps/api/test/helpers/db.ts,
# scripts/migrate.ts and scripts/seed-dev.ts all build their connection string as
# `...?host=<PGHOST>&port=<PGPORT>`, and node-postgres dials a real TCP socket for any PGHOST that
# is not a filesystem path. That behaviour needed no code change — it was already there — but it
# had never actually been DIALED before this script, which is the gap this closes.
#
# NEVER runs db-up.sh / db-down.sh / db-reset.sh, and never touches the shared dev/test cluster
# those scripts manage (default PGHOST=/tmp/pgsock): every database this script creates lives on
# whatever PGHOST/PGPORT point at, under its own name (SWENLLY_TEST_TEMPLATE and a boot-check
# database below), so two people's runs never collide and neither ever collides with `npm test`'s
# own template.
#
#   PGHOST=127.0.0.1 PGPORT=55432 bash scripts/ci-local.sh
#
# Defaults match the task this script was written under. THE ENVIRONMENT THIS WAS BUILT IN HAS NO
# POSTGRES LISTENING ON TCP AT ALL (verified: the shared cluster scripts/db-up.sh manages is
# started with `-c listen_addresses=''`, i.e. unix-socket-only, on purpose per architecture §0.2 —
# and this repo's sandbox forbids starting a second Postgres server as a non-root OS user, which
# is what any independent TCP-listening instance would require). Point PGHOST/PGPORT at any real
# TCP Postgres 16 — GitHub's own service container, a docker-compose one, a laptop's local
# install with `listen_addresses` including 127.0.0.1 — and every step below runs unmodified.
set -euo pipefail
cd "$(dirname "$0")/.."

export PGHOST="${PGHOST:-127.0.0.1}"
export PGPORT="${PGPORT:-55432}"
export SWENLLY_TEST_TEMPLATE="${SWENLLY_TEST_TEMPLATE:-swenlly_tmpl_ci}"
SUPERUSER="${CI_LOCAL_SUPERUSER:-postgres}"
BOOT_DB="${CI_LOCAL_BOOT_DB:-swenlly_ci_boot}"
TEMPLATE="$SWENLLY_TEST_TEMPLATE"
PG_ISREADY="${PG_ISREADY_BIN:-/usr/lib/postgresql/16/bin/pg_isready}"
PSQL="${PSQL_BIN:-/usr/lib/postgresql/16/bin/psql} -h $PGHOST -p $PGPORT -U $SUPERUSER -v ON_ERROR_STOP=1"

log() { printf '\n==> %s\n' "$1"; }

log "waiting for Postgres at ${PGHOST}:${PGPORT} (superuser: ${SUPERUSER})"
ready=0
for _ in $(seq 1 10); do
  if "$PG_ISREADY" -h "$PGHOST" -p "$PGPORT" -U "$SUPERUSER" -q 2>/dev/null; then ready=1; break; fi
  sleep 1
done
if [ "$ready" -ne 1 ]; then
  cat >&2 <<EOF

FAILED: no Postgres answering on ${PGHOST}:${PGPORT} as role '${SUPERUSER}'.

This is expected on the sandbox this script was authored in — see the header above for why.
Point PGHOST/PGPORT at a real TCP Postgres 16 (e.g. a \`postgres:16\` container with
-e POSTGRES_HOST_AUTH_METHOD=trust -p 55432:5432, matching .github/workflows/ci.yml) and re-run.
EOF
  exit 1
fi
echo "  reachable."

log "roles (db/roles/roles.sql)"
$PSQL -d postgres -f db/roles/roles.sql

# Should-fix 1 (`docs/review/26-code-review-2.md`): pg_signal_backend is TEST-HARNESS-ONLY —
# this script's own DROP DATABASE ... WITH (FORCE) teardown needs it; the production restore
# runbook never applies this file. See db/roles/test-roles.sql's header.
log "test-only roles (db/roles/test-roles.sql)"
$PSQL -d postgres -f db/roles/test-roles.sql

log "CI databases ($TEMPLATE, $BOOT_DB)"
for db in "$TEMPLATE" "$BOOT_DB"; do
  exists="$($PSQL -d postgres -Atc "SELECT 1 FROM pg_database WHERE datname='${db}'")"
  if [ "$exists" != "1" ]; then
    $PSQL -d postgres -c "CREATE DATABASE \"${db}\" OWNER swenlly_owner ENCODING 'UTF8'"
  fi
  # O-1 (`docs/review/35-red-team-drive-pass2.md`): swenlly_secrets needs the same schema USAGE
  # the other two roles get here — see scripts/db-up.sh's identical block for the full reasoning.
  $PSQL -d "$db" \
    -c "REVOKE ALL ON SCHEMA public FROM PUBLIC;" \
    -c "GRANT ALL ON SCHEMA public TO swenlly_owner;" \
    -c "GRANT USAGE ON SCHEMA public TO swenlly_app, swenlly_system, swenlly_secrets, swenlly_assistant;" \
    -c "GRANT CONNECT ON DATABASE \"${db}\" TO swenlly_app, swenlly_system, swenlly_secrets, swenlly_assistant;"
done

log "migrate the CI template ($TEMPLATE)"
npm run db:migrate -- --database "$TEMPLATE"

log "migrate + seed the boot-check database ($BOOT_DB)"
npm run db:migrate -- --database "$BOOT_DB"
npx tsx scripts/seed-dev.ts --database "$BOOT_DB"

log "typecheck"
npm run typecheck

log "test:unit"
npm run test:unit

log "test:db (TCP, template=$TEMPLATE)"
# Includes apps/api/test/integration/restore-isolation.test.ts (critic item 10,
# docs/review/29-critic-final.md §(a)) — dumps a migrated+seeded database, restores it into a
# fresh one, and re-runs the RLS-coverage + tenant-isolation assertions against the restored
# database. Runs in ~2s, so it lives in this lane rather than a separate one.
npm run test:db

log "test:ac (TCP, template=$TEMPLATE)"
npm run test:ac

log "web build"
npm run web:build

log "test:web"
npm run test:web

log "boot-check ($BOOT_DB)"
# Nice-to-have 4c (`docs/review/26-code-review-2.md`): the fixed 3999 default was the SAME shared
# default `boot-check.sh` itself falls back to, and the exact port the `docs/lessons.md` row-37
# false-green incident was about — `boot-check.sh` fixed the OTHER half of that lesson (matching
# a stray process on this run's own absolute path), but two people running `ci-local.sh` at the
# same moment in THIS shared sandbox still collide on the port itself, and whichever server ends
# up bound to it answers both curl checks. `$RANDOM` (bash builtin, reseeded per shell) derives a
# per-run port in the ephemeral-safe 20000-29999 range instead; `CI_LOCAL_BOOT_PORT` still
# overrides explicitly when a caller wants a fixed one.
PORT="${CI_LOCAL_BOOT_PORT:-$((20000 + RANDOM % 10000))}" PGHOST="$PGHOST" PGPORT="$PGPORT" \
  bash scripts/boot-check.sh "$BOOT_DB" 2>&1 | tee ci-local-boot-check.log
# boot-check.sh's own phase 2 (fix round 6C, critic item 9) already boots a real ROLE=worker
# process against $BOOT_DB above and proves the liveness file, a purge job reaching `done`, and a
# clean SIGTERM — no separate step needed here.

log "restore drill (scripts/restore-drill.sh — critic item 8, docs/review/29-critic-final.md §(a))"
# Deeper than the restore-isolation test above: stands up its OWN scratch Postgres SERVER and
# proves the gate can FAIL (a restore attempted before db/roles/roles.sql is applied) before
# proving it succeeds. Needs real server binaries (initdb/pg_ctl), which a bare CI runner may not
# have — it soft-skips (exit 0, clearly logged) rather than failing this script when they're
# absent; see its own header for exactly what is and is not covered when it skips.
bash scripts/restore-drill.sh 2>&1 | tee ci-local-restore-drill.log

log "leaked swenlly_t_* databases"
$PSQL -d postgres -Atc "SELECT datname FROM pg_database WHERE datname LIKE 'swenlly\\_t\\_%'" \
  | tee ci-local-leaked-test-dbs.txt | wc -l

echo
echo "ci-local: all steps completed. Logs: ci-local-boot-check.log, ci-local-restore-drill.log, ci-local-leaked-test-dbs.txt"
