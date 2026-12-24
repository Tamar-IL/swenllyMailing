#!/usr/bin/env bash
# scripts/deploy/release.sh <staging|production> <tag> [--skip-backup]   — run ON THE SERVER.
# scripts/deploy/release.sh <staging|production> --rollback
#
# Deploys the image tag the CI release workflow published (ghcr.io/<owner>/swenlly:<tag>):
#   1 preflight   env files complete; compose + Caddyfile validate
#   2 pull        the new image (nothing is stopped yet: a failed pull changes nothing), and ask IT which
#                 pending migrations the running release cannot live with (db/release-notes.txt)
#   3 backup      a fresh encrypted dump to Object Storage (migrations are forward-only, so the
#                 dump is the only way back from a bad one)
#   4 migrate     one-shot; a failed migration aborts here with the old release still serving
#   5 web         recreated, wait healthy          (a few seconds of 502-then-wait: Caddy holds
#                 requests up to 15 s, lb_try_duration — this is a single host, not zero-downtime)
#   6 worker      recreated, wait healthy
#   7 verify      GET https://APP_HOST/healthz through Caddy
# If 5-7 fail, the previous tag is restored automatically (no migrate: the previous image simply
# does not know the newer migrations) and the script exits non-zero.
#
# STOP-FIRST. When step 2 names a migration, the old release would break on the new schema, or mail
# something wrong from it. Then, and only then:
#   - web and worker are stopped BEFORE the dump, so nothing is written between the dump and the
#     migration, and nothing old ever runs on the new schema. The site is down until step 5.
#   - once such a migration may have been applied, the old image is never started again by this script,
#     not on a failure, not on a re-run, and not by --rollback. The way back is the dump, and the
#     script prints the exact commands. The state is in .state/<env>.no_way_back, so it survives a
#     lost connection and a second run.
#   - --skip-backup is refused: without the dump there is no way back at all.
set -euo pipefail
# shellcheck source=scripts/deploy/lib.sh
. "$(dirname "$0")/lib.sh"

use_env "${1:-}"; shift || true
TAG=""; SKIP_BACKUP=0; ROLLBACK=0
while [ $# -gt 0 ]; do
  case "$1" in
    --skip-backup) SKIP_BACKUP=1; shift ;;
    --rollback)    ROLLBACK=1; shift ;;
    -*) die "unknown option: $1" ;;
    *)  [ -z "$TAG" ] || die "one tag only"; TAG="$1"; shift ;;
  esac
done
mkdir -p "$STATE_DIR"
CUR_FILE="$STATE_DIR/$ENV_NAME.current_tag"; PREV_FILE="$STATE_DIR/$ENV_NAME.previous_tag"
# FROM / DUMP / MIGRATIONS of a stop-first release that has not finished, and of the last one that has.
BARRIER="$STATE_DIR/$ENV_NAME.no_way_back"; RESTORE_POINT="$STATE_DIR/$ENV_NAME.restore_point"
# After a release that broke off, IMAGE_TAG already names the new image: the barrier knows what ran before it.
if [ -f "$CUR_FILE" ]; then current="$(cat "$CUR_FILE")"
elif [ -f "$BARRIER" ]; then current="$(env_get "$BARRIER" FROM)"
else current="$(env_get "$COMPOSE_ENV_FILE" IMAGE_TAG)"; fi

# how_to_go_back FILE — the only way to the release before a stop-first migration, ready to paste.
how_to_go_back() {
  local from dump
  from="$(env_get "$1" FROM)"; dump="$(env_get "$1" DUMP)"
  cat >&2 <<TEXT
!! To go back to $from, restore the dump taken before the migration. Whatever was written since then is kept aside in
!! the database ${DB_NAME}_pre_restore_<time>, not merged. Run, in this order:
     cd $REPO_ROOT
     git checkout $from
     sed -i 's/^IMAGE_TAG=.*/IMAGE_TAG=$from/' $COMPOSE_ENV_FILE
     scripts/deploy/restore.sh $ENV_NAME --from $dump --promote
     printf '%s\\n' $from > $CUR_FILE
     rm -f $BARRIER $RESTORE_POINT
TEXT
}
DB_NAME="$(env_get "$COMPOSE_ENV_FILE" DB_NAME)"

if [ "$ROLLBACK" -eq 1 ]; then
  if [ -f "$BARRIER" ]; then how_to_go_back "$BARRIER"; die "no rollback: a migration the previous release cannot live with may have been applied"; fi
  if [ ! -f "$PREV_FILE" ] && [ -f "$RESTORE_POINT" ]; then how_to_go_back "$RESTORE_POINT"; die "no rollback: the running release brought a migration the previous one cannot live with"; fi
  [ -f "$PREV_FILE" ] || die "no previous tag recorded ($PREV_FILE)"
  TAG="$(cat "$PREV_FILE")"; SKIP_BACKUP=1
  info "rolling back to $TAG (no migration is run)"
fi
[[ "$TAG" =~ ^v[0-9]+\.[0-9]+\.[0-9]+([-.][A-Za-z0-9.]+)?$ ]] || die "tag must look like v1.2.3 (got '${TAG}')"

# Deploy the tag by writing it into the compose env file (the single source for IMAGE_TAG).
deploy_tag() {
  env_set "$COMPOSE_ENV_FILE" IMAGE_TAG "$1"
  dc up -d --no-deps web || return 1
  wait_healthy web 180 || return 1
  dc up -d --no-deps worker || return 1
  wait_healthy worker 180 || return 1
}

# The compose files, Caddyfile and scripts come from this checkout; the application comes from the
# image. They must be the same release, or a new image can run under old orchestration (or the
# reverse). A rollback deliberately runs the CURRENT checkout against the previous image.
if [ "$ROLLBACK" -eq 0 ] && git -C "$REPO_ROOT" rev-parse --git-dir >/dev/null 2>&1; then
  at="$(git -C "$REPO_ROOT" describe --tags --exact-match HEAD 2>/dev/null || true)"
  [ "$at" = "$TAG" ] || die "this checkout is at '${at:-no tag}', not $TAG: run \`git fetch --tags && git checkout $TAG\` first"
fi

info "1/7 preflight"
env_set "$COMPOSE_ENV_FILE" IMAGE_TAG "$TAG"   # so preflight and compose see the target tag
preflight_env
APP_HOST="$(env_get "$COMPOSE_ENV_FILE" APP_HOST)"
dc config -q
dc run --rm -T --no-deps caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null

restore_tag() { env_set "$COMPOSE_ENV_FILE" IMAGE_TAG "$current"; }

# The old image, on a schema it can live with. Never called once a stop-first migration may have been applied.
restart_old() { restore_tag; dc up -d --no-deps web worker || warn "could not start $current: check \`scripts/deploy/status.sh $ENV_NAME\`"; }

# The names of the pending stop-first migrations, one per line, asked of the image being released. Fails unless the image
# really answered: --status keeps an image that does not know the question from migrating instead of answering.
pending_stop_first() {
  local out
  out="$(dc run --rm -T migrate node_modules/.bin/tsx scripts/migrate.ts --database "$DB_NAME" --status --pending-stop-first)" || return 1
  printf '%s\n' "$out" | grep -qx 'CHECKED' || return 1
  printf '%s\n' "$out" | sed -n 's/^STOP-FIRST //p'
}

info "2/7 pulling $TAG"
dc pull web || { restore_tag; die "could not pull the image for $TAG (docker login ghcr.io? tag exists?)"; }

STOP=""
if [ "$ROLLBACK" -eq 0 ]; then
  STOP="$(pending_stop_first)" || { restore_tag; die "could not ask $TAG which migrations are pending: nothing was changed, and $current is still serving"; }
  if [ -f "$BARRIER" ]; then
    # A release that broke off. If everything it was about to apply is still pending, nothing was applied: start over, with a new dump.
    untouched=1
    for m in $(env_get "$BARRIER" MIGRATIONS); do printf '%s\n' "$STOP" | grep -qxF "$m" || untouched=0; done
    if [ "$untouched" -eq 1 ]; then rm -f "$BARRIER"
    else warn "an earlier release stopped after its migration began: $current will not be started again (dump: $(env_get "$BARRIER" DUMP))"; fi
  fi
fi

if [ -n "$STOP" ]; then
  [ "$SKIP_BACKUP" -eq 0 ] || { restore_tag; die "--skip-backup is refused: $TAG brings a migration that only the dump can undo ($(printf '%s' "$STOP" | tr '\n' ' '))"; }
  info "$TAG brings migrations the running release cannot live with: $(printf '%s' "$STOP" | tr '\n' ' ')"
  info "stopping web and worker: the site is down until the new release is up"
  dc stop web worker || { [ -f "$BARRIER" ] || restart_old; die "could not stop web and worker: nothing was migrated"; }
  if ! running="$(dc ps --status running -q web worker)" || [ -n "$running" ]; then
    [ -f "$BARRIER" ] || restart_old
    die "web or worker is still running after the stop, or could not be checked: nothing was migrated"
  fi
fi

DUMP=""
if [ "$SKIP_BACKUP" -eq 0 ]; then
  info "3/7 pre-release backup"
  if ! out="$(dc run --rm -T --no-deps -e BACKUP_DEST=s3 --entrypoint /deploy/backup.sh backup run)"; then
    printf '%s\n' "$out"
    if [ -n "$STOP" ] && [ ! -f "$BARRIER" ]; then restart_old; else restore_tag; fi
    die "pre-release backup failed: not releasing (use --skip-backup only if you accept no way back)"
  fi
  printf '%s\n' "$out"
  DUMP="$(printf '%s\n' "$out" | sed -n 's/.* OK \(swenlly-[A-Za-z0-9_.-]*\.dump\.enc\) .*/\1/p' | tail -n 1)"
else
  info "3/7 backup skipped (--skip-backup / rollback)"
fi

if [ -n "$STOP" ] && [ ! -f "$BARRIER" ]; then
  [ -n "$DUMP" ] || { restart_old; die "the backup did not say what the dump is called: nothing was migrated"; }
  # Written before the migration, not after it: a lost connection in between must not look like nothing happened.
  printf 'FROM=%s\nDUMP=%s\nMIGRATIONS=%s\n' "$current" "$DUMP" "$(printf '%s' "$STOP" | tr '\n' ' ')" > "$BARRIER"
fi

if [ "$ROLLBACK" -eq 0 ]; then
  info "4/7 migrate"
  if ! dc run --rm -T migrate; then
    if [ -z "$STOP" ] && [ ! -f "$BARRIER" ]; then restore_tag; die "migration failed: the previous release ($current) is still serving. Fix and re-run."; fi
    # Each migration is its own transaction, so an earlier one may be in. Only a clear "all of them are still pending" lets the old release back.
    if left="$(pending_stop_first)" && [ -n "$STOP" ] && [ "$left" = "$STOP" ] && [ "$(env_get "$BARRIER" MIGRATIONS)" = "$(printf '%s' "$STOP" | tr '\n' ' ')" ]; then
      rm -f "$BARRIER"; restart_old
      die "migration failed before anything $current cannot live with was applied: $current is serving again. Fix and re-run."
    fi
    how_to_go_back "$BARRIER"
    die "migration failed after a migration that $current cannot live with: web and worker are NOT running the old release. Fix and re-run, or go back as above."
  fi
else
  info "4/7 migrate skipped (rollback)"
fi

# failed_after_migrate WHAT — the old release comes back, unless it cannot live with the schema.
failed_after_migrate() {
  if [ -f "$BARRIER" ]; then
    how_to_go_back "$BARRIER"
    die "release of $TAG failed ($1). $current was NOT restored: it cannot live with the new schema. Fix it and run this again, or go back as above."
  fi
  warn "$1; restoring $current"
  restart_old
  die "release of $TAG failed ($1) and $current was restored; see the logs above"
}

info "5-6/7 web then worker -> $TAG"
deploy_tag "$TAG" || failed_after_migrate "web or worker did not become healthy"

info "7/7 verifying through Caddy"
public_health "https://$APP_HOST" 12 >/dev/null || failed_after_migrate "https://$APP_HOST/healthz did not answer"

if [ -f "$BARRIER" ]; then
  mv "$BARRIER" "$RESTORE_POINT"; rm -f "$PREV_FILE"   # there is no image to roll back to
elif [ "$ROLLBACK" -eq 0 ] && [ "$current" != "$TAG" ]; then
  printf '%s\n' "$current" > "$PREV_FILE"; rm -f "$RESTORE_POINT"
fi
printf '%s\n' "$TAG" > "$CUR_FILE"
if [ -f "$PREV_FILE" ]; then info "released $TAG to $ENV_NAME (previous: $(cat "$PREV_FILE"))"
elif [ -f "$RESTORE_POINT" ]; then info "released $TAG to $ENV_NAME (no image rollback; the way back is the dump $(env_get "$RESTORE_POINT" DUMP): --rollback prints how)"
else info "released $TAG to $ENV_NAME (previous: none)"; fi
