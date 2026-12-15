# Deploying Parocare on an Oracle Cloud VPS

Everything runs on one server with Docker Compose:

| Service | Address | What it is |
|---|---|---|
| `site` | `https://BASE_DOMAIN` | Public website and demo request form |
| `web` | `https://app.BASE_DOMAIN` | Agency app (owners, schedulers, caregivers) |
| `admin` | `https://admin.BASE_DOMAIN` | Parocare admin portal |
| `api` | `https://api.BASE_DOMAIN` | Backend API; runs database migrations on start |
| `postgres` | not exposed | Database, in the `postgres` volume |
| `caddy` | ports 80 and 443 | HTTPS with automatic Let's Encrypt certificates |

The images build for both Arm (Ampere A1) and x86 shapes. Plan for at least 2 GB of memory;
the setup script adds 4 GB of swap so the web builds finish on small shapes.

## Before you start

- **A public IP address** on the instance (reserved, so it does not change).
- **An address name.** Without a domain, use `sslip.io`: for IP `152.67.12.34`, set
  `BASE_DOMAIN=152-67-12-34.sslip.io`. Its subdomains resolve to that IP, so Let's Encrypt
  can issue real certificates. When you buy a domain, point `@`, `app`, `admin` and `api`
  A records at the IP, change `BASE_DOMAIN`, and redeploy.
- **Gmail app password** for the sending account: Google Account › Security ›
  2-Step Verification › App passwords. Oracle blocks outbound port 25, but Gmail's 465 works.
- **Region.** A Canadian region (Toronto or Montreal) keeps agency data in Canada, which
  simplifies the BC privacy (PIPA) review. If your VPS is elsewhere, raise it before
  real agency data goes in.

## 1. Prepare the server (once)

In the Oracle Cloud console, open the instance's subnet › Security List › Add Ingress
Rules: source `0.0.0.0/0`, TCP ports `80` and `443`, and UDP port `443`.

Then, over SSH:

```bash
sudo apt-get update && sudo apt-get install -y git
git clone https://github.com/vedantsinggh/parocare.git
cd parocare
git checkout main            # or the branch you are deploying
bash deploy/scripts/setup-server.sh
newgrp docker                # or log out and back in
```

The setup script installs Docker, opens ports 80 and 443 in the server's own firewall
(Oracle's Ubuntu images reject them by default), adds swap, and turns on automatic
security updates.

## 2. Configure

```bash
cp deploy/.env.example deploy/.env
openssl rand -hex 32         # run twice: one for POSTGRES_PASSWORD, one for JWT_SECRET
nano deploy/.env
chmod 600 deploy/.env
```

Never commit `deploy/.env`; the repository is public. It is ignored by git.

## 3. Deploy

The images are built by GitHub Actions (`.github/workflows/images.yml`) for Intel and Arm
servers and published to GitHub Container Registry, so the server only downloads them.
Building on a small Oracle shape takes far too long.

1. In GitHub: Settings › Secrets and variables › Actions › **Variables**, set `BASE_DOMAIN`
   to the same value as in `deploy/.env`. The web apps compile their addresses in, so
   changing it later means a new image build (push, or run the workflow by hand).
2. Wait for the **Images** workflow (Actions tab) to finish.
3. On the server:

```bash
bash deploy/scripts/deploy.sh
```

The script backs up the database (after the first deploy), pulls the images, starts
everything, and waits until the API is healthy. Certificates are issued on the first HTTPS
request to each address. To build on the server instead, run
`BUILD_LOCALLY=1 bash deploy/scripts/deploy.sh`.

Check: `https://api.BASE_DOMAIN/ready` returns 200, and each address loads.

### If the server already runs a web server on ports 80 and 443

Keep it, and let it forward to Parocare instead of running a second one:

1. Add `COMPOSE_FILE=docker-compose.yml:docker-compose.host-proxy.yml` to `deploy/.env`.
   Parocare's own Caddy is then off, and its apps listen on `127.0.0.1:4000`–`4003`.
2. Append `deploy/Caddyfile.host-proxy` to the server's Caddyfile, replacing `BASE_DOMAIN`,
   and reload it (`sudo systemctl reload caddy`). For nginx, forward the same four names
   to the same ports.

## 4. Create the first accounts

A Parocare operator, for the admin portal:

```bash
cd deploy
docker compose exec -e OPERATOR_PASSWORD='a-long-password' api \
  node dist/scripts/provision.js operator --email you@example.com --name "Your Name"
```

Then sign in at `https://admin.BASE_DOMAIN`, create the pilot agency and invite its owner
from **Agencies › Create agency**. The owner receives an activation email.

### A demo server instead

To show Parocare with sample data, on a server with **no real agencies**:

```bash
bash deploy/scripts/seed-demo.sh 'a-shared-demo-password'
```

It creates "Pacific Home Care" with staff, caregivers, clients and three months of visits,
and an admin portal login `ops@pacific.example.com`, all with that password. The sample
addresses can't receive email, so also set `LOGIN_CODE_DEMO=true` in `deploy/.env` and run
`docker compose up -d api`: owners and admins then see their sign-in code on screen. Turn it
off, and start from a fresh database, before any real agency data goes in.

## 5. Backups

Add a daily backup to the server's crontab (`crontab -e`):

```
15 3 * * * bash /home/ubuntu/parocare/deploy/scripts/backup.sh >> /home/ubuntu/parocare-backup.log 2>&1
```

Dumps are written to `deploy/backups` and kept for `BACKUP_KEEP_DAYS` days. A disk failure
takes them with it, so also copy them off the server, for example to Oracle Object Storage
(see the comment at the end of `backup.sh`).

**Restore drill** — do this after the first backup and then monthly. It restores into a
scratch database, compares row counts with the live database, and changes nothing live:

```bash
bash deploy/scripts/restore.sh deploy/backups/<file>.dump --check
```

To replace the live database from a dump (asks for confirmation, backs up first):

```bash
bash deploy/scripts/restore.sh deploy/backups/<file>.dump --live
```

## Updating

```bash
git pull
bash deploy/scripts/deploy.sh
```

New migrations apply automatically when the API restarts.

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
- Off-server backup copies (Object Storage upload is a manual step today).
- A separate DEV environment; this guide sets up one production stack.
