#!/usr/bin/env bash
# scripts/deploy/release.sh <staging|production> <tag> [--skip-backup]   — run ON THE SERVER.
# scripts/deploy/release.sh <staging|production> --rollback
#
# Deploys the image tag the CI release workflow published (ghcr.io/<owner>/swenlly:<tag>):
#   1 preflight   env files complete; compose + Caddyfile validate
#   2 backup      a fresh encrypted dump to Object Storage FIRST (migrations are forward-only, so the
#                 dump is the only way back from a bad one)
#   3 pull        the new image (nothing is stopped yet: a failed pull changes nothing)
#   4 migrate     one-shot; a failed migration aborts here with the old release still serving
#   5 web         recreated, wait healthy          (a few seconds of 502-then-wait: Caddy holds
#                 requests up to 15 s, lb_try_duration — this is a single host, not zero-downtime)
#   6 worker      recreated, wait healthy
#   7 verify      GET https://APP_HOST/healthz through Caddy
# If 5-7 fail, the previous tag is restored automatically (no migrate: the previous image simply
# does not know the newer migrations, and the schema is additive-compatible by the forward-only
# policy) and the script exits non-zero. A migration that is NOT backward compatible is the one case
# a rollback cannot cover; restore.sh from the pre-release dump is the answer then.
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
current="$(cat "$CUR_FILE" 2>/dev/null || env_get "$COMPOSE_ENV_FILE" IMAGE_TAG)"

if [ "$ROLLBACK" -eq 1 ]; then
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

if [ "$SKIP_BACKUP" -eq 0 ]; then
  info "2/7 pre-release backup"
  dc run --rm -T --no-deps -e BACKUP_DEST=s3 --entrypoint /deploy/backup.sh backup run || { restore_tag; die "pre-release backup failed: not releasing (use --skip-backup only if you accept no way back)"; }
else
  info "2/7 backup skipped (--skip-backup / rollback)"
fi

info "3/7 pulling $TAG"
dc pull web || { restore_tag; die "could not pull the image for $TAG (docker login ghcr.io? tag exists?)"; }

if [ "$ROLLBACK" -eq 0 ]; then
  info "4/7 migrate"
  dc run --rm -T migrate || { restore_tag; die "migration failed: the previous release ($current) is still serving. Fix and re-run."; }
else
  info "4/7 migrate skipped (rollback)"
fi

info "5-6/7 web then worker -> $TAG"
if ! deploy_tag "$TAG"; then
  warn "deploy of $TAG failed; restoring $current"
  env_set "$COMPOSE_ENV_FILE" IMAGE_TAG "$current"; dc up -d --no-deps web worker || true
  die "release of $TAG failed and $current was restored; see the logs above"
fi

info "7/7 verifying through Caddy"
if ! public_health "https://$APP_HOST" 12 >/dev/null; then
  warn "https://$APP_HOST/healthz failed after the release; restoring $current"
  env_set "$COMPOSE_ENV_FILE" IMAGE_TAG "$current"; dc up -d --no-deps web worker || true
  die "release of $TAG failed the public health check and $current was restored"
fi

if [ "$ROLLBACK" -eq 0 ] && [ "$current" != "$TAG" ]; then printf '%s\n' "$current" > "$PREV_FILE"; fi
printf '%s\n' "$TAG" > "$CUR_FILE"
info "released $TAG to $ENV_NAME (previous: $(cat "$PREV_FILE" 2>/dev/null || echo none))"
