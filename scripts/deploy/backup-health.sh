#!/bin/sh
# scripts/deploy/backup-health.sh — the backup container's HEALTHCHECK.
# unhealthy = the last run failed, or the last success is older than 26 h (a night was missed).
# No marker at all (a fresh container before its first scheduled run) counts as healthy.
S="${BACKUP_STATE_DIR:-/state}"
[ -e "$S/fail" ] && exit 1
if [ -e "$S/ok" ]; then
  [ -n "$(find "$S/ok" -mmin -1560 2>/dev/null)" ] || exit 1
fi
exit 0
