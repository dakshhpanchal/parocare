# Architecture

Technical design. The sections up to Web describe subphases 0–2; Operations covers subphases 4–9. Planned work is in [PHASE_1_PLAN.md](./PHASE_1_PLAN.md).

## Overview

```text
parocare-web                          parocare-backend
  apps/web    (agency, :3001) ──┐
  apps/admin  (platform, :3002) ┼── HTTPS ──▶ Fastify API (:3000) ──▶ PostgreSQL
  packages/{ui,api,auth,        │                     │
            permissions}  ──────┘                     └─ outbox worker ──▶ mailer
```

The two halves share no runtime code. They agree through the HTTP envelope, the permission strings and types generated from `openapi.json`.

## Backend

Fastify, Zod, Drizzle, PostgreSQL.

```text
route → application service → repository interface
                                      ▲
                          Drizzle repository → database
```

`domain`, `application`, `infrastructure` and `presentation` layers per module, enforced by `tests/architecture.test.ts`.

### Shared platform

| Concern | Design |
|---|---|
| Transactions | `UnitOfWork.run` makes repositories, audit and outbox join one transaction. A nested run is a savepoint |
| Audit | `audit_log`; database triggers reject update, delete and truncate. Identifiers, counts and an agency's own configuration (area names, prefixes, drive times, settings), never personal data |
| Events | Written to `outbox_events` with the change. A worker claims them with `SKIP LOCKED`, retries with backoff and marks permanent failures. At least once, so handlers must tolerate repeats. Mail is sent with no transaction open and a 30-second limit: its event is hidden for two minutes meanwhile, and the result counts only if nobody cancelled the delivery or took it over |
| Idempotency | Optional `Idempotency-Key` header on writes. Key and work commit together; a repeat replays the response; reuse for a different request is rejected |
| Concurrency | Integer `version` on records; stale updates return 409 |
| Tenancy | `tenant_id` comes from the signed-in account; `activeInTenant()` starts tenant queries |

### Identity

| Item | Design |
|---|---|
| Access token | JWT, 15 minutes, identifies the account and audience (`agency` or `platform`). Agency tokens also identify the issuing session for revocation checks |
| Per request | Account status, agency status and permissions are read from the database |
| Refresh token | Random value in an `httpOnly`, `SameSite=Strict` cookie; only its hash is stored. Rotated on use; 14 idle days. Reuse after 10 seconds revokes the whole sign-in |
| Cookie routes | Refuse origins other than the apps |
| Links | Invitation 7 days, reset 1 hour, single use, hashed, created when the mail is sent; token in the URL fragment |
| Passwords | bcrypt, 12 characters minimum, 72 bytes maximum |
| Wrong passwords | Counted per account and per operator in `login_attempts`. Five in a row lock sign-in for 15 minutes; the answer stays the same as for a wrong password. A completed sign-in sets the count to zero. A lock ends waiting sign-ins, is audited with its end (`identity.login.locked`, `identity.login.unlocked`, the second from a delayed outbox event) and tells the person |
| Second step | Owners, Admins and every operator confirm the password with a 6-digit emailed code, within 10 minutes of the password and 5 tries; a resend extends neither. After 10 wrong codes in 15 minutes no new code is issued. A password change ends waiting sign-ins. An operator session starts only from that step |
| Browser headers | Both apps send a content security policy with a new nonce per page (`proxy.ts`) and fixed headers (`next.config.ts`); the HTTPS server sends HSTS |
| Operators | Separate table and audience; only `/api/platform/v1` |

Deployment constraint: the apps and API must be on the same site, or the cookie is not sent.

### Roles

Defined in `modules/identity/domain/roles.ts`. Effective permissions combine all assigned roles with permitted extras. Credential overrides, no longer requiring a credential of every caregiver, timesheet approval and linking a caregiver account require Owner or Admin membership. The API excludes those actions from extras, including old stored grants. There are no deny lists.

| Role | Holds |
|---|---|
| Owner | All office permissions |
| Admin | Same as Owner, but cannot change an Owner |
| Scheduler | Clients, caregivers, scheduling, coverage, verification, incidents, reports, notifications; view and submit timesheets; invoice drafts; view billing agreements and agency settings |
| Caregiver | `selfService.*` (own records only) and notifications |

Rules: nobody grants a permission they lack (except caregiver-role permissions, so office staff can set up caregivers); only an Owner adds or changes an Owner; one active Owner always remains, checked under an agency lock.

### Data model

| Table | Holds |
|---|---|
| `agencies` | Tenant name and status |
| `users`, `user_roles`, `user_permissions` | Accounts and their grants; email unique across agencies |
| `one_time_tokens` | Invitation and reset hashes |
| `sessions` | Refresh token hashes, grouped by sign-in |
| `login_attempts` | Wrong passwords in a row and the end of a lock |
| `platform_operators` | Parocare staff |
| `login_codes`, `operator_login_codes` | Sign-ins waiting for their code; only hashes are stored |
| `audit_log`, `outbox_events`, `idempotency_keys` | Platform tables. Records about operators' own sign-in use the tenant id `00000000-0000-0000-0000-000000000000` |

### API

All routes and shapes are in [`openapi.json`](../parocare-backend/openapi.json).

| Group | Routes |
|---|---|
| Health | `/health`, `/ready` |
| Sign-in | `/api/v1/auth/{login,refresh,logout}`, `/api/v1/auth/login/code` and `/resend`, `/api/v1/auth/invitations/{preview,accept}`, `/api/v1/auth/password/{forgot,reset}`, `/api/v1/me` |
| Staff | `/api/v1/identity/roles`, `/api/v1/identity/accounts` and `/{id}`, `/{id}/{grants,deactivate,reactivate,invitation}` |
| Platform | `/api/platform/v1/auth/{login,refresh,logout}`, `/api/platform/v1/auth/login/code` and `/resend`, `/api/platform/v1/me` |

Envelope: `{ success, data, message, meta }`, with `pagination` on lists, or `{ success: false, error: { code, message }, meta }`.

## Web

Next.js App Router, React 19, Tailwind 4, TanStack Query, Zustand, React Hook Form and Zod.

| Package | Role |
|---|---|
| `ui` | Design tokens and shared components |
| `api` | Fetch client: typed errors, pagination, one retry after renewing an expired token; generated types |
| `auth` | In-memory session store and auth client; refreshes are shared across calls and tabs |
| `permissions` | Permission catalog, `useCan`, `<Can>`; platform catalog for the admin app only |

Agency app pages: `/login`, `/accept-invite`, `/forgot-password`, `/reset-password`, `/`, `/staff`, `/staff/[id]`. The API enforces every rule. See [staff access](STEP_2.md) for grant eligibility, lifecycle and session handling.

## CI

`.github/workflows/ci.yml`: backend (with PostgreSQL), web (including stale-type check), then end-to-end tests.

## Operations

| Concern | Design |
|---|---|
| Time | Visits hold the agency's wall clock: a date and minutes after midnight, past 1440 for overnight. Zone rules come from the bundled `moment-timezone` data in `shared/time/zoned.ts`. Never use Node's `Intl` for this: its data still has BC returning to standard time after November 2026. Keep that package current. The API sends clock times as ready-made text |
| Double booking | Three layers: the caregiver row is locked, the eligibility policy checks overlaps, and an exclusion constraint (`btree_gist`) refuses it in the database. The migration role must be allowed to create that extension |
| Lock order | Agency, client, area, address, series, visit, caregiver, offer. Several visits are locked at once in the order of their ids (`lockAll`), and of a split series the first part first. If PostgreSQL still ends a transaction for a deadlock, it becomes `BusyError`; scheduling runs such work again (`retryWhenBusy`). Saving an address or a caregiver holds its area (`hold`, shared), so an area cannot be removed while something is being placed in it |
| Travel pay | Follows today's areas and drive times while a period is open. Submitting stores the drives (`timesheet_periods.travel_by_visit`, null minutes for an unknown one) and what normal travel was, approval copies the totals, and reopening goes back to today's. New invoice drafts use the same stored values (`submittedTravel`). An approved period is billable for travel only when `travel_check` is `matched` or `verified` |
| Before each API start | `migrate-cli.ts` applies pending migrations, then runs `settle_timesheet_travel()` (migration 0020) in one transaction. It handles pay periods an older version submitted or approved, also after a rollback, and never replaces stored travel. The API does not start when it fails |
| Writing visits | Only `VisitEditor` changes a visit, so rules, notices and offer withdrawal always apply |
| Assignment | `SchedulingService` commits; `CoverageService` proposes. Only an accepted offer, rechecked at confirmation, assigns a contractor. Coverage answers who called off through `CallOffLookup`, and the shared eligibility policy blocks them |
| Timers | Offer deadlines and series top-ups are outbox events with a future time |
| Own records | `/api/v1/me/...` takes no caregiver id; it comes from the account linked to the caregiver |
| Evidence | `clock_events` is append-only, keeps what was scheduled, and has no location columns |

Wiring for these modules is in `src/modules/operations.ts`.

### Staff integrity migration 0018

Before upgrade, verify that each non-null user reference in `user_roles`, `user_permissions`, `one_time_tokens`, `login_codes` and `caregivers` matches a user by both tenant and ID. For each table, substitute its name for `user_roles` below. Stop on a nonzero count and investigate ownership before retrying.

```sql
SELECT count(*) AS incompatible
FROM user_roles r LEFT JOIN users u ON (u.tenant_id, u.id) = (r.tenant_id, r.user_id)
WHERE r.user_id IS NOT NULL AND u.id IS NULL;
```

Run the normal migrator in a low-traffic window. PostgreSQL builds a unique index and locks tables while validating the five new foreign keys. The migration does not rewrite accounts or grants. Failure rolls back the entire migration including its ledger entry. On an application rollback, leave the additive constraints in place. If a constraint ever needs revision, use a reviewed forward migration and a verified backup. Keep applied SQL and migration history intact.

The caregiver module maps `user_id` as a nullable UUID. SQL owns both references to the identity module's `users` table so the caregiver ORM can stay independent of identity persistence. Migration 0006 references the user ID and 0018 also enforces the pair `(tenant_id, user_id)`. Neither caregiver reference cascades deletes. An unlinked profile can have a null user ID.

The partial unique index `caregivers_user_uidx` from 0006 covers live links by globally unique user ID. A lookup by tenant and user with `deleted_at IS NULL` can use it and check the tenant on at most one row. A foreign-key check on physical user deletion or a user key change would also need to consider soft-deleted caregivers, so the partial index cannot cover that check. Account deactivation changes status and leaves both keys intact. The current workflows do not justify a second index. Revisit a full index in a forward migration if physical deletion or key changes become routine.

### Deploying the Step 2 invitation and reset changes

Follow [UPGRADE_STEP_2.md](../deploy/UPGRADE_STEP_2.md). Deploy the API and the web apps together: old caregiver invitation forms omit the required profile version and must be reloaded.

The cancellation rules take effect during deactivation and password reset. They cannot retroactively cancel mail queued, or links already emailed, by an older version. `src/database/upgrade-check.ts` finds both, together with rows migration 0018 would refuse, and prints counts only. Two places use it:

- `deploy/scripts/deploy.sh` stops the old API and its mail worker, backs up, and runs the check before the new version may migrate or start.
- `src/server.ts` starts the outbox worker only once no stale delivery is queued, however the API was started. Until then the API answers requests, and it looks again every minute.

A deactivation ends both invitations and resets. A password reset ends only earlier resets. This version cancels both in the same transaction as the audit entry, so in normal running the check finds nothing.
