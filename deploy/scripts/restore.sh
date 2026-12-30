#!/usr/bin/env bash
# Restores a dump. Every restore goes into a separate database first, where it is checked and
# brought up to date with the current migrations.
#   bash deploy/scripts/restore.sh <dump> --check   stops there and removes the copy; the live
#                                                    database and the API are not touched
#   bash deploy/scripts/restore.sh <dump> --live    stops the API, then puts the copy in place of
#                                                    the live database, which is kept under a new name
# Needs free disk space for a second copy of the database. If a live restore fails, it prints how
# to recover; see also "If a live restore fails" in deploy/README.md.
set -euo pipefail
usage='usage: restore.sh <dump file> --check|--live'
dump=$(realpath -- "${1:?$usage}")
mode=${2:?$usage}
case "$mode" in --check | --live) ;; *) echo "$usage" >&2; exit 1 ;; esac
[ -s "$dump" ] || { echo "No such file, or it is empty: $dump" >&2; exit 1; }
cd "$(dirname "$0")/.."

live=paro_care
psql() { docker compose exec -T postgres psql -X -q -U paro_care -v ON_ERROR_STOP=1 "$@"; }
value() { psql -At "$@" < /dev/null; }
# Runs in a one-off API container, so the migrations are those of the installed version.
api_run() { docker compose run --rm --no-deps -T api "$@" < /dev/null; }
drop_copy() { psql -d postgres -c "DROP DATABASE IF EXISTS $copy WITH (FORCE)" < /dev/null; }

validate_dump() {
  echo '== Checking the dump'
  # Reads all of it, so a damaged or cut-off file is found before anything else happens.
  local contents
  contents=$(docker compose exec -T postgres pg_restore --list < "$dump") &&
    docker compose exec -T postgres pg_restore --file=/dev/null < "$dump" ||
    { echo 'This is not a complete database dump.' >&2; return 1; }
  local table
  for table in schema_migrations agencies users; do
    grep -q " TABLE DATA public $table " <<< "$contents" ||
      { echo "The dump has no $table table, so it is not a Parocare backup." >&2; return 1; }
  done
}

counts='SELECT (SELECT count(*) FROM agencies) agencies, (SELECT count(*) FROM users) users, (SELECT count(*) FROM clients) clients, (SELECT count(*) FROM visits) visits, (SELECT count(*) FROM audit_log) audit_entries'

restore_copy() {
  echo "== Restoring into $copy"
  drop_copy
  psql -d postgres -c "CREATE DATABASE $copy OWNER paro_care TEMPLATE template0" < /dev/null
  # All or nothing. Everything belongs to paro_care; permissions come from the dump.
  docker compose exec -T postgres pg_restore -U paro_care -d "$copy" --no-owner --single-transaction < "$dump"

  local known unknown before after pending
  known=$(api_run ls dist/database/migrations | tr -d '\r' | grep '\.sql$' | sort)
  unknown=$(comm -13 <(echo "$known") <(value -d "$copy" -c 'SELECT id FROM schema_migrations' | sort))
  if [ -n "$unknown" ]; then
    echo 'The dump comes from a newer version of Parocare than the one installed. Unknown migrations:' >&2
    echo "$unknown" >&2
    return 1
  fi

  echo '== Running migrations on the copy'
  before=$(value -d "$copy" -c "$counts")
  api_run sh -c "DATABASE_URL=\"\${DATABASE_URL%/*}/$copy\" exec node dist/database/migrate-cli.js"

  echo '== Verifying the copy'
  after=$(value -d "$copy" -c "$counts")
  pending=$(comm -23 <(echo "$known") <(value -d "$copy" -c 'SELECT id FROM schema_migrations' | sort))
  [ -z "$pending" ] || { echo "Migrations are missing: $pending" >&2; return 1; }
  [ "$before" = "$after" ] || { echo "Row counts changed during migration: $before to $after" >&2; return 1; }
  [ "$(value -d "$copy" -c "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND pg_get_userbyid(c.relowner) <> 'paro_care'")" = 0 ] ||
    { echo 'Some tables do not belong to paro_care.' >&2; return 1; }
  echo 'Restored copy:'; psql -d "$copy" -c "$counts" < /dev/null
  echo 'Live database:'; psql -d "$live" -c "$counts" < /dev/null
}

if [ "$mode" = --check ]; then
  copy=paro_care_restore_check
  trap drop_copy EXIT
  validate_dump
  restore_copy
  echo 'Restore check finished. The live database was not touched.'
  exit 0
fi

copy=paro_care_restoring
old="paro_care_before_$(date -u +%Y%m%d_%H%M%S)"
validate_dump
read -r -p 'This replaces ALL live data with the dump. Type RESTORE to continue: ' answer
[ "$answer" = RESTORE ] || { echo 'Cancelled.'; exit 1; }

# The backup below deletes old dumps, and this one may be old. It is put back afterwards.
source=$dump
mkdir -p backups
kept=$(mktemp backups/restoring-XXXXXX)
cp -- "$dump" "$kept"
dump=$kept

stage=before
on_exit() {
  local status=$?
  rm -f -- "$kept"
  [ "$status" != 0 ] || return 0
  echo >&2
  if [ "$stage" = before ]; then
    drop_copy || true # It holds client data and is of no further use.
    cat >&2 <<TEXT
RESTORE FAILED. The live database was not changed, but the API may be stopped.
To go on with the data as it was, from deploy/:
  docker compose start api
TEXT
  else
    cat >&2 <<TEXT
THE DATABASE WAS REPLACED, BUT THE API DID NOT START. Look at: docker compose logs api
The previous data is safe in the database $old. To go back to it, from deploy/:
  docker compose stop api
  docker compose exec postgres psql -U paro_care -d postgres --single-transaction \\
    -c 'ALTER DATABASE $live RENAME TO ${old/before/failed}' \\
    -c 'ALTER DATABASE $old RENAME TO $live'
  docker compose start api
TEXT
  fi
}
trap on_exit EXIT

echo '== Stopping the API and backing up the live database'
docker compose stop api
bash scripts/backup.sh
[ -e "$source" ] || cp -p -- "$kept" "$source"
restore_copy

echo '== Putting the copy in place'
# Both renames happen or neither does.
psql -d postgres --single-transaction \
  -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname IN ('$live', '$copy')" \
  -c "ALTER DATABASE $live RENAME TO $old" \
  -c "ALTER DATABASE $copy RENAME TO $live" < /dev/null > /dev/null
stage=after

echo '== Starting the API'
docker compose start api
for _ in $(seq 1 60); do
  if [ "$(docker inspect -f '{{.State.Health.Status}}' "$(docker compose ps -q api)")" = healthy ]; then
    echo "Live database restored. The previous data is kept in the database $old."
    # An old dump can hold queued mail and links that were cancelled after it was made.
    api_run node dist/scripts/upgrade-check.js ||
      echo 'Background work, including email, waits until this is reviewed. See deploy/UPGRADE_STEP_2.md.' >&2
    echo 'Once you are sure you do not need it, remove it from deploy/ with:'
    echo "  docker compose exec postgres psql -U paro_care -d postgres -c 'DROP DATABASE $old'"
    exit 0
  fi
  sleep 2
done
exit 1
