# Paro Care backend

This repository is the paro-care backend: a production TypeScript API on PostgreSQL. Fastify handles HTTP. Drizzle is the query builder. One User module shows the full path from controller to database.

## Layouts

A small service can stop at the repository:

```text
route -> controller -> service -> repository -> Drizzle table
```

The repository calls Drizzle directly. Add a DAO when the queries are reused or you want SQL kept out of the mapping code.

This repository is the larger layout:

```text
route -> controller -> application service -> repository port
                                                |
                                                repository adapter -> DAO -> Drizzle table
```

```text
src/
  app.ts                         Fastify app from injected dependencies
  composition-root.ts            wires the real adapters
  server.ts                      process entrypoint
  config/                        environment and limits
  database/                      pool, SQL migrations, postgres errors
  modules/users/
    domain/                      entity and repository port
    application/                 use cases
    infrastructure/              table, DAO, mapper, repository adapter
    presentation/                Zod schemas, controller, routes
```

Dependency rule: presentation depends on application, application depends on domain, and infrastructure depends on domain. Domain does not import Fastify, Zod, or Drizzle.

## Libraries

| Library     | Role                                                    |
| ----------- | ------------------------------------------------------- |
| Fastify 5   | HTTP server, hooks, error handler                       |
| Zod 4       | Create, Update, and Read schemas at the controller edge |
| Drizzle     | typed table schema and queries                          |
| postgres.js | PostgreSQL pool                                         |
| jose        | access-token verify and dev-token sign                  |
| bcryptjs    | password hash behind `PasswordHasher`                   |
| Pino        | service logs, plus Fastify request logs                 |
| Vitest      | unit tests and in-process Postgres tests                |
| PGlite      | Postgres used by the DAO test, no Docker required       |

## Rules this slice enforces

- `tenant_id` comes from the JWT. Request bodies cannot set it.
- Every user query filters `tenant_id` and `deleted_at is null`.
- Audit columns: `created_at`, `updated_at`, `created_by`, `updated_by`, `deleted_at`, `deleted_by`, `version`.
- Updates put `version` in the `WHERE` clause and increment it.
- Sort fields are a fixed set. Page size max is 100. Search uses parameterized `ILIKE`.
- Permissions are strings such as `users.create`. Roles are not checked in code.
- Passwords are accepted only on create and stored as a hash.
- Domain timestamps come from an injected `Clock`.
- Success: `{ success, data, message, meta: { timestamp, requestId } }`
- Error: `{ success: false, error: { code, message }, meta }`
- Page: `data`, `message`, and `pagination: { page, pageSize, totalItems }`

A child table should declare the foreign-key action on the Drizzle column, for example `references(() => usersTable.id, { onDelete: 'cascade' })`, and the same action in SQL. User has no child table yet.

## Run locally

```bash
cp .env.example .env
docker compose up -d      # port 5432 taken? set DB_PORT and DATABASE_URL in .env
npm install
npm run db:migrate
npm run dev
```

Mint a development token:

```bash
npm run token:dev -- --tenant 11111111-1111-4111-8111-111111111111 --actor 22222222-2222-4222-8222-222222222222
```

```bash
curl -s http://localhost:3000/health
curl -s http://localhost:3000/api/v1/users \
  -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"email":"ada@example.com","name":"Ada","password":"correct-horse"}'
```

`/health` is liveness. `/ready` runs `select 1`. The server does not apply migrations on startup. Run `npm run db:migrate` as a deploy step.

## Shared platform rules

- A use case that changes data runs in a `UnitOfWork`, and records its audit entry and outbox event inside it.
- `audit_log` is append-only; the database rejects updates and deletes. Entries hold identifiers, never secrets or personal data.
- The outbox worker delivers at least once. Handlers must be safe to repeat. Register them in `src/composition-root.ts`.
- Writes that clients may retry accept an `Idempotency-Key` header through `idempotent(...)` in the route. Do not use it where the response holds secrets, because responses are stored.
- Tenant tables use `auditColumns()` and filter with `activeInTenant()`.
- After changing routes, run `npm run openapi:export`, then `npm run api:types` in `parocare-web`.

`npm test` runs the database tests on PGlite. Set `TEST_DATABASE_URL` to also run them on PostgreSQL, including the concurrency cases.

## Add a module

1. Create `src/modules/<name>/domain` with an entity and a repository interface.
2. Put use cases in `application`. Depend on the repository port, `Clock`, and `Logger`.
3. Add a Drizzle table, a DAO, a mapper, and a repository adapter under `infrastructure`.
4. Add Zod Create, Update, and Read schemas, a controller, and routes under `presentation`.
5. Add the next SQL file in `src/database/migrations`. Keep its column names aligned with the Drizzle table.
6. Construct the controller in `src/composition-root.ts` and register the routes from `src/app.ts`.

## Scripts

- `npm run dev` starts the API with `tsx`
- `npm run build` compiles to `dist`
- `npm test` runs unit, HTTP, architecture, and PGlite tests
- `npm run lint` and `npm run typecheck`
- `npm run db:migrate` applies pending SQL files
- `npm run token:dev` signs a local access token

## Next production pieces

Login and refresh tokens, expiry of old idempotency keys and processed outbox events, and the next bounded contexts. The composition root is the place to add those adapters.
