# Step 2 · Staff, roles and permissions

## Staff workflow

Open **Staff** to search by name or email, optionally select an account status, then press **Search**. An invitation starts with one eligible standard role. Open the account to edit its name, resend a pending invitation, change its roles, or manage individual permissions. The login email stays fixed. Caregiver records and employment engagements remain separate.

Staff who can invite but cannot read the directory see **Staff → Invite staff**. The page skips the directory request and hides staff search and results.

Search effective access by module, permission label or permission key. Each inherited permission names the selected roles supplying it. **Additional** indicates a direct grant. The preview combines the proposed roles and eligible direct grants. Removing a role also removes its access unless another selected role or an eligible direct grant supplies it. **Remove direct grant** can clear a redundant or inactive grant while retaining role access. Pressing Enter in search keeps changes unsaved. Use **Save permissions** to apply them. At least one role is required. Another staff member's concurrent edit produces a conflict and reloads current data. A failed save is reported beside the button. A background refresh that fails keeps the loaded account and any unsaved choices on screen, unless access was withdrawn.

### Caregiver sign-in and My schedule

An Owner or Admin selecting **Caregiver** in **Invite staff** can open **Caregivers**. Open the correct profile or create it first. Under **Profile → Sign-in account**, confirm the recipient and choose **Invite to sign in**. The request includes the profile version. If the profile has changed, review the latest email and account before retrying. The agency creates the account and links it to the profile in one transaction. Acceptance sets the password and activates the account. My schedule also requires the caregiver profile to be active.

Staff with invitation authority but no linking authority can send an account-only invitation. For an existing or pending account, an Owner or Admin should open the caregiver profile, choose **Link existing account**, verify the person and email, select the account and confirm. A matching email alone never grants access. A signed-in caregiver can choose **Check again** on My schedule after the office completes the link.

The API returns `canLinkCaregiver` and rechecks eligibility in the linking transaction. The target must be an invited or active account in the same agency with the Caregiver role or an effective self-service permission. Each self-service action still requires its own permission and an active linked profile.

Open caregiver screens check access again every 15 seconds while visible. A denied read replaces cached data, including the details of an open visit. A caregiver's own details stay on screen for at most five minutes after the start of the last successful check, also while offline or when the API fails. Hiding the tab removes them at once, and returning shows them only after a new check succeeds. Until then the page keeps its heading and navigation, says it cannot confirm access, and offers **Try again**. Typed text is kept in memory only and returns with the details. Nothing is stored for offline use.

Logs and stored errors hold codes such as `MAIL_RECIPIENT_REJECTED_550` or `DB_23505`, never the text of an error, because that text can quote addresses, names and query parameters. Request logs keep the request ID, route template, status and client address. An unexpected error keeps its type and the place in the code where it was thrown, and a failed query its SQL with placeholders. API answers carry `Cache-Control: no-store`. Check proxy log settings separately.

## Authorization

The API uses the signed-in account's agency. Staff mutations lock that agency and check its status, the acting account, session revocation and current permissions again before changing data. Caregiver linking takes the same agency lock before the caregiver lock. Scheduling operations that can override credential requirements, timesheet approval or reopening, and every change to agency settings, areas, travel times or billing agreements also recheck authority inside their transactions. These are the writes an Admin loses on becoming a Scheduler. Other operational writes check permissions once, when the request starts. Any code that locks the agency must do so before locking another record. Platform support remains read-only.

| Operation | Required authority |
|---|---|
| Read the directory and account details | `identity.accounts.read` |
| Read grant details | `identity.grants.read` in addition to access to the account |
| Invite or resend | `identity.accounts.invite`. An inviter can load the role choices without directory access |
| Rename | `identity.accounts.update` |
| Deactivate an account or restore a previously activated account | `identity.accounts.deactivate` |
| Reactivate and invite someone who never activated | Both `identity.accounts.deactivate` and `identity.accounts.invite` |
| Save roles and extras | `identity.grants.update`. The editor also needs read access |
| Add an Owner or change an Owner, including resending an invitation | Owner membership and the corresponding action permission |
| Link or unlink a caregiver account | Owner/Admin role permission `caregivers.profiles.linkAccount`, caregiver profile update and account update |
| Invite from a caregiver profile | Owner/Admin linking permission, caregiver profile update and staff invitation |

Owner, Admin, Scheduler and Caregiver remain the only role definitions. An active Owner cannot lose that status if they are the last one. The agency lock serializes competing changes. Invitation audits include the initial roles and extra permissions. Grant changes record the actor, agency, target, request, time and added or removed role and permission identifiers. Caregiver link changes record previous and new account IDs. These events exclude names, email addresses and credentials.

An editor may retain existing assignments. Each new role and each new extra must be delegable independently, even if the permission was already inherited. The approved exception allows office staff to grant the caregiver bundle. Self-service routes still resolve the linked caregiver server-side. Credential overrides, timesheet approval and caregiver linking can only come from the Owner or Admin bundles. Existing direct grants of these protected permissions remain stored and confer no access on their own.

The role catalog returns `assignable`. Account details include `ownerProtected`, `lastActiveOwner` and `reactivationRequiresInvite`. For grant readers, `restrictedExtras` identifies permissions available only through roles. The editor uses `grantableExtras` separately to decide which new direct grants the acting user can add.

Account mutations can return a full detail or a limited acknowledgement. Without directory read access, the response contains the target ID and empty permission lists. An inviter who can read grants can also receive the permissions in their invitation. A replay follows the same rules. Without grant read access, direct and effective permissions stay redacted.

## Sessions and invitations

- The API resolves permissions on every request. Existing sign-ins see role changes on their next request. A promoted user enters a code on their next password sign-in under the existing Step 1 policy.
- The agency app refreshes the profile on focus, when the tab becomes visible, after self-edits and every 30 seconds while visible. It clears cached data when the viewer, tenant, roles or permissions change. Support sessions keep their separate refresh flow.
- An automatic refresh of an existing sign-in must return the same account and tenant. If another tab has changed the signed-in account, the original request stops. A write can retry after token renewal only while the initiating account, tenant and support context still match.
- Deactivation cancels pending codes and queued invitation and reset emails, invalidates issued links and revokes sessions in the same transaction. Reactivating an account with a password requires a new sign-in. A person who never activated returns to invited status and receives a fresh invitation.
- Agency access tokens include the issuing session ID. The API verifies that the session still belongs to that subject and has not been revoked. Pre-upgrade tokens renew via the refresh cookie on the first 401. Operators use their existing separate audience.

## Database

See [migration 0018](ARCHITECTURE.md#staff-integrity-migration-0018) for compatibility checks and rollback, and [UPGRADE_STEP_2.md](../deploy/UPGRADE_STEP_2.md) for the full upgrade procedure. The original Step 2 local upgrade recorded five validated composite foreign keys and retained 615 accounts, 615 role assignments and 18 individual grants. The empty and populated test upgrades ran separately on PostgreSQL 16. The original read-only check after that local upgrade found zero stored extras for the three role-only permissions. Review corrections used only disposable databases.

## Local verification · 30 December 2026

### Initial Step 2 checks before the caregiver workflow and review corrections

| Check | Command | Result |
|---|---|---|
| Backend regression | `npm test -- --maxWorkers=3` with isolated PostgreSQL 16 and PGlite | 650 passed in 33 files. The 20 concurrency cases skipped by PGlite ran on PostgreSQL |
| Frontend regression | `npm test` | 80 workspace and 13 admin tests passed |
| Both workspaces | `npm run typecheck`, `npm run lint`, `npm run build` | Passed, including production builds of all three Next.js apps |
| Browser workflows | `npm run test:e2e` | 39 passed in Chrome, including mobile, invitation, reactivation, demotion and read-only support checks |
| Contract | `npm run openapi:export` and `npm run api:types` | Both outputs matched independent regeneration |

The local development ports were occupied. Playwright used a separate copy with the same application source, ports 4310–4312, a test database and file-based email capture. No deployed-environment validation or live email delivery was attempted.

### Review corrections

The focused agency staff tests passed in all four files (15 tests). They cover invitation-only access, reactivation authority, role catalog retry, focus while selecting roles, caregiver linking guidance, proposed permissions, grant removal and keyboard search. The changed staff and navigation files passed ESLint. Both agency and Playwright TypeScript projects passed type checking.

| Integrated check | Result |
|---|---|
| Backend with PGlite and isolated PostgreSQL 16, `npm test -- --maxWorkers=3` | 677 passed across 36 files. All 24 concurrency tests skipped by PGlite ran on PostgreSQL. |
| Separate PGlite run, `npm test -- --maxWorkers=2` | 402 passed and 24 PostgreSQL-only cases skipped. These overlap the combined run. |
| Web workspace and admin, `npm test` | 118 workspace and 13 admin tests passed. |
| Chrome, `npm run test:e2e -- --timeout=90000` | 43 passed. A separate rerun on the final source passed 21 overlapping cases, including identity, support, reporting, admin and hours and money. |
| Backend and web, `npm run typecheck`, `npm run lint`, `npm run build` | Passed, including all three Next.js production builds. |
| OpenAPI and TypeScript, `npm run openapi:export` and `npm run api:types` | Both regenerated files matched byte for byte. |
| PostgreSQL migration checks | Empty schemas initialized. A populated upgrade retained the complete synthetic rows in users and all five referencing tables, including unlinked caregivers. An incompatible existing row stopped the upgrade. Each composite key rejected a cross-agency change. |

The original operational checks allowed a demoted Admin to approve or reopen a timesheet and override missing credentials after authentication. The same three tests returned 403 on both engines after moving the checks into the transaction. Deterministic PostgreSQL tests reproduced conflicts between staff changes and sign-in or activation, and between code delivery and resend. Staff changes now take `FOR NO KEY UPDATE` on the agency. Login and resend serialize by subject and lock pending deliveries before challenges. A separate test verifies that deactivation invalidates a reset issued during an in-flight delivery.

PostgreSQL used `caregivers_user_uidx` for a live tenant and user lookup on 2,000 synthetic profiles. The lookup including soft-deleted rows required a sequential scan. The account lifecycle leaves the referenced keys intact and needs no additional index. The independent review below repeats this on a larger table.

The first browser run passed 39 cases and exposed two reporting fixtures still using account-only caregiver invitations and one support reconnect failure. Reporting now invites from the profile. Reconnecting and active requests with the same operator, agency and support grant share one identity check. A new two-tab test holds an invitation until the other tab changes agencies and verifies that the original request is never replayed. The full rerun used ports 3420–3422. The support correction was applied to its isolated dev server before the support case, and the fixed-source rerun on 3410–3412 covered the earlier cases again. Both used separate PostgreSQL clusters and file-based test mail.

### Independent verification

A second review traced each original finding through the source again and removed individual fixes in a separate copy to confirm that a test fails without them.

| Check | Result |
|---|---|
| Backend with PGlite | 266 passed. 28 cases that need concurrent PostgreSQL connections were skipped. Another 147 engine-independent tests passed. |
| Backend with isolated PostgreSQL 16, including concurrency | 283 passed, including every case PGlite skipped. The server logged no deadlocks. All 36 files ran, 696 tests passed in total. |
| Migration compatibility and rollback | Passed on PGlite and separately on PostgreSQL 16 with 12,020 rows, which were unchanged. All five references rejected a cross-agency update, and one incompatible caregiver rolled the upgrade back. |
| Web workspace and admin tests | 132 workspace and 13 admin tests passed. |
| Backend and web typecheck, lint and production builds | Passed, including all three Next.js apps. |
| Full Playwright suite | 43 passed in Chrome, run as two halves of 23 and 20 with separate databases, ports and mail folders. |
| OpenAPI and TypeScript regeneration | Both matched byte for byte. The verification changed no API contract. |

The review found and corrected these further problems:

- A credential override and an invoice draft for the same client could deadlock. The draft now locks the agency before the client.
- An incident and a call-off for the same visit could deadlock. The shared agency lock in `database/lock-agency.ts` now also takes `FOR NO KEY UPDATE`.
- An Admin demoted while a request was starting could still change agency settings, areas, travel times and billing agreements. These writes now recheck authority.
- A failed database query wrote its search parameters to the application log.
- A failed background refresh discarded unsaved permission choices, and a failed save showed its message far from the button.

`migrations.test.ts` now covers all five references from 0018. It checks that existing rows are unchanged, that each table rejects a cross-agency update, and that one incompatible row in any of them rolls back the constraints and the ledger entry.

The caregiver index was measured again with 50,000 users and 50,000 profiles in 20 agencies, 10% of them soft-deleted. The live account lookup used `caregivers_user_uidx` and read 3 buffers. A status update ran no foreign-key trigger. Physically deleting one user spent about 10 ms in the single-column caregiver check and 3 ms in the composite check. No application code deletes users or changes their ID or tenant, so another index would add write cost without serving a current query.

### Pre-deployment remediation

An independent audit found no blocking problem but listed eight findings. Seven were corrected, each with a test that fails without the correction:

- **Slow mail server (N4).** The outbox worker held its transaction, and the locked delivery, for as long as the mail server took, so staff changes waited for it. Mail is now prepared and recorded in two short transactions and sent between them, with a 30-second limit. A result counts only if the delivery was not cancelled or taken over meanwhile. When a send fails, its link is removed. A new invitation or reset therefore ends the earlier link when it starts to send.
- **Caregiver details offline (N1).** A failed check left the last details on screen without limit. See [Caregiver sign-in and My schedule](#caregiver-sign-in-and-my-schedule).
- **Notifications offline.** The Notifications page follows the same five-minute rule, through the same code (`useCheckedQuery`). Notices carry names, visit dates and times, and reasons typed by the office, and the follow-up list carries email addresses, so both are hidden whole. The unread count, navigation and **Mark all read** stay. A notice marked read while offline is sent once the connection returns, if the app is still open.
- **Error text in logs and stored errors (N2, N3).** Mail and database errors quoted addresses, names and token hashes, and refused requests logged the text shown to the user. Only codes are logged and stored now.
- **Old queued mail and links (N6, N7).** `deploy.sh` stops the old mail worker and checks the database before the new version may start, and the API itself holds back its worker while stale mail is queued. The check also finds and can end old links that were already emailed.
- **Caching (N8).** No API answer may be stored by a browser or proxy.

One finding was accepted as it is (N5): a request that passed its checks before the account was deactivated can still complete once. The next one is refused.

Known limits: a crash or a lost confirmation can still send an email twice, and only the newest link works. The worker sends one email at a time, so a slow server delays other background work by up to 30 seconds for each.

| Check on the final source | Result |
|---|---|
| Backend with PGlite | 296 passed. 29 cases that need concurrent PostgreSQL connections were skipped. Another 164 engine-independent tests passed. |
| Backend with isolated PostgreSQL 16, including concurrency | 314 passed, including every case PGlite skipped, with no deadlock logged. All 40 files ran, 774 tests passed in total. |
| Web workspace and admin tests | 193 workspace and 13 admin tests passed. |
| Backend and web typecheck, lint and production builds | Passed, including all three Next.js apps. |
| Full Playwright suite | 45 passed in Chrome, in two halves with separate databases, ports and mail folders. |
| Compiled production server with stale mail queued | Answered requests and sent nothing until the review, then started its worker. |
| `deploy.sh` | Dry run with a stand-in for Docker: a failed backup or check stops it before the new version starts. Not run on a server. |
| OpenAPI and TypeScript regeneration | Both matched byte for byte. |

## Files changed by milestone

The review assignments are **Identity** (worker 1), **Caregiver** (worker 2), **Staff** (worker 3) and **Integration** (the coordinator). The coordinator also added the cross-tab test in `e2e/identity.spec.ts`, corrected support reconnect handling in `apps/web/src/lib/api.ts` and `api.test.ts`, and finalized deployment guidance and verification in this document and ARCHITECTURE.md after the Staff handoff. **Prior Step 2** marks unchanged work from before remediation. **Verification** marks files first changed during the independent verification, which also corrected some files listed under other assignments. **Pre-deployment** marks files first changed during the remediation above. The unrelated web lockfile is excluded.

### Database integrity

- [`parocare-backend/src/database/migrations/0018_identity_tenant_integrity.sql`](../parocare-backend/src/database/migrations/0018_identity_tenant_integrity.sql) · Prior Step 2
- [`parocare-backend/src/modules/identity/infrastructure/drizzle-account-repository.ts`](../parocare-backend/src/modules/identity/infrastructure/drizzle-account-repository.ts) · Identity
- [`parocare-backend/src/modules/identity/infrastructure/tables.ts`](../parocare-backend/src/modules/identity/infrastructure/tables.ts) · Prior Step 2

### API, authorization and account lifecycle

- [`parocare-backend/openapi.json`](../parocare-backend/openapi.json) · Caregiver
- [`parocare-backend/src/app.ts`](../parocare-backend/src/app.ts) · Caregiver
- [`parocare-backend/src/composition-root.ts`](../parocare-backend/src/composition-root.ts) · Verification
- [`parocare-backend/src/database/drizzle-outbox.ts`](../parocare-backend/src/database/drizzle-outbox.ts) · Pre-deployment
- [`parocare-backend/src/database/lock-agency.ts`](../parocare-backend/src/database/lock-agency.ts) · Verification
- [`parocare-backend/src/database/upgrade-check.ts`](../parocare-backend/src/database/upgrade-check.ts) · Pre-deployment
- [`parocare-backend/src/modules/agency/agency.module.ts`](../parocare-backend/src/modules/agency/agency.module.ts) · Verification
- [`parocare-backend/src/modules/agency/application/settings-service.ts`](../parocare-backend/src/modules/agency/application/settings-service.ts) · Verification
- [`parocare-backend/src/modules/areas/application/area-service.ts`](../parocare-backend/src/modules/areas/application/area-service.ts) · Verification
- [`parocare-backend/src/modules/areas/areas.module.ts`](../parocare-backend/src/modules/areas/areas.module.ts) · Verification
- [`parocare-backend/src/modules/billing/application/billing-service.ts`](../parocare-backend/src/modules/billing/application/billing-service.ts) · Verification
- [`parocare-backend/src/modules/billing/billing.module.ts`](../parocare-backend/src/modules/billing/billing.module.ts) · Verification
- [`parocare-backend/src/modules/caregivers/application/caregiver-service.ts`](../parocare-backend/src/modules/caregivers/application/caregiver-service.ts) · Caregiver
- [`parocare-backend/src/modules/caregivers/caregivers.module.ts`](../parocare-backend/src/modules/caregivers/caregivers.module.ts) · Prior Step 2
- [`parocare-backend/src/modules/caregivers/presentation/caregiver.routes.ts`](../parocare-backend/src/modules/caregivers/presentation/caregiver.routes.ts) · Caregiver
- [`parocare-backend/src/modules/identity/application/account-service.ts`](../parocare-backend/src/modules/identity/application/account-service.ts) · Identity
- [`parocare-backend/src/modules/identity/application/account-view.ts`](../parocare-backend/src/modules/identity/application/account-view.ts) · Identity
- [`parocare-backend/src/modules/identity/application/auth-service.ts`](../parocare-backend/src/modules/identity/application/auth-service.ts) · Identity
- [`parocare-backend/src/modules/identity/application/login-codes.ts`](../parocare-backend/src/modules/identity/application/login-codes.ts) · Identity
- [`parocare-backend/src/modules/identity/application/one-time-links.ts`](../parocare-backend/src/modules/identity/application/one-time-links.ts) · Identity
- [`parocare-backend/src/modules/identity/application/operator-mail.ts`](../parocare-backend/src/modules/identity/application/operator-mail.ts) · Pre-deployment
- [`parocare-backend/src/modules/identity/application/provisioning-service.ts`](../parocare-backend/src/modules/identity/application/provisioning-service.ts) · Identity
- [`parocare-backend/src/modules/identity/application/session-issuer.ts`](../parocare-backend/src/modules/identity/application/session-issuer.ts) · Prior Step 2
- [`parocare-backend/src/modules/identity/domain/account.ts`](../parocare-backend/src/modules/identity/domain/account.ts) · Identity
- [`parocare-backend/src/modules/identity/domain/repositories.ts`](../parocare-backend/src/modules/identity/domain/repositories.ts) · Identity
- [`parocare-backend/src/modules/identity/domain/roles.ts`](../parocare-backend/src/modules/identity/domain/roles.ts) · Prior Step 2
- [`parocare-backend/src/modules/identity/identity.module.ts`](../parocare-backend/src/modules/identity/identity.module.ts) · Prior Step 2
- [`parocare-backend/src/modules/identity/infrastructure/drizzle-repositories.ts`](../parocare-backend/src/modules/identity/infrastructure/drizzle-repositories.ts) · Identity
- [`parocare-backend/src/modules/identity/presentation/account.routes.ts`](../parocare-backend/src/modules/identity/presentation/account.routes.ts) · Identity
- [`parocare-backend/src/modules/identity/presentation/schemas.ts`](../parocare-backend/src/modules/identity/presentation/schemas.ts) · Identity
- [`parocare-backend/src/modules/notifications/application/delivery-sender.ts`](../parocare-backend/src/modules/notifications/application/delivery-sender.ts) · Pre-deployment
- [`parocare-backend/src/modules/notifications/application/dispatcher.ts`](../parocare-backend/src/modules/notifications/application/dispatcher.ts) · Identity
- [`parocare-backend/src/modules/notifications/domain/delivery.ts`](../parocare-backend/src/modules/notifications/domain/delivery.ts) · Pre-deployment
- [`parocare-backend/src/modules/notifications/domain/repositories.ts`](../parocare-backend/src/modules/notifications/domain/repositories.ts) · Identity
- [`parocare-backend/src/modules/notifications/infrastructure/drizzle-repositories.ts`](../parocare-backend/src/modules/notifications/infrastructure/drizzle-repositories.ts) · Identity
- [`parocare-backend/src/modules/notifications/notifications.module.ts`](../parocare-backend/src/modules/notifications/notifications.module.ts) · Pre-deployment
- [`parocare-backend/src/modules/operations.ts`](../parocare-backend/src/modules/operations.ts) · Integration
- [`parocare-backend/src/modules/platform/application/demo-request-service.ts`](../parocare-backend/src/modules/platform/application/demo-request-service.ts) · Pre-deployment
- [`parocare-backend/src/modules/scheduling/application/scheduling-service.ts`](../parocare-backend/src/modules/scheduling/application/scheduling-service.ts) · Integration
- [`parocare-backend/src/modules/scheduling/scheduling.module.ts`](../parocare-backend/src/modules/scheduling/scheduling.module.ts) · Integration
- [`parocare-backend/src/modules/timesheets/application/timesheet-service.ts`](../parocare-backend/src/modules/timesheets/application/timesheet-service.ts) · Integration
- [`parocare-backend/src/modules/timesheets/timesheets.module.ts`](../parocare-backend/src/modules/timesheets/timesheets.module.ts) · Integration
- [`parocare-backend/src/modules/verification/application/visit-work-service.ts`](../parocare-backend/src/modules/verification/application/visit-work-service.ts) · Prior Step 2
- [`parocare-backend/src/outbox-gate.ts`](../parocare-backend/src/outbox-gate.ts) · Pre-deployment
- [`parocare-backend/src/scripts/seed-demo.ts`](../parocare-backend/src/scripts/seed-demo.ts) · Caregiver
- [`parocare-backend/src/scripts/upgrade-check.ts`](../parocare-backend/src/scripts/upgrade-check.ts) · Pre-deployment
- [`parocare-backend/src/server.ts`](../parocare-backend/src/server.ts) · Pre-deployment
- [`parocare-backend/src/shared/application/ports.ts`](../parocare-backend/src/shared/application/ports.ts) · Integration
- [`parocare-backend/src/shared/application/records.ts`](../parocare-backend/src/shared/application/records.ts) · Caregiver
- [`parocare-backend/src/shared/auth/jwt-token.ts`](../parocare-backend/src/shared/auth/jwt-token.ts) · Prior Step 2
- [`parocare-backend/src/shared/auth/permissions.ts`](../parocare-backend/src/shared/auth/permissions.ts) · Prior Step 2
- [`parocare-backend/src/shared/http/actor.ts`](../parocare-backend/src/shared/http/actor.ts) · Prior Step 2
- [`parocare-backend/src/shared/logging/error-code.ts`](../parocare-backend/src/shared/logging/error-code.ts) · Pre-deployment
- [`parocare-backend/src/shared/logging/error-serializer.ts`](../parocare-backend/src/shared/logging/error-serializer.ts) · Verification
- [`parocare-backend/src/shared/logging/pino-logger.ts`](../parocare-backend/src/shared/logging/pino-logger.ts) · Pre-deployment
- [`parocare-backend/src/shared/mail/dev-mailers.ts`](../parocare-backend/src/shared/mail/dev-mailers.ts) · Pre-deployment
- [`parocare-backend/src/shared/mail/mailer.ts`](../parocare-backend/src/shared/mail/mailer.ts) · Pre-deployment
- [`parocare-backend/src/shared/mail/smtp-mailer.ts`](../parocare-backend/src/shared/mail/smtp-mailer.ts) · Pre-deployment
- [`parocare-backend/src/shared/notifications/ports.ts`](../parocare-backend/src/shared/notifications/ports.ts) · Identity
- [`parocare-backend/src/shared/outbox/outbox-worker.ts`](../parocare-backend/src/shared/outbox/outbox-worker.ts) · Pre-deployment
- [`parocare-backend/src/shared/outbox/outbox.ts`](../parocare-backend/src/shared/outbox/outbox.ts) · Pre-deployment

### Agency and admin interfaces and shared types

- [`parocare-web/apps/admin/src/lib/api.ts`](../parocare-web/apps/admin/src/lib/api.ts) · Identity
- [`parocare-web/apps/web/src/features/caregivers/profiles/account-panel.tsx`](../parocare-web/apps/web/src/features/caregivers/profiles/account-panel.tsx) · Caregiver
- [`parocare-web/apps/web/src/features/caregivers/profiles/availability-tab.tsx`](../parocare-web/apps/web/src/features/caregivers/profiles/availability-tab.tsx) · Caregiver
- [`parocare-web/apps/web/src/features/caregivers/profiles/caregiver-detail.tsx`](../parocare-web/apps/web/src/features/caregivers/profiles/caregiver-detail.tsx) · Prior Step 2
- [`parocare-web/apps/web/src/features/identity/accounts/api/accounts.ts`](../parocare-web/apps/web/src/features/identity/accounts/api/accounts.ts) · Staff
- [`parocare-web/apps/web/src/features/identity/accounts/components/invite-dialog.tsx`](../parocare-web/apps/web/src/features/identity/accounts/components/invite-dialog.tsx) · Staff
- [`parocare-web/apps/web/src/features/identity/accounts/components/staff-detail.tsx`](../parocare-web/apps/web/src/features/identity/accounts/components/staff-detail.tsx) · Staff
- [`parocare-web/apps/web/src/features/identity/accounts/components/staff-list.tsx`](../parocare-web/apps/web/src/features/identity/accounts/components/staff-list.tsx) · Staff
- [`parocare-web/apps/web/src/features/identity/grants/grants-editor.tsx`](../parocare-web/apps/web/src/features/identity/grants/grants-editor.tsx) · Staff
- [`parocare-web/apps/web/src/features/me/my-offers.tsx`](../parocare-web/apps/web/src/features/me/my-offers.tsx) · Caregiver
- [`parocare-web/apps/web/src/features/me/my-schedule.tsx`](../parocare-web/apps/web/src/features/me/my-schedule.tsx) · Caregiver
- [`parocare-web/apps/web/src/features/me/my-time-off.tsx`](../parocare-web/apps/web/src/features/me/my-time-off.tsx) · Caregiver
- [`parocare-web/apps/web/src/features/me/my-visit.tsx`](../parocare-web/apps/web/src/features/me/my-visit.tsx) · Caregiver
- [`parocare-web/apps/web/src/features/notifications/inbox/api.ts`](../parocare-web/apps/web/src/features/notifications/inbox/api.ts) · Pre-deployment
- [`parocare-web/apps/web/src/features/notifications/inbox/follow-ups.tsx`](../parocare-web/apps/web/src/features/notifications/inbox/follow-ups.tsx) · Pre-deployment
- [`parocare-web/apps/web/src/features/notifications/inbox/notifications-page.tsx`](../parocare-web/apps/web/src/features/notifications/inbox/notifications-page.tsx) · Pre-deployment
- [`parocare-web/apps/web/src/features/records/access.ts`](../parocare-web/apps/web/src/features/records/access.ts) · Caregiver
- [`parocare-web/apps/web/src/features/records/api.ts`](../parocare-web/apps/web/src/features/records/api.ts) · Caregiver
- [`parocare-web/apps/web/src/features/records/download.ts`](../parocare-web/apps/web/src/features/records/download.ts) · Identity
- [`parocare-web/apps/web/src/features/records/draft.ts`](../parocare-web/apps/web/src/features/records/draft.ts) · Pre-deployment
- [`parocare-web/apps/web/src/features/records/form-dialog.tsx`](../parocare-web/apps/web/src/features/records/form-dialog.tsx) · Pre-deployment
- [`parocare-web/apps/web/src/features/records/freshness.ts`](../parocare-web/apps/web/src/features/records/freshness.ts) · Pre-deployment
- [`parocare-web/apps/web/src/features/records/query-state.tsx`](../parocare-web/apps/web/src/features/records/query-state.tsx) · Caregiver
- [`parocare-web/apps/web/src/features/support/support-access-provider.tsx`](../parocare-web/apps/web/src/features/support/support-access-provider.tsx) · Identity
- [`parocare-web/apps/web/src/lib/api.ts`](../parocare-web/apps/web/src/lib/api.ts) · Identity
- [`parocare-web/apps/web/src/shell/nav.ts`](../parocare-web/apps/web/src/shell/nav.ts) · Staff
- [`parocare-web/apps/web/src/shell/providers.tsx`](../parocare-web/apps/web/src/shell/providers.tsx) · Prior Step 2
- [`parocare-web/apps/web/src/shell/shell.tsx`](../parocare-web/apps/web/src/shell/shell.tsx) · Staff
- [`parocare-web/packages/api/src/client.ts`](../parocare-web/packages/api/src/client.ts) · Identity
- [`parocare-web/packages/api/src/generated/schema.ts`](../parocare-web/packages/api/src/generated/schema.ts) · Caregiver
- [`parocare-web/packages/auth/src/auth-client.ts`](../parocare-web/packages/auth/src/auth-client.ts) · Identity
- [`parocare-web/packages/auth/src/session-store.ts`](../parocare-web/packages/auth/src/session-store.ts) · Prior Step 2
- [`parocare-web/packages/permissions/src/catalog.ts`](../parocare-web/packages/permissions/src/catalog.ts) · Prior Step 2

### Deployment

- [`deploy/docker-compose.yml`](../deploy/docker-compose.yml) · Pre-deployment
- [`deploy/scripts/deploy.sh`](../deploy/scripts/deploy.sh) · Pre-deployment
- [`deploy/scripts/restore.sh`](../deploy/scripts/restore.sh) · Pre-deployment

### Automated tests

- [`parocare-backend/tests/cache-headers.integration.test.ts`](../parocare-backend/tests/cache-headers.integration.test.ts) · Pre-deployment
- [`parocare-backend/tests/demo-request-service.test.ts`](../parocare-backend/tests/demo-request-service.test.ts) · Pre-deployment
- [`parocare-backend/tests/error-privacy.integration.test.ts`](../parocare-backend/tests/error-privacy.integration.test.ts) · Pre-deployment
- [`parocare-backend/tests/fakes.ts`](../parocare-backend/tests/fakes.ts) · Pre-deployment
- [`parocare-backend/tests/harness.ts`](../parocare-backend/tests/harness.ts) · Verification
- [`parocare-backend/tests/hours-money.integration.test.ts`](../parocare-backend/tests/hours-money.integration.test.ts) · Caregiver
- [`parocare-backend/tests/identity-locks.integration.test.ts`](../parocare-backend/tests/identity-locks.integration.test.ts) · Identity
- [`parocare-backend/tests/identity.integration.test.ts`](../parocare-backend/tests/identity.integration.test.ts) · Identity
- [`parocare-backend/tests/matching.integration.test.ts`](../parocare-backend/tests/matching.integration.test.ts) · Caregiver
- [`parocare-backend/tests/migrations.test.ts`](../parocare-backend/tests/migrations.test.ts) · Staff
- [`parocare-backend/tests/notifications.integration.test.ts`](../parocare-backend/tests/notifications.integration.test.ts) · Identity
- [`parocare-backend/tests/operations.integration.test.ts`](../parocare-backend/tests/operations.integration.test.ts) · Caregiver
- [`parocare-backend/tests/operator-login.integration.test.ts`](../parocare-backend/tests/operator-login.integration.test.ts) · Pre-deployment
- [`parocare-backend/tests/permissions.test.ts`](../parocare-backend/tests/permissions.test.ts) · Prior Step 2
- [`parocare-backend/tests/platform-agencies.integration.test.ts`](../parocare-backend/tests/platform-agencies.integration.test.ts) · Verification
- [`parocare-backend/tests/request-logging.test.ts`](../parocare-backend/tests/request-logging.test.ts) · Caregiver
- [`parocare-backend/tests/sensitive-authorization.integration.test.ts`](../parocare-backend/tests/sensitive-authorization.integration.test.ts) · Integration
- [`parocare-backend/tests/slow-mail.integration.test.ts`](../parocare-backend/tests/slow-mail.integration.test.ts) · Pre-deployment
- [`parocare-backend/tests/upgrade-check.integration.test.ts`](../parocare-backend/tests/upgrade-check.integration.test.ts) · Pre-deployment
- [`parocare-backend/tests/verification.integration.test.ts`](../parocare-backend/tests/verification.integration.test.ts) · Caregiver
- [`parocare-web/apps/web/src/features/caregivers/profiles/account-panel.test.tsx`](../parocare-web/apps/web/src/features/caregivers/profiles/account-panel.test.tsx) · Caregiver
- [`parocare-web/apps/web/src/features/identity/accounts/components/invite-dialog.test.tsx`](../parocare-web/apps/web/src/features/identity/accounts/components/invite-dialog.test.tsx) · Staff
- [`parocare-web/apps/web/src/features/identity/accounts/components/staff-access.test.tsx`](../parocare-web/apps/web/src/features/identity/accounts/components/staff-access.test.tsx) · Staff
- [`parocare-web/apps/web/src/features/identity/grants/grants-editor.test.tsx`](../parocare-web/apps/web/src/features/identity/grants/grants-editor.test.tsx) · Staff
- [`parocare-web/apps/web/src/features/me/access-freshness.test.tsx`](../parocare-web/apps/web/src/features/me/access-freshness.test.tsx) · Pre-deployment
- [`parocare-web/apps/web/src/features/me/access-revocation.test.tsx`](../parocare-web/apps/web/src/features/me/access-revocation.test.tsx) · Caregiver
- [`parocare-web/apps/web/src/features/me/my-schedule.test.tsx`](../parocare-web/apps/web/src/features/me/my-schedule.test.tsx) · Caregiver
- [`parocare-web/apps/web/src/features/notifications/inbox/notifications-page.test.tsx`](../parocare-web/apps/web/src/features/notifications/inbox/notifications-page.test.tsx) · Pre-deployment
- [`parocare-web/apps/web/src/lib/api.test.ts`](../parocare-web/apps/web/src/lib/api.test.ts) · Identity
- [`parocare-web/e2e/identity.spec.ts`](../parocare-web/e2e/identity.spec.ts) · Staff
- [`parocare-web/e2e/notifications.spec.ts`](../parocare-web/e2e/notifications.spec.ts) · Pre-deployment
- [`parocare-web/e2e/operations.spec.ts`](../parocare-web/e2e/operations.spec.ts) · Caregiver
- [`parocare-web/e2e/reporting.spec.ts`](../parocare-web/e2e/reporting.spec.ts) · Integration
- [`parocare-web/packages/api/src/__tests__/client.test.ts`](../parocare-web/packages/api/src/__tests__/client.test.ts) · Identity
- [`parocare-web/packages/auth/src/auth-client.test.ts`](../parocare-web/packages/auth/src/auth-client.test.ts) · Identity

### Documentation

- [`deploy/README.md`](../deploy/README.md) · Pre-deployment
- [`deploy/UPGRADE_STEP_2.md`](../deploy/UPGRADE_STEP_2.md) · Pre-deployment
- [`documentation/ARCHITECTURE.md`](../documentation/ARCHITECTURE.md) · Staff
- [`documentation/HANDOVER.md`](../documentation/HANDOVER.md) · Staff
- [`documentation/STEP_2.md`](../documentation/STEP_2.md) · Staff
