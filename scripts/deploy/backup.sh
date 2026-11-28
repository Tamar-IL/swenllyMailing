#!/usr/bin/env bash
# scripts/deploy/backup.sh — logical backups of the Swenlly database to Object Storage.
# Runs INSIDE the `backup` container (postgres:16 client tools + aws-cli + openssl), but depends on
# nothing compose-specific: it reads standard libpq variables (PGHOST/PGPORT/PGUSER/PGPASSWORD) and
# the BACKUP_* variables below, so the same script is run by hand for a restore fetch and is
# testable against any Postgres.
#
#   backup.sh run                   dump -> verify -> encrypt -> upload -> prune     (the nightly job)
#   backup.sh list                  names in the destination, oldest first
#   backup.sh fetch <name|latest> <outfile>   download, decrypt, write a plain custom-format dump
#   backup.sh probe                 put/get/delete a tiny object: proves the endpoint style + keys
#
# WHY pg_dump AS THE SUPERUSER: db/policies/rls.sql FORCEs row-level security on the dual-scope
# tables including for their owner, so `pg_dump -U swenlly_owner` fails outright; a backup needs
# BYPASSRLS (docs/30-runbook.md §7.1 step 1, found by scripts/restore-drill.sh).
#
# WHY ENCRYPT: the dump holds consent records and subscriber addresses and leaves the host. AES-256
# with a PBKDF2-derived key (openssl enc); the passphrase is read from the environment, never from a
# command line. A `.dump.enc` suffix marks an encrypted object; `fetch` decrypts transparently.
#
# DESTINATION: BACKUP_DEST=s3 (default) or dir:/some/path. `dir:` exists so this logic (naming,
# retention, encryption round-trip) is testable without an object store; production uses s3.
#
# Retention: after a SUCCESSFUL upload, keep the newest BACKUP_RETENTION_COUNT (default 14) and
# delete the rest. A failed dump or upload never prunes, so a broken night cannot shrink the set.
set -euo pipefail

: "${DB_NAME:?DB_NAME is required}"
BACKUP_DEST="${BACKUP_DEST:-s3}"
BACKUP_RETENTION_COUNT="${BACKUP_RETENTION_COUNT:-14}"
BACKUP_PREFIX_DEFAULT="${BACKUP_S3_PREFIX:-postgres}"
STATE_DIR="${BACKUP_STATE_DIR:-/state}"
NAME_RE="^swenlly-${DB_NAME}-[0-9]{8}T[0-9]{6}Z\\.dump(\\.enc)?$"

log() { printf '%s backup: %s\n' "$(date -u +%FT%TZ)" "$*"; }
die() { log "FAILED: $*"; exit 1; }

[[ "$BACKUP_RETENTION_COUNT" =~ ^[0-9]+$ ]] && [ "$BACKUP_RETENTION_COUNT" -ge 1 ] \
  || die "BACKUP_RETENTION_COUNT must be a positive integer"

# ---- destination adapter -------------------------------------------------------------------
aws_s3() {
  AWS_EC2_METADATA_DISABLED=true aws --endpoint-url "$BACKUP_S3_ENDPOINT" --region "$BACKUP_S3_REGION" "$@"
}
s3_setup() {
  : "${BACKUP_S3_ENDPOINT:?}" "${BACKUP_S3_REGION:?}" "${BACKUP_S3_BUCKET:?}"
  # Path-style addressing: same assumption as BLOB_S3_FORCE_PATH_STYLE=true (README).
  export AWS_CONFIG_FILE="${TMPDIR:-/tmp}/aws-config"
  printf '[default]\ns3 =\n    addressing_style = path\n' > "$AWS_CONFIG_FILE"
}
prefix() { local p="${BACKUP_S3_PREFIX:-$BACKUP_PREFIX_DEFAULT}"; printf '%s' "${p%/}"; }

dest_put() { # file name
  case "$BACKUP_DEST" in
    s3) aws_s3 s3api put-object --bucket "$BACKUP_S3_BUCKET" --key "$(prefix)/$2" --body "$1" >/dev/null ;;
    dir:*) mkdir -p "${BACKUP_DEST#dir:}"; cp "$1" "${BACKUP_DEST#dir:}/$2" ;;
    *) die "unknown BACKUP_DEST '$BACKUP_DEST'" ;;
  esac
}
dest_size() { # name -> bytes
  case "$BACKUP_DEST" in
    s3) aws_s3 s3api head-object --bucket "$BACKUP_S3_BUCKET" --key "$(prefix)/$1" --query ContentLength --output text ;;
    dir:*) stat -c%s "${BACKUP_DEST#dir:}/$1" ;;
  esac
}
dest_list() { # names matching NAME_RE, oldest first (timestamps sort lexically)
  case "$BACKUP_DEST" in
    s3) aws_s3 s3api list-objects-v2 --bucket "$BACKUP_S3_BUCKET" --prefix "$(prefix)/" \
          --query 'Contents[].Key' --output text 2>/dev/null | tr '\t' '\n' | sed "s#^$(prefix)/##" ;;
    dir:*) ls -1 "${BACKUP_DEST#dir:}" 2>/dev/null || true ;;
  esac | grep -E "$NAME_RE" | sort || true
}
dest_get() { # name outfile
  case "$BACKUP_DEST" in
    s3) aws_s3 s3api get-object --bucket "$BACKUP_S3_BUCKET" --key "$(prefix)/$1" "$2" >/dev/null ;;
    dir:*) cp "${BACKUP_DEST#dir:}/$1" "$2" ;;
  esac
}
dest_delete() {
  case "$BACKUP_DEST" in
    s3) aws_s3 s3api delete-object --bucket "$BACKUP_S3_BUCKET" --key "$(prefix)/$1" >/dev/null ;;
    dir:*) rm -f "${BACKUP_DEST#dir:}/$1" ;;
  esac
}

# ---- crypto --------------------------------------------------------------------------------
encrypt() { # in out — passphrase from the environment, not argv
  : "${BACKUP_PASSPHRASE:?BACKUP_PASSPHRASE is required: dumps are never uploaded unencrypted}"
  openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass env:BACKUP_PASSPHRASE -in "$1" -out "$2"
}
decrypt() {
  : "${BACKUP_PASSPHRASE:?BACKUP_PASSPHRASE is required to read an encrypted backup}"
  openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass env:BACKUP_PASSPHRASE -in "$1" -out "$2"
}

mark() { mkdir -p "$STATE_DIR" 2>/dev/null || return 0; rm -f "$STATE_DIR/ok" "$STATE_DIR/fail"; touch "$STATE_DIR/$1" 2>/dev/null || true; }

cmd_run() {
  local work ts name plain enc size
  work="$(mktemp -d)"; trap 'rm -rf "$work"' RETURN
  # Fail BEFORE dumping, and mark it, so a missing passphrase shows as an unhealthy container
  # rather than a stale "ok" marker (a bare ${VAR:?} inside encrypt() would abort silently).
  [ -n "${BACKUP_PASSPHRASE:-}" ] || { mark fail; die "BACKUP_PASSPHRASE is not set: dumps are never uploaded unencrypted"; }
  ts="$(date -u +%Y%m%dT%H%M%SZ)"
  name="swenlly-${DB_NAME}-${ts}.dump.enc"
  plain="$work/dump"; enc="$work/$name"

  log "pg_dump --format=custom $DB_NAME"
  pg_dump --format=custom --no-password -d "$DB_NAME" -f "$plain" || { mark fail; die "pg_dump failed"; }
  [ -s "$plain" ] || { mark fail; die "pg_dump produced an empty file"; }
  # A dump that cannot be listed is not a backup. Cheap structural check, run before upload.
  pg_restore --list "$plain" >/dev/null || { mark fail; die "pg_restore --list rejects the dump"; }

  encrypt "$plain" "$enc" || { mark fail; die "encryption failed"; }
  size="$(stat -c%s "$enc")"
  log "uploading $name ($size bytes encrypted)"
  dest_put "$enc" "$name" || { mark fail; die "upload failed"; }
  [ "$(dest_size "$name")" = "$size" ] || { mark fail; die "uploaded size differs from local size: refusing to prune"; }

  # Retention only after a verified upload.
  local all count excess
  all="$(dest_list)"
  count="$(printf '%s\n' "$all" | grep -c . || true)"
  if [ "$count" -gt "$BACKUP_RETENTION_COUNT" ]; then
    excess=$((count - BACKUP_RETENTION_COUNT))
    printf '%s\n' "$all" | head -n "$excess" | while read -r old; do
      [ -n "$old" ] || continue
      log "pruning $old"; dest_delete "$old"
    done
  fi
  mark ok
  log "OK $name (kept newest $BACKUP_RETENTION_COUNT of $count)"
}

cmd_fetch() {
  local want="${1:?usage: backup.sh fetch <name|latest> <outfile>}" out="${2:?usage: backup.sh fetch <name|latest> <outfile>}" work
  if [ "$want" = "latest" ]; then want="$(dest_list | tail -n 1)"; fi
  [ -n "$want" ] || die "no backups found in the destination"
  [[ "$want" =~ $NAME_RE ]] || die "'$want' does not look like a backup name for database $DB_NAME"
  work="$(mktemp -d)"; trap 'rm -rf "$work"' RETURN
  log "fetching $want"
  dest_get "$want" "$work/obj"
  umask 077
  if [[ "$want" == *.enc ]]; then decrypt "$work/obj" "$out" || die "decryption failed (wrong BACKUP_PASSPHRASE?)"; else cp "$work/obj" "$out"; fi
  pg_restore --list "$out" >/dev/null || die "fetched file is not a readable pg_dump archive"
  log "wrote $out (from $want)"
}

cmd_probe() {
  local work key="probe-$(date -u +%s)"; work="$(mktemp -d)"; trap 'rm -rf "$work"' RETURN
  [ "$BACKUP_DEST" = s3 ] || die "probe only makes sense for the s3 destination"
  printf 'swenlly-probe' > "$work/p"
  aws_s3 s3api put-object --bucket "$BACKUP_S3_BUCKET" --key "$(prefix)/$key" --body "$work/p" >/dev/null || die "PUT failed (endpoint/keys/bucket/path-style?)"
  aws_s3 s3api get-object --bucket "$BACKUP_S3_BUCKET" --key "$(prefix)/$key" "$work/g" >/dev/null || die "GET failed"
  [ "$(cat "$work/g")" = "swenlly-probe" ] || die "GET returned different bytes"
  aws_s3 s3api delete-object --bucket "$BACKUP_S3_BUCKET" --key "$(prefix)/$key" >/dev/null || die "DELETE failed"
  log "probe OK: PUT/GET/DELETE against $BACKUP_S3_ENDPOINT bucket $BACKUP_S3_BUCKET (path-style)"
}

[ "$BACKUP_DEST" != s3 ] || s3_setup
case "${1:-}" in
  run)   cmd_run ;;
  list)  dest_list ;;
  fetch) shift; cmd_fetch "$@" ;;
  probe) cmd_probe ;;
  *) echo "usage: backup.sh run | list | fetch <name|latest> <outfile> | probe" >&2; exit 64 ;;
esac
