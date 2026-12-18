#!/usr/bin/env bash
# Writes a compressed database dump to deploy/backups and removes old ones.
# Cron, daily at 03:15: 15 3 * * * bash /path/to/repo/deploy/scripts/backup.sh >> /var/log/parocare-backup.log 2>&1
set -euo pipefail
cd "$(dirname "$0")/.."
# Reads one value from deploy/.env without running the file as shell code.
env_value() { sed -n "s/^$1=//p" .env | tail -1 | sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//"; }
keep_days=$(env_value BACKUP_KEEP_DAYS)

mkdir -p backups
file="backups/paro_care-$(date -u +%Y%m%dT%H%M%SZ).dump"
docker compose exec -T postgres pg_dump -U paro_care -d paro_care --format=custom > "$file.partial"
mv "$file.partial" "$file"
chmod 600 "$file"
find backups -name 'paro_care-*.dump' -mtime +"${keep_days:-14}" -delete
echo "$(date -u +%FT%TZ) backup written: $file ($(du -h "$file" | cut -f1))"
# Keep a copy off this server too, for example in Azure Blob Storage:
#   az storage blob upload --account-name <account> --container-name parocare-backups \
#     --file "$file" --name "$(basename "$file")" --auth-mode login
