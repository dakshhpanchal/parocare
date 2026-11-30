# Getting started

## Requirements

- Node.js 22 (`.nvmrc`). With nvm: `nvm use`. Node 20 is not supported.
- Docker.
- Google Chrome, for end-to-end tests.

## Backend

```bash
cd parocare-backend
cp .env.example .env
npm install
docker compose up -d
npm run db:migrate
npm run dev            # http://localhost:3000
```

If port 5432 is already taken, set `DB_PORT` and the port in `DATABASE_URL` in `.env`, for example 5433.

Set `JWT_SECRET` in `.env` to a random string of at least 32 characters.

## Web apps

```bash
cd parocare-web
npm install
npm run dev:web        # agency app, http://localhost:3001
npm run dev:admin      # admin portal, http://localhost:3002
```

## Create accounts

From `parocare-backend`. Passwords need at least 12 characters.

```bash
OWNER_PASSWORD='choose-a-long-password' npm run provision -- agency \
  --name "Pacific Home Care" --email owner@example.com --owner "Alex Owner"
```

Without `OWNER_PASSWORD`, the command prints an activation link.

## Invitation and reset links

No email is sent in development. After a few seconds the link appears in the API terminal, in a line starting `mail to`. Alternatively set `MAIL_OUTBOX_DIR=/tmp/parocare-mail` in `.env`, restart the API, and run:

```bash
grep -oh 'http://localhost:3001/[a-z-]*#token=[A-Za-z0-9_-]*' /tmp/parocare-mail/*.json
```

Open an invitation in a private window, because normal tabs share one sign-in. Only the newest link works.

## Tests

| Where | Command | Notes |
|---|---|---|
| Backend | `npm run typecheck && npm run lint && npm test` | Set `TEST_DATABASE_URL` to also run database tests on PostgreSQL |
| Web | `npm run typecheck && npm run lint && npm test && npm run build` | |
| End to end | `npm run test:e2e` in `parocare-web` | Needs the database running. Stop your own API on port 3000 first |

Optional commit hook, once per clone: `git config core.hooksPath .githooks`.
