#!/usr/bin/env bash
# scripts/deploy/backup-loop.sh — the backup container's entrypoint: a cron without cron.
# Sleeps until the next BACKUP_HOUR_UTC:00 and runs backup.sh; a failure is logged, marked for the
# healthcheck (backup-health.sh) and retried the next night — the loop itself never exits on a bad
# night, but `docker ps` shows the container unhealthy until a run succeeds.
set -uo pipefail
HOUR="${BACKUP_HOUR_UTC:-1}"
[[ "$HOUR" =~ ^([0-9]|1[0-9]|2[0-3])$ ]] || { echo "BACKUP_HOUR_UTC must be 0-23 (got '$HOUR')" >&2; exit 1; }
HERE="$(dirname "$0")"

echo "backup-loop: nightly at ${HOUR}:00 UTC"
while true; do
  now="$(date -u +%s)"
  today="$(date -u -d "today ${HOUR}:00" +%s)"
  next="$today"; [ "$next" -gt "$now" ] || next=$((today + 86400))
  echo "backup-loop: next run $(date -u -d "@$next" +%FT%TZ) (in $((next - now))s)"
  sleep "$((next - now))"
  "$HERE/backup.sh" run || echo "backup-loop: run FAILED; will retry at the next scheduled hour"
done
