# Parocare — Phase 1 Product Requirements Document (PRD)

**Status:** Working PRD for engineering and design (consolidates Founder requirements of 03 Nov 2026, confirmed GPS/signature/hours/billing choices, DESIGN_SYSTEM, UI screen set, and current repo decisions)  
**Audience:** Founders, engineers, designers, QA  
**Product:** Parocare — multi-tenant SaaS for private-pay home-care agencies in British Columbia  
**Surfaces:** Agency product (`apps/web`) · Parocare admin (`apps/admin`) · Caregiver mobile web (within agency product)  
**Related:** `AGENTS.md` · `design/phase1-screens/TEAM_HANDOFF.md` · `packages/permissions` · `parocare-backend`

Frozen Founder requirements take precedence over any conflicting implementation convenience.

**PDF download:** [docs/Parocare-Phase-1-PRD.pdf](./Parocare-Phase-1-PRD.pdf)

---

## 1. What the client wants (intent)

### 1.1 Problem

Private-pay home-care agencies in BC run scheduling, replacements, visit verification, timesheets, and client billing across spreadsheets, email, and ad-hoc tools. That creates double-booking risk, uncovered shifts, lost clock evidence, and invoice drafts that do not match approved work.

### 1.2 Outcome for Phase 1

Agencies manage **scheduling, replacements, verified visits, timesheets, and client invoice drafts** inside Parocare instead of repeatedly exporting to spreadsheets.

Parocare provides software. It does **not** supply caregivers.

### 1.3 First customers

- Private-pay home-care agencies in British Columbia
- Roughly **10–60 caregivers** in the first pilot band
- Single agency (tenant) operations; multiple client service addresses are OK
- No multi-branch org model in Phase 1

### 1.4 Who uses it

| Role | Product | What they do |
| --- | --- | --- |
| Agency owner / administrator | Agency web | Settings, staff, permissions, billing agreements, oversight |
| Scheduler / care coordinator | Agency web | Clients, caregivers, weekly schedule, coverage, verification exceptions, timesheets, invoice drafts, incidents, reports |
| Caregiver / PSW (employee or contractor) | Caregiver mobile web | Own schedule, offers, clock in/out, basic visit notes |
| Parocare operator / support | Admin portal | Create/suspend/activate agencies, time-limited audited support sessions |
| Client / family | — | **No self-service account in Phase 1**; agency staff manage client data |

### 1.5 Non-goals the client explicitly deferred

| Deferred | Phase 1 boundary |
| --- | --- |
| SMS / broad communications suite | Email + in-app website only; phone escalation is manual |
| AI phone agent / expanded AI autonomy | Not in Phase 1 |
| Lone-worker check-ins, duress / SOS | Not software in Phase 1 |
| Automatic week-wide reshuffling | Suggest; never silently rework confirmed visits |
| Custom report builder / advanced analytics | Fixed reports only |
| Client / family portal | Agency manages client records |
| Native iOS/Android apps | Responsive mobile web first |
| Multi-branch agency operations | Single tenant agency |
| Advanced form builder | Basic notes + structured incidents |
| Payment collection / full accounting / statutory payroll | Invoice **drafts** + payable summaries only |
| Automated Parocare SaaS subscription billing / self-checkout | Must not be invented as a product feature |
| Full signature capture module | Optional, **default OFF**, needs separate approval |
| Contractor GPS / continuous tracking | **OFF** until separate approval |
| Drag-and-drop scheduling | Click-to-edit first; DnD needs separate Founder decision |
| Match-% suggestion scores | Plain-language eligibility only |

---

## 2. How we are doing it (delivery approach)

### 2.1 Product principle

Build one coherent **primary ops journey** end to end, with clear module boundaries and shared eligibility rules, rather than a pile of disconnected screens.

**Spine:** Auth → Ops dashboard → Clients → Caregivers → Scheduling (click-to-edit) → Coverage → Caregiver web → Verification → Timesheets → Billing drafts → Incidents / Reports → Identity / Agency → Admin

### 2.2 Design-first handoff already produced

All Phase 1 journeys have SVG sources + editable Figma Design files (vector layers named `module__NN-name.svg`).

| Artifact | Location |
| --- | --- |
| Screen inventory | `design/phase1-screens/SCREEN_INVENTORY.md` |
| Teammate map + Figma links | `design/phase1-screens/TEAM_HANDOFF.md` |
| SVG sources | `design/phase1-screens/<module>/` |
| Local `.fig` archive | `design/phase1-screens/fig/Parocare-Phase1-UI-screens.fig` |
| Master Figma (all 35) | https://www.figma.com/design/R5lOlF0pCnpQrGQSH8XYGy |
| FigJam modules map | https://www.figma.com/board/UPZ6V2NY5NXaHVys3BQSEt |
| FigJam primary journey | https://www.figma.com/board/4Ut1tBAnRZsx1qpJhV6B1Y |

### 2.3 Implementation order (recommended)

1. **Identity + Agency shell** — login, invite accept, session, permission grants, settings  
2. **Clients + Caregivers** — records that scheduling depends on  
3. **Scheduling + publication** — weekly grid, drawer, edit, constraints, publish  
4. **Coverage** — call-offs, suggestions, contractor offers (Coverage proposes; Scheduling commits)  
5. **Caregiver web + Verification** — clock, exceptions, corrections  
6. **Timesheets + Billing drafts** — keep money/hour types distinct  
7. **Incidents + fixed Reporting**  
8. **Admin portal** — agency directory, activate/suspend, support sessions  
9. Public marketing site (separate surface; not a domain module)

### 2.4 Engineering contract between repos

- Frontend never invents permission strings; catalog is shared by name with API enforcement.
- API owns tenant isolation, constraint evaluation, eligibility, audit, and optimistic concurrency (`version`).
- UI hides unauthorized actions; API still rejects unauthorized commands.
- Notifications are driven by outbox/events; Scheduling does not call email providers directly.

---

## 3. System architecture decisions

### 3.1 Two repositories

| Repo | Role |
| --- | --- |
| `parocare-backend` | Production TypeScript API, PostgreSQL, domain modules |
| `parocare-web` | Frontend monorepo: agency app + admin portal + shared packages |

No shared runtime packages across repos. Sync through:

- HTTP response envelope
- Permission strings (`module.submodule.action`)
- Domain field contracts (especially hours/money types and visit evidence)

### 3.2 Backend (`parocare-backend`)

**Stack:** Fastify 5 · Zod 4 · Drizzle · postgres.js · jose · bcryptjs · Pino · Vitest · PGlite for DAO tests

**Module layout (hexagonal / DDD-style):**

```text
route → controller → application service → repository port
                                         ↓
                         repository adapter → DAO → Drizzle table
```

```text
src/modules/<name>/
  domain/           entity + repository port
  application/      use cases (Clock, Logger, ports)
  infrastructure/   table, DAO, mapper, adapter
  presentation/     Zod schemas, controller, routes
```

**Hard rules already encoded:**

- `tenant_id` from JWT only — never from request body
- Queries filter `tenant_id` and `deleted_at is null`
- Audit columns + optimistic `version` on updates
- Permission **strings** checked in use cases (roles are data bundles, not code branches)
- Success / error / pagination envelope shapes fixed
- Domain timestamps from injected `Clock`

**Planned production pieces (not all shipped yet):** login/refresh, idempotency store, transactional outbox, Redis cache, additional bounded contexts beyond the Users slice.

**Platform vs agency API:**

- Agency: tenant-scoped routes under `/api/v1/...`
- Platform admin: `/api/platform/v1/...` with platform principal (no customer `tenantId`)

### 3.3 Frontend (`parocare-web`)

**Apps**

| App | Package | Audience |
| --- | --- | --- |
| Agency product | `@parocare/web` | Owners, admins, schedulers, caregivers |
| Admin portal | `@parocare/admin` | Parocare operators only |

**Packages**

| Package | Role |
| --- | --- |
| `@parocare/ui` | Theme tokens, `globals.css`, `cn`; shadcn components land here |
| `@parocare/api` | Envelope types + authenticated fetch |
| `@parocare/auth` | Zustand session store |
| `@parocare/permissions` | Catalog, `useCan`, `<Can>` (+ platform export for admin only) |

**Stack defaults:** Next.js App Router · React 19 · TypeScript · Tailwind v4 · Lucide · RHF + Zod · TanStack Query (server data) · Zustand (session / draft UI only) · sonner toasts · shadcn/ui

**Code placement:**

- Routes under `app/` compose features; they do not own business logic
- Features live in `src/features/<module>/<submodule>/`
- `apps/web` must never import `@parocare/permissions/platform`
- `apps/admin` is the only place for create / activate / suspend agency UX
- No React `style={{}}` for layout/theme; tokens in `packages/ui`

### 3.4 Cross-cutting domain decisions

| Decision | Choice |
| --- | --- |
| Tenancy | Strict isolation; caregiver must not reach unrelated clients via URL/ID tricks |
| Worker classification | **Employee vs contractor = separate engagement records**, not a profile flag |
| Eligibility | One shared policy used by assign, suggest, and offer confirm |
| Coverage vs Scheduling | Coverage proposes replacements/offers; Scheduling commits visits/assignments |
| Notifications | Email + in-app; delivery states; provider failure → flag scheduler for phone follow-up |
| Support access | Justified, time-limited, audited — never permanent unrestricted |
| Configs not invented | Offer deadlines, rates, geofence, approval owners, pilot pricing left open |

---

## 4. Design system (UI decisions)

Aligned with `DESIGN_SYSTEM.md` and encoded in SVG mockups / `packages/ui`.

| Token | Value |
| --- | --- |
| Font | Inter 400 / 500 / 600 / 700 |
| Primary / hover | `#2563EB` / `#1D4ED8` |
| Background / surface | `#F8FAFC` / `#FFFFFF` |
| Text primary / secondary | `#0F172A` / `#64748B` |
| Border | `#E2E8F0` |
| Success / Warning / Error / Info | `#16A34A` / `#D97706` / `#DC2626` / `#0284C7` |
| Radius | controls ~6px; inputs/buttons 6–8; cards 8–12; dialogs 12 |
| Shell | sidebar ~248px; top annotation/header band for ops context |
| Status UX | Color always paired with text label (never color alone) |

**Page pattern:** title + one primary action → filters/toolbar → table/calendar/form → toast / banner / dialog.

**Scheduling UX rule (encoded in every scheduling screen):** click visit → drawer + quick actions. **No drag-and-drop** until Founder decision.

---

## 5. Phase 1 modules — client wants vs how we build

### 5.1 Auth / shell / notifications

**Client wants**

- Staff login
- Invite acceptance / activation
- In-app notification inbox for offers, schedule publishes, coverage, verification exceptions
- Email + website only (SMS deferred)

**How we build**

- Screens: `auth__01-login`, `auth__02-accept-invite`, `auth__03-notifications-inbox`
- Figma: [Auth flow](https://www.figma.com/design/Lc04rgLrsp1o4ZHYCTE0GJ)
- Permissions: `notifications.inbox.read`
- Session in Zustand (`parocare.web.session` / `parocare.admin.session`)

### 5.2 Dashboard (ops home)

**Client wants**

- One place showing what needs attention: uncovered visits, pending offers, missing clocks, incidents

**How we build**

- Screen: `dashboard__01-ops-home`
- Figma: [Dashboard flow](https://www.figma.com/design/uUflSYGWE3CFUpFEugBsZj)
- Permission: `reporting.dashboard.read`
- Action queue is a read model over Coverage / Verification / Incidents / Timesheets states — not a separate domain of record

### 5.3 Clients

**Client wants**

- Client records with contacts/reps + authority, care requirements/exclusions, multiple service locations
- Lifecycle: Inquiry → Active → On Hold → Hospitalized → Discharged
- Status changes preview impact on **future** visits without erasing history

**How we build**

- Screens: list, detail (tabs), status-change impact dialog
- Figma: [Clients flow](https://www.figma.com/design/AanWpLFH9gCLiiuhtIvx7A)
- Permissions under `clients.records|contacts|requirements|locations.*`

### 5.4 Caregivers

**Client wants**

- Profiles plus **separate employee vs contractor engagement**
- Skills/credentials with expiry (hard-block scheduling when missing/expired as required)
- Availability, exceptions, time off; preferred weekly-hours target (guidance, not a legal limit)

**How we build**

- Screens: list, detail (credentials), time-off inbox
- Figma: [Caregivers flow](https://www.figma.com/design/rFOKNk1QdZj1ZrT4wTIQnX)
- Permissions under `caregivers.profiles|engagements|credentials|availability|timeOff.*`

### 5.5 Scheduling (office)

**Client wants**

- Daily/weekly calendar
- Create/edit visits and series (this / this-and-future / entire series)
- Employee assign or leave open
- Publish week + notify caregivers
- Constraint checks: double-book, unavailability, credentials/expiry, exclusions, travel when known
- Hard block vs override-with-reason (permission + reason, server-side) vs warning
- Concurrent schedulers must not double-assign; completed visits never silently rewritten

**How we build**

| Screen | Meaning |
| --- | --- |
| `scheduling__01-weekly-schedule` | Weekly grid; click cells |
| `scheduling__02-visit-drawer-quick-actions` | Selected visit → drawer + quick actions |
| `scheduling__03-edit-visit-dialog` | Create/edit + series scope |
| `scheduling__04-constraint-conflict` | Hard block / warning / override reason |
| `scheduling__05-publish-week` | Publish summary; open shifts stay uncovered |

- Figma: [Scheduling flow](https://www.figma.com/design/iql9CJNVC4XGPbEOxcYf5D)
- Permissions: `scheduling.visits|series|assignments|publication.*`
- UI explicitly **no DnD**

### 5.6 Coverage / matching

**Client wants**

- Record call-offs / uncovered visits
- Eligibility-first suggestions with **plain-language** reasons (no match %)
- Travel missing → show **unknown**, do not invent scores
- Employees: direct assign path  
- Contractors: **offer-and-acceptance mandatory** (pending / declined / expired / accepted / confirmed)
- Recheck eligibility at confirm; no response ≠ covered; escalate uncovered

**How we build**

- Screens: coverage queue, suggestions & offers panel
- Figma: [Coverage flow](https://www.figma.com/design/nfeayFk7mUNY0tJF8hTBVl)
- Permissions: `coverage.callOffs|offers|suggestions.*`
- Domain rule: **Coverage proposes, Scheduling commits**

### 5.7 Caregiver web

**Client wants**

- Mobile web: my schedule, open offers, visit detail
- Clock in/out
- Basic visit notes
- GPS OFF for contractors (still allow clock without coordinates)
- Signature optional / default OFF
- Need-to-know only — no unrelated clients via deep links

**How we build**

- Screens: `caregiver-web__01-my-schedule`, `caregiver-web__02-visit-clock`
- Figma: [Caregiver web flow](https://www.figma.com/design/PcI96gLViSEdc1ytZnlkDA)
- Implemented inside agency product as caregiver-facing routes (responsive), not a native app

### 5.8 Verification

**Client wants**

- Preserve scheduled times **and** actual timestamps / actual minutes
- Exception queue (short visit, missing clock-out, etc.)
- Corrections append history; keep original evidence
- Idempotent clocks

**How we build**

- Screens: exception queue, clock correction
- Figma: [Verification flow](https://www.figma.com/design/yevoW2Eg1Fn7BsRlHujaRz)
- Permissions: `verification.clock|exceptions|notes.*`

### 5.9 Timesheets

**Client wants**

- Period list + detail
- Keep **actual worked**, **employee payable**, and **contractor payable** distinct from each other and from client billable

**How we build**

- Screens: periods, period detail
- Figma: [Timesheets flow](https://www.figma.com/design/tjRwfQn6P5vQpHTV6d7qM4)
- Permissions: `timesheets.periods|payables.*`

### 5.10 Billing

**Client wants**

- Client agreement rules (do not invent rates)
- Invoice **drafts** from approved actuals unless agreement says otherwise
- No payment collection in Phase 1

**How we build**

- Screens: agreements, invoice drafts
- Figma: [Billing flow](https://www.figma.com/design/UaGl69z6KA9rs842TUEnlN)
- Permissions: `billing.agreements|drafts.*`

### 5.11 Incidents

**Client wants**

- Structured complaint/incident records (severity, owner, actions, resolution)
- Not SOS / emergency automation

**How we build**

- Screens: list, detail
- Figma: [Incidents flow](https://www.figma.com/design/VJsr2EUEl4khkFfEFVTRcl)
- Permissions: `incidents.records.*`

### 5.12 Reporting

**Client wants**

- Fixed reports: visit counts, approved work hours, continuity, replacement activity, credential status, timesheets & drafts
- CSV export
- No custom report builder

**How we build**

- Screen: `reporting__01-basic-reports`
- Figma: [Reporting flow](https://www.figma.com/design/392YNDLxnKEw1fx9iJEP52)
- Permissions: `reporting.dashboard.read`, `reporting.exports.create`

### 5.13 Identity + Agency

**Client wants**

- Staff list, invite, deactivate
- Permission grants
- Tenant settings

**How we build**

- Screens: staff list, invite, grants, agency settings
- Figma: [Identity](https://www.figma.com/design/xNSgni5eYr6YOiN5ZXZHuB) · [Agency](https://www.figma.com/design/J3FRTF88nAQ7MDR2Ly6t5X)
- Split domains: **Identity** = accounts/grants/login; **Agency** = tenant settings/status
- Permissions: `identity.accounts|grants.*`, `agency.settings.*`

### 5.14 Admin (platform)

**Client wants**

- Agency directory
- Create agency + invite owner
- Activate / suspend
- Time-limited audited support sessions

**How we build**

- Screens: directory, agency detail, support session
- Figma: [Admin flow](https://www.figma.com/design/u9XKRcfeO2Z9TWOow2PSwH)
- Lives only in `apps/admin` with `PlatformPermission` (`platform.agencies.*`, `platform.supportSessions.*`)

---

## 6. Hours and money model (must stay distinct)

These are six different concepts. UI, API, and exports must never collapse them:

1. **Preferred weekly target** — guidance for suggestions  
2. **Scheduled weekly hours** — planned on the calendar  
3. **Actual worked hours** — from verified clocks / corrections  
4. **Employee payable** — calculated for employees  
5. **Contractor payable** — calculated separately for contractors  
6. **Client billable / invoice draft** — from approved actuals + agreement rules  

Founder confirmation: keep recorded actual duration, approved employee payable, contractor payable, and client billable distinct.

---

## 7. Permission catalog (Phase 1)

Format: `module.submodule.action`. Source of truth for frontend: `packages/permissions/src/catalog.ts`. Backend enforces the same strings.

**Agency app modules:** `clients` · `caregivers` · `scheduling` · `coverage` · `verification` · `incidents` · `timesheets` · `billing` · `notifications` · `reporting` · `identity` · `agency`

**Platform (admin only):** `platform.agencies.create|read|activate|suspend` · `platform.supportSessions.start|read`

Roles are bundles of these strings in data — code checks strings, not role names.

---

## 8. Design catalog (all screens)

| # | Module | Layer / file | Figma file |
| --- | --- | ---: | --- |
| 1 | Auth | `auth__01-login` | Auth flow |
| 2 | Auth | `auth__02-accept-invite` | Auth flow |
| 3 | Auth | `auth__03-notifications-inbox` | Auth flow |
| 4 | Dashboard | `dashboard__01-ops-home` | Dashboard flow |
| 5 | Clients | `clients__01-client-list` | Clients flow |
| 6 | Clients | `clients__02-client-detail` | Clients flow |
| 7 | Clients | `clients__03-status-change` | Clients flow |
| 8 | Caregivers | `caregivers__01-caregiver-list` | Caregivers flow |
| 9 | Caregivers | `caregivers__02-caregiver-detail` | Caregivers flow |
| 10 | Caregivers | `caregivers__03-time-off-inbox` | Caregivers flow |
| 11 | Scheduling | `scheduling__01-weekly-schedule` | Scheduling flow |
| 12 | Scheduling | `scheduling__02-visit-drawer-quick-actions` | Scheduling flow |
| 13 | Scheduling | `scheduling__03-edit-visit-dialog` | Scheduling flow |
| 14 | Scheduling | `scheduling__04-constraint-conflict` | Scheduling flow |
| 15 | Scheduling | `scheduling__05-publish-week` | Scheduling flow |
| 16 | Coverage | `coverage__01-coverage-queue` | Coverage flow |
| 17 | Coverage | `coverage__02-suggestions-and-offers` | Coverage flow |
| 18 | Caregiver web | `caregiver-web__01-my-schedule` | Caregiver web flow |
| 19 | Caregiver web | `caregiver-web__02-visit-clock` | Caregiver web flow |
| 20 | Verification | `verification__01-exception-queue` | Verification flow |
| 21 | Verification | `verification__02-clock-correction` | Verification flow |
| 22 | Timesheets | `timesheets__01-periods` | Timesheets flow |
| 23 | Timesheets | `timesheets__02-period-detail` | Timesheets flow |
| 24 | Billing | `billing__01-agreements` | Billing flow |
| 25 | Billing | `billing__02-invoice-drafts` | Billing flow |
| 26 | Incidents | `incidents__01-incident-list` | Incidents flow |
| 27 | Incidents | `incidents__02-incident-detail` | Incidents flow |
| 28 | Reporting | `reporting__01-basic-reports` | Reporting flow |
| 29 | Identity | `identity__01-staff-list` | Identity flow |
| 30 | Identity | `identity__02-invite-staff` | Identity flow |
| 31 | Identity | `identity__03-grants` | Identity flow |
| 32 | Agency | `agency__01-settings` | Agency flow |
| 33 | Admin | `admin__01-agency-directory` | Admin flow |
| 34 | Admin | `admin__02-agency-detail` | Admin flow |
| 35 | Admin | `admin__03-support-session` | Admin flow |

Master file with all layers: https://www.figma.com/design/R5lOlF0pCnpQrGQSH8XYGy

---

## 9. Acceptance scenarios (definition of done)

Phase 1 is not “screens exist.” It must pass Founder-style scenarios including:

| ID | Scenario (summary) |
| --- | --- |
| A | Recurring series create + publish + caregiver notifications |
| B | Call-off → suggestions → employee assign or contractor offer → confirm |
| C | Concurrent schedulers cannot double-assign the same open shift |
| D | Missing/expired credential hard-blocks assignment (or override with permission + reason) |
| E | Client hospitalized → future visits impacted; history preserved |
| F | Short visit / missing clock → exception → correction keeps original evidence |
| G | Cross-tenant isolation (no leakage by ID/URL) |
| H | Email provider failure → delivery state + scheduler phone follow-up flag |
| I | Replacement impact preview on other visits + weekly hours |
| J | Missed / expired offer → visit remains uncovered + escalated |
| K | Connected billing draft from approved actuals + agreement (no payment) |
| L | Contractor clock with GPS OFF still records visit without coordinates |

---

## 10. Repo map (where work lands)

### Frontend — `parocare-web`

```text
apps/web/                 agency + caregiver mobile web
apps/admin/               platform admin only
packages/ui/              design tokens + components
packages/api/             HTTP envelope client
packages/auth/            session store
packages/permissions/     Permission + PlatformPermission catalogs
design/phase1-screens/    SVG + Figma handoff sources
docs/PRD-Phase-1.md       this document
AGENTS.md                 contributor / agent rules
```

### Backend — `parocare-backend`

```text
src/modules/<context>/    domain → application → infrastructure → presentation
src/database/migrations/  SQL migrations (not auto-run on boot)
src/composition-root.ts   wire adapters
tests/architecture.test.ts dependency boundary guards
```

---

## 11. Open items (do not invent)

These require Founder / agency config decisions before shipping defaults as product truth:

- Offer response deadlines
- Pay rates and bill rates
- Geofence policy (if ever enabled)
- Who may approve timesheets / overrides
- Pilot pricing and Parocare subscription collection process
- Whether/when to enable drag-and-drop, GPS, or signatures

---

## 12. Document control

| Field | Value |
| --- | --- |
| Source Founder pack | Phase 1 Complete Founder Requirements for Engineer (03 Nov 2026) |
| Design system | DESIGN_SYSTEM.md (Inter, `#2563EB`, semantic status colors) |
| UI handoff | `design/phase1-screens/TEAM_HANDOFF.md` |
| Permission source | `packages/permissions/src/catalog.ts` |
| Frontend rules | `AGENTS.md` |
| Backend rules | `parocare-backend` README + architecture tests |

When Founder decisions and this PRD conflict, **Founder decisions win**. Update this file rather than quietly changing product behavior in code.
