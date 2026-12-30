# Upgrading to Step 2

For a server that already runs an older version. Allow a short maintenance window: the API is
stopped while the database is checked and upgraded. Run every command from the repository root
unless it says `deploy/`. Keep the printed counts with your deployment record. No command here
prints a name, an address or a link.

## 1. Rehearse on a copy

```bash
bash deploy/scripts/backup.sh
bash deploy/scripts/restore.sh deploy/backups/<file>.dump --check
```

The second command uses the API image that is installed, so it proves the dump is complete, not
that the new version accepts it.

## 2. Deploy

```bash
bash deploy/scripts/deploy.sh
```

It fetches the new images, stops the old API and with it the old mail worker, backs up the
database, and runs a read-only check with the new version. Only a clear check lets it migrate and
start. The API and the web apps are replaced together.

The API makes the mail check again whenever it starts. If something is found, for example after
`docker compose up` by hand or a restore, people can sign in and work, but email, offer deadlines
and series top-ups wait. The log says `background work is waiting for a mail review`, and the API
looks again every minute.

## 3. If the check asks for a review

| Count | Meaning | What to do |
|---|---|---|
| `mismatchedAccounts` | A row links an account and an agency that do not belong together | Stop. Find out which agency is right before changing anything. Migration 0018 refuses the rows, and rolls back completely if it meets one |
| `staleDeliveries` | An invitation or reset was queued before its account was deactivated or its password reset, and an old version left it queued | Expire it, below |
| `staleLinks` | The same for a link that was already emailed and still works | Expire it, below |
| `openLinks` | Every invitation and reset link that still works | For information |
| `oldErrors` | Stored errors from old versions, which can quote addresses | Section 4. It does not hold back the upgrade |

With the API still stopped and the backup made, from `deploy/`:

```bash
docker compose run --rm --no-deps -T api node dist/scripts/upgrade-check.js --expire-stale
```

It cancels the stale mail and ends the stale links in one transaction. Accounts, roles and the
audit log are not changed. Then run `deploy.sh` again.

This relies on the audit log. If its history is incomplete, or you want no link from an old
version to survive, end all of them instead. Everyone with a pending invitation or reset then needs
a new one, so tell the agencies first and use **Staff › Send invitation again** afterwards:

```bash
docker compose run --rm --no-deps -T api node dist/scripts/upgrade-check.js --expire-all-links
```

## 4. Remove personal details left by old versions

Older versions could write email addresses, names, account ids and token hashes into error text.
The new version stores and logs codes only. Do this once, after the new version is healthy and you
no longer need the old errors. It cannot be undone, so have a second person review the counts
first. Check too whether a legal hold or your retention policy applies.

**Stored errors.** The first command only counts (`oldErrors`), the second replaces old text with
`HISTORICAL_ERROR_REMOVED`. Codes from the new version stay. From `deploy/`:

```bash
docker compose exec -T api node dist/scripts/upgrade-check.js
docker compose exec -T api node dist/scripts/upgrade-check.js --remove-old-errors
```

PostgreSQL keeps replaced rows inside its files until they are vacuumed:

```bash
docker compose exec postgres psql -U paro_care -d paro_care \
  -c 'VACUUM (FULL) email_deliveries' -c 'VACUUM (FULL) outbox_events'
```

It locks each table while it runs, which briefly holds up email.

**Container logs.** Docker deletes a container's log with the container. Deploying a new image
already replaced the API container. PostgreSQL's own log can quote values from failed statements,
and its container normally survives a deploy. Replacing it keeps the data, which is in a volume,
but interrupts everyone for a few seconds:

```bash
docker compose up -d --no-build --force-recreate postgres
docker compose restart api
```

Never add `-v` to `docker compose down`.

**Backups.** Every dump made before the clean-up still holds the old text, and so does a
`paro_care_before_<time>` database left by a restore. Make a new backup now, and check that it
restores. Then either let the old dumps expire after `BACKUP_KEEP_DAYS`, or delete them once a
second person agrees. Do the same for copies kept off the server. After restoring an old dump, run
the clean-up again.

**Other copies.** Look for the same logs where this repository has no control: a log collector,
`journald`, a support ticket or chat, a developer's download, and the access log of your own proxy
if you run one in front.

## 5. Check afterwards

- `https://api.BASE_DOMAIN/ready` returns 200.
- `docker compose logs api` does not contain `waiting for a mail review`.
- An invitation to an address you own arrives, and its link works.
- People who were signed in stay signed in. Their session renews itself once.
- `curl -sI https://api.BASE_DOMAIN/api/v1/me` shows `cache-control: no-store`.

## Going back

`docker compose start api` works until `deploy.sh` replaces the containers. After that, set
`IMAGE_TAG` to the previous version and start it. Leave the constraints from migration 0018 in
place: the older version runs with them. An older version writes raw error text again and does not
cancel queued mail, so repeat sections 3 and 4 before the next upgrade.
