# Parocare Phase 1 technical handover — 15 December 2026

This handover summarizes the implementation currently present in the repository. It does not establish deployment, manual acceptance, or pilot readiness. Earlier project notes remain in [history](./history/HANDOVER-2026-11-30.md). `SUBPHASE_15_IMPLEMENTATION_BRIEF.txt` is a historical pre-implementation snapshot; use current source for present behavior.

## Staff, roles and permissions · 30 December 2026

[Step 2](STEP_2.md) extends the existing staff and permissions implementation on `fixes`. Follow [UPGRADE_STEP_2.md](../deploy/UPGRADE_STEP_2.md) to upgrade another server; it stops for a review if old invitations or resets are still queued, and covers old logs. See also the [0018 checks and rollback guidance](ARCHITECTURE.md#staff-integrity-migration-0018). Deploy the API and agency web changes together. Existing agency access tokens without a session ID require renewal through the existing refresh cookie. No operator, login-code or lockout policy changes are required.

Clients sending caregiver invitations must submit the reviewed profile version. Reload older portal tabs before sending. If a staff invitation was already accepted without a caregiver link, an Owner or Admin can link that existing account from the caregiver profile. Verify the intended person and email first. See [Caregiver sign-in and My schedule](STEP_2.md#caregiver-sign-in-and-my-schedule).

## Review steps 8 to 12 · 1 January 2027

Steps 8 to 12 of Meri's review, FD-7 and the employee location check. Merged into the fork's main as PR #2 (`c4ab2a3`) on top of PR #1 (steps 1–7), and deployed to the Azure VM the same day. What changed: [STEP_8_12.md](STEP_8_12.md). Decisions: [DECISIONS.md](DECISIONS.md#review-remediation-decisions--1-january-2027). Status per step: [REMEDIATION_ROADMAP.md](REMEDIATION_ROADMAP.md).

### What was built

- **Step 8, caregiver app:**
  - notices write visits as "Mon 2 Feb, 9:00 AM–11:00 AM", and emails never name the client;
  - visits inside approved time off are marked;
  - offers can't be answered twice;
  - sign-out goes straight to sign-in;
  - phone form fields fit the screen.
- **Step 9, verification, timesheets and billing:**
  - early clock-ins are flagged;
  - the office can correct the clock-in, and "not worked" is allowed after one;
  - leaving early asks for an optional reason;
  - the Visits page has search, filters and bulk accept;
  - timesheets show an overtime estimate and have a payroll CSV;
  - agreements round up, to the nearest step, or down, and rates change from a date, never in place (the first rate of an agreement without one may be set in place);
  - invoice drafts list what was left out and why.
- **Step 10, incidents and reports:**
  - incidents have a type, when it happened, when the office found out and a visit link;
  - the incident list has search and filters, and resolving needs an owner;
  - the dashboard shows pending offers and the cover you own;
  - reports have a period picker, plain words and CSVs that match the screen.
- **Step 11, admin portal:**
  - support sessions notify the owner in the app and by email, one at a time per operator, with a reason of at least 20 characters;
  - every page opened during a session is recorded;
  - agencies are created with a province and timezone, and duplicate names are refused;
  - the agency page shows the owner and the number of users.
- **Step 12, whole application:**
  - an owner/admin audit log (`agency.audit.read`);
  - one date and time format on every screen (`packages/ui/src/dates.ts`): "2 Feb 2026", "Mon 2 Feb", "9:00 AM". Time inputs still take "09:00";
  - search on billing agreements, invoice drafts and the coverage queue;
  - demo clients in Richmond and North Vancouver.
- **FD-7:** employees can be offered visits as well as assigned. Contractors are offered only.
- **FD-6:** this was Meri's label for a finding. The skill check was already fixed, and the "Not eligible" list on the cover page is now closed until opened.
- **Employee location check (founder §6.3):**
  - OFF by default, with a radius setting (50–2000 m);
  - employees only, and the caregiver is told why;
  - an outside or missing location goes to review;
  - a contractor's position is never kept.

### Bugs found and fixed on the way

- The visit review dialog filled its times before the clock records loaded, so a correctly clocked time could show as "Corrected". It now waits.
- The dashboard's pending-offer count failed on PostgreSQL (a date compared as text).
- The first rate of a new agreement could not be set.
- `does not let time off and an assignment pass each other` failed on main's CI too. The app was right: a visit saved first makes the approval refuse and ask again. The test did not allow for that, and now does.

### Database and deploy

- **Migrations 0029 to 0033:** notification email copy, agreement rounding, incident type and times, agency province, and the location check. They only add columns with defaults.
- **New settings fields:** `locationCheck` and `locationRadiusMeters` on agency settings. Both have defaults.
- **Azure VM:** deployed with `deploy/scripts/deploy.sh`, which backs up first; the dump is in `deploy/backups`. All four addresses answered 200 afterwards.
- **Daily backup:** a cron job now runs `backup.sh` at 03:15 UTC and keeps 14 days (log `/var/log/parocare-backup.log`). Backups are not yet copied off the server.

### Checks

- CI on the merged commit: backend on PGlite and PostgreSQL, web, admin and the Playwright suite all pass.
- Locally (PGlite only, Docker off): backend 813 passed, web 308, admin 13; typecheck and lint clean.
- Heavy local commands were run one at a time under a memory limit, because two sessions on this laptop had run it out of memory.

### Waiting for someone else

| Who | What |
|---|---|
| Meri | The sample import file, for test 10.9 |
| Meri | What the availability scenarios in 5.12 are |
| Founder | Whether lifting and other special skills need a licence. Meanwhile a skill needs no credential |
| Founder | Approval of the Central India server before real Canadian client data goes on it |
| Founder | Whether to collect contractors' location at all (OFF until decided) |
| Founder | Certificate file uploads: storage, types and sizes, retention, who may open them |
| Founder | Whether an uncovered visit escalates after a set time, and after how long |
| Founder | Whether support sessions are recorded, and approval to remove the test agencies |
| Founder | The full acceptance run |
| Accountant | GST/PST on home care. Meanwhile it stays a per-agreement rate |
| Product owner | Whether backups should be copied off the server (needs an Azure storage account) |

### Next session

- Nothing is half-done. The fork's main and the VM are on `c4ab2a3`.
- CI (`.github/workflows/ci.yml`) runs once per pull request and on pushes to main, and skips changes that touch only `documentation/` or `.md` files. A newer push cancels the run it replaces. Push to a branch without a PR and nothing runs; use **Run workflow** in GitHub Actions if you want it.
- The fork's `deploy/` and `images.yml` differ from upstream `vedantsinggh/parocare`. Steps 1–12 are not upstream yet; ask before opening an upstream PR.
- Untracked files in the repo root (the review PDF, the founder PDF, the video and the prototype zip) are reference material. Don't commit them.

## Current status

Subphases 0–15 are implemented locally. Subphase 16 hardening and pilot readiness remain outstanding, so Phase 1 is not complete. Automated checks and implementation status do not replace manual acceptance or deployed-environment validation.

## Product scope and architecture

Phase 1 serves private-pay BC home-care agencies. The backend uses Fastify, TypeScript and PostgreSQL with Drizzle, organized into domain, application, infrastructure and presentation layers. The web workspace contains two Next.js applications:

- `parocare-web/apps/web` serves agency and caregiver workflows.
- `parocare-web/apps/admin` serves platform operators.

Shared packages provide API, authentication, permissions and UI components. Agency and platform authentication remain separate. Tenant identity and authorization are enforced by the backend; frontend permission checks shape navigation and available controls.

Earlier capabilities cover identity and permissions; agency settings and notifications; client and caregiver records; scheduling, coverage and caregiver clock workflows; visit verification; timesheets; invoice drafts; and incident records. Recent workflow corrections clarify time-off decisions and replacement suggestions, preserve recorded clock-in evidence during verification, and block timesheet submission while visits remain pending or need review. Decline reasons are retained and shown to staff and caregivers. Open product questions remain in [DECISIONS.md](./DECISIONS.md).

## Subphase 14 — Dashboard and Reports

The agency app provides a permission-aware dashboard and six fixed reports with date filtering and CSV export. Visibility follows the user's reporting permissions, while the backend independently enforces access. This is not a general report builder.

Report definitions use inclusive calendar-date ranges. Approved-hours reporting uses approved timesheet snapshots and keeps employee and contractor hours separate. Continuity is the share of completed, verified visits assigned to the most frequent caregiver; unassigned completed visits remain in the denominator. Credential reporting includes missing mandatory credentials and uses the agency's local date.

## Subphase 15 — Admin Portal and Support Access

The admin portal provides platform operator sign-in with a password and an emailed code, an agency directory and details, agency creation with owner invitation, and activation and suspension workflows.

Operators can start and end persisted support sessions. A session lasts 60 minutes, requires a justification, can target an active or suspended agency, and can be ended only by its originating operator. It is tenant-scoped, audited and read-only; expiry is automatic, and sessions cannot be extended or reopened. The agency app shows a persistent support-mode/read-only indicator. Backend enforcement remains authoritative, and normal agency authentication remains separate.

## Matching, areas and priority (A1–A4) — 14–15 December 2026

Added on top of the team's 13 December work (upstream `main` 2098ccc). Merged as upstream PR #6 (`e049c94`). Rules and examples are in [DECISIONS.md](./DECISIONS.md#matching-travel-and-priority).

- **Matching attributes (A1).** Clients: pets, someone smokes, caregiver gender preference (preferred or "only this gender"). Caregivers: gender, pet allergy, smoke-free only. Only the strict gender rule blocks; the rest are warnings in suggestions.
- **Areas and travel (A2).** New `areas` module (`/api/v1/agency/areas`, `/api/v1/agency/travel`), Settings → Areas, and a normal-travel setting (15 min). Addresses and caregivers get areas. Suggestions show areas and estimated drive. Travel between same-day visits is paid on timesheets; minutes above normal are billed only when the visit is marked "client was told". Shared logic: `shared/eligibility/travel.ts`.
- **Skills (A3).** A missing skill now blocks and can't be overridden.
- **Priority (A4).** EP0/EP1 on client requirements. EP0 first in Coverage and never moved; open EP1 visits can be moved with a note of what the family agreed (`POST /api/v1/coverage/visits/:id/move`).
- **Database.** Migration `0012_matching_areas_priority.sql`; runs on API start.
- **Verified.** 506 backend tests on PGlite and PostgreSQL; 28/28 Playwright tests (new `e2e/matching.spec.ts`); production images build; the API image migrates an empty database and starts cleanly. One bug found and fixed in review: records in a removed area couldn't be saved.
- **Open.** Founder to confirm whether some skills need a licence. Pets and smoking can't yet be strict rules (offered as a small follow-up). Production domain and server region are still undecided.

- **CI.** The Images workflow builds and publishes only where the repository variable `BASE_DOMAIN` is set; elsewhere it is skipped. On 15 December an unconfigured fork run published a public `ghcr.io/dakshhpanchal/parocare-api` package; it was deleted.
- **Azure (this fork, 18 December).** `dakshhpanchal/parocare` deploys to an Azure VM: images come from `ghcr.io/dakshhpanchal` (set `IMAGE_OWNER` in `deploy/.env` to change), and [deploy/README.md](../deploy/README.md) has the Azure steps (network security group, private images, Azure Blob for backup copies).

When running browser tests on a copy with other ports, also set `NEXT_PUBLIC_AGENCY_APP_URL` and `NEXT_PUBLIC_ADMIN_APP_URL` to the copy's ports; otherwise the support-session test opens the real apps.

## Demo additions — 15 December 2026

On branch `feat/location-helpers`:

- **Two-step sign-in.** Owners and Admins enter a 6-digit code emailed at sign-in (10 minutes from the password, 5 tries, resend). Codes are written at send time and stored only as hashes. `LOGIN_CODE_DEMO=true` shows the code on screen instead of emailing it, in development and tests only; the API refuses to start with it in production. Migration `0013_login_codes.sql`.
- **Client health details.** Allergies, medical notes and care plan on the client profile; the assigned caregiver sees them on a current visit, allergies highlighted. Migration `0014_client_health.sql`.
- **My availability.** Caregivers set their own weekly availability (`selfService.availability.update`).
- **Offer history.** Coverage shows every offer with when it was sent and answered.
- **Location helpers.** Postal prefixes on areas fill address areas; addresses without an area are flagged; Settings lists missing drive times; the schedule shows "Check travel" warnings. Migration `0015_area_postal_prefixes.sql`. Rules in [DECISIONS.md](./DECISIONS.md#matching-travel-and-priority).

## Local development

See [GETTING_STARTED.md](./GETTING_STARTED.md) and [SAMPLE_DATA.md](./SAMPLE_DATA.md) for setup and seed instructions. In brief:

1. Use Node 22 as declared by the workspace manifests and `.nvmrc`.
2. Configure `parocare-backend/.env` with PostgreSQL `DATABASE_URL`, `WEB_APP_URL` and CORS origins for the local apps.
3. Start PostgreSQL, apply migrations and run the backend API.
4. Run the agency app on port 3001 and admin app on port 3002.
5. The Playwright configuration starts the backend and both apps for browser tests. Avoid conflicting API processes.

Development email may be captured by the local outbox instead of sent externally; see Getting Started for inspection or SMTP setup. Do not use real client information in an unsuitable personal email account.

## Known gaps / next

Subphase 16 remains outstanding:

- Complete security and privacy review, accessibility and mobile review, rate limiting, and load evaluation at pilot scale.
- Prepare deployment environments, migration/deployment procedures, email domain, backups and a tested restore, operational runbook and pilot onboarding.
- Complete Phase 1 A–L acceptance on the deployed environment and the restore drill.
- Manually review reporting values against known records and exercise support access across refresh, navigation, expiry and termination. Confirm the indicator remains clear across routes and responsive layouts.
- Run final cumulative backend and frontend validation and resolve any failures before pilot use. No final Phase 1 validation or manual acceptance is recorded here.

The reports and support workflows are present in source, but their pilot-scale capacity and deployed behavior have not been established by this handover.

## Development conventions

Keep applied migrations immutable. For route or schema changes, update the backend OpenAPI contract and regenerate shared API types, reviewing generated changes. Keep backend and shared permission catalogs aligned. Use the focused package and application checks during development, followed by the complete validation required for Subphase 16.
