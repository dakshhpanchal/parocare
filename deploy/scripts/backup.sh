#!/usr/bin/env bash
# Writes a compressed database dump to deploy/backups and removes old ones.
# Cron, daily at 03:15: 15 3 * * * bash /path/to/repo/deploy/scripts/backup.sh >> /var/log/parocare-backup.log 2>&1
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; . ./.env; set +a

mkdir -p backups
file="backups/paro_care-$(date -u +%Y%m%dT%H%M%SZ).dump"
docker compose exec -T postgres pg_dump -U paro_care -d paro_care --format=custom > "$file.partial"
mv "$file.partial" "$file"
chmod 600 "$file"
find backups -name 'paro_care-*.dump' -mtime +"${BACKUP_KEEP_DAYS:-14}" -delete
echo "$(date -u +%FT%TZ) backup written: $file ($(du -h "$file" | cut -f1))"
# Keep a copy off this server too, for example in Oracle Object Storage:
#   oci os object put --bucket-name parocare-backups --file "$file"
