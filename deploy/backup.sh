#!/usr/bin/env bash
# One file holds everything: people, consent records, mail and pictures. Keeps 14 days.
set -euo pipefail
cd "$(dirname "$0")"; umask 077
to=${BACKUP_DIR:-/root/backups/laiby}; mkdir -p "$to"; file="$to/laiby-$(date +%F-%H%M).dump"
trap 'rm -f "$file.part"' EXIT
docker compose exec -T laiby-db pg_dump -U laiby -Fc laiby > "$file.part"
docker compose exec -T laiby-db pg_restore --list < "$file.part" > /dev/null
mv "$file.part" "$file"
find "$to" -name 'laiby-*.dump' -mtime +14 -delete
echo "Saved $file"
