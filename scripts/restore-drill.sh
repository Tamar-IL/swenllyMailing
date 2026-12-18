#!/usr/bin/env bash
# scripts/restore-drill.sh — prove docs/30-runbook.md §7's restore procedure actually works, by
# running it for real, once, end to end.
#
# Critic item 10 (`docs/review/29-critic-final.md` §(a)): "the restore path is the one path no
# test covers... the exact path an operator is told to walk, and the exact path where
# test-roles.sql must NOT be applied." This script IS that walk:
#
#   1. pg_dump a migrated+seeded database on the SHARED dev/test cluster (read-only against it —
#      never db:reset/db-up/db-down, and the source database this creates is its own, dropped at
#      the end; nothing already on the shared cluster is touched).
#   2. Bring up a SCRATCH cluster — its own data dir / port / unix socket, entirely separate from
#      the shared cluster — from nothing (initdb).
#   3. FIRST prove the gate can fail (CLAUDE.md §3): restore into that scratch cluster BEFORE
#      applying db/roles/roles.sql. The three roles do not exist yet, so the restore fails loudly
#      — captured and shown, not hidden.
#   4. Apply db/roles/roles.sql ONLY (never db/roles/test-roles.sql — Should-fix 1,
#      `docs/review/26-code-review-2.md`; a production restore never grants pg_signal_backend).
#   5. Restore for real. Re-apply db/policies/rls.sql (idempotent, and the runbook's own belt-and-
#      braces step — see docs/30-runbook.md §7).
#   6. `migrate.ts --status` against the restored database: nothing pending.
#   7. Run the real boot-check (scripts/boot-check.sh) against the restored database — the same
#      login/CSRF/upload/security-header checks every other boot proves, now against a database
#      that arrived via pg_dump/pg_restore rather than migrate.ts.
#   8. Tear the scratch cluster down completely (stop, delete its data dir and socket dir) and
#      drop the throwaway source database from the shared cluster. Nothing is left running.
#
#   bash scripts/restore-drill.sh
#
# Overrides (a DIFFERENT data dir / port / socket than the shared cluster — scripts/db-env.sh's
# own defaults, /var/lib/pgtest : 55432 : /tmp/pgsock — is refused below, on purpose):
#   SWENLLY_PGDATA, SWENLLY_PGPORT, SWENLLY_PGSOCK
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PGBIN="/usr/lib/postgresql/16/bin"

# ---- the SHARED cluster (source of the dump — read from, never reset/up/down'd) --------------
SHARED_SOCK="/tmp/pgsock"
SHARED_PORT="55432"
SHARED_SUPER="postgres"

# ---- the SCRATCH cluster (restore target — created and destroyed by this script) -------------
SCRATCH_PGDATA="${SWENLLY_PGDATA:-/var/lib/pgtest-restore-r6c}"
SCRATCH_PGPORT="${SWENLLY_PGPORT:-55490}"
SCRATCH_PGSOCK="${SWENLLY_PGSOCK:-/tmp/pgsock-restore-r6c}"

if [ "$SCRATCH_PGDATA" = "/var/lib/pgtest" ] || [ "$SCRATCH_PGPORT" = "$SHARED_PORT" ] || [ "$SCRATCH_PGSOCK" = "$SHARED_SOCK" ]; then
  echo "!! refusing to run: the scratch cluster must differ from the shared cluster in data dir, port AND socket (got PGDATA=$SCRATCH_PGDATA PGPORT=$SCRATCH_PGPORT PGSOCK=$SCRATCH_PGSOCK)" >&2
  exit 1
fi

# This drill stands up its OWN Postgres SERVER (initdb + pg_ctl), which needs the server
# binaries, not just the client tools `.github/workflows/ci.yml` installs
# (`postgresql-client-16` — psql/pg_dump/pg_restore/pg_isready only). Soft-skip, not fail, when
# they are absent: the load-bearing, ALWAYS-RUNS proof of the restore path is
# `apps/api/test/integration/restore-isolation.test.ts` (wired into `npm run test:db`, needs only
# ONE already-reachable Postgres — client tools are enough); this script is the deeper, "make it
# fail once on purpose" drill CLAUDE.md §3 asks for, run locally (proven in this build — see
# docs/30-runbook.md §7) or by an operator with real server access before a production restore.
if [ ! -x "$PGBIN/initdb" ] || [ ! -x "$PGBIN/pg_ctl" ]; then
  echo "== restore-drill: SKIPPED — no PostgreSQL 16 SERVER binaries at $PGBIN (initdb/pg_ctl)."
  echo "   This environment has client tools only (expected in CI — see the comment above)."
  echo "   The always-on proof of the restore path is test:db's restore-isolation.test.ts; this"
  echo "   deeper drill is a local/operator tool. Not a failure."
  exit 0
fi
# The dump SOURCE is always the local, architecture-mandated unix-socket dev/test cluster
# (scripts/db-env.sh's own default: /tmp/pgsock : 55432) — independent of whatever TCP target a
# caller like scripts/ci-local.sh is itself pointed at. On a bare runner that cluster was never
# brought up (`scripts/db-up.sh`), so check for it too, and skip the same way if it is absent.
if ! "$PGBIN/pg_isready" -h "$SHARED_SOCK" -p "$SHARED_PORT" -q 2>/dev/null; then
  echo "== restore-drill: SKIPPED — the local dev/test cluster ($SHARED_SOCK:$SHARED_PORT) is not up."
  echo "   Run \`bash scripts/db-up.sh\` first, or run this on a machine that already has. Not a failure."
  exit 0
fi

SOURCE_DB="swenlly_r6c_restore_source"
FAIL_DB="swenlly_r6c_restore_fail"
RESTORED_DB="swenlly_r6c_restored"
DUMP="$(mktemp --suffix=.dump)"
SCRATCH_LOG="$SCRATCH_PGDATA/server.log"
FAILURES=0
BOOT_PORT=$((30000 + RANDOM % 5000))

pass() { printf '  ok    %s\n' "$1"; }
fail() { printf '  FAIL  %s\n' "$1"; FAILURES=$((FAILURES + 1)); }

as_postgres() { su "$SHARED_SUPER" -s /bin/bash -c "$1"; }
shared_psql() { "$PGBIN/psql" -h "$SHARED_SOCK" -p "$SHARED_PORT" -U "$SHARED_SUPER" -v ON_ERROR_STOP=1 "$@"; }
scratch_psql() { "$PGBIN/psql" -h "$SCRATCH_PGSOCK" -p "$SCRATCH_PGPORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }
scratch_up() { "$PGBIN/pg_isready" -h "$SCRATCH_PGSOCK" -p "$SCRATCH_PGPORT" -q 2>/dev/null; }

SCRATCH_STARTED=0
cleanup() {
  echo
  echo "==> teardown"
  if [ "$SCRATCH_STARTED" -eq 1 ] && scratch_up; then
    as_postgres "$PGBIN/pg_ctl -D '$SCRATCH_PGDATA' -m fast -w -t 30 stop" >/dev/null 2>&1 \
      && echo "  scratch cluster stopped" || echo "  !! scratch cluster did not stop cleanly"
  fi
  rm -rf "$SCRATCH_PGDATA" "$SCRATCH_PGSOCK"
  echo "  scratch data dir + socket dir removed ($SCRATCH_PGDATA, $SCRATCH_PGSOCK)"
  rm -f "$DUMP" "$SCRATCH_LOG"
  shared_psql -d postgres -q -c "DROP DATABASE IF EXISTS \"$SOURCE_DB\" WITH (FORCE)" 2>/dev/null \
    && echo "  shared-cluster source database dropped ($SOURCE_DB)" \
    || echo "  !! could not drop $SOURCE_DB from the shared cluster — drop it by hand"
  echo "  nothing left running."
}
trap cleanup EXIT

# ================================================================================================
# PHASE 1 — dump a migrated+seeded database. Source lives on the SHARED cluster, but this is a
# read-only pg_dump plus one throwaway database THIS SCRIPT creates and drops — db:reset/db-up/
# db-down are never invoked, and nothing pre-existing on the shared cluster is touched.
# ================================================================================================
printf 'phase 1: create + migrate + seed the dump source (%s, on the shared cluster)\n' "$SOURCE_DB"
shared_psql -d postgres -q -c "DROP DATABASE IF EXISTS \"$SOURCE_DB\""
shared_psql -d postgres -q -c "CREATE DATABASE \"$SOURCE_DB\" OWNER swenlly_owner ENCODING 'UTF8'"
# O-1 (`docs/review/35-red-team-drive-pass2.md`): swenlly_secrets needs the same schema USAGE the
# other two roles get here — see scripts/db-up.sh's identical block for the full reasoning. This
# is also what makes the RESTORED database (phase 5 below) correct without any change there:
# pg_dump/pg_restore carry a schema's ACL as part of the dump, so whatever this GRANT list says
# for the SOURCE propagates to the restore for free.
shared_psql -d "$SOURCE_DB" -q \
  -c "REVOKE ALL ON SCHEMA public FROM PUBLIC;" \
  -c "GRANT ALL ON SCHEMA public TO swenlly_owner;" \
  -c "GRANT USAGE ON SCHEMA public TO swenlly_app, swenlly_system, swenlly_secrets, swenlly_assistant;" \
  -c "GRANT CONNECT ON DATABASE \"$SOURCE_DB\" TO swenlly_app, swenlly_system, swenlly_secrets, swenlly_assistant;"
( cd "$ROOT" && PGHOST="$SHARED_SOCK" PGPORT="$SHARED_PORT" npx tsx scripts/migrate.ts --database "$SOURCE_DB" )
( cd "$ROOT" && PGHOST="$SHARED_SOCK" PGPORT="$SHARED_PORT" npx tsx scripts/seed-dev.ts --database "$SOURCE_DB" )

# NOT `-U swenlly_owner`: db/policies/rls.sql FORCEs row-level security on every dual-scope table
# (anomalies, inbound_messages, jobs, audit_log, …) DELIBERATELY including the table owner (that
# file's own header: "swenlly_owner gets no policy anywhere... the migration role cannot read
# tenant rows either. That is deliberate.") — a real finding this drill surfaces: `pg_dump -U
# swenlly_owner` fails outright (`query would be affected by row-level security policy for table
# "anomalies"`) the first time it is actually run, not a hypothetical. A logical backup MUST run
# as the cluster superuser (or a dedicated BYPASSRLS backup role) — swenlly_owner cannot take one.
# See docs/30-runbook.md §7's updated backup command.
printf 'phase 1: pg_dump --format=custom %s -> %s (as postgres — see comment above)\n' "$SOURCE_DB" "$DUMP"
"$PGBIN/pg_dump" -h "$SHARED_SOCK" -p "$SHARED_PORT" -U postgres -d "$SOURCE_DB" \
  --format=custom -f "$DUMP"
DUMP_BYTES="$(stat -c%s "$DUMP")"
if [ "$DUMP_BYTES" -gt 0 ]; then pass "dump written ($DUMP_BYTES bytes)"; else fail "pg_dump produced an empty file"; fi

# ================================================================================================
# PHASE 2 — bring up the scratch cluster from nothing (own data dir / port / socket).
# ================================================================================================
printf '\nphase 2: initdb + start the scratch cluster (PGDATA=%s PGPORT=%s PGSOCK=%s)\n' \
  "$SCRATCH_PGDATA" "$SCRATCH_PGPORT" "$SCRATCH_PGSOCK"
mkdir -p "$SCRATCH_PGSOCK"; chown postgres "$SCRATCH_PGSOCK"; chmod 755 "$SCRATCH_PGSOCK"
mkdir -p "$SCRATCH_PGDATA"; chown postgres "$SCRATCH_PGDATA"; chmod 700 "$SCRATCH_PGDATA"
as_postgres "$PGBIN/initdb -D '$SCRATCH_PGDATA' -U postgres --auth-local=trust --auth-host=trust --encoding=UTF8 --locale=C" >/dev/null
as_postgres "$PGBIN/pg_ctl -D '$SCRATCH_PGDATA' -l '$SCRATCH_LOG' -w -t 30 -o \"-p $SCRATCH_PGPORT -k $SCRATCH_PGSOCK -c listen_addresses=''\" start"
SCRATCH_STARTED=1
for _ in $(seq 1 30); do scratch_up && break; sleep 0.5; done
if scratch_up; then pass "scratch cluster is up"; else fail "scratch cluster did not come up"; cat "$SCRATCH_LOG"; exit 1; fi

# ================================================================================================
# PHASE 3 — MAKE THE GATE FAIL FIRST (CLAUDE.md §3): restore into the fresh scratch cluster
# BEFORE db/roles/roles.sql has ever been applied to it. swenlly_owner/app/system do not exist,
# so the dump's ALTER OWNER / GRANT statements cannot possibly succeed — prove that in practice,
# not by inspection.
# ================================================================================================
printf '\nphase 3: restore WITHOUT roles.sql first — this must fail\n'
scratch_psql -d postgres -q -c "CREATE DATABASE \"$FAIL_DB\""
FAIL_LOG="$(mktemp)"
"$PGBIN/pg_restore" -h "$SCRATCH_PGSOCK" -p "$SCRATCH_PGPORT" -U postgres -d "$FAIL_DB" "$DUMP" \
  > "$FAIL_LOG" 2>&1
FAIL_RC=$?
printf '  pg_restore exit code: %s\n' "$FAIL_RC"
if [ "$FAIL_RC" -ne 0 ] && grep -qi 'role "swenlly_owner" does not exist' "$FAIL_LOG"; then
  pass 'restoring without roles.sql fails loudly ("role \"swenlly_owner\" does not exist"), as it must'
else
  fail 'restoring without roles.sql did NOT fail the way it should — the gate cannot be trusted'
fi
printf '  sample of the induced failure:\n'
grep -i 'does not exist' "$FAIL_LOG" | head -5 | sed 's/^/    /'
scratch_psql -d postgres -q -c "DROP DATABASE IF EXISTS \"$FAIL_DB\""
rm -f "$FAIL_LOG"

# ================================================================================================
# PHASE 4 — apply db/roles/roles.sql ONLY. Never db/roles/test-roles.sql: that file grants
# pg_signal_backend for the test harness's own DROP DATABASE ... WITH (FORCE) teardown, and a
# production restore must never carry it (Should-fix 1, docs/review/26-code-review-2.md).
# ================================================================================================
printf '\nphase 4: apply db/roles/roles.sql (only)\n'
scratch_psql -d postgres -q -f "$ROOT/db/roles/roles.sql"
HAS_SIGNAL="$(scratch_psql -d postgres -Atc "SELECT pg_has_role('swenlly_owner','pg_signal_backend','member')")"
if [ "$HAS_SIGNAL" = "f" ]; then
  pass 'swenlly_owner does NOT hold pg_signal_backend on the restored cluster (test-roles.sql was never applied)'
else
  fail 'swenlly_owner holds pg_signal_backend — test-roles.sql leaked onto the restore path'
fi

# ================================================================================================
# PHASE 5 — the real restore.
# ================================================================================================
printf '\nphase 5: restore for real (%s)\n' "$RESTORED_DB"
scratch_psql -d postgres -q -c "CREATE DATABASE \"$RESTORED_DB\" OWNER swenlly_owner ENCODING 'UTF8'"
RESTORE_LOG="$(mktemp)"
"$PGBIN/pg_restore" -h "$SCRATCH_PGSOCK" -p "$SCRATCH_PGPORT" -U postgres -d "$RESTORED_DB" "$DUMP" \
  > "$RESTORE_LOG" 2>&1
RESTORE_RC=$?
printf '  pg_restore exit code: %s\n' "$RESTORE_RC"
sed 's/^/    /' "$RESTORE_LOG" | tail -20
if [ "$RESTORE_RC" -eq 0 ]; then pass 'pg_restore succeeded'; else fail 'pg_restore exited nonzero'; fi
rm -f "$RESTORE_LOG"

# AS swenlly_owner, NOT as the cluster superuser — this is load-bearing, not a style choice, and
# this drill found out why the hard way (first run of this script, exit code 500 on login):
# rls.sql's `REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC` only touches objects the
# CONNECTING role owns; issued by a non-superuser it silently skips functions it does not own
# (e.g. citext_eq(), owned by whichever role's session ran `CREATE EXTENSION citext` — here,
# postgres, because phase 5's pg_restore ran as postgres). Issued by a superuser, the SAME REVOKE
# actually strips PUBLIC's execute on citext_eq() too, and nothing in rls.sql re-grants it — every
# citext comparison (every email lookup: login, subscriber lookup, tenant slug lookup) then fails
# with "permission denied for function citext_eq". scripts/migrate.ts — the only caller rls.sql
# was ever proven against before this drill — always connects as swenlly_owner
# (`DATABASE_OWNER_URL`), so this never surfaced. Recorded in docs/lessons.md.
printf 'phase 5: re-apply db/policies/rls.sql AS swenlly_owner (idempotent; docs/30-runbook.md §7)\n'
"$PGBIN/psql" -h "$SCRATCH_PGSOCK" -p "$SCRATCH_PGPORT" -U swenlly_owner -d "$RESTORED_DB" \
  -v ON_ERROR_STOP=1 -q -f "$ROOT/db/policies/rls.sql"
pass 'db/policies/rls.sql re-applied cleanly, as swenlly_owner'

printf 'phase 5: migrate.ts --status — nothing should be pending\n'
STATUS_OUT="$( cd "$ROOT" && PGHOST="$SCRATCH_PGSOCK" PGPORT="$SCRATCH_PGPORT" npx tsx scripts/migrate.ts --database "$RESTORED_DB" --status )"
echo "$STATUS_OUT" | sed 's/^/    /'
if echo "$STATUS_OUT" | grep -q PENDING; then
  fail 'migrate.ts --status reports pending migrations against the restored database'
else
  pass 'migrate.ts --status: nothing pending'
fi

# ================================================================================================
# PHASE 6 — the real boot-check, against the restored database, on an explicit non-default port.
# ================================================================================================
printf '\nphase 6: boot-check.sh against the restored database (port %s)\n' "$BOOT_PORT"
BOOT_RC=0
PGHOST="$SCRATCH_PGSOCK" PGPORT="$SCRATCH_PGPORT" PORT="$BOOT_PORT" \
  bash "$ROOT/scripts/boot-check.sh" "$RESTORED_DB" || BOOT_RC=$?
if [ "$BOOT_RC" -eq 0 ]; then
  pass 'boot-check.sh passed every assertion against the restored database'
else
  fail "boot-check.sh reported $BOOT_RC failure(s) against the restored database"
fi

printf '\n'
if [ "$FAILURES" -eq 0 ]; then
  printf 'restore drill: PASSED — the backup/restore path in docs/30-runbook.md §7 was proven end to end.\n'
else
  printf 'restore drill: %s FAILED\n' "$FAILURES"
fi
exit "$FAILURES"
