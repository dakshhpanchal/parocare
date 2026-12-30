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
5. On the server:

```bash
bash deploy/scripts/deploy.sh
```

The script pulls the images, stops a running API, backs up the database (after the first deploy),
checks it for queued mail that must not be sent, starts everything, and waits until the API is
healthy. Certificates are issued on the first HTTPS
request to each address. To build on the server instead, run
`BUILD_LOCALLY=1 bash deploy/scripts/deploy.sh`.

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

```bash
git pull
bash deploy/scripts/deploy.sh
```

The script stops the API, backs up the database and checks it before the new version starts, so
expect a short interruption. New migrations apply when the new API starts. If it stops and asks for
a review, or if this is the first update to Step 2, follow [UPGRADE_STEP_2.md](UPGRADE_STEP_2.md),
which also covers removing personal details from old logs and stored errors.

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
