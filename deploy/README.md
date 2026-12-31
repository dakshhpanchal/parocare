# Deploying Parocare on an Azure VM

Everything runs on one server with Docker Compose:

| Service | Address | What it is |
|---|---|---|
| `site` | `https://BASE_DOMAIN` | Public website and demo request form |
| `web` | `https://app.BASE_DOMAIN` | Agency app (owners, schedulers, caregivers) |
| `admin` | `https://admin.BASE_DOMAIN` | Parocare admin portal |
| `api` | `https://api.BASE_DOMAIN` | Backend API; runs database migrations on start |
| `postgres` | not exposed | Database, in the `postgres` volume |
| `caddy` | ports 80 and 443 | HTTPS with automatic Let's Encrypt certificates |

Use an Ubuntu 24.04 LTS VM with at least 4 GB of memory, for example `Standard_B2s`
(x86) or `Standard_B2ps_v2` (Arm); the images are built for both. The setup script also adds
4 GB of swap.

## Before you start

- **A static public IP address** on the VM, so it does not change. (Standard-SKU public IPs
  are static; check under the VM › Networking.)
- **An address name.** Without a domain, use `sslip.io`: for IP `152.67.12.34`, set
  `BASE_DOMAIN=152-67-12-34.sslip.io`. Its subdomains resolve to that IP, so Let's Encrypt
  can issue real certificates. When you buy a domain, point `@`, `app`, `admin` and `api`
  A records at the IP, change `BASE_DOMAIN`, and redeploy.
- **Gmail app password** for the sending account: Google Account › Security ›
  2-Step Verification › App passwords. Azure blocks outbound port 25, but Gmail's 465 works.
- **Region.** A Canadian region (Canada Central in Toronto, or Canada East in Quebec City)
  keeps agency data in Canada, which simplifies the BC privacy (PIPA) review. If your VM is
  elsewhere, raise it before real agency data goes in.

## 1. Prepare the server (once)

In the Azure portal, open the VM › Networking › Network settings › Create port rule ›
Inbound port rule. Add: source `Any`, TCP ports `80,443`, allow; and a second rule for UDP
port `443` (HTTP/3). Keep SSH (22) limited to your own IP if you can.

Then, over SSH:

```bash
sudo apt-get update && sudo apt-get install -y git
git clone https://github.com/dakshhpanchal/parocare.git
cd parocare
git checkout main            # or the branch you are deploying
bash deploy/scripts/setup-server.sh
newgrp docker                # or log out and back in
```

The setup script installs Docker, adds swap, and turns on automatic security updates.
Azure's Ubuntu images have no host firewall rules to change; the network security group
above is the only firewall.

## 2. Configure

```bash
cp deploy/.env.example deploy/.env
openssl rand -hex 32         # run twice: one for POSTGRES_PASSWORD, one for JWT_SECRET
nano deploy/.env
chmod 600 deploy/.env
```

Never commit `deploy/.env`; the repository is public. It is ignored by git.

## 3. Deploy

The images are built by GitHub Actions (`.github/workflows/images.yml`) on
`dakshhpanchal/parocare` for Intel and Arm servers, and published to that account's GitHub
Container Registry, so the VM only downloads them.

1. In GitHub, on `dakshhpanchal/parocare`: Settings › Secrets and variables › Actions ›
   **Variables**, set `BASE_DOMAIN` to the same value as in `deploy/.env`. Nothing is built
   until it is set. The web apps compile their addresses in, so changing it later means a new
   image build (push, or run the workflow by hand).
2. Run the **Images** workflow (Actions tab › Images › Run workflow) and wait for it.
3. **Make the images private** the first time: on your GitHub profile › Packages, open each
   of `parocare-api`, `parocare-web`, `parocare-admin` and `parocare-site` › Package settings
   › Change visibility › Private.
4. Let the VM pull them, once: create a classic personal access token with only
   `read:packages` (GitHub › Settings › Developer settings), then on the VM run
   `docker login ghcr.io -u dakshhpanchal` and paste the token as the password.
5. On the server, set `IMAGE_TAG` in `deploy/.env` as described under
   [One version for every image](#one-version-for-every-image), then:

```bash
bash deploy/scripts/deploy.sh
```

The script pulls the images, stops a running API, backs up the database (after the first deploy),
checks it for queued mail that must not be sent, starts everything, and waits until the API is
healthy. Certificates are issued on the first HTTPS
request to each address. To build on the server instead, run
`BUILD_LOCALLY=1 bash deploy/scripts/deploy.sh`. That builds every image from the current checkout,
so set `IMAGE_TAG` to the output of `git rev-parse HEAD` first, with no uncommitted changes.

Check: `https://api.BASE_DOMAIN/ready` returns 200, and each address loads.

### If the server already runs a web server on ports 80 and 443

Keep it, and let it forward to Parocare instead of running a second one:

1. Add `COMPOSE_FILE=docker-compose.yml:docker-compose.host-proxy.yml` to `deploy/.env`.
   Parocare's own Caddy is then off, and its apps listen on `127.0.0.1:4000`–`4003`.
2. Append `deploy/Caddyfile.host-proxy` to the server's Caddyfile, replacing `BASE_DOMAIN`,
   and reload it (`sudo systemctl reload caddy`). For nginx, forward the same four names
   to the same ports and send the same `Strict-Transport-Security` header.

## 4. Create the first accounts

A Parocare operator, for the admin portal:

```bash
cd deploy
docker compose exec -e OPERATOR_PASSWORD='a-long-password' api \
  node dist/scripts/provision.js operator --email you@example.com --name "Your Name"
```

Use an address you can read: every operator sign-in also needs a 6-digit code emailed to it, so
the SMTP settings must work first.

Then sign in at `https://admin.BASE_DOMAIN`, create the pilot agency and invite its owner
from **Agencies › Create agency**. The owner receives an activation email.

### A demo server instead

To show Parocare with sample data, on a server with **no real agencies**:

```bash
bash deploy/scripts/seed-demo.sh 'a-shared-demo-password'
```

It creates "Pacific Home Care" with staff, caregivers, clients and three months of visits,
and an admin portal login `ops@pacific.example.com`, all with that password. Owners,
admins and the portal login confirm sign-in with an emailed code, and the sample addresses
can't receive email. To sign in as them, put `DEMO_EMAIL_DOMAIN=your-domain` before the
command, using a domain where you receive mail for `owner@`, `admin@` and `ops@`. Codes are
never shown on screen in production: `LOGIN_CODE_DEMO` in `deploy/.env` is no longer used, and
the API refuses to start if it is set to `true` any other way. Start from a fresh database
before any real agency data goes in.

## 5. Backups

Add a daily backup to the server's crontab (`crontab -e`):

```
15 3 * * * bash $HOME/parocare/deploy/scripts/backup.sh >> $HOME/parocare-backup.log 2>&1
```

Dumps are written to `deploy/backups` and kept for `BACKUP_KEEP_DAYS` days. A disk failure
takes them with it, so also copy them off the server, for example to Azure Blob Storage in
the same region (see the comment at the end of `backup.sh`).

**Restore drill** — do this after the first backup and then monthly. It restores into a
scratch database, runs the current migrations there, compares row counts with the live database,
and changes nothing live:

```bash
bash deploy/scripts/restore.sh deploy/backups/<file>.dump --check
```

To replace the live database from a dump, including one from before recent migrations (asks for
confirmation, stops the API, backs up first):

```bash
bash deploy/scripts/restore.sh deploy/backups/<file>.dump --live
```

The dump is restored, migrated and checked in a separate database, which then takes the place of
the live one. This needs free disk space for a second copy. The previous data stays in a database
named `paro_care_before_<time>`, which holds real client data: remove it with the command the
script prints once you no longer need it.

**If a live restore fails**, the script says which of these applies. Run the commands from
`deploy/`:

- **The live database was not changed** (damaged dump, failed restore or failed migration). Go on
  with the data as it was: `docker compose start api`. Fix the cause before trying again.
- **The database was replaced, but the API did not start.** Read `docker compose logs api`. To go
  back to the previous data, use the name the script printed for `<time>`:

  ```bash
  docker compose stop api
  docker compose exec postgres psql -U paro_care -d postgres --single-transaction \
    -c 'ALTER DATABASE paro_care RENAME TO paro_care_failed_<time>' \
    -c 'ALTER DATABASE paro_care_before_<time> RENAME TO paro_care'
  docker compose start api
  ```

## Updating

1. Pick the version and set it, as described under
   [One version for every image](#one-version-for-every-image).
2. Tell staff when it happens, and what to do about [open tabs](#staff-with-an-open-tab).
3. From the repository root on the server:

   ```bash
   bash deploy/scripts/deploy.sh
   ```

4. Check that every image that runs has the same version, from `deploy/`:

   ```bash
   docker compose ps --format '{{.Service}} {{.Image}}'
   ```

The script stops the API, backs up the database and checks it before the new version starts, so
expect a short interruption. New migrations apply when the new API starts. If it stops and asks for
a review, or if this is the first update to Step 2, follow [UPGRADE_STEP_2.md](UPGRADE_STEP_2.md),
which also covers removing personal details from old logs and stored errors.

### One version for every image

The API and the web app must come from the same commit. A web app that is older or newer than its
API can fail on the pages where the two changed together, such as time-off approval. The `latest`
tag does not guarantee that: each image gets it separately, so during or after a partly failed
publish the four can differ. Always set `IMAGE_TAG` to one commit SHA.

1. In GitHub, open Actions › **Images** and pick a run in which every `build` and `publish` job
   succeeded. Only a push that changes the backend, the web apps or the workflow starts a run, so
   the newest commit may not have one; run the workflow by hand if you need it.
2. Copy the full 40-character commit SHA of that run. A short SHA is not a tag.
3. On the server, note the version that runs now, for going back, and get the matching deploy
   files. Replace `<sha>`:

   ```bash
   grep '^IMAGE_TAG=' deploy/.env
   git fetch origin
   git checkout --detach <sha>
   ```

4. Set it in `deploy/.env`, on one line that replaces any earlier `IMAGE_TAG`:

   ```
   IMAGE_TAG=<sha>
   ```

   Put it in the file, not in front of a command: `restore.sh` and later `docker compose` commands
   read it from there, and would otherwise use `latest`.
5. Check it, from `deploy/`. All four Parocare images must end in that SHA:

   ```bash
   docker compose config --images | grep '/parocare-'
   ```

`deploy.sh` pulls all four images before it stops anything. If one does not exist for that SHA, it
ends there and the running version is not touched. Its first line says `tag latest` when the
version is set only in `deploy/.env`; step 5 shows what is really used.

To go back, set `IMAGE_TAG` to the earlier SHA, for all images again, and read the sections below
about going back first.

### Staff with an open tab

A tab that was open during the deployment keeps running the older web app. **Everyone who has
Parocare open must reload it before working with time off**, whether they approve, decline or look
at requests. In an older tab the time-off pages can fail to load, and after a reload they work.

Nothing is approved by mistake meanwhile. The API approves time off only with a confirmation of the
affected visits as they are at that moment. It refuses an approval from an older tab, which sends
none, and one based on a list that has changed since. The request then stays pending.

### Travel in older pay periods

Before every start of the API, the migrate command also compares the travel in pay periods that an
older version approved with what was paid (migration `0020`), and prints the counts:

```bash
docker compose logs api | grep 'Pay period travel'
```

Periods that don't match are flagged. No extra travel is billed for them until an owner or admin
enters it under Timesheets. If the comparison fails, nothing is settled and the API does not start.

To see the counts before upgrading, rehearse on a copy, from `deploy/`. Pulling does not affect the
version that is running, but don't restart anything until you deploy:

```bash
docker compose pull api
bash scripts/restore.sh backups/<file>.dump --check
```

**Going back to a version from before `0019`.** Leave the new columns and functions in place; the
old version ignores them. It bills travel from today's settings, so while it runs don't make
invoice drafts for pay periods that are submitted or approved. Then update with `deploy.sh` as
usual: the comparison runs again before the new API starts, and flags every period the old version
paid differently from what is stored. To run it by hand first, with the old API stopped and the new
image pulled:

```bash
docker compose stop api
docker compose run --rm --no-deps -T api node dist/database/migrate-cli.js
```

### Going back before operator sign-in codes

If you ever go back to a version from before operator sign-in codes (migration `0017`), operators
can sign in with a password alone again, and those sessions would outlive the next update. Before
updating again, stop that version and end them, from `deploy/`:

```bash
docker compose stop api
docker compose exec postgres psql -U paro_care -c \
  "UPDATE sessions SET revoked_at = now() WHERE audience = 'platform' AND revoked_at IS NULL"
```

### Going back before credential verification

This is about versions from before migration `0021` (Steps 4 and 5). They run on the upgraded
database; leave its new tables and columns in place. But they do not know that a credential can be
verified. When someone edits a verified credential there, for example its expiry date:

- the name and time of the verification stay, although nobody checked the new details;
- nothing is added to the credential's history.

The older version does not show verifications, and no version uses them to decide who may work. But
after the next update Parocare would show the edited credential as verified. So **clear those
verifications before updating again**. A credential's last history entry holds the details that
were verified, which is how the queries below find them.

If the older version ran at all, do this from `deploy/`:

1. Stop the older version, so that nothing changes meanwhile, and back up:

   ```bash
   docker compose stop api
   bash scripts/backup.sh
   ```

2. List the verified credentials that differ from their last history entry. This changes nothing
   and shows ids, not credential numbers:

```bash
docker compose exec -T postgres psql -X -U paro_care -d paro_care -v ON_ERROR_STOP=1 <<'SQL'
SELECT c.tenant_id, c.caregiver_id, c.id AS credential_id, c.verified_at, c.updated_at
FROM caregiver_credentials AS c
LEFT JOIN LATERAL (
  SELECT h.after FROM caregiver_credential_history AS h
  WHERE h.tenant_id = c.tenant_id AND h.credential_id = c.id
  ORDER BY h.seq DESC LIMIT 1
) AS last ON true
WHERE c.verified_at IS NOT NULL
  AND (last.after IS NULL
    OR last.after->>'credentialTypeId' IS DISTINCT FROM c.credential_type_id::text
    OR last.after->>'reference' IS DISTINCT FROM c.reference
    OR last.after->>'issuedOn' IS DISTINCT FROM to_char(c.issued_on, 'YYYY-MM-DD')
    OR last.after->>'expiresOn' IS DISTINCT FROM to_char(c.expires_on, 'YYYY-MM-DD'))
ORDER BY c.tenant_id, c.caregiver_id, c.id;
SQL
```

No rows: go on with step 5. Otherwise keep the list, so that the agency can check those
credentials again.

3. Clear them. In one transaction, this ends each verification on that list and adds the missing
   history entry, dated now and without a person's name. The dates and numbers of the credential
   stay as they are:

```bash
docker compose exec -T postgres psql -X -U paro_care -d paro_care -v ON_ERROR_STOP=1 \
  --single-transaction <<'SQL'
WITH stale AS (
  SELECT c.id, last.after AS verified
  FROM caregiver_credentials AS c
  LEFT JOIN LATERAL (
    SELECT h.after FROM caregiver_credential_history AS h
    WHERE h.tenant_id = c.tenant_id AND h.credential_id = c.id
    ORDER BY h.seq DESC LIMIT 1
  ) AS last ON true
  WHERE c.verified_at IS NOT NULL
    AND (last.after IS NULL
      OR last.after->>'credentialTypeId' IS DISTINCT FROM c.credential_type_id::text
      OR last.after->>'reference' IS DISTINCT FROM c.reference
      OR last.after->>'issuedOn' IS DISTINCT FROM to_char(c.issued_on, 'YYYY-MM-DD')
      OR last.after->>'expiresOn' IS DISTINCT FROM to_char(c.expires_on, 'YYYY-MM-DD'))
), cleared AS (
  UPDATE caregiver_credentials AS c
  SET verified_by = NULL, verified_at = NULL, version = c.version + 1, updated_at = now()
  FROM stale WHERE stale.id = c.id
  RETURNING c.*, stale.verified
)
INSERT INTO caregiver_credential_history (id, tenant_id, caregiver_id, credential_id, event,
  before, after, created_at, updated_at, created_by, updated_by)
SELECT gen_random_uuid(), tenant_id, caregiver_id, id,
  CASE WHEN verified IS NULL THEN 'added' ELSE 'changed' END, verified,
  jsonb_build_object('credentialTypeId', credential_type_id, 'reference', reference,
    'issuedOn', to_char(issued_on, 'YYYY-MM-DD'), 'expiresOn', to_char(expires_on, 'YYYY-MM-DD'),
    'verifiedBy', NULL, 'verifiedAt', NULL),
  now(), now(), '00000000-0000-0000-0000-000000000000', '00000000-0000-0000-0000-000000000000'
FROM cleared;
SQL
```

It prints `INSERT 0` and the number of credentials cleared, the same number as in step 2.

4. Repeat step 2. It must list nothing. If it does, stop and don't update.
5. Set `IMAGE_TAG` to the new version and run `deploy.sh`, as under [Updating](#updating).
6. Ask the agency to check the credentials from step 2 again and mark them as verified.

If you already updated without this, follow the same steps now, with the API stopped: the queries
find the same credentials. In step 5, start the version you have with `docker compose start api`.

An edit in the older version to a credential that was not verified, or to a client's health
details, leaves no history. It cannot be recovered.

## Day to day

| Task | Command (from `deploy/`) |
|---|---|
| Status | `docker compose ps` |
| API logs | `docker compose logs -f --tail 200 api` |
| Restart one service | `docker compose restart api` |
| Database shell | `docker compose exec postgres psql -U paro_care` |
| Stop everything | `docker compose down` (data stays in the volumes) |

Never run `docker compose down -v`: it deletes the database volume.

## Not yet covered

- Error monitoring (GlitchTip or similar) and uptime alerts.
- Off-server backup copies (Azure Blob upload is a manual step today).
- A separate DEV environment; this guide sets up one production stack.
