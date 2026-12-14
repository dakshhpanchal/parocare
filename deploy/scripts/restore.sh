#!/usr/bin/env bash
# Restores a dump.
#   bash deploy/scripts/restore.sh <dump> --check   restores into a scratch database and
#                                                    compares row counts; changes nothing live
#   bash deploy/scripts/restore.sh <dump> --live    replaces the live database (stops the API)
set -euo pipefail
cd "$(dirname "$0")/.."
dump=${1:?usage: restore.sh <dump file> --check|--live}
mode=${2:?usage: restore.sh <dump file> --check|--live}
[ -f "$dump" ] || { echo "No such file: $dump" >&2; exit 1; }
psql() { docker compose exec -T postgres psql -U paro_care -v ON_ERROR_STOP=1 "$@"; }

case "$mode" in
  --check)
    psql -d postgres -c 'DROP DATABASE IF EXISTS paro_care_restore_check' -c 'CREATE DATABASE paro_care_restore_check'
    docker compose exec -T postgres pg_restore -U paro_care -d paro_care_restore_check --no-owner < "$dump"
    count='SELECT (SELECT count(*) FROM agencies) agencies, (SELECT count(*) FROM users) users, (SELECT count(*) FROM clients) clients, (SELECT count(*) FROM visits) visits, (SELECT max(id) FROM schema_migrations) migration'
    echo 'Restored copy:'; psql -d paro_care_restore_check -c "$count"
    echo 'Live database:'; psql -d paro_care -c "$count"
    psql -d postgres -c 'DROP DATABASE paro_care_restore_check'
    echo 'Restore check finished. The live database was not touched.'
    ;;
  --live)
    read -r -p 'This replaces ALL live data with the dump. Type RESTORE to continue: ' answer
    [ "$answer" = RESTORE ] || { echo 'Cancelled.'; exit 1; }
    bash scripts/backup.sh
    docker compose stop api
    docker compose exec -T postgres pg_restore -U paro_care -d paro_care --clean --if-exists --no-owner < "$dump"
    docker compose start api
    echo 'Live database restored.'
    ;;
  *) echo 'Second argument must be --check or --live' >&2; exit 1 ;;
esac
